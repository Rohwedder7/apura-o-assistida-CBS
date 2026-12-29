"""SPEC 02D-2 · parser puro do formato oficial da Receita (schemas 1.0.0 fixados por hash; ADR 013).

AT-05/AT-06 (ingestão íntegra e quarentena do lote incompatível), AT-08 (fatos versionados com origem) e AT-12
(composição financeira por DARF e sequencial, SPEC 04C). Somente fixtures sintéticas derivadas dos exemplos publicados
(fixtures/rfb-objetos/oficial); nenhuma rede.
"""
import copy
import hashlib
import json
import shutil
from decimal import Decimal
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, FormatChecker

from cbs.rfb_oficial import (
    ATTRIBUTE_KEYS,
    MAX_FACTS,
    OFFICIAL_METRICS,
    SCHEMA_FILES,
    SCHEMA_SHA256,
    FeedError,
    OfficialCatalog,
    default_official_dir,
)

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "fixtures" / "rfb-objetos" / "oficial"
BASE = "99900001"
NAMES = {"DEBITOS": "debitos", "CREDITOS": "creditos", "PAGAMENTOS": "pagamentos", "RECOLHIMENTOS": "recolhimentos"}


@pytest.fixture(scope="module")
def catalog() -> OfficialCatalog:
    return OfficialCatalog.load(default_official_dir())


def fixture(feed: str) -> dict:
    return json.loads((FIXTURES / f"{NAMES[feed]}.json").read_bytes(), parse_float=Decimal)


def encode(document: dict) -> bytes:
    def default(value):
        if isinstance(value, Decimal):
            return float(value)  # só para montar casos negativos; os casos positivos usam os bytes da fixture
        raise TypeError

    return json.dumps(document, ensure_ascii=False, default=default).encode()


def ticket(feed: str) -> str:
    return f"sint-oficial-0001-{NAMES[feed]}"


def parse(catalog, feed, data, base=BASE, tq=None):
    return catalog.parse(feed, data, tq or ticket(feed), base)


def rejected(catalog, feed, document, **kwargs) -> FeedError:
    with pytest.raises(FeedError) as raised:
        parse(catalog, feed, encode(document), **kwargs)
    return raised.value


# ---- catálogo, hash e FormatChecker ----

def test_format_checker_really_checks_date_time_and_date():
    """Sem rfc3339-validator o jsonschema ignora date-time em silêncio; este teste falha se a dependência sumir."""
    checker = Draft202012Validator.FORMAT_CHECKER
    assert {"date-time", "date"} <= set(checker.checkers)
    assert not checker.conforms("2026-09-20", "date-time")
    assert not checker.conforms("2026-09-20T00:00:00Z", "date")
    assert checker.conforms("2026-09-20T00:00:00Z", "date-time")
    assert isinstance(checker, FormatChecker)


def test_local_schemas_match_hashes_fixed_in_code_and_manifest():
    directory = default_official_dir()
    manifest = json.loads((directory / "MANIFEST.json").read_text(encoding="utf-8"))
    assert [entry["feed"] for entry in manifest["feeds"]] == list(SCHEMA_FILES)
    for entry in manifest["feeds"]:
        body = (directory / entry["arquivo"]).read_bytes()
        assert hashlib.sha256(body).hexdigest() == SCHEMA_SHA256[entry["feed"]] == entry["sha256"]
        assert entry["revisao"] == "1.0.0"
        assert entry["url"].startswith("https://docs.receitafederal.gov.br/apuracao-cbs/schemas/")
        assert entry["consultadoEm"] == "2026-12-17"
        assert entry["pagina"]["versaoDocumento"] == "1.5"


def test_schema_version_carries_revision_and_hash(catalog):
    for feed in SCHEMA_FILES:
        assert catalog.schema_version(feed) == f"rfb-1.0.0.{SCHEMA_SHA256[feed][:12]}"
        assert len(catalog.schema_version(feed)) <= 32


