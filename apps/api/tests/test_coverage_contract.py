"""SPEC 02C · contrato FastAPI → persistência para fatos versionados e declaração de cobertura.

Somente dados sintéticos; transporte HTTP substituído por httpx.MockTransport.
"""
import asyncio
import json
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest
from pydantic import ValidationError

from cbs.batches import BatchItemIn, CoverageDeclarationIn, SourceBatchIn
from cbs.coverage import CoverageEvidence, Declaration
from cbs.persistence import Conflict, NotFound, Persistence

REQUEST_ID = "00000000-0000-4000-8000-000000000001"
BATCH_ID = "00000000-0000-4000-8000-0000000000aa"
TOKEN = "local-demo-test-token-0000000000"
GENERATED = datetime(2026, 12, 4, 10, tzinfo=UTC)


def fact(**overrides):
    data = {"ordinal": 1, "key": "0000123", "amount": Decimal("80.10"), "pa": "2026-11", "metric": "DEBITO_APURADO",
            "originAt": GENERATED, "originSource": "GERADO_EM"}
    data.update(overrides)
    return data


def coverage(**overrides):
    data = {"state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "rulesVersion": "cobertura-02c.1",
            "baselineRef": None, "reviewer": None, "basedOnSeq": None}
    data.update(overrides)
    return data


def batch(items=None, cover="default", **overrides):
    data = {
        "requestId": REQUEST_ID, "environment": "demo", "baseCnpj": "99900001", "origin": "RFB_DEBITOS",
        "sha256": "ab" * 32, "schemaVersion": "sint2.0123456789ab", "generatedAt": GENERATED, "recordCount": 1,
        "items": [fact()] if items is None else items,
    }
    if cover is not None:
        data["coverage"] = coverage() if cover == "default" else cover
    data.update(overrides)
    return SourceBatchIn(**data)


class Recorder:
    def __init__(self, status=200, payload=None):
        self.status = status
        self.payload = payload if payload is not None else {}
        self.requests: list[httpx.Request] = []

    def __call__(self, request):
        self.requests.append(request)
        return httpx.Response(self.status, json=self.payload)

    def store(self):
        return Persistence("http://persistence.test", TOKEN, transport=httpx.MockTransport(self))


def test_fact_batch_serializes_fields_and_declaration():
    payload = batch().payload()
    assert payload["items"] == [{"ordinal": 1, "key": "0000123", "amount": "80.10", "pa": "2026-11",
                                 "metric": "DEBITO_APURADO", "originAt": "2026-12-04T10:00:00Z",
                                 "originSource": "GERADO_EM"}]
    assert payload["coverage"] == coverage()


def test_legacy_batch_without_facts_and_without_declaration_keeps_02b_shape():
    legacy = SourceBatchIn(
        requestId=REQUEST_ID, environment="demo", baseCnpj="99900001", origin="RFB_DEBITOS", sha256="ab" * 32,
        schemaVersion="1", generatedAt=GENERATED, recordCount=1,
        items=[BatchItemIn(ordinal=1, key="k", amount=None)],
    )
    payload = legacy.payload()
    assert "coverage" not in payload and payload["items"] == [{"ordinal": 1, "key": "k", "amount": None}]


def test_empty_sint2_file_carries_declaration_without_items():
    payload = batch(items=[], recordCount=0).payload()
    assert payload["items"] == [] and payload["coverage"]["state"] == "INDETERMINADA"


@pytest.mark.parametrize("change", [
    {"pa": None}, {"metric": None}, {"originAt": None}, {"originSource": None},
    {"pa": "2026-13"}, {"pa": "26-11"}, {"metric": "debito"}, {"metric": "X" * 33},
    {"originAt": datetime(2026, 12, 4, 10)}, {"originSource": "CLIENTE"}, {"amount": None},
])
def test_fact_fields_are_all_or_none_and_strict(change):
    with pytest.raises(ValidationError):
        BatchItemIn(**fact(**change))


def test_facts_require_declaration():
    with pytest.raises(ValidationError):
        batch(cover=None)


def test_mixed_fact_and_legacy_items_are_rejected():
    with pytest.raises(ValidationError):
        batch(items=[fact(), {"ordinal": 2, "key": "k2", "amount": None}], recordCount=2)


def test_metric_must_belong_to_the_origin_feed():
    with pytest.raises(ValidationError):
        batch(items=[fact(metric="CREDITO_SALDO")])


def test_duplicate_fact_key_in_batch_is_rejected_locally():
    with pytest.raises(ValidationError, match="DUPLICATE_FACT_KEY"):
        batch(items=[fact(), fact(ordinal=2, amount=Decimal("1.00"))], recordCount=2)


