"""Tratativa de um resultado da conciliação (SPEC 04D, ADR 022): situação, motivo e evidência, proposta de justificativa,
aceite por outra pessoa e reabertura.

- O caso é o documento, não a execução: `casoId` é o uuid5 da identidade (ambiente, raiz, tipo de evidência, PA,
  natureza, modelo, origem, chave e métrica), derivada do resultado gravado. A mesma nota em outra execução mostra o mesmo
  histórico; sintético e gravado nunca se misturam.
- Histórico só de acréscimo, sem situação guardada à parte: vale a do último registro e, sem registro, ABERTA. Nada aqui
  muda o valor, o status ou os hashes da execução.
- `revisaoEsperada` é a revisão que a pessoa viu; se outra gravou antes, 409 REVISAO_CONFLITANTE e nada é gravado.
- O autor é o usuário da sessão, nunca o corpo, e o identificador dele não sai daqui: a resposta diz só `proprio`. Acesso
  por raiz e papel na política central (cbs.access): registrar exige Operação. Motivo e evidência nunca vão a log nem a
  mensagem de erro.
- Quem propõe não aceita. Aceitar e reabrir exigem vínculo de Operação concedido, mesmo na raiz sintética, que a
  demonstração abre a todos. `_recusa` decide o envio e também `acoes` e `bloqueio`, então tela e servidor não divergem.
  A tabela e a regra do autor se repetem no gatilho do banco; a dos valores só existe aqui.
"""
import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, Self, get_args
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
    model_validator,
)

from cbs.access import papel
from cbs.auth import CurrentUser, UserOut
from cbs.batches import Environment
from cbs.conciliacao_runs import FindingOut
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

Tipo = Literal["ANALISE", "PROPOSTA", "ACEITE", "REABERTURA"]
Situacao = Literal["EM_ANALISE", "AGUARDANDO", "PROPOSTA", "ACEITA"]
Bloqueio = Literal["PROPRIA_PROPOSTA", "SEM_VINCULO_OPERACAO", "SOMENTE_LEITURA", "VALORES_DIFERENTES", "LIMITE_EVENTOS"]

# Situação do último registro -> o que ainda pode ser registrado. Sem registro ou em qualquer outra situação: EM_ABERTO.
EM_ABERTO: tuple[Tipo, ...] = ("ANALISE", "PROPOSTA")
TRANSICOES: dict[str, tuple[Tipo, ...]] = {"PROPOSTA": ("ANALISE", "ACEITE"), "ACEITA": ("REABERTURA",)}
# Só ANALISE escolhe a situação.
RESULTANTE: dict[Tipo, Situacao] = {"PROPOSTA": "PROPOSTA", "ACEITE": "ACEITA", "REABERTURA": "EM_ANALISE"}
STATUS_RECUSA = {
    "TRANSICAO_INVALIDA": 409, "AUTOR_NAO_PODE_ACEITAR": 403, "REVISOR_SEM_VINCULO": 403, "VALORES_ALTERADOS": 409,
}
BLOQUEIO_DA_RECUSA: dict[str, Bloqueio] = {
    "AUTOR_NAO_PODE_ACEITAR": "PROPRIA_PROPOSTA", "REVISOR_SEM_VINCULO": "SEM_VINCULO_OPERACAO",
    "VALORES_ALTERADOS": "VALORES_DIFERENTES",
}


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
    tipo: Tipo = "ANALISE"
    situacao: Literal["EM_ANALISE", "AGUARDANDO"] | None = None
    motivo: Annotated[Texto, Field(min_length=1)]
    evidencia: Texto | None = None

    @model_validator(mode="after")
    def _situacao_so_em_analise(self) -> Self:
        if (self.situacao is None) == (self.tipo == "ANALISE"):
            raise ValueError("Situação é obrigatória em ANALISE e proibida nos demais")
        return self


class _Evento(BaseModel):
    revisao: int
    tipo: Tipo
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


class _EventoGravado(_Evento):
    autorId: UUID


class EventoOut(_Evento):
    proprio: bool


class CasoOut(BaseModel):
    casoId: UUID
    situacao: Literal["ABERTA"] | Situacao
    revisao: int
    eventos: list[EventoOut]
    acoes: list[Tipo]
    bloqueio: Bloqueio | None
    valoresDiferentesDoAceite: bool


class _Tratativa(BaseModel):
    """Resposta da persistência."""

    identidade: IdentidadeCaso
    casoId: UUID | None
    eventos: list[_EventoGravado]


def _valores(item: _Evento | FindingOut) -> list[Decimal | None]:
    return [None if valor is None else Decimal(valor) for valor in (item.rfb, item.sap, item.delta)]


