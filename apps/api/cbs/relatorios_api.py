"""Rotas públicas de relatórios (SPEC 05H/05I, ADR 014/015): GET /api/v1/relatorios/{escopos,resumo,documentos[/{docId}]}.

Somente leitura, sessão obrigatória, envelope v1. Ambientes: `demo` (simulador + SAP sintético) e, SPEC 06E, os
ambientes reais (`homologacao` = Produção Restrita/QAS, `producao`) só para ADMIN, com a Receita do banco e o lado SAP
"não disponível" (sem SAP sintético, sem misturar com a demonstração). É leitura do que já foi gravado: não depende do
modo real nem do ambiente ativo e nunca chama a Receita. `GET /ambientes` é o seletor: demonstração sempre e cada
ambiente real que já tem lotes (só para ADMIN). A Receita vem do BANCO, gravada pelo fluxo real
de sincronização (simulador ou Receita -> worker -> /source-batches) e lida pela persistência, com a procedência
"Receita Federal" persistida; nunca de arquivo. O SAP segue do cenário sintético `fixtures/relatorios` (`sap-rel-1`),
que também declara o corte do lado SAP. Nenhuma escrita e nenhuma chamada à Receita. Toda resposta traz
`aprovacaoFiscal = NAO_APROVADA`. Nada recebido é ecoado: erro de entrada = 422 INVALID; escopo sem lote = 404
RELATORIO_ESCOPO_SEM_DADOS; fonte ilegível ou persistência indisponível = 503 (nunca total parcial).
Logs: só resultado, contagem e latência (nunca CNPJ, chave, valor ou hash).

SPEC 05J: `/documentos` ordena (`ordenar`, `direcao`) e devolve os totais do rodapé; filtros novos em todas as rotas
(`filtros_query`); `GET /exportacao` (CSV/XLSX) só na demonstração até a 06A, bloqueada antes de ler dados.

Atenção (pendência para dados reais): chave e parceiro trafegam na query e aparecem em logs de acesso.
"""
import logging
import time
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi import Path as PathParam
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from cbs.auth import CurrentUser, UserOut
from cbs.batches import Environment
from cbs.envelope import correlation_of, error_response
from cbs.persistence import Persistence, get_persistence
from cbs.relatorios import (
    AMBIENTE_DEMO,
    FiltroInvalido,
    Filtros,
    Relatorio,
    contexto,
    detalhe,
    documentos,
    resumo,
)
from cbs.relatorios_exportacao import FORMATOS, ExportacaoAcimaDoLimite, exportar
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

    async def escopos(self, ambiente: str = AMBIENTE_DEMO) -> dict[str, list[str]]:
        return await self._receita.escopos(ambiente)

    def _corte_sap(self, base_cnpj: str, pa: str):
        if not ((self.directory or fixtures_relatorios_dir()) / "cenario.json").exists():
            return None  # sem cenário SAP: o corte é o instante conhecido da Receita
        periodo = CenarioSintetico.carregar(self.directory).periodo(base_cnpj, pa)
        return None if periodo is None else periodo.corte

    def _lado_sap(self, base_cnpj: str, pa: str):
        return self._corte_sap(base_cnpj, pa), self._sap.carregar(base_cnpj, pa)

    async def relatorio(self, base_cnpj: str, pa: str, ambiente: str = AMBIENTE_DEMO) -> Relatorio | None:
        receita = await self._receita.carregar(base_cnpj, pa, ambiente)
        if receita is None:
            return None
        if ambiente != AMBIENTE_DEMO:
            # Ambiente real: nunca o SAP nem o corte do cenário sintético.
            return await run_in_threadpool(montar_relatorio, base_cnpj, pa, receita, None, None, None, ambiente)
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
# SPEC 05J: ordenação e filtros novos (o valor nunca é ecoado; incoerência = 422 INVALID).
OrdenarQuery = Annotated[Literal[
    "situacao", "nota", "chave", "parceiro", "operacao", "emissao", "atualizacao", "contribuicao", "apurado",
    "apropriado", "a_apropriar", "saldo_credor", "extinto", "suspenso", "saldo_devedor", "receita", "sap", "delta",
] | None, Query()]
DirecaoQuery = Annotated[Literal["asc", "desc"], Query()]
ValorCampoQuery = Annotated[Literal[
    "apurado", "apropriado", "a_apropriar", "saldo_credor", "extinto", "suspenso", "saldo_devedor", "receita", "sap",
    "delta",
] | None, Query(alias="valorCampo")]
DECIMAL_QUERY = r"^-?[0-9]{1,13}(\.[0-9]{1,2})?$"
DATA_QUERY = r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"


