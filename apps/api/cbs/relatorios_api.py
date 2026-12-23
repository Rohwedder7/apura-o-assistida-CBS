"""Rotas públicas de relatórios (SPEC 05H/05I, ADR 014/015): GET /api/v1/relatorios/{escopos,resumo,documentos[/{docId}]}.

Somente leitura, sessão obrigatória, envelope v1. Ambientes: `demo` (simulador + SAP sintético) e, SPEC 06E, os
ambientes reais (`homologacao` = Produção Restrita/QAS, `producao`) para quem tem vínculo com a raiz (SPEC 06A), com a Receita do banco e o lado SAP
"não disponível" (sem SAP sintético, sem misturar com a demonstração). É leitura do que já foi gravado: não depende do
modo real nem do ambiente ativo e nunca chama a Receita. `GET /ambientes` é o seletor: demonstração sempre e cada
ambiente real que já tem lotes de alguma raiz vinculada ao usuário (SPEC 06A). A Receita vem do BANCO, gravada pelo fluxo real
de sincronização (simulador ou Receita -> worker -> /source-batches) e lida pela persistência, com a procedência
"Receita Federal" persistida; nunca de arquivo. O SAP segue do cenário sintético `fixtures/relatorios` (`sap-rel-1`),
que também declara o corte do lado SAP. Nenhuma escrita e nenhuma chamada à Receita. Toda resposta traz
`aprovacaoFiscal = NAO_APROVADA`. Nada recebido é ecoado: erro de entrada = 422 INVALID; escopo sem lote = 404
RELATORIO_ESCOPO_SEM_DADOS; fonte ilegível ou persistência indisponível = 503 (nunca total parcial).
Logs: só resultado, contagem e latência (nunca CNPJ, chave, valor ou hash).

SPEC 05J: `/documentos` ordena (`ordenar`, `direcao`) e devolve os totais do rodapé; filtros novos em todas as rotas
(`filtros_query`); `GET /exportacao` (CSV/XLSX). SPEC 06A: fora da demonstração exige vínculo (404), a liberação
`CBS_EXPORTACAO_REAL=true` (403 EXPORTACAO_REAL_DESLIGADA antes de ler dados) e auditoria gravada (503 sem arquivo).

SPEC 05K: `GET /creditos/fornecedores`, `/creditos/idade` e `/creditos/evolucao` (visão Créditos), filtros
`somentePositivo`, `grupoFornecedor` e `idadeFaixa`, e a identificação do fornecedor pelos recolhimentos (vínculos lidos
no corte de conhecimento do cabeça; falha = 503).

SPEC 04E: `/resumo` da visão "saldo" traz o saldo líquido do período com memória de cálculo (S4); `GET /posicao`
devolve a posição por competência de até 12 PAs no mesmo corte (S5); na leitura `tipado`, a exportação ordenada pela
chave (ou sem ordenação escolhida) segue o cursor da lista tipada, sem teto de documentos (S6).

Atenção (pendência para dados reais): chave e parceiro trafegam na query e aparecem em logs de acesso.
"""
import logging
import os
import time
from dataclasses import replace
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi import Path as PathParam
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response, StreamingResponse

from cbs import access
from cbs.auth import CurrentUser, UserOut
from cbs.batches import Environment
from cbs.coverage import iso_z
from cbs.envelope import correlation_of, error_response
from cbs.persistence import Persistence, get_persistence
from cbs.relatorios import (
    AMBIENTE_DEMO,
    FEED,
    FiltroInvalido,
    Filtros,
    Percurso,
    Relatorio,
    contexto,
    detalhe,
    documentos,
    indicador_da_visao,
    procedencia_receita,
    resumo,
    validar_filtros,
)
from cbs.relatorios_caixa import (
    ORDENACOES_CAIXA,
    PERSPECTIVAS,
    REGRAS_CAIXA,
    ROTULO_PERSPECTIVA,
    caixa,
    cobertura_declarada,
    composicao_debitos,
    estado_apis,
    historico_documento,
    intervalo,
)
from cbs.relatorios_creditos import ORDENACOES_FORNECEDOR, evolucao, fornecedores, idade, limites_idade
from cbs.relatorios_dashboard import conciliacao_painel, fornecedores_painel, janela_pas, serie
from cbs.relatorios_exportacao import (
    FORMATOS,
    ORDENACOES_CONTINUAS,
    ExportacaoAcimaDoLimite,
    exportar,
    exportar_continuo,
)
from cbs.relatorios_fontes import (
    CACHE_RELATORIOS,
    AcimaDoTeto,
    CacheReceita,
    CenarioSintetico,
    FonteIndisponivel,
    FonteReceitaBanco,
    FonteSapSintetica,
    HistoricoPendente,
    ReceitaCarregada,
    carregar_vinculos,
    chave_relatorio,
    fixtures_relatorios_dir,
    fonte_receita,
    modo_leitura,
    montar_relatorio,
)
from cbs.relatorios_saldo import MAX_PAS_POSICAO, cobertura_receita, posicao
from cbs.rfb_feeds import PA_PATTERN
from cbs.sincronizacoes import SUPPORTED_ENVIRONMENT, ValidationFailure

router = APIRouter(prefix="/api/v1/relatorios")
logger = logging.getLogger("cbs.relatorios")