@pytest.mark.parametrize("tamper", ["byte", "manifest", "missing"])
def test_tampered_schema_is_detected_offline(tmp_path, tamper):
    target = tmp_path / "oficial"
    shutil.copytree(default_official_dir(), target)
    schema = target / SCHEMA_FILES["DEBITOS"]
    if tamper == "byte":
        schema.write_bytes(schema.read_bytes().replace(b'"minLength": 1', b'"minLength": 0', 1))
    elif tamper == "manifest":
        manifest = json.loads((target / "MANIFEST.json").read_text())
        manifest["feeds"][0]["sha256"] = "0" * 64
        (target / "MANIFEST.json").write_text(json.dumps(manifest))
    else:
        schema.unlink()
    with pytest.raises(FeedError) as raised:
        OfficialCatalog.load(target)
    assert raised.value.code == "SCHEMA_REVISAO_ADULTERADA"


# ---- positivos: os quatro exemplos oficiais sanitizados ----

def test_debit_example_keeps_origin_document_key_and_pa(catalog):
    data = (FIXTURES / "debitos.json").read_bytes()
    batch = parse(catalog, "DEBITOS", data)
    assert batch.sha256 == hashlib.sha256(data).hexdigest() and batch.raw_bytes == len(data)
    assert batch.record_count == 2
    assert batch.schema_version.startswith("rfb-1.0.0.")
    assert len(batch.facts) == 2 * 7
    first = {fact.metric: fact for fact in batch.facts if fact.pa == "2026-06"}
    assert first["DEBITO_APURADO"].amount == Decimal("70.00")
    assert first["DEBITO_SALDO"].amount == Decimal("40.00")
    assert first["DEBITO_EXCEDENTE"].amount == Decimal("10.00")
    pgto = first["DEBITO_PGTO_ANTECIPADO"]
    assert (pgto.amount, pgto.value_source) == (Decimal("0.00"), "OMITIDO_ZERO")
    assert first["DEBITO_APURADO"].value_source == "INFORMADO"
    fact = first["DEBITO_APURADO"]
    assert (fact.origem, fact.documento, fact.document_key) == (0, 55, "SINTETICA-NFE-DEBITO-0001")
    assert fact.item_key == "of1:0:55:SINTETICA-NFE-DEBITO-0001"
    assert fact.source_pointer == "/apuracao/0/debitos/0/cbs/apurado"
    assert fact.origin_source == "ATUALIZADO_EM"
    assert fact.origin_at.isoformat() == "2026-08-13T21:19:16.190202+00:00"
    assert fact.attributes == {"emissao": "2026-06-03T04:53:58Z", "registro": "2026-08-13T21:19:16.190202Z"}
    assert {item.pa for item in batch.facts} == {"2026-06", "2026-08"}
    assert [item.ordinal for item in batch.facts] == list(range(1, 15))


def test_credit_example_keeps_stages_as_distinct_metrics(catalog):
    batch = parse(catalog, "CREDITOS", (FIXTURES / "creditos.json").read_bytes())
    assert batch.record_count == 6
    assert len(batch.facts) == 6 * 12
    second = {fact.metric: fact for fact in batch.facts if fact.document_key == "SINTETICA-NFE-CREDITO-0002"}
    assert second["CREDITO_UTILIZADO"].amount == Decimal("884.51")
    assert second["CREDITO_PEDIDO_RESSARCIMENTO"].amount == Decimal("2117.49")
    assert (second["CREDITO_SALDO"].amount, second["CREDITO_SALDO"].value_source) == (Decimal("0.00"), "INFORMADO")
    assert second["CREDITO_RESTABELECIDO"].value_source == "OMITIDO_ZERO"
    assert second["CREDITO_SALDO"].source_pointer.endswith("/cbs/apropriacao/utilizacao/naoUtilizado/saldoCredor")
    assert second["CREDITO_APURADO"].origin_at.utcoffset() is not None


