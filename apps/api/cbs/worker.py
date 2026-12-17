"""Worker de sincronização com a Receita (SPEC 02A, ADR 006).

Uma execução (`run_once`) reclama no máximo um job SYNC_FEED e dá um passo da máquina de estados:

- SOLICITADA/COTA_ESGOTADA: obtém o token, registra a intenção (reserva o slot e grava ABRINDO) e só então faz o POST.
- ABRINDO ao reclamar: a intenção existia e o desfecho é desconhecido → ABERTURA_INCERTA, sem POST.
- PENDENTE/EM_PROCESSAMENTO: consulta a situação pelo tíquete gravado (uma vez) e reagenda com backoff limitado.
- CONCLUIDA: pede o link uma vez; host fora da lista autorizada = só o hostname é gravado e nada é baixado
  (SPEC 06D); liberado, baixa, guarda o bruto e promove.

SPEC 06D (modo real, `rfb-worker`): também reclama RFB_TOKEN_TEST (um pedido de token, desfecho no `result`). A
credencial vem do cofre pela `credentialRef` do job. Confirmação humana vence em 15 min pelo relógio do banco
(createdAt × instante do claim): CONFIRMACAO_EXPIRADA sem nenhuma requisição.

SPEC 06F (ADR 018, modo real): cliente e downloader são resolvidos POR JOB (`RealRfb.for_job`) a partir da configuração
no banco, lida a cada passo: caminhos da versão em que o job nasceu, hosts de download da vigente. Configuração
indisponível ou inválida = `fail_job RFB_CONFIG_INDISPONIVEL` retentável, sem nenhuma requisição à Receita. O claim
alterna homologacao e producao e nunca vai sem ambiente (sem ambiente a persistência entrega qualquer um, inclusive demo).

O FastAPI não acessa PostgreSQL: lease, relógio, cota e estados ficam no serviço TypeScript. Logs citam só ação,
jobId e códigos; nunca raiz, tíquete, credencial ou corpo da Receita.
"""
import asyncio
import contextlib
import hashlib
import logging
import os
import re
import signal
import socket
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit

from cbs.batches import BatchItemIn, HistoricoIn, SourceBatchIn
from cbs.coverage import ingestion_declaration
from cbs.historico_rfb import (
    BRUTO_AUSENTE,
    HASH_DIVERGENTE,
    HISTORY_KINDS,
    TIQUETE_AUSENTE,
    BackfillContext,
    ReprocessContext,
)
from cbs.jobs import ClaimedJob, JobLease
from cbs.observability import log_event, reset_correlation, reset_job, set_correlation, set_job
from cbs.persistence import Conflict, Persistence, PersistenceError, QuotaExhausted, Rejected
from cbs.rawstore import RawHashMismatch, RawStore, RawStoreError, build_raw_store
from cbs.rfb import (
    CREDENTIAL_REF,
    FEED_PATHS,
    Opened,
    OpenRejected,
    RateLimited,
    RealRfb,
    RfbClient,
    RfbComponents,
    RfbConfigUnavailable,
    RfbDownloadError,
    RfbStatusError,
    TokenError,
    UncertainOpen,
    build_rfb,
    clear_token_status,
    last_token_status,
)
from cbs.rfb_config import AMBIENTES, HOST_NOT_CONFIRMED
from cbs.rfb_download import DownloadFailure, ObjectDownloader
from cbs.rfb_feeds import FeedCatalog, FeedError, build_feed_catalog
from cbs.rfb_http import http_fields
from cbs.rfb_oficial import OfficialBatch, OfficialCatalog, build_history_catalog
from cbs.syncs import (
    DEADLINE_SECONDS,
    DOWNLOAD_HOST,
    RFB_BASE_CNPJ,
    Jitter,
    SyncView,
    TransitionIn,
    backoff_seconds,
    system_jitter,
)

logger = logging.getLogger("cbs.worker")

LEASE_SECONDS = 60
# SPEC 02H-S3/S4: os dois workers também executam backfill e reprocessamento do seu ambiente (demo no `worker`,
# homologacao/producao no `rfb-worker`); sem rfb-worker, o job de ambiente real fica QUEUED.
WORKER_KINDS = ["SYNC_FEED", *HISTORY_KINDS]
# SPEC 06D: o rfb-worker (modo real) também executa o teste de conexão.
REAL_WORKER_KINDS = ["SYNC_FEED", "RFB_TOKEN_TEST", *HISTORY_KINDS]
CONFIRMATION_SECONDS = 15 * 60
HOST_WAIT_SECONDS = 900
CONFIG_UNAVAILABLE = "RFB_CONFIG_INDISPONIVEL"
# SPEC 06F-2: a persistência não respondeu se a credencial do job segue ATIVA no ambiente; retentável, zero HTTP.
CREDENTIAL_CHECK_UNAVAILABLE = "SERVICE_UNAVAILABLE"
# Recusas de token antes da abertura que não podem prender cota (viram LOCAL_REJECTED, sem HTTP de abertura).
LOCAL_TOKEN_REJECTIONS = frozenset({"RFB_TOKEN_RECUSADO", "RFB_CREDENCIAL_INDISPONIVEL"})
# Orçamento de 2 tokens/h: esgotado (espera, não conta falha) e encerrado (liberação depois do prazo da confirmação).
BUDGET_EXHAUSTED_CODE = "RFB_TOKEN_COTA_ESGOTADA"
BUDGET_CLOSED_CODE = "RFB_TOKEN_COTA_ENCERRADA"
RECORD_ATTEMPTS = 3
DOWNLOAD_WINDOW_SECONDS = 48 * 3600
DOWNLOAD_RETRY_MIN = 60
DOWNLOAD_RETRY_MAX = 900
# SPEC 02C: a declaração de cobertura é recalculada sobre a vigente quando outra promoção vence (COVERAGE_STALE).
COVERAGE_ATTEMPTS = 3
# Rejeições de conteúdo vindas da persistência viram desfecho terminal do download (o bruto já está guardado).
FACT_REJECTIONS = {"DUPLICATE_FACT_KEY": "ARQUIVO_FATO_DUPLICADO", "ORIGIN_IN_FUTURE": "ARQUIVO_DATA_FUTURA"}
# SPEC 02D (D13): o registro de até 20.000 fatos pode levar até 45 s; o lease é estendido antes de gravar.
PROMOTION_LEASE_SECONDS = 120
# SPEC 02H: escrita dupla (EAV + histórico tipado) ligada por padrão; CBS_RFB_HISTORICO_TIPADO=off volta ao corpo
# anterior. Qualquer outro valor impede o boot (sem adivinhar).
HISTORICO_FLAG = "CBS_RFB_HISTORICO_TIPADO"
SCHEMA_INCOMPATIVEL = "ARQUIVO_SCHEMA_INCOMPATIVEL"


