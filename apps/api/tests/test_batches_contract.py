"""Contrato FastAPI → serviço de persistência para lotes oficiais e evidência SAP (SPEC 01A).

Somente dados sintéticos. O transporte HTTP é substituído por httpx.MockTransport.
"""
import asyncio
import json
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest
from pydantic import ValidationError

from cbs.batches import BatchItemIn, SapImportIn, SourceBatchIn
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError

REQUEST_ID = "00000000-0000-4000-8000-000000000001"
BATCH_ID = "00000000-0000-4000-8000-0000000000aa"
SHA = "ab" * 32
TOKEN = "local-demo-test-token-0000000000"


def batch(**overrides):
    data = {
        "requestId": REQUEST_ID, "environment": "demo", "baseCnpj": "00123456", "origin": "RFB_DEBITOS",
        "sha256": SHA, "schemaVersion": "1", "generatedAt": datetime(2026, 11, 30, 12, tzinfo=UTC),
        "recordCount": 1, "items": [{"ordinal": 1, "key": "0000123", "amount": Decimal("80.1")}],
    }
    data.update(overrides)
    return SourceBatchIn(**data)


class Recorder:
    def __init__(self, status=200, payload=None):
        self.status = status
        self.payload = payload if payload is not None else {}
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(self.status, json=self.payload)

    def store(self) -> Persistence:
        return Persistence("http://persistence.test", TOKEN, transport=httpx.MockTransport(self))


# ---- N10: entrada inválida nunca chega ao serviço ----

@pytest.mark.parametrize("amount", [80.1, 80, True, "80.105", Decimal("80.105"), "1,50", "abc", "1e3", "NaN",
                                    Decimal("Infinity"), "12345678901234567.00"])
def test_amount_rejects_float_int_and_more_than_two_places(amount):
    with pytest.raises(ValidationError):
        BatchItemIn(ordinal=1, key="k", amount=amount)


@pytest.mark.parametrize("key", [123, 1.5, None, "", "x" * 129])
def test_key_must_be_text(key):
    with pytest.raises(ValidationError):
        BatchItemIn(ordinal=1, key=key, amount=None)


@pytest.mark.parametrize("base_cnpj", ["0012345", "001234567", "00123a56", 123456, "00.123.45"])
def test_base_cnpj_is_eight_char_text(base_cnpj):
    with pytest.raises(ValidationError):
        batch(baseCnpj=base_cnpj)


@pytest.mark.parametrize("override", [
    {"sha256": SHA.upper()}, {"sha256": "ab"}, {"origin": "DEBITOS"}, {"environment": "local"},
    {"rawRef": "https://storage.example/a?sig=1"}, {"rawRef": "../x"}, {"extra": 1}, {"recordCount": "1"},
    {"items": [{"ordinal": 1, "key": "a", "amount": None}] * 2},
    {"items": [{"ordinal": i + 1, "key": "a", "amount": None} for i in range(20_001)]},
])
def test_batch_rejects_invalid_shape(override):
    with pytest.raises(ValidationError):
        batch(**override)


def test_sap_import_rejects_invalid_layout_and_hash():
    for override in ({"layoutVersion": "a/b"}, {"sha256": SHA.upper()}, {"baseCnpj": 123}):
        data = {"environment": "demo", "baseCnpj": "00123456", "layoutVersion": "saidas-v1", "sha256": SHA}
        data.update(override)
        with pytest.raises(ValidationError):
            SapImportIn(**data)


# ---- P11: caminho, método e corpo ----

def test_register_source_batch_sends_decimal_as_two_place_string():
    recorder = Recorder(201, {"id": BATCH_ID, "environment": "demo", "baseCnpj": "00123456", "origin": "RFB_DEBITOS",
                              "sha256": SHA, "version": 1, "created": True, "itemCount": 2})
    body = batch(items=[
        {"ordinal": 1, "key": "0000123", "amount": Decimal("80.1")},
        {"ordinal": 2, "key": "007", "amount": "-0.10"},
        {"ordinal": 3, "key": "nulo", "amount": None},
    ])
    result = asyncio.run(recorder.store().register_source_batch(body))
    sent, = recorder.requests
    assert sent.method == "POST"
    assert sent.url.path == "/internal/v1/source-batches"
    assert sent.headers["authorization"] == f"Bearer {TOKEN}"
    payload = json.loads(sent.content)
    assert payload["items"] == [
        {"ordinal": 1, "key": "0000123", "amount": "80.10"},
        {"ordinal": 2, "key": "007", "amount": "-0.10"},
        {"ordinal": 3, "key": "nulo", "amount": None},
    ]
    assert payload["baseCnpj"] == "00123456"
    assert payload["requestId"] == REQUEST_ID
    assert payload["generatedAt"].startswith("2026-11-30T12:00:00")
    assert "rawRef" not in payload and "rawBytes" not in payload
    assert result.id == BATCH_ID and result.version == 1 and result.created is True


