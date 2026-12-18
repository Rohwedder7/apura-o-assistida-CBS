"""Run persistido do motor de débitos (SPEC 04A-2a, ADR 012): /api/v1/conciliacoes.

A FastAPI é dona da regra: valida a evidência (Pydantic estrito, mesma forma do `Entrada` do motor), executa
`motor_debitos.executar`, calcula `inputSha256` e `runKey` e monta o run. O serviço TypeScript só confere a estrutura
e grava run + resultados numa transação (lock 727007 + UNIQUE), sem recalcular status nem hash.

- Só `demo`, só evidência sintética declarada (`evidenciaTipo = SINTETICA_SOFTWARE`), cobertura injetada pelo
  chamador. Toda resposta traz `aprovacaoFiscal = NAO_APROVADA`: isto é revisão de software, não aceite fiscal.
- Idempotência por conteúdo, sem Idempotency-Key: mesma entrada (em qualquer ordem) = mesmo runKey = 200 com o run
  existente; runKey existente com outro resultado = 409 RUN_CONFLICT.
- Resultados paginados por cursor opaco (base64url do JSON canônico {v, r, o, h}); cursor adulterado, de outro run ou
  de outro resultado = 400 CURSOR_INVALID.
- Não lê fatos persistidos (SapFact/RfbFactVersion) nem a cobertura real (adaptador pendente da 04A-2b).
- SPEC 04A-2b (parcial): cada item da página traz `id` (UUID público do resultado) e GET /api/v1/resultados/{id}
  devolve o detalhe no escopo, com as linhas `{itemId, valor}` de cada lado copiadas da composição e
  `rastreabilidade = ITEM_ID_INJETADO` (o itemId é o declarado pelo chamador sintético; não há ponteiro JSON nem
  linha SAP persistida a apontar). Id inexistente e outro escopo recebem o mesmo 404 RESULTADO_NAO_ENCONTRADO.
- O motor e o hash canônico rodam no threadpool para não bloquear o loop com até 10000 grupos.
"""
import base64
import binascii
import hashlib
import json
import re
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, model_validator

from cbs import access
from cbs.auth import CurrentUser
from cbs.batches import Environment, amount_text
from cbs.conciliacao_runs import (
    COVERAGE_ORIGIN,
    EVIDENCE_KIND,
    MAX_ITEMS_PER_SIDE,
    FindingDetailOut,
    FindingOut,
    RunOut,
)
from cbs.coverage import iso_z
from cbs.envelope import correlation_of, error_response
from cbs.jobs import CanonicalError, canonical_json
from cbs.motor_debitos import (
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
from cbs.persistence import Conflict, NotFound, Persistence, get_persistence

router = APIRouter(prefix="/api/v1/conciliacoes")
resultados_router = APIRouter(prefix="/api/v1/resultados")
Store = Annotated[Persistence, Depends(get_persistence)]
SUPPORTED_ENVIRONMENT = "demo"
APROVACAO_FISCAL = "NAO_APROVADA"
RASTREABILIDADE = "ITEM_ID_INJETADO"
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]
CURSOR_TEXT = re.compile(r"^[A-Za-z0-9_-]{1,512}$")
CURSOR_KEYS = frozenset({"v", "r", "o", "h"})


class ConciliacaoIn(Entrada):
    """Entrada do motor + a declaração de que a evidência é sintética (única aceita nesta fatia)."""

    evidenciaTipo: Literal["SINTETICA_SOFTWARE"]
    rfb: list[Item] = Field(max_length=MAX_ITEMS_PER_SIDE)
    sap: list[Item] = Field(max_length=MAX_ITEMS_PER_SIDE)

    @model_validator(mode="after")
    def _limite_cobertura(self) -> "ConciliacaoIn":
        if max(len(self.cobertura.rfb.grupos), len(self.cobertura.sap.grupos)) > MAX_ITEMS_PER_SIDE:
            raise ValueError("Cobertura com grupos acima do limite")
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