class FontesRelatorio:
    """Receita do banco + SAP e corte do cenário sintético. SPEC 04E · S3: a Receita vem do EAV (`FonteReceitaBanco`),
    do histórico tipado (`FonteReceitaTipada`) ou dos dois em paridade, conforme `CBS_RELATORIOS_LEITURA`; os escopos
    continuam no EAV. `directory=None` resolve `CBS_FIXTURES` a cada uso; a Receita nunca é lida de lá."""

    def __init__(self, store: Any, directory: Path | None = None, cache: CacheReceita | None = None,
                 leitura: str | None = None, relatorios: CacheReceita | None = None):
        self.directory = directory
        # SPEC 04E · S3: eav (padrão), tipado ou paridade (CBS_RELATORIOS_LEITURA, validada no boot).
        self.leitura = modo_leitura() if leitura is None else leitura
        self._store = store
        # SPEC 06H · F4: relatórios montados do processo; com cache próprio da Receita (testes), montados próprios.
        self._relatorios = relatorios
        if relatorios is None:  # (um cache vazio é falso: comparar com None)
            self._relatorios = CACHE_RELATORIOS if cache is None else CacheReceita()
        self._cortes: dict[tuple[str, str, str], Any] = {}  # SPEC 05L: corte de conhecimento do cabeça lido
        self._escopos = FonteReceitaBanco(store, cache=cache)
        self._receita = fonte_receita(store, self.leitura, cache=cache)
        self._sap = FonteSapSintetica(directory)

    async def escopos(self, ambiente: str = AMBIENTE_DEMO) -> dict[str, list[str]]:
        return await self._escopos.escopos(ambiente)

    def _corte_sap(self, base_cnpj: str, pa: str):
        if not ((self.directory or fixtures_relatorios_dir()) / "cenario.json").exists():
            return None  # sem cenário SAP: o corte é o instante conhecido da Receita
        periodo = CenarioSintetico.carregar(self.directory).periodo(base_cnpj, pa)
        return None if periodo is None else periodo.corte

    def _lado_sap(self, base_cnpj: str, pa: str):
        return self._corte_sap(base_cnpj, pa), self._sap.carregar(base_cnpj, pa)

    async def vinculos(self, ambiente: str, base_cnpj: str, corte):
        """SPEC 05K: fornecedores dos recolhimentos no corte de conhecimento do cabeça (nunca o corte SAP)."""
        return await carregar_vinculos(self._store, ambiente, base_cnpj, corte)

    async def relatorio(self, base_cnpj: str, pa: str, ambiente: str = AMBIENTE_DEMO) -> Relatorio | None:
        receita = await self._receita.carregar(base_cnpj, pa, ambiente)
        if receita is None:
            return None
        self._cortes[(ambiente, base_cnpj, pa)] = receita.corte_conhecimento
        vinculos = await self.vinculos(ambiente, base_cnpj, receita.corte_conhecimento)
        return await self._completo(base_cnpj, pa, ambiente, receita, vinculos)

    async def _completo(self, base_cnpj: str, pa: str, ambiente: str, receita: ReceitaCarregada,
                        vinculos: Any) -> Relatorio:
        """O relatório de /relatorios: lote e corte SAP do cenário só na demonstração (ambiente real: nunca)."""
        corte, lote = (None, None) if ambiente != AMBIENTE_DEMO else await run_in_threadpool(
            self._lado_sap, base_cnpj, pa)
        return await self._montar(base_cnpj, pa, ambiente, receita, lote, corte, vinculos)

    async def _montar(self, base_cnpj: str, pa: str, ambiente: str, receita: ReceitaCarregada, lote: Any, corte: Any,
                      vinculos: Any) -> Relatorio:
        """SPEC 06H · F4: monta fora do event loop e guarda pelo que muda o resultado (`chave_relatorio`)."""
        chave = chave_relatorio(receita, lote, corte, vinculos)
        if chave is None:
            return await run_in_threadpool(montar_relatorio, base_cnpj, pa, receita, lote, corte, None, ambiente, vinculos)
        async with self._relatorios.trava(chave):
            relatorio = self._relatorios.obter(chave)
            if relatorio is None:
                relatorio = await run_in_threadpool(montar_relatorio, base_cnpj, pa, receita, lote, corte, None,
                                                    ambiente, vinculos)
                self._relatorios.guardar(chave, relatorio, len(relatorio.documentos))
        return relatorio

    @property
    def store(self) -> Any:
        """SPEC 05L: leituras tipadas novas (caixa, versões, feeds) vão direto à persistência."""
        return self._store

    def corte_lido(self, base_cnpj: str, pa: str, ambiente: str) -> Any:
        """SPEC 05L: corte de conhecimento do cabeça usado no último `relatorio` deste escopo (None se não lido)."""
        return self._cortes.get((ambiente, base_cnpj, pa))

    def exporta_continuo(self, ordenar: str | None) -> bool:
        """SPEC 04E · S6: só a leitura tipada, e só nas ordens que o cursor da lista entrega (EAV mantém o teto)."""
        return self.leitura == "tipado" and ordenar in ORDENACOES_CONTINUAS

    async def percurso(self, base_cnpj: str, pa: str, ambiente: str, direcao: str) -> Percurso | None:
        corte, lote = (None, None) if ambiente != AMBIENTE_DEMO else await run_in_threadpool(
            self._lado_sap, base_cnpj, pa)
        return await self._receita.percorrer(base_cnpj, pa, ambiente, lote, corte, direcao,
                                             lambda corte_conhecimento: self.vinculos(ambiente, base_cnpj,
                                                                                      corte_conhecimento))

    async def posicao(self, base_cnpj: str, pas: list[str], ambiente: str,
                      completo: bool = False) -> tuple[Any, list[tuple[str, Any]]]:
        """SPEC 04E · S5: um cabeça fixa o corte (relógio do banco); cada PA é lido nesse corte, só o lado Receita.

        SPEC 05M: `completo=True` monta cada PA como `relatorio()` (lote SAP e corte do cenário na demonstração,
        fornecedores dos recolhimentos), para que cada célula do dashboard feche com o drill em /relatorios; os vínculos
        são lidos UMA vez, no corte do cabeça, para todos os PAs (sem N+1)."""
        corte = await self._escopos.corte_atual(ambiente, base_cnpj, pas[-1])
        vinculos = await self.vinculos(ambiente, base_cnpj, corte) if completo else None
        itens: list[tuple[str, Any]] = []
        for pa in pas:
            # SPEC 06H · F5: `corte` é o relógio do banco (lido acima), então a leitura é reaproveitada do cache.
            receita = await self._receita.carregar(base_cnpj, pa, ambiente, corte, relogio=True)
            if receita is None:
                itens.append((pa, None))
            elif completo:
                itens.append((pa, await self._completo(base_cnpj, pa, ambiente, receita, vinculos)))
            else:
                # Sem lote SAP, os documentos não dependem do corte: guarda sem ele e aplica o corte desta leitura.
                montado = await self._montar(base_cnpj, pa, ambiente, receita, None, None, None)
                itens.append((pa, replace(montado, corte=corte)))
        return corte, itens