def _data(texto: str | None) -> date | None:
    if texto is None:
        return None
    try:
        return date.fromisoformat(texto)
    except ValueError:
        raise ValidationFailure("INVALID") from None


def filtros_query(
    operacao: OperacaoQuery = None, parceiro: ParceiroQuery = None, chave: ChaveQuery = None, nota: NotaQuery = None,
    situacao: SituacaoQuery = None,
    origem: Annotated[int | None, Query(ge=0, le=99)] = None,
    modelo: Annotated[int | None, Query(ge=0, le=99)] = None,
    serie: Annotated[str | None, Query(pattern=r"^[0-9]{1,3}$")] = None,
    valor_campo: ValorCampoQuery = None,
    valor_min: Annotated[str | None, Query(alias="valorMin", pattern=DECIMAL_QUERY)] = None,
    valor_max: Annotated[str | None, Query(alias="valorMax", pattern=DECIMAL_QUERY)] = None,
    emissao_de: Annotated[str | None, Query(alias="emissaoDe", pattern=DATA_QUERY)] = None,
    emissao_ate: Annotated[str | None, Query(alias="emissaoAte", pattern=DATA_QUERY)] = None,
    atualizacao_de: Annotated[str | None, Query(alias="atualizacaoDe", pattern=DATA_QUERY)] = None,
    atualizacao_ate: Annotated[str | None, Query(alias="atualizacaoAte", pattern=DATA_QUERY)] = None,
) -> Filtros:
    return Filtros(
        operacao=operacao, parceiro=parceiro, chave=chave, nota=nota, situacao=situacao, origem=origem, modelo=modelo,
        serie=serie, valor_campo=valor_campo,
        valor_min=None if valor_min is None else Decimal(valor_min),
        valor_max=None if valor_max is None else Decimal(valor_max),
        emissao_de=_data(emissao_de), emissao_ate=_data(emissao_ate),
        atualizacao_de=_data(atualizacao_de), atualizacao_ate=_data(atualizacao_ate),
    )


FiltrosQuery = Annotated[Filtros, Depends(filtros_query)]


ROTULO_AMBIENTE = {"demo": "Demonstração", "homologacao": "Produção Restrita (QAS)", "producao": "Produção"}
FONTE_AMBIENTE = {"demo": "Simulador", "homologacao": "Receita Federal", "producao": "Receita Federal"}


AMBIENTES_REAIS = ("homologacao", "producao")


def _ambiente(environment: str, user: UserOut) -> None:
    """`demo` para todos; ambientes reais só para ADMIN (risco aceito da 06D até a 06A)."""
    if environment == SUPPORTED_ENVIRONMENT:
        return
    if environment not in AMBIENTES_REAIS:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")
    if user.role != "ADMIN":
        raise PermissionError


def _log(resultado: str, inicio: float, documentos_: int = 0) -> None:
    logger.info("relatorio_fonte resultado=%s documentos=%d duracao_ms=%d", resultado, documentos_,
                int((time.monotonic() - inicio) * 1000))


