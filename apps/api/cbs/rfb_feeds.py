"""Feeds da Receita: constantes compartilhadas e catálogo do formato oficial (SPEC 02D, ADR 013).

A revisão local sint-2 (02C) foi retirada: o gerador e os schemas sintéticos saíram do repositório e um arquivo novo
nesse formato é recusado pelo parser oficial (ARQUIVO_SCHEMA_INCOMPATIVEL). Lotes sint-2 já promovidos continuam
legíveis: a leitura vem da persistência (fatos e cobertura), sem reinterpretar bruto.

FEEDS, METRICS e PA_PATTERN continuam aqui porque motor_debitos, sap_import, batches e cobertura os importam.
"""
import os
from collections.abc import Mapping
from pathlib import Path

from cbs.rfb_oficial import (
    OFFICIAL_METRICS,
    FeedError,
    OfficialBatch,
    OfficialCatalog,
    OfficialFact,
    default_official_dir,
)

FEEDS = ("DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS")
PA_PATTERN = r"^20[2-9][0-9]-(0[1-9]|1[0-2])$"
# Superconjunto oficial; os nomes da 02C continuam no início de cada lista (mesma lista no CHECK do banco e no schema
# do POST da persistência).
METRICS: dict[str, tuple[str, ...]] = dict(OFFICIAL_METRICS)
ALL_METRICS: tuple[str, ...] = tuple(metric for feed in FEEDS for metric in METRICS[feed])
FEED_OF_METRIC: dict[str, str] = {metric: feed for feed in FEEDS for metric in METRICS[feed]}

FeedCatalog = OfficialCatalog
ParsedFeed = OfficialBatch

__all__ = [
    "ALL_METRICS", "FEEDS", "FEED_OF_METRIC", "METRICS", "PA_PATTERN", "FeedCatalog", "FeedError", "OfficialBatch",
    "OfficialFact", "ParsedFeed", "build_feed_catalog", "default_schema_dir",
]


def default_schema_dir() -> Path:
    return default_official_dir()


def build_feed_catalog(env: Mapping[str, str] | None = None) -> OfficialCatalog:
    values = os.environ if env is None else env
    directory = values.get("CBS_RFB_SCHEMA_DIR") or default_official_dir()
    return OfficialCatalog.load(directory)