def get_fontes(store: Annotated[Persistence, Depends(get_persistence)]) -> FontesRelatorio:
    return FontesRelatorio(store)


Fontes = Annotated[FontesRelatorio, Depends(get_fontes)]
Store = Annotated[Persistence, Depends(get_persistence)]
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
    somente_positivo: Annotated[bool, Query(alias="somentePositivo")] = False,
    grupo_fornecedor: Annotated[str | None, Query(alias="grupoFornecedor",
                                                  pattern=r"^([0-9A-Z]{12}[0-9]{2}|NAO_IDENTIFICADO)$")] = None,
    idade_faixa: Annotated[str | None, Query(alias="idadeFaixa", pattern=r"^([0-9]{1,5}_([0-9]{1,5}|mais)|SEM_IDADE)$")]
    = None,
    estagio_apropriacao: Annotated[Literal["SEM", "PARCIAL", "TOTAL", "NAO_INFORMADO"] | None,
                                   Query(alias="estagioApropriacao")] = None,
) -> Filtros:
    return Filtros(
        operacao=operacao, parceiro=parceiro, chave=chave, nota=nota, situacao=situacao, origem=origem, modelo=modelo,
        serie=serie, valor_campo=valor_campo,
        valor_min=None if valor_min is None else Decimal(valor_min),
        valor_max=None if valor_max is None else Decimal(valor_max),
        emissao_de=_data(emissao_de), emissao_ate=_data(emissao_ate),
        atualizacao_de=_data(atualizacao_de), atualizacao_ate=_data(atualizacao_ate),
        somente_positivo=somente_positivo, grupo_fornecedor=grupo_fornecedor, idade_faixa=idade_faixa,
        estagio_apropriacao=estagio_apropriacao, idade_limites=limites_idade(),
    )


FiltrosQuery = Annotated[Filtros, Depends(filtros_query)]


ROTULO_AMBIENTE = {"demo": "Demonstração", "homologacao": "Produção Restrita (QAS)", "producao": "Produção"}
FONTE_AMBIENTE = {"demo": "Simulador", "homologacao": "Receita Federal", "producao": "Receita Federal"}


AMBIENTES_REAIS = ("homologacao", "producao")


def _ambiente(environment: str, user: UserOut) -> None:
    """SPEC 06A: o escopo (vínculo por raiz) já foi conferido pela política central; aqui só o ambiente suportado.
    Qualquer vinculado lê dado real (o perfil ADMIN deixou de ser a regra)."""
    if environment == SUPPORTED_ENVIRONMENT or environment in AMBIENTES_REAIS:
        return
    raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")


def _log(resultado: str, inicio: float, documentos_: int = 0) -> None:
    logger.info("relatorio_fonte resultado=%s documentos=%d duracao_ms=%d", resultado, documentos_,
                int((time.monotonic() - inicio) * 1000))


def _fonte_falhou(request: Request, erro: FonteIndisponivel, inicio: float) -> Response:
    """Falha da leitura, sempre sem total parcial. SPEC 04E: histórico pendente tem 503 próprio (nunca cai para o EAV em
    silêncio). SPEC 06H: acima do teto é 422 não repetível, porque tentar de novo não muda o resultado."""
    if isinstance(erro, HistoricoPendente):
        _log("HISTORICO_PENDENTE", inicio)
        return error_response(request, 503, "HISTORICO_PENDENTE")
    if isinstance(erro, AcimaDoTeto):
        _log("ACIMA_DO_TETO", inicio)
        return error_response(request, 422, "RELATORIO_ACIMA_DO_TETO")
    _log("FONTE_INDISPONIVEL", inicio)
    return error_response(request, 503, "SERVICE_UNAVAILABLE")


