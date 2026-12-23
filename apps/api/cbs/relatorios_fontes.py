"""Fontes dos relatórios (SPEC 05H/05I, ADR 014/015).

- Receita: `FonteReceitaBanco` lê do banco (SPEC 06E: do ambiente pedido, demo ou o real ativo), pela persistência (`/internal/v1/rfb-snapshot*`), os fatos gravados pelo
  fluxo real de sincronização (simulador ou Receita -> worker -> `/source-batches`), com a procedência persistida
  ("Receita Federal") e o lote de cada fato. A cobertura vem da declaração persistida vigente: COMPLETA continua
  COMPLETA; qualquer outro estado vira INCOMPLETA com os motivos gravados; sem declaração = INCOMPLETA
  `SEM_DECLARACAO`. `FeedCoverage` não tem PA: a cobertura vale para o feed no escopo todo (limitação registrada).
  SPEC 02F: o snapshot já elege a versão vigente pela regra da ADR 008 (maior originAt); documento com fato em
  `conflitoVersao` não traz valor algum e sai AMBIGUO/CONFLITO_VERSAO.
- SAP: `FonteSapSintetica` lê `sap-<pa>.json` (`sap-rel-1`) do cenário sintético; ausente = nenhum lote (None).
- `CenarioSintetico` (`fixtures/relatorios/cenario.json`) só declara o corte do lado SAP por PA.
- `FonteReceitaSintetica` passa os arquivos oficiais do cenário pelo parser; fica restrita a testes de contrato e ao
  insumo do simulador. As rotas nunca leem a Receita de arquivo.

- SPEC 04E · S3: `FonteReceitaTipada` lê o histórico tipado da 02H pela agregação e pela lista da persistência (mesmo
  cabeça e corte do EAV); `FonteReceitaParidade` calcula pelos dois e devolve o EAV; `fonte_receita` escolhe pelo modo
  `CBS_RELATORIOS_LEITURA` (`modo_leitura`). Lote sem histórico na leitura tipada = `HistoricoPendente` (503 próprio).

Qualquer falha de leitura, parse ou contrato vira `FonteIndisponivel` (503): nunca um total parcial. Logs e erros
nunca citam CNPJ, chave, valor ou caminho.
"""
import asyncio
import hashlib
import logging
import os
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Hashable, Iterator, Mapping
from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal
from itertools import islice
from pathlib import Path
from typing import Any, Literal
from weakref import WeakValueDictionary

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from cbs.batches import BaseCnpj, utc_text
from cbs.relatorios import (
    Cobertura,
    Documento,
    EvidenciaLote,
    FatosDoFeed,
    FatosDoRegistro,
    FeedReceita,
    LoteRef,
    Percurso,
    Registro,
    Relatorio,
    Vinculos,
    construir,
    doc_id,
    documento,
    linhas_sap,
    relatorio_base,
)
from cbs.relatorios_metricas import MOTOR_VERSAO  # reexportado (chave do cache e memória de cálculo)
from cbs.rfb_feeds import PA_PATTERN
from cbs.rfb_historico_leitura import COLUNAS, MEDIDAS, Agregacao, RegistroTipado
from cbs.rfb_oficial import (
    DOCUMENT_METRICS,
    HISTORICO_COLUNA,
    FeedError,
    OfficialCatalog,
    OfficialFact,
    build_official_catalog,
)
from cbs.sap_relatorio import LoteSapCarregado, ler_lote_sap

FEEDS = ("DEBITOS", "CREDITOS")
NATUREZA_DO_FEED = {"DEBITOS": "SAIDA", "CREDITOS": "ENTRADA"}
ARQUIVO_FEED = {"DEBITOS": "rfb-debitos.json", "CREDITOS": "rfb-creditos.json"}
AMBIENTE = "demo"
MAX_ARQUIVO = 12 * 1024 * 1024
MAX_PAGINAS = 50
# SPEC 06H: na leitura tipada a página conta registros (não fatos): 100 mil por feed e PA, o volume medido. Acima
# disso, `AcimaDoTeto` (a exportação contínua não tem teto). 5000 = `ROWS_MAX_LIMIT` da persistência.
MAX_PAGINAS_TIPADA = 20
LIMITE_PAGINA_TIPADA = 5000
LIMITE_PAGINA = 1000
# SPEC 06H · F4: uma janela de 12 PAs dos dashboards cabe junto com os relatórios abertos; o limite que protege a
# memória é o de documentos.
CACHE_ENTRADAS = 32
CACHE_DOCUMENTOS = 250_000
logger = logging.getLogger("cbs.relatorios")
# SPEC 04E · S3: fonte da Receita nos relatórios. `eav` (padrão), `tipado` (histórico da 02H) ou `paridade` (os dois,
# devolve o EAV e registra divergência). Valor inválido impede o boot da API (main.py chama `modo_leitura`).
LEITURA_ENV = "CBS_RELATORIOS_LEITURA"
MODOS_LEITURA = ("eav", "tipado", "paridade")


class FonteIndisponivel(Exception):
    """A fonte existe mas não pôde ser lida ou validada. Nunca citar caminho ou conteúdo."""


class HistoricoPendente(FonteIndisponivel):
    """SPEC 04E: leitura tipada com lote oficial do escopo sem histórico tipado (pendente de backfill). 503 próprio,
    sem cair para o EAV."""


class AcimaDoTeto(FonteIndisponivel):
    """SPEC 06H: o PA tem mais dados do que a leitura comporta (nunca um total parcial). 422 próprio, não repetível."""


def modo_leitura(env: Mapping[str, str] | None = None) -> str:
    valor = (os.environ if env is None else env).get(LEITURA_ENV, "eav").strip().lower()
    if valor not in MODOS_LEITURA:
        raise ValueError(f"{LEITURA_ENV} aceita eav, tipado ou paridade")
    return valor


def fixtures_relatorios_dir() -> Path:
    configured = os.getenv("CBS_FIXTURES")
    base = Path(configured) if configured else Path(__file__).resolve().parents[3] / "fixtures"
    return base / "relatorios"


