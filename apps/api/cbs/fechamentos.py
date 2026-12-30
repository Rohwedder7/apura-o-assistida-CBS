"""Fechamento de uma execução da conciliação (SPEC 04D-3, ADR 023): registro interno, único e sem volta.

- Fecha só com cobertura registrada e comprovada, sem resultado sem comparação e com justificativa aceita em cada diferença.
  Os bloqueios valem também para o fechamento com ressalvas. `_avaliar` decide o envio e a resposta: tela e servidor não
  divergem.
- O aceite só vale se Receita, SAP e diferença citados nele forem iguais aos desta execução, como Decimal; ausente é diferente
  de zero.
- `versao` resume as revisões das tratativas que a pessoa viu. Se mudaram, 409 FECHAMENTO_CONFLITANTE. A persistência repete a
  conferência sob trava e congela a lista de aceites: reabrir uma tratativa depois não muda o que foi fechado.
- Não é aprovação fiscal, e nada aqui muda valor, status ou hashes da execução. Fechar exige vínculo de Operação concedido,
  mesmo na raiz sintética. O autor é o usuário da sessão e o identificador dele não sai daqui. O motivo nunca vai a log.
"""
import hashlib
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, ValidationError

from cbs.access import papel
from cbs.auth import CurrentUser, UserOut
from cbs.batches import Environment
from cbs.conciliacao_runs import Money, Sha256Hex
from cbs.envelope import error_response
from cbs.jobs import canonical_json
from cbs.motor_debitos import Status
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, get_persistence
from cbs.tratativas import BaseCnpjQuery, Texto

router = APIRouter(prefix="/api/v1/conciliacoes")
Store = Annotated[Persistence, Depends(get_persistence)]
SUPPORTED_ENVIRONMENT = "demo"
APROVACAO_FISCAL = "NAO_APROVADA"
MAX_RESSALVAS = 200

Codigo = Literal["COBERTURA_NAO_REGISTRADA", "COBERTURA_INSUFICIENTE", "RESULTADOS_SEM_COMPARACAO", "PENDENCIAS_SEM_ACEITE",
                 "LIMITE_RESSALVAS"]
Situacao = Literal["FECHADA", "FECHADA_COM_RESSALVAS"]


class FechamentoIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    motivo: Annotated[Texto, Field(min_length=1)]
    versaoEsperada: Sha256Hex


# ---- Resposta da persistência ----


class _Valores(BaseModel):
    rfb: Money | None
    sap: Money | None
    delta: Money | None

    def valores(self) -> list[Decimal | None]:
        return [None if valor is None else Decimal(valor) for valor in (self.rfb, self.sap, self.delta)]


class _Aceite(_Valores):
    """Aceite na revisão vista ou congelada, com os valores do resultado que ele citou."""

    propostaPor: str
    justificativa: str
    evidencia: str | None
    aceitaPor: str
    parecer: str
    aceitaEm: datetime


class _Excecao(_Valores):
    findingId: UUID
    ordinal: StrictInt
    chave: StrictStr
    status: Status
    casoId: UUID | None
    revisao: StrictInt
    aceite: _Aceite | None


class _FechamentoGravado(BaseModel):
    situacao: Situacao
    motivo: str
    autorNome: str
    fechadoEm: datetime


class _Estado(BaseModel):
    runId: UUID
    resultHash: Sha256Hex
    coberturaComprovada: StrictBool | None
    coberturaPendente: StrictInt
    semComparacao: StrictInt
    totalExcecoes: StrictInt
    # Até MAX_RESSALVAS + 1: acima do limite, a execução não fecha e as demais não são lidas.
    excecoes: list[_Excecao]
    fechamento: _FechamentoGravado | None


# ---- Resposta pública ----


class Bloqueio(BaseModel):
    codigo: Codigo
    quantidade: int | None


class Ressalva(BaseModel):
    resultadoId: UUID
    ordinal: int
    chave: str
    status: Status
    rfb: str | None
    sap: str | None
    delta: str | None
    propostaPor: str
    justificativa: str
    evidencia: str | None
    aceitaPor: str
    parecer: str
    aceitaEm: datetime


class FechamentoOut(BaseModel):
    motivo: str
    autorNome: str
    fechadoEm: datetime


class RevisaoOut(BaseModel):
    runId: UUID
    hashResultado: str
    aprovacaoFiscal: Literal["NAO_APROVADA"]
    situacao: Literal["ABERTA"] | Situacao
    relatorioParcial: bool
    podeFechar: bool
    versao: str
    bloqueios: list[Bloqueio]
    ressalvas: list[Ressalva]
    fechamento: FechamentoOut | None


def _aceita(excecao: _Excecao) -> bool:
    return excecao.aceite is not None and excecao.aceite.valores() == excecao.valores()


