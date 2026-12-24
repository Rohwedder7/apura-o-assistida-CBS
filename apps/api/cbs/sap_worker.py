"""Worker da leitura SAP (SPEC 03A, ADR 009).

Uma execução (`run_once`) reclama no máximo um job SAP_IMPORT e:

1. lê o rascunho (opções e referência do bruto) no serviço de persistência;
2. lê o bruto do volume privado (o nome contém o sha256 e a leitura confere o conteúdo);
3. valida em streaming (cbs.sap_import.parse) numa thread, renovando o lease enquanto lê;
4. grava linhas e inconsistências em lotes idempotentes (ordinal) de até 500 itens e 1,5 MiB, renovando o lease;
5. finaliza: o serviço TypeScript confere contagens, decide VALIDADO/BLOQUEADO e conclui o job na mesma transação.

Recuperação: lease perdido só registra log (outro worker retoma e o reenvio é deduplicado por ordinal); persistência
indisponível propaga e o job volta a ser elegível quando o lease expira; bruto ausente/divergente falha com retry;
reenvio divergente ou staging incompleto falha sem retry. Nada aqui promove SapImport nem altera cobertura.
Logs citam só ação, jobId e código; nunca raiz, chave, valor ou caminho.
"""
import asyncio
import contextlib
import logging
import os
import re
import signal
import socket
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from pydantic import ValidationError

from cbs.jobs import ClaimedJob, JobLease
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError
from cbs.rawstore import RawStoreError, SapRawStore, build_sap_raw_store
from cbs.sap_drafts import SapDraftOut, issue_payload, row_payload, staging_batches
from cbs.sap_import import DEFAULT_LIMITS, Limits, ParseOptions, ParseResult, parse
from cbs.sap_nfe import LAYOUT_NFE, NfeOptions, parse_nfe

logger = logging.getLogger("cbs.sap_worker")

WORKER_KINDS = ["SAP_IMPORT"]
STAGING_CONFLICTS = {"STAGING_CONFLICT", "STAGING_INCOMPLETE"}
T = TypeVar("T")


