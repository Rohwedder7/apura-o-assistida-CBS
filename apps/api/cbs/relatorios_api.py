"""Rotas públicas de relatórios (SPEC 05H/05I, ADR 014/015): GET /api/v1/relatorios/{escopos,resumo,documentos[/{docId}]}.

Somente leitura, sessão obrigatória, só o ambiente `demo`, envelope v1. A Receita vem do BANCO, gravada pelo fluxo real
de sincronização (simulador ou Receita -> worker -> /source-batches) e lida pela persistência, com a procedência
"Receita Federal" persistida; nunca de arquivo. O SAP segue do cenário sintético `fixtures/relatorios` (`sap-rel-1`),
que também declara o corte do lado SAP. Nenhuma escrita e nenhuma chamada à Receita. Toda resposta traz
`aprovacaoFiscal = NAO_APROVADA`. Nada recebido é ecoado: erro de entrada = 422 INVALID; escopo sem lote = 404
RELATORIO_ESCOPO_SEM_DADOS; fonte ilegível ou persistência indisponível = 503 (nunca total parcial).
Logs: só resultado, contagem e latência (nunca CNPJ, chave, valor ou hash).

Atenção (pendência para dados reais): chave e parceiro trafegam na query e aparecem em logs de acesso.
"""
import logging
import time
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi import Path as PathParam
from fastapi.concurrency import run_in_threadpool

from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.envelope import correlation_of, error_response
from cbs.persistence import Persistence, get_persistence
from cbs.relatorios import FiltroInvalido, Filtros, Relatorio, contexto, detalhe, documentos, resumo
from cbs.relatorios_fontes import (
    CacheReceita,
    CenarioSintetico,
    FonteIndisponivel,
    FonteReceitaBanco,
    FonteSapSintetica,
    fixtures_relatorios_dir,
    montar_relatorio,
)
from cbs.rfb_feeds import PA_PATTERN
from cbs.sincronizacoes import SUPPORTED_ENVIRONMENT, ValidationFailure

router = APIRouter(prefix="/api/v1/relatorios")
logger = logging.getLogger("cbs.relatorios")


class FontesRelatorio:
    """Receita do banco (`FonteReceitaBanco`) + SAP e corte do cenário sintético. `directory=None` resolve
    `CBS_FIXTURES` a cada uso; a Receita nunca é lida de lá."""

    def __init__(self, store: Any, directory: Path | None = None, cache: CacheReceita | None = None):
        self.directory = directory
        self._receita = FonteReceitaBanco(store, cache=cache)
        self._sap = FonteSapSintetica(directory)

    async def escopos(self) -> dict[str, list[str]]:
        return await self._receita.escopos()

    def _corte_sap(self, base_cnpj: str, pa: str):
        if not ((self.directory or fixtures_relatorios_dir()) / "cenario.json").exists():
            return None  # sem cenário SAP: o corte é o instante conhecido da Receita
        periodo = CenarioSintetico.carregar(self.directory).periodo(base_cnpj, pa)
        return None if periodo is None else periodo.corte

    def _lado_sap(self, base_cnpj: str, pa: str):
        return self._corte_sap(base_cnpj, pa), self._sap.carregar(base_cnpj, pa)

    async def relatorio(self, base_cnpj: str, pa: str) -> Relatorio | None:
        receita = await self._receita.carregar(base_cnpj, pa)
        if receita is None:
            return None
        corte, lote = await run_in_threadpool(self._lado_sap, base_cnpj, pa)
        return await run_in_threadpool(montar_relatorio, base_cnpj, pa, receita, lote, corte)


def get_fontes(store: Annotated[Persistence, Depends(get_persistence)]) -> FontesRelatorio:
    return FontesRelatorio(store)


