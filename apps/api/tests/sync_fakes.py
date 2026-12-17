"""Persistência em memória com a mesma máquina de estados da sincronização do serviço TypeScript (SPEC 02A).

Espelha: criação com cota, claim com lease/fencing, open-intent, transições, download imediato/retry e fail. Relógio
controlado pelo teste (`advance`). Somente dados sintéticos.

SPEC 06F: também espelha a leitura da configuração da Receita (`GET /internal/v1/rfb-config/current` e
`/versions/{v}`): `config_versions` é a tabela append-only `RfbConfigVersion` (seed v1), `add_config` grava uma versão
nova e `config_down` simula a persistência fora. SPEC 06F-1: a criação grava `configVersion` (nulo = 1) na solicitação
e no job e, quando informada, confere-a contra a vigente depois da repetição idempotente (409 CONFIG_DESATUALIZADA);
`rfb_config_set_environment` espelha `POST /internal/v1/rfb-config/environment`.

Limite de 4 falhas seguidas (Job.checkpoint.falhas, igual a jobs.ts/syncs.ts): conta fail retentável, lease vencido
retomado, DOWNLOAD_RETRY (exceto espera de host), RATE_LIMITED e POLLED com 429; zera em OPENED, POLLED sem 429 e
SITUACAO_CONCLUIDA; `adiar_ate` não conta. Na 4ª o job termina FAILED e a solicitação é encerrada (`_encerrar`).

SPEC 06F-2: espelha as escritas de caminhos e hosts (mesma regra de `appendVersion`: versão base, sem mudança = a
vigente, wake dos jobs do mesmo ambiente e host), os hosts observados, os pendentes, o histórico e
`GET /internal/v1/rfb-credentials/usable` (`unusable_credentials` e `credential_check_down`).
"""
import copy
import hashlib
import uuid
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Any

from cbs.batches import BatchRegistration, SourceBatchIn
from cbs.coverage import Declaration
from cbs.jobs import ClaimedJob, JobLease
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, QuotaExhausted, Rejected
from cbs.rfb_config import HOST_NOT_CONFIRMED, MAX_HOSTS, valid_api_path, valid_download_host, valid_token_path
from cbs.syncs import OpenIntent, QuotaView, SyncCreateIn, SyncRegistration, SyncView, TransitionIn

# Seed v1 da migration 202612150001 (SPEC 06F): QAS ativo, caminhos padrão da 06E e nenhum host autorizado.
SEED_CONFIG: dict[str, Any] = {
    "version": 1, "activeEnvironment": "homologacao",
    "homologacaoApiPath": "/prr-apuracao-cbs/v2", "homologacaoTokenPath": "/token",
    "producaoApiPath": "/apuracao-cbs/v2", "producaoTokenPath": "/token",
    "homologacaoDownloadHosts": [], "producaoDownloadHosts": [], "change": "SEED", "actorUserId": None,
    "subjectEnvironment": None, "subjectHost": None, "createdAt": "2026-12-04T12:00:00Z",
}
SYNTHETIC_ADMIN = "00000000-0000-4000-8000-00000000ad01"

QUOTA_TZ = timezone(timedelta(hours=-3))  # America/Sao_Paulo sem horário de verão
OPENING = ("ABRINDO",)
POLLING = ("PENDENTE", "EM_PROCESSAMENTO")
TRANSITIONS: dict[str, tuple[str, ...]] = {
    "OPENED": OPENING, "ABERTURA_INCERTA": OPENING, "OPEN_REJECTED": OPENING, "RATE_LIMITED": OPENING,
    "POLLED": POLLING, "SITUACAO_CONCLUIDA": POLLING, "SITUACAO_ERRO": POLLING, "SITUACAO_EXPIRADA": POLLING,
    "DEADLINE_EXCEEDED": POLLING, "DOWNLOAD_RETRY": ("CONCLUIDA",),
    "DOWNLOAD_REJECTED": ("CONCLUIDA",), "DOWNLOAD_EXPIRED": ("CONCLUIDA",),
    "LOCAL_REJECTED": ("SOLICITADA", "COTA_ESGOTADA"),
}


MAX_FALHAS = 4
ESGOTADAS = "RFB_TENTATIVAS_ESGOTADAS"
OPEN_STATES = ("SOLICITADA", "COTA_ESGOTADA", "PENDENTE", "EM_PROCESSAMENTO")


def clamp(seconds: int) -> int:
    return min(max(seconds, 30), 300)


def falhas_of(job: dict[str, Any]) -> int:
    value = (job.get("checkpoint") or {}).get("falhas", 0)
    return value if type(value) is int and value >= 0 else 0


def set_falhas(job: dict[str, Any], value: int | None) -> None:
    """None = zera (remove a chave)."""
    checkpoint = dict(job.get("checkpoint") or {})
    if value is None:
        checkpoint.pop("falhas", None)
    else:
        checkpoint["falhas"] = value
    job["checkpoint"] = checkpoint


