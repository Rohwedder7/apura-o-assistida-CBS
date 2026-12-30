"""Cliente do serviço interno de persistência (único dono do Prisma)."""
import os
import ssl
from datetime import datetime
from functools import cache
from typing import Any
from urllib.parse import quote
from uuid import UUID

import httpx

from cbs.batches import (
    BatchItemPage,
    BatchRegistration,
    HistoricoIn,
    SapImportIn,
    SapImportOut,
    SapImportPage,
    SourceBatchIn,
    SourceBatchOut,
    SourceBatchPage,
    utc_text,
)
from cbs.conciliacao_runs import FindingDetailOut, FindingPage, RunOut, RunRegistration, RunSummaryPage
from cbs.coverage import Declaration
from cbs.historico_rfb import (
    BackfillContext,
    BackfillJobs,
    BackfillOutcome,
    DriftOutcome,
    HistoryStatus,
    ReprocessContext,
    ReprocessJob,
)
from cbs.jobs import (
    CheckpointIn,
    ClaimedJob,
    CompleteIn,
    FailIn,
    HeartbeatIn,
    JobClaimIn,
    JobEnqueueIn,
    JobLease,
    JobOut,
    JobRegistration,
    log_job_failure,
    safe_correlation,
)
from cbs.observability import current_correlation
from cbs.rfb_historico_leitura import Agregacao, EstadoFeeds, PaginaCaixa, PaginaTipada, PaginaVersoes, PaginaVinculos
from cbs.rfb_http import http_fields
from cbs.rfb_snapshot import Cabeca, Escopos, SnapshotPagina
from cbs.sap_drafts import (
    SapDraftCreateIn,
    SapDraftOut,
    SapDraftRegistration,
    SapFactPage,
    SapIssuePage,
    SapLotOut,
    SapLotPage,
    SapLotRegistration,
    SapPromotionIn,
    SapRowPage,
    StagingAck,
)
from cbs.syncs import (
    OpenIntent,
    QuotaView,
    RfbFactPage,
    RfbLotFactPage,
    SyncCreateIn,
    SyncListPage,
    SyncRegistration,
    SyncView,
    TransitionIn,
)

# SPEC 06F-2 (ADR 018): ambientes reais da credencial da Receita (uma por empresa e ambiente).
REAL_ENVIRONMENTS = ("homologacao", "producao")
# SPEC 06F: faixa de RfbConfigVersion.version (int4 positivo), igual a rfb_config.MAX_VERSION.
MAX_CONFIG_VERSION = 2_147_483_647


class PersistenceError(Exception):
    """Persistência indisponível ou resposta inesperada."""


class Conflict(PersistenceError):
    def __init__(self, code: str, correlation_id: str | None = None):
        super().__init__(code)
        self.code = code
        self.correlation_id = correlation_id


class QuotaExhausted(Conflict):
    """Cota de abertura esgotada (429 na criação, 409 no open-intent). nextEligibleAt vem do relógio do banco."""

    def __init__(self, next_eligible_at: datetime | None, correlation_id: str | None = None):
        super().__init__("QUOTA_EXHAUSTED", correlation_id)
        self.next_eligible_at = next_eligible_at


class TokenBudgetExhausted(Conflict):
    """SPEC 02D (D5): orçamento de 2 tokens por hora deslizante esgotado; nenhuma chamada ao endpoint de token."""

    def __init__(self, next_eligible_at: datetime | None, correlation_id: str | None = None):
        super().__init__("TOKEN_BUDGET_EXHAUSTED", correlation_id)
        self.next_eligible_at = next_eligible_at