def test_payment_example_rad_and_pcont(catalog):
    batch = parse(catalog, "PAGAMENTOS", (FIXTURES / "pagamentos.json").read_bytes())
    assert batch.record_count == 2 and len(batch.facts) == 8
    rad = {fact.metric: fact for fact in batch.facts if fact.tipo == 1}
    pcont = {fact.metric: fact for fact in batch.facts if fact.tipo == 2}
    assert rad["PAGAMENTO_TOTAL"].amount == Decimal("103.00")
    assert rad["PAGAMENTO_TOTAL"].item_key == "of1:1:99900000000000001:1"
    assert rad["PAGAMENTO_TOTAL"].numero_darf == "99900000000000001"
    assert rad["PAGAMENTO_TOTAL"].perspective == "CONTRIBUINTE"
    assert rad["PAGAMENTO_TOTAL"].origin_source == "GERADO_EM"
    assert rad["PAGAMENTO_TOTAL"].origin_at == batch.generated_at
    assert rad["PAGAMENTO_TOTAL"].attributes == {
        "dataArrecadacao": "2026-08-27", "vencimento": "2026-09-20T00:00:00Z", "niAdquirente": "99900002000100",
        "niContribuinte": "99900001000100", "chaveDFE": "SINTETICA-NFE-DFE-0001",
    }
    assert pcont["PAGAMENTO_MULTA"].amount == Decimal("0.50")
    assert pcont["PAGAMENTO_MULTA"].attributes == {
        "dataArrecadacao": "2026-08-27", "vencimento": "2026-09-20", "niContribuinte": "99900001000100",
    }
    assert all(fact.value_source == "INFORMADO" for fact in batch.facts)
    assert all(fact.pa == "2026-08" for fact in batch.facts)


def test_collection_example_is_acquirer_perspective(catalog):
    batch = parse(catalog, "RECOLHIMENTOS", (FIXTURES / "recolhimentos.json").read_bytes())
    assert len(batch.facts) == 4
    total = next(fact for fact in batch.facts if fact.metric == "RECOLHIMENTO_TOTAL")
    assert (total.amount, total.perspective, total.tipo, total.sequencial) == (Decimal("115.00"), "ADQUIRENTE", 1, 1)
    assert total.attributes["niFornecedor"] == "99900003000100"


@pytest.mark.parametrize("index, tipo", [(0, 1), (1, 2)])  # RAD e PCONT
def test_04c_darf_with_two_sequentials_yields_two_traceable_compositions(catalog, index, tipo):
    """AT-12 · SPEC 04C, critério 1: cada sequencial tem identidade e ponteiro de origem próprios."""
    document = fixture("PAGAMENTOS")
    payment = document["apuracao"][0]["pagamentos"][index]
    first = payment["composicao"][0]
    payment["composicao"] = [
        {**first, "sequencial": 1, "principal": 10, "multa": 2, "juros": 1, "total": 13},
        {**first, "sequencial": 2, "principal": 20, "multa": 4, "juros": 3, "total": 27},
    ]
    document["apuracao"][0]["pagamentos"] = [payment]
    batch = parse(catalog, "PAGAMENTOS", encode(document))
    darf = payment["numeroDARF"]
    assert batch.record_count == 2 and len(batch.facts) == 8
    composicoes = {}
    for fact in batch.facts:
        assert (fact.numero_darf, fact.tipo, fact.perspective) == (darf, tipo, "CONTRIBUINTE")
        pointer, _, _campo = fact.source_pointer.rpartition("/")
        composicoes.setdefault((fact.item_key, fact.sequencial, pointer), {})[fact.metric] = fact.amount
    at = "/apuracao/0/pagamentos/0/composicao"
    assert composicoes == {
        (f"of1:{tipo}:{darf}:1", 1, f"{at}/0"): {
            "PAGAMENTO_PRINCIPAL": Decimal("10.00"), "PAGAMENTO_MULTA": Decimal("2.00"),
            "PAGAMENTO_JUROS": Decimal("1.00"), "PAGAMENTO_TOTAL": Decimal("13.00")},
        (f"of1:{tipo}:{darf}:2", 2, f"{at}/1"): {
            "PAGAMENTO_PRINCIPAL": Decimal("20.00"), "PAGAMENTO_MULTA": Decimal("4.00"),
            "PAGAMENTO_JUROS": Decimal("3.00"), "PAGAMENTO_TOTAL": Decimal("27.00")},
    }


def test_empty_apuracao_is_a_valid_batch_without_facts(catalog):
    for feed in SCHEMA_FILES:
        document = fixture(feed)
        document["apuracao"] = []
        batch = parse(catalog, feed, encode(document))
        assert batch.facts == () and batch.record_count == 0


