"""Run persistido do motor de débitos (SPEC 04A-2a, ADR 012): /api/v1/conciliacoes.

A FastAPI é dona da regra: valida a evidência (Pydantic estrito, mesma forma do `Entrada` do motor), executa
`motor_debitos.executar`, calcula `inputSha256` e `runKey` e monta o run. O serviço TypeScript só confere a estrutura
e grava run + resultados numa transação (lock 727007 + UNIQUE), sem recalcular status nem hash.

- Só `demo`. No POST /api/v1/conciliacoes, só evidência sintética declarada (`evidenciaTipo = SINTETICA_SOFTWARE`) e
  cobertura injetada pelo chamador. Toda resposta traz `aprovacaoFiscal = NAO_APROVADA`: isto é revisão de software, não aceite fiscal.
- Idempotência por conteúdo, sem Idempotency-Key: mesma entrada (em qualquer ordem) = mesmo runKey = 200 com o run
  existente; runKey existente com outro resultado = 409 RUN_CONFLICT.
- Resultados paginados por cursor opaco (base64url do JSON canônico {v, r, o, h}); cursor adulterado, de outro run ou
  de outro resultado = 400 CURSOR_INVALID.
- SPEC 04A-2b.1: POST /api/v1/conciliacoes/dados-gravados monta a evidência no servidor a partir dos fatos gravados no
  corte (cbs.conciliacao_fontes), com `evidenciaTipo = DADOS_GRAVADOS` e cobertura DERIVADA. O chamador só informa
  escopo e corte; o POST sintético continua sem ler fatos. A chave da execução inclui o tipo da evidência gravada, para
  uma entrada sintética idêntica nunca tomar o lugar do run. O detalhe resolve o ponteiro na leitura
  (`rastreabilidade = PONTEIRO_PERSISTIDO`); ponteiro que não está no escopo volta com os campos de origem nulos.
- SPEC 04A-2b (parcial): cada item da página traz `id` (UUID público do resultado) e GET /api/v1/resultados/{id}
  devolve o detalhe no escopo, com as linhas `{itemId, valor}` de cada lado copiadas da composição e
  `rastreabilidade = ITEM_ID_INJETADO` (o itemId é o declarado pelo chamador sintético; não há ponteiro JSON nem
  linha SAP persistida a apontar). Id inexistente e outro escopo recebem o mesmo 404 RESULTADO_NAO_ENCONTRADO.
- SPEC 04A-2b.4: GET /api/v1/conciliacoes lista os runs de ambiente + raiz + PA, do mais recente para o mais antigo, só
  com o resumo (sem hashes). O cursor opaco {v, e, b, p, a} só vale no escopo em que foi emitido.
- SPEC 05B-2: `situacao` em GET .../resultados filtra no servidor e preenche `filtro` com a quantidade e as somas da
  situação no run inteiro. Situação fora da ponte tem só a quantidade. O cursor filtrado leva `s` e só vale no próprio
  filtro. O que a persistência devolve é conferido com o run; se não confere, 503.
- O motor e o hash canônico rodam no threadpool para não bloquear o loop com até 10000 grupos.
"""
import base64
import binascii
import hashlib
import json
import re
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, model_validator

from cbs import access, conciliacao_fontes
from cbs.auth import CurrentUser
from cbs.batches import Environment, amount_text
from cbs.conciliacao_runs import (
    COVERAGE_ORIGIN,
    DERIVED_COVERAGE,
    EVIDENCE_KIND,
    MAX_ITEMS_PER_SIDE,
    PERSISTED_KIND,
    CoverageOrigin,
    EvidenceKind,
    FindingDetailOut,
    FindingOut,
    FindingPage,
    RunOut,
    RunSummaryOut,
)
from cbs.coverage import iso_z
from cbs.envelope import correlation_of, error_response
from cbs.jobs import CanonicalError, canonical_json
from cbs.motor_debitos import (
    CHAVE_44,
    ELEGIVEIS,
    ZERO,
    Composicao,
    Contagens,
    Entrada,
    Escopo,
    Execucao,
    Identidade,
    Item,
    Lado,
    ManifestoSaida,
    Parte,
    Ponte,
    Status,
    executar,
)
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, get_persistence

