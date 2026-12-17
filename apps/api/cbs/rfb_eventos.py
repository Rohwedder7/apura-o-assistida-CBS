"""SPEC 06F-3 (ADR 018 D6) · `GET /api/v1/rfb/eventos`: eventos da integração com a Receita (só ADMIN; OPERADOR 403).

Os eventos são gravados pela persistência, na transação do próprio fato (`RfbEvent`, append-only); a API só lê e
nunca gera evento. Filtros `ambiente`, `tipo`, `resultado`, `jobId`, `correlationId`, `empresaId`; cursor `antes` (id
exclusivo) e `limite` 1..50 (padrão 20); ordem decrescente por id. Cada item é revalidado aqui: item fora do contrato
some da página (nunca é corrigido nem ecoado). Filtro fora do contrato = 422 INVALID; persistência fora ou resposta
inesperada = 503 SERVICE_UNAVAILABLE.
"""
import logging
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, ValidationError

from cbs.auth import AdminUser
from cbs.envelope import error_response
from cbs.observability import CORRELATION, log_event
from cbs.persistence import Persistence, PersistenceError, get_persistence
from cbs.rfb_http import HttpStatus, Motivo

logger = logging.getLogger("cbs.rfb_eventos")
router = APIRouter(prefix="/api/v1/rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
MAX_ID = 2_147_483_647

Tipo = Literal[
    "CONFIG_ALTERADA", "CREDENCIAL_ALTERADA", "TOKEN_DESFECHO", "TESTE_SOLICITADO", "TESTE_CONCLUIDO",
    "CONSULTA_SOLICITADA", "CONSULTA_ESTADO", "CONSULTA_INGERIDA", "JOB_ADIADO", "JOB_FALHOU",
]
Origem = Literal["api", "worker", "persistence"]
Resultado = Literal["SUCESSO", "FALHA", "PENDENTE"]
Ambiente = Literal["homologacao", "producao"]
Id = Annotated[StrictInt, Field(ge=1, le=MAX_ID)]


class EventoOut(BaseModel):
    """Exatamente os campos do contrato (SPEC 06F, "Evento"); extra = item inválido."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: Id
    ocorridoEm: datetime
    correlationId: Annotated[StrictStr, Field(pattern=CORRELATION.pattern)]
    origem: Origem
    tipo: Tipo
    ambiente: Ambiente
    versaoConfig: Id | None
    jobId: UUID | None
    empresaId: UUID | None
    atorId: UUID | None
    codigo: Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,64}$")]
    resultado: Resultado
    duracaoMs: Annotated[StrictInt, Field(ge=0, le=MAX_ID)] | None
    # SPEC 06G: código HTTP da última resposta e motivo fechado; nulo (ou ausente, persistência anterior) = não registrado.
    # Sem estes campos o extra=forbid descartaria em silêncio cada item que os traz.
    httpStatus: HttpStatus | None = None
    motivo: Motivo | None = None


class EventosOut(BaseModel):
    itens: list[EventoOut]
    proximo: int | None


def _item(row: Any) -> EventoOut | None:
    if not isinstance(row, dict):
        return None
    try:
        item = EventoOut.model_validate(row)
    except ValidationError:
        return None
    return item if item.ocorridoEm.tzinfo is not None else None


@router.get("/eventos", response_model=EventosOut)
async def listar_eventos(
    request: Request, _admin: AdminUser, store: Store,
    ambiente: Ambiente | None = None,
    tipo: Tipo | None = None,
    resultado: Resultado | None = None,
    job_id: Annotated[UUID | None, Query(alias="jobId")] = None,
    correlation_id: Annotated[str | None, Query(alias="correlationId", pattern=CORRELATION.pattern)] = None,
    empresa_id: Annotated[UUID | None, Query(alias="empresaId")] = None,
    antes: Annotated[int | None, Query(ge=1, le=MAX_ID)] = None,
    limite: Annotated[int, Query(ge=1, le=50)] = 20,
) -> EventosOut | JSONResponse:
    filters = {
        "environment": ambiente, "tipo": tipo, "resultado": resultado,
        "jobId": None if job_id is None else str(job_id), "correlationId": correlation_id,
        "empresaId": None if empresa_id is None else str(empresa_id),
    }
    try:
        data = await store.rfb_events(filters, antes, limite)
    except (PersistenceError, ValueError):
        log_event(logger, logging.WARNING, "rfb_eventos", action="leitura_indisponivel")
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    rows = data.get("items")
    if not isinstance(rows, list):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    itens = [item for item in (_item(row) for row in rows) if item is not None]
    proximo = data.get("next")
    proximo = proximo if type(proximo) is int and 1 <= proximo <= MAX_ID else None
    return EventosOut(itens=itens, proximo=proximo)

