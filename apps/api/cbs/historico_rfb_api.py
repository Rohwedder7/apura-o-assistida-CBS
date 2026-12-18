"""SPEC 02H-S3/S4 · `/api/v1/historico-rfb`: backfill do histórico tipado e reprocessamento da quarentena (só ADMIN).

Nenhuma rota chama a Receita: criam jobs que o worker do ambiente executa com o bruto guardado (`worker` em demo,
`rfb-worker` em homologacao/producao; sem ele o job real fica na fila). Escritas só da mesma origem (middleware
`same_origin_only`). Respostas montadas campo a campo: só IDs, contagens e códigos (nunca NI, tíquete, rawRef ou valor).

- POST /backfill {environment, baseCnpj}: um job por lote oficial sem histórico. 202 se criou algum; 200 se todos já
  existiam (ou não há pendência).
- GET /status?environment&baseCnpj: pendências, conclusões por escrita, jobs, drift e paridade EAV × tipado.
- POST /reprocessamentos {environment, baseCnpj, jobId}: reprocessa a consulta (SYNC_FEED) recusada por schema no
  schema vigente do feed. 202 criado; 200 mesmo pedido no mesmo schema; 404 fora do escopo; 409 NAO_ELEGIVEL.
"""
import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from cbs import access
from cbs.auth import AdminUser
from cbs.batches import Environment
from cbs.envelope import correlation_of, error_response
from cbs.historico_rfb import HistoryStatus, ScopeIn
from cbs.observability import log_event
from cbs.persistence import Conflict, NotFound, Persistence, get_persistence
from cbs.rfb_feeds import FEEDS
from cbs.rfb_oficial import OfficialCatalog

logger = logging.getLogger("cbs.historico_rfb")
router = APIRouter(prefix="/api/v1/historico-rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]


class ReprocessamentoIn(ScopeIn):
    jobId: UUID


class JobBackfill(BaseModel):
    jobId: str
    loteId: str
    criado: bool


class BackfillOut(BaseModel):
    jobs: list[JobBackfill]
    restantes: bool


class ReprocessamentoOut(BaseModel):
    jobId: str
    versaoEsquema: str
    criado: bool


class StatusOut(HistoryStatus):
    """Mesmo corpo da persistência, revalidado (extra proibido)."""


@router.post("/backfill", response_model=BackfillOut)
async def backfill(request: Request, body: ScopeIn, admin: AdminUser, store: Store):
    correlation_of(request)
    await access.exigir(request, store, admin, body.baseCnpj, body.environment, escrita=True)
    created = await store.rfb_history_backfill_jobs(body.environment, body.baseCnpj)
    out = BackfillOut(
        jobs=[JobBackfill(jobId=job.jobId, loteId=job.batchId, criado=job.created) for job in created.jobs],
        restantes=created.restantes,
    )
    log_event(logger, logging.INFO, "historico_rfb", action="backfill_solicitado",
              code="CRIADO" if any(job.criado for job in out.jobs) else "EXISTENTE")
    return JSONResponse(out.model_dump(), status_code=202 if any(job.criado for job in out.jobs) else 200)


@router.get("/status", response_model=StatusOut)
async def status(
    request: Request, _admin: AdminUser, store: Store, environment: Annotated[Environment, Query()],
    base_cnpj: BaseCnpjQuery,
):
    correlation_of(request)
    return StatusOut.model_validate((await store.rfb_history_status(environment, base_cnpj)).model_dump())


@router.post("/reprocessamentos", response_model=ReprocessamentoOut)
async def reprocessar(request: Request, body: ReprocessamentoIn, admin: AdminUser, store: Store):
    correlation_of(request)
    await access.exigir(request, store, admin, body.baseCnpj, body.environment, escrita=True)
    schemas = {feed: OfficialCatalog.schema_version(feed) for feed in FEEDS}
    try:
        job = await store.rfb_history_reprocess_job(body.environment, body.baseCnpj, body.jobId, schemas)
    except NotFound:
        return error_response(request, 404, "NOT_FOUND")
    except Conflict as error:
        if error.code == "NAO_ELEGIVEL":
            return error_response(request, 409, "NAO_ELEGIVEL")
        raise
    out = ReprocessamentoOut(jobId=job.jobId, versaoEsquema=job.schemaVersion, criado=job.created)
    log_event(logger, logging.INFO, "historico_rfb", action="reprocessamento_solicitado",
              code="CRIADO" if job.created else "EXISTENTE")
    return JSONResponse(out.model_dump(), status_code=202 if job.created else 200)
