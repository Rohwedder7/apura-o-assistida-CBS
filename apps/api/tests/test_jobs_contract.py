"""Contrato FastAPI → serviço de persistência para a fila de jobs (SPEC 01B).

Somente dados sintéticos. O transporte HTTP é substituído por httpx.MockTransport; nenhum PostgreSQL é acessado.
"""
import asyncio
import hashlib
import json
import logging
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError

from cbs.batches import SourceBatchIn
from cbs.jobs import (
    ERROR_MESSAGES,
    CanonicalError,
    ClaimedJob,
    JobEnqueueIn,
    JobLease,
    canonical_json,
    job_payload_hash,
    public_error,
)
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError

JOB_ID = "00000000-0000-4000-8000-0000000000bb"
REQUEST_ID = "00000000-0000-4000-8000-000000000001"
TOKEN = "local-demo-test-token-0000000000"
MARKER = "MARCADOR-SINTETICO-01B"
VECTORS = json.loads(
    (Path(__file__).resolve().parents[2] / "persistence" / "test" / "fixtures" / "canonical-vectors.json")
    .read_text(encoding="utf-8")
)


def job_row(**overrides):
    row = {
        "id": JOB_ID, "kind": "SYNC_FEED", "environment": "demo", "baseCnpj": "00123456",
        "idempotencyKey": "job-sintetico-1", "payloadHash": "ab" * 32, "state": "QUEUED", "version": 0,
        "attempts": 0, "maxAttempts": 5, "nextAttemptAt": "2026-12-04T10:00:00.000Z", "leaseOwner": None,
        "leaseUntil": None, "step": None, "stagingSha256": None, "result": None, "errorCode": None,
        "retryable": None, "finishedAt": None, "correlationId": "corr-sintetico-1", "syncRequestId": None,
        "createdAt": "2026-12-04T10:00:00.000Z", "updatedAt": "2026-12-04T10:00:00.000Z",
    }
    row.update(overrides)
    return row


def enqueue_in(**overrides):
    data = {
        "kind": "SYNC_FEED", "environment": "demo", "baseCnpj": "00123456", "idempotencyKey": "job-sintetico-1",
        "payload": {"feed": "DEBITOS", "window": {"start": "2026-11-01", "end": "2026-11-30"}},
    }
    data.update(overrides)
    return JobEnqueueIn(**data)


class Recorder:
    def __init__(self, status=200, payload=None):
        self.status = status
        self.payload = payload
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.status == 204:
            return httpx.Response(204)
        return httpx.Response(self.status, json=self.payload if self.payload is not None else {})

    def store(self) -> Persistence:
        return Persistence("http://persistence.test", TOKEN, transport=httpx.MockTransport(self))

    def sent(self, index=-1):
        request = self.requests[index]
        return request.method, request.url.path, json.loads(request.content) if request.content else None


# ---- JSON canônico: vetor compartilhado com o TypeScript ----

@pytest.mark.parametrize("vector", VECTORS["valid"], ids=lambda vector: vector["name"])
def test_canonical_vector_matches_typescript(vector):
    canonical = canonical_json(json.loads(vector["json"]))
    assert canonical == vector["canonical"]
    assert hashlib.sha256(canonical.encode("utf-8")).hexdigest() == vector["sha256"]


@pytest.mark.parametrize("vector", VECTORS["invalid"], ids=lambda vector: vector["name"])
def test_canonical_vector_rejections_match_typescript(vector):
    with pytest.raises(CanonicalError):
        canonical_json(json.loads(vector["json"]))


@pytest.mark.parametrize("value", [1.0, float("nan"), float("inf"), Decimal("1.5"), Decimal(1), {1: "a"},
                                   (1, 2), {"a": object()}, b"x"])
def test_canonical_rejects_non_json_types_including_any_float(value):
    with pytest.raises(CanonicalError):
        canonical_json(value)


def test_job_hash_matches_envelope_vector():
    vector = next(v for v in VECTORS["valid"] if v["name"] == "envelope de job com syncRequestId")
    envelope = json.loads(vector["json"])
    assert job_payload_hash(envelope["payload"], envelope["syncRequestId"]) == vector["sha256"]
    without = next(v for v in VECTORS["valid"] if v["name"] == "envelope de job sem syncRequestId")
    assert job_payload_hash(json.loads(without["json"])["payload"], None) == without["sha256"]


# ---- Entrada inválida nunca chega ao serviço ----

@pytest.mark.parametrize("override", [
    {"payload": {"valor": 80.1}}, {"payload": {"valor": Decimal("80.10")}}, {"payload": [1]}, {"payload": "x"},
    {"payload": {"n": 2**53}}, {"kind": "OUTRO"}, {"environment": "local"}, {"baseCnpj": 123456},
    {"baseCnpj": "0012345"}, {"idempotencyKey": ""}, {"idempotencyKey": "x" * 129}, {"idempotencyKey": "com espaço"},
    {"syncRequestId": "nao-uuid"}, {"correlationId": "com espaço"}, {"extra": 1},
    {"payload": {"pad": "x" * (64 * 1024 + 1)}},
])
def test_enqueue_rejects_invalid_shape(override):
    with pytest.raises(ValidationError):
        enqueue_in(**override)