async def _carregar(request: Request, fontes: FontesRelatorio, base_cnpj: str, pa: str, ambiente: str,
                    user: UserOut) -> Relatorio | Any:
    try:
        _ambiente(ambiente, user)
    except PermissionError:
        return error_response(request, 403, "FORBIDDEN")
    correlation_of(request)
    inicio = time.monotonic()
    try:
        relatorio = await fontes.relatorio(base_cnpj, pa, ambiente)
    except FonteIndisponivel:
        _log("FONTE_INDISPONIVEL", inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    if relatorio is None:
        _log("ESCOPO_SEM_DADOS", inicio)
        return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
    _log("OK", inicio, len(relatorio.documentos))
    return relatorio


@router.get("/ambientes")
async def ambientes(request: Request, user: CurrentUser, fontes: Fontes):
    """Seletor: demonstração sempre; cada ambiente real só para ADMIN e só quando já tem lotes gravados."""
    correlation_of(request)
    lista = [AMBIENTE_DEMO]
    if user.role == "ADMIN":
        try:
            lista.extend([real for real in AMBIENTES_REAIS if await fontes.escopos(real)])
        except FonteIndisponivel:
            return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return {"ambientes": [{"environment": item, "rotulo": ROTULO_AMBIENTE[item], "fonte": FONTE_AMBIENTE[item],
                           "exportacao": _exportacao(item)} for item in lista]}


EXPORTACAO_BLOQUEADA = "EXPORTACAO_BLOQUEADA_ATE_06A"


def _exportacao(ambiente: str) -> dict[str, Any]:
    """SPEC 05J: só a demonstração exporta até a 06A (controle de acesso por empresa)."""
    if ambiente == AMBIENTE_DEMO:
        return {"permitida": True, "motivo": None}
    return {"permitida": False, "motivo": EXPORTACAO_BLOQUEADA}


@router.get("/escopos")
async def escopos(request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery):
    try:
        _ambiente(environment, user)
    except PermissionError:
        return error_response(request, 403, "FORBIDDEN")
    correlation_of(request)
    try:
        mapa = await fontes.escopos(environment)
    except FonteIndisponivel:
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return {"matrizes": [{"baseCnpj": base, "pas": pas} for base, pas in sorted(mapa.items())]}


@router.get("/resumo")
async def resumo_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, visao: VisaoQuery, filtros: FiltrosQuery,
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        return resumo(relatorio, visao, filtros)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None


@router.get("/documentos")
async def documentos_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, visao: VisaoQuery, filtros: FiltrosQuery,
    indicador: IndicadorQuery = None, pagina: Annotated[int, Query(ge=1, le=100_000)] = 1,
    tamanho: Annotated[int, Query(ge=1, le=100)] = 10, ordenar: OrdenarQuery = None, direcao: DirecaoQuery = "asc",
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        data = documentos(relatorio, visao, filtros, indicador, pagina, tamanho, ordenar, direcao)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    return {"contexto": contexto(relatorio), **data}


def _log_exportacao(resultado: str, formato: str, inicio: float, documentos_: int = 0) -> None:
    logger.info("relatorio_exportacao resultado=%s formato=%s documentos=%d duracao_ms=%d", resultado, formato,
                documentos_, int((time.monotonic() - inicio) * 1000))


@router.get("/exportacao")
async def exportacao_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, visao: VisaoQuery, filtros: FiltrosQuery, formato: Annotated[Literal["csv", "xlsx"], Query()],
    indicador: IndicadorQuery = None, ordenar: OrdenarQuery = None, direcao: DirecaoQuery = "asc",
):
    """SPEC 05J · F3: sessão (401) -> regra de ambiente real só ADMIN (403) -> fora da demonstração, 403
    EXPORTACAO_BLOQUEADA_ATE_06A ANTES de ler qualquer dado (inclusive ADMIN) -> mesmo conjunto da tela, inteiro."""
    inicio = time.monotonic()
    try:
        _ambiente(environment, user)
    except PermissionError:
        _log_exportacao("PROIBIDO", formato, inicio)
        return error_response(request, 403, "FORBIDDEN")
    if environment != AMBIENTE_DEMO:
        _log_exportacao("BLOQUEADA_ATE_06A", formato, inicio)
        return error_response(request, 403, EXPORTACAO_BLOQUEADA)
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        _log_exportacao("SEM_RELATORIO", formato, inicio)
        return relatorio
    try:
        conteudo, quantidade = await run_in_threadpool(
            exportar, relatorio, visao, filtros, indicador, ordenar, direcao, formato, datetime.now(UTC))
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    except ExportacaoAcimaDoLimite:
        _log_exportacao("ACIMA_DO_LIMITE", formato, inicio)
        return error_response(request, 422, "EXPORTACAO_ACIMA_DO_LIMITE")
    except Exception:  # noqa: BLE001 - falha ao montar o arquivo: nunca entregar arquivo parcial
        _log_exportacao("FALHA_ARQUIVO", formato, inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    _log_exportacao("OK", formato, inicio, quantidade)
    media_type, extensao = FORMATOS[formato]
    # Nome sem CNPJ nem chave: só visão e PA (já validados por padrão).
    return Response(conteudo, media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="relatorio-{visao}-{pa}.{extensao}"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "X-Correlation-Id": correlation_of(request),
    })


@router.get("/documentos/{doc_id}")
async def detalhe_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, doc_id: Annotated[str, PathParam(pattern=r"^[0-9a-f]{32}$")],
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    data = detalhe(relatorio, doc_id)
    if data is None:
        return error_response(request, 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")
    return data