router = APIRouter(prefix="/api/v1/conciliacoes")
resultados_router = APIRouter(prefix="/api/v1/resultados")
Store = Annotated[Persistence, Depends(get_persistence)]
SUPPORTED_ENVIRONMENT = "demo"
APROVACAO_FISCAL = "NAO_APROVADA"
RASTREABILIDADE: dict[str, str] = {EVIDENCE_KIND: "ITEM_ID_INJETADO", PERSISTED_KIND: "PONTEIRO_PERSISTIDO"}
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]
PaQuery = Annotated[str, Query(pattern=r"^20[2-9][0-9]-(0[1-9]|1[0-2])$")]
CURSOR_TEXT = re.compile(r"^[A-Za-z0-9_-]{1,512}$")
CURSOR_KEYS = frozenset({"v", "r", "o", "h"})
LIST_CURSOR_KEYS = frozenset({"v", "e", "b", "p", "a"})


class ConciliacaoIn(Entrada):
    """Entrada do motor + a declaração de que a evidência é sintética (única que o chamador pode declarar)."""

    evidenciaTipo: Literal["SINTETICA_SOFTWARE"]
    rfb: list[Item] = Field(max_length=MAX_ITEMS_PER_SIDE)
    sap: list[Item] = Field(max_length=MAX_ITEMS_PER_SIDE)

    @model_validator(mode="after")
    def _limite_cobertura(self) -> "ConciliacaoIn":
        if max(len(self.cobertura.rfb.grupos), len(self.cobertura.sap.grupos)) > MAX_ITEMS_PER_SIDE:
            raise ValueError("Cobertura com grupos acima do limite")
        return self

    @model_validator(mode="after")
    def _chaves_de_44_digitos(self) -> "ConciliacaoIn":
        """O motor aceita chave de 1 a 100 caracteres (04A-2b.5) só para os dados gravados; aqui são 44 dígitos."""
        grupos = [*self.cobertura.rfb.grupos, *self.cobertura.sap.grupos]
        identidades = [*self.rfb, *self.sap, *(grupo.identidade for grupo in grupos)]
        if not all(CHAVE_44.fullmatch(identidade.chave) for identidade in identidades):
            raise ValueError("Chave precisa ter 44 dígitos")
        return self


# ---- Hashes da execução ----