@pytest.mark.parametrize("change", [
    {"state": "COMPLETA"}, {"state": "COMPLETA", "baselineRef": "baseline-1"},
    {"state": "OUTRA"}, {"reasons": []}, {"reasons": ["minusculo"]}, {"reasons": ["A", "A"]},
    {"basedOnSeq": 0}, {"rulesVersion": "regra com espaço"}, {"baselineRef": "../fora"},
])
def test_declaration_is_strict(change):
    with pytest.raises(ValidationError):
        CoverageDeclarationIn(**coverage(**change))


def test_complete_declaration_requires_baseline_and_reviewer():
    declared = CoverageDeclarationIn(**coverage(state="COMPLETA", reasons=["BASELINE_REVISADO"],
                                                baselineRef="baseline-sint-01", reviewer="revisor-sintetico"))
    assert declared.state == "COMPLETA"


def declaration_payload():
    return {"seq": 3, "state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "batchId": BATCH_ID,
            "baselineRef": None, "reviewer": None, "validFrom": "2026-12-04T10:00:00.000Z", "validTo": None,
            "rulesVersion": "cobertura-02c.1"}


def test_current_coverage_reads_open_declaration():
    recorder = Recorder(payload={"declaration": declaration_payload()})
    declared = asyncio.run(recorder.store().current_coverage("demo", "99900001", "DEBITOS"))
    assert isinstance(declared, Declaration) and declared.seq == 3
    request = recorder.requests[0]
    assert request.method == "GET" and request.url.path == "/internal/v1/coverage/current"
    assert dict(request.url.params) == {"environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS"}
    assert request.headers["authorization"] == f"Bearer {TOKEN}"


def test_current_coverage_none_when_no_declaration():
    assert asyncio.run(Recorder(payload={"declaration": None}).store().current_coverage(
        "demo", "99900001", "DEBITOS")) is None


def evidence_payload():
    return {"environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS", "pa": "2026-11",
            "metric": "DEBITO_APURADO", "cutoff": "2026-12-04T10:00:00.000Z", "asOf": "2026-12-04T10:00:00.000Z",
            "batches": [], "declaration": None, "gaps": [], "versions": [], "truncated": False,
            "sap": {"promoted": 0, "lots": [], "truncated": False}}


def test_coverage_evidence_sends_scope_and_cutoff():
    recorder = Recorder(payload=evidence_payload())
    cut = datetime(2026, 12, 4, 9, 30, tzinfo=UTC)
    result = asyncio.run(recorder.store().coverage_evidence("demo", "99900001", "2026-11", "DEBITO_APURADO", cut))
    assert isinstance(result, dict)
    CoverageEvidence.model_validate(result)
    request = recorder.requests[0]
    assert request.url.path == "/internal/v1/coverage/evidence"
    assert dict(request.url.params) == {"environment": "demo", "baseCnpj": "99900001", "pa": "2026-11",
                                        "metric": "DEBITO_APURADO", "cutoff": "2026-12-04T09:30:00Z"}
    asyncio.run(recorder.store().coverage_evidence("demo", "99900001", "2026-11", "DEBITO_APURADO"))
    assert "cutoff" not in dict(recorder.requests[1].url.params)


def test_coverage_evidence_maps_errors():
    with pytest.raises(NotFound):
        asyncio.run(Recorder(404, {"code": "SCOPE_NOT_FOUND"}).store().coverage_evidence(
            "demo", "99900001", "2026-11", "DEBITO_APURADO"))
    with pytest.raises(Conflict) as raised:
        asyncio.run(Recorder(409, {"code": "CUTOFF_IN_FUTURE"}).store().coverage_evidence(
            "demo", "99900001", "2026-11", "DEBITO_APURADO"))
    assert raised.value.code == "CUTOFF_IN_FUTURE"


def test_registration_body_is_sent_with_declaration_and_lease():
    from cbs.jobs import JobLease

    recorder = Recorder(201, {"id": BATCH_ID, "environment": "demo", "baseCnpj": "99900001", "origin": "RFB_DEBITOS",
                              "sha256": "ab" * 32, "version": 1, "created": True, "itemCount": 1})
    lease = JobLease(jobId="00000000-0000-4000-8000-0000000000cc", owner="worker-sintetico", version=4)
    asyncio.run(recorder.store().register_source_batch(batch(), lease))
    sent = json.loads(recorder.requests[0].content)
    assert sent["coverage"] == coverage() and sent["lease"]["version"] == 4
