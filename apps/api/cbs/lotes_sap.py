"""Leitura pública dos lotes SAP promovidos (SPEC 03B, ADR 010): /api/v1/lotes-sap.

Lista as versões confirmadas de um escopo e layout (filtro opcional por competência), o detalhe de um lote e os fatos
copiados do staging com a origem (aba, linha, ordinal). Versões antigas continuam recuperáveis: nada é apagado nem
sobrescrito. `versaoAtual` é a maior versão do escopo e layout (inclui lotes legados da 01A) e é o valor esperado em
`baseVersao` na próxima confirmação. Nunca expõe rawRef, opções, hash da chave idempotente ou nome do arquivo.
"""
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel

from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.envelope import correlation_of, error_response
from cbs.importacoes import PA_PATTERN, AtributosNota, LoteSap, lote_sap
from cbs.persistence import NotFound, Persistence, get_persistence
from cbs.sap_import import LAYOUT_VERSION

router = APIRouter(prefix="/api/v1/lotes-sap")
Store = Annotated[Persistence, Depends(get_persistence)]
SUPPORTED_ENVIRONMENT = "demo"
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]
LayoutQuery = Annotated[str, Query(alias="layoutVersion", pattern=r"^[A-Za-z0-9._-]{1,32}$")]


class PaginaLotes(BaseModel):
    itens: list[LoteSap]
    versaoAtual: int | None
    proximo: int | None


class FatoSap(AtributosNota):
    ordinal: int
    aba: str | None
    linha: int
    cnpjBase: str
    competencia: str
    chaveDocumento: str
    metrica: str
    valor: str


class PaginaFatos(BaseModel):
    itens: list[FatoSap]
    proximo: int | None


@router.get("", response_model=PaginaLotes)
async def listar(
    request: Request, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    layout_version: LayoutQuery = LAYOUT_VERSION,
    competencia: Annotated[str | None, Query(pattern=PA_PATTERN)] = None,
    apos: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0, limite: Annotated[int, Query(ge=1, le=100)] = 50,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    page = await store.list_sap_lots(environment, base_cnpj, layout_version, pa=competencia, after_version=apos,
                                     limit=limite)
    return PaginaLotes(itens=[lote_sap(item) for item in page.items], versaoAtual=page.currentVersion,
                       proximo=page.nextAfterVersion)


@router.get("/{lote_id}", response_model=LoteSap)
async def detalhar(
    request: Request, lote_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        return lote_sap(await store.get_sap_lot(lote_id, environment, base_cnpj))
    except NotFound:
        return error_response(request, 404, "LOTE_SAP_NAO_ENCONTRADO")


@router.get("/{lote_id}/fatos", response_model=PaginaFatos)
async def fatos(
    request: Request, lote_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    apos: Annotated[int, Query(ge=0, le=100_000)] = 0, limite: Annotated[int, Query(ge=1, le=500)] = 100,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    correlation_of(request)
    try:
        page = await store.list_sap_lot_facts(lote_id, environment, base_cnpj, after_ordinal=apos, limit=limite)
    except NotFound:
        return error_response(request, 404, "LOTE_SAP_NAO_ENCONTRADO")
    return PaginaFatos(itens=[
        FatoSap(ordinal=item.ordinal, aba=item.sheet, linha=item.line, cnpjBase=item.cnpjBase, competencia=item.pa,
                chaveDocumento=item.documentKey, metrica=item.metric, valor=item.amount, empresaCodigo=item.empresaCodigo,
                operacao=item.operacao, cfop=item.cfop, numeroNf=item.numeroNf, valorTotal=item.valorTotal)
        for item in page.items], proximo=page.nextAfter)