def test_same_key_with_origin_0_and_20_are_distinct_facts(catalog):
    document = fixture("DEBITOS")
    devolucao = copy.deepcopy(document["apuracao"][0]["debitos"][0])
    devolucao["origem"] = 20
    document["apuracao"][0]["debitos"].append(devolucao)
    batch = parse(catalog, "DEBITOS", encode(document))
    keys = {fact.item_key for fact in batch.facts if fact.metric == "DEBITO_APURADO" and fact.pa == "2026-06"}
    assert keys == {"of1:0:55:SINTETICA-NFE-DEBITO-0001", "of1:20:55:SINTETICA-NFE-DEBITO-0001"}


def test_metric_catalog_keeps_old_names_and_adds_new():
    assert {"DEBITO_APURADO", "DEBITO_SALDO", "DEBITO_EXTINTO"} <= set(OFFICIAL_METRICS["DEBITOS"])
    assert {"DEBITO_EXCEDENTE", "DEBITO_INEXIGIVEL", "DEBITO_SUSPENSO", "DEBITO_PGTO_ANTECIPADO"} <= set(
        OFFICIAL_METRICS["DEBITOS"])
    assert {"CREDITO_EXCEDENTE", "CREDITO_INAPROPRIAVEL", "CREDITO_SUSPENSO", "CREDITO_PRESCRITO",
            "CREDITO_INUTILIZAVEL", "CREDITO_RESTABELECIDO", "CREDITO_PEDIDO_RESSARCIMENTO",
            "CREDITO_A_APROPRIAR", "CREDITO_APROPRIADO", "CREDITO_UTILIZADO", "CREDITO_SALDO",
            "CREDITO_APURADO"} == set(OFFICIAL_METRICS["CREDITOS"])
    assert all(len(metric) <= 32 for metrics in OFFICIAL_METRICS.values() for metric in metrics)
    assert set(ATTRIBUTE_KEYS) == {"emissao", "registro", "dataArrecadacao", "vencimento", "chaveDFE",
                                   "niAdquirente", "niContribuinte", "niFornecedor"}


def test_ni_consumidor_does_not_define_scope(catalog):
    document = fixture("DEBITOS")
    document["niConsumidor"] = "99900009000100"
    assert parse(catalog, "DEBITOS", encode(document)).facts


# ---- negativos ----

def debit_cbs(document):
    return document["apuracao"][0]["debitos"][0]["cbs"]


def credit_cbs(document):
    return document["apuracao"][0]["creditos"][0]["cbs"]