@pytest.mark.parametrize("override", [{"owner": ""}, {"owner": "a b"}, {"version": "1"}, {"version": -1},
                                      {"jobId": "x"}])
def test_lease_rejects_invalid_shape(override):
    data = {"jobId": JOB_ID, "owner": "worker-1", "version": 1}
    data.update(override)
    with pytest.raises(ValidationError):
        JobLease(**data)


def test_fail_job_rejects_free_text_error_code_before_network():
    recorder = Recorder(200, job_row())
    lease = JobLease(jobId=JOB_ID, owner="worker-1", version=1)
    for code in ["falha com texto", "x", MARKER.lower()]:
        with pytest.raises(ValidationError):
            asyncio.run(recorder.store().fail_job(lease, code, retryable=True))
    assert recorder.requests == []


# ---- Caminho, método e corpo ----

def test_enqueue_job_sends_payload_without_float_and_returns_registration():
    recorder = Recorder(201, {**job_row(), "created": True})
    result = asyncio.run(recorder.store().enqueue_job(enqueue_in(syncRequestId=REQUEST_ID, correlationId="corr-1")))
    method, path, body = recorder.sent()
    assert (method, path) == ("POST", "/internal/v1/jobs")
    assert recorder.requests[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert body == {
        "kind": "SYNC_FEED", "environment": "demo", "baseCnpj": "00123456", "idempotencyKey": "job-sintetico-1",
        "payload": {"feed": "DEBITOS", "window": {"start": "2026-11-01", "end": "2026-11-30"}},
        "syncRequestId": REQUEST_ID, "correlationId": "corr-1",
    }
    assert result.created is True and result.id == JOB_ID and result.baseCnpj == "00123456"
    assert not hasattr(result, "payload")


def test_enqueue_without_optional_fields_omits_them():
    recorder = Recorder(200, {**job_row(), "created": False})
    asyncio.run(recorder.store().enqueue_job(enqueue_in()))
    assert "syncRequestId" not in recorder.sent()[2] and "correlationId" not in recorder.sent()[2]


def test_get_job_sends_full_scope():
    recorder = Recorder(200, job_row(state="RUNNING", leaseOwner="worker-1", leaseUntil="2026-12-04T10:01:00.000Z",
                                     version=1, attempts=1))
    job = asyncio.run(recorder.store().get_job(JOB_ID, "demo", "00123456"))
    request = recorder.requests[0]
    assert (request.method, request.url.path) == ("GET", f"/internal/v1/jobs/{JOB_ID}")
    assert dict(request.url.params) == {"environment": "demo", "baseCnpj": "00123456"}
    assert job.state == "RUNNING" and job.version == 1


def test_claim_returns_lease_or_none_on_204():
    claimed_row = {**job_row(state="RUNNING", leaseOwner="worker-1", leaseUntil="2026-12-04T10:01:00.000Z", version=1,
                             attempts=1), "payload": {"feed": "DEBITOS"}, "checkpoint": None}
    recorder = Recorder(200, claimed_row)
    store = recorder.store()
    claimed = asyncio.run(store.claim_job("worker-1", ["SYNC_FEED"], lease_seconds=120, environment="demo",
                                          base_cnpj="00123456"))
    assert isinstance(claimed, ClaimedJob)
    assert recorder.sent() == ("POST", "/internal/v1/jobs/claim", {
        "workerId": "worker-1", "kinds": ["SYNC_FEED"], "leaseSeconds": 120, "environment": "demo",
        "baseCnpj": "00123456",
    })
    assert claimed.lease() == JobLease(jobId=JOB_ID, owner="worker-1", version=1)
    assert claimed.payload == {"feed": "DEBITOS"}

    recorder.status = 204
    assert asyncio.run(store.claim_job("worker-1", ["SYNC_FEED"])) is None
    assert recorder.sent()[2] == {"workerId": "worker-1", "kinds": ["SYNC_FEED"], "leaseSeconds": 60}


def test_lease_operations_send_lease_in_body():
    lease = JobLease(jobId=JOB_ID, owner="worker-1", version=2)
    recorder = Recorder(200, job_row(state="RUNNING", leaseOwner="worker-1", leaseUntil="2026-12-04T10:01:00.000Z",
                                     version=2, attempts=2))
    store = recorder.store()
    asyncio.run(store.heartbeat_job(lease, lease_seconds=300))
    assert recorder.sent() == ("POST", f"/internal/v1/jobs/{JOB_ID}/heartbeat",
                               {"leaseOwner": "worker-1", "version": 2, "leaseSeconds": 300})
    asyncio.run(store.checkpoint_job(lease, "STAGED", checkpoint={"parte": 1}, staging_sha256="cd" * 32))
    assert recorder.sent() == ("POST", f"/internal/v1/jobs/{JOB_ID}/checkpoint", {
        "leaseOwner": "worker-1", "version": 2, "step": "STAGED", "checkpoint": {"parte": 1}, "stagingSha256": "cd" * 32,
    })
    asyncio.run(store.checkpoint_job(lease, "VALIDATED"))
    assert recorder.sent()[2] == {"leaseOwner": "worker-1", "version": 2, "step": "VALIDATED"}
    asyncio.run(store.complete_job(lease, result={"linhas": 3}))
    assert recorder.sent() == ("POST", f"/internal/v1/jobs/{JOB_ID}/complete",
                               {"leaseOwner": "worker-1", "version": 2, "result": {"linhas": 3}})
    asyncio.run(store.fail_job(lease, "RFB_TIMEOUT", retryable=True))
    assert recorder.sent() == ("POST", f"/internal/v1/jobs/{JOB_ID}/fail",
                               {"leaseOwner": "worker-1", "version": 2, "errorCode": "RFB_TIMEOUT", "retryable": True})
    with pytest.raises(ValidationError):
        asyncio.run(store.checkpoint_job(lease, "STAGED", checkpoint={"valor": 1.5}))


def test_register_source_batch_with_lease_sends_lease_and_keeps_01a_body():
    batch = SourceBatchIn(
        requestId=REQUEST_ID, environment="demo", baseCnpj="00123456", origin="RFB_DEBITOS", sha256="ab" * 32,
        schemaVersion="1", generatedAt=datetime(2026, 11, 30, 12, tzinfo=UTC), recordCount=0,
    )
    recorder = Recorder(201, {"id": JOB_ID, "environment": "demo", "baseCnpj": "00123456", "origin": "RFB_DEBITOS",
                              "sha256": "ab" * 32, "version": 1, "created": True, "itemCount": 0})
    store = recorder.store()
    asyncio.run(store.register_source_batch(batch))
    plain = recorder.sent()[2]
    assert "lease" not in plain
    asyncio.run(store.register_source_batch(batch, lease=JobLease(jobId=JOB_ID, owner="worker-2", version=2)))
    leased = recorder.sent()[2]
    assert leased == {**plain, "lease": {"jobId": JOB_ID, "owner": "worker-2", "version": 2}}


# ---- Erros tipados, catálogo e log saneado ----

def test_conflicts_and_not_found_are_typed_with_correlation():
    lease = JobLease(jobId=JOB_ID, owner="worker-1", version=1)
    with pytest.raises(Conflict) as conflict:
        asyncio.run(Recorder(409, {"code": "LEASE_LOST", "correlationId": "corr-9"}).store().complete_job(lease))
    assert conflict.value.code == "LEASE_LOST"
    assert conflict.value.correlation_id == "corr-9"
    with pytest.raises(Conflict) as idem:
        asyncio.run(Recorder(409, {"code": "IDEMPOTENCY_CONFLICT", "correlationId": "c"}).store().enqueue_job(enqueue_in()))
    assert idem.value.code == "IDEMPOTENCY_CONFLICT"
    with pytest.raises(NotFound):
        asyncio.run(Recorder(404, {"code": "NOT_FOUND", "correlationId": "c"}).store().get_job(JOB_ID, "demo", "00123456"))


@pytest.mark.parametrize("status", [400, 401, 413, 500])
def test_other_job_errors_are_persistence_errors(status):
    with pytest.raises(PersistenceError) as error:
        asyncio.run(Recorder(status, {"code": "X"}).store().enqueue_job(enqueue_in()))
    assert not isinstance(error.value, (Conflict, NotFound))


def test_public_error_catalog_is_portuguese_and_never_echoes_unknown_codes():
    for code in ["IDEMPOTENCY_CONFLICT", "LEASE_LOST", "SCOPE_MISMATCH", "REQUEST_NOT_FOUND", "REQUEST_HAS_JOB",
                 "REQUEST_HAS_BATCH", "JOB_ABANDONED", "NOT_FOUND", "INVALID", "TOO_LARGE", "INTERNAL"]:
        assert ERROR_MESSAGES[code]
        error = public_error(code, "corr-1")
        assert error.code == code and error.correlationId == "corr-1" and error.message == ERROR_MESSAGES[code]
    unknown = public_error(f"{MARKER} texto", f"{MARKER} id")
    assert unknown.code == "INTERNAL"
    assert MARKER not in unknown.model_dump_json()
    assert public_error("LEASE_LOST", None).correlationId is None


def test_job_failure_log_is_sanitized(caplog):
    caplog.set_level(logging.INFO, logger="cbs.jobs")
    recorder = Recorder(409, {"code": "IDEMPOTENCY_CONFLICT", "correlationId": "corr-log-1"})
    with pytest.raises(Conflict):
        asyncio.run(recorder.store().enqueue_job(enqueue_in(payload={"segredo": MARKER},
                                                            idempotencyKey=f"{MARKER}-chave")))
    text = caplog.text
    assert "IDEMPOTENCY_CONFLICT" in text and "corr-log-1" in text and "enqueue" in text
    assert MARKER not in text
    assert TOKEN not in text