def historico_tipado_ligado(env: Mapping[str, str] | None = None) -> bool:
    value = (os.environ if env is None else env).get(HISTORICO_FLAG, "on").strip().lower()
    if value not in ("on", "off"):
        raise ValueError(f"{HISTORICO_FLAG} aceita on ou off")
    return value == "on"


@dataclass(frozen=True)
class JobRfb:
    """Cliente e downloader de UM job: fixos no simulado; resolvidos na configuração do banco no real (SPEC 06F)."""

    client: RfbClient
    downloader: ObjectDownloader | None


class SyncWorker:
    def __init__(
        self, store: Persistence, rfb: RfbClient | None, worker_id: str, lease_seconds: int = LEASE_SECONDS,
        jitter: Jitter = system_jitter, downloader: ObjectDownloader | None = None,
        catalog: FeedCatalog | None = None, raw_store: RawStore | None = None, environment: str | None = None,
        kinds: list[str] | None = None, real: RealRfb | None = None, historico_tipado: bool = True,
        history_catalog: OfficialCatalog | None = None,
    ):
        if real is None and rfb is None:
            raise ValueError("O worker precisa do cliente simulado ou do resolvedor por job do modo real")
        if real is not None and environment is not None and environment not in AMBIENTES:
            raise ValueError("O worker real atende só homologacao e producao")
        self.store = store
        self.rfb = rfb
        self.worker_id = worker_id
        self.lease_seconds = lease_seconds
        self.jitter = jitter
        self.downloader = downloader
        self.catalog = catalog
        self.raw_store = raw_store
        # SPEC 02D (D1): o worker só reclama jobs do seu ambiente; jobs demo nunca vão à Receita real.
        self.environment = environment
        self.kinds = list(kinds or WORKER_KINDS)
        self.real = real
        self.historico_tipado = historico_tipado
        # SPEC 02H-S3: schemas vigentes + anteriores (só o backfill), carregado no primeiro job que precisar.
        self.history_catalog = history_catalog
        # Simulado (e testes legados): cliente e downloader fixos, iguais para todo job.
        self._fixed = None if rfb is None else JobRfb(rfb, downloader)
        # SPEC 06F: o real alterna os dois ambientes reais (ou só o pedido); o simulado mantém o seu.
        self._claim_order: tuple[str | None, ...] = (
            (environment,) if real is None or environment is not None else AMBIENTES)
        self._turn = 0

    @property
    def claim_environments(self) -> tuple[str, ...]:
        """Ambientes pedidos no claim; vazio = sem filtro (só o worker simulado legado, nunca o real)."""
        return tuple(environment for environment in self._claim_order if environment is not None)

    def _log(self, action: str, job_id: str, code: str | None = None, lote: str | None = None) -> str:
        # SPEC 06F-3: JSON com lista permitida (o correlationId do job vem do contexto definido em run_once).
        log_event(logger, logging.INFO, "sync_worker", action=action, job=job_id, code=code, lote=lote)
        return action

    async def _claim(self) -> ClaimedJob | None:
        """Um job do próximo ambiente da vez; se não houver, tenta os demais. Nunca claim sem ambiente no real."""
        order = self._claim_order
        for offset in range(len(order)):
            environment = order[(self._turn + offset) % len(order)]
            job = await self.store.claim_job(self.worker_id, self.kinds, self.lease_seconds, environment=environment)
            if job is not None:
                self._turn = (self._turn + offset + 1) % len(order)
                return job
        return None

    async def _resolve(self, job: ClaimedJob) -> JobRfb | None:
        """Simulado: cliente fixo. Real: configuração lida agora (sem cache); None = indisponível ou inválida."""
        if self.real is None:
            return self._fixed
        try:
            client, downloader = await self.real.for_job(job.environment, job.configVersion)
        except RfbConfigUnavailable:
            return None
        return JobRfb(client, downloader)

    async def run_once(self) -> str | None:
        """Um passo. None quando não há job elegível (nunca espera ativamente)."""
        job = await self._claim()
        if job is None:
            return None
        # SPEC 06F-3: o correlationId do job acompanha cada chamada à persistência (eventos) e cada linha de log.
        correlation = set_correlation(job.correlationId)
        # SPEC 06G: o jobId do passo acompanha o desfecho do token (evento do job, nunca pelo correlationId).
        current = set_job(job.id)
        try:
            return await self._run_claimed(job)
        finally:
            reset_job(current)
            reset_correlation(correlation)

    async def _run_claimed(self, job: ClaimedJob) -> str:
        lease = job.lease()
        try:
            if job.kind in HISTORY_KINDS:
                # SPEC 02H-S3/S4: antes de _resolve: sem configuração, token ou HTTP à Receita.
                return await self._history(job, lease)
            rfb = await self._resolve(job)
            if rfb is None:
                # Zero requisições à Receita; o job volta à fila com backoff (retentável).
                await self.store.fail_job(lease, CONFIG_UNAVAILABLE, True)
                return self._log("config_indisponivel", job.id, CONFIG_UNAVAILABLE)
            if job.kind == "RFB_TOKEN_TEST":
                return await self._token_test(job, lease, rfb)
            return await self._step(job, lease, rfb)
        except QuotaExhausted:
            return self._log("cota_esgotada", job.id)
        except Conflict as error:
            if error.code == "LEASE_LOST":
                return self._log("lease_perdido", job.id, error.code)
            return self._log("conflito", job.id, error.code)

    def _confirmation_expired(self, job: ClaimedJob) -> bool:
        """Modo real: confirmação humana vale 15 min. updatedAt do claim e createdAt vêm do relógio do banco."""
        if job.environment == "demo":
            return False
        return (job.updatedAt - job.createdAt).total_seconds() > CONFIRMATION_SECONDS

    @staticmethod
    def _credential_ref(job: ClaimedJob) -> str:
        value = job.payload.get("credentialRef")
        return value if isinstance(value, str) else ""

    async def _credential_token(self, job: ClaimedJob, rfb: JobRfb) -> str:
        """SPEC 06F-2 (modo real): antes de QUALQUER uso de token, inclusive o que está em cache, confere na
        persistência se a referência do job ainda está ATIVA no ambiente do job. Revogada ou ausente =
        RFB_CREDENCIAL_INDISPONIVEL (terminal); persistência fora = retentável. Nos dois casos, zero HTTP à Receita."""
        ref = self._credential_ref(job)
        if self.real is not None:
            if not CREDENTIAL_REF.fullmatch(ref):
                raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False)
            try:
                usable = await self.store.rfb_credential_usable(job.environment, ref)
            except (PersistenceError, ValueError):
                raise TokenError(CREDENTIAL_CHECK_UNAVAILABLE, True) from None
            if not usable:
                raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False)
        return await rfb.client.token(ref)

    async def _token_test(self, job: ClaimedJob, lease: JobLease, rfb: JobRfb) -> str:
        """Um pedido de token (ou reuso do token vigente). Desfecho no result: código, status HTTP e `error` OAuth."""
        if self._confirmation_expired(job):
            await self.store.complete_job(lease, {"codigo": "CONFIRMACAO_EXPIRADA"})
            return self._log("teste_expirado", job.id, "CONFIRMACAO_EXPIRADA")
        clear_token_status()
        try:
            await self._credential_token(job, rfb)
        except TokenError as error:
            if error.code == CREDENTIAL_CHECK_UNAVAILABLE:
                await self.store.fail_job(lease, error.code, True)
                return self._log("teste_adiado", job.id, error.code)
            result: dict[str, Any] = {"codigo": error.code, **http_fields(error.http_status, error.motivo)}
            if error.oauth_error is not None:
                result["erroOauth"] = error.oauth_error
            await self.store.complete_job(lease, result)
            return self._log("teste_falhou", job.id, error.code)
        # SPEC 06G: com pedido de token nesta execução, o OK leva o status (token em cache = sem status).
        await self.store.complete_job(lease, {"codigo": "OK", **http_fields(last_token_status(), None)})
        return self._log("teste_ok", job.id, "OK")

    async def _step(self, job: ClaimedJob, lease: JobLease, rfb: JobRfb) -> str:
        view = await self.store.get_sync(job.id, job.environment, job.baseCnpj)
        if view.state in ("SOLICITADA", "COTA_ESGOTADA"):
            return await self._open(job, lease, rfb)
        if view.state == "ABRINDO":
            # Intenção persistida sem desfecho gravado: o POST pode ter sido aceito. Nunca repetir.
            await self._record(lease, TransitionIn(outcome="ABERTURA_INCERTA", motivo="REIVINDICADA"))
            return self._log("abertura_incerta", job.id, "REIVINDICADA")
        if view.state in ("PENDENTE", "EM_PROCESSAMENTO"):
            return await self._poll(job, lease, view, rfb)
        if view.state == "CONCLUIDA":
            return await self._download(job, lease, view, rfb)
        await self.store.fail_job(lease, "ESTADO_INCONSISTENTE", False)
        return self._log("inconsistente", job.id)

    async def _record(self, lease: JobLease, transition: TransitionIn) -> SyncView:
        """Grava a transição; repete só falha de transporte da persistência (a transição é condicional)."""
        for attempt in range(RECORD_ATTEMPTS):
            try:
                return await self.store.transition_sync(lease, transition)
            except Conflict:
                raise
            except PersistenceError:
                if attempt == RECORD_ATTEMPTS - 1:
                    raise
                await asyncio.sleep(0.5 * (attempt + 1))
        raise AssertionError("inalcançável")  # pragma: no cover

    @staticmethod
    def _feed(job: ClaimedJob) -> str | None:
        feed = job.payload.get("feed")
        return feed if isinstance(feed, str) and feed in FEED_PATHS else None

    async def _token(self, job: ClaimedJob, lease: JobLease, rfb: JobRfb, opening: bool = False) -> str | None:
        try:
            return await self._credential_token(job, rfb)
        except TokenError as error:
            http = http_fields(error.http_status, error.motivo)
            if error.code == BUDGET_EXHAUSTED_CODE and error.next_eligible_at is not None:
                return await self._token_budget(job, lease, error.next_eligible_at, opening)
            if opening and not error.retryable and error.code in LOCAL_TOKEN_REJECTIONS:
                # SPEC 06D: antes só falhava o job e a solicitação ficava SOLICITADA ocupando a cota pendente.
                await self._record(lease, TransitionIn(outcome="LOCAL_REJECTED", errorCode=error.code, **http))
            else:
                # Cota de token, renovação em voo, cofre ou endpoint indisponível: retentável.
                await self.store.fail_job(lease, error.code, error.retryable, http_status=error.http_status,
                                          motivo=error.motivo)
            self._log("sem_token", job.id, error.code)
            return None

    async def _token_budget(self, job: ClaimedJob, lease: JobLease, release: datetime, opening: bool) -> None:
        """Orçamento de 2 tokens/h esgotado com horário de liberação conhecido (relógio do banco). Zero requisição.

        Abertura cuja liberação passa do prazo de 15 min da confirmação humana: encerra agora (LOCAL_REJECTED
        RFB_TOKEN_COTA_ENCERRADA com `liberaEm`), sem gastar tentativa nem esperar para expirar. Senão o job volta à
        fila para o horário de liberação (`adiar_ate`), sem contar falha seguida nem tentativa."""
        if opening and (release - job.createdAt).total_seconds() > CONFIRMATION_SECONDS:
            await self._record(lease, TransitionIn(outcome="LOCAL_REJECTED", errorCode=BUDGET_CLOSED_CODE,
                                                   liberaEm=release))
            self._log("sem_token", job.id, BUDGET_CLOSED_CODE)
            return
        await self.store.fail_job(lease, BUDGET_EXHAUSTED_CODE, True, adiar_ate=release)
        self._log("sem_token", job.id, BUDGET_EXHAUSTED_CODE)
        return

    async def _open(self, job: ClaimedJob, lease: JobLease, rfb: JobRfb) -> str:
        feed = self._feed(job)
        if feed is None:
            await self.store.fail_job(lease, "PAYLOAD_INVALIDO", False)
            return self._log("payload_invalido", job.id, "PAYLOAD_INVALIDO")
        if not RFB_BASE_CNPJ.fullmatch(job.baseCnpj):
            # D11: job enfileirado antes da 02D com raiz alfanumérica: recusado sem HTTP e sem reservar cota.
            await self._record(lease, TransitionIn(outcome="LOCAL_REJECTED", errorCode="RAIZ_NAO_SUPORTADA_RFB"))
            return self._log("raiz_nao_suportada", job.id, "RAIZ_NAO_SUPORTADA_RFB")
        if self._confirmation_expired(job):
            # SPEC 06D: confirmação humana vencida (inclusive cota esgotada até o dia seguinte): zero requisição.
            await self._record(lease, TransitionIn(outcome="LOCAL_REJECTED", errorCode="CONFIRMACAO_EXPIRADA"))
            return self._log("confirmacao_expirada", job.id, "CONFIRMACAO_EXPIRADA")
        # Token antes da intenção: falha aqui nunca deixa a solicitação em ABRINDO.
        token = await self._token(job, lease, rfb, opening=True)
        if token is None:
            return "sem_token"
        await self.store.open_intent(lease)
        outcome = await rfb.client.open(feed, job.baseCnpj, token)
        # SPEC 06G: status da resposta do POST (None = sem resposta) e motivo fechado em todo desfecho.
        http = http_fields(outcome.http_status, outcome.motivo)
        if isinstance(outcome, Opened):
            transition = TransitionIn(
                outcome="OPENED", ticket=outcome.ticket,
                etaSeconds=-1 if outcome.eta_seconds is None else outcome.eta_seconds,
                delaySeconds=backoff_seconds(0, self.jitter()), **http,
            )
            try:
                await self._record(lease, transition)
            except Conflict as error:
                if error.code != "TICKET_CONFLICT":
                    raise
                await self._record(lease, TransitionIn(
                    outcome="ABERTURA_INCERTA", **http_fields(outcome.http_status, "TICKET_CONFLICT")))
                return self._log("abertura_incerta", job.id, "TICKET_CONFLICT")
            return self._log("aberta", job.id)
        if isinstance(outcome, OpenRejected):
            await self._record(lease, TransitionIn(outcome="OPEN_REJECTED", errorCode=outcome.error_code,
                                                   remoteErrorCode=outcome.remote_code, **http))
            return self._log("rejeitada", job.id, outcome.error_code)
        if isinstance(outcome, RateLimited):
            await self._record(lease, TransitionIn(outcome="RATE_LIMITED", retryAfterSeconds=outcome.retry_after_seconds,
                                                   **http))
            return self._log("limitada", job.id, "RFB_429")
        remote = outcome.remote_code if isinstance(outcome, UncertainOpen) else None
        await self._record(lease, TransitionIn(outcome="ABERTURA_INCERTA", remoteErrorCode=remote, **http))
        return self._log("abertura_incerta", job.id, outcome.reason)

    async def _poll(self, job: ClaimedJob, lease: JobLease, view: SyncView, rfb: JobRfb) -> str:
        if view.elapsedSeconds is not None and view.elapsedSeconds > DEADLINE_SECONDS:
            await self._record(lease, TransitionIn(outcome="DEADLINE_EXCEEDED"))
            return self._log("prazo_excedido", job.id, "RFB_PROCESSAMENTO_EXCEDIDO")
        if view.ticket is None:
            await self.store.fail_job(lease, "ESTADO_INCONSISTENTE", False)
            return self._log("inconsistente", job.id)
        token = await self._token(job, lease, rfb)
        if token is None:
            return "sem_token"
        try:
            status = await rfb.client.status(view.ticket, token)
        except RfbStatusError as error:
            if error.code == "RFB_LIMITE_REQUISICOES" and view.state in ("PENDENTE", "EM_PROCESSAMENTO"):
                # 429 na situação: mesma solicitação, próxima consulta após min(Retry-After, 300 s).
                await self._record(lease, TransitionIn(
                    outcome="POLLED", situacao=view.state, delaySeconds=min(error.retry_after or 300, 300),
                    **http_fields(error.http_status, error.motivo),
                ))
                return self._log("limitada_situacao", job.id, error.code)
            # Consulta é segura de repetir: backoff da 01B, limitado por maxAttempts.
            await self.store.fail_job(lease, error.code, True, http_status=error.http_status, motivo=error.motivo)
            return self._log("falha_consulta", job.id, error.code)
        http = http_fields(status.http_status, status.motivo)
        if status.situacao in ("PENDENTE", "EM_PROCESSAMENTO"):
            polls = _polls(job.checkpoint)
            await self._record(lease, TransitionIn(
                outcome="POLLED", situacao=status.situacao,
                etaSeconds=-1 if status.eta_seconds is None else status.eta_seconds,
                delaySeconds=backoff_seconds(polls + 1, self.jitter()), **http,
            ))
            return self._log("consultada", job.id, status.situacao)
        if status.situacao == "CONCLUIDA":
            await self._record(lease, TransitionIn(outcome="SITUACAO_CONCLUIDA", **http))
            return self._log("concluida", job.id)
        if status.situacao == "ERRO":
            await self._record(lease, TransitionIn(outcome="SITUACAO_ERRO", errorCode="RFB_SITUACAO_ERRO",
                                                   remoteErrorCode=status.remote_code, **http))
            return self._log("situacao_terminal", job.id, "RFB_SITUACAO_ERRO")
        # SPEC 02G: EXPIRADA também traz codigoErro (já saneado pelo cliente; None se fora do padrão de D6).
        await self._record(lease, TransitionIn(outcome="SITUACAO_EXPIRADA", remoteErrorCode=status.remote_code,
                                               **http))
        return self._log("situacao_terminal", job.id, "RFB_SITUACAO_EXPIRADA")

    @staticmethod
    def _download_delay(tries: int, jitter: float) -> int:
        base = min(DOWNLOAD_RETRY_MIN * 2 ** min(tries, 8), DOWNLOAD_RETRY_MAX)
        return min(max(round(base * (1 + jitter)), DOWNLOAD_RETRY_MIN), DOWNLOAD_RETRY_MAX)

    @staticmethod
    def _download_tries(checkpoint: dict[str, Any] | None) -> int:
        value = (checkpoint or {}).get("downloadTries", 0)
        return value if type(value) is int and 0 <= value < 10_000 else 0

    async def _download_retry(self, job: ClaimedJob, lease: JobLease, code: str, http: dict[str, Any] | None = None
                              ) -> str:
        delay = self._download_delay(self._download_tries(job.checkpoint), self.jitter())
        await self._record(lease, TransitionIn(outcome="DOWNLOAD_RETRY", errorCode=code, delaySeconds=delay,
                                               **(http or {})))
        return self._log("download_retentativa", job.id, code)

    async def _expire_download(self, lease: JobLease, code: str, job_id: str, http: dict[str, Any] | None = None
                               ) -> str:
        await self._record(lease, TransitionIn(outcome="DOWNLOAD_EXPIRED", errorCode=code, **(http or {})))
        return self._log("download_expirado", job_id, code)

    async def _wait_host(self, job: ClaimedJob, lease: JobLease, host: str | None,
                         http: dict[str, Any] | None = None) -> str:
        """SPEC 06D: host do armazenamento fora da lista. Só o hostname é gravado; a URL assinada é descartada."""
        await self._record(lease, TransitionIn(
            outcome="DOWNLOAD_RETRY", errorCode=HOST_NOT_CONFIRMED, delaySeconds=HOST_WAIT_SECONDS, downloadHost=host,
            **(http or {}),
        ))
        return self._log("aguarda_host", job.id, HOST_NOT_CONFIRMED)

    async def _download(self, job: ClaimedJob, lease: JobLease, view: SyncView, rfb: JobRfb) -> str:
        downloader = rfb.downloader
        ready = view.ticket is not None and downloader is not None
        ready = ready and self.catalog is not None and self.raw_store is not None
        if not ready or downloader is None:
            await self._record(lease, TransitionIn(
                outcome="DOWNLOAD_REJECTED", errorCode="RFB_SITUACAO_INCONSISTENTE",
            ))
            return self._log("download_inconsistente", job.id)
        if view.downloadElapsedSeconds is not None and view.downloadElapsedSeconds >= DOWNLOAD_WINDOW_SECONDS:
            return await self._expire_download(lease, "RFB_DOWNLOAD_PRAZO_EXCEDIDO", job.id)
        if view.downloadHost is not None and view.downloadHost not in downloader.allowed_hosts:
            # Host já conhecido e ainda não confirmado: nenhuma nova chamada à Receita até a configuração mudar.
            return await self._wait_host(job, lease, None)
        token = await self._token(job, lease, rfb)
        if token is None:
            return "sem_token"
        try:
            link = await rfb.client.download_link(view.ticket, token)
        except RfbDownloadError as error:
            # SPEC 06G: o 404 do link é a resposta que decide; a consulta da situação que segue não o substitui.
            http = http_fields(error.http_status, error.motivo)
            if error.not_found:
                try:
                    status = await rfb.client.status(view.ticket, token)
                except RfbStatusError:
                    return await self._download_retry(job, lease, "RFB_LINK_INDISPONIVEL", http)
                if status.situacao == "EXPIRADA":
                    return await self._expire_download(lease, "RFB_SITUACAO_EXPIRADA", job.id, http)
                if status.situacao != "CONCLUIDA":
                    await self._record(lease, TransitionIn(
                        outcome="DOWNLOAD_REJECTED", errorCode="RFB_SITUACAO_INCONSISTENTE", **http,
                    ))
                    return self._log("download_inconsistente", job.id)
            return await self._download_retry(job, lease, error.code, http)
        link_http = http_fields(link.http_status, None)
        host = _link_host(link.url)
        if host is None:
            await self._record(lease, TransitionIn(outcome="DOWNLOAD_REJECTED", errorCode="DESTINO_INVALIDO",
                                                   **link_http))
            return self._log("download_rejeitado", job.id, "DESTINO_INVALIDO")
        if host not in downloader.allowed_hosts:
            # Checagem antes de downloader.fetch: zero GET ao objeto fora da lista.
            return await self._wait_host(job, lease, host, link_http)
        try:
            data = await downloader.fetch(link)
        except DownloadFailure as error:
            # Sem resposta do armazenamento (destino recusado antes do GET), vale o status do link.
            http = http_fields(error.http_status, error.motivo) or link_http
            if error.retryable:
                return await self._download_retry(job, lease, error.code, http)
            await self._record(lease, TransitionIn(outcome="DOWNLOAD_REJECTED", errorCode=error.code, **http))
            return self._log("download_rejeitado", job.id, error.code)

        # SPEC 06G: daqui em diante a última resposta é o GET do arquivo (200).
        fetched = http_fields(200, None)
        try:
            stored = self.raw_store.put(job.environment, job.baseCnpj, view.feed, data)
        except RawStoreError:
            return await self._download_retry(job, lease, "ARMAZENAMENTO_BRUTO_INDISPONIVEL", fetched)
        try:
            parsed = self.catalog.parse(view.feed, data, view.ticket, job.baseCnpj)
        except FeedError as error:
            if error.retryable:
                await self._record(lease, TransitionIn(
                    outcome="DOWNLOAD_RETRY", errorCode=error.code,
                    delaySeconds=self._download_delay(self._download_tries(job.checkpoint), self.jitter()), **fetched,
                ))
            else:
                # Evidência da recusa: caminho JSON seguro e hash do bruto guardado (nunca o conteúdo). SPEC 02H: a recusa
                # de schema leva a versão do schema vigente (drift de ingestão gravado pela persistência).
                drift = {"schemaVersion": self.catalog.schema_version(view.feed)} if error.code == SCHEMA_INCOMPATIVEL else {}
                await self._record(lease, TransitionIn(
                    outcome="DOWNLOAD_REJECTED", errorCode=error.code, rejectionPath=error.path,
                    rejectedSha256=hashlib.sha256(data).hexdigest(), **drift, **fetched,
                ))
            return self._log("arquivo_rejeitado", job.id, error.code)

        items = self._items(parsed)
        historico = self._historico(parsed)
        # Lote grande: estende o lease antes da gravação (a transação da persistência pode levar até 30 s).
        await self.store.heartbeat_job(lease, PROMOTION_LEASE_SECONDS)
        for attempt in range(COVERAGE_ATTEMPTS):
            # Declaração calculada sobre a vigente; a persistência recusa (COVERAGE_STALE) se outra promoção venceu.
            current = await self.store.current_coverage(job.environment, job.baseCnpj, view.feed)
            batch = SourceBatchIn(
                requestId=view.requestId, environment=job.environment, baseCnpj=job.baseCnpj,
                origin=f"RFB_{view.feed}", sha256=parsed.sha256, schemaVersion=parsed.schema_version,
                generatedAt=parsed.generated_at, recordCount=parsed.record_count, rawRef=stored.ref,
                rawBytes=stored.size, items=items, coverage=ingestion_declaration(current), historico=historico,
            )
            try:
                # SPEC 06G: o status do GET do arquivo vai ao evento CONSULTA_INGERIDA (fora do hash do lote).
                registration = await self.store.register_source_batch(batch, lease, http_status=200)
            except Conflict as error:
                if error.code == "COVERAGE_STALE":
                    if attempt < COVERAGE_ATTEMPTS - 1:
                        continue
                    # Nada foi gravado; o job volta à fila com backoff (o bruto já está guardado).
                    await self.store.fail_job(lease, "COVERAGE_STALE", True, http_status=200)
                    return self._log("cobertura_concorrente", job.id, error.code)
                if error.code == "CLOCK_REGRESSION":
                    await self.store.fail_job(lease, "CLOCK_REGRESSION", True, http_status=200)
                    return self._log("relogio_regrediu", job.id, error.code)
                if error.code in FACT_REJECTIONS:
                    code = FACT_REJECTIONS[error.code]
                    await self._record(lease, TransitionIn(
                        outcome="DOWNLOAD_REJECTED", errorCode=code, rejectedSha256=parsed.sha256, **fetched,
                    ))
                    return self._log("arquivo_rejeitado", job.id, code)
                raise
            except Rejected as error:
                if error.code != "HISTORICO_DIVERGENTE":
                    raise
                # SPEC 02H: itens e histórico do mesmo arquivo divergiram (defeito local): nada gravado, não retentável.
                await self._record(lease, TransitionIn(
                    outcome="DOWNLOAD_REJECTED", errorCode="ARQUIVO_HISTORICO_DIVERGENTE", rejectedSha256=parsed.sha256,
                    **fetched,
                ))
                return self._log("arquivo_rejeitado", job.id, "ARQUIVO_HISTORICO_DIVERGENTE")
            return self._log("baixada", job.id, lote=registration.id)
        raise AssertionError("inalcançável")  # pragma: no cover

    @staticmethod
    def _items(parsed: OfficialBatch) -> list[BatchItemIn]:
        return [
            BatchItemIn(
                ordinal=fact.ordinal, key=fact.item_key, amount=fact.amount, pa=fact.pa, metric=fact.metric,
                originAt=fact.origin_at, originSource=fact.origin_source, origem=fact.origem,
                documento=fact.documento, documentKey=fact.document_key, tipo=fact.tipo,
                numeroDarf=fact.numero_darf, sequencial=fact.sequencial, perspective=fact.perspective,
                sourcePointer=fact.source_pointer, valueSource=fact.value_source,
                attributes=dict(fact.attributes),
            )
            for fact in parsed.facts
        ]

    def _historico(self, parsed: OfficialBatch) -> HistoricoIn | None:
        return (HistoricoIn.model_validate(parsed.historico)
                if self.historico_tipado and parsed.historico is not None else None)

    # ---- SPEC 02H-S3/S4 · backfill e reprocessamento: bruto guardado, nenhuma chamada à Receita ----

    async def _history(self, job: ClaimedJob, lease: JobLease) -> str:
        if self.raw_store is None or self.catalog is None:
            # Worker sem volume do bruto ou catálogo: volta à fila (retentável), nada gravado.
            await self.store.fail_job(lease, "HISTORICO_INDISPONIVEL", True)
            return self._log("historico_indisponivel", job.id, "HISTORICO_INDISPONIVEL")
        context = await self.store.rfb_history_context(lease)
        if isinstance(context, BackfillContext):
            return await self._backfill(job, lease, context, self.raw_store)
        return await self._reprocess(job, lease, context, self.raw_store, self.catalog)

    async def _history_drift(self, job: ClaimedJob, lease: JobLease, code: str, path: str | None = None) -> str:
        await self.store.rfb_history_drift(lease, code, path)
        return self._log("historico_drift", job.id, code)

    @staticmethod
    def _read_raw(raw_store: RawStore, reference: str, expected: str) -> bytes | str:
        """Bruto conferido pelo hash do nome e pelo sha256 esperado; falha = código do drift (nunca o conteúdo)."""
        try:
            data = raw_store.read(reference)
        except RawHashMismatch:
            return HASH_DIVERGENTE
        except RawStoreError:
            return BRUTO_AUSENTE
        return data if hashlib.sha256(data).hexdigest() == expected else HASH_DIVERGENTE

    def _backfill_catalog(self) -> OfficialCatalog:
        if self.history_catalog is None:
            self.history_catalog = build_history_catalog()
        return self.history_catalog

    async def _backfill(self, job: ClaimedJob, lease: JobLease, context: BackfillContext, raw_store: RawStore) -> str:
        """S3: relê o bruto do lote pelo rawRef, confere o sha256 do lote e valida pelo schema DA VERSÃO DO LOTE com o
        tíquete e a raiz originais. A persistência confere a paridade com os fatos do lote e grava (BACKFILL)."""
        if context.rawRef is None:
            return await self._history_drift(job, lease, BRUTO_AUSENTE)
        raw = self._read_raw(raw_store, context.rawRef, context.sha256)
        if isinstance(raw, str):
            return await self._history_drift(job, lease, raw)
        if context.ticket is None:
            return await self._history_drift(job, lease, TIQUETE_AUSENTE)
        try:
            parsed = self._backfill_catalog().parse_version(context.schemaVersion, context.feed, raw, context.ticket,
                                                            job.baseCnpj)
        except FeedError as error:
            return await self._history_drift(job, lease, error.code, error.path)
        await self.store.heartbeat_job(lease, PROMOTION_LEASE_SECONDS)
        outcome = await self.store.rfb_history_backfill(lease, context.batchId,
                                                        HistoricoIn.model_validate(parsed.historico))
        if outcome.resultado == "DRIFT":
            return self._log("historico_drift", job.id, outcome.codigo, lote=context.batchId)
        action = "historico_gravado" if outcome.resultado == "GRAVADO" else "historico_existente"
        return self._log(action, job.id, lote=context.batchId)

    async def _reprocess(self, job: ClaimedJob, lease: JobLease, context: ReprocessContext, raw_store: RawStore,
                         catalog: FeedCatalog) -> str:
        """S4: relê o bruto recusado pelo hash (sem nova consulta), valida pelo schema VIGENTE e promove pela rota do
        lote com o lease deste job. A declaração da ingestão é sempre INDETERMINADA (nunca amplia a cobertura)."""
        if context.rejectedSha256 is None or context.schemaVersion is None:
            await self.store.fail_job(lease, "ESTADO_INCONSISTENTE", False)
            return self._log("inconsistente", job.id)
        if catalog.schema_version(context.feed) != context.schemaVersion:
            # O pedido fixou outro schema vigente (worker e API em versões diferentes): nada gravado; volta à fila
            # com backoff até o worker da mesma versão assumir (limitado por maxAttempts).
            await self.store.fail_job(lease, "SCHEMA_VERSAO_DIVERGENTE", True)
            return self._log("schema_divergente", job.id, "SCHEMA_VERSAO_DIVERGENTE")
        try:
            reference = RawStore.ref(job.environment, job.baseCnpj, context.feed, context.rejectedSha256)
        except RawStoreError:
            return await self._history_drift(job, lease, BRUTO_AUSENTE)
        raw = self._read_raw(raw_store, reference, context.rejectedSha256)
        if isinstance(raw, str):
            return await self._history_drift(job, lease, raw)
        if context.ticket is None:
            return await self._history_drift(job, lease, TIQUETE_AUSENTE)
        try:
            parsed = catalog.parse(context.feed, raw, context.ticket, job.baseCnpj)
        except FeedError as error:
            return await self._history_drift(job, lease, error.code, error.path)
        items = self._items(parsed)
        historico = self._historico(parsed)
        await self.store.heartbeat_job(lease, PROMOTION_LEASE_SECONDS)
        for attempt in range(COVERAGE_ATTEMPTS):
            current = await self.store.current_coverage(job.environment, job.baseCnpj, context.feed)
            batch = SourceBatchIn(
                requestId=context.requestId, environment=job.environment, baseCnpj=job.baseCnpj,
                origin=f"RFB_{context.feed}", sha256=parsed.sha256, schemaVersion=parsed.schema_version,
                generatedAt=parsed.generated_at, recordCount=parsed.record_count, rawRef=reference,
                rawBytes=len(raw), items=items, coverage=ingestion_declaration(current), historico=historico,
            )
            try:
                registration = await self.store.register_source_batch(batch, lease)
            except Conflict as error:
                if error.code == "COVERAGE_STALE" and attempt < COVERAGE_ATTEMPTS - 1:
                    continue
                if error.code in ("COVERAGE_STALE", "CLOCK_REGRESSION"):
                    await self.store.fail_job(lease, error.code, True)
                    return self._log("reprocessamento_adiado", job.id, error.code)
                if error.code in FACT_REJECTIONS:
                    return await self._history_drift(job, lease, FACT_REJECTIONS[error.code])
                raise
            except Rejected as error:
                if error.code != "HISTORICO_DIVERGENTE":
                    raise
                return await self._history_drift(job, lease, "ARQUIVO_HISTORICO_DIVERGENTE")
            return self._log("reprocessada", job.id, lote=registration.id)
        raise AssertionError("inalcançável")  # pragma: no cover


