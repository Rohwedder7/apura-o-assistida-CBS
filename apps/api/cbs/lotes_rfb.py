"""Leitura pública dos lotes e fatos da Receita (SPEC 02E): /api/v1/lotes-rfb e /api/v1/fatos-rfb.

Somente dados locais já promovidos; nenhum GET chama a Receita ou escreve. Os itens são montados campo a campo
(allowlist): nunca rawRef, rawBytes, attributes (NIs de terceiros), contentHash ou identificador da solicitação.
`fatos-rfb` devolve a ÚLTIMA VERSÃO CONHECIDA por (itemKey, métrica) no escopo, feed e PA: um fato ausente de um
lote mais novo continua listado. Não é saldo nem apuração, e não traz totais. SPEC 02H-S0: `conflitoVersao` marca o
empate de `originAt` com conteúdo divergente (o valor listado não pode ser somado).
"""
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel

from cbs.auth import CurrentUser
from cbs.batches import Environment, SourceBatchOut
from cbs.envelope import correlation_of, error_response
from cbs.importacoes import PA_PATTERN
from cbs.persistence import CursorNotFound, NotFound, Persistence, get_persistence
from cbs.sincronizacoes import SUPPORTED_ENVIRONMENT, ValidationFailure, cursor_uuid
from cbs.syncs import Feed, RfbFactOut, RfbLatestFactOut

router = APIRouter(prefix="/api/v1/lotes-rfb")
facts_router = APIRouter(prefix="/api/v1/fatos-rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]


class LoteRfb(BaseModel):
    loteId: str
    feed: Feed
    versao: int
    sha256: str
    versaoEsquema: str
    geradoEm: datetime
    capturadoEm: datetime
    registros: int
    itens: int


class PaginaLotesRfb(BaseModel):
    itens: list[LoteRfb]
    proximo: int | None


class Identidade(BaseModel):
    itemKey: str
    origem: int | None
    documento: int | None
    chave: str | None
    tipo: int | None
    numeroDarf: str | None
    sequencial: int | None


class FatoRfb(BaseModel):
    loteId: str
    ordinal: int
    feed: Feed
    pa: str
    metrica: str
    valor: str
    valueSource: Literal["INFORMADO", "OMITIDO_ZERO"] | None
    identidade: Identidade
    perspectiva: str | None
    caminhoOrigem: str | None
    versaoFato: int
    origemEm: datetime
    origemFonte: str
    conhecidoEm: datetime


class PaginaFatosLote(BaseModel):
    itens: list[FatoRfb]
    proximo: int | None


class FatoVigenteRfb(FatoRfb):
    conflitoVersao: bool


class PaginaFatosRfb(BaseModel):
    itens: list[FatoVigenteRfb]
    proximo: str | None
    semantica: Literal["ULTIMA_VERSAO_CONHECIDA"]


def lote_rfb(batch: SourceBatchOut) -> LoteRfb:
    return LoteRfb(
        loteId=batch.id, feed=batch.origin.removeprefix("RFB_"), versao=batch.version, sha256=batch.sha256,
        versaoEsquema=batch.schemaVersion, geradoEm=batch.generatedAt, capturadoEm=batch.capturedAt,
        registros=batch.recordCount, itens=batch.itemCount,
    )


def fato_rfb(fact: RfbFactOut) -> FatoRfb:
    return FatoRfb(
        loteId=fact.batchId, ordinal=fact.ordinal, feed=fact.feed, pa=fact.pa, metrica=fact.metric, valor=fact.amount,
        valueSource=fact.valueSource,
        identidade=Identidade(itemKey=fact.itemKey, origem=fact.origem, documento=fact.documento,
                              chave=fact.documentKey, tipo=fact.tipo, numeroDarf=fact.numeroDarf,
                              sequencial=fact.sequencial),
        perspectiva=fact.perspective, caminhoOrigem=fact.sourcePointer, versaoFato=fact.versionSeq,
        origemEm=fact.originAt, origemFonte=fact.originSource, conhecidoEm=fact.knownAt,
    )


def fato_vigente_rfb(fact: RfbLatestFactOut) -> FatoVigenteRfb:
    return FatoVigenteRfb(**fato_rfb(fact).model_dump(), conflitoVersao=fact.conflitoVersao)


def _demo_only(environment: str) -> None:
    if environment != SUPPORTED_ENVIRONMENT:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")


@router.get("", response_model=PaginaLotesRfb)
async def listar(
    request: Request, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery, feed: Annotated[Feed, Query()],
    apos: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0, limite: Annotated[int, Query(ge=1, le=100)] = 50,
):
    _demo_only(environment)
    correlation_of(request)
    page = await store.list_source_batches(environment, base_cnpj, f"RFB_{feed}", limit=limite, after_version=apos)
    return PaginaLotesRfb(itens=[lote_rfb(batch) for batch in page.batches], proximo=page.nextAfterVersion)


@router.get("/{lote_id}/fatos", response_model=PaginaFatosLote)
async def fatos_do_lote(
    request: Request, lote_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    apos: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0, limite: Annotated[int, Query(ge=1, le=500)] = 100,
):
    _demo_only(environment)
    correlation_of(request)
    try:
        page = await store.list_rfb_lot_facts(lote_id, environment, base_cnpj, after_ordinal=apos, limit=limite)
    except NotFound:
        return error_response(request, 404, "LOTE_RFB_NAO_ENCONTRADO")
    return PaginaFatosLote(itens=[fato_rfb(fact) for fact in page.facts], proximo=page.nextAfterOrdinal)


@facts_router.get("", response_model=PaginaFatosRfb)
async def ultimas_versoes(
    request: Request, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery, feed: Annotated[Feed, Query()],
    pa: Annotated[str, Query(pattern=PA_PATTERN)], apos: Annotated[str | None, Query(max_length=64)] = None,
    limite: Annotated[int, Query(ge=1, le=500)] = 100,
):
    _demo_only(environment)
    after = cursor_uuid(apos)
    correlation_of(request)
    try:
        page = await store.list_rfb_facts(environment, base_cnpj, feed, pa, after=after, limit=limite)
    except CursorNotFound:
        raise ValidationFailure("CURSOR_INVALIDO") from None
    return PaginaFatosRfb(itens=[fato_vigente_rfb(fact) for fact in page.facts], proximo=page.nextAfter,
                          semantica="ULTIMA_VERSAO_CONHECIDA")
