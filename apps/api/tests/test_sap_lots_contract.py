"""SPEC 03B · AT-04 · contrato FastAPI → persistência da promoção e dos lotes SAP.

Transporte httpx.MockTransport; somente dados sintéticos.
"""
import asyncio
import json

import httpx
import pytest
from pydantic import ValidationError

from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError
from cbs.sap_drafts import SapControls, SapControlTotal, SapCoverageIn, SapPromotionIn

DRAFT = "00000000-0000-4000-8000-0000000000d1"
LOT = "00000000-0000-4000-8000-0000000000e1"
TOKEN = "local-demo-test-token-0000000000"


def promotion(**overrides):
    data = {
        "environment": "demo", "baseCnpj": "00123456", "idempotencyKey": "chave-sintetica-1", "stagingSha256": "a" * 64,
        "baseVersion": None, "mode": "SUBSTITUI",
        "controls": SapControls(rows=2, totals=[SapControlTotal(pa="2027-01", metric="DEBITO_APURADO",
                                                                amount="1612.46", rows=2)]),
        "coverage": SapCoverageIn(competencias=["2027-01"], branches="TODAS"),
    }
    data.update(overrides)
    return SapPromotionIn(**data)


def lot(**overrides):
    data = {
        "id": LOT, "environment": "demo", "baseCnpj": "00123456", "layoutVersion": "sap-sint-1", "version": 1,
        "sha256": "b" * 64, "rawBytes": 10, "draftId": DRAFT, "previousId": None, "optionsSha256": "c" * 64,
        "stagingSha256": "a" * 64, "mode": "SUBSTITUI", "promotedAt": "2027-02-01T12:00:00.001Z", "factCount": 2,
        "repeatedKeys": 0, "controls": {"rows": 2, "totals": [
            {"pa": "2027-01", "metric": "DEBITO_APURADO", "amount": "1612.46", "rows": 2}]},
        "coverage": {"competencias": ["2027-01"], "branches": "TODAS", "verified": False},
    }
    data.update(overrides)
    return data


class Recorder:
    def __init__(self, status=200, payload=None):
        self.status, self.payload, self.requests = status, payload if payload is not None else {}, []

    def __call__(self, request):
        self.requests.append(request)
        return httpx.Response(self.status, json=self.payload)

    def store(self):
        return Persistence("http://persistence.test", TOKEN, transport=httpx.MockTransport(self))


def test_promote_sends_strict_body_with_null_base_and_correlation():
    recorder = Recorder(201, {**lot(), "created": True})
    result = asyncio.run(recorder.store().promote_sap_draft(DRAFT, promotion(correlationId="corr-1"),
                                                            correlation_id="corr-1"))
    assert result.created is True and result.version == 1 and result.coverage.verified is False
    request = recorder.requests[0]
    assert request.method == "POST" and request.url.path == f"/internal/v1/sap-drafts/{DRAFT}/promote"
    assert request.headers["x-correlation-id"] == "corr-1"
    body = json.loads(request.content)
    assert body == {"environment": "demo", "baseCnpj": "00123456", "idempotencyKey": "chave-sintetica-1",
                    "stagingSha256": "a" * 64, "baseVersion": None, "mode": "SUBSTITUI",
                    "controls": {"rows": 2, "totals": [
                        {"pa": "2027-01", "metric": "DEBITO_APURADO", "amount": "1612.46", "rows": 2}]},
                    "coverage": {"competencias": ["2027-01"], "branches": "TODAS"}, "correlationId": "corr-1"}


def test_promote_omits_absent_correlation_but_keeps_base_version():
    recorder = Recorder(200, {**lot(version=2, previousId=LOT), "created": False})
    asyncio.run(recorder.store().promote_sap_draft(DRAFT, promotion(baseVersion=1)))
    body = json.loads(recorder.requests[0].content)
    assert body["baseVersion"] == 1 and "correlationId" not in body


@pytest.mark.parametrize("status,payload,error", [
    (404, {"code": "NOT_FOUND"}, NotFound), (409, {"code": "BASE_STALE"}, Conflict), (400, {"code": "INVALID"},
                                                                                       PersistenceError),
    (500, {}, PersistenceError),
])
def test_promote_maps_errors(status, payload, error):
    with pytest.raises(error) as raised:
        asyncio.run(Recorder(status, payload).store().promote_sap_draft(DRAFT, promotion()))
    if error is Conflict:
        assert raised.value.code == "BASE_STALE"


def test_lot_reads_send_scope_and_paging():
    recorder = Recorder(200, {"items": [lot()], "currentVersion": 1, "nextAfterVersion": None})
    page = asyncio.run(recorder.store().list_sap_lots("demo", "00123456", "sap-sint-1", pa="2027-01", after_version=0,
                                                      limit=10))
    assert page.currentVersion == 1 and page.items[0].id == LOT
    assert recorder.requests[0].url.path == "/internal/v1/sap-lots"
    assert dict(recorder.requests[0].url.params) == {"environment": "demo", "baseCnpj": "00123456",
                                                     "layoutVersion": "sap-sint-1", "afterVersion": "0",
                                                     "limit": "10", "pa": "2027-01"}
    facts = Recorder(200, {"items": [{"ordinal": 1, "sheet": None, "line": 2, "cnpjBase": "00123456", "pa": "2027-01",
                                      "documentKey": "K", "metric": "DEBITO_APURADO", "amount": "1.00"}],
                           "nextAfter": None})
    asyncio.run(facts.store().list_sap_lot_facts(LOT, "demo", "00123456", after_ordinal=5, limit=7))
    assert facts.requests[0].url.path == f"/internal/v1/sap-lots/{LOT}/facts"
    assert dict(facts.requests[0].url.params) == {"environment": "demo", "baseCnpj": "00123456", "afterOrdinal": "5",
                                                  "limit": "7"}


def test_lot_out_rejects_verified_coverage():
    recorder = Recorder(200, lot(coverage={"competencias": ["2027-01"], "branches": "TODAS", "verified": True}))
    with pytest.raises(ValidationError):
        asyncio.run(recorder.store().get_sap_lot(LOT, "demo", "00123456"))


def test_promotion_model_is_strict():
    with pytest.raises(ValidationError):
        promotion(mode="MESCLA")
    with pytest.raises(ValidationError):
        promotion(idempotencyKey="com espaco")