def _sha256(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def _item(item: Item) -> dict[str, str]:
    return {**item.identidade().model_dump(mode="json"), "itemId": item.itemId, "valor": amount_text(item.valor) or ""}


def _itens(itens: list[Item]) -> list[dict[str, str]]:
    ordenados = sorted(itens, key=lambda item: (item.identidade().tupla(), item.itemId, item.valor))
    return [_item(item) for item in ordenados]


def entrada_canonica(entrada: Entrada, manifesto: ManifestoSaida) -> dict[str, Any]:
    """Entrada sem ordem: itens e grupos de cobertura ordenados; manifesto já normalizado (corte em UTC Z)."""
    cobertura = {
        lado: {
            "comprovada": getattr(entrada.cobertura, lado).comprovada,
            "grupos": [
                {"identidade": grupo.identidade.model_dump(mode="json"), "comprovada": grupo.comprovada}
                for grupo in sorted(getattr(entrada.cobertura, lado).grupos, key=lambda g: g.identidade.tupla())
            ],
        }
        for lado in ("rfb", "sap")
    }
    return {"manifesto": manifesto.model_dump(mode="json"), "rfb": _itens(entrada.rfb), "sap": _itens(entrada.sap),
            "cobertura": cobertura}


def comando_run(entrada: Entrada, execucao: Execucao, correlation_id: str | None, *,
                evidence_kind: EvidenceKind = EVIDENCE_KIND,
                coverage_origin: CoverageOrigin = COVERAGE_ORIGIN) -> dict[str, Any]:
    """Corpo de POST /internal/v1/reconciliation-runs. runKey = sha256({manifesto de saída, inputSha256}), mais o tipo
    da evidência quando ela não é a sintética (cujas chaves não mudam)."""
    manifesto = execucao.manifesto.model_dump(mode="json")
    input_sha256 = _sha256(entrada_canonica(entrada, execucao.manifesto))
    chave = {"manifesto": manifesto, "inputSha256": input_sha256}
    if evidence_kind != EVIDENCE_KIND:
        chave["evidencia"] = evidence_kind
    escopo = execucao.manifesto.escopo
    cobertura = (entrada.cobertura.rfb, entrada.cobertura.sap)
    body: dict[str, Any] = {
        "environment": escopo.ambiente, "baseCnpj": escopo.baseCnpj, "pa": escopo.pa,
        "corte": manifesto["corte"], "layout": manifesto["layout"], "regraVersao": manifesto["regraVersao"],
        "tolerancia": manifesto["tolerancia"], "agregacao": manifesto["agregacao"],
        "manifestSha256": _sha256(manifesto), "inputSha256": input_sha256,
        "runKeySha256": _sha256(chave),
        "resultHash": execucao.hash, "evidenceKind": evidence_kind, "coverageOrigin": coverage_origin,
        # SPEC 04D-3: já está em inputSha256, por lado e por grupo; aqui vai só o resumo, fora das chaves e dos hashes.
        "coberturaComprovada": all(lado.comprovada and all(grupo.comprovada for grupo in lado.grupos) for lado in cobertura),
        "itemCounts": {"rfb": len(entrada.rfb), "sap": len(entrada.sap)},
        "contagens": execucao.contagens.model_dump(mode="json"), "ponte": execucao.ponte.model_dump(mode="json"),
        "findingCount": len(execucao.resultados),
        "findings": [
            {"ordinal": ordinal, **linha.identidade.model_dump(mode="json"),
             **linha.model_dump(mode="json", exclude={"identidade"})}
            for ordinal, linha in enumerate(execucao.resultados, start=1)
        ],
    }
    if correlation_id is not None:
        body["correlationId"] = correlation_id
    return body


# ---- Cursor opaco ----


class CursorInvalido(Exception):
    """Cursor fora do formato, de outro run, de outro resultado ou de outro escopo."""


def _fechar_cursor(data: dict[str, Any]) -> str:
    return base64.urlsafe_b64encode(canonical_json(data).encode("utf-8")).rstrip(b"=").decode("ascii")


def _abrir_cursor(text: str, chaves: frozenset[str]) -> dict[str, Any]:
    if not CURSOR_TEXT.fullmatch(text):
        raise CursorInvalido
    try:
        raw = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
        data = json.loads(raw.decode("utf-8"))
    except (binascii.Error, ValueError):
        raise CursorInvalido from None
    if not isinstance(data, dict) or set(data) != chaves:
        raise CursorInvalido
    return data


def encode_cursor(run: RunOut, ordinal: int, situacao: Status | None = None) -> str:
    filtro = {} if situacao is None else {"s": situacao.value}
    return _fechar_cursor({"v": 1, "r": run.id, "o": ordinal, "h": run.resultHash[:16], **filtro})


def decode_cursor(text: str, run: RunOut, situacao: Status | None = None) -> int:
    """Ordinal após o qual a página começa. Só aceita o texto exato que encode_cursor produziria para este run e filtro."""
    data = _abrir_cursor(text, CURSOR_KEYS if situacao is None else CURSOR_KEYS | {"s"})
    ordinal = data["o"]
    if (type(ordinal) is not int or not 1 <= ordinal < run.findingCount or type(data["v"]) is not int
            or data["v"] != 1 or data["r"] != run.id or data["h"] != run.resultHash[:16]):
        raise CursorInvalido
    try:
        canonical = encode_cursor(run, ordinal, situacao)
    except CanonicalError:
        raise CursorInvalido from None
    if canonical != text:
        raise CursorInvalido
    return ordinal


def encode_list_cursor(environment: str, base_cnpj: str, pa: str, run_id: str) -> str:
    return _fechar_cursor({"v": 1, "e": environment, "b": base_cnpj, "p": pa, "a": run_id})


def decode_list_cursor(text: str, environment: str, base_cnpj: str, pa: str) -> str:
    """Run após o qual a página começa. Recodificar com o escopo da query e comparar o texto confere, de uma vez, a
    versão, o escopo e a forma canônica."""
    run_id = _abrir_cursor(text, LIST_CURSOR_KEYS)["a"]
    try:
        canonical = encode_list_cursor(environment, base_cnpj, pa, str(UUID(run_id)))
    except (AttributeError, TypeError, ValueError):
        raise CursorInvalido from None
    if canonical != text:
        raise CursorInvalido
    return run_id


# ---- Saída pública ----


class Evidencia(BaseModel):
    tipo: EvidenceKind
    coberturaOrigem: CoverageOrigin
    rfb: int
    sap: int


class ExecucaoResumo(BaseModel):
    runId: str
    aprovacaoFiscal: Literal["NAO_APROVADA"]
    evidencia: Evidencia
    manifesto: ManifestoSaida
    hashResultado: str
    chaveExecucao: str
    entradaSha256: str
    contagens: Contagens
    ponte: Ponte
    totalGrupos: int
    criadoEm: datetime


class ExecucaoCriada(ExecucaoResumo):
    created: bool


class ResultadoItem(BaseModel):
    id: str
    ordinal: int
    identidade: Identidade
    status: Status
    motivo: str | None
    ladoObservado: Lado | None
    rfb: str | None
    sap: str | None
    delta: str | None
    efeitoPonte: str | None
    composicao: Composicao


class LinhaRfb(Parte):
    """Parte da composição + origem no arquivo da Receita; nulos = ponteiro não resolvido neste escopo."""

    batchId: str | None
    ordinal: int | None
    sourcePointer: str | None


class LinhaSap(Parte):
    """Parte da composição + linha do arquivo SAP; nulos = ponteiro não resolvido neste escopo."""

    importId: str | None
    ordinal: int | None
    sheet: str | None
    line: int | None


class ResultadoDetalhe(BaseModel):
    """Detalhe de um resultado. Sem hashes de entrada/manifesto/runKey nem caminho ou nome de arquivo."""

    id: str
    runId: str
    aprovacaoFiscal: Literal["NAO_APROVADA"]
    evidencia: Evidencia
    hashResultado: str
    criadoEm: datetime
    ordinal: int
    identidade: Identidade
    status: Status
    motivo: str | None
    ladoObservado: Lado | None
    rfb: str | None
    sap: str | None
    delta: str | None
    efeitoPonte: str | None
    linhasRfb: list[LinhaRfb | Parte]
    linhasSap: list[LinhaSap | Parte]
    rastreabilidade: Literal["ITEM_ID_INJETADO", "PONTEIRO_PERSISTIDO"]


class SomasFiltro(BaseModel):
    """Null = nenhum valor daquele lado ou situação fora da ponte, que não se soma. Nunca "0.00" por ausência."""

    receita: str | None = None
    sap: str | None = None
    efeitoPonte: str | None = None


class FiltroResultados(BaseModel):
    situacao: Status
    grupos: int
    somas: SomasFiltro


class PaginaResultados(ExecucaoResumo):
    itens: list[ResultadoItem]
    proximoCursor: str | None
    filtro: FiltroResultados | None


class ExecucaoListada(BaseModel):
    """Item da lista: o bastante para reconhecer a execução e abri-la. Sem hashes, tolerância nem ponte."""

    runId: str
    evidenciaTipo: EvidenceKind
    corte: str
    criadoEm: datetime
    totalGrupos: int
    contagens: Contagens


class PaginaExecucoes(BaseModel):
    aprovacaoFiscal: Literal["NAO_APROVADA"]
    itens: list[ExecucaoListada]
    proximoCursor: str | None


def execucao_listada(run: RunSummaryOut) -> ExecucaoListada:
    return ExecucaoListada(runId=run.id, evidenciaTipo=run.evidenceKind, corte=iso_z(run.corte),
                           criadoEm=run.createdAt, totalGrupos=run.findingCount, contagens=run.contagens)


def resumo(run: RunOut) -> dict[str, Any]:
    manifesto = ManifestoSaida(
        escopo=Escopo(ambiente=run.environment, baseCnpj=run.baseCnpj, pa=run.pa), corte=iso_z(run.corte),
        layout=run.layout, regraVersao=run.regraVersao, tolerancia=run.tolerancia, agregacao=run.agregacao,
    )
    return {
        "runId": run.id, "aprovacaoFiscal": APROVACAO_FISCAL,
        "evidencia": Evidencia(tipo=run.evidenceKind, coberturaOrigem=run.coverageOrigin, rfb=run.rfbItems,
                               sap=run.sapItems),
        "manifesto": manifesto, "hashResultado": run.resultHash, "chaveExecucao": run.runKeySha256,
        "entradaSha256": run.inputSha256, "contagens": run.contagens, "ponte": run.ponte,
        "totalGrupos": run.findingCount, "criadoEm": run.createdAt,
    }


def _identidade(item: FindingOut) -> Identidade:
    return Identidade(pa=item.pa, natureza=item.natureza, modelo=item.modelo, origem=item.origem, chave=item.chave,
                      metrica=item.metrica)


def resultado_item(item: FindingOut) -> ResultadoItem:
    identidade = _identidade(item)
    return ResultadoItem(id=item.id, ordinal=item.ordinal, identidade=identidade, status=item.status, motivo=item.motivo,
                         ladoObservado=item.ladoObservado, rfb=item.rfb, sap=item.sap, delta=item.delta,
                         efeitoPonte=item.efeitoPonte, composicao=item.composicao)


def filtro_conferido(run: RunOut, situacao: Status, page: FindingPage) -> FiltroResultados:
    """Quantidade e somas da situação, só se a leitura confere com o run. Fora da ponte, os valores não são somados."""
    lido = page.resumo
    if (lido is None or (lido.status, lido.grupos) != (situacao, run.contagens.porStatus.get(situacao, 0))
            or any(item.status != situacao for item in page.items)):
        raise PersistenceError("Leitura filtrada não confere com a execução")
    somas = SomasFiltro()
    if situacao in ELEGIVEIS:
        receita, sap, efeito = (ZERO if valor is None else Decimal(valor) for valor in (lido.rfb, lido.sap, lido.efeitoPonte))
        if efeito != sap - receita:
            raise PersistenceError("Somas do filtro não fecham com a ponte")
        somas = SomasFiltro(receita=lido.rfb, sap=lido.sap, efeitoPonte=lido.efeitoPonte)
    return FiltroResultados(situacao=situacao, grupos=lido.grupos, somas=somas)


def _calcular(body: ConciliacaoIn, correlation: str | None) -> dict[str, Any]:
    """Motor + hashes canônicos (CPU, até 10000 grupos): executado fora do loop de eventos."""
    return comando_run(body, executar(body), correlation)


def _calcular_gravados(leitura: conciliacao_fontes.Leitura, correlation: str | None) -> dict[str, Any]:
    entrada = conciliacao_fontes.montar(leitura)
    return comando_run(entrada, executar(entrada), correlation, evidence_kind=PERSISTED_KIND,
                       coverage_origin=DERIVED_COVERAGE)


async def _publicar(request: Request, response: Response, store: Persistence, command: dict[str, Any],
                    correlation: str):
    try:
        run = await store.create_reconciliation_run(command, correlation_id=correlation)
    except Conflict as error:
        if error.code == "RUN_CONFLICT":
            return error_response(request, 409, "RUN_CONFLICT")
        return error_response(request, 500, "INTERNAL")
    if (run.runKeySha256, run.resultHash) != (command["runKeySha256"], command["resultHash"]):
        return error_response(request, 500, "INTERNAL")
    if not run.created:
        response.status_code = 200
    return ExecucaoCriada(**resumo(run), created=run.created)


@router.post("", status_code=201, response_model=ExecucaoCriada)
async def criar(request: Request, response: Response, body: ConciliacaoIn, user: CurrentUser, store: Store):
    if body.manifesto.escopo.ambiente != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    # SPEC 06A: escopo do manifesto conferido antes do cálculo e da gravação.
    await access.exigir(request, store, user, body.manifesto.escopo.baseCnpj, body.manifesto.escopo.ambiente,
                        escrita=True)
    correlation = correlation_of(request)
    command = await run_in_threadpool(_calcular, body, correlation)
    return await _publicar(request, response, store, command, correlation)


@router.post("/dados-gravados", status_code=201, response_model=ExecucaoCriada)
async def criar_dos_gravados(request: Request, response: Response, body: conciliacao_fontes.DadosGravadosIn,
                             user: CurrentUser, store: Store):
    if body.environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    await access.exigir(request, store, user, body.baseCnpj, body.environment, escrita=True)
    correlation = correlation_of(request)
    try:
        leitura = await conciliacao_fontes.ler(store, body)
    except conciliacao_fontes.Recusa as recusa:
        return error_response(request, 422, recusa.code, quantidade=recusa.quantidade)
    command = await run_in_threadpool(_calcular_gravados, leitura, correlation)
    return await _publicar(request, response, store, command, correlation)


@router.get("", response_model=PaginaExecucoes)
async def listar(
    request: Request, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery, pa: PaQuery,
    limit: Annotated[int, Query(ge=1, le=50)] = 10, cursor: Annotated[str | None, Query()] = None,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        after = None if cursor is None else decode_list_cursor(cursor, environment, base_cnpj, pa)
        page = await store.list_reconciliation_runs(environment, base_cnpj, pa, after_id=after, limit=limit)
    except CursorInvalido:
        return error_response(request, 400, "CURSOR_INVALID")
    except NotFound:
        # Sem cursor, 404 só pode ser persistência antiga, sem a rota: segue como indisponibilidade (503).
        if cursor is None:
            raise
        return error_response(request, 400, "CURSOR_INVALID")
    following = None if page.nextAfterId is None else encode_list_cursor(environment, base_cnpj, pa, page.nextAfterId)
    return PaginaExecucoes(aprovacaoFiscal=APROVACAO_FISCAL, itens=[execucao_listada(item) for item in page.items],
                           proximoCursor=following)


@router.get("/{run_id}/resultados", response_model=PaginaResultados)
async def resultados(
    request: Request, run_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    limit: Annotated[int, Query(ge=1, le=500)] = 100, cursor: Annotated[str | None, Query()] = None,
    situacao: Annotated[Status | None, Query()] = None,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    correlation_of(request)
    try:
        run = await store.get_reconciliation_run(run_id, environment, base_cnpj)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")
    try:
        after = 0 if cursor is None else decode_cursor(cursor, run, situacao)
    except CursorInvalido:
        return error_response(request, 400, "CURSOR_INVALID")
    try:
        page = await store.list_reconciliation_findings(run_id, environment, base_cnpj, after_ordinal=after,
                                                        limit=limit, status=situacao)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")
    filtro = None if situacao is None else filtro_conferido(run, situacao, page)
    following = None if page.nextAfterOrdinal is None else encode_cursor(run, page.nextAfterOrdinal, situacao)
    return PaginaResultados(**resumo(run), itens=[resultado_item(item) for item in page.items],
                            proximoCursor=following, filtro=filtro)


def _linhas(item: FindingDetailOut) -> dict[str, Any]:
    """Linhas de cada lado: a composição como gravada ou, em run de dados gravados, com a origem de cada item."""
    rfb, sap = item.composicao.rfb, item.composicao.sap
    if item.run.evidenceKind != PERSISTED_KIND:
        return {"linhasRfb": rfb, "linhasSap": sap}
    if item.ponteiros is None:
        raise PersistenceError("Detalhe de run gravado sem ponteiros")
    origem_rfb = {ponteiro.itemId: ponteiro.model_dump() for ponteiro in item.ponteiros.rfb}
    origem_sap = {ponteiro.itemId: ponteiro.model_dump() for ponteiro in item.ponteiros.sap}
    sem_rfb = {"batchId": None, "ordinal": None, "sourcePointer": None}
    sem_sap = {"importId": None, "ordinal": None, "sheet": None, "line": None}
    return {
        "linhasRfb": [LinhaRfb(**{**sem_rfb, **origem_rfb.get(p.itemId, {}), **p.model_dump()}) for p in rfb],
        "linhasSap": [LinhaSap(**{**sem_sap, **origem_sap.get(p.itemId, {}), **p.model_dump()}) for p in sap],
    }


@resultados_router.get("/{finding_id}", response_model=ResultadoDetalhe)
async def detalhe(
    request: Request, finding_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    correlation_of(request)
    try:
        item: FindingDetailOut = await store.get_reconciliation_finding(finding_id, environment, base_cnpj)
    except NotFound:
        return error_response(request, 404, "RESULTADO_NAO_ENCONTRADO")
    run = item.run
    return ResultadoDetalhe(
        id=item.id, runId=item.runId, aprovacaoFiscal=APROVACAO_FISCAL,
        evidencia=Evidencia(tipo=run.evidenceKind, coberturaOrigem=run.coverageOrigin, rfb=run.rfbItems,
                            sap=run.sapItems),
        hashResultado=run.resultHash, criadoEm=run.createdAt, ordinal=item.ordinal, identidade=_identidade(item),
        status=item.status, motivo=item.motivo, ladoObservado=item.ladoObservado, rfb=item.rfb, sap=item.sap,
        delta=item.delta, efeitoPonte=item.efeitoPonte, **_linhas(item), rastreabilidade=RASTREABILIDADE[run.evidenceKind],
    )