async def _carregar(request: Request, fontes: FontesRelatorio, base_cnpj: str, pa: str, ambiente: str,
                    user: UserOut) -> Relatorio | Any:
    _ambiente(ambiente, user)
    correlation_of(request)
    inicio = time.monotonic()
    try:
        relatorio = await fontes.relatorio(base_cnpj, pa, ambiente)
    except FonteIndisponivel as erro:
        return _fonte_falhou(request, erro, inicio)
    if relatorio is None:
        _log("ESCOPO_SEM_DADOS", inicio)
        return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
    _log("OK", inicio, len(relatorio.documentos))
    return relatorio


@router.get("/ambientes")
async def ambientes(request: Request, user: CurrentUser, fontes: Fontes, store: Store):
    """Seletor: demonstração sempre; cada ambiente real só quando já tem lotes de alguma raiz vinculada ao usuário."""
    correlation_of(request)
    lista = [AMBIENTE_DEMO]
    if user.acessos:
        try:
            for real in AMBIENTES_REAIS:
                if await access.visiveis(store, user, real, list(await fontes.escopos(real))):
                    lista.append(real)
        except FonteIndisponivel:
            return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return {"ambientes": [{"environment": item, "rotulo": ROTULO_AMBIENTE[item], "fonte": FONTE_AMBIENTE[item],
                           "exportacao": _exportacao(item)} for item in lista]}


EXPORTACAO_DESLIGADA = "EXPORTACAO_REAL_DESLIGADA"


def exportacao_real_ligada() -> bool:
    """SPEC 06A (ADR 020 D7): exportação de ambiente real só com CBS_EXPORTACAO_REAL=true (padrão desligada)."""
    return os.getenv("CBS_EXPORTACAO_REAL") == "true"


def _exportacao(ambiente: str) -> dict[str, Any]:
    if ambiente == AMBIENTE_DEMO or exportacao_real_ligada():
        return {"permitida": True, "motivo": None}
    return {"permitida": False, "motivo": EXPORTACAO_DESLIGADA}


@router.get("/escopos")
async def escopos(request: Request, user: CurrentUser, fontes: Fontes, store: Store, environment: EnvironmentQuery):
    _ambiente(environment, user)
    correlation_of(request)
    try:
        mapa = await fontes.escopos(environment)
    except FonteIndisponivel:
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    # SPEC 06A: só as raízes que o usuário leria (vínculo; na demonstração, também as abertas).
    permitidas = set(await access.visiveis(store, user, environment, list(mapa)))
    return {"matrizes": [{"baseCnpj": base, "pas": pas} for base, pas in sorted(mapa.items()) if base in permitidas]}


@router.get("/resumo")
async def resumo_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, visao: VisaoQuery, filtros: FiltrosQuery,
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        return await run_in_threadpool(resumo, relatorio, visao, filtros)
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
        data = await run_in_threadpool(documentos, relatorio, visao, filtros, indicador, pagina, tamanho, ordenar, direcao)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    return {"contexto": contexto(relatorio), **data}


@router.get("/posicao")
async def posicao_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa_de: Annotated[str, Query(alias="paDe", pattern=PA_PATTERN)],
    pa_ate: Annotated[str, Query(alias="paAte", pattern=PA_PATTERN)],
):
    """SPEC 04E · S5: posição por competência (estoque e movimento por PA, mesmo corte, sem total)."""
    _ambiente(environment, user)
    meses = (int(pa_ate[:4]) - int(pa_de[:4])) * 12 + int(pa_ate[5:]) - int(pa_de[5:]) + 1
    if not 1 <= meses <= MAX_PAS_POSICAO:  # intervalo invertido ou acima de 12 PAs de calendário
        raise ValidationFailure("INVALID")
    correlation_of(request)
    inicio = time.monotonic()
    try:
        mapa = await fontes.escopos(environment)
        pas = [pa for pa in mapa.get(base_cnpj, []) if pa_de <= pa <= pa_ate]
        if not pas:
            _log("ESCOPO_SEM_DADOS", inicio)
            return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
        corte, itens = await fontes.posicao(base_cnpj, sorted(pas), environment)
    except FonteIndisponivel as erro:
        return _fonte_falhou(request, erro, inicio)
    _log("OK", inicio, sum(len(rel.documentos) for _pa, rel in itens if rel is not None))
    dados = await run_in_threadpool(posicao, itens, corte, environment)
    return {"contexto": {"environment": environment, "baseCnpj": base_cnpj, "paDe": pa_de, "paAte": pa_ate,
                         "corte": dados["corte"], "aprovacaoFiscal": "NAO_APROVADA",
                         "evidencia": "SINTETICA_SOFTWARE" if environment == AMBIENTE_DEMO else "RECEITA_SEM_SAP",
                         "procedencia": procedencia_receita(environment)},
            **{k: v for k, v in dados.items() if k != "procedencia"}}


# ---- SPEC 05K · créditos por fornecedor, por idade e evolução (visão Créditos) ----

OrdenarFornecedorQuery = Annotated[Literal[tuple(ORDENACOES_FORNECEDOR)] | None, Query()]  # type: ignore[valid-type]


@router.get("/creditos/fornecedores")
async def fornecedores_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, filtros: FiltrosQuery, ordenar: OrdenarFornecedorQuery = None, direcao: DirecaoQuery = "desc",
    pagina: Annotated[int, Query(ge=1, le=100_000)] = 1, tamanho: Annotated[int, Query(ge=1, le=100)] = 25,
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        dados = await run_in_threadpool(fornecedores, relatorio, filtros, ordenar, direcao, pagina, tamanho)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    return {"contexto": contexto(relatorio), **dados}