def _instant(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


class Rejected(PersistenceError):
    """422 da persistência com código estável (SPEC 06F-2: PATH_INVALID, HOST_NOT_OBSERVED). Nunca ecoa o valor."""

    def __init__(self, code: str, correlation_id: str | None = None):
        super().__init__(code)
        self.code = code
        self.correlation_id = correlation_id


class NotFound(PersistenceError):
    def __init__(self, correlation_id: str | None = None):
        super().__init__("NOT_FOUND")
        self.correlation_id = correlation_id


class CursorNotFound(NotFound):
    """SPEC 02E: cursor de paginação inexistente neste escopo e filtro (o serviço responde 404 CURSOR_NOT_FOUND)."""


def _error_body(response: httpx.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


@cache
def _contexto_tls() -> ssl.SSLContext:
    """O contexto padrão do httpx, criado uma vez: refazê-lo a cada chamada custa ~17 ms de CPU no event loop, e um
    relatório grande faz centenas de chamadas (SPEC 06H · F4)."""
    return httpx.create_ssl_context(trust_env=False)


class Persistence:
    def __init__(
        self, origin: str | None = None, token: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.origin = origin or os.getenv("CBS_PERSISTENCE_URL", "")
        self.token = token or os.getenv("CBS_PERSISTENCE_TOKEN", "")
        self.transport = transport

    async def _call(
        self, method: str, path: str, json: dict[str, Any] | None = None, params: dict[str, Any] | None = None,
        correlation_id: str | None = None, timeout: float = 5.0,
    ) -> Any:
        if not self.origin or not self.token:
            raise PersistenceError("Persistência não configurada")
        headers = {"Authorization": f"Bearer {self.token}"}
        # Aditivo (SPEC 02A): o correlationId acompanha a chamada quando está no formato seguro. SPEC 06F-3: sem um
        # explícito, vale o do contexto (requisição da API ou job do worker), que vai aos eventos da persistência.
        correlation_id = correlation_id or current_correlation()
        if safe_correlation(correlation_id):
            headers["X-Correlation-Id"] = correlation_id
        try:
            async with httpx.AsyncClient(
                timeout=timeout, trust_env=False, follow_redirects=False, transport=self.transport,
                verify=_contexto_tls(),
            ) as client:
                response = await client.request(
                    method, f"{self.origin}/internal/v1{path}", json=json, params=params, headers=headers,
                )
        except httpx.RequestError as error:
            raise PersistenceError("Persistência indisponível") from error
        if response.status_code == 404:
            body = _error_body(response)
            correlation = safe_correlation(body.get("correlationId"))
            if body.get("code") == "CURSOR_NOT_FOUND":
                raise CursorNotFound(correlation)
            raise NotFound(correlation)
        if response.status_code == 422:
            body = _error_body(response)
            code = body.get("code")
            raise Rejected(code if isinstance(code, str) and code.isascii() and len(code) <= 64 else "REJECTED",
                           safe_correlation(body.get("correlationId")))
        if response.status_code == 400:
            body = _error_body(response)
            # SPEC 02H: divergência entre itens e histórico tipado é recusa estável (nada gravado).
            if body.get("code") == "HISTORICO_DIVERGENTE":
                raise Rejected("HISTORICO_DIVERGENTE", safe_correlation(body.get("correlationId")))
        if response.status_code in (409, 429):
            body = _error_body(response)
            correlation = safe_correlation(body.get("correlationId"))
            if body.get("code") == "QUOTA_EXHAUSTED":
                raise QuotaExhausted(_instant(body.get("nextEligibleAt")), correlation)
            if body.get("code") == "TOKEN_BUDGET_EXHAUSTED":
                raise TokenBudgetExhausted(_instant(body.get("nextEligibleAt")), correlation)
            if response.status_code == 409:
                raise Conflict(str(body.get("code", "CONFLICT")), correlation)
        if response.status_code >= 400:
            raise PersistenceError(f"Persistência respondeu {response.status_code}")
        return None if response.status_code == 204 else response.json()

    async def user_count(self) -> int:
        return (await self._call("GET", "/users/count"))["count"]

    async def list_users(self) -> list[dict[str, Any]]:
        return (await self._call("GET", "/users"))["users"]

    async def user_by_email(self, email: str) -> dict[str, Any] | None:
        try:
            return await self._call("GET", f"/users/by-email/{quote(email, safe='')}")
        except NotFound:
            return None

    async def create_user(self, data: dict[str, Any]) -> dict[str, Any]:
        return await self._call("POST", "/users", data)

    async def create_session(self, user_id: str, token_hash: str, expires_at: str) -> None:
        await self._call("POST", "/sessions", {"userId": user_id, "tokenHash": token_hash, "expiresAt": expires_at})

    async def session_user(self, token_hash: str) -> dict[str, Any] | None:
        try:
            return (await self._call("GET", f"/sessions/{token_hash}"))["user"]
        except NotFound:
            return None

    async def delete_session(self, token_hash: str) -> None:
        await self._call("DELETE", f"/sessions/{token_hash}")

    async def list_companies(self) -> list[dict[str, Any]]:
        return (await self._call("GET", "/companies"))["companies"]

    async def create_company(self, cnpj: str, legal_name: str, grant_to_user_id: str | None = None) -> dict[str, Any]:
        """SPEC 06A: `grant_to_user_id` recebe OPERACAO na raiz na mesma transação da empresa (com trilha)."""
        body: dict[str, Any] = {"cnpj": cnpj, "legalName": legal_name}
        if grant_to_user_id is not None:
            body["grantToUserId"] = grant_to_user_id
        return await self._call("POST", "/companies", body)

    async def set_sap_code(self, company_id: str, code: str) -> dict[str, Any]:
        """SPEC 03C F2: código SAP da RAIZ da empresa. Conflict("SAP_CODE_EXISTS") = código de outra raiz."""
        return await self._call("PUT", f"/companies/{UUID(company_id)}/sap-code", {"code": code})

    # ---- Acesso por empresa (SPEC 06A, ADR 020) ----

    async def list_access(self) -> dict[str, Any]:
        """{empresas:[{baseCnpj, razoes}], vinculos:[{userId, baseCnpj, papel, grantedAt}]}."""
        return await self._call("GET", "/access")

    async def set_access(self, user_id: str, base_cnpj: str, papel: str, actor_user_id: str) -> dict[str, Any]:
        """NotFound = usuário inexistente; Rejected("ROOT_WITHOUT_COMPANY") = raiz sem empresa."""
        return await self._call("PUT", f"/access/{UUID(user_id)}/{quote(base_cnpj, safe='')}",
                                {"papel": papel, "actorUserId": actor_user_id})

    async def revoke_access(self, user_id: str, base_cnpj: str, actor_user_id: str) -> None:
        await self._call("DELETE", f"/access/{UUID(user_id)}/{quote(base_cnpj, safe='')}",
                         params={"actorUserId": actor_user_id})

    async def access_audit(self, event: dict[str, Any], correlation_id: str | None = None) -> None:
        await self._call("POST", "/access-audit", event, correlation_id=correlation_id)

    async def list_api_keys(self, company_id: str) -> list[dict[str, Any]]:
        return (await self._call("GET", f"/companies/{company_id}/api-keys"))["keys"]

    async def revoke_api_key(self, company_id: str, key_id: str) -> None:
        await self._call("DELETE", f"/companies/{company_id}/api-keys/{key_id}")

    # ---- Lotes oficiais e evidência SAP (SPEC 01A). Toda consulta leva o escopo completo. ----

    async def register_source_batch(self, batch: SourceBatchIn, lease: JobLease | None = None, *,
                                    http_status: int | None = None) -> BatchRegistration:
        """Idempotente por escopo + sha256. 404 = solicitação inexistente; 409 = Conflict(code).

        Com `lease` (SPEC 01B), a gravação só ocorre se o lease do job SYNC_FEED ainda for vigente e conclui o job na
        mesma transação; lease perdido = Conflict("LEASE_LOST") sem gravar nada.
        SPEC 06G: `http_status` (status do GET do arquivo) só vai ao evento CONSULTA_INGERIDA, fora do hash e da
        identidade do lote.
        """
        payload = batch.payload()
        if lease is not None:
            payload["lease"] = lease.promotion()
        payload.update(http_fields(http_status, None))
        # SPEC 02D (D13): até 20.000 fatos numa transação de 30 s no serviço; o cliente espera 45 s.
        return BatchRegistration.model_validate(await self._call("POST", "/source-batches", payload, timeout=45.0))

    async def list_source_batches(
        self, environment: str, base_cnpj: str, origin: str, limit: int = 50, after_version: int = 0,
    ) -> SourceBatchPage:
        params = {"environment": environment, "baseCnpj": base_cnpj, "origin": origin,
                  "limit": limit, "afterVersion": after_version}
        return SourceBatchPage.model_validate(await self._call("GET", "/source-batches", params=params))

    async def get_source_batch(self, batch_id: str | UUID, environment: str, base_cnpj: str) -> SourceBatchOut:
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return SourceBatchOut.model_validate(
            await self._call("GET", f"/source-batches/{UUID(str(batch_id))}", params=params)
        )

    async def list_batch_items(
        self, batch_id: str | UUID, environment: str, base_cnpj: str, limit: int = 100, after_ordinal: int = 0,
    ) -> BatchItemPage:
        params = {"environment": environment, "baseCnpj": base_cnpj, "limit": limit, "afterOrdinal": after_ordinal}
        return BatchItemPage.model_validate(
            await self._call("GET", f"/source-batches/{UUID(str(batch_id))}/items", params=params)
        )

    async def register_sap_import(self, sap_import: SapImportIn) -> SapImportOut:
        """Idempotente por escopo + layout + sha256; identidade própria, sem tíquete federal."""
        return SapImportOut.model_validate(await self._call("POST", "/sap-imports", sap_import.payload()))

    async def list_sap_imports(
        self, environment: str, base_cnpj: str, layout_version: str, limit: int = 50, after_version: int = 0,
    ) -> SapImportPage:
        params = {"environment": environment, "baseCnpj": base_cnpj, "layoutVersion": layout_version,
                  "limit": limit, "afterVersion": after_version}
        return SapImportPage.model_validate(await self._call("GET", "/sap-imports", params=params))

    async def get_sap_import(self, import_id: str | UUID, environment: str, base_cnpj: str) -> SapImportOut:
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return SapImportOut.model_validate(
            await self._call("GET", f"/sap-imports/{UUID(str(import_id))}", params=params)
        )

    # ---- Cobertura e fatos versionados (SPEC 02C, ADR 008). ----

    async def current_coverage(self, environment: str, base_cnpj: str, feed: str) -> Declaration | None:
        """Declaração RFB vigente (validTo nulo) do escopo ou None; base do basedOnSeq do próximo lote."""
        params = {"environment": environment, "baseCnpj": base_cnpj, "feed": feed}
        body = await self._call("GET", "/coverage/current", params=params)
        declared = body.get("declaration") if isinstance(body, dict) else None
        return None if declared is None else Declaration.model_validate(declared)

    async def coverage_evidence(
        self, environment: str, base_cnpj: str, pa: str, metric: str, cutoff: datetime | None = None,
    ) -> dict[str, Any]:
        """Evidência bruta no corte (padrão: relógio do banco). NotFound = escopo sem solicitação;
        Conflict("CUTOFF_IN_FUTURE"). A validação estrita fica com cbs.coverage.CoverageEvidence."""
        params = {"environment": environment, "baseCnpj": base_cnpj, "pa": pa, "metric": metric}
        if cutoff is not None:
            params["cutoff"] = utc_text(cutoff)
        return await self._call("GET", "/coverage/evidence", params=params)

    # ---- Fila de jobs (SPEC 01B). Claim, lease e relógio são do serviço TypeScript. ----

    async def _job_call(
        self, operation: str, job_id: str | UUID | None, method: str, path: str,
        json: dict[str, Any] | None = None, params: dict[str, Any] | None = None, correlation_id: str | None = None,
        timeout: float = 5.0,
    ) -> Any:
        try:
            return await self._call(method, path, json=json, params=params, correlation_id=correlation_id,
                                    timeout=timeout)
        except Conflict as error:
            log_job_failure(operation, job_id, error.code, error.correlation_id)
            raise
        except NotFound as error:
            log_job_failure(operation, job_id, "NOT_FOUND", error.correlation_id)
            raise
        except PersistenceError:
            log_job_failure(operation, job_id, "PERSISTENCE_ERROR", None)
            raise

    async def enqueue_job(self, job: JobEnqueueIn) -> JobRegistration:
        """201/200 idempotente; Conflict IDEMPOTENCY_CONFLICT, SCOPE_MISMATCH ou REQUEST_HAS_JOB; NotFound sem solicitação."""
        return JobRegistration.model_validate(await self._job_call("enqueue", None, "POST", "/jobs", job.payload()))

    async def get_job(self, job_id: str | UUID, environment: str, base_cnpj: str) -> JobOut:
        job_uuid = UUID(str(job_id))
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return JobOut.model_validate(await self._job_call("get", job_uuid, "GET", f"/jobs/{job_uuid}", params=params))

    async def claim_job(
        self, worker_id: str, kinds: list[str], lease_seconds: int = 60,
        environment: str | None = None, base_cnpj: str | None = None,
    ) -> ClaimedJob | None:
        """None quando não há job elegível (204)."""
        body = JobClaimIn(workerId=worker_id, kinds=kinds, leaseSeconds=lease_seconds, environment=environment,
                          baseCnpj=base_cnpj)
        data = await self._job_call("claim", None, "POST", "/jobs/claim", body.payload())
        return None if data is None else ClaimedJob.model_validate(data)

    async def _lease_operation(self, operation: str, lease: JobLease, body: dict[str, Any]) -> JobOut:
        path = f"/jobs/{lease.jobId}/{operation}"
        return JobOut.model_validate(
            await self._job_call(operation, lease.jobId, "POST", path, {**lease.holder(), **body})
        )

    async def heartbeat_job(self, lease: JobLease, lease_seconds: int = 60) -> JobOut:
        return await self._lease_operation("heartbeat", lease, HeartbeatIn(leaseSeconds=lease_seconds).payload())

    async def checkpoint_job(
        self, lease: JobLease, step: str, checkpoint: dict[str, Any] | None = None, staging_sha256: str | None = None,
    ) -> JobOut:
        body = CheckpointIn(step=step, checkpoint=checkpoint, stagingSha256=staging_sha256)
        return await self._lease_operation("checkpoint", lease, body.payload())

    async def complete_job(self, lease: JobLease, result: dict[str, Any] | None = None) -> JobOut:
        return await self._lease_operation("complete", lease, CompleteIn(result=result).payload())

    async def fail_job(self, lease: JobLease, error_code: str, retryable: bool, *, http_status: int | None = None,
                       motivo: str | None = None, adiar_ate: datetime | None = None) -> JobOut:
        # SPEC 06G: código HTTP e motivo só vão ao evento (JOB_ADIADO/JOB_FALHOU); valor fora do contrato = omitido.
        # adiar_ate: espera do orçamento de token (SYNC_FEED retentável); não conta falha seguida nem tentativa.
        body = FailIn(errorCode=error_code, retryable=retryable, adiarAte=adiar_ate,
                      **http_fields(http_status, motivo)).payload()
        return await self._lease_operation("fail", lease, body)

    # ---- Rascunho de importação SAP (SPEC 03A, ADR 009). Identidade, staging e lease são do serviço TypeScript. ----

    async def create_sap_draft(self, body: SapDraftCreateIn, correlation_id: str | None = None) -> SapDraftRegistration:
        """201/200 idempotente pela identidade (escopo, layout, hash do bruto, hash das opções); Conflict
        IDEMPOTENCY_CONFLICT se a mesma identidade chegar com outro bruto declarado."""
        return SapDraftRegistration.model_validate(await self._job_call(
            "sap_draft_create", None, "POST", "/sap-drafts", body.payload(), correlation_id=correlation_id,
        ))

    async def get_sap_draft(
        self, draft_id: str | UUID, environment: str, base_cnpj: str, correlation_id: str | None = None,
    ) -> SapDraftOut:
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return SapDraftOut.model_validate(await self._call(
            "GET", f"/sap-drafts/{UUID(str(draft_id))}", params=params, correlation_id=correlation_id,
        ))

    async def list_sap_draft_rows(
        self, draft_id: str | UUID, environment: str, base_cnpj: str, limit: int = 100, after_ordinal: int = 0,
    ) -> SapRowPage:
        params = {"environment": environment, "baseCnpj": base_cnpj, "limit": limit, "afterOrdinal": after_ordinal}
        return SapRowPage.model_validate(await self._call("GET", f"/sap-drafts/{UUID(str(draft_id))}/rows", params=params))

    async def list_sap_draft_issues(
        self, draft_id: str | UUID, environment: str, base_cnpj: str, limit: int = 100, after_ordinal: int = 0,
    ) -> SapIssuePage:
        params = {"environment": environment, "baseCnpj": base_cnpj, "limit": limit, "afterOrdinal": after_ordinal}
        return SapIssuePage.model_validate(
            await self._call("GET", f"/sap-drafts/{UUID(str(draft_id))}/issues", params=params)
        )

    async def _sap_staging(
        self, operation: str, draft: SapDraftOut, lease: JobLease, body: dict[str, Any],
    ) -> Any:
        scope = {"environment": draft.environment, "baseCnpj": draft.baseCnpj, **lease.holder()}
        return await self._job_call(operation, lease.jobId, "POST", f"/sap-drafts/{UUID(draft.id)}/{operation}",
                                    {**scope, **body}, timeout=30.0)

    async def append_sap_rows(self, draft: SapDraftOut, lease: JobLease, items: list[dict[str, Any]]) -> StagingAck:
        """Idempotente por ordinal; Conflict LEASE_LOST, DRAFT_CLOSED ou STAGING_CONFLICT (reenvio divergente)."""
        return StagingAck.model_validate(await self._sap_staging("rows", draft, lease, {"items": items}))

    async def append_sap_issues(self, draft: SapDraftOut, lease: JobLease, items: list[dict[str, Any]]) -> StagingAck:
        return StagingAck.model_validate(await self._sap_staging("issues", draft, lease, {"items": items}))

    async def finalize_sap_draft(
        self, draft: SapDraftOut, lease: JobLease, row_count: int, issue_count: int, ignored: dict[str, int],
        staging_sha256: str,
    ) -> SapDraftOut:
        """Conclui rascunho e job numa transação; Conflict STAGING_INCOMPLETE, STAGING_CONFLICT ou LEASE_LOST."""
        body = {"rowCount": row_count, "issueCount": issue_count, "ignored": dict(sorted(ignored.items())),
                "stagingSha256": staging_sha256}
        return SapDraftOut.model_validate(await self._sap_staging("finalize", draft, lease, body))

    # ---- Promoção e lotes SAP (SPEC 03B, ADR 010). Transação, locks e idempotência são do serviço TypeScript. ----

    async def promote_sap_draft(
        self, draft_id: str | UUID, body: SapPromotionIn, correlation_id: str | None = None,
    ) -> SapLotRegistration:
        """201 cria a versão; 200 replay (mesma chave ou mesmo pedido no mesmo rascunho). NotFound = rascunho fora do
        escopo; Conflict(code) para toda recusa de negócio (IDEMPOTENCY_CONFLICT, DRAFT_ALREADY_PROMOTED,
        RAW_ALREADY_PROMOTED, PREVIEW_STALE, BASE_STALE, COMPLEMENT_OVERLAP, COMPLEMENT_WITHOUT_BASE,
        DRAFT_NOT_VALIDATED, CONTROLS_MISMATCH, COVERAGE_MISMATCH)."""
        return SapLotRegistration.model_validate(await self._call(
            "POST", f"/sap-drafts/{UUID(str(draft_id))}/promote", body.payload(), correlation_id=correlation_id,
            timeout=30.0,
        ))

    async def list_sap_lots(
        self, environment: str, base_cnpj: str, layout_version: str, pa: str | None = None, after_version: int = 0,
        limit: int = 50,
    ) -> SapLotPage:
        params: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "layoutVersion": layout_version,
                                  "afterVersion": after_version, "limit": limit}
        if pa is not None:
            params["pa"] = pa
        return SapLotPage.model_validate(await self._call("GET", "/sap-lots", params=params))

    async def get_sap_lot(self, lot_id: str | UUID, environment: str, base_cnpj: str) -> SapLotOut:
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return SapLotOut.model_validate(await self._call("GET", f"/sap-lots/{UUID(str(lot_id))}", params=params))

    async def list_sap_lot_facts(
        self, lot_id: str | UUID, environment: str, base_cnpj: str, after_ordinal: int = 0, limit: int = 100,
    ) -> SapFactPage:
        params = {"environment": environment, "baseCnpj": base_cnpj, "afterOrdinal": after_ordinal, "limit": limit}
        return SapFactPage.model_validate(
            await self._call("GET", f"/sap-lots/{UUID(str(lot_id))}/facts", params=params)
        )

    # ---- Run de conciliação de débitos (SPEC 04A-2a, ADR 012). Transação, lock e append-only são do TypeScript. ----

    async def create_reconciliation_run(
        self, body: dict[str, Any], correlation_id: str | None = None,
    ) -> RunRegistration:
        """201 cria; 200 replay (mesmo runKey e mesmo resultHash). Conflict("RUN_CONFLICT") se o runKey já existe com
        outro resultHash. O corpo vem de cbs.conciliacao.comando_run (motor já executado nesta API)."""
        return RunRegistration.model_validate(await self._call(
            "POST", "/reconciliation-runs", body, correlation_id=correlation_id, timeout=30.0,
        ))

    async def get_reconciliation_run(self, run_id: str | UUID, environment: str, base_cnpj: str) -> RunOut:
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return RunOut.model_validate(
            await self._call("GET", f"/reconciliation-runs/{UUID(str(run_id))}", params=params)
        )

    async def list_reconciliation_runs(
        self, environment: str, base_cnpj: str, pa: str, after_id: str | UUID | None = None, limit: int = 10,
    ) -> RunSummaryPage:
        """SPEC 04A-2b.4: runs do escopo, do mais recente para o mais antigo. CursorNotFound se after_id não é dele."""
        params: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "pa": pa, "limit": limit}
        if after_id is not None:
            params["after"] = str(UUID(str(after_id)))
        return RunSummaryPage.model_validate(await self._call("GET", "/reconciliation-runs", params=params))

    async def list_reconciliation_findings(
        self, run_id: str | UUID, environment: str, base_cnpj: str, after_ordinal: int = 0, limit: int = 100,
        status: str | None = None,
    ) -> FindingPage:
        """Keyset por ordinal (sem OFFSET). O cursor público opaco é montado em cbs.conciliacao. Com `status` (SPEC 05B-2), só
        os resultados dele, e a página traz `resumo`."""
        params = {"environment": environment, "baseCnpj": base_cnpj, "afterOrdinal": after_ordinal, "limit": limit}
        if status is not None:
            params["status"] = status
        return FindingPage.model_validate(
            await self._call("GET", f"/reconciliation-runs/{UUID(str(run_id))}/findings", params=params)
        )

    async def get_reconciliation_finding(
        self, finding_id: str | UUID, environment: str, base_cnpj: str,
    ) -> FindingDetailOut:
        """SPEC 04A-2b: um resultado pelo id público, no escopo do run. NotFound para id inexistente ou outro escopo."""
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return FindingDetailOut.model_validate(
            await self._call("GET", f"/reconciliation-findings/{UUID(str(finding_id))}", params=params)
        )

    # ---- Tratativa de um resultado (SPEC 04D-1, ADR 022). A forma da resposta é conferida em cbs.tratativas. ----

    async def get_tratativa(self, finding_id: str | UUID, environment: str, base_cnpj: str) -> Any:
        """Identidade do documento, caso (se houver) e histórico. NotFound para id inexistente ou outro escopo."""
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return await self._call("GET", f"/reconciliation-findings/{UUID(str(finding_id))}/tratativa", params=params)

    async def create_tratativa_evento(self, evento: dict[str, Any]) -> Any:
        """201 com o histórico. Conflict("REVISAO_CONFLITANTE") se outra pessoa registrou antes; Rejected("LIMITE_EVENTOS")."""
        return await self._call("POST", "/tratativa-eventos", evento)

    # ---- Fechamento de uma execução (SPEC 04D-3, ADR 023). A forma da resposta é conferida em cbs.fechamentos. ----

    async def get_fechamento(self, run_id: str | UUID, environment: str, base_cnpj: str) -> Any:
        """Cobertura, diferenças com o aceite de cada uma e o fechamento, se houver. NotFound para id inexistente ou outro
        escopo."""
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return await self._call("GET", f"/reconciliation-runs/{UUID(str(run_id))}/fechamento", params=params)

    async def create_fechamento(self, run_id: str | UUID, fechamento: dict[str, Any]) -> Any:
        """201 com o estado. Conflict("EXECUCAO_JA_FECHADA"), ou Conflict("FECHAMENTO_CONFLITANTE") se uma tratativa mudou."""
        return await self._call("POST", f"/reconciliation-runs/{UUID(str(run_id))}/fechamento", fechamento)

    # ---- Sincronização com a Receita (SPEC 02A). Cota, relógio e estados são do serviço TypeScript. ----

    async def create_sync(self, body: SyncCreateIn, correlation_id: str | None = None) -> SyncRegistration:
        """201/200 idempotente; QuotaExhausted (429) sem criar nada; Conflict IDEMPOTENCY_CONFLICT."""
        return SyncRegistration.model_validate(
            await self._job_call("sync_create", None, "POST", "/syncs", body.payload(), correlation_id=correlation_id)
        )

    async def get_sync(
        self, job_id: str | UUID, environment: str, base_cnpj: str, correlation_id: str | None = None,
    ) -> SyncView:
        job_uuid = UUID(str(job_id))
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return SyncView.model_validate(await self._job_call(
            "sync_get", job_uuid, "GET", f"/syncs/{job_uuid}", params=params, correlation_id=correlation_id,
        ))

    # ---- SPEC 02E · leituras RFB locais (sem escrita, sem Receita). Escopo aplicado pelo serviço em toda query. ----

    async def list_syncs(
        self, environment: str, base_cnpj: str, feed: str | None = None, after: str | None = None, limit: int = 50,
        correlation_id: str | None = None,
    ) -> SyncListPage:
        """Keyset openedAt DESC, id DESC. CursorNotFound se `after` não existe neste escopo e filtro."""
        params: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj}
        if feed is not None:
            params["feed"] = feed
        if after is not None:
            params["after"] = str(UUID(after))
        params["limit"] = limit
        return SyncListPage.model_validate(
            await self._call("GET", "/syncs", params=params, correlation_id=correlation_id)
        )

    async def list_rfb_lot_facts(
        self, lot_id: str | UUID, environment: str, base_cnpj: str, after_ordinal: int = 0, limit: int = 100,
    ) -> RfbLotFactPage:
        """NotFound se o lote não existe neste escopo. Lote legado sem fatos = página vazia."""
        params = {"environment": environment, "baseCnpj": base_cnpj, "afterOrdinal": after_ordinal, "limit": limit}
        return RfbLotFactPage.model_validate(
            await self._call("GET", f"/source-batches/{UUID(str(lot_id))}/facts", params=params)
        )

    async def list_rfb_facts(
        self, environment: str, base_cnpj: str, feed: str, pa: str, after: str | None = None, limit: int = 100,
        cutoff: datetime | None = None,
    ) -> RfbFactPage:
        """Última versão conhecida por (itemKey, metric), até o corte se informado (SPEC 04A-2b.1). CursorNotFound se
        `after` não existe no escopo/feed/PA/corte."""
        params: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "feed": feed, "pa": pa}
        if after is not None:
            params["after"] = str(UUID(after))
        if cutoff is not None:
            params["cutoff"] = utc_text(cutoff)
        params["limit"] = limit
        return RfbFactPage.model_validate(await self._call("GET", "/rfb-facts", params=params))

    # ---- Receita persistida para os relatórios (SPEC 05I, ADR 015). Somente leitura. ----

    async def rfb_snapshot(
        self, environment: str, base_cnpj: str, pa: str, feed: str, after: str | None = None, limit: int = 1000,
        cutoff: datetime | None = None,
    ) -> SnapshotPagina:
        """Fatos de documento vigentes no corte de conhecimento (padrão: relógio do banco). Contrato estrito."""
        params: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "pa": pa, "feed": feed}
        if after is not None:
            params["after"] = str(UUID(after))
        if cutoff is not None:
            params["corteConhecimento"] = utc_text(cutoff)
        params["limit"] = limit
        return SnapshotPagina.model_validate(await self._call("GET", "/rfb-snapshot", params=params, timeout=10.0))

    async def rfb_snapshot_head(
        self, environment: str, base_cnpj: str, pa: str, cutoff: datetime | None = None,
    ) -> Cabeca:
        """Lote-cabeça e cobertura vigente por feed de documento; feed sem lote fica ausente."""
        params: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "pa": pa}
        if cutoff is not None:
            params["corteConhecimento"] = utc_text(cutoff)
        return Cabeca.model_validate(await self._call("GET", "/rfb-snapshot/head", params=params))

    # ---- SPEC 04E · agregação e lista tipadas (histórico da 02H). Somente leitura; a especificação é fechada. ----

    async def rfb_history_aggregate(
        self, environment: str, base_cnpj: str, pa: str, feed: str, medidas: tuple[str, ...],
        cutoff: datetime | None = None, dimensao: str | None = None, filtros: dict[str, Any] | None = None,
    ) -> Agregacao:
        """Totais por medida da versão vigente no corte, documento em conflito excluído. Contrato estrito."""
        body: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "feed": feed, "pa": pa,
                                "conflito": "EXCLUIR_DOCUMENTO", "medidas": list(medidas)}
        if cutoff is not None:
            body["corteConhecimento"] = utc_text(cutoff)
        if dimensao is not None:
            body["dimensao"] = dimensao
        if filtros:
            body["filtros"] = filtros
        return Agregacao.model_validate(await self._call("POST", "/rfb-history/aggregate", body, timeout=30.0))

    async def rfb_history_rows(
        self, environment: str, base_cnpj: str, pa: str, feed: str, conflito: str = "MARCAR",
        cutoff: datetime | None = None, cursor: str | None = None, limit: int = 1000, ordenar: str | None = None,
        direcao: str | None = None, filtros: dict[str, Any] | None = None,
    ) -> PaginaTipada:
        """Registros vigentes no corte, por keyset (cursor opaco da persistência). Contrato estrito."""
        body: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "feed": feed, "pa": pa,
                                "conflito": conflito, "limit": limit}
        for nome, valor in (("cursor", cursor), ("ordenar", ordenar), ("direcao", direcao), ("filtros", filtros)):
            if valor:
                body[nome] = valor
        if cutoff is not None:
            body["corteConhecimento"] = utc_text(cutoff)
        return PaginaTipada.model_validate(await self._call("POST", "/rfb-history/rows", body, timeout=30.0))

    async def rfb_supplier_links(
        self, environment: str, base_cnpj: str, cutoff: datetime | None = None, cursor: str | None = None,
        limit: int = 1000,
    ) -> PaginaVinculos:
        """SPEC 05K: NI de fornecedor por chaveDFE dos recolhimentos vigentes no corte. Contrato estrito."""
        body: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "limit": limit}
        if cursor:
            body["cursor"] = cursor
        if cutoff is not None:
            body["corteConhecimento"] = utc_text(cutoff)
        return PaginaVinculos.model_validate(
            await self._call("POST", "/rfb-history/supplier-links", body, timeout=30.0))

    # ---- SPEC 05L · caixa, versões do documento e estado dos feeds. Somente leitura; contrato estrito. ----

    async def rfb_darf_lines(
        self, environment: str, base_cnpj: str, feed: str, base: str, de: str, ate: str, *, tipo: int | None = None,
        numero_darf: str | None = None, chave: str | None = None, ordenar: str | None = None,
        direcao: str | None = None, pagina: int = 1, tamanho: int = 25, cutoff: datetime | None = None,
    ) -> PaginaCaixa:
        """Composições de DARF vigentes (PAGAMENTOS ou RECOLHIMENTOS) com totais, contagens e a página pedida."""
        body: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "feed": feed, "base": base,
                                "de": de, "ate": ate, "pagina": pagina, "tamanho": tamanho}
        for nome, valor in (("tipo", tipo), ("numeroDarf", numero_darf), ("chave", chave), ("ordenar", ordenar),
                            ("direcao", direcao)):
            if valor is not None:
                body[nome] = valor
        if cutoff is not None:
            body["corteConhecimento"] = utc_text(cutoff)
        return PaginaCaixa.model_validate(await self._call("POST", "/rfb-history/darf-lines", body, timeout=30.0))

    async def rfb_history_versions(
        self, environment: str, base_cnpj: str, feed: str, pa: str, chave: str, cutoff: datetime | None = None,
        cursor: str | None = None, limit: int = 200,
    ) -> PaginaVersoes:
        """Todas as versões (vigente e anteriores) dos registros de uma chave no PA, no corte, por keyset."""
        body: dict[str, Any] = {"environment": environment, "baseCnpj": base_cnpj, "feed": feed, "pa": pa,
                                "chave": chave, "limit": limit}
        if cursor:
            body["cursor"] = cursor
        if cutoff is not None:
            body["corteConhecimento"] = utc_text(cutoff)
        return PaginaVersoes.model_validate(await self._call("POST", "/rfb-history/versions", body, timeout=30.0))

    async def rfb_feed_status(self, environment: str, base_cnpj: str) -> EstadoFeeds:
        """Estado atual dos quatro feeds: cobertura, última consulta, última ingestão, lotes e pendências."""
        return EstadoFeeds.model_validate(await self._call(
            "GET", "/rfb-history/feeds", params={"environment": environment, "baseCnpj": base_cnpj}, timeout=10.0))

    async def rfb_scopes(self, environment: str) -> Escopos:
        """(raiz, PAs) com fato de documento oficial persistido no ambiente."""
        return Escopos.model_validate(await self._call("GET", "/rfb-scopes", params={"environment": environment}))

    async def sync_quota(self, environment: str, credential_ref: str, feed: str) -> QuotaView:
        params = {"environment": environment, "credentialRef": credential_ref, "feed": feed}
        return QuotaView.model_validate(await self._job_call("sync_quota", None, "GET", "/quota", params=params))

    async def open_intent(self, lease: JobLease) -> OpenIntent:
        """Reserva o slot e grava ABRINDO antes do POST. QuotaExhausted (sem POST), Conflict LEASE_LOST/OPEN_NOT_ALLOWED."""
        return OpenIntent.model_validate(await self._job_call(
            "sync_open_intent", lease.jobId, "POST", f"/syncs/{lease.jobId}/open-intent", lease.holder(),
        ))

    async def transition_sync(self, lease: JobLease, transition: TransitionIn) -> SyncView:
        """Conflict TRANSITION_NOT_ALLOWED, TICKET_CONFLICT ou LEASE_LOST; nada muda nesses casos."""
        return SyncView.model_validate(await self._job_call(
            "sync_transition", lease.jobId, "POST", f"/syncs/{lease.jobId}/transition",
            {**lease.holder(), **transition.payload()},
        ))

    # ---- Orçamento de tokens da Receita (SPEC 02D, ADR 013 D5). Nunca recebe nem guarda token ou segredo. ----

    async def reserve_rfb_token(self, environment: str, credential_ref: str, holder: str) -> str:
        """201 com reservationId; TokenBudgetExhausted (2/h) ou Conflict TOKEN_RENEWAL_IN_PROGRESS (renovação em voo)."""
        body = {"environment": environment, "credentialRef": credential_ref, "holder": holder}
        data = await self._job_call("rfb_token_reserve", None, "POST", "/rfb-token/reservations", body)
        reservation = data.get("reservationId") if isinstance(data, dict) else None
        if not isinstance(reservation, str):
            raise PersistenceError("Resposta inesperada da reserva de token")
        return str(UUID(reservation))

    async def resolve_rfb_token(self, reservation_id: str, outcome: str, holder: str, *, http_status: int | None = None,
                                motivo: str | None = None, job_id: str | None = None) -> None:
        """Desfecho ISSUED ou FAILED da reserva (ambos contam no orçamento). SPEC 06G: status, motivo e o job do
        pedido (o evento TOKEN_DESFECHO passa a ser do job; o correlationId pode repetir e não é chave)."""
        if outcome not in ("ISSUED", "FAILED"):
            raise ValueError("Desfecho de token inválido")
        body: dict[str, Any] = {"outcome": outcome, "holder": holder, **http_fields(http_status, motivo)}
        if job_id is not None:
            body["jobId"] = str(UUID(job_id))
        await self._job_call("rfb_token_outcome", None, "POST",
                             f"/rfb-token/reservations/{UUID(reservation_id)}/outcome", body)

    # ---- SPEC 06D · referência da credencial da Receita (o segredo fica no cofre e nunca passa por aqui). ----
    # SPEC 06F-2 (ADR 018): `environment` é o ambiente real da credencial (homologacao = QAS, producao = PRD).

    @staticmethod
    def _real(environment: str) -> str:
        if environment not in REAL_ENVIRONMENTS:
            raise ValueError("Ambiente inválido")
        return environment

    async def reserve_rfb_credential(
        self, company_id: str, environment: str, credential_ref: str, client_id_last4: str, user_id: str,
    ) -> dict[str, Any]:
        body = {"companyId": str(UUID(company_id)), "environment": self._real(environment),
                "credentialRef": credential_ref, "clientIdLast4": client_id_last4, "createdByUserId": str(UUID(user_id))}
        return await self._call("POST", "/rfb-credentials/reservations", body)

    async def activate_rfb_credential(self, credential_id: str) -> dict[str, Any]:
        """{credential, orphanRefs}: a ATIVA anterior da empresa NO MESMO AMBIENTE foi revogada na mesma transação."""
        return await self._call("POST", f"/rfb-credentials/{UUID(credential_id)}/activate")

    async def discard_rfb_credential(self, credential_id: str) -> dict[str, Any]:
        return await self._call("POST", f"/rfb-credentials/{UUID(credential_id)}/discard")

    async def active_rfb_credential(self, company_id: str, environment: str) -> dict[str, Any] | None:
        """NotFound se a empresa não existe; None se não há credencial ATIVA no ambiente."""
        params = {"companyId": str(UUID(company_id)), "environment": self._real(environment)}
        body = await self._call("GET", "/rfb-credentials/active", params=params)
        credential = body.get("credential") if isinstance(body, dict) else None
        return credential if isinstance(credential, dict) else None

    async def revoke_rfb_credential(self, company_id: str, environment: str, actor_user_id: str | None = None
                                    ) -> dict[str, Any]:
        """NotFound se não há ATIVA no ambiente. `orphanRefs` só lista referências sem uso em NENHUM ambiente.
        SPEC 06F-3: `actor_user_id` (o ADMIN da sessão) só vai ao evento CREDENCIAL_ALTERADA."""
        body = {"companyId": str(UUID(company_id)), "environment": self._real(environment)}
        if actor_user_id is not None:
            body["actorUserId"] = str(UUID(actor_user_id))
        return await self._call("POST", "/rfb-credentials/revoke", body)

    async def rfb_credential_usable(self, environment: str, credential_ref: str) -> bool:
        """SPEC 06F-2: a referência está ATIVA no ambiente? O worker pergunta antes de qualquer uso de token.
        Persistência fora ou resposta inesperada = PersistenceError (o chamador não chama a Receita)."""
        params = {"environment": self._real(environment), "credentialRef": credential_ref}
        try:
            body = await self._call("GET", "/rfb-credentials/usable", params=params)
        except ValueError as error:  # corpo que não é JSON
            raise PersistenceError("Resposta inesperada da credencial") from error
        usable = body.get("usable") if isinstance(body, dict) else None
        if not isinstance(usable, bool):
            raise PersistenceError("Resposta inesperada da credencial")
        return usable

    # ---- SPEC 06F · configuração da Receita (RfbConfigVersion, append-only). ----
    # O corpo é a própria linha (campos de rfb_config.FIELDS); quem chama valida com rfb_config.parse_config. O worker
    # lê a vigente a cada passo e a versão do job; a API lê a vigente para o ambiente ativo e troca o ambiente.
    # Persistência fora ou linha inválida (500 CONFIG_INVALID) = PersistenceError; o chamador nunca cai em produção.

    async def _rfb_config(self, path: str) -> dict[str, Any]:
        try:
            data = await self._call("GET", path)
        except ValueError as error:  # corpo que não é JSON
            raise PersistenceError("Resposta inesperada da configuração da Receita") from error
        if not isinstance(data, dict):
            raise PersistenceError("Resposta inesperada da configuração da Receita")
        return data

    async def rfb_config_current(self) -> dict[str, Any]:
        """Versão vigente (snapshot cru)."""
        return await self._rfb_config("/rfb-config/current")

    async def rfb_config_version(self, version: int) -> dict[str, Any]:
        """Versão em que um job nasceu (snapshot cru). Versão fora da faixa = ValueError, sem HTTP."""
        if type(version) is not int or not 1 <= version <= MAX_CONFIG_VERSION:
            raise ValueError("Versão de configuração inválida")
        return await self._rfb_config(f"/rfb-config/versions/{version}")

    async def rfb_config_set_environment(self, expected_version: int, environment: str, actor_user_id: str
                                         ) -> dict[str, Any]:
        """SPEC 06F-1: nova versão com o ambiente pedido (201) ou a vigente se já é esse ambiente (200).
        Conflict CONFIG_DESATUALIZADA se `expected_version` não é a vigente (conferida sob o lock 727011)."""
        if type(expected_version) is not int or not 1 <= expected_version <= MAX_CONFIG_VERSION:
            raise ValueError("Versão de configuração inválida")
        if environment not in ("homologacao", "producao"):
            raise ValueError("Ambiente inválido")
        return await self._rfb_config_write("/rfb-config/environment", expected_version, environment, actor_user_id, {})

    async def _rfb_config_write(self, path: str, expected_version: int, environment: str, actor_user_id: str,
                                extra: dict[str, Any]) -> dict[str, Any]:
        """Escrita da configuração (SPEC 06F-2): snapshot cru da vigente (200, sem mudança) ou da nova (201).
        Conflict CONFIG_DESATUALIZADA/HOST_LIMIT/ACTOR_INVALID; Rejected PATH_INVALID/HOST_NOT_OBSERVED."""
        if type(expected_version) is not int or not 1 <= expected_version <= MAX_CONFIG_VERSION:
            raise ValueError("Versão de configuração inválida")
        body = {"expectedVersion": expected_version, "environment": self._real(environment),
                "actorUserId": str(UUID(actor_user_id)), **extra}
        try:
            data = await self._call("POST", path, body)
        except ValueError as error:  # corpo que não é JSON
            raise PersistenceError("Resposta inesperada da configuração da Receita") from error
        if not isinstance(data, dict):
            raise PersistenceError("Resposta inesperada da configuração da Receita")
        return data

    async def rfb_config_set_paths(self, expected_version: int, environment: str, api_path: str, token_path: str,
                                   actor_user_id: str) -> dict[str, Any]:
        return await self._rfb_config_write("/rfb-config/paths", expected_version, environment, actor_user_id,
                                            {"apiPath": api_path, "tokenPath": token_path})

    async def rfb_config_authorize_host(self, expected_version: int, environment: str, host: str,
                                        actor_user_id: str) -> dict[str, Any]:
        """Na mesma transação, acorda os jobs daquele ambiente que esperam o host."""
        return await self._rfb_config_write("/rfb-config/hosts/authorize", expected_version, environment,
                                            actor_user_id, {"host": host})

    async def rfb_config_revoke_host(self, expected_version: int, environment: str, host: str,
                                     actor_user_id: str) -> dict[str, Any]:
        return await self._rfb_config_write("/rfb-config/hosts/revoke", expected_version, environment,
                                            actor_user_id, {"host": host})

    async def _rfb_config_read(self, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
            data = await self._call("GET", path, params=params)
        except ValueError as error:
            raise PersistenceError("Resposta inesperada da configuração da Receita") from error
        if not isinstance(data, dict):
            raise PersistenceError("Resposta inesperada da configuração da Receita")
        return data

    async def rfb_config_observed_hosts(self, environment: str) -> list[dict[str, Any]]:
        """[{host, authorized, authorizable, waiting}] observados no ambiente (cru; o chamador revalida o host)."""
        data = await self._rfb_config_read("/rfb-config/hosts/observed", {"environment": self._real(environment)})
        hosts = data.get("hosts")
        if not isinstance(hosts, list):
            raise PersistenceError("Resposta inesperada da configuração da Receita")
        return [item for item in hosts if isinstance(item, dict)]

    async def rfb_config_pending(self) -> dict[str, Any]:
        """{homologacao, producao}: jobs QUEUED + RUNNING por ambiente real."""
        return await self._rfb_config_read("/rfb-config/pending")

    async def rfb_config_history(self, before: int | None, limit: int) -> dict[str, Any]:
        """{items, next}: versões decrescentes com o nome do autor; cursor `before` exclusivo."""
        if before is not None and (type(before) is not int or not 1 <= before <= MAX_CONFIG_VERSION):
            raise ValueError("Cursor de versão inválido")
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ValueError("Limite inválido")
        params: dict[str, Any] = {"limit": limit}
        if before is not None:
            params["before"] = before
        return await self._rfb_config_read("/rfb-config/history", params)

    # ---- SPEC 06F-3 · eventos da Receita (RfbEvent, append-only). Só leitura; quem grava é a própria persistência. ----

    async def rfb_events(self, filters: dict[str, Any], before: int | None, limit: int) -> dict[str, Any]:
        """{items, next}: decrescente por id; `before` exclusivo. O chamador revalida cada item."""
        if before is not None and (type(before) is not int or not 1 <= before <= MAX_CONFIG_VERSION):
            raise ValueError("Cursor de evento inválido")
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ValueError("Limite inválido")
        params: dict[str, Any] = {key: value for key, value in filters.items() if value is not None}
        params["limit"] = limit
        if before is not None:
            params["before"] = before
        try:
            data = await self._call("GET", "/rfb-events", params=params)
        except ValueError as error:  # corpo que não é JSON
            raise PersistenceError("Resposta inesperada dos eventos") from error
        if not isinstance(data, dict):
            raise PersistenceError("Resposta inesperada dos eventos")
        return data

    async def rfb_audit(self, job_id: str | UUID, base_cnpj: str) -> dict[str, Any]:
        """SPEC 06G: trilha de um job SYNC_FEED real desta raiz (id ascendente, até 200 + `truncated`). NotFound se o
        job não for desta raiz, não for consulta ou for demo. O chamador revalida cada item."""
        job_uuid = UUID(str(job_id))
        try:
            data = await self._call("GET", f"/rfb-audit/{job_uuid}", params={"baseCnpj": base_cnpj})
        except ValueError as error:  # corpo que não é JSON
            raise PersistenceError("Resposta inesperada da auditoria") from error
        if not isinstance(data, dict):
            raise PersistenceError("Resposta inesperada da auditoria")
        return data

    # ---- SPEC 02H-S3/S4/S5 · histórico tipado: backfill, reprocessamento e pendências. Nunca chama a Receita. ----

    async def rfb_history_backfill_jobs(self, environment: str, base_cnpj: str) -> BackfillJobs:
        """Um job RFB_BACKFILL por lote oficial sem histórico (até 200 por chamada; `restantes` diz se há mais)."""
        body = {"environment": environment, "baseCnpj": base_cnpj}
        return BackfillJobs.model_validate(await self._call("POST", "/rfb-history/backfill-jobs", body))

    async def rfb_history_reprocess_job(self, environment: str, base_cnpj: str, job_id: str | UUID,
                                        schema_versions: dict[str, str]) -> ReprocessJob:
        """Job RFB_REPROCESS da solicitação do SYNC_FEED `job_id` no schema vigente do feed. NotFound fora do escopo;
        Conflict NAO_ELEGIVEL se não for recusa de schema com bruto, job FAILED e sem lote."""
        body = {"environment": environment, "baseCnpj": base_cnpj, "jobId": str(UUID(str(job_id))),
                "schemaVersions": dict(schema_versions)}
        return ReprocessJob.model_validate(await self._call("POST", "/rfb-history/reprocess-jobs", body))

    async def rfb_history_status(self, environment: str, base_cnpj: str) -> HistoryStatus:
        params = {"environment": environment, "baseCnpj": base_cnpj}
        return HistoryStatus.model_validate(await self._call("GET", "/rfb-history/status", params=params))

    async def rfb_history_context(self, lease: JobLease) -> BackfillContext | ReprocessContext:
        """Contexto do job do histórico reclamado (só com o lease vigente). Conflict LEASE_LOST/SCOPE_MISMATCH."""
        data = await self._job_call("history_context", lease.jobId, "POST",
                                    f"/rfb-history/jobs/{lease.jobId}/context", lease.holder())
        kind = data.get("kind") if isinstance(data, dict) else None
        if kind == "RFB_BACKFILL":
            return BackfillContext.model_validate(data)
        return ReprocessContext.model_validate(data)

    async def rfb_history_backfill(self, lease: JobLease, batch_id: str, historico: HistoricoIn) -> BackfillOutcome:
        """Grava o histórico do lote com paridade (201), só conclui se já existe (200) ou registra o drift de paridade
        e encerra o job (200 DRIFT). Conflict LEASE_LOST/SCOPE_MISMATCH sem gravar."""
        body = {"lease": lease.promotion(), "batchId": str(UUID(batch_id)),
                "historico": historico.model_dump(mode="json")}
        return BackfillOutcome.model_validate(await self._job_call(
            "history_backfill", lease.jobId, "POST", "/rfb-history/backfill", body, timeout=45.0))

    async def rfb_history_drift(self, lease: JobLease, codigo: str, caminho: str | None = None) -> DriftOutcome:
        """Desfecho terminal sem gravação: drift do histórico e job encerrado (backfill FAILED; reprocessamento
        SUCCEEDED com {codigo, rejectionPath, schemaVersion})."""
        body: dict[str, Any] = {**lease.holder(), "codigo": codigo}
        if caminho is not None:
            body["caminho"] = caminho
        return DriftOutcome.model_validate(await self._job_call(
            "history_drift", lease.jobId, "POST", f"/rfb-history/jobs/{lease.jobId}/drift", body))

    async def rfb_monitoring(self) -> dict[str, Any]:
        """SPEC 06F-4: agregados de monitoramento (somente leitura). O chamador revalida o corpo inteiro."""
        try:
            data = await self._call("GET", "/rfb-monitoring")
        except ValueError as error:  # corpo que não é JSON
            raise PersistenceError("Resposta inesperada do monitoramento") from error
        if not isinstance(data, dict):
            raise PersistenceError("Resposta inesperada do monitoramento")
        return data


def get_persistence() -> Persistence:
    return Persistence()