def test_list_and_get_source_batches_send_full_scope():
    recorder = Recorder(200, {"batches": [], "nextAfterVersion": None})
    store = recorder.store()
    asyncio.run(store.list_source_batches("demo", "00123456", "RFB_DEBITOS", limit=10, after_version=2))
    sent, = recorder.requests
    assert sent.method == "GET"
    assert sent.url.path == "/internal/v1/source-batches"
    assert dict(sent.url.params) == {
        "environment": "demo", "baseCnpj": "00123456", "origin": "RFB_DEBITOS", "limit": "10", "afterVersion": "2",
    }
    recorder.payload = {
        "id": BATCH_ID, "requestId": REQUEST_ID, "environment": "demo", "baseCnpj": "00123456", "origin": "RFB_DEBITOS",
        "sha256": SHA, "version": 1, "schemaVersion": "1", "generatedAt": "2026-11-30T12:00:00.000Z",
        "capturedAt": "2026-12-04T10:00:00.000Z", "recordCount": 1, "rawRef": None, "rawBytes": None, "itemCount": 1,
    }
    found = asyncio.run(store.get_source_batch(BATCH_ID, "demo", "00123456"))
    assert found.baseCnpj == "00123456" and found.itemCount == 1
    assert recorder.requests[-1].url.path == f"/internal/v1/source-batches/{BATCH_ID}"
    assert dict(recorder.requests[-1].url.params) == {"environment": "demo", "baseCnpj": "00123456"}


def test_list_batch_items_returns_decimal_and_text_key():
    recorder = Recorder(200, {"items": [{"ordinal": 1, "key": "0000123", "amount": "1234.56"},
                                        {"ordinal": 2, "key": "007", "amount": None}], "nextAfterOrdinal": None})
    page = asyncio.run(recorder.store().list_batch_items(BATCH_ID, "demo", "00123456", after_ordinal=0))
    assert recorder.requests[0].url.path == f"/internal/v1/source-batches/{BATCH_ID}/items"
    assert page.items[0].key == "0000123"
    assert page.items[0].amount == Decimal("1234.56")
    assert str(page.items[0].amount) == "1234.56"
    assert page.items[1].amount is None
    assert page.nextAfterOrdinal is None


def test_sap_import_contract():
    recorder = Recorder(201, {"id": BATCH_ID, "environment": "demo", "baseCnpj": "00123456", "layoutVersion": "saidas-v1",
                              "sha256": SHA, "version": 1, "rawRef": None, "rawBytes": None,
                              "capturedAt": "2026-12-04T10:00:00.000Z", "created": True})
    store = recorder.store()
    result = asyncio.run(store.register_sap_import(SapImportIn(
        environment="demo", baseCnpj="00123456", layoutVersion="saidas-v1", sha256=SHA,
    )))
    sent, = recorder.requests
    assert (sent.method, sent.url.path) == ("POST", "/internal/v1/sap-imports")
    assert json.loads(sent.content) == {"environment": "demo", "baseCnpj": "00123456", "layoutVersion": "saidas-v1",
                                        "sha256": SHA}
    assert result.created is True
    recorder.status, recorder.payload = 200, {"imports": [], "nextAfterVersion": None}
    asyncio.run(store.list_sap_imports("demo", "00123456", "saidas-v1"))
    assert dict(recorder.requests[-1].url.params) == {
        "environment": "demo", "baseCnpj": "00123456", "layoutVersion": "saidas-v1", "limit": "50", "afterVersion": "0",
    }


# ---- N11: erros do serviço ----

def test_conflict_and_not_found_are_typed():
    with pytest.raises(Conflict) as conflict:
        asyncio.run(Recorder(409, {"code": "SCOPE_MISMATCH"}).store().register_source_batch(batch()))
    assert conflict.value.code == "SCOPE_MISMATCH"
    with pytest.raises(NotFound):
        asyncio.run(Recorder(404, {"code": "REQUEST_NOT_FOUND"}).store().register_source_batch(batch()))
    with pytest.raises(NotFound):
        asyncio.run(Recorder(404, {"code": "NOT_FOUND"}).store().get_source_batch(BATCH_ID, "demo", "00123456"))


@pytest.mark.parametrize("status", [400, 401, 500])
def test_other_errors_are_persistence_errors(status):
    with pytest.raises(PersistenceError) as error:
        asyncio.run(Recorder(status, {"code": "X"}).store().register_source_batch(batch()))
    assert not isinstance(error.value, (Conflict, NotFound))


def test_missing_configuration_fails_before_network(monkeypatch):
    monkeypatch.delenv("CBS_PERSISTENCE_URL", raising=False)
    monkeypatch.delenv("CBS_PERSISTENCE_TOKEN", raising=False)
    recorder = Recorder()
    store = Persistence(transport=httpx.MockTransport(recorder))
    with pytest.raises(PersistenceError):
        asyncio.run(store.register_source_batch(batch()))
    assert recorder.requests == []


# ---- SPEC 02D-3 · forma oficial do fato (ADR 013, D8) ----

