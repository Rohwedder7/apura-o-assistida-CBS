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

Qualquer falha de leitura, parse ou contrato vira `FonteIndisponivel` (503): nunca um total parcial. Logs e erros
nunca citam CNPJ, chave, valor ou caminho.
"""
import os
from collections import OrderedDict
from collections.abc import Hashable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from cbs.batches import BaseCnpj
from cbs.relatorios import Cobertura, EvidenciaLote, FeedReceita, LoteRef, Relatorio, construir
from cbs.rfb_feeds import PA_PATTERN
from cbs.rfb_oficial import FeedError, OfficialCatalog, OfficialFact, build_official_catalog
from cbs.sap_relatorio import LoteSapCarregado, ler_lote_sap

FEEDS = ("DEBITOS", "CREDITOS")
NATUREZA_DO_FEED = {"DEBITOS": "SAIDA", "CREDITOS": "ENTRADA"}
ARQUIVO_FEED = {"DEBITOS": "rfb-debitos.json", "CREDITOS": "rfb-creditos.json"}
AMBIENTE = "demo"
MAX_ARQUIVO = 12 * 1024 * 1024
MAX_PAGINAS = 50
LIMITE_PAGINA = 1000
CACHE_ENTRADAS = 8


class FonteIndisponivel(Exception):
    """A fonte existe mas não pôde ser lida ou validada. Nunca citar caminho ou conteúdo."""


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
    um lote novo muda a chave, então não há invalidação manual. Só é consultado depois de um cabeça lido com sucesso."""

    def __init__(self, entradas: int = CACHE_ENTRADAS):
        self._entradas = entradas
        self._itens: OrderedDict[Hashable, Any] = OrderedDict()

    def __len__(self) -> int:
        return len(self._itens)

    def obter(self, chave: Hashable) -> Any:
        if chave not in self._itens:
            return None
        self._itens.move_to_end(chave)
        return self._itens[chave]

    def guardar(self, chave: Hashable, valor: Any) -> None:
        self._itens[chave] = valor
        self._itens.move_to_end(chave)
        while len(self._itens) > self._entradas:
            self._itens.popitem(last=False)


_CACHE_PADRAO = CacheReceita()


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
        raise FonteIndisponivel()  # acima do teto: nunca um total parcial

    async def carregar(self, base_cnpj: str, pa: str, ambiente: str = AMBIENTE) -> ReceitaCarregada | None:
        """SPEC 06E: `ambiente` = demo ou o ambiente real ativo; os lotes de um ambiente nunca aparecem em outro."""
        try:
            cabeca = await self._store.rfb_snapshot_head(ambiente, base_cnpj, pa)
        except Exception as error:
            raise FonteIndisponivel() from error
        if not cabeca.feeds or not any(feed.temFatosNoPa for feed in cabeca.feeds.values()):
            return None
        chave = (ambiente, base_cnpj, pa, tuple(sorted(
            (feed, item.loteId, None if item.cobertura is None else item.cobertura.seq)
            for feed, item in cabeca.feeds.items())))
        guardada = self._cache.obter(chave)
        if guardada is not None:
            return guardada
        feeds: dict[str, FeedReceita | None] = {}
        try:
            for feed in FEEDS:
                head = cabeca.feeds.get(feed)
                if head is None:
                    feeds[feed] = None
                    continue
                linhas = await self._fatos(ambiente, base_cnpj, pa, feed, cabeca.corteConhecimento) if head.temFatosNoPa else []
                if any(linha.feed != feed or linha.pa != pa for linha in linhas):
                    raise FonteIndisponivel()
                # SPEC 02F: um fato em conflito de versão invalida o documento inteiro (nenhum valor dele é usado).
                conflitos = frozenset(linha.documentKey for linha in linhas if linha.conflitoVersao)
                linhas = [linha for linha in linhas if linha.documentKey not in conflitos]
                feeds[feed] = FeedReceita(
                    feed=feed, sha256=head.sha256, schema_version=head.schemaVersion, generated_at=head.generatedAt,
                    facts=tuple(_fato_oficial(linha) for linha in linhas),
                    evidencia=EvidenciaLote(
                        lote_id=head.loteId, sha256=head.sha256, versao=head.versao,
                        schema_version=head.schemaVersion, captured_at=head.capturedAt,
                        generated_at=head.generatedAt, procedencia=head.procedencia),
                    lotes={f"{linha.itemKey}|{linha.metric}": LoteRef(linha.loteId, linha.loteSha256,
                                                                      linha.loteCapturedAt) for linha in linhas},
                    conflitos=conflitos,
                )
        except FonteIndisponivel:
            raise
        except Exception as error:
            raise FonteIndisponivel() from error
        carregada = ReceitaCarregada(
            feeds=feeds,
            cobertura={NATUREZA_DO_FEED[feed]: _cobertura(cabeca.feeds.get(feed)) for feed in FEEDS},
            conhecido_em=max(item.capturedAt for item in cabeca.feeds.values()),
        )
        self._cache.guardar(chave, carregada)
        return carregada


def montar_relatorio(base_cnpj: str, pa: str, receita: ReceitaCarregada, lote: LoteSapCarregado | None,
                     corte: datetime | None = None, cobertura: dict[str, Cobertura] | None = None,
                     ambiente: str = AMBIENTE) -> Relatorio:
    """Relatório do escopo. Corte: o do cenário SAP quando declarado; senão o instante conhecido da Receita."""
    cobertura_receita = cobertura or receita.cobertura
    corte_final = corte or receita.conhecido_em
    if cobertura_receita is None or set(cobertura_receita) != {"ENTRADA", "SAIDA"} or corte_final is None:
        raise FonteIndisponivel()
    return construir(base_cnpj=base_cnpj, pa=pa, corte=corte_final, receita=receita.feeds,
                     cobertura_receita=cobertura_receita, lote=lote, ambiente=ambiente)
