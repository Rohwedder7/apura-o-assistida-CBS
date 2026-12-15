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
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from cbs.batches import BatchItemIn, SourceBatchIn
from cbs.coverage import ingestion_declaration
from cbs.jobs import ClaimedJob, JobLease
from cbs.persistence import Conflict, Persistence, PersistenceError, QuotaExhausted
from cbs.rawstore import RawStore, RawStoreError, build_raw_store
from cbs.rfb import (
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
)
from cbs.rfb_config import AMBIENTES
from cbs.rfb_download import DownloadFailure, ObjectDownloader
from cbs.rfb_feeds import FeedCatalog, FeedError, build_feed_catalog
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
WORKER_KINDS = ["SYNC_FEED"]
# SPEC 06D: o rfb-worker (modo real) também executa o teste de conexão.
REAL_WORKER_KINDS = ["SYNC_FEED", "RFB_TOKEN_TEST"]
CONFIRMATION_SECONDS = 15 * 60
HOST_WAIT_SECONDS = 900
HOST_NOT_CONFIRMED = "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO"
CONFIG_UNAVAILABLE = "RFB_CONFIG_INDISPONIVEL"
# Recusas de token antes da abertura que não podem prender cota (viram LOCAL_REJECTED, sem HTTP de abertura).
LOCAL_TOKEN_REJECTIONS = frozenset({"RFB_TOKEN_RECUSADO", "RFB_CREDENCIAL_INDISPONIVEL"})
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
        kinds: list[str] | None = None, real: RealRfb | None = None,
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

    def _log(self, action: str, job_id: str, code: str = "-") -> str:
        logger.info("sync_worker action=%s job=%s code=%s", action, job_id, code)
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
        lease = job.lease()
        try:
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

    async def _token_test(self, job: ClaimedJob, lease: JobLease, rfb: JobRfb) -> str:
        """Um pedido de token (ou reuso do token vigente). Desfecho no result: código, status HTTP e `error` OAuth."""
        if self._confirmation_expired(job):
            await self.store.complete_job(lease, {"codigo": "CONFIRMACAO_EXPIRADA"})
            return self._log("teste_expirado", job.id, "CONFIRMACAO_EXPIRADA")
        try:
            await rfb.client.token(self._credential_ref(job))
        except TokenError as error:
            result: dict[str, Any] = {"codigo": error.code}
            if error.http_status is not None:
                result["httpStatus"] = error.http_status
            if error.oauth_error is not None:
                result["erroOauth"] = error.oauth_error
            await self.store.complete_job(lease, result)
            return self._log("teste_falhou", job.id, error.code)
        await self.store.complete_job(lease, {"codigo": "OK"})
        return self._log("teste_ok", job.id, "OK")

    async def _step(self, job: ClaimedJob, lease: JobLease, rfb: JobRfb) -> str:
        view = await self.store.get_sync(job.id, job.environment, job.baseCnpj)
        if view.state in ("SOLICITADA", "COTA_ESGOTADA"):
            return await self._open(job, lease, rfb)
        if view.state == "ABRINDO":
            # Intenção persistida sem desfecho gravado: o POST pode ter sido aceito. Nunca repetir.
            await self._record(lease, TransitionIn(outcome="ABERTURA_INCERTA"))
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
            return await rfb.client.token(self._credential_ref(job))
        except TokenError as error:
            if opening and not error.retryable and error.code in LOCAL_TOKEN_REJECTIONS:
                # SPEC 06D: antes só falhava o job e a solicitação ficava SOLICITADA ocupando a cota pendente.
                await self._record(lease, TransitionIn(outcome="LOCAL_REJECTED", errorCode=error.code))
            else:
                # Cota de token, renovação em voo, cofre ou endpoint indisponível: retentável.
                await self.store.fail_job(lease, error.code, error.retryable)
            self._log("sem_token", job.id, error.code)
            return None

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
        if isinstance(outcome, Opened):
            transition = TransitionIn(
                outcome="OPENED", ticket=outcome.ticket,
                etaSeconds=-1 if outcome.eta_seconds is None else outcome.eta_seconds,
                delaySeconds=backoff_seconds(0, self.jitter()),
            )
            try:
                await self._record(lease, transition)
            except Conflict as error:
                if error.code != "TICKET_CONFLICT":
                    raise
                await self._record(lease, TransitionIn(outcome="ABERTURA_INCERTA"))
                return self._log("abertura_incerta", job.id, "TICKET_CONFLICT")
            return self._log("aberta", job.id)
        if isinstance(outcome, OpenRejected):
            await self._record(lease, TransitionIn(outcome="OPEN_REJECTED", errorCode=outcome.error_code,
                                                   remoteErrorCode=outcome.remote_code))
            return self._log("rejeitada", job.id, outcome.error_code)
        if isinstance(outcome, RateLimited):
            await self._record(lease, TransitionIn(outcome="RATE_LIMITED", retryAfterSeconds=outcome.retry_after_seconds))
            return self._log("limitada", job.id, "RFB_429")
        remote = outcome.remote_code if isinstance(outcome, UncertainOpen) else None
        await self._record(lease, TransitionIn(outcome="ABERTURA_INCERTA", remoteErrorCode=remote))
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
                ))
                return self._log("limitada_situacao", job.id, error.code)
            # Consulta é segura de repetir: backoff da 01B, limitado por maxAttempts.
            await self.store.fail_job(lease, error.code, True)
            return self._log("falha_consulta", job.id, error.code)
        if status.situacao in ("PENDENTE", "EM_PROCESSAMENTO"):
            polls = _polls(job.checkpoint)
            await self._record(lease, TransitionIn(
                outcome="POLLED", situacao=status.situacao,
                etaSeconds=-1 if status.eta_seconds is None else status.eta_seconds,
                delaySeconds=backoff_seconds(polls + 1, self.jitter()),
            ))
            return self._log("consultada", job.id, status.situacao)
        if status.situacao == "CONCLUIDA":
            await self._record(lease, TransitionIn(outcome="SITUACAO_CONCLUIDA"))
            return self._log("concluida", job.id)
        if status.situacao == "ERRO":
            await self._record(lease, TransitionIn(outcome="SITUACAO_ERRO", errorCode="RFB_SITUACAO_ERRO",
                                                   remoteErrorCode=status.remote_code))
            return self._log("situacao_terminal", job.id, "RFB_SITUACAO_ERRO")
        await self._record(lease, TransitionIn(outcome="SITUACAO_EXPIRADA"))
        return self._log("situacao_terminal", job.id, "RFB_SITUACAO_EXPIRADA")

    @staticmethod
    def _download_delay(tries: int, jitter: float) -> int:
        base = min(DOWNLOAD_RETRY_MIN * 2 ** min(tries, 8), DOWNLOAD_RETRY_MAX)
        return min(max(round(base * (1 + jitter)), DOWNLOAD_RETRY_MIN), DOWNLOAD_RETRY_MAX)

    @staticmethod
    def _download_tries(checkpoint: dict[str, Any] | None) -> int:
        value = (checkpoint or {}).get("downloadTries", 0)
        return value if type(value) is int and 0 <= value < 10_000 else 0

    async def _download_retry(self, job: ClaimedJob, lease: JobLease, code: str) -> str:
        delay = self._download_delay(self._download_tries(job.checkpoint), self.jitter())
        await self._record(lease, TransitionIn(outcome="DOWNLOAD_RETRY", errorCode=code, delaySeconds=delay))
        return self._log("download_retentativa", job.id, code)

    async def _expire_download(self, lease: JobLease, code: str, job_id: str) -> str:
        await self._record(lease, TransitionIn(outcome="DOWNLOAD_EXPIRED", errorCode=code))
        return self._log("download_expirado", job_id, code)

    async def _wait_host(self, job: ClaimedJob, lease: JobLease, host: str | None) -> str:
        """SPEC 06D: host do armazenamento fora da lista. Só o hostname é gravado; a URL assinada é descartada."""
        await self._record(lease, TransitionIn(
            outcome="DOWNLOAD_RETRY", errorCode=HOST_NOT_CONFIRMED, delaySeconds=HOST_WAIT_SECONDS, downloadHost=host,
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
            if error.not_found:
                try:
                    status = await rfb.client.status(view.ticket, token)
                except RfbStatusError:
                    return await self._download_retry(job, lease, "RFB_LINK_INDISPONIVEL")
                if status.situacao == "EXPIRADA":
                    return await self._expire_download(lease, "RFB_SITUACAO_EXPIRADA", job.id)
                if status.situacao != "CONCLUIDA":
                    await self._record(lease, TransitionIn(
                        outcome="DOWNLOAD_REJECTED", errorCode="RFB_SITUACAO_INCONSISTENTE",
                    ))
                    return self._log("download_inconsistente", job.id)
            return await self._download_retry(job, lease, error.code)
        host = _link_host(link.url)
        if host is None:
            await self._record(lease, TransitionIn(outcome="DOWNLOAD_REJECTED", errorCode="DESTINO_INVALIDO"))
            return self._log("download_rejeitado", job.id, "DESTINO_INVALIDO")
        if host not in downloader.allowed_hosts:
            # Checagem antes de downloader.fetch: zero GET ao objeto fora da lista.
            return await self._wait_host(job, lease, host)
        try:
            data = await downloader.fetch(link)
        except DownloadFailure as error:
            if error.retryable:
                return await self._download_retry(job, lease, error.code)
            await self._record(lease, TransitionIn(outcome="DOWNLOAD_REJECTED", errorCode=error.code))
            return self._log("download_rejeitado", job.id, error.code)

        try:
            stored = self.raw_store.put(job.environment, job.baseCnpj, view.feed, data)
        except RawStoreError:
            return await self._download_retry(job, lease, "ARMAZENAMENTO_BRUTO_INDISPONIVEL")
        try:
            parsed = self.catalog.parse(view.feed, data, view.ticket, job.baseCnpj)
        except FeedError as error:
            if error.retryable:
                await self._record(lease, TransitionIn(
                    outcome="DOWNLOAD_RETRY", errorCode=error.code,
                    delaySeconds=self._download_delay(self._download_tries(job.checkpoint), self.jitter()),
                ))
            else:
                # Evidência da recusa: caminho JSON seguro e hash do bruto guardado (nunca o conteúdo).
                await self._record(lease, TransitionIn(
                    outcome="DOWNLOAD_REJECTED", errorCode=error.code, rejectionPath=error.path,
                    rejectedSha256=hashlib.sha256(data).hexdigest(),
                ))
            return self._log("arquivo_rejeitado", job.id, error.code)

        items = [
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
        # Lote grande: estende o lease antes da gravação (a transação da persistência pode levar até 30 s).
        await self.store.heartbeat_job(lease, PROMOTION_LEASE_SECONDS)
        for attempt in range(COVERAGE_ATTEMPTS):
            # Declaração calculada sobre a vigente; a persistência recusa (COVERAGE_STALE) se outra promoção venceu.
            current = await self.store.current_coverage(job.environment, job.baseCnpj, view.feed)
            batch = SourceBatchIn(
                requestId=view.requestId, environment=job.environment, baseCnpj=job.baseCnpj,
                origin=f"RFB_{view.feed}", sha256=parsed.sha256, schemaVersion=parsed.schema_version,
                generatedAt=parsed.generated_at, recordCount=parsed.record_count, rawRef=stored.ref,
                rawBytes=stored.size, items=items, coverage=ingestion_declaration(current),
            )
            try:
                registration = await self.store.register_source_batch(batch, lease)
            except Conflict as error:
                if error.code == "COVERAGE_STALE":
                    if attempt < COVERAGE_ATTEMPTS - 1:
                        continue
                    # Nada foi gravado; o job volta à fila com backoff (o bruto já está guardado).
                    await self.store.fail_job(lease, "COVERAGE_STALE", True)
                    return self._log("cobertura_concorrente", job.id, error.code)
                if error.code == "CLOCK_REGRESSION":
                    await self.store.fail_job(lease, "CLOCK_REGRESSION", True)
                    return self._log("relogio_regrediu", job.id, error.code)
                if error.code in FACT_REJECTIONS:
                    code = FACT_REJECTIONS[error.code]
                    await self._record(lease, TransitionIn(
                        outcome="DOWNLOAD_REJECTED", errorCode=code, rejectedSha256=parsed.sha256,
                    ))
                    return self._log("arquivo_rejeitado", job.id, code)
                raise
            return self._log("baixada", job.id, registration.id)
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
            logger.warning("sync_worker action=persistencia_indisponivel")
            action = None
        except Exception as error:  # noqa: BLE001 — requisito: exceção inesperada nunca derruba o loop
            # Só o tipo vai ao log: a mensagem pode trazer URL, raiz ou corpo. O job fica com o lease até vencer e
            # volta à fila pela persistência (tentativa contada).
            logger.error("sync_worker action=erro_inesperado tipo=%s", type(error).__name__)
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
        logger.info("sync_worker action=iniciado kinds=%s ambientes=%s", ",".join(worker.kinds),
                    ",".join(worker.claim_environments) or "-")
        await serve(worker, idle, stop)

    asyncio.run(run())


if __name__ == "__main__":
    main()
