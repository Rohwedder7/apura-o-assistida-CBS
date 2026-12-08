"""SPEC 02B/02C → 02D · catálogo de feeds depois da virada para o formato oficial (ADR 013).

Cobre AT-19 no contrato oficial: o schema publicado é fechado (additionalProperties: false), então campo extra deixa
de ser aceito pela política RETER_BRUTO da sint-2 e passa a isolar o lote em quarentena; o bruto já foi guardado pelo
worker antes do parse (test_sync_worker). Campo obrigatório ausente também recusa o lote. Arquivo novo no formato
sint-2 (ou sint-1) é recusado; lotes sint-2 já promovidos continuam legíveis pela persistência. Somente dados
sintéticos.
"""
import json
from decimal import Decimal
from pathlib import Path

import pytest

from cbs.rfb_feeds import (
    ALL_METRICS,
    FEED_OF_METRIC,
    FEEDS,
    METRICS,
    PA_PATTERN,
    FeedCatalog,
    FeedError,
    build_feed_catalog,
    default_schema_dir,
)
from cbs.rfb_oficial import OfficialCatalog

ROOT = Path(__file__).resolve().parents[3]
OBJECTS = ROOT / "fixtures" / "rfb-objetos"
NAMES = {"DEBITOS": "debitos", "CREDITOS": "creditos", "PAGAMENTOS": "pagamentos", "RECOLHIMENTOS": "recolhimentos"}


@pytest.fixture(scope="module")
def catalog() -> FeedCatalog:
    return build_feed_catalog({})


def official(feed: str) -> dict:
    return json.loads((OBJECTS / "oficial" / f"{NAMES[feed]}.json").read_bytes(), parse_float=Decimal)


def encode(document: dict) -> bytes:
    return json.dumps(document, default=lambda value: float(value) if isinstance(value, Decimal) else None).encode()


def test_metrics_per_feed_are_fixed():
    """SPEC 02D: METRICS é o superconjunto oficial; os nomes antigos continuam, na mesma ordem, no início."""
    old = {
        "DEBITOS": ("DEBITO_APURADO", "DEBITO_SALDO", "DEBITO_EXTINTO"),
        "CREDITOS": ("CREDITO_APURADO", "CREDITO_A_APROPRIAR", "CREDITO_APROPRIADO", "CREDITO_UTILIZADO",
                     "CREDITO_SALDO"),
        "PAGAMENTOS": ("PAGAMENTO_PRINCIPAL", "PAGAMENTO_MULTA", "PAGAMENTO_JUROS", "PAGAMENTO_TOTAL"),
        "RECOLHIMENTOS": ("RECOLHIMENTO_PRINCIPAL", "RECOLHIMENTO_MULTA", "RECOLHIMENTO_JUROS", "RECOLHIMENTO_TOTAL"),
    }
    for feed, names in old.items():
        assert METRICS[feed][: len(names)] == names
    assert set(ALL_METRICS) == set(FEED_OF_METRIC)
    assert all(FEED_OF_METRIC[metric] == feed for feed in FEEDS for metric in METRICS[feed])
    assert PA_PATTERN == r"^20[2-9][0-9]-(0[1-9]|1[0-2])$"


def test_catalog_is_the_official_one_and_schema_dir_has_no_sint2(catalog):
    assert isinstance(catalog, OfficialCatalog)
    assert default_schema_dir().name == "oficial"
    assert not list(default_schema_dir().parent.glob("*.sint-2.schema.json"))
    assert not (default_schema_dir().parent / "MANIFEST.json").exists()
    for feed in FEEDS:
        assert catalog.schema_version(feed).startswith("rfb-1.0.0.")


def test_catalog_dir_comes_from_env(tmp_path):
    with pytest.raises(FeedError) as raised:
        build_feed_catalog({"CBS_RFB_SCHEMA_DIR": str(tmp_path)})
    assert raised.value.code == "SCHEMA_REVISAO_ADULTERADA"


@pytest.mark.parametrize("revision", ["legado-sint2", "legado-sint1"])
@pytest.mark.parametrize("feed", FEEDS)
def test_new_file_in_synthetic_revision_is_refused(catalog, feed, revision):
    data = (OBJECTS / revision / f"{NAMES[feed]}.json").read_bytes()
    document = json.loads(data)
    with pytest.raises(FeedError) as raised:
        catalog.parse(feed, data, document["tiqueteSolicitacao"], document["ni"])
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    assert raised.value.quarantine and not raised.value.retryable


@pytest.mark.parametrize("feed", FEEDS)
def test_at19_extra_field_in_official_contract_isolates_the_batch(catalog, feed):
    """AT-19: no contrato oficial fechado, campo extra (topo) isola o lote; nenhum fato sai do parser."""
    document = official(feed)
    document["campoNovoOpcional"] = "valor-sintetico"
    with pytest.raises(FeedError) as raised:
        catalog.parse(feed, encode(document), document["tiqueteSolicitacao"], document["ni"])
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and raised.value.quarantine
    assert raised.value.path is None


@pytest.mark.parametrize("feed, field", [
    ("DEBITOS", "geradoEm"), ("CREDITOS", "niConsumidor"), ("PAGAMENTOS", "apuracao"), ("RECOLHIMENTOS", "ni"),
])
def test_at19_missing_required_field_rejects_with_quarantine(catalog, feed, field):
    """AT-19: segundo arquivo com obrigatório ausente é recusado sem promover dado inválido."""
    document = official(feed)
    document.pop(field)
    with pytest.raises(FeedError) as raised:
        catalog.parse(feed, encode(document), document["tiqueteSolicitacao"], "99900001")
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and raised.value.quarantine
