"""Fontes dos relatórios (SPEC 05H, ADR 014): Receita no formato oficial e SAP `sap-rel-1`, ambas sintéticas.

- `CenarioSintetico` lê `fixtures/relatorios/cenario.json`: por matriz, os tíquetes dos arquivos da Receita e, por PA,
  o corte e a cobertura da Receita por natureza (declarada pelo cenário, não verificada).
- `FonteReceitaSintetica` passa `rfb-{debitos,creditos}.json` pelo parser oficial (`OfficialCatalog.parse`, schemas
  fixados) e devolve os `OfficialFact` do PA, com sha256, versão do schema e geradoEm do arquivo.
- `FonteSapSintetica` lê `sap-<pa>.json` pelo contrato `sap-rel-1`; ausente = nenhum lote importado (None).

O diretório é resolvido a cada uso (`CBS_FIXTURES`, senão `parents[3]/fixtures`): já houve bug de contêiner ao
avaliar `parents[3]` na importação. Qualquer falha de leitura, parse ou modelo vira `FonteIndisponivel` (503): nunca
um total parcial.
"""
import os
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from cbs.batches import BaseCnpj
from cbs.rfb_feeds import PA_PATTERN
from cbs.rfb_oficial import FeedError, OfficialCatalog, OfficialFact, build_official_catalog
from cbs.sap_relatorio import LoteSapCarregado, ler_lote_sap

FEEDS = ("DEBITOS", "CREDITOS")
ARQUIVO_FEED = {"DEBITOS": "rfb-debitos.json", "CREDITOS": "rfb-creditos.json"}
Natureza = Literal["ENTRADA", "SAIDA"]
SituacaoCobertura = Literal["COMPLETA", "INCOMPLETA"]
MAX_ARQUIVO = 12 * 1024 * 1024


class FonteIndisponivel(Exception):
    """A fonte existe mas não pôde ser lida ou validada. Nunca citar caminho ou conteúdo."""


def fixtures_relatorios_dir() -> Path:
    configured = os.getenv("CBS_FIXTURES")
    base = Path(configured) if configured else Path(__file__).resolve().parents[3] / "fixtures"
    return base / "relatorios"


class _Modelo(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class CoberturaDeclarada(_Modelo):
    situacao: SituacaoCobertura
    motivos: list[str] = Field(max_length=16)


class Periodo(_Modelo):
    pa: str = Field(pattern=PA_PATTERN)
    corte: AwareDatetime
    coberturaReceita: dict[Natureza, CoberturaDeclarada]


class Matriz(_Modelo):
    baseCnpj: BaseCnpj
    tiquetes: dict[Literal["DEBITOS", "CREDITOS"], str]
    periodos: list[Periodo]


class CenarioSintetico(_Modelo):
    layout: Literal["relatorios-cenario-1"]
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
class FeedReceita:
    feed: str
    sha256: str
    schema_version: str
    generated_at: datetime
    facts: tuple[OfficialFact, ...]


@dataclass(frozen=True)
class ReceitaCarregada:
    """`feeds[feed]` = None quando não há arquivo da Receita para o feed (nenhum documento, nunca zero)."""

    feeds: dict[str, FeedReceita | None]


def _ler(path: Path) -> bytes:
    with path.open("rb") as handle:
        data = handle.read(MAX_ARQUIVO + 1)
    if len(data) > MAX_ARQUIVO:
        raise ValueError("arquivo acima do limite")
    return data


class FonteReceitaSintetica:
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