def _link_host(url: str) -> str | None:
    """Hostname do link em minúsculas se casar com o padrão do CHECK; senão None (a URL nunca é gravada nem logada)."""
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return None
    return host if DOWNLOAD_HOST.fullmatch(host) and len(host) <= 253 else None


def _polls(checkpoint: dict[str, Any] | None) -> int:
    value = (checkpoint or {}).get("polls", 0)
    return value if type(value) is int and 0 <= value < 10_000 else 0


def worker_id() -> str:
    raw = f"worker-{socket.gethostname()}-{os.getpid()}"
    return re.sub(r"[^A-Za-z0-9._:-]", "-", raw)[:64]


async def serve(worker: SyncWorker, idle_seconds: float, stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            action = await worker.run_once()
        except PersistenceError:
            log_event(logger, logging.WARNING, "sync_worker", action="persistencia_indisponivel")
            action = None
        except Exception as error:  # noqa: BLE001 — requisito: exceção inesperada nunca derruba o loop
            # Só o tipo vai ao log: a mensagem pode trazer URL, raiz ou corpo. O job fica com o lease até vencer e
            # volta à fila pela persistência (tentativa contada).
            log_event(logger, logging.ERROR, "sync_worker", action="erro_inesperado", tipo=type(error).__name__)
            action = None
        if action is None:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=idle_seconds)


def build_worker(store: Persistence, components: RfbComponents, identity: str) -> SyncWorker:
    # SPEC 06F: no real o cliente é None e o resolvedor por job (`components.real`) é obrigatório.
    kinds = WORKER_KINDS if components.real is None else REAL_WORKER_KINDS
    return SyncWorker(
        store, components.client, identity, downloader=components.downloader, catalog=build_feed_catalog(),
        raw_store=build_raw_store(), environment=components.environment, kinds=kinds, real=components.real,
        historico_tipado=historico_tipado_ligado(),
    )


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    idle = float(os.getenv("CBS_WORKER_IDLE_SECONDS", "5"))
    store = Persistence()
    identity = worker_id()
    components = build_rfb(reservations=store, holder=identity, config_source=store)
    worker = build_worker(store, components, identity)

    async def run() -> None:
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(signum, stop.set)
        # Só chaves permitidas: os tipos e ambientes reclamados ficam fora do log (estão na configuração do serviço).
        log_event(logger, logging.INFO, "sync_worker", action="iniciado")
        await serve(worker, idle, stop)

    asyncio.run(run())


if __name__ == "__main__":
    main()