Fontes = Annotated[FontesRelatorio, Depends(get_fontes)]
EnvironmentQuery = Annotated[Environment, Query()]
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]
PaQuery = Annotated[str, Query(pattern=PA_PATTERN)]
VisaoQuery = Annotated[Literal["creditos", "debitos", "saldo", "conciliacao"], Query()]
OperacaoQuery = Annotated[Literal["entrada", "saida"] | None, Query()]
ParceiroQuery = Annotated[str | None, Query(pattern=r"^[0-9A-Z]{1,14}$")]
ChaveQuery = Annotated[str | None, Query(pattern=r"^[A-Za-z0-9._:-]{1,100}$")]
NotaQuery = Annotated[str | None, Query(pattern=r"^[0-9]{1,9}$")]
SituacaoQuery = Annotated[Literal[
    "conciliado", "divergente", "so_receita", "so_sap", "cobertura_pendente", "ambiguo", "nao_comparavel",
    "apropriacao_conciliada", "apropriacao_divergente", "apropriacao_nao_informada",
] | None, Query()]
IndicadorQuery = Annotated[str | None, Query(pattern=r"^[a-z_]{1,40}$")]


def _demo_only(environment: str) -> None:
    if environment != SUPPORTED_ENVIRONMENT:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")


def _log(resultado: str, inicio: float, documentos_: int = 0) -> None:
    logger.info("relatorio_fonte resultado=%s documentos=%d duracao_ms=%d", resultado, documentos_,
                int((time.monotonic() - inicio) * 1000))


async def _carregar(request: Request, fontes: FontesRelatorio, base_cnpj: str, pa: str) -> Relatorio | Any:
    correlation_of(request)
    inicio = time.monotonic()
    try:
        relatorio = await fontes.relatorio(base_cnpj, pa)
    except FonteIndisponivel:
        _log("FONTE_INDISPONIVEL", inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    if relatorio is None:
        _log("ESCOPO_SEM_DADOS", inicio)
        return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
    _log("OK", inicio, len(relatorio.documentos))
    return relatorio


@router.get("/escopos")
async def escopos(request: Request, _user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery):
    _demo_only(environment)
    correlation_of(request)
    try:
        mapa = await fontes.escopos()
    except FonteIndisponivel:
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return {"matrizes": [{"baseCnpj": base, "pas": pas} for base, pas in sorted(mapa.items())]}


@router.get("/resumo")
async def resumo_rota(
    request: Request, _user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, visao: VisaoQuery, operacao: OperacaoQuery = None, parceiro: ParceiroQuery = None,
    chave: ChaveQuery = None, nota: NotaQuery = None, situacao: SituacaoQuery = None,
):
    _demo_only(environment)
    filtros = Filtros(operacao=operacao, parceiro=parceiro, chave=chave, nota=nota, situacao=situacao)
    relatorio = await _carregar(request, fontes, base_cnpj, pa)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        return resumo(relatorio, visao, filtros)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None


@router.get("/documentos")
async def documentos_rota(
    request: Request, _user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, visao: VisaoQuery, operacao: OperacaoQuery = None, parceiro: ParceiroQuery = None,
    chave: ChaveQuery = None, nota: NotaQuery = None, situacao: SituacaoQuery = None,
    indicador: IndicadorQuery = None, pagina: Annotated[int, Query(ge=1, le=100_000)] = 1,
    tamanho: Annotated[int, Query(ge=1, le=100)] = 10,
):
    _demo_only(environment)
    filtros = Filtros(operacao=operacao, parceiro=parceiro, chave=chave, nota=nota, situacao=situacao)
    relatorio = await _carregar(request, fontes, base_cnpj, pa)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        data = documentos(relatorio, visao, filtros, indicador, pagina, tamanho)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    return {"contexto": contexto(relatorio), **data}


@router.get("/documentos/{doc_id}")
async def detalhe_rota(
    request: Request, _user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, doc_id: Annotated[str, PathParam(pattern=r"^[0-9a-f]{32}$")],
):
    _demo_only(environment)
    relatorio = await _carregar(request, fontes, base_cnpj, pa)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    data = detalhe(relatorio, doc_id)
    if data is None:
        return error_response(request, 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")
    return data
