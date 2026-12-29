"""Tratativa de um resultado da conciliação (SPEC 04D-1, ADR 022): situação, motivo e referência de evidência.

- O caso é o documento, não a execução: `casoId` é o uuid5 da identidade (ambiente, raiz, tipo de evidência, PA,
  natureza, modelo, origem, chave e métrica), derivada do resultado gravado. A mesma nota em outra execução mostra o mesmo
  histórico; sintético e gravado nunca se misturam.
- Histórico só de acréscimo, sem situação guardada à parte: vale a do último registro e, sem registro, ABERTA. Nada aqui
  muda o valor, o status ou os hashes da execução.
- `revisaoEsperada` é a revisão que a pessoa viu; se outra gravou antes, 409 REVISAO_CONFLITANTE e nada é gravado.
- O autor é o usuário da sessão, nunca o corpo. Acesso por raiz e papel na política central (cbs.access): registrar exige
  Operação. Motivo e evidência nunca vão a log nem a mensagem de erro.
"""
import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StrictStr,
    StringConstraints,
    ValidationError,
)

from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.envelope import error_response
from cbs.jobs import canonical_json
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, Rejected, get_persistence

router = APIRouter(prefix="/api/v1")
Store = Annotated[Persistence, Depends(get_persistence)]
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]
SUPPORTED_ENVIRONMENT = "demo"
MAX_EVENTOS = 200
# Fixo: outro namespace, ou outra forma canônica da identidade, desligaria o histórico já gravado.
NAMESPACE = UUID("6f1d3c52-8a0b-5e47-9c36-04d1a7e2b013")
CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufeff]")

Situacao = Literal["EM_ANALISE", "AGUARDANDO"]


def _sem_controle(texto: str) -> str:
    if CONTROLE.search(texto):
        raise ValueError("Texto com caractere de controle")
    return texto


Texto = Annotated[StrictStr, StringConstraints(strip_whitespace=True, max_length=500), AfterValidator(_sem_controle)]


class IdentidadeCaso(BaseModel):
    """Identidade do documento, como a persistência a derivou do resultado gravado."""

    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    environment: str
    baseCnpj: str
    evidenceKind: str
    pa: str
    natureza: str
    modelo: str
    origem: str
    chave: str
    metrica: str


def id_do_caso(identidade: IdentidadeCaso) -> UUID:
    return uuid.uuid5(NAMESPACE, canonical_json(identidade.model_dump()))


class EventoIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    resultadoId: UUID
    revisaoEsperada: Annotated[StrictInt, Field(ge=0, le=MAX_EVENTOS)]
    situacao: Situacao
    motivo: Annotated[Texto, Field(min_length=1)]
    evidencia: Texto | None = None


class EventoOut(BaseModel):
    revisao: int
    situacao: Situacao
    motivo: str
    evidencia: str | None
    autorNome: str
    ocorridoEm: datetime
    resultadoId: UUID
    runId: UUID
    rfb: str | None
    sap: str | None
    delta: str | None


class CasoOut(BaseModel):
    casoId: UUID
    situacao: Literal["ABERTA"] | Situacao
    revisao: int
    eventos: list[EventoOut]


class _Tratativa(BaseModel):
    """Resposta da persistência."""

    identidade: IdentidadeCaso
    casoId: UUID | None
    eventos: list[EventoOut]


def _caso(resposta: Any) -> CasoOut:
    try:
        tratativa = _Tratativa.model_validate(resposta)
    except ValidationError:
        raise PersistenceError("Tratativa fora do contrato") from None
    caso_id = id_do_caso(tratativa.identidade)
    if tratativa.casoId not in (None, caso_id):
        raise PersistenceError("Caso gravado com outro identificador")
    eventos = tratativa.eventos
    return CasoOut(casoId=caso_id, situacao=eventos[-1].situacao if eventos else "ABERTA", revisao=len(eventos),
                   eventos=eventos)


@router.get("/resultados/{finding_id}/caso", response_model=CasoOut)
async def ler_caso(
    request: Request, finding_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        return _caso(await store.get_tratativa(finding_id, environment, base_cnpj))
    except NotFound:
        return error_response(request, 404, "RESULTADO_NAO_ENCONTRADO")


@router.post("/casos/{caso_id}/eventos", status_code=201, response_model=CasoOut)
async def registrar_evento(
    request: Request, caso_id: UUID, corpo: EventoIn, user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        atual = _caso(await store.get_tratativa(corpo.resultadoId, environment, base_cnpj))
        if atual.casoId != caso_id:
            return error_response(request, 404, "CASO_NAO_ENCONTRADO")
        # A revisão é conferida só na persistência, sob lock: conferir aqui não decidiria envios simultâneos.
        return _caso(await store.create_tratativa_evento({
            "environment": environment, "baseCnpj": base_cnpj, "casoId": str(caso_id),
            "resultadoId": str(corpo.resultadoId), "revisaoEsperada": corpo.revisaoEsperada, "situacao": corpo.situacao,
            "motivo": corpo.motivo, "evidencia": corpo.evidencia or None, "autorId": str(user.id), "autorNome": user.name,
        }))
    except NotFound:
        return error_response(request, 404, "RESULTADO_NAO_ENCONTRADO")
    except Conflict as conflito:
        if conflito.code == "REVISAO_CONFLITANTE":
            return error_response(request, 409, conflito.code)
        raise
    except Rejected as recusa:
        if recusa.code == "LIMITE_EVENTOS":
            return error_response(request, 422, recusa.code)
        raise