def comando_run(entrada: ConciliacaoIn, execucao: Execucao, correlation_id: str | None) -> dict[str, Any]:
    """Corpo de POST /internal/v1/reconciliation-runs. runKey = sha256({manifesto de saída, inputSha256})."""
    manifesto = execucao.manifesto.model_dump(mode="json")
    input_sha256 = _sha256(entrada_canonica(entrada, execucao.manifesto))
    escopo = execucao.manifesto.escopo
    body: dict[str, Any] = {
        "environment": escopo.ambiente, "baseCnpj": escopo.baseCnpj, "pa": escopo.pa,
        "corte": manifesto["corte"], "layout": manifesto["layout"], "regraVersao": manifesto["regraVersao"],
        "tolerancia": manifesto["tolerancia"], "agregacao": manifesto["agregacao"],
        "manifestSha256": _sha256(manifesto), "inputSha256": input_sha256,
        "runKeySha256": _sha256({"manifesto": manifesto, "inputSha256": input_sha256}),
        "resultHash": execucao.hash, "evidenceKind": EVIDENCE_KIND, "coverageOrigin": COVERAGE_ORIGIN,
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
    """Cursor fora do formato, de outro run ou de outro resultado."""


def encode_cursor(run: RunOut, ordinal: int) -> str:
    raw = canonical_json({"v": 1, "r": run.id, "o": ordinal, "h": run.resultHash[:16]}).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def decode_cursor(text: str, run: RunOut) -> int:
    """Ordinal após o qual a página começa. Só aceita o texto exato que encode_cursor produziria para este run."""
    if not CURSOR_TEXT.fullmatch(text):
        raise CursorInvalido
    try:
        raw = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
        data = json.loads(raw.decode("utf-8"))
    except (binascii.Error, ValueError):
        raise CursorInvalido from None
    if not isinstance(data, dict) or set(data) != CURSOR_KEYS:
        raise CursorInvalido
    ordinal = data["o"]
    if (type(ordinal) is not int or not 1 <= ordinal < run.findingCount or type(data["v"]) is not int
            or data["v"] != 1 or data["r"] != run.id or data["h"] != run.resultHash[:16]):
        raise CursorInvalido
    try:
        canonical = encode_cursor(run, ordinal)
    except CanonicalError:
        raise CursorInvalido from None
    if canonical != text:
        raise CursorInvalido
    return ordinal


# ---- Saída pública ----


class Evidencia(BaseModel):
    tipo: Literal["SINTETICA_SOFTWARE"]
    coberturaOrigem: Literal["INJETADA"]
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
    linhasRfb: list[Parte]
    linhasSap: list[Parte]
    rastreabilidade: Literal["ITEM_ID_INJETADO"]


class PaginaResultados(ExecucaoResumo):
    itens: list[ResultadoItem]
    proximoCursor: str | None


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


def _calcular(body: ConciliacaoIn, correlation: str | None) -> dict[str, Any]:
    """Motor + hashes canônicos (CPU, até 10000 grupos): executado fora do loop de eventos."""
    return comando_run(body, executar(body), correlation)


@router.post("", status_code=201, response_model=ExecucaoCriada)
async def criar(request: Request, response: Response, body: ConciliacaoIn, user: CurrentUser, store: Store):
    if body.manifesto.escopo.ambiente != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    # SPEC 06A: escopo do manifesto conferido antes do cálculo e da gravação.
    await access.exigir(request, store, user, body.manifesto.escopo.baseCnpj, body.manifesto.escopo.ambiente,
                        escrita=True)
    correlation = correlation_of(request)
    command = await run_in_threadpool(_calcular, body, correlation)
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


@router.get("/{run_id}/resultados", response_model=PaginaResultados)
async def resultados(
    request: Request, run_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    limit: Annotated[int, Query(ge=1, le=500)] = 100, cursor: Annotated[str | None, Query()] = None,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    correlation_of(request)
    try:
        run = await store.get_reconciliation_run(run_id, environment, base_cnpj)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")
    try:
        after = 0 if cursor is None else decode_cursor(cursor, run)
    except CursorInvalido:
        return error_response(request, 400, "CURSOR_INVALID")
    try:
        page = await store.list_reconciliation_findings(run_id, environment, base_cnpj, after_ordinal=after,
                                                        limit=limit)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")
    following = None if page.nextAfterOrdinal is None else encode_cursor(run, page.nextAfterOrdinal)
    return PaginaResultados(**resumo(run), itens=[resultado_item(item) for item in page.items],
                            proximoCursor=following)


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
        delta=item.delta, efeitoPonte=item.efeitoPonte, linhasRfb=list(item.composicao.rfb),
        linhasSap=list(item.composicao.sap), rastreabilidade=RASTREABILIDADE,
    )