class FakeSyncStore(Persistence):
    def __init__(self, *args: Any, daily_limit: int = 2, **kwargs: Any) -> None:
        super().__init__("http://fake", "fake")
        self.now = datetime(2026, 12, 4, 13, 0, tzinfo=UTC)
        self.daily_limit = daily_limit
        self.requests: dict[str, dict[str, Any]] = {}
        self.jobs: dict[str, dict[str, Any]] = {}
        self.reservations: list[dict[str, Any]] = []
        self.claims: list[list[str]] = []
        self.correlations: list[str | None] = []
        self.batches: dict[str, SourceBatchIn] = {}
        # SPEC 02C: declarações de cobertura append-only por escopo (env, raiz, feed) e falhas injetadas na promoção.
        self.coverage: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
        self.batch_conflicts: list[str] = []
        self.coverage_reads = 0
        # SPEC 06F: configuração da Receita (append-only) e ambiente pedido em cada claim.
        self.config_versions: list[dict[str, Any]] = [copy.deepcopy(SEED_CONFIG)]
        self.config_down = False
        self.config_reads: list[int | None] = []
        self.claim_environments: list[tuple[tuple[str, ...], str | None]] = []
        # SPEC 06F-2: credencial utilizável por (ambiente, referência); padrão = utilizável.
        self.unusable_credentials: set[tuple[str, str]] = set()
        self.credential_check_down = False
        self.usable_checks: list[tuple[str, str]] = []
        self.user_names: dict[str, str] = {SYNTHETIC_ADMIN: "Admin sintético"}
        # SPEC 06G: o que o worker enviou (transições, falhas e status do lote) para conferir HTTP e motivo.
        self.transitions: list[TransitionIn] = []
        self.fails: list[dict[str, Any]] = []
        self.batch_http: list[int | None] = []

    # ---- configuração da Receita (SPEC 06F) ----

    def add_config(self, **changes: Any) -> dict[str, Any]:
        """Nova versão a partir da vigente (snapshot completo), como a persistência faz sob o lock 727011."""
        row = {**copy.deepcopy(self.config_versions[-1]), "subjectEnvironment": None, "subjectHost": None,
               "actorUserId": SYNTHETIC_ADMIN}
        row.update(copy.deepcopy(changes))
        row["version"] = self.config_versions[-1]["version"] + 1
        row["createdAt"] = self.now.isoformat().replace("+00:00", "Z")
        self.config_versions.append(row)
        return row

    def assert_current_config(self, version: int | None, environment: str) -> None:
        """Mesma regra de rfbConfig.assertCurrentConfig: versão vigente e ambiente ativo, senão CONFIG_DESATUALIZADA."""
        if version is None:
            return
        current = self.config_versions[-1]
        if current["version"] != version or current["activeEnvironment"] != environment:
            raise Conflict("CONFIG_DESATUALIZADA")

    async def rfb_config_set_environment(self, expected_version: int, environment: str, actor_user_id: str
                                         ) -> dict[str, Any]:
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        current = self.config_versions[-1]
        if current["version"] != expected_version:
            raise Conflict("CONFIG_DESATUALIZADA")
        if current["activeEnvironment"] == environment:
            return copy.deepcopy(current)
        return copy.deepcopy(self.add_config(activeEnvironment=environment, change="AMBIENTE",
                                             subjectEnvironment=environment, actorUserId=actor_user_id))

    async def _config_write(self, expected_version: int, plan: Any, after: Any = None) -> dict[str, Any]:
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        current = self.config_versions[-1]
        if current["version"] != expected_version:
            raise Conflict("CONFIG_DESATUALIZADA")
        patch = plan(current)
        if patch is None:
            return copy.deepcopy(current)
        row = self.add_config(**patch)
        if after is not None:
            after()
        return copy.deepcopy(row)

    async def rfb_config_set_paths(self, expected_version: int, environment: str, api_path: str, token_path: str,
                                   actor_user_id: str) -> dict[str, Any]:
        if not valid_api_path(environment, api_path) or not valid_token_path(token_path):
            raise Rejected("PATH_INVALID")

        def plan(current: dict[str, Any]) -> dict[str, Any] | None:
            if current[f"{environment}ApiPath"] == api_path and current[f"{environment}TokenPath"] == token_path:
                return None
            return {f"{environment}ApiPath": api_path, f"{environment}TokenPath": token_path, "change": "ENDERECOS",
                    "subjectEnvironment": environment, "actorUserId": actor_user_id}
        return await self._config_write(expected_version, plan)

    def _observed(self, environment: str) -> set[str]:
        return {r["downloadHost"] for r in self.requests.values()
                if r["environment"] == environment and r.get("downloadHost")}

    def _waiting(self, environment: str, host: str) -> list[dict[str, Any]]:
        return [job for job in self.jobs.values()
                if job["environment"] == environment and job["state"] == "QUEUED"
                and job.get("errorCode") == HOST_NOT_CONFIRMED
                and self.requests[job["syncRequestId"]].get("downloadHost") == host]

    async def rfb_config_authorize_host(self, expected_version: int, environment: str, host: str,
                                        actor_user_id: str) -> dict[str, Any]:
        if not valid_download_host(host):
            raise Rejected("HOST_NOT_OBSERVED")
        key = f"{environment}DownloadHosts"

        def plan(current: dict[str, Any]) -> dict[str, Any] | None:
            if host in current[key]:
                return None
            if host not in self._observed(environment):
                raise Rejected("HOST_NOT_OBSERVED")
            if len(current[key]) >= MAX_HOSTS:
                raise Conflict("HOST_LIMIT")
            return {key: sorted([*current[key], host]), "change": "HOST_AUTORIZADO",
                    "subjectEnvironment": environment, "subjectHost": host, "actorUserId": actor_user_id}

        def wake() -> None:
            for job in self._waiting(environment, host):
                job["nextAttemptAt"] = self.now
                self.requests[job["syncRequestId"]]["nextAttemptAt"] = self.now
        return await self._config_write(expected_version, plan, wake)

    async def rfb_config_revoke_host(self, expected_version: int, environment: str, host: str,
                                     actor_user_id: str) -> dict[str, Any]:
        key = f"{environment}DownloadHosts"

        def plan(current: dict[str, Any]) -> dict[str, Any] | None:
            if host not in current[key]:
                return None
            return {key: [item for item in current[key] if item != host], "change": "HOST_REVOGADO",
                    "subjectEnvironment": environment, "subjectHost": host, "actorUserId": actor_user_id}
        return await self._config_write(expected_version, plan)

    async def rfb_config_observed_hosts(self, environment: str) -> list[dict[str, Any]]:
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        authorized = self.config_versions[-1][f"{environment}DownloadHosts"]
        hosts = sorted(self._observed(environment) | set(authorized))
        return [{"host": host, "authorized": host in authorized, "authorizable": valid_download_host(host),
                 "waiting": len(self._waiting(environment, host))} for host in hosts]

    async def rfb_config_pending(self) -> dict[str, Any]:
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        counts = {"homologacao": 0, "producao": 0}
        for job in self.jobs.values():
            if job["state"] in ("QUEUED", "RUNNING") and job["environment"] in counts:
                counts[job["environment"]] += 1
        return counts

    async def rfb_config_history(self, before: int | None, limit: int) -> dict[str, Any]:
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        rows = [row for row in reversed(self.config_versions) if before is None or row["version"] < before]
        page = rows[:limit]
        items = [{"version": row["version"], "createdAt": row["createdAt"], "change": row["change"],
                  "activeEnvironment": row["activeEnvironment"], "subjectEnvironment": row["subjectEnvironment"],
                  "subjectHost": row["subjectHost"], "actorName": self.user_names.get(row["actorUserId"] or "")}
                 for row in page]
        return {"items": items, "next": page[-1]["version"] if len(rows) > limit else None}

    async def rfb_credential_usable(self, environment: str, credential_ref: str) -> bool:
        self.usable_checks.append((environment, credential_ref))
        if self.credential_check_down:
            raise PersistenceError("Persistência indisponível")
        return (environment, credential_ref) not in self.unusable_credentials

    async def rfb_config_current(self) -> dict[str, Any]:
        self.config_reads.append(None)
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        return copy.deepcopy(self.config_versions[-1])

    async def rfb_config_version(self, version: int) -> dict[str, Any]:
        self.config_reads.append(version)
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        found = next((row for row in self.config_versions if row["version"] == version), None)
        if found is None:
            raise NotFound()
        return copy.deepcopy(found)

    # ---- relógio e utilidades ----

    def advance(self, seconds: float) -> None:
        self.now += timedelta(seconds=seconds)

    def bucket_date(self) -> date:
        return self.now.astimezone(QUOTA_TZ).date()

    def next_bucket_at(self) -> datetime:
        start = datetime.combine(self.bucket_date() + timedelta(days=1), datetime.min.time(), QUOTA_TZ)
        return start.astimezone(UTC)

    def _bucket(self, request: dict[str, Any]) -> list[dict[str, Any]]:
        return [r for r in self.reservations if r["environment"] == request["environment"]
                and r["credentialRef"] == request["credentialRef"] and r["feed"] == request["feed"]]

    def _blocked_until(self, request: dict[str, Any], extra_used: int = 0) -> datetime | None:
        bucket = self._bucket(request)
        used = sum(1 for r in bucket if r["bucketDate"] == self.bucket_date()) + extra_used
        suspended = max((r["suspendedUntil"] for r in bucket
                         if r["suspendedUntil"] is not None and r["suspendedUntil"] > self.now), default=None)
        full = used >= self.daily_limit
        if full and suspended:
            return max(self.next_bucket_at(), suspended)
        if full:
            return self.next_bucket_at()
        return suspended

    def job_of(self, request_id: str) -> dict[str, Any]:
        return next(job for job in self.jobs.values() if job["syncRequestId"] == request_id)

    def request_of(self, job_id: str) -> dict[str, Any]:
        return self.requests[self.jobs[job_id]["syncRequestId"]]

    # ---- criação e leitura ----

    async def create_sync(self, body: SyncCreateIn, correlation_id: str | None = None) -> SyncRegistration:
        self.correlations.append(correlation_id)
        same_key = [r for r in self.requests.values() if r["environment"] == body.environment
                    and r["credentialRef"] == body.credentialRef and r["idempotencyKey"] == body.idempotencyKey]
        if same_key:
            found = same_key[0]
            if found["baseCnpj"] != body.baseCnpj or found["feed"] != body.feed:
                raise Conflict("IDEMPOTENCY_CONFLICT")
            return SyncRegistration(requestId=found["id"], jobId=self.job_of(found["id"])["id"], state=found["state"],
                                    created=False)
        self.assert_current_config(body.configVersion, body.environment)
        candidate = {"environment": body.environment, "credentialRef": body.credentialRef, "feed": body.feed}
        pending = sum(1 for r in self.requests.values() if r["state"] == "SOLICITADA"
                      and all(r[k] == v for k, v in candidate.items()))
        blocked = self._blocked_until(candidate, pending)
        if blocked:
            raise QuotaExhausted(blocked)
        request_id, job_id = str(uuid.uuid4()), str(uuid.uuid4())
        self.requests[request_id] = {
            "id": request_id, **candidate, "baseCnpj": body.baseCnpj, "idempotencyKey": body.idempotencyKey,
            "state": "SOLICITADA", "ticket": None, "etaSeconds": None, "errorCode": None, "remoteOpenedAt": None,
            "concludedAt": None, "nextAttemptAt": self.now, "updatedAt": self.now, "remoteErrorCode": None,
            "configVersion": body.configVersion,
        }
        self.jobs[job_id] = {
            "id": job_id, "kind": "SYNC_FEED", "environment": body.environment, "baseCnpj": body.baseCnpj,
            "idempotencyKey": f"sync-{request_id}", "payloadHash": hashlib.sha256(job_id.encode()).hexdigest(),
            "payload": {"feed": body.feed, "credentialRef": body.credentialRef}, "state": "QUEUED", "version": 0,
            "attempts": 0, "maxAttempts": 64, "nextAttemptAt": self.now, "leaseOwner": None, "leaseUntil": None,
            "step": None, "checkpoint": None, "stagingSha256": None, "result": None, "errorCode": None,
            "retryable": None, "finishedAt": None, "correlationId": correlation_id, "syncRequestId": request_id,
            "createdAt": self.now, "updatedAt": self.now, "configVersion": body.configVersion,
        }
        return SyncRegistration(requestId=request_id, jobId=job_id, state="SOLICITADA", created=True)

    def view(self, job_id: str) -> SyncView:
        job = self.jobs[job_id]
        request = self.requests[job["syncRequestId"]]
        opened = request["remoteOpenedAt"]
        return SyncView.model_validate({
            "requestId": request["id"], "jobId": job_id, "environment": request["environment"],
            "baseCnpj": request["baseCnpj"], "feed": request["feed"], "state": request["state"],
            "ticket": request["ticket"], "etaSeconds": request["etaSeconds"], "errorCode": request["errorCode"],
            "downloadHost": request.get("downloadHost"), "remoteOpenedAt": opened,
            "concludedAt": request["concludedAt"],
            "elapsedSeconds": None if opened is None else int((self.now - opened).total_seconds()),
            "downloadElapsedSeconds": None if request["concludedAt"] is None
            else int((self.now - request["concludedAt"]).total_seconds()),
            "nextAttemptAt": job["nextAttemptAt"] if job["state"] == "QUEUED"
            else request["nextAttemptAt"] if request["errorCode"] == "RFB_TOKEN_COTA_ENCERRADA" else None,
            "updatedAt": request["updatedAt"],
            "job": {key: job[key] for key in ("state", "attempts", "maxAttempts", "version", "step", "errorCode",
                                               "retryable", "correlationId")},
        })

    async def get_sync(self, job_id, environment, base_cnpj, correlation_id=None) -> SyncView:
        self.correlations.append(correlation_id)
        job = self.jobs.get(str(job_id))
        if job is None or job["environment"] != environment or job["baseCnpj"] != base_cnpj:
            raise NotFound()
        return self.view(str(job_id))

    async def sync_quota(self, environment, credential_ref, feed) -> QuotaView:
        bucket = self._bucket({"environment": environment, "credentialRef": credential_ref, "feed": feed})
        today = [r for r in bucket if r["bucketDate"] == self.bucket_date()]
        outcomes = {name: sum(1 for r in today if r["outcome"] == name)
                    for name in ("RESERVED", "ACCEPTED", "UNCERTAIN", "REJECTED")}
        return QuotaView(bucketDate=self.bucket_date().isoformat(), tz="America/Sao_Paulo", limit=self.daily_limit,
                         used=len(today), byOutcome=outcomes)

    # ---- fila (01B) ----

    async def claim_job(self, worker_id, kinds, lease_seconds=60, environment=None, base_cnpj=None):
        self.claims.append(list(kinds))
        self.claim_environments.append((tuple(kinds), environment))
        # Igual ao jobs.ts: environment nulo = qualquer ambiente, inclusive demo (por isso o worker real nunca o omite).
        environments = None if environment is None else {environment}
        for job in self.jobs.values():
            expired = job["state"] == "RUNNING" and job["leaseUntil"] < self.now
            sync = job["kind"] == "SYNC_FEED"
            exhausted = sync and falhas_of(job) >= MAX_FALHAS - 1
            if expired and (job["attempts"] >= job["maxAttempts"] or exhausted):
                if sync:
                    set_falhas(job, falhas_of(job) + 1)
                job.update(state="FAILED", errorCode="JOB_ABANDONED", retryable=False, leaseOwner=None, leaseUntil=None,
                           finishedAt=self.now, version=job["version"] + 1)
                if sync:
                    self._encerrar(job, ESGOTADAS if exhausted else "JOB_ABANDONED")
        eligible = [job for job in self.jobs.values() if job["kind"] in kinds
                    and (environments is None or job["environment"] in environments) and (
            (job["state"] == "QUEUED" and job["nextAttemptAt"] <= self.now)
            or (job["state"] == "RUNNING" and job["leaseUntil"] < self.now and job["attempts"] < job["maxAttempts"]))]
        if not eligible:
            return None
        job = min(eligible, key=lambda j: (j["nextAttemptAt"], j["createdAt"]))
        if job["state"] == "RUNNING" and job["kind"] == "SYNC_FEED":
            set_falhas(job, falhas_of(job) + 1)
        job.update(state="RUNNING", leaseOwner=worker_id, leaseUntil=self.now + timedelta(seconds=lease_seconds),
                   attempts=job["attempts"] + 1, version=job["version"] + 1, updatedAt=self.now)
        return ClaimedJob.model_validate(job)

    def _holding(self, lease: JobLease) -> dict[str, Any]:
        job = self.jobs.get(str(lease.jobId))
        if (job is None or job["state"] != "RUNNING" or job["leaseOwner"] != lease.owner
                or job["version"] != lease.version or job["leaseUntil"] <= self.now):
            raise Conflict("LEASE_LOST")
        return job

    def _requeue(self, job: dict[str, Any], seconds: float, step: str, polls: str = "keep") -> None:
        checkpoint = job["checkpoint"]
        if polls == "reset":
            checkpoint = {"polls": 0}
        elif polls == "increment":
            checkpoint = {"polls": (checkpoint or {}).get("polls", 0) + 1}
        job.update(state="QUEUED", leaseOwner=None, leaseUntil=None, nextAttemptAt=self.now + timedelta(seconds=seconds),
                   attempts=max(job["attempts"] - 1, 0), step=step, checkpoint=checkpoint, errorCode=None,
                   retryable=None, updatedAt=self.now)

    def _fail(self, job: dict[str, Any], code: str) -> None:
        job.update(state="FAILED", errorCode=code, retryable=False, finishedAt=self.now, version=job["version"] + 1,
                   leaseOwner=None, leaseUntil=None, updatedAt=self.now)

    def _encerrar(self, job: dict[str, Any], code: str) -> None:
        """Mesma regra de encerrarSolicitacao (jobs.ts)."""
        request = self.requests.get(job.get("syncRequestId") or "")
        if request is None:
            return
        if request["state"] == "ABRINDO":
            request.update(state="ABERTURA_INCERTA", errorCode="ABERTURA_INCERTA", nextAttemptAt=None, updatedAt=self.now)
            self._resolve(request, "UNCERTAIN")
        elif request["state"] in OPEN_STATES:
            request.update(state="ERRO", errorCode=code, nextAttemptAt=None, updatedAt=self.now)
        elif request["state"] == "CONCLUIDA":
            request.update(errorCode=code, nextAttemptAt=None, updatedAt=self.now)

    async def fail_job(self, lease: JobLease, error_code: str, retryable: bool, *, http_status: int | None = None,
                       motivo: str | None = None, adiar_ate: datetime | None = None):
        job = self._holding(lease)
        self.fails.append({"code": error_code, "http_status": http_status, "motivo": motivo, "adiar_ate": adiar_ate})
        sync = job["kind"] == "SYNC_FEED"
        if adiar_ate is not None:
            if not sync or not retryable:
                raise PersistenceError("Persistência respondeu 400")
            when = min(max(adiar_ate, self.now + timedelta(seconds=30)), self.now + timedelta(days=1))
            job.update(state="QUEUED", nextAttemptAt=when, leaseOwner=None, leaseUntil=None, errorCode=error_code,
                       retryable=True, attempts=max(job["attempts"] - 1, 0), updatedAt=self.now)
            return
        exhausted = False
        if sync and retryable:
            set_falhas(job, falhas_of(job) + 1)
            exhausted = falhas_of(job) >= MAX_FALHAS
        if retryable and not exhausted and job["attempts"] < job["maxAttempts"]:
            delay = min(30 * 2 ** (job["attempts"] - 1), 900)
            job.update(state="QUEUED", nextAttemptAt=self.now + timedelta(seconds=delay), leaseOwner=None,
                       leaseUntil=None, errorCode=error_code, retryable=True, updatedAt=self.now)
        else:
            job.update(state="FAILED", finishedAt=self.now, version=job["version"] + 1, leaseOwner=None,
                       leaseUntil=None, errorCode=error_code, retryable=retryable, updatedAt=self.now)
            if sync:
                self._encerrar(job, ESGOTADAS if exhausted else error_code)

    async def complete_job(self, lease: JobLease, result: dict[str, Any] | None = None):
        job = self._holding(lease)
        job.update(state="SUCCEEDED", result=result, version=job["version"] + 1, finishedAt=self.now, leaseOwner=None,
                   leaseUntil=None, errorCode=None, retryable=None, updatedAt=self.now)

    def add_token_test(self, credential_ref: str, base_cnpj: str = "99900001", environment: str = "producao") -> str:
        """SPEC 06D: job RFB_TOKEN_TEST (uma tentativa) criado no relógio do fake (06E: ambiente real informado)."""
        job_id = str(uuid.uuid4())
        self.jobs[job_id] = {
            "id": job_id, "kind": "RFB_TOKEN_TEST", "environment": environment, "baseCnpj": base_cnpj,
            "idempotencyKey": f"teste-{job_id}", "payloadHash": hashlib.sha256(job_id.encode()).hexdigest(),
            "payload": {"credentialRef": credential_ref}, "state": "QUEUED", "version": 0, "attempts": 0,
            "maxAttempts": 1, "nextAttemptAt": self.now, "leaseOwner": None, "leaseUntil": None, "step": None,
            "checkpoint": None, "stagingSha256": None, "result": None, "errorCode": None, "retryable": None,
            "finishedAt": None, "correlationId": None, "syncRequestId": None, "createdAt": self.now,
            "updatedAt": self.now, "configVersion": None,
        }
        return job_id

    async def heartbeat_job(self, lease: JobLease, lease_seconds: int = 60):
        job = self._holding(lease)
        job["leaseUntil"] = self.now + timedelta(seconds=lease_seconds)
        self.heartbeats = [*getattr(self, "heartbeats", []), lease_seconds]

    async def register_source_batch(self, batch: SourceBatchIn, lease: JobLease | None = None, *,
                                    http_status: int | None = None):
        job = self._holding(lease) if lease is not None else None
        self.batch_http.append(http_status)
        if lease is not None and job["syncRequestId"] != str(batch.requestId):
            raise Conflict("SCOPE_MISMATCH")
        if self.batch_conflicts:
            raise Conflict(self.batch_conflicts.pop(0))
        existing = next((item for item in self.batches.values()
                         if item.sha256 == batch.sha256 and item.environment == batch.environment
                         and item.baseCnpj == batch.baseCnpj and item.origin == batch.origin), None)
        if existing is not None:
            batch_id = next(key for key, value in self.batches.items() if value is existing)
            created = False
        else:
            batch_id = str(uuid.uuid4())
            if batch.coverage is not None:
                self._declare(batch, batch_id)
            self.batches[batch_id] = batch
            created = True
        if job is not None:
            request = self.requests[job["syncRequestId"]]
            request.update(errorCode=None, nextAttemptAt=None, updatedAt=self.now)
            job.update(state="SUCCEEDED", result={"batchId": batch_id}, version=job["version"] + 1,
                       finishedAt=self.now, leaseOwner=None, leaseUntil=None, updatedAt=self.now)
        versions = [item.version for item in ()]
        version = max(versions, default=0) + 1
        return BatchRegistration(
            id=batch_id, environment=batch.environment, baseCnpj=batch.baseCnpj, origin=batch.origin,
            sha256=batch.sha256, version=version, created=created, itemCount=len(batch.items),
        )

    def _declare(self, batch: SourceBatchIn, batch_id: str) -> None:
        """Espelha a 02C: basedOnSeq precisa ser a declaração aberta; a anterior é fechada no mesmo instante."""
        history = self.coverage.setdefault((batch.environment, batch.baseCnpj, batch.origin.removeprefix("RFB_")), [])
        current = next((item for item in reversed(history) if item["validTo"] is None), None)
        if batch.coverage.basedOnSeq != (current["seq"] if current else None):
            raise Conflict("COVERAGE_STALE")
        if current is not None:
            current["validTo"] = self.now
        declared = batch.coverage.model_dump(mode="json", exclude={"basedOnSeq"})
        history.append({**declared, "seq": len(history) + 1, "batchId": batch_id, "validFrom": self.now,
                        "validTo": None})

    async def current_coverage(self, environment: str, base_cnpj: str, feed: str) -> Declaration | None:
        self.coverage_reads += 1
        history = self.coverage.get((environment, base_cnpj, feed), [])
        current = next((item for item in reversed(history) if item["validTo"] is None), None)
        return None if current is None else Declaration.model_validate(current)

    # ---- sincronização (02A) ----

    async def open_intent(self, lease: JobLease) -> OpenIntent:
        job = self.jobs.get(str(lease.jobId))
        if job is None:
            raise NotFound()
        job = self._holding(lease)
        request = self.requests[job["syncRequestId"]]
        if request["state"] not in ("SOLICITADA", "COTA_ESGOTADA"):
            raise Conflict("OPEN_NOT_ALLOWED")
        blocked = self._blocked_until(request)
        if blocked:
            retry_at = blocked + timedelta(seconds=60)
            request.update(state="COTA_ESGOTADA", nextAttemptAt=retry_at, updatedAt=self.now)
            job.update(state="QUEUED", leaseOwner=None, leaseUntil=None, nextAttemptAt=retry_at,
                       attempts=max(job["attempts"] - 1, 0), step="AGUARDA_COTA", updatedAt=self.now)
            raise QuotaExhausted(blocked)
        slots = [r["slot"] for r in self._bucket(request) if r["bucketDate"] == self.bucket_date()]
        slot = max(slots, default=0) + 1
        live = [r for r in self.reservations if r["requestId"] == request["id"] and r["outcome"] != "REJECTED"]
        assert not live and slot <= 4, "índice parcial/CHECK do banco seriam violados"
        self.reservations.append({
            "requestId": request["id"], "environment": request["environment"], "credentialRef": request["credentialRef"],
            "feed": request["feed"], "bucketDate": self.bucket_date(), "slot": slot, "outcome": "RESERVED",
            "suspendedUntil": None,
        })
        request.update(state="ABRINDO", nextAttemptAt=None, errorCode=None, remoteErrorCode=None, updatedAt=self.now)
        job.update(step="ABRINDO", updatedAt=self.now)
        return OpenIntent(slot=slot, bucketDate=self.bucket_date().isoformat())

    def _resolve(self, request: dict[str, Any], outcome: str, suspend: int | None = None) -> None:
        for reservation in self.reservations:
            if reservation["requestId"] == request["id"] and reservation["outcome"] == "RESERVED":
                reservation["outcome"] = outcome
                reservation["suspendedUntil"] = None if suspend is None else self.now + timedelta(seconds=suspend)

    async def transition_sync(self, lease: JobLease, transition: TransitionIn) -> SyncView:
        job = self._holding(lease)
        self.transitions.append(transition)
        request = self.requests[job["syncRequestId"]]
        outcome = transition.outcome
        if request["state"] not in TRANSITIONS[outcome]:
            raise Conflict("TRANSITION_NOT_ALLOWED")
        if outcome == "DEADLINE_EXCEEDED" and not (self.now - request["remoteOpenedAt"]).total_seconds() > 240 * 60:
            raise Conflict("TRANSITION_NOT_ALLOWED")
        if outcome == "OPENED" and any(r["ticket"] == transition.ticket and r["credentialRef"] == request["credentialRef"]
                                       for r in self.requests.values()):
            raise Conflict("TICKET_CONFLICT")
        if transition.liberaEm is not None and not (
                outcome == "LOCAL_REJECTED" and transition.errorCode == "RFB_TOKEN_COTA_ENCERRADA"):
            raise PersistenceError("Persistência respondeu 400")
        prior = falhas_of(job)
        mode, cause = "keep", ""
        if outcome in ("OPENED", "SITUACAO_CONCLUIDA") or (outcome == "POLLED" and transition.httpStatus != 429):
            mode = "zero"
        elif outcome in ("RATE_LIMITED", "POLLED"):
            mode, cause = "count", "RFB_LIMITE_REQUISICOES"
        elif outcome == "DOWNLOAD_RETRY" and transition.errorCode != HOST_NOT_CONFIRMED:
            mode, cause = "count", transition.errorCode
        eta = None if transition.etaSeconds is None or transition.etaSeconds < 0 else transition.etaSeconds
        request["updatedAt"] = self.now
        if transition.remoteErrorCode is not None:
            request["remoteErrorCode"] = transition.remoteErrorCode
        if outcome == "OPENED":
            delay = clamp(transition.delaySeconds)
            request.update(state="PENDENTE", ticket=transition.ticket, etaSeconds=eta, remoteOpenedAt=self.now,
                           errorCode=None, nextAttemptAt=self.now + timedelta(seconds=delay))
            self._resolve(request, "ACCEPTED")
            self._requeue(job, delay, "AGUARDA_SITUACAO", "reset")
        elif outcome == "ABERTURA_INCERTA":
            request.update(state="ABERTURA_INCERTA", errorCode="ABERTURA_INCERTA", nextAttemptAt=None)
            self._resolve(request, "UNCERTAIN")
            self._fail(job, "ABERTURA_INCERTA")
        elif outcome == "OPEN_REJECTED":
            request.update(state="ERRO", errorCode=transition.errorCode, nextAttemptAt=None)
            self._resolve(request, "REJECTED")
            self._fail(job, transition.errorCode)
        elif outcome == "RATE_LIMITED":
            seconds = transition.retryAfterSeconds
            request.update(state="COTA_ESGOTADA", errorCode=None, nextAttemptAt=self.now + timedelta(seconds=seconds))
            self._resolve(request, "REJECTED", seconds)
            self._requeue(job, seconds, "AGUARDA_COTA")
        elif outcome == "POLLED":
            delay = clamp(transition.delaySeconds)
            request.update(state=transition.situacao, etaSeconds=eta, errorCode=None,
                           nextAttemptAt=self.now + timedelta(seconds=delay))
            self._requeue(job, delay, "AGUARDA_SITUACAO", "increment")
        elif outcome == "SITUACAO_CONCLUIDA":
            request.update(state="CONCLUIDA", etaSeconds=None, errorCode=None, concludedAt=self.now,
                           nextAttemptAt=self.now)
            self._requeue(job, 0, "AGUARDA_DOWNLOAD")
        elif outcome == "DOWNLOAD_RETRY":
            delay = min(max(transition.delaySeconds, 60), 900)
            request.update(state="CONCLUIDA", errorCode=transition.errorCode,
                           nextAttemptAt=self.now + timedelta(seconds=delay))
            if transition.downloadHost is not None:
                request["downloadHost"] = transition.downloadHost
            checkpoint = job["checkpoint"] or {}
            self._requeue(job, delay, "AGUARDA_DOWNLOAD")
            job["checkpoint"] = {**checkpoint, "downloadTries": checkpoint.get("downloadTries", 0) + 1}
            job["errorCode"] = transition.errorCode
            job["retryable"] = True
        elif outcome == "DOWNLOAD_REJECTED":
            request.update(state="CONCLUIDA", errorCode=transition.errorCode, nextAttemptAt=None)
            if transition.rejectionPath is not None:
                request["rejectionPath"] = transition.rejectionPath
            if transition.rejectedSha256 is not None:
                request["rejectedSha256"] = transition.rejectedSha256
            self._fail(job, transition.errorCode)
        elif outcome == "LOCAL_REJECTED":
            request.update(state="ERRO", errorCode=transition.errorCode, nextAttemptAt=transition.liberaEm)
            self._fail(job, transition.errorCode)
        elif outcome == "DOWNLOAD_EXPIRED":
            if transition.errorCode == "RFB_DOWNLOAD_PRAZO_EXCEDIDO" and (
                self.now - request["concludedAt"]
            ).total_seconds() <= 48 * 3600:
                raise Conflict("TRANSITION_NOT_ALLOWED")
            request.update(state="EXPIRADA", errorCode=transition.errorCode, nextAttemptAt=None)
            self._fail(job, transition.errorCode)
        else:
            code = {"SITUACAO_ERRO": transition.errorCode, "SITUACAO_EXPIRADA": "RFB_SITUACAO_EXPIRADA",
                    "DEADLINE_EXCEEDED": "RFB_PROCESSAMENTO_EXCEDIDO"}[outcome]
            state = "EXPIRADA" if outcome == "SITUACAO_EXPIRADA" else "ERRO"
            request.update(state=state, etaSeconds=None, errorCode=code, nextAttemptAt=None)
            self._fail(job, code)
        if mode == "zero":
            set_falhas(job, None)
        elif mode == "count":
            set_falhas(job, prior + 1)
            if prior + 1 >= MAX_FALHAS:
                self._fail(job, cause)
                self._encerrar(job, ESGOTADAS)
        return self.view(job["id"])