@router.get("/creditos/idade")
async def idade_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, filtros: FiltrosQuery,
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    try:
        dados = await run_in_threadpool(idade, relatorio, filtros, filtros.idade_limites)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    return {"contexto": contexto(relatorio), **dados}


@router.get("/creditos/evolucao")
async def evolucao_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa_de: Annotated[str, Query(alias="paDe", pattern=PA_PATTERN)],
    pa_ate: Annotated[str, Query(alias="paAte", pattern=PA_PATTERN)],
):
    """Até 12 PAs no mesmo corte (mesma leitura da posição por competência), sem total entre PAs."""
    _ambiente(environment, user)
    meses = (int(pa_ate[:4]) - int(pa_de[:4])) * 12 + int(pa_ate[5:]) - int(pa_de[5:]) + 1
    if not 1 <= meses <= MAX_PAS_POSICAO:
        raise ValidationFailure("INVALID")
    correlation_of(request)
    inicio = time.monotonic()
    try:
        mapa = await fontes.escopos(environment)
        pas = [pa for pa in mapa.get(base_cnpj, []) if pa_de <= pa <= pa_ate]
        if not pas:
            _log("ESCOPO_SEM_DADOS", inicio)
            return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
        corte, itens = await fontes.posicao(base_cnpj, sorted(pas), environment)
    except FonteIndisponivel as erro:
        return _fonte_falhou(request, erro, inicio)
    _log("OK", inicio, sum(len(rel.documentos) for _pa, rel in itens if rel is not None))
    dados = await run_in_threadpool(evolucao, itens, corte, environment)
    return {"contexto": {"environment": environment, "baseCnpj": base_cnpj, "paDe": pa_de, "paAte": pa_ate,
                         "corte": dados["corte"], "aprovacaoFiscal": "NAO_APROVADA",
                         "evidencia": "SINTETICA_SOFTWARE" if environment == AMBIENTE_DEMO else "RECEITA_SEM_SAP",
                         "procedencia": procedencia_receita(environment)},
            **{k: v for k, v in dados.items() if k != "ambiente"}}


def _log_exportacao(resultado: str, formato: str, inicio: float, documentos_: int = 0) -> None:
    logger.info("relatorio_exportacao resultado=%s formato=%s documentos=%d duracao_ms=%d", resultado, formato,
                documentos_, int((time.monotonic() - inicio) * 1000))


@router.get("/exportacao")
async def exportacao_rota(
    request: Request, user: CurrentUser, fontes: Fontes, store: Store, environment: EnvironmentQuery,
    base_cnpj: BaseCnpjQuery, pa: PaQuery, visao: VisaoQuery, filtros: FiltrosQuery,
    formato: Annotated[Literal["csv", "xlsx"], Query()],
    indicador: IndicadorQuery = None, ordenar: OrdenarQuery = None, direcao: DirecaoQuery = "asc",
):
    """SPEC 05J · F3 + 06A: sessão (401) -> escopo da raiz (404, política central) -> fora da demonstração, 403
    EXPORTACAO_REAL_DESLIGADA sem CBS_EXPORTACAO_REAL=true ANTES de ler dados -> mesmo conjunto da tela, inteiro ->
    auditoria gravada antes de entregar (falha = 503 sem arquivo)."""
    inicio = time.monotonic()
    _ambiente(environment, user)
    if environment != AMBIENTE_DEMO and not exportacao_real_ligada():
        _log_exportacao("REAL_DESLIGADA", formato, inicio)
        return error_response(request, 403, EXPORTACAO_DESLIGADA)
    if fontes.exporta_continuo(ordenar):
        return await _exportacao_continua(request, fontes, base_cnpj, pa, environment, visao, filtros, indicador,
                                          ordenar, direcao, formato, inicio, store, user)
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
    if not await access.auditar(request, store, user, "EXPORTACAO", base_cnpj, environment, formato=formato,
                                obrigatoria=True):
        _log_exportacao("AUDITORIA_INDISPONIVEL", formato, inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    _log_exportacao("OK", formato, inicio, quantidade)
    media_type, extensao = FORMATOS[formato]
    # Nome sem CNPJ nem chave: só visão e PA (já validados por padrão).
    return Response(conteudo, media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="relatorio-{visao}-{pa}.{extensao}"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "X-Correlation-Id": correlation_of(request),
    })


class VagaExportacao:
    """SPEC 06H · F1: uma exportação contínua por vez no processo (a API roda um único worker do uvicorn). Só o event
    loop toca o estado (a escrita das linhas vai para uma thread, a vaga não), então não precisa de trava."""

    def __init__(self) -> None:
        self._ocupada = False

    @property
    def ocupada(self) -> bool:
        return self._ocupada

    def tentar(self) -> bool:
        if self._ocupada:
            return False
        self._ocupada = True
        return True

    def liberar(self) -> None:
        self._ocupada = False


VAGA_EXPORTACAO = VagaExportacao()


def _blocos(arquivo: Any, tamanho: int = 64 * 1024):
    try:
        while bloco := arquivo.read(tamanho):
            yield bloco
    finally:
        arquivo.close()