@pytest.mark.parametrize("zero", [False, True])
def test_missing_saldo_devedor_fails_even_when_zero(catalog, zero):
    document = fixture("DEBITOS")
    if zero:
        debit_cbs(document)["saldoDevedor"] = 0
        assert parse(catalog, "DEBITOS", encode(document))
    debit_cbs(document).pop("saldoDevedor")
    error = rejected(catalog, "DEBITOS", document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and error.quarantine and not error.retryable
    assert error.path == "/apuracao/0/debitos/0/cbs"


def test_missing_nao_utilizado_fails(catalog):
    document = fixture("CREDITOS")
    credit_cbs(document)["apropriacao"]["utilizacao"].pop("naoUtilizado")
    error = rejected(catalog, "CREDITOS", document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and error.quarantine
    assert error.path == "/apuracao/0/creditos/0/cbs/apropriacao/utilizacao"


def test_saldo_credor_moved_to_cbs_fails(catalog):
    document = fixture("CREDITOS")
    cbs = credit_cbs(document)
    cbs["saldoCredor"] = cbs["apropriacao"]["utilizacao"].pop("naoUtilizado")["saldoCredor"]
    assert rejected(catalog, "CREDITOS", document).code == "ARQUIVO_SCHEMA_INCOMPATIVEL"


def test_saldo_credor_zero_with_optionals_omitted_is_valid(catalog):
    document = fixture("CREDITOS")
    credit_cbs(document)["apropriacao"] = {"utilizacao": {"naoUtilizado": {"saldoCredor": 0}}}
    facts = [fact for fact in parse(catalog, "CREDITOS", encode(document)).facts if fact.ordinal <= 12]
    valores = {fact.metric: (fact.amount, fact.value_source) for fact in facts}
    assert valores["CREDITO_SALDO"] == (Decimal("0.00"), "INFORMADO")
    assert valores["CREDITO_APROPRIADO"] == (Decimal("0.00"), "OMITIDO_ZERO")


# ---- SPEC 02G · schemas publicados em 11/12/2026 (tabela de domínio 5.1, páginas 1.5) ----

@pytest.mark.parametrize("feed, origem, documento", [
    ("DEBITOS", 23, 83), ("DEBITOS", 56, 98), ("DEBITOS", 34, 55), ("CREDITOS", 23, 83), ("CREDITOS", 52, 98),
])
def test_02g_new_domain_values_are_accepted_by_current_schema(catalog, feed, origem, documento):
    document = fixture(feed)
    record = document["apuracao"][0][NAMES[feed]][0]
    record["origem"], record["documento"] = origem, documento
    batch = parse(catalog, feed, encode(document))
    first = [fact for fact in batch.facts if fact.source_pointer.startswith(f"/apuracao/0/{NAMES[feed]}/0/")]
    assert first and all((fact.origem, fact.documento) == (origem, documento) for fact in first)
    assert first[0].item_key.startswith(f"of1:{origem}:{documento}:")


@pytest.mark.parametrize("feed, field, value", [
    ("DEBITOS", "documento", 64), ("DEBITOS", "documento", 94), ("CREDITOS", "documento", 64),
    ("CREDITOS", "origem", 21), ("CREDITOS", "origem", 30), ("CREDITOS", "origem", 55),
])
def test_02g_retired_domain_values_are_rejected_on_entry(catalog, feed, field, value):
    document = fixture(feed)
    document["apuracao"][0][NAMES[feed]][0][field] = value
    error = rejected(catalog, feed, document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and error.quarantine
    assert error.path == f"/apuracao/0/{NAMES[feed]}/0/{field}"


def test_02g_schema_version_distinguishes_the_new_debit_and_credit_schemas(catalog):
    assert catalog.schema_version("DEBITOS") == "rfb-1.0.0.29bcfeed8a68"
    assert catalog.schema_version("CREDITOS") == "rfb-1.0.0.1cf0d4578584"
    assert catalog.schema_version("PAGAMENTOS") == "rfb-1.0.0.7988a96e7b64"
    assert catalog.schema_version("RECOLHIMENTOS") == "rfb-1.0.0.09466e761091"


def test_origin_outside_enum_fails(catalog):
    document = fixture("DEBITOS")
    document["apuracao"][0]["debitos"][0]["origem"] = 99
    error = rejected(catalog, "DEBITOS", document)
    assert error.path == "/apuracao/0/debitos/0/origem" and error.quarantine


def test_pcont_with_chave_dfe_fails(catalog):
    document = fixture("PAGAMENTOS")
    document["apuracao"][0]["pagamentos"][1]["composicao"][0]["chaveDFE"] = "SINTETICA-NFE-DFE-0009"
    assert rejected(catalog, "PAGAMENTOS", document).path.startswith("/apuracao/0/pagamentos/1")


def test_rad_without_ni_adquirente_fails(catalog):
    document = fixture("PAGAMENTOS")
    document["apuracao"][0]["pagamentos"][0].pop("niAdquirente")
    assert rejected(catalog, "PAGAMENTOS", document).code == "ARQUIVO_SCHEMA_INCOMPATIVEL"


@pytest.mark.parametrize("mutation", ["tipo2", "sem_fornecedor"])
def test_collection_type_2_or_without_supplier_fails(catalog, mutation):
    document = fixture("RECOLHIMENTOS")
    payment = document["apuracao"][0]["pagamentos"][0]
    if mutation == "tipo2":
        payment["tipo"] = 2
    else:
        payment["composicao"][0].pop("niFornecedor")
    assert rejected(catalog, "RECOLHIMENTOS", document).code == "ARQUIVO_SCHEMA_INCOMPATIVEL"


def test_collection_without_chave_dfe_is_valid(catalog):
    document = fixture("RECOLHIMENTOS")
    document["apuracao"][0]["pagamentos"][0]["composicao"][0].pop("chaveDFE")
    total = parse(catalog, "RECOLHIMENTOS", encode(document)).facts[-1]
    assert "chaveDFE" not in total.attributes


@pytest.mark.parametrize("feed, index, value", [
    ("PAGAMENTOS", 0, "2026-09-20"),            # RAD com date (o exemplo oficial publicado; ver ADR 013)
    ("PAGAMENTOS", 1, "2026-09-20T00:00:00Z"),  # PCONT com date-time
    ("RECOLHIMENTOS", 0, "2026-09-20T00:00:00Z"),
])
def test_swapped_due_date_format_fails_in_both_directions(catalog, feed, index, value):
    document = fixture(feed)
    document["apuracao"][0]["pagamentos"][index]["composicao"][0]["vencimento"] = value
    assert rejected(catalog, feed, document).code == "ARQUIVO_SCHEMA_INCOMPATIVEL"


@pytest.mark.parametrize("feed", ["PAGAMENTOS", "RECOLHIMENTOS"])
@pytest.mark.parametrize("field", ["principal", "multa", "juros", "total"])
def test_04c_missing_composition_amount_is_quarantined(catalog, feed, field):
    """AT-12 · SPEC 04C, critério 3: valor ausente recusa o arquivo, nunca vira zero."""
    document = fixture(feed)
    document["apuracao"][0]["pagamentos"][0]["composicao"][0].pop(field)
    error = rejected(catalog, feed, document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and error.quarantine and not error.retryable
    assert error.path.startswith("/apuracao/0/pagamentos/0")


@pytest.mark.parametrize("feed", ["PAGAMENTOS", "RECOLHIMENTOS"])
@pytest.mark.parametrize("value", ["9990000000000000", "999000000000000001", 99900000000000001],
                         ids=["16-digitos", "18-digitos", "numero"])
def test_04c_darf_number_must_be_17_digits_as_text(catalog, feed, value):
    """AT-12 · SPEC 04C, critério 3."""
    document = fixture(feed)
    document["apuracao"][0]["pagamentos"][0]["numeroDARF"] = value
    error = rejected(catalog, feed, document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and error.quarantine


@pytest.mark.parametrize("feed", ["PAGAMENTOS", "RECOLHIMENTOS"])
def test_04c_renamed_inner_vector_is_quarantined(catalog, feed):
    """AT-12 · SPEC 04C, critério 3: o vetor interno se chama `pagamentos` nos dois recursos."""
    document = fixture(feed)
    group = document["apuracao"][0]
    group["recolhimentos"] = group.pop("pagamentos")
    error = rejected(catalog, feed, document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and error.quarantine
    assert error.path == "/apuracao/0"


@pytest.mark.parametrize("where", ["root", "record", "cbs"])
def test_extra_field_fails(catalog, where):
    document = fixture("DEBITOS")
    target = {"root": document, "record": document["apuracao"][0]["debitos"][0], "cbs": debit_cbs(document)}[where]
    target["campoNovo"] = 1
    error = rejected(catalog, "DEBITOS", document)
    assert "campoNovo" not in (error.path or "")


@pytest.mark.parametrize("field, value", [
    ("ni", "9990000A"), ("ni", "9990000١"), ("ni", "99900001\n"), ("niConsumidor", "9990000100010٠"),
])
def test_ni_must_be_ascii_digits(catalog, field, value):
    document = fixture("DEBITOS")
    document[field] = value
    error = rejected(catalog, "DEBITOS", document, base=BASE)
    assert error.code in ("ARQUIVO_SCHEMA_INCOMPATIVEL", "ARQUIVO_ESCOPO_DIVERGENTE")
    assert error.quarantine


@pytest.mark.parametrize("pointer, value", [
    (("apuracao", 0, "pa"), "0٦/2026"),
    (("apuracao", 0, "pagamentos", 0, "numeroDARF"), "9990000000000000١"),
    (("apuracao", 0, "pagamentos", 0, "niAdquirente"), "9990000200010٠"),
])
def test_unicode_digits_are_rejected_after_schema(catalog, pointer, value):
    feed = "DEBITOS" if pointer[-1] == "pa" else "PAGAMENTOS"
    document = fixture(feed)
    node = document
    for step in pointer[:-1]:
        node = node[step]
    node[pointer[-1]] = value
    error = rejected(catalog, feed, document)
    assert error.code == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    assert error.path == "/" + "/".join(str(step) for step in pointer)


def test_nul_in_text_is_quarantined(catalog):
    document = fixture("DEBITOS")
    document["apuracao"][0]["debitos"][0]["chave"] = "SINTETICA\u0000X"
    assert rejected(catalog, "DEBITOS", document).quarantine


def test_amount_outside_numeric_18_2_is_quarantined(catalog):
    data = (FIXTURES / "debitos.json").read_bytes().replace(b'"apurado": 70', b'"apurado": 10000000000000000', 1)
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", data)
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and raised.value.path.endswith("/cbs/apurado")


def test_fraction_beyond_cents_fails_by_multiple_of(catalog):
    data = (FIXTURES / "debitos.json").read_bytes().replace(b'"apurado": 70', b'"apurado": 70.001', 1)
    with pytest.raises(FeedError):
        parse(catalog, "DEBITOS", data)


def test_amounts_are_exact_decimals(catalog):
    data = (FIXTURES / "creditos.json").read_bytes()
    fact = next(f for f in parse(catalog, "CREDITOS", data).facts if f.metric == "CREDITO_UTILIZADO"
                and f.document_key == "SINTETICA-NFE-CREDITO-0002")
    assert isinstance(fact.amount, Decimal) and str(fact.amount) == "884.51"


def test_pa_outside_local_range_is_quarantined(catalog):
    document = fixture("DEBITOS")
    document["apuracao"][0]["pa"] = "06/1999"
    assert rejected(catalog, "DEBITOS", document).path == "/apuracao/0/pa"


def test_update_after_generation_is_quarantined(catalog):
    document = fixture("DEBITOS")
    document["apuracao"][0]["debitos"][0]["atualizacao"] = "2026-08-20T00:00:00Z"
    assert rejected(catalog, "DEBITOS", document).path == "/apuracao/0/debitos/0/atualizacao"


def test_repeated_identity_in_file_is_quarantined(catalog):
    document = fixture("DEBITOS")
    document["apuracao"][0]["debitos"].append(copy.deepcopy(document["apuracao"][0]["debitos"][0]))
    assert rejected(catalog, "DEBITOS", document).code == "ARQUIVO_FATO_DUPLICADO"
    document = fixture("PAGAMENTOS")
    group = document["apuracao"][0]
    document["apuracao"].append(copy.deepcopy(group))
    assert rejected(catalog, "PAGAMENTOS", document).code == "ARQUIVO_FATO_DUPLICADO"


def test_ticket_and_scope_mismatch(catalog):
    data = (FIXTURES / "debitos.json").read_bytes()
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", data, tq="outro-tiquete")
    assert raised.value.code == "ARQUIVO_TICKET_DIVERGENTE"
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", data, base="99900002")
    assert raised.value.code == "ARQUIVO_ESCOPO_DIVERGENTE"


# ---- ni com 14 dígitos (lacuna observada em QAS; aceite aprovado para QAS e PRD, ADR 013) ----

NI_ORIGINAL = b'"ni": "99900001",'


def with_ni(feed: str, raw: bytes) -> bytes:
    data = (FIXTURES / f"{NAMES[feed]}.json").read_bytes()
    assert data.count(NI_ORIGINAL) == 1
    return data.replace(NI_ORIGINAL, b'"ni": ' + raw + b",", 1)


@pytest.mark.parametrize("feed", list(SCHEMA_FILES))
def test_ni_with_14_digits_of_the_consulted_root_is_normalized_in_memory(catalog, feed):
    expected = parse(catalog, feed, (FIXTURES / f"{NAMES[feed]}.json").read_bytes())
    data = with_ni(feed, b'"99900001000191"')
    batch = parse(catalog, feed, data)
    # O bruto é o que veio da Receita: hash e tamanho são dos bytes recebidos, não do documento normalizado.
    assert batch.sha256 == hashlib.sha256(data).hexdigest() and batch.raw_bytes == len(data)
    assert batch.schema_version == expected.schema_version
    assert batch.facts == expected.facts and batch.record_count == expected.record_count


@pytest.mark.parametrize("feed", list(SCHEMA_FILES))
def test_ni_with_14_digits_of_another_root_is_scope_divergence(catalog, feed):
    with pytest.raises(FeedError) as raised:
        parse(catalog, feed, with_ni(feed, b'"99900002000191"'))
    assert raised.value.code == "ARQUIVO_ESCOPO_DIVERGENTE"
    assert raised.value.path == "/ni" and raised.value.quarantine


def test_ni_with_8_digits_of_another_root_stays_scope_divergence(catalog):
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", with_ni("DEBITOS", b'"99900002"'))
    assert (raised.value.code, raised.value.path) == ("ARQUIVO_ESCOPO_DIVERGENTE", "/ni")


@pytest.mark.parametrize("raw", [
    b'"999000010"', b'"9990000100"', b'"99900001000"', b'"999000010001"', b'"9990000100019"',  # 9..13
    b'"999000010001910"',  # 15
    b'"99.900.001/0001-91"', b'"99900001/000191"', b'" 99900001000191"', b'"99900001000191 "',
    b'"99900001 000191"', b'"99900001000191\\n"',
    b"99900001000191", b"99900001",  # número JSON
    "\"9990000100019١\"".encode(), "\"٩٩٩٠٠٠٠١000191\"".encode(),
    "\"99900001０００１９１\"".encode(),  # dígitos Unicode
    b'null', b'""',
])
def test_ni_other_shapes_stay_refused(catalog, raw):
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", with_ni("DEBITOS", raw))
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    assert raised.value.path == "/ni" and raised.value.quarantine


def test_ni_consumidor_is_not_normalized(catalog):
    document = fixture("DEBITOS")
    document["niConsumidor"] = "999000010001"  # 12 dígitos continua inválido
    assert rejected(catalog, "DEBITOS", document).code == "ARQUIVO_SCHEMA_INCOMPATIVEL"


def test_bom_duplicate_key_truncation_and_nan(catalog):
    data = (FIXTURES / "debitos.json").read_bytes()
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", b"\xef\xbb\xbf" + data)
    assert raised.value.code == "ARQUIVO_CODIFICACAO_INVALIDA"
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", data.replace(b'"ni": "99900001",', b'"ni": "99900001", "ni": "99900001",', 1))
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", data[: len(data) // 2])
    assert raised.value.code == "ARQUIVO_TRUNCADO" and raised.value.retryable
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", data.replace(b'"apurado": 70', b'"apurado": NaN', 1))
    assert raised.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    with pytest.raises(FeedError) as raised:
        parse(catalog, "DEBITOS", b"\xff" + data)
    assert raised.value.code == "ARQUIVO_CODIFICACAO_INVALIDA"


def test_fact_limit_is_local_and_quarantines(catalog):
    document = fixture("PAGAMENTOS")
    composicao = document["apuracao"][0]["pagamentos"][1]["composicao"]
    template = composicao[0]
    composicao[:] = [{**template, "sequencial": index} for index in range(1, MAX_FACTS // 4 + 2)]
    assert rejected(catalog, "PAGAMENTOS", document).code == "ARQUIVO_LOTE_ACIMA_DO_LIMITE"


def test_error_path_never_echoes_unsafe_keys(catalog):
    document = fixture("DEBITOS")
    document["apuracao"] = {"chave/maliciosa~": []}
    error = rejected(catalog, "DEBITOS", document)
    assert error.path is not None and "maliciosa" not in error.path
    assert len(error.path) <= 256


def test_no_remote_reference_is_ever_fetched(catalog, monkeypatch):
    import socket

    def blocked(*args, **kwargs):
        raise AssertionError("rede bloqueada")

    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    assert parse(catalog, "CREDITOS", (FIXTURES / "creditos.json").read_bytes()).facts