def _avaliar(estado: _Estado) -> list[Bloqueio]:
    """O que impede fechar agora. Vazio = pode fechar, com ou sem ressalvas."""
    bloqueios: list[Bloqueio] = []
    if estado.coberturaComprovada is None:
        bloqueios.append(Bloqueio(codigo="COBERTURA_NAO_REGISTRADA", quantidade=None))
    elif not estado.coberturaComprovada:
        bloqueios.append(Bloqueio(codigo="COBERTURA_INSUFICIENTE", quantidade=None))
    if estado.semComparacao:
        bloqueios.append(Bloqueio(codigo="RESULTADOS_SEM_COMPARACAO", quantidade=estado.semComparacao))
    pendentes = sum(not _aceita(excecao) for excecao in estado.excecoes)
    if estado.totalExcecoes > MAX_RESSALVAS:
        bloqueios.append(Bloqueio(codigo="LIMITE_RESSALVAS", quantidade=estado.totalExcecoes))
    elif pendentes:
        bloqueios.append(Bloqueio(codigo="PENDENCIAS_SEM_ACEITE", quantidade=pendentes))
    return bloqueios


def _versao(estado: _Estado) -> str:
    revisoes = [[str(excecao.findingId), excecao.revisao] for excecao in estado.excecoes]
    return hashlib.sha256(canonical_json(revisoes).encode("utf-8")).hexdigest()


def _estado(resposta: Any, run_id: UUID) -> _Estado:
    try:
        estado = _Estado.model_validate(resposta)
    except ValidationError:
        raise PersistenceError("Fechamento fora do contrato") from None
    if estado.runId != run_id or len(estado.excecoes) != min(estado.totalExcecoes, MAX_RESSALVAS + 1):
        raise PersistenceError("Fechamento de outra execução ou incompleto")
    return estado


def _ressalva(excecao: _Excecao, aceite: _Aceite) -> Ressalva:
    return Ressalva(resultadoId=excecao.findingId, **{
        **aceite.model_dump(), **excecao.model_dump(exclude={"findingId", "casoId", "revisao", "aceite"})})


def _publicar(estado: _Estado, user: UserOut, raiz: str) -> RevisaoOut:
    gravado = estado.fechamento
    bloqueios = [] if gravado else _avaliar(estado)
    return RevisaoOut(
        runId=estado.runId, hashResultado=estado.resultHash, aprovacaoFiscal=APROVACAO_FISCAL,
        situacao=gravado.situacao if gravado else "ABERTA",
        relatorioParcial=not estado.coberturaComprovada or estado.coberturaPendente > 0,
        podeFechar=gravado is None and not bloqueios and papel(user, raiz) == "OPERACAO",
        versao=_versao(estado), bloqueios=bloqueios,
        ressalvas=[_ressalva(item, item.aceite) for item in estado.excecoes if item.aceite and _aceita(item)],
        fechamento=FechamentoOut(**gravado.model_dump(exclude={"situacao"})) if gravado else None,
    )


async def revisao_da_execucao(store: Persistence, run_id: UUID, environment: str, base_cnpj: str, user: UserOut) -> RevisaoOut:
    """Situação, bloqueios e aceites válidos, como a tela os vê. A exportação (cbs.dossie_api) usa a mesma leitura."""
    return _publicar(_estado(await store.get_fechamento(run_id, environment, base_cnpj), run_id), user, base_cnpj)


@router.get("/{run_id}/revisoes", response_model=RevisaoOut)
async def ler_revisao(
    request: Request, run_id: UUID, user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        return await revisao_da_execucao(store, run_id, environment, base_cnpj, user)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")


@router.post("/{run_id}/revisoes", status_code=201, response_model=RevisaoOut)
async def fechar(
    request: Request, run_id: UUID, corpo: FechamentoIn, user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    if papel(user, base_cnpj) != "OPERACAO":
        return error_response(request, 403, "FECHAMENTO_SEM_VINCULO")
    try:
        estado = _estado(await store.get_fechamento(run_id, environment, base_cnpj), run_id)
        if estado.fechamento is not None:
            return error_response(request, 409, "EXECUCAO_JA_FECHADA")
        if _versao(estado) != corpo.versaoEsperada:
            return error_response(request, 409, "FECHAMENTO_CONFLITANTE")
        if _avaliar(estado):
            return error_response(request, 409, "FECHAMENTO_BLOQUEADO")
        # Sem bloqueio, toda exceção está aceita. A persistência confere sob trava se ainda são estas revisões.
        return _publicar(_estado(await store.create_fechamento(run_id, {
            "environment": environment, "baseCnpj": base_cnpj, "resultHash": estado.resultHash,
            "situacao": "FECHADA_COM_RESSALVAS" if estado.excecoes else "FECHADA", "motivo": corpo.motivo,
            "ressalvas": [{"findingId": str(item.findingId), "casoId": str(item.casoId), "revisao": item.revisao}
                          for item in estado.excecoes],
            "autorId": user.id, "autorNome": user.name,
        }), run_id), user, base_cnpj)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")
    except Conflict as conflito:
        if conflito.code in ("EXECUCAO_JA_FECHADA", "FECHAMENTO_CONFLITANTE"):
            return error_response(request, 409, conflito.code)
        raise