async def _exportacao_continua(request: Request, fontes: FontesRelatorio, base_cnpj: str, pa: str, ambiente: str,
                               visao: str, filtros: Filtros, indicador: str | None, ordenar: str | None,
                               direcao: str, formato: str, inicio: float, store: Persistence, user: UserOut):
    """SPEC 04E · S6: filtros validados antes de ler; arquivo inteiro em temporário e só então entregue (nunca parcial).
    SPEC 06H · F1: uma por vez; a segunda recebe 429 EXPORTACAO_EM_ANDAMENTO antes de ler dados ou gravar auditoria. A
    vaga volta ao fim da geração (sucesso, erro ou cancelamento), antes do envio do arquivo já pronto."""
    try:
        indicador_da_visao(visao, indicador, validar_filtros(visao, filtros))
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    if not VAGA_EXPORTACAO.tentar():
        _log_exportacao("EM_ANDAMENTO", formato, inicio)
        return error_response(request, 429, "EXPORTACAO_EM_ANDAMENTO")
    try:
        return await _gerar_continua(request, fontes, base_cnpj, pa, ambiente, visao, filtros, indicador, ordenar,
                                     direcao, formato, inicio, store, user)
    finally:
        VAGA_EXPORTACAO.liberar()


async def _gerar_continua(request: Request, fontes: FontesRelatorio, base_cnpj: str, pa: str, ambiente: str,
                          visao: str, filtros: Filtros, indicador: str | None, ordenar: str | None, direcao: str,
                          formato: str, inicio: float, store: Persistence, user: UserOut):
    sentido = direcao if ordenar else "asc"
    try:
        percurso = await fontes.percurso(base_cnpj, pa, ambiente, sentido)
        if percurso is None:
            _log_exportacao("SEM_RELATORIO", formato, inicio)
            return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
        arquivo, quantidade = await exportar_continuo(percurso, visao, filtros, indicador, ordenar, sentido, formato,
                                                      datetime.now(UTC))
    except HistoricoPendente:
        _log_exportacao("HISTORICO_PENDENTE", formato, inicio)
        return error_response(request, 503, "HISTORICO_PENDENTE")
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    except Exception:  # noqa: BLE001 - leitura, conferência ou arquivo: nunca entregar arquivo parcial
        _log_exportacao("FALHA_ARQUIVO", formato, inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    if not await access.auditar(request, store, user, "EXPORTACAO", base_cnpj, ambiente, formato=formato,
                                obrigatoria=True):
        arquivo.close()
        _log_exportacao("AUDITORIA_INDISPONIVEL", formato, inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    _log_exportacao("OK_CONTINUA", formato, inicio, quantidade)
    media_type, extensao = FORMATOS[formato]
    return StreamingResponse(_blocos(arquivo), media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="relatorio-{visao}-{pa}.{extensao}"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "X-Correlation-Id": correlation_of(request),
    })


@router.get("/documentos/{doc_id}")
async def detalhe_rota(
    request: Request, user: CurrentUser, fontes: Fontes, store: Store, environment: EnvironmentQuery,
    base_cnpj: BaseCnpjQuery, pa: PaQuery, doc_id: Annotated[str, PathParam(pattern=r"^[0-9a-f]{32}$")],
):
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    data = await run_in_threadpool(detalhe, relatorio, doc_id)
    if data is None:
        return error_response(request, 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")
    # SPEC 06A: detalhe só sai com a trilha gravada (falha = 503 sem dado).
    if not await access.auditar(request, store, user, "DETALHE", base_cnpj, environment, obrigatoria=True):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return data


# ---- SPEC 05L · caixa, composição dos débitos, APIs e histórico do documento ----

PerspectivaPath = Annotated[Literal["pagamentos", "recolhimentos"], PathParam()]
LimiteQuery = Annotated[str | None, Query(pattern=r"^(20[2-9][0-9]-(0[1-9]|1[0-2])|[0-9]{4}-[0-9]{2}-[0-9]{2})$")]
OrdenarCaixaQuery = Annotated[Literal[ORDENACOES_CAIXA] | None, Query()]  # type: ignore[valid-type]
MAX_PAGINAS_VERSOES = 10


def _contexto_leitura(ambiente: str, base_cnpj: str) -> dict[str, Any]:
    return {"environment": ambiente, "baseCnpj": base_cnpj, "aprovacaoFiscal": "NAO_APROVADA",
            "evidencia": "SINTETICA_SOFTWARE" if ambiente == AMBIENTE_DEMO else "RECEITA_SEM_SAP",
            "procedencia": procedencia_receita(ambiente)}


@router.get("/caixa/{perspectiva}")
async def caixa_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    perspectiva: PerspectivaPath,
    base: Annotated[Literal["pa", "arrecadacao", "vencimento"], Query()] = "pa",
    pa: Annotated[str | None, Query(pattern=PA_PATTERN)] = None, de: LimiteQuery = None, ate: LimiteQuery = None,
    tipo: Annotated[int | None, Query(ge=1, le=2)] = None,
    numero_darf: Annotated[str | None, Query(alias="numeroDarf", pattern=r"^[0-9]{17}$")] = None,
    chave: ChaveQuery = None, ordenar: OrdenarCaixaQuery = None, direcao: DirecaoQuery = "desc",
    pagina: Annotated[int, Query(ge=1, le=100_000)] = 1, tamanho: Annotated[int, Query(ge=1, le=100)] = 25,
):
    """Linhas de composição de DARF vigentes de UMA perspectiva (nunca somadas com a outra nem com o débito extinto).
    Lê o histórico tipado em qualquer CBS_RELATORIOS_LEITURA: lote do feed sem histórico = 503 HISTORICO_PENDENTE."""
    _ambiente(environment, user)
    try:
        de_, ate_ = intervalo(base, pa, de, ate)
    except FiltroInvalido:
        raise ValidationFailure("INVALID") from None
    if tipo is not None and perspectiva == "recolhimentos":
        raise ValidationFailure("INVALID")  # recolhimento só tem DARF tipo 1
    correlation_of(request)
    inicio = time.monotonic()
    feed = PERSPECTIVAS[perspectiva]
    try:
        pagina_ = await fontes.store.rfb_darf_lines(
            environment, base_cnpj, feed, base, de_, ate_, tipo=tipo, numero_darf=numero_darf, chave=chave,
            ordenar=ordenar, direcao=direcao, pagina=pagina, tamanho=tamanho)
        if pagina_.cobertura.semHistorico:
            _log("HISTORICO_PENDENTE", inicio)
            return error_response(request, 503, "HISTORICO_PENDENTE")
        estado = await fontes.store.rfb_feed_status(environment, base_cnpj)
        dados = caixa(perspectiva, pagina_)
    except Exception:  # noqa: BLE001 - persistência, contrato ou coerência: nunca um total parcial
        _log("FONTE_INDISPONIVEL", inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    declarada = next(item.cobertura for item in estado.feeds if item.feed == feed)
    _log("OK", inicio, dados["total"])
    return {"contexto": {**_contexto_leitura(environment, base_cnpj), "perspectiva": perspectiva,
                         "rotulo": ROTULO_PERSPECTIVA[perspectiva], "base": base, "de": de_, "ate": ate_,
                         "corte": iso_z(pagina_.corte), "cobertura": cobertura_declarada(declarada),
                         "historico": pagina_.cobertura.model_dump(), "regras": dict(REGRAS_CAIXA),
                         "ordenacao": {"campo": ordenar or "arrecadacao", "direcao": direcao}},
            **dados}


@router.get("/debitos/composicao")
async def composicao_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery,
):
    """Σ por campo, origem e modelo sobre os mesmos documentos do /resumo (eav ou tipado, conforme a leitura)."""
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    return {"contexto": contexto(relatorio), **(await run_in_threadpool(composicao_debitos, relatorio))}


@router.get("/apis")
async def apis_rota(request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery,
                    base_cnpj: BaseCnpjQuery):
    """Estado atual dos quatro feeds: cobertura, última consulta, última ingestão, lotes, histórico pendente e desvios.
    Sem tíquete, NI, sha ou URL; não altera nem substitui /rfb/monitoramento."""
    _ambiente(environment, user)
    correlation_of(request)
    inicio = time.monotonic()
    try:
        feeds = estado_apis(await fontes.store.rfb_feed_status(environment, base_cnpj))
    except Exception:  # noqa: BLE001 - persistência ou contrato
        _log("FONTE_INDISPONIVEL", inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    _log("OK", inicio)
    return {"contexto": _contexto_leitura(environment, base_cnpj), "feeds": feeds,
            "regras": {"etapas": "CONSULTA, INGESTAO E HISTORICO SEPARADOS", "estado": "ATUAL_SEM_CORTE"}}


@router.get("/documentos/{doc_id}/historico")
async def historico_rota(
    request: Request, user: CurrentUser, fontes: Fontes, store: Store, environment: EnvironmentQuery,
    base_cnpj: BaseCnpjQuery, pa: PaQuery, doc_id: Annotated[str, PathParam(pattern=r"^[0-9a-f]{32}$")],
):
    """Versões vigente e anteriores do documento na Receita, no corte de conhecimento do cabeça. Lê o histórico tipado
    em qualquer leitura: lote do feed sem histórico = 503 HISTORICO_PENDENTE."""
    relatorio = await _carregar(request, fontes, base_cnpj, pa, environment, user)
    if not isinstance(relatorio, Relatorio):
        return relatorio
    doc = next((d for d in relatorio.documentos if d.doc_id == doc_id), None)
    if doc is None:
        return error_response(request, 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")
    corte = fontes.corte_lido(base_cnpj, pa, environment)
    feed = FEED[doc.operacao]
    inicio = time.monotonic()
    versoes: list[Any] = []
    cursor: str | None = None
    try:
        for _ in range(MAX_PAGINAS_VERSOES):
            pagina_ = await fontes.store.rfb_history_versions(environment, base_cnpj, feed, pa, doc.chave,
                                                              cutoff=corte, cursor=cursor)
            if pagina_.cobertura.semHistorico:
                _log("HISTORICO_PENDENTE", inicio)
                return error_response(request, 503, "HISTORICO_PENDENTE")
            versoes.extend(pagina_.versoes)
            cursor = pagina_.nextCursor
            if cursor is None:
                break
        else:
            raise ValueError("acima do teto de versões")
        itens = historico_documento(feed, versoes)
    except Exception:  # noqa: BLE001 - persistência, contrato ou teto: nunca um histórico parcial
        _log("FONTE_INDISPONIVEL", inicio)
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    _log("OK", inicio, len(itens))
    await access.auditar(request, store, user, "HISTORICO", base_cnpj, environment)  # melhor esforço (ADR 020 D6)
    return {"docId": doc.doc_id, "operacao": doc.operacao, "chave": doc.chave,
            "contexto": {**_contexto_leitura(environment, base_cnpj), "pa": pa,
                         "corteConhecimento": None if corte is None else iso_z(corte)},
            "versoes": itens,
            "regras": {"agrupamento": "REENTREGA_IDENTICA_AGRUPADA (nulo diferente de 0,00)",
                       "alteracoes": "CAMPO_A_CAMPO_CONTRA_A_VERSAO_ANTERIOR_DO_REGISTRO",
                       "fonte": "SO_RECEITA", "aprovacaoFiscal": "NAO_APROVADA"}}


# ---- SPEC 05M · dashboards (série por PA, fornecedores e conciliação) ----

JanelaQuery = Annotated[int, Query(ge=1, le=24)]
GrupoQuery = Annotated[str | None, Query(pattern=r"^([0-9A-Z]{12}[0-9]{2}|NAO_IDENTIFICADO)$")]


async def _janela(request: Request, fontes: FontesRelatorio, user: UserOut, ambiente: str, base_cnpj: str, pa: str,
                  janela: int, completo: bool) -> tuple[Any, list[tuple[str, Any]], float] | Response:
    """Meses da janela terminando em `pa`; só os PAs com lote são lidos (os demais são lacuna, nunca zero)."""
    _ambiente(ambiente, user)
    try:
        pas = janela_pas(pa, janela)
    except ValueError:
        raise ValidationFailure("INVALID") from None
    correlation_of(request)
    inicio = time.monotonic()
    try:
        existentes = set((await fontes.escopos(ambiente)).get(base_cnpj, []))
        lidos = [p for p in pas if p in existentes]
        if not lidos:
            _log("ESCOPO_SEM_DADOS", inicio)
            return error_response(request, 404, "RELATORIO_ESCOPO_SEM_DADOS")
        corte, itens = await fontes.posicao(base_cnpj, lidos, ambiente, completo=completo)
    except FonteIndisponivel as erro:
        return _fonte_falhou(request, erro, inicio)
    por_pa = dict(itens)
    return corte, [(p, por_pa.get(p)) for p in pas], inicio


def _contexto_janela(ambiente: str, base_cnpj: str, pa: str, janela: int, corte: Any,
                     itens: list[tuple[str, Any]]) -> dict[str, Any]:
    return {**_contexto_leitura(ambiente, base_cnpj), "pa": pa, "janela": janela, "paDe": itens[0][0],
            "paAte": itens[-1][0], "corteConhecimento": iso_z(corte),
            # Corte de referência de cada PA (o mesmo do /relatorios daquele PA; idade e SAP usam este).
            "cortes": {p: None if rel is None else iso_z(rel.corte) for p, rel in itens},
            "cobertura": {p: None if rel is None else cobertura_receita(rel)["situacao"] for p, rel in itens}}


@router.get("/dashboard/serie")
async def dashboard_serie_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, janela: JanelaQuery = 6,
):
    """Série por PA da janela (só a Receita, um corte do banco), com a comparação do PA com o mês anterior."""
    lido = await _janela(request, fontes, user, environment, base_cnpj, pa, janela, completo=False)
    if not isinstance(lido, tuple):
        return lido
    corte, itens, inicio = lido
    dados = await run_in_threadpool(serie, itens, corte, environment, pa)
    _log("OK", inicio, sum(len(rel.documentos) for _p, rel in itens if rel is not None))
    return {"contexto": _contexto_janela(environment, base_cnpj, pa, janela, corte, itens),
            **{k: v for k, v in dados.items() if k not in ("corte", "ambiente")}}


@router.get("/dashboard/fornecedores")
async def dashboard_fornecedores_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, janela: JanelaQuery = 6,
    base: Annotated[Literal["saldo_credor", "a_apropriar"], Query()] = "saldo_credor",
    top: Annotated[int, Query(ge=1, le=100)] = 10, grupo: GrupoQuery = None,
):
    """Ranking, concentração, matriz fornecedor × PA e aging por emissão; cada célula fecha com o drill."""
    if top not in (10, 20):
        raise ValidationFailure("INVALID")
    lido = await _janela(request, fontes, user, environment, base_cnpj, pa, janela, completo=True)
    if not isinstance(lido, tuple):
        return lido
    corte, itens, inicio = lido
    dados = await run_in_threadpool(fornecedores_painel, itens, pa, base, top, grupo, limites_idade())
    _log("OK", inicio, sum(len(rel.documentos) for _p, rel in itens if rel is not None))
    return {"contexto": _contexto_janela(environment, base_cnpj, pa, janela, corte, itens), **dados}


@router.get("/dashboard/conciliacao")
async def dashboard_conciliacao_rota(
    request: Request, user: CurrentUser, fontes: Fontes, environment: EnvironmentQuery, base_cnpj: BaseCnpjQuery,
    pa: PaQuery, janela: JanelaQuery = 6,
):
    """Contagens e % conciliado do PA (mesmos documentos do /resumo) e por PA; fora da demonstração = SEM_SAP."""
    lido = await _janela(request, fontes, user, environment, base_cnpj, pa, janela, completo=True)
    if not isinstance(lido, tuple):
        return lido
    corte, itens, inicio = lido
    dados = await run_in_threadpool(conciliacao_painel, itens, pa)
    _log("OK", inicio, sum(len(rel.documentos) for _p, rel in itens if rel is not None))
    return {"contexto": _contexto_janela(environment, base_cnpj, pa, janela, corte, itens), **dados}