class _Modelo(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Periodo(_Modelo):
    pa: str = Field(pattern=PA_PATTERN)
    corte: AwareDatetime  # corte do lado SAP declarado pelo cenário


class Matriz(_Modelo):
    baseCnpj: BaseCnpj
    tiquetes: dict[Literal["DEBITOS", "CREDITOS"], str]
    periodos: list[Periodo]


class CenarioSintetico(_Modelo):
    layout: Literal["relatorios-cenario-2"]
    evidencia: Literal["SINTETICA_SOFTWARE"]
    matrizes: list[Matriz]

    @classmethod
    def carregar(cls, directory: Path | None = None) -> "CenarioSintetico":
        path = (directory or fixtures_relatorios_dir()) / "cenario.json"
        try:
            return cls.model_validate_json(_ler(path))
        except (OSError, ValidationError, ValueError) as error:
            raise FonteIndisponivel() from error

    def escopos(self) -> dict[str, list[str]]:
        return {matriz.baseCnpj: sorted(periodo.pa for periodo in matriz.periodos) for matriz in self.matrizes}

    def matriz(self, base_cnpj: str) -> Matriz | None:
        return next((matriz for matriz in self.matrizes if matriz.baseCnpj == base_cnpj), None)

    def periodo(self, base_cnpj: str, pa: str) -> Periodo | None:
        matriz = self.matriz(base_cnpj)
        return None if matriz is None else next((p for p in matriz.periodos if p.pa == pa), None)


@dataclass(frozen=True)
class ReceitaCarregada:
    """`feeds[feed]` = None quando não há lote da Receita para o feed (nenhum documento, nunca zero).

    `cobertura` (por natureza) e `conhecido_em` (maior captura entre os lotes-cabeça) vêm do banco; None nos testes
    que injetam a cobertura.
    """

    feeds: dict[str, FeedReceita | None]
    cobertura: dict[str, Cobertura] | None = None
    conhecido_em: datetime | None = None
    # SPEC 05K: corte de conhecimento do cabeça desta leitura (relógio do banco ou o corte explícito). Os vínculos de
    # fornecedor dos recolhimentos são lidos neste corte, nunca no corte SAP do cenário.
    corte_conhecimento: datetime | None = None
    # SPEC 06H · F4: identidade da leitura (a chave do cache). None = leitura que não pode ser reaproveitada.
    chave: Hashable | None = None

    @property
    def documentos(self) -> int:
        """Registros lidos (peso no cache): todo registro traz todas as métricas do feed."""
        return sum(-(-len(feed.facts) // len(DOCUMENT_METRICS[nome])) + len(feed.conflitos)
                   for nome, feed in self.feeds.items() if feed is not None)


def _ler(path: Path) -> bytes:
    with path.open("rb") as handle:
        data = handle.read(MAX_ARQUIVO + 1)
    if len(data) > MAX_ARQUIVO:
        raise ValueError("arquivo acima do limite")
    return data


class FonteReceitaSintetica:
    """Somente testes de contrato: os arquivos oficiais do cenário pelo parser (as rotas nunca usam esta classe)."""

    def __init__(self, directory: Path | None = None, catalog: OfficialCatalog | None = None):
        self._directory = directory
        self._catalog = catalog

    def _dir(self) -> Path:
        return self._directory or fixtures_relatorios_dir()

    def _catalogo(self) -> OfficialCatalog:
        if self._catalog is None:
            try:
                self._catalog = build_official_catalog()
            except FeedError as error:
                raise FonteIndisponivel() from error
        return self._catalog

    def carregar(self, base_cnpj: str, pa: str) -> ReceitaCarregada | None:
        cenario = CenarioSintetico.carregar(self._dir())
        matriz = cenario.matriz(base_cnpj)
        if matriz is None or cenario.periodo(base_cnpj, pa) is None:
            return None
        feeds: dict[str, FeedReceita | None] = {}
        for feed in FEEDS:
            path = self._dir() / base_cnpj / ARQUIVO_FEED[feed]
            if not path.exists():
                feeds[feed] = None
                continue
            ticket = matriz.tiquetes.get(feed)
            if ticket is None:
                raise FonteIndisponivel()
            try:
                batch = self._catalogo().parse(feed, _ler(path), ticket, base_cnpj)
            except (OSError, ValueError, FeedError) as error:
                raise FonteIndisponivel() from error
            feeds[feed] = FeedReceita(
                feed=feed, sha256=batch.sha256, schema_version=batch.schema_version,
                generated_at=batch.generated_at, facts=tuple(fact for fact in batch.facts if fact.pa == pa),
            )
        return ReceitaCarregada(feeds=feeds)


class FonteSapSintetica:
    """Adaptador sintético do protocolo `FonteSap`. Não há rota de upload nesta fase."""

    def __init__(self, directory: Path | None = None):
        self._directory = directory

    def carregar(self, base_cnpj: str, pa: str) -> LoteSapCarregado | None:
        path = (self._directory or fixtures_relatorios_dir()) / base_cnpj / f"sap-{pa}.json"
        if not path.exists():
            return None
        try:
            carregado = ler_lote_sap(_ler(path))
        except (OSError, ValueError, ValidationError) as error:
            raise FonteIndisponivel() from error
        if carregado.lote.baseCnpj != base_cnpj or carregado.lote.pa != pa:
            raise FonteIndisponivel()
        return carregado


# ---- Receita do banco (SPEC 05I) ----

class CacheReceita:
    """LRU em processo. Chave inclui o lote-cabeça e a declaração vigente de cada feed: dado versionado é imutável e
    um lote novo muda a chave, então não há invalidação manual. Só é consultado depois de um cabeça lido com sucesso.

    SPEC 06H · F4: também limitado pelo total de documentos guardados (a memória cresce com eles, não com o número de
    escopos); um valor sozinho acima do limite não é guardado. `trava` evita que duas requisições simultâneas da mesma
    chave (a tela pede /resumo e /documentos juntos) leiam e montem o mesmo escopo duas vezes."""

    def __init__(self, entradas: int = CACHE_ENTRADAS, documentos: int = CACHE_DOCUMENTOS):
        self._entradas = entradas
        self._documentos = documentos
        self._itens: OrderedDict[Hashable, tuple[Any, int]] = OrderedDict()
        self._total = 0
        self._travas: WeakValueDictionary[Hashable, asyncio.Lock] = WeakValueDictionary()

    def __len__(self) -> int:
        return len(self._itens)

    @property
    def documentos(self) -> int:
        return self._total

    def trava(self, chave: Hashable) -> asyncio.Lock:
        """Vive enquanto alguém a segura ou espera por ela."""
        trava = self._travas.get(chave)
        if trava is None:
            trava = self._travas[chave] = asyncio.Lock()
        return trava

    def obter(self, chave: Hashable) -> Any:
        if chave not in self._itens:
            return None
        self._itens.move_to_end(chave)
        return self._itens[chave][0]

    def _retirar(self, chave: Hashable) -> None:
        self._total -= self._itens.pop(chave)[1]

    def guardar(self, chave: Hashable, valor: Any, documentos: int = 0) -> None:
        if chave in self._itens:
            self._retirar(chave)
        if documentos > self._documentos:
            return
        self._itens[chave] = (valor, documentos)
        self._total += documentos
        while len(self._itens) > self._entradas or self._total > self._documentos:
            self._retirar(next(iter(self._itens)))


_CACHE_PADRAO = CacheReceita()
CACHE_RELATORIOS = CacheReceita()  # SPEC 06H · F4: `Relatorio` montado (ver `chave_relatorio`)


def identidade_vinculos(vinculos: Vinculos | None) -> str:
    """Conteúdo dos vínculos de fornecedor (não a referência): entram no parceiro de cada documento."""
    if vinculos is None:
        return "SEM_LEITURA"
    resumo = hashlib.sha256(vinculos.situacao.encode())
    for chave in sorted(vinculos.fornecedores):
        resumo.update(f"|{chave}={','.join(sorted(vinculos.fornecedores[chave]))}".encode())
    return resumo.hexdigest()


def chave_relatorio(receita: "ReceitaCarregada", lote: LoteSapCarregado | None, corte: datetime | None,
                    vinculos: Vinculos | None) -> Hashable | None:
    """SPEC 06H · F4: tudo o que muda o relatório montado: a leitura da Receita (ambiente, raiz, PA, fonte, motor, lotes
    e declarações), o lote SAP, o corte do cenário e os vínculos. None = não guardar (ex.: paridade, que tem de comparar
    as duas leituras a cada requisição)."""
    if receita.chave is None:
        return None
    return (receita.chave, None if lote is None else lote.sha256, None if corte is None else utc_text(corte),
            identidade_vinculos(vinculos))


def chave_cache(fonte: str, ambiente: str, base_cnpj: str, pa: str, cabeca: Any,
                corte: datetime | None = None) -> Hashable:
    """SPEC 04E: a chave inclui a fonte (eav/tipado) e a versão do motor, além do lote-cabeça e da declaração. Corte
    explícito entra na chave: o mesmo cabeça em outro corte pode ter outra vigência. SPEC 06H · F5: o corte que é o
    relógio do banco (posição e dashboards) não entra, porque é a mesma leitura do padrão: o estado atual do cabeça."""
    return (MOTOR_VERSAO, fonte, ambiente, base_cnpj, pa, tuple(sorted(
        (feed, item.loteId, None if item.cobertura is None else item.cobertura.seq)
        for feed, item in cabeca.feeds.items())), None if corte is None else utc_text(corte))


def _no_corte(carregada: "ReceitaCarregada", corte: datetime) -> "ReceitaCarregada":
    """Cache: os fatos do mesmo cabeça são os mesmos; o corte de conhecimento é o da leitura atual (SPEC 05K)."""
    return carregada if carregada.corte_conhecimento == corte else replace(carregada, corte_conhecimento=corte)


def _cobertura(cabeca: Any) -> Cobertura:
    declarada = None if cabeca is None else cabeca.cobertura
    if declarada is None:
        return Cobertura("INCOMPLETA", ("SEM_DECLARACAO",), "PERSISTIDA_NO_BANCO")
    if declarada.state == "COMPLETA":
        return Cobertura("COMPLETA", (), "PERSISTIDA_NO_BANCO")
    return Cobertura("INCOMPLETA", tuple(declarada.reasons) or (declarada.state,), "PERSISTIDA_NO_BANCO")


def _fato_oficial(row: Any) -> OfficialFact:
    atributos = {nome: valor for nome, valor in (("emissao", row.emissao), ("registro", row.registro))
                 if valor is not None}
    return OfficialFact(
        ordinal=row.ordinal, item_key=row.itemKey, pa=row.pa, metric=row.metric, amount=row.valor(),
        value_source=row.valueSource, origin_at=row.originAt, origin_source=row.originSource,
        source_pointer=row.sourcePointer, origem=row.origem, documento=row.documento, document_key=row.documentKey,
        attributes=atributos,
    )


class FonteReceitaBanco:
    """Receita persistida, lida pela persistência. `store` segue o cliente `cbs.persistence.Persistence`."""

    def __init__(self, store: Any, cache: CacheReceita | None = None, max_paginas: int = MAX_PAGINAS,
                 limite: int = LIMITE_PAGINA):
        self._store = store
        self._cache = _CACHE_PADRAO if cache is None else cache
        self._max_paginas = max_paginas
        self._limite = limite

    async def escopos(self, ambiente: str = AMBIENTE) -> dict[str, list[str]]:
        try:
            resposta = await self._store.rfb_scopes(ambiente)
        except Exception as error:
            raise FonteIndisponivel() from error
        if resposta.truncated:
            raise FonteIndisponivel()
        return {escopo.baseCnpj: list(escopo.pas) for escopo in resposta.scopes}

    async def _fatos(self, ambiente: str, base_cnpj: str, pa: str, feed: str, corte: datetime) -> list[Any]:
        linhas: list[Any] = []
        depois: str | None = None
        for _ in range(self._max_paginas):
            pagina = await self._store.rfb_snapshot(ambiente, base_cnpj, pa, feed, after=depois, limit=self._limite,
                                                    cutoff=corte)
            linhas.extend(pagina.facts)
            depois = pagina.nextAfter
            if depois is None:
                return linhas
        raise AcimaDoTeto()  # nunca um total parcial

    async def corte_atual(self, ambiente: str, base_cnpj: str, pa: str) -> datetime:
        """SPEC 04E · S5: o relógio do banco fixado por um cabeça; a posição lê todos os PAs neste mesmo corte."""
        try:
            return (await self._store.rfb_snapshot_head(ambiente, base_cnpj, pa)).corteConhecimento
        except Exception as error:
            raise FonteIndisponivel() from error

    async def carregar(self, base_cnpj: str, pa: str, ambiente: str = AMBIENTE,
                       corte: datetime | None = None, relogio: bool = False) -> ReceitaCarregada | None:
        """SPEC 06E: `ambiente` = demo ou o ambiente real ativo; os lotes de um ambiente nunca aparecem em outro.
        SPEC 04E · S5: `corte` explícito lê o estado conhecido naquele instante (padrão: relógio do banco). SPEC 06H · F5:
        `relogio` = esse corte acabou de sair de `corte_atual` (relógio do banco), então não separa a chave do cache."""
        try:
            cabeca = await self._store.rfb_snapshot_head(ambiente, base_cnpj, pa, cutoff=corte)
        except Exception as error:
            raise FonteIndisponivel() from error
        if not cabeca.feeds or not any(feed.temFatosNoPa for feed in cabeca.feeds.values()):
            return None
        chave = chave_cache("eav", ambiente, base_cnpj, pa, cabeca, None if relogio else corte)
        async with self._cache.trava(chave):
            guardada = self._cache.obter(chave)
            if guardada is None:
                guardada = await self._ler(ambiente, base_cnpj, pa, cabeca, chave)
                self._cache.guardar(chave, guardada, guardada.documentos)
        return _no_corte(guardada, cabeca.corteConhecimento)

    async def _ler(self, ambiente: str, base_cnpj: str, pa: str, cabeca: Any, chave: Hashable) -> ReceitaCarregada:
        feeds: dict[str, FeedReceita | None] = {}
        try:
            for feed in FEEDS:
                head = cabeca.feeds.get(feed)
                if head is None:
                    feeds[feed] = None
                    continue
                linhas = await self._fatos(ambiente, base_cnpj, pa, feed, cabeca.corteConhecimento) if head.temFatosNoPa else []
                feeds[feed] = await asyncio.to_thread(_feed_eav, feed, pa, head, linhas)
        except FonteIndisponivel:
            raise
        except Exception as error:
            raise FonteIndisponivel() from error
        return _carregada(feeds, cabeca, chave)


def _feed_eav(feed: str, pa: str, head: Any, linhas: list[Any]) -> FeedReceita:
    """Fora do event loop (SPEC 06H · F4): puro, sem rede."""
    if any(linha.feed != feed or linha.pa != pa for linha in linhas):
        raise FonteIndisponivel()
    # SPEC 02F: um fato em conflito de versão invalida o documento inteiro (nenhum valor dele é usado).
    conflitos = frozenset(linha.documentKey for linha in linhas if linha.conflitoVersao)
    linhas = [linha for linha in linhas if linha.documentKey not in conflitos]
    return FeedReceita(
        feed=feed, sha256=head.sha256, schema_version=head.schemaVersion, generated_at=head.generatedAt,
        facts=tuple(_fato_oficial(linha) for linha in linhas), evidencia=_evidencia(head),
        lotes={f"{linha.itemKey}|{linha.metric}": LoteRef(linha.loteId, linha.loteSha256, linha.loteCapturedAt)
               for linha in linhas},
        conflitos=conflitos,
    )


def _carregada(feeds: dict[str, FeedReceita | None], cabeca: Any, chave: Hashable) -> ReceitaCarregada:
    return ReceitaCarregada(
        feeds=feeds,
        cobertura={NATUREZA_DO_FEED[feed]: _cobertura(cabeca.feeds.get(feed)) for feed in FEEDS},
        conhecido_em=max(item.capturedAt for item in cabeca.feeds.values()),
        corte_conhecimento=cabeca.corteConhecimento, chave=chave,
    )


# ---- Receita do histórico tipado e paridade (SPEC 04E · S3) ----

def _evidencia(head: Any) -> EvidenciaLote:
    return EvidenciaLote(lote_id=head.loteId, sha256=head.sha256, versao=head.versao, schema_version=head.schemaVersion,
                         captured_at=head.capturedAt, generated_at=head.generatedAt, procedencia=head.procedencia)


def _conferir_soma(feed: str, agregacao: Agregacao, validas: list[RegistroTipado], conflitos: int) -> None:
    """Σ da lista = agregação no mesmo corte (mesmo predicado de vigência): defesa contra leitura inconsistente."""
    if len(validas) != agregacao.registros or conflitos != agregacao.conflitos.registros:
        raise FonteIndisponivel()
    for medida, coluna in zip(MEDIDAS[feed], COLUNAS[feed], strict=True):
        informados = [Decimal(texto) for linha in validas if (texto := linha.valores[coluna]) is not None]
        esperado = agregacao.valor(medida)
        obtido = sum(informados, Decimal("0.00")) if informados else None
        if obtido != esperado or len(informados) != agregacao.informados.get(medida):
            raise FonteIndisponivel()


class LotesPorRegistro(Mapping[str, LoteRef]):
    """`lotes` ("itemKey|métrica" -> lote) guardado por registro: na leitura tipada todas as métricas vêm do mesmo lote,
    e uma entrada por métrica custaria a maior parte da memória do escopo (SPEC 06H · F4)."""

    def __init__(self, feed: str, por_registro: dict[str, LoteRef]):
        self._feed, self._por_registro = feed, por_registro

    def __getitem__(self, chave: str) -> LoteRef:
        registro, _, metrica = chave.rpartition("|")
        if metrica not in MEDIDAS[self._feed]:
            raise KeyError(chave)
        return self._por_registro[registro]

    def __iter__(self) -> Iterator[str]:
        return (f"{registro}|{metrica}" for registro in self._por_registro for metrica in MEDIDAS[self._feed])

    def __len__(self) -> int:
        return len(self._por_registro) * len(MEDIDAS[self._feed])


# (métrica, coluna tipada, caminho oficial) na ordem oficial de cada feed.
_CAMPOS = {feed: tuple((metrica, HISTORICO_COLUNA[metrica], "/".join(caminho)) for caminho, metrica, _ in regras)
           for feed, regras in DOCUMENT_METRICS.items()}
_COLUNA = {feed: {metrica: coluna for metrica, coluna, _ in campos} for feed, campos in _CAMPOS.items()}


class _FatosDaLinha(FatosDoRegistro):
    """Mesma forma da leitura EAV: omitido = 0,00 OMITIDO_ZERO (ADR 013 D9); ponteiro do campo = ponteiro do registro +
    caminho oficial; emissão e registro como instante UTC (o EAV guarda o texto do arquivo)."""

    __slots__ = ("_feed", "_linha")

    def __init__(self, feed: str, linha: RegistroTipado):
        self._feed, self._linha = feed, linha

    def quantia(self, metrica: str) -> tuple[Decimal, str] | None:
        coluna = _COLUNA[self._feed].get(metrica)
        if coluna is None:
            return None
        texto = self._linha.valores[coluna]
        return (Decimal("0.00"), "OMITIDO_ZERO") if texto is None else (Decimal(texto), "INFORMADO")

    def __getitem__(self, metrica: str) -> OfficialFact:
        quantia = self.quantia(metrica)
        if quantia is None:
            raise KeyError(metrica)
        linha = self._linha
        ordinal, caminho = next((i, caminho) for i, (nome, _, caminho) in enumerate(_CAMPOS[self._feed], start=1)
                                if nome == metrica)
        return OfficialFact(
            ordinal=ordinal, item_key=linha.itemKey, pa=linha.pa, metric=metrica, amount=quantia[0],
            value_source=quantia[1], origin_at=linha.atualizacao, origin_source="ATUALIZADO_EM",
            source_pointer=f"{linha.sourcePointer}/{caminho}", origem=linha.origem, documento=linha.documento,
            document_key=linha.chave,
            attributes={"emissao": utc_text(linha.emissao), "registro": utc_text(linha.registro)},
        )

    def __iter__(self) -> Iterator[str]:
        return iter(_COLUNA[self._feed])

    def __len__(self) -> int:
        return len(_COLUNA[self._feed])


class _FatosTipados(FatosDoFeed):
    """Fatos de um feed da leitura tipada, um registro por linha da lista (ver `FatosDoFeed`)."""

    def __init__(self, feed: str, registros: dict[str, tuple[Registro, ...]]):
        self._metricas, self._registros = MEDIDAS[feed], registros
        self._quantidade = sum(len(itens) for itens in registros.values())

    def registros_por_chave(self) -> Mapping[str, tuple[Registro, ...]]:
        return self._registros

    def __len__(self) -> int:
        return self._quantidade * len(self._metricas)

    def __iter__(self) -> Iterator[OfficialFact]:
        return (registro.facts[metrica] for itens in self._registros.values() for registro in itens
                for metrica in self._metricas)

    def __getitem__(self, indice):
        return tuple(self)[indice] if isinstance(indice, slice) else next(islice(iter(self), indice, None))


def _registros_tipados(feed: str, linhas: list[RegistroTipado]) -> tuple[dict[str, tuple[Registro, ...]],
                                                                         Mapping[str, LoteRef]]:
    """Registros por chave, em ordem de (origem, modelo), e o lote de cada um."""
    por_chave: dict[str, list[Registro]] = {}
    por_registro: dict[str, LoteRef] = {}
    refs: dict[tuple[str, str, datetime], LoteRef] = {}  # poucos lotes, muitos registros
    colunas = set(COLUNAS[feed])
    for linha in linhas:
        if linha.valores.keys() != colunas:
            raise FonteIndisponivel()
        identidade = (linha.loteId, linha.loteSha256, linha.loteCapturedAt)
        lote = refs.get(identidade)
        if lote is None:
            lote = refs[identidade] = LoteRef(*identidade)
        por_registro[linha.itemKey] = lote
        por_chave.setdefault(linha.chave, []).append(Registro(
            origem=linha.origem, modelo=linha.documento, emissao=utc_text(linha.emissao),
            registro=utc_text(linha.registro), atualizacao=linha.atualizacao, facts=_FatosDaLinha(feed, linha),
            lote=lote))
    return ({chave: tuple(itens) if len(itens) == 1 else tuple(sorted(itens, key=lambda r: (r.origem, r.modelo)))
             for chave, itens in por_chave.items()}, LotesPorRegistro(feed, por_registro))


def _feed_tipado(feed: str, pa: str, head: Any, agregacao: Agregacao, linhas: list[RegistroTipado]) -> FeedReceita:
    """Conferência e registros fora do event loop (SPEC 06H · F4): puro, sem rede."""
    if any(linha.pa != pa for linha in linhas):
        raise FonteIndisponivel()
    conflitos = frozenset(linha.chave for linha in linhas if linha.conflitoVersao)
    if frozenset(linha.chave for linha in linhas if linha.documentoEmConflito) != conflitos:
        raise FonteIndisponivel()
    validas = [linha for linha in linhas if linha.chave not in conflitos]
    _conferir_soma(feed, agregacao, validas, len(linhas) - len(validas))
    registros, lotes = _registros_tipados(feed, validas)
    return FeedReceita(feed=feed, sha256=head.sha256, schema_version=head.schemaVersion,
                       generated_at=head.generatedAt, facts=_FatosTipados(feed, registros), evidencia=_evidencia(head), lotes=lotes,
                       conflitos=conflitos)


class FonteReceitaTipada:
    """Receita do histórico tipado (02H) pela agregação e pela lista da persistência (SPEC 04E · S1/S2).

    Mesmo cabeça do EAV (`rfb-snapshot/head`: lote-cabeça, cobertura fiscal e corte). Por feed: a agregação no corte
    diz se há lote oficial com fato no PA sem histórico (HistoricoPendente, sem cair para o EAV) e dá os totais; a lista
    (`conflito = MARCAR`) dá os registros vigentes; Σ lista = agregação. Documento em conflito (empate divergente) sai
    inteiro, como no EAV. Teto de `MAX_PAGINAS_TIPADA` páginas (SPEC 06H) na leitura inteira; `percorrer` (S6, exportação) não
    tem teto: segue o cursor pela chave de acesso, documento a documento, e confere Σ lista = agregação no fim."""

    def __init__(self, store: Any, cache: CacheReceita | None = None, max_paginas: int = MAX_PAGINAS_TIPADA,
                 limite: int = LIMITE_PAGINA_TIPADA):
        self._store = store
        self._cache = _CACHE_PADRAO if cache is None else cache
        self._max_paginas = max_paginas
        self._limite = limite

    async def _registros(self, ambiente: str, base_cnpj: str, pa: str, feed: str,
                         corte: datetime) -> list[RegistroTipado]:
        """SPEC 06H · F3: pela chave, a ordem em que a persistência só calcula a vigência da página pedida."""
        linhas: list[RegistroTipado] = []
        cursor: str | None = None
        for _ in range(self._max_paginas):
            pagina = await self._store.rfb_history_rows(ambiente, base_cnpj, pa, feed, conflito="MARCAR", cutoff=corte,
                                                        cursor=cursor, limit=self._limite, ordenar="chave")
            linhas.extend(pagina.registros)
            cursor = pagina.nextCursor
            if cursor is None:
                return linhas
        raise AcimaDoTeto()  # nunca um total parcial

    async def _feed(self, ambiente: str, base_cnpj: str, pa: str, feed: str, head: Any,
                    corte: datetime) -> FeedReceita:
        agregacao = await self._store.rfb_history_aggregate(ambiente, base_cnpj, pa, feed, MEDIDAS[feed], cutoff=corte)
        if agregacao.cobertura.semHistorico:
            raise HistoricoPendente()
        vazio = agregacao.registros == 0 and agregacao.conflitos.registros == 0
        linhas = [] if vazio else await self._registros(ambiente, base_cnpj, pa, feed, corte)
        return await asyncio.to_thread(_feed_tipado, feed, pa, head, agregacao, linhas)

    async def _cabeca(self, ambiente: str, base_cnpj: str, pa: str, corte: datetime | None) -> Any:
        try:
            cabeca = await self._store.rfb_snapshot_head(ambiente, base_cnpj, pa, cutoff=corte)
        except Exception as error:
            raise FonteIndisponivel() from error
        if not cabeca.feeds or not any(feed.temFatosNoPa for feed in cabeca.feeds.values()):
            return None
        return cabeca

    async def carregar(self, base_cnpj: str, pa: str, ambiente: str = AMBIENTE,
                       corte: datetime | None = None, relogio: bool = False) -> ReceitaCarregada | None:
        cabeca = await self._cabeca(ambiente, base_cnpj, pa, corte)
        if cabeca is None:
            return None
        chave = chave_cache("tipado", ambiente, base_cnpj, pa, cabeca, None if relogio else corte)
        async with self._cache.trava(chave):
            guardada = self._cache.obter(chave)
            if guardada is None:
                guardada = await self._ler(ambiente, base_cnpj, pa, cabeca, chave)
                self._cache.guardar(chave, guardada, guardada.documentos)
        return _no_corte(guardada, cabeca.corteConhecimento)

    async def _ler(self, ambiente: str, base_cnpj: str, pa: str, cabeca: Any, chave: Hashable) -> ReceitaCarregada:
        """SPEC 06H: os dois feeds ao mesmo tempo (o banco e a persistência trabalham em paralelo)."""
        presentes = [feed for feed in FEEDS if cabeca.feeds.get(feed) is not None]
        lidos = await asyncio.gather(*(self._feed(ambiente, base_cnpj, pa, feed, cabeca.feeds[feed],
                                                  cabeca.corteConhecimento) for feed in presentes),
                                     return_exceptions=True)
        falhas = [item for item in lidos if isinstance(item, BaseException)]
        if falhas:
            proprias = [f for tipo in (HistoricoPendente, AcimaDoTeto) for f in falhas if isinstance(f, tipo)]
            if proprias:
                raise proprias[0]
            raise FonteIndisponivel() from falhas[0]
        por_feed = dict(zip(presentes, lidos, strict=True))
        return _carregada({feed: por_feed.get(feed) for feed in FEEDS}, cabeca, chave)

    async def percorrer(self, base_cnpj: str, pa: str, ambiente: str, lote: LoteSapCarregado | None,
                        corte_sap: datetime | None, direcao: str = "asc",
                        vinculos_de: "Callable[[datetime], Awaitable[Vinculos]] | None" = None) -> "Percurso | None":
        """SPEC 04E · S6: leitura contínua para a exportação sem teto (ver `percorrer_tipado`)."""
        return await percorrer_tipado(self, base_cnpj, pa, ambiente, lote, corte_sap, direcao, vinculos_de)


class _Conferencia:
    """Σ dos registros vigentes percorridos (fora os documentos em conflito) e contagens, comparados à agregação no
    fim do percurso: mesma defesa de `_conferir_soma`, sem guardar os registros."""

    def __init__(self, feed: str):
        self.feed = feed
        self.registros = 0
        self.conflitos = 0
        self.somas = {coluna: Decimal("0.00") for coluna in COLUNAS[feed]}
        self.informados = dict.fromkeys(COLUNAS[feed], 0)

    def adicionar(self, linha: RegistroTipado) -> None:
        if linha.documentoEmConflito:
            self.conflitos += 1
            return
        self.registros += 1
        for coluna, texto in linha.valores.items():
            if texto is not None:
                self.somas[coluna] += Decimal(texto)
                self.informados[coluna] += 1

    def conferir(self, agregacao: Agregacao) -> None:
        if self.registros != agregacao.registros or self.conflitos != agregacao.conflitos.registros:
            raise FonteIndisponivel()
        for medida, coluna in zip(MEDIDAS[self.feed], COLUNAS[self.feed], strict=True):
            obtido = self.somas[coluna] if self.informados[coluna] else None
            if obtido != agregacao.valor(medida) or self.informados[coluna] != agregacao.informados.get(medida):
                raise FonteIndisponivel()


async def _intercalar(primeiro: AsyncIterator[Documento], segundo: AsyncIterator[Documento],
                      desc: bool) -> AsyncIterator[Documento]:
    """Intercala dois fluxos já ordenados pela chave; empate = `primeiro` antes (a lista põe a entrada antes da saída
    nas duas direções, por ser uma ordenação estável)."""
    fim = object()
    a = await anext(primeiro, fim)
    b = await anext(segundo, fim)
    while a is not fim or b is not fim:
        if b is fim or (a is not fim and (a.chave >= b.chave if desc else a.chave <= b.chave)):  # type: ignore[union-attr]
            yield a  # type: ignore[misc]
            a = await anext(primeiro, fim)
        else:
            yield b  # type: ignore[misc]
            b = await anext(segundo, fim)


class _PercursoTipado:
    """Documentos do escopo pela lista tipada ordenada pela chave (cursor; sem `MAX_PAGINAS`), um a um."""

    def __init__(self, fonte: "FonteReceitaTipada", relatorio: Relatorio, agregacoes: dict[str, Agregacao],
                 ambiente: str, corte: datetime, direcao: str):
        self._fonte, self._relatorio, self._agregacoes = fonte, relatorio, agregacoes
        self._ambiente, self._corte, self._desc = ambiente, corte, direcao == "desc"
        self._sap = linhas_sap(relatorio.lote)

    async def _grupos(self, feed: str) -> AsyncIterator[tuple[str, list[RegistroTipado]]]:
        agregacao = self._agregacoes.get(feed)
        if agregacao is None:
            return
        conferencia = _Conferencia(feed)
        rel = self._relatorio
        if agregacao.registros or agregacao.conflitos.registros:
            atual: str | None = None
            grupo: list[RegistroTipado] = []
            cursor: str | None = None
            while True:
                try:
                    pagina = await self._fonte._store.rfb_history_rows(
                        self._ambiente, rel.base_cnpj, rel.pa, feed, conflito="MARCAR", cutoff=self._corte,
                        cursor=cursor, limit=self._fonte._limite, ordenar="chave",
                        direcao="desc" if self._desc else "asc")
                except Exception as error:
                    raise FonteIndisponivel() from error
                for linha in pagina.registros:
                    if linha.pa != rel.pa:
                        raise FonteIndisponivel()
                    if atual is not None and linha.chave != atual:
                        # A ordem do banco (COLLATE "C") tem de ser a do Python: chave fora de ordem = leitura inválida.
                        if (linha.chave > atual) == self._desc:
                            raise FonteIndisponivel()
                        yield atual, grupo
                        grupo = []
                    atual = linha.chave
                    grupo.append(linha)
                    conferencia.adicionar(linha)
                cursor = pagina.nextCursor
                if cursor is None:
                    break
            if grupo:
                yield str(atual), grupo
        conferencia.conferir(agregacao)

    def _documento(self, operacao: str, feed: str, chave: str, linhas: list[RegistroTipado]) -> Documento:
        conflito = any(linha.conflitoVersao for linha in linhas)
        if any(linha.documentoEmConflito != conflito for linha in linhas):
            raise FonteIndisponivel()
        registros = () if conflito else _registros_tipados(feed, linhas)[0][chave]
        return documento(self._relatorio, operacao, chave, registros, conflito,
                         self._sap.get((operacao, chave), []))

    async def _operacao(self, operacao: str) -> AsyncIterator[Documento]:
        """Documentos de uma operação pela chave: registros da Receita intercalados com as chaves só do SAP."""
        feed = FEED_DA_OPERACAO[operacao]
        sap = sorted({k for (op, k) in self._sap if op == operacao}, reverse=self._desc)
        indice = 0
        async for chave, linhas in self._grupos(feed):
            while indice < len(sap) and (sap[indice] > chave if self._desc else sap[indice] < chave):
                yield documento(self._relatorio, operacao, sap[indice], (), False,
                                self._sap[(operacao, sap[indice])])
                indice += 1
            if indice < len(sap) and sap[indice] == chave:
                indice += 1
            yield self._documento(operacao, feed, chave, linhas)
        for resto in sap[indice:]:
            yield documento(self._relatorio, operacao, resto, (), False, self._sap[(operacao, resto)])

    def documentos(self) -> AsyncIterator[Documento]:
        return _intercalar(self._operacao("entrada"), self._operacao("saida"), self._desc)


FEED_DA_OPERACAO = {"entrada": "CREDITOS", "saida": "DEBITOS"}


async def percorrer_tipado(fonte: "FonteReceitaTipada", base_cnpj: str, pa: str, ambiente: str,
                           lote: LoteSapCarregado | None, corte_sap: datetime | None,
                           direcao: str = "asc",
                           vinculos_de: Callable[[datetime], Awaitable[Vinculos]] | None = None) -> Percurso | None:
    """SPEC 04E · S6: mesmo cabeça, cobertura e corte da leitura tipada inteira; a agregação de cada feed diz se há
    histórico pendente (503 próprio) e dá os totais da conferência final. None = escopo sem dados."""
    cabeca = await fonte._cabeca(ambiente, base_cnpj, pa, None)
    if cabeca is None:
        return None
    feeds: dict[str, FeedReceita | None] = {}
    agregacoes: dict[str, Agregacao] = {}
    try:
        for feed in FEEDS:
            head = cabeca.feeds.get(feed)
            if head is None:
                feeds[feed] = None
                continue
            agregacao = await fonte._store.rfb_history_aggregate(ambiente, base_cnpj, pa, feed, MEDIDAS[feed],
                                                                 cutoff=cabeca.corteConhecimento)
            if agregacao.cobertura.semHistorico:
                raise HistoricoPendente()
            agregacoes[feed] = agregacao
            feeds[feed] = FeedReceita(feed=feed, sha256=head.sha256, schema_version=head.schemaVersion,
                                      generated_at=head.generatedAt, facts=(), evidencia=_evidencia(head))
    except FonteIndisponivel:
        raise
    except Exception as error:
        raise FonteIndisponivel() from error
    cobertura = {NATUREZA_DO_FEED[feed]: _cobertura(cabeca.feeds.get(feed)) for feed in FEEDS}
    corte = corte_sap or max(item.capturedAt for item in cabeca.feeds.values())
    # SPEC 05K: vínculos de fornecedor no corte de conhecimento do mesmo cabeça.
    vinculos = None if vinculos_de is None else await vinculos_de(cabeca.corteConhecimento)
    relatorio = relatorio_base(base_cnpj=base_cnpj, pa=pa, corte=corte, receita=feeds, cobertura_receita=cobertura,
                               lote=lote, ambiente=ambiente, vinculos=vinculos)
    caminho = _PercursoTipado(fonte, relatorio, agregacoes, ambiente, cabeca.corteConhecimento, direcao)
    return Percurso(relatorio=relatorio, documentos=caminho.documentos, direcao=direcao)


@dataclass(frozen=True)
class Divergencia:
    """Divergência EAV × tipado: só feed, tipo, contagem e identificadores (docId, loteId). Nunca valor, CNPJ ou chave."""

    feed: str
    tipo: str
    quantidade: int
    doc_ids: tuple[str, ...] = ()
    lote_ids: tuple[str, ...] = ()


MAX_IDS_LOG = 10


def _instante_texto(texto: str | None) -> datetime | None:
    if not texto:
        return None
    try:
        valor = datetime.fromisoformat(texto)
    except ValueError:
        return None
    return valor if valor.tzinfo is not None else None


def _milissegundo(instante: datetime) -> datetime:
    """SPEC 06H: `RfbFactVersion.originAt` é gravado truncado em milissegundos (Date do JavaScript) e o histórico tipado
    guarda o instante completo. Trunca (não arredonda) os dois lados, só para comparar; a leitura não muda."""
    return instante.replace(microsecond=instante.microsecond // 1000 * 1000)


def _normalizar(feed: FeedReceita) -> dict[tuple[str, str], tuple[Any, ...]]:
    return {(f.item_key, f.metric): (
        f.amount, f.value_source, _milissegundo(f.origin_at), f.pa, f.origem, f.documento, f.document_key, f.source_pointer,
        _instante_texto(f.attributes.get("emissao")), _instante_texto(f.attributes.get("registro")),
    ) for f in feed.facts}


def comparar_receita(base_cnpj: str, pa: str, eav: ReceitaCarregada | None,
                     tipado: ReceitaCarregada | None) -> list[Divergencia]:
    """Compara as duas leituras no mesmo cabeça: documentos, valores, origem do valor, instantes, ponteiros, lotes,
    conflitos, cobertura e corte. Instantes comparados como instante (o texto do EAV preserva o fuso do arquivo)."""
    if eav is None or tipado is None:
        return [] if eav is tipado else [Divergencia("*", "ESCOPO", 1)]
    divergencias: list[Divergencia] = []
    if eav.cobertura != tipado.cobertura or eav.conhecido_em != tipado.conhecido_em:
        divergencias.append(Divergencia("*", "COBERTURA_OU_CORTE", 1))
    for nome in FEEDS:
        a, b = eav.feeds.get(nome), tipado.feeds.get(nome)
        if a is None or b is None:
            if (a is None) != (b is None):
                divergencias.append(Divergencia(nome, "FEED_AUSENTE", 1))
            continue
        natureza = NATUREZA_DO_FEED[nome]
        fa, fb = _normalizar(a), _normalizar(b)
        docs = {chave: doc_id(base_cnpj, pa, natureza, valor[6]) for chave, valor in (*fa.items(), *fb.items())}
        grupos: dict[str, set[tuple[str, str]]] = {
            "SO_EAV": set(fa) - set(fb), "SO_TIPADO": set(fb) - set(fa),
            "VALOR": {k for k in set(fa) & set(fb) if fa[k][:2] != fb[k][:2]},
            "ATRIBUTO": {k for k in set(fa) & set(fb) if fa[k][:2] == fb[k][:2] and fa[k][2:] != fb[k][2:]},
            "LOTE": {k for k in set(fa) & set(fb) if (a.lotes.get(f"{k[0]}|{k[1]}"), b.lotes.get(f"{k[0]}|{k[1]}"))
                     and a.lotes.get(f"{k[0]}|{k[1]}") != b.lotes.get(f"{k[0]}|{k[1]}")},
        }
        for tipo, chaves in grupos.items():
            if chaves:
                ids = sorted({docs[k] for k in chaves})
                lotes = sorted({ref.lote_id for k in chaves for ref in (a.lotes.get(f"{k[0]}|{k[1]}"),
                                                                       b.lotes.get(f"{k[0]}|{k[1]}")) if ref})
                divergencias.append(Divergencia(nome, tipo, len(chaves), tuple(ids[:MAX_IDS_LOG]),
                                                tuple(lotes[:MAX_IDS_LOG])))
        diferentes = a.conflitos ^ b.conflitos
        if diferentes:
            ids = sorted(doc_id(base_cnpj, pa, natureza, chave) for chave in diferentes)
            divergencias.append(Divergencia(nome, "CONFLITO", len(diferentes), tuple(ids[:MAX_IDS_LOG])))
        if a.evidencia != b.evidencia:
            divergencias.append(Divergencia(nome, "EVIDENCIA_LOTE", 1))
    return divergencias


def registrar_paridade(divergencias: list[Divergencia]) -> None:
    """Uma linha por comparação; só contagens e identificadores (nunca valor fiscal, CNPJ, chave ou caminho)."""
    if not divergencias:
        logger.info("relatorio_paridade resultado=IGUAL divergencias=0")
        return
    detalhe = ",".join(f"{d.feed}:{d.tipo}:{d.quantidade}" for d in divergencias)
    docs = ",".join(sorted({i for d in divergencias for i in d.doc_ids})[:MAX_IDS_LOG])
    lotes = ",".join(sorted({i for d in divergencias for i in d.lote_ids})[:MAX_IDS_LOG])
    logger.warning("relatorio_paridade resultado=DIVERGENTE divergencias=%d detalhe=%s docIds=%s loteIds=%s",
                   len(divergencias), detalhe, docs or "-", lotes or "-")


class FonteReceitaParidade:
    """Calcula pelos dois caminhos, devolve o EAV e registra a divergência. Falha do tipado nunca muda a resposta."""

    def __init__(self, eav: FonteReceitaBanco, tipado: FonteReceitaTipada):
        self._eav = eav
        self._tipado = tipado

    async def carregar(self, base_cnpj: str, pa: str, ambiente: str = AMBIENTE,
                       corte: datetime | None = None, relogio: bool = False) -> ReceitaCarregada | None:
        resultado = await self._eav.carregar(base_cnpj, pa, ambiente, corte, relogio)
        if resultado is not None:
            resultado = replace(resultado, chave=None)  # SPEC 06H: comparar sempre; nunca um relatório guardado
        try:
            tipado = await self._tipado.carregar(base_cnpj, pa, ambiente, corte, relogio)
        except HistoricoPendente:
            registrar_paridade([Divergencia("*", "HISTORICO_PENDENTE", 1)])
            return resultado
        except FonteIndisponivel:
            registrar_paridade([Divergencia("*", "TIPADO_INDISPONIVEL", 1)])
            return resultado
        registrar_paridade(comparar_receita(base_cnpj, pa, resultado, tipado))
        return resultado


def fonte_receita(store: Any, leitura: str, cache: CacheReceita | None = None) -> Any:
    """Fonte da Receita dos relatórios pelo modo de leitura (`modo_leitura`)."""
    if leitura == "eav":
        return FonteReceitaBanco(store, cache=cache)
    if leitura == "tipado":
        return FonteReceitaTipada(store, cache=cache)
    if leitura == "paridade":
        return FonteReceitaParidade(FonteReceitaBanco(store, cache=cache), FonteReceitaTipada(store, cache=cache))
    raise ValueError("modo de leitura desconhecido")


def montar_relatorio(base_cnpj: str, pa: str, receita: ReceitaCarregada, lote: LoteSapCarregado | None,
                     corte: datetime | None = None, cobertura: dict[str, Cobertura] | None = None,
                     ambiente: str = AMBIENTE, vinculos: Vinculos | None = None) -> Relatorio:
    """Relatório do escopo. Corte: o do cenário SAP quando declarado; senão o instante conhecido da Receita."""
    cobertura_receita = cobertura or receita.cobertura
    corte_final = corte or receita.conhecido_em
    if cobertura_receita is None or set(cobertura_receita) != {"ENTRADA", "SAIDA"} or corte_final is None:
        raise FonteIndisponivel()
    return construir(base_cnpj=base_cnpj, pa=pa, corte=corte_final, receita=receita.feeds,
                     cobertura_receita=cobertura_receita, lote=lote, ambiente=ambiente, vinculos=vinculos)


# ---- SPEC 05K · vínculos chave -> fornecedor pelos recolhimentos ----

MAX_PAGINAS_VINCULOS = 200


async def carregar_vinculos(store: Any, ambiente: str, base_cnpj: str, corte: datetime | None,
                            max_paginas: int = MAX_PAGINAS_VINCULOS) -> Vinculos:
    """Todos os vínculos vigentes no corte de conhecimento (keyset da persistência). Lote RECOLHIMENTOS sem histórico
    tipado = PENDENTE_HISTORICO (responde com o que existe); nenhum lote = SEM_LOTE. Falha ou teto = FonteIndisponivel
    (503): nunca uma identificação parcial em silêncio."""
    if corte is None:
        raise FonteIndisponivel()
    fornecedores: dict[str, frozenset[str]] = {}
    cursor: str | None = None
    cobertura = None
    try:
        for _ in range(max_paginas):
            pagina = await store.rfb_supplier_links(ambiente, base_cnpj, cutoff=corte, cursor=cursor, limit=1000)
            cobertura = cobertura or pagina.cobertura
            for link in pagina.links:
                if link.chave in fornecedores:
                    raise FonteIndisponivel()
                fornecedores[link.chave] = frozenset(link.fornecedores)
            cursor = pagina.nextCursor
            if cursor is None:
                break
        else:
            raise FonteIndisponivel()
    except FonteIndisponivel:
        raise
    except Exception as error:
        raise FonteIndisponivel() from error
    if cobertura is None or cobertura.lotesOficiais == 0:
        return Vinculos(fornecedores=fornecedores, situacao="SEM_LOTE")
    situacao = "PENDENTE_HISTORICO" if cobertura.semHistorico else "COMPLETA"
    return Vinculos(fornecedores=fornecedores, situacao=situacao)