def _recusa(tipo: Tipo, eventos: list[EventoOut], acesso: str | None, resultado: FindingOut) -> str | None:
    """Código da recusa, ou None se este usuário pode registrar `tipo` agora. A autoria vem antes do vínculo: a quem propôs,
    pedir acesso não resolveria."""
    ultimo = eventos[-1] if eventos else None
    if tipo not in TRANSICOES.get(ultimo.situacao if ultimo else "ABERTA", EM_ABERTO):
        return "TRANSICAO_INVALIDA"
    if tipo == "ACEITE" and ultimo and ultimo.proprio:
        return "AUTOR_NAO_PODE_ACEITAR"
    if tipo in ("ACEITE", "REABERTURA") and acesso != "OPERACAO":
        return "REVISOR_SEM_VINCULO"
    if tipo == "ACEITE" and ultimo and _valores(ultimo) != _valores(resultado):
        return "VALORES_ALTERADOS"
    return None


def _caso(resposta: Any, user: UserOut, raiz: str, resultado: FindingOut) -> CasoOut:
    try:
        tratativa = _Tratativa.model_validate(resposta)
    except ValidationError:
        raise PersistenceError("Tratativa fora do contrato") from None
    caso_id = id_do_caso(tratativa.identidade)
    if tratativa.casoId not in (None, caso_id):
        raise PersistenceError("Caso gravado com outro identificador")
    eventos = [EventoOut(**evento.model_dump(exclude={"autorId"}), proprio=str(evento.autorId) == user.id)
               for evento in tratativa.eventos]
    acesso = papel(user, raiz)
    recusas = {tipo: _recusa(tipo, eventos, acesso, resultado) for tipo in get_args(Tipo)}
    bloqueio: Bloqueio | None
    if acesso == "LEITURA":
        bloqueio = "SOMENTE_LEITURA"
    elif len(eventos) >= MAX_EVENTOS:
        bloqueio = "LIMITE_EVENTOS"
    else:
        bloqueio = next((BLOQUEIO_DA_RECUSA[c] for c in recusas.values() if c in BLOQUEIO_DA_RECUSA), None)
    acoes = [] if bloqueio in ("SOMENTE_LEITURA", "LIMITE_EVENTOS") else [t for t, codigo in recusas.items() if codigo is None]
    situacao = eventos[-1].situacao if eventos else "ABERTA"
    return CasoOut(casoId=caso_id, situacao=situacao, revisao=len(eventos), eventos=eventos, acoes=acoes, bloqueio=bloqueio,
                   valoresDiferentesDoAceite=situacao == "ACEITA" and _valores(eventos[-1]) != _valores(resultado))


@router.get("/resultados/{finding_id}/caso", response_model=CasoOut)
async def ler_caso(
    request: Request, finding_id: UUID, user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        resultado = await store.get_reconciliation_finding(finding_id, environment, base_cnpj)
        return _caso(await store.get_tratativa(finding_id, environment, base_cnpj), user, base_cnpj, resultado)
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
        resultado = await store.get_reconciliation_finding(corpo.resultadoId, environment, base_cnpj)
        atual = _caso(await store.get_tratativa(corpo.resultadoId, environment, base_cnpj), user, base_cnpj, resultado)
        if atual.casoId != caso_id:
            return error_response(request, 404, "CASO_NAO_ENCONTRADO")
        # As regras valem para o histórico lido aqui. A persistência repete esta conferência sob lock e o histórico é
        # imutável: se gravou, foi sobre este mesmo histórico. Entre envios simultâneos, quem decide é ela.
        if atual.revisao != corpo.revisaoEsperada:
            return error_response(request, 409, "REVISAO_CONFLITANTE")
        recusa = _recusa(corpo.tipo, atual.eventos, papel(user, base_cnpj), resultado)
        if recusa is not None:
            return error_response(request, STATUS_RECUSA[recusa], recusa)
        if corpo.tipo == "PROPOSTA" and not corpo.evidencia:
            return error_response(request, 422, "EVIDENCIA_OBRIGATORIA")
        return _caso(await store.create_tratativa_evento({
            "environment": environment, "baseCnpj": base_cnpj, "casoId": str(caso_id),
            "resultadoId": str(corpo.resultadoId), "revisaoEsperada": corpo.revisaoEsperada, "tipo": corpo.tipo,
            "situacao": corpo.situacao or RESULTANTE[corpo.tipo], "motivo": corpo.motivo,
            "evidencia": corpo.evidencia or None, "autorId": user.id, "autorNome": user.name,
        }), user, base_cnpj, resultado)
    except NotFound:
        return error_response(request, 404, "RESULTADO_NAO_ENCONTRADO")
    except Conflict as conflito:
        if conflito.code == "REVISAO_CONFLITANTE":
            return error_response(request, 409, conflito.code)
        raise
    except Rejected as rejeicao:
        if rejeicao.code == "LIMITE_EVENTOS":
            return error_response(request, 422, rejeicao.code)
        raise