class SapWorker:
    LEASE_SECONDS = 120

    def __init__(self, store: Persistence, raw_store: SapRawStore, worker_id: str,
                 lease_seconds: int = LEASE_SECONDS, limits: Limits = DEFAULT_LIMITS):
        self.store = store
        self.raw_store = raw_store
        self.worker_id = worker_id
        self.lease_seconds = lease_seconds
        self.limits = limits

    def _log(self, action: str, job_id: str, code: str = "-") -> str:
        logger.info("sap_worker action=%s job=%s code=%s", action, job_id, code)
        return action

    async def run_once(self) -> str | None:
        """Um job. None quando não há job elegível. PersistenceError propaga (o lease expira e outro worker retoma)."""
        job = await self.store.claim_job(self.worker_id, WORKER_KINDS, self.lease_seconds)
        if job is None:
            return None
        lease = job.lease()
        try:
            return await self._process(job, lease)
        except Conflict as error:
            if error.code == "LEASE_LOST":
                return self._log("lease_perdido", job.id, error.code)
            if error.code in STAGING_CONFLICTS:
                await self.store.fail_job(lease, "STAGING_DIVERGENTE", False)
                return self._log("staging_divergente", job.id, error.code)
            return self._log("conflito", job.id, error.code)

    async def _process(self, job: ClaimedJob, lease: JobLease) -> str:
        draft_id = job.payload.get("draftId")
        if not isinstance(draft_id, str):
            await self.store.fail_job(lease, "ESTADO_INCONSISTENTE", False)
            return self._log("payload_invalido", job.id)
        try:
            draft = await self.store.get_sap_draft(draft_id, job.environment, job.baseCnpj)
        except NotFound:
            await self.store.fail_job(lease, "ESTADO_INCONSISTENTE", False)
            return self._log("rascunho_ausente", job.id)
        if draft.state != "RECEBIDO" or draft.jobId != job.id:
            # Rascunho já finalizado conclui o job na mesma transação; chegar aqui é inconsistência.
            await self.store.fail_job(lease, "ESTADO_INCONSISTENTE", False)
            return self._log("rascunho_fechado", job.id)
        por_nota = draft.layoutVersion == LAYOUT_NFE  # SPEC 03C: uma linha por nota
        try:
            options = (NfeOptions if por_nota else ParseOptions).model_validate(draft.options)
        except ValidationError:
            await self.store.fail_job(lease, "CONTEXTO_INVALIDO", False)
            return self._log("opcoes_invalidas", job.id)
        try:
            data = self.raw_store.read(draft.rawRef)
        except (RawStoreError, OSError):
            await self.store.fail_job(lease, "BRUTO_SAP_INDISPONIVEL", True)
            return self._log("bruto_indisponivel", job.id)
        result = await self._keeping_lease(lease, lambda: asyncio.to_thread(
            parse_nfe if por_nota else parse, data, options, draft.baseCnpj, self.limits))
        digest = result.staging_sha256()
        if job.stagingSha256 is not None and job.stagingSha256 != digest:
            # Mesmo bruto e opções devem gerar o mesmo staging; divergência entre tentativas não é recuperável.
            await self.store.fail_job(lease, "STAGING_DIVERGENTE", False)
            return self._log("staging_divergente", job.id, "NAO_DETERMINISTICO")
        await self.store.checkpoint_job(lease, "VALIDADO_EM_MEMORIA", staging_sha256=digest)
        await self._stage(draft, lease, result)
        final = await self.store.finalize_sap_draft(draft, lease, len(result.rows), len(result.issues),
                                                    result.ignored, digest)
        return self._log("validado" if final.state == "VALIDADO" else "bloqueado", job.id, final.state)

    async def _stage(self, draft: SapDraftOut, lease: JobLease, result: ParseResult) -> None:
        rows = [row_payload(row) for row in result.rows]
        issues = [issue_payload(ordinal, issue) for ordinal, issue in enumerate(result.issues, start=1)]
        for batch in staging_batches(rows):
            await self.store.append_sap_rows(draft, lease, batch)
            await self.store.heartbeat_job(lease, self.lease_seconds)
        for batch in staging_batches(issues):
            await self.store.append_sap_issues(draft, lease, batch)
            await self.store.heartbeat_job(lease, self.lease_seconds)

    async def _keeping_lease(self, lease: JobLease, work: Callable[[], Awaitable[T]]) -> T:
        """Renova o lease a cada terço do prazo enquanto a leitura (CPU) roda fora do loop."""
        async def keeper() -> None:
            while True:
                await asyncio.sleep(self.lease_seconds / 3)
                with contextlib.suppress(Conflict, PersistenceError):
                    await self.store.heartbeat_job(lease, self.lease_seconds)

        task = asyncio.create_task(keeper())
        try:
            return await work()
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task


def worker_id() -> str:
    raw = f"sap-worker-{socket.gethostname()}-{os.getpid()}"
    return re.sub(r"[^A-Za-z0-9._:-]", "-", raw)[:64]


async def serve(worker: SapWorker, idle_seconds: float, stop: asyncio.Event) -> None:
    while not stop.is_set():
        action: Any
        try:
            action = await worker.run_once()
        except PersistenceError:
            logger.warning("sap_worker action=persistencia_indisponivel")
            action = None
        if action is None:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=idle_seconds)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    idle = float(os.getenv("CBS_WORKER_IDLE_SECONDS", "5"))
    worker = SapWorker(Persistence(), build_sap_raw_store(), worker_id())

    async def run() -> None:
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(signum, stop.set)
        logger.info("sap_worker action=iniciado kinds=SAP_IMPORT")
        await serve(worker, idle, stop)

    asyncio.run(run())


if __name__ == "__main__":
    main()