FACT = {"pa": "2026-06", "metric": "DEBITO_APURADO", "originAt": datetime(2026, 8, 13, tzinfo=UTC),
        "originSource": "ATUALIZADO_EM"}
DOC = {"origem": 0, "documento": 55, "documentKey": "SINTETICA-NFE-0001", "sourcePointer": "/apuracao/0/debitos/0/cbs/apurado",
       "valueSource": "INFORMADO", "attributes": {"emissao": "2026-06-03T04:53:58Z", "registro": "2026-08-13T21:19:16Z"}}
FIN = {"tipo": 1, "numeroDarf": "99900000000000001", "sequencial": 1, "perspective": "CONTRIBUINTE",
       "sourcePointer": "/apuracao/0/pagamentos/0/composicao/0/total", "valueSource": "INFORMADO",
       "attributes": {"vencimento": "2026-09-20T00:00:00Z"}}
COVERAGE = {"state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "rulesVersion": "cobertura-02c.1",
            "baselineRef": None, "reviewer": None, "basedOnSeq": None}


def official(origin="RFB_DEBITOS", **item):
    return batch(origin=origin, coverage=COVERAGE, items=[{"ordinal": 1, "amount": "70.00", **item}])


def test_official_document_fact_is_accepted_and_serialized():
    body = official(key="of1:0:55:SINTETICA-NFE-0001", **FACT, **DOC).payload()
    [item] = body["items"]
    assert item["origem"] == 0 and item["documentKey"] == "SINTETICA-NFE-0001" and "tipo" not in item
    assert item["attributes"]["emissao"] == "2026-06-03T04:53:58Z"


def test_official_financial_fact_is_accepted():
    fact = {**FACT, "metric": "PAGAMENTO_TOTAL", "originSource": "GERADO_EM"}
    body = official("RFB_PAGAMENTOS", key="of1:1:99900000000000001:1", **fact, **FIN).payload()
    assert body["items"][0]["numeroDarf"] == "99900000000000001"


def test_legacy_payload_is_unchanged():
    body = batch().payload()
    assert set(body["items"][0]) == {"ordinal", "key", "amount"}


@pytest.mark.parametrize("change", [
    {"key": "of1:20:55:SINTETICA-NFE-0001"},          # itemKey incoerente
    {"documentKey": None},                             # forma incompleta
    {"tipo": 1},                                       # forma mista
    {"origem": 99},                                    # fora do dicionário
    {"valueSource": "OMITIDO_ZERO"},                   # omitido com valor
    {"attributes": {"campoLivre": "x"}},               # attributes fechado
    {"sourcePointer": "apuracao/0"},
])
def test_incoherent_official_fact_is_refused(change):
    item = {"key": "of1:0:55:SINTETICA-NFE-0001", **FACT, **DOC, **change}
    with pytest.raises(ValidationError):
        official(**{k: v for k, v in item.items() if v is not None})


def test_official_fields_without_fact_fields_are_refused():
    with pytest.raises(ValidationError):
        BatchItemIn(ordinal=1, key="of1:0:55:SINTETICA-NFE-0001", amount=Decimal("1.00"), **DOC)


def test_financial_fact_in_document_feed_or_wrong_perspective_is_refused():
    fact = {**FACT, "metric": "PAGAMENTO_TOTAL", "originSource": "GERADO_EM"}
    with pytest.raises(ValidationError):
        official("RFB_RECOLHIMENTOS", key="of1:1:99900000000000001:1", **{**fact, "metric": "RECOLHIMENTO_TOTAL"}, **FIN)
    with pytest.raises(ValidationError):
        official("RFB_PAGAMENTOS", key="of1:1:99900000000000001:1", **fact, **{**FIN, "valueSource": "OMITIDO_ZERO"})


def test_key_of_100_chars_fits_of1_identity():
    key = "K" * 100
    body = official(key=f"of1:0:55:{key}", **FACT, **{**DOC, "documentKey": key}).payload()
    assert len(body["items"][0]["key"]) == 109


# ---- SPEC 02G · domínio da tabela 5.1 (páginas 1.5): a fronteira aceita a união de antigos e novos ----

@pytest.mark.parametrize("origem, documento", [
    (56, 98), (23, 83), (33, 55),          # valores novos da tabela 1.5
    (21, 64), (55, 94), (54, 97),          # valores retirados: fatos já gravados continuam válidos
])
def test_02g_official_fact_accepts_union_of_old_and_new_domain(origem, documento):
    body = official(key=f"of1:{origem}:{documento}:SINTETICA-NFE-0001", **FACT,
                    **{**DOC, "origem": origem, "documento": documento}).payload()
    assert (body["items"][0]["origem"], body["items"][0]["documento"]) == (origem, documento)


@pytest.mark.parametrize("origem, documento", [(57, 55), (35, 55), (0, 99), (0, 84)])
def test_02g_official_fact_outside_union_is_refused(origem, documento):
    with pytest.raises(ValidationError):
        official(key=f"of1:{origem}:{documento}:SINTETICA-NFE-0001", **FACT,
                 **{**DOC, "origem": origem, "documento": documento})
