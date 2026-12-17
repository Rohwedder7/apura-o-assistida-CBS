"""SPEC 06G · `GET /api/v1/rfb/consultas/{job_id}/auditoria?companyId=`: trilha de auditoria de UMA consulta à Receita.

Só ADMIN (OPERADOR 403). Só leitura: a API nunca grava evento. Escopo = raiz da empresa + job `SYNC_FEED` de ambiente
real (`homologacao`/`producao`); NÃO filtra pelo ambiente ativo (a trilha de uma consulta de QAS continua auditável
depois da troca para PRD). Outra empresa, job SAP, teste de conexão ou demo = 404 `CONSULTA_NAO_ENCONTRADA`.

Cada evento é revalidado aqui (contrato fechado, `extra=forbid`): item fora do contrato some (nunca é corrigido nem
ecoado). O corpo nunca traz raiz, CNPJ, tíquete, token, URL ou corpo da Receita; só códigos, números e identificadores.
"""
import logging
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, ValidationError

from cbs.auth import AdminUser
from cbs.envelope import correlation_of, error_response
from cbs.observability import CORRELATION, log_event
from cbs.persistence import NotFound, Persistence, PersistenceError, get_persistence
from cbs.rfb_credenciais import _company_root
from cbs.rfb_eventos import MAX_ID, Ambiente, Origem, Resultado, Tipo
from cbs.rfb_http import HttpStatus, Motivo
from cbs.syncs import Feed, SyncState

logger = logging.getLogger("cbs.rfb_auditoria")
router = APIRouter(prefix="/api/v1/rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
Id = Annotated[StrictInt, Field(ge=1, le=MAX_ID)]
Correlation = Annotated[StrictStr, Field(pattern=CORRELATION.pattern)]


class _Row(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class EventoAuditoria(_Row):
    id: Id
    ocorridoEm: datetime
    origem: Origem
    tipo: Tipo
    codigo: Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,64}$")]
    resultado: Resultado
    duracaoMs: Annotated[StrictInt, Field(ge=0, le=MAX_ID)] | None
    httpStatus: HttpStatus | None
    motivo: Motivo | None
    versaoConfig: Id | None
    correlationId: Correlation
    atorId: UUID | None
    # CONSULTA = evento do próprio job; PROTOCOLO = TOKEN_DESFECHO antigo (sem jobId) ligado pelo protocolo único.
    associacao: Literal["CONSULTA", "PROTOCOLO"]


class AuditoriaOut(BaseModel):
    jobId: str
    ambiente: Ambiente
    feed: Feed
    situacao: SyncState
    tentativas: Annotated[StrictInt, Field(ge=0)]
    correlationId: str | None
    solicitadaEm: datetime | None
    truncado: StrictBool
    correlationIdRequisicao: str
    eventos: list[EventoAuditoria]


# Linha da persistência (nomes internos) → contrato público. Colunas que a tela não mostra (ambiente, jobId,
# empresaId) ficam de fora de propósito.
_FIELDS = ("id", "ocorridoEm", "origem", "tipo", "codigo", "resultado", "duracaoMs", "httpStatus", "motivo",
           "versaoConfig", "correlationId", "atorId", "associacao")


_KNOWN = frozenset({*_FIELDS, "ambiente", "jobId", "empresaId"})


def _evento(row: Any, job_id: str, ambiente: str) -> EventoAuditoria | None:
    # Chave desconhecida = item fora do contrato (mesma regra do extra=forbid de /eventos): some, nunca é ecoado.
    if not isinstance(row, dict) or not set(row) <= _KNOWN or row.get("ambiente") != ambiente:
        return None
    if row.get("associacao") == "CONSULTA" and row.get("jobId") != job_id:
        return None
    try:
        item = EventoAuditoria.model_validate({key: row.get(key) for key in _FIELDS})
    except ValidationError:
        return None
    return item if item.ocorridoEm.tzinfo is not None else None


class _Head(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)

    id: str
    environment: Ambiente
    feed: Feed
    state: SyncState
    attempts: Annotated[StrictInt, Field(ge=0)]
    correlationId: Correlation | None
    openedAt: datetime | None


@router.get("/consultas/{job_id}/auditoria", response_model=AuditoriaOut)
async def auditoria_consulta(
    request: Request, job_id: UUID, _admin: AdminUser, store: Store,
    company_id: Annotated[UUID, Query(alias="companyId")],
) -> AuditoriaOut | JSONResponse:
    try:
        root = await _company_root(store, company_id)
        if root is None:
            return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
        data = await store.rfb_audit(job_id, root)
    except NotFound:
        return error_response(request, 404, "CONSULTA_NAO_ENCONTRADA")
    except (PersistenceError, ValueError):
        log_event(logger, logging.WARNING, "rfb_auditoria", action="leitura_indisponivel")
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    try:
        head = _Head.model_validate(data.get("job"))
    except ValidationError:
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    rows = data.get("items")
    if head.id != str(job_id) or not isinstance(rows, list):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    eventos = [item for item in (_evento(row, head.id, head.environment) for row in rows) if item is not None]
    eventos.sort(key=lambda item: item.id)
    return AuditoriaOut(
        jobId=head.id, ambiente=head.environment, feed=head.feed, situacao=head.state, tentativas=head.attempts,
        correlationId=head.correlationId, solicitadaEm=head.openedAt, truncado=data.get("truncated") is True,
        correlationIdRequisicao=correlation_of(request), eventos=eventos,
    )
