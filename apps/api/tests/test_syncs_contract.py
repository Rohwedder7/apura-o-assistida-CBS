"""Contrato FastAPI → serviço de persistência para a sincronização (SPEC 02A).

Somente dados sintéticos. O transporte HTTP é httpx.MockTransport; nenhum PostgreSQL ou Receita é acessado.
"""
import asyncio
import json
from datetime import UTC, datetime
from uuid import UUID

import httpx
import pytest
from pydantic import ValidationError

from cbs.jobs import JobLease
from cbs.persistence import Conflict, NotFound, Persistence, QuotaExhausted
from cbs.syncs import SyncCreateIn, TransitionIn

JOB_ID = "00000000-0000-4000-8000-0000000000cc"
REQUEST_ID = "00000000-0000-4000-8000-0000000000dd"
TOKEN = "local-demo-test-token-0000000000"
LEASE = JobLease(jobId=UUID(JOB_ID), owner="worker-sintetico-1", version=3)


def view(**overrides):
    row = {
        "requestId": REQUEST_ID, "jobId": JOB_ID, "environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS",
        "state": "PENDENTE", "ticket": "tq-sintetico-1", "etaSeconds": None, "errorCode": None,
        "remoteOpenedAt": "2026-12-04T13:00:00.000Z", "elapsedSeconds": 12, "nextAttemptAt": "2026-12-04T13:00:30.000Z",
        "updatedAt": "2026-12-04T13:00:00.000Z",
        "job": {"state": "QUEUED", "attempts": 0, "maxAttempts": 64, "version": 3, "step": "AGUARDA_SITUACAO",
                "errorCode": None, "retryable": None, "correlationId": "corr-1"},
    }
    row.update(overrides)
    return row


def store(handler) -> tuple[Persistence, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return Persistence("http://persistencia.invalid", TOKEN, transport=httpx.MockTransport(recording)), seen


def run(coroutine):
    return asyncio.run(coroutine)


def create_in(**overrides) -> SyncCreateIn:
    data = {"environment": "demo", "credentialRef": "cred-sintetica-01", "baseCnpj": "99900001", "feed": "DEBITOS",
            "idempotencyKey": "chave-sintetica-1", "correlationId": "corr-sintetico-1"}
    data.update(overrides)
    return SyncCreateIn(**data)


def test_create_sync_posts_exact_body_and_correlation_header():
    registration = {"requestId": REQUEST_ID, "jobId": JOB_ID, "state": "SOLICITADA", "created": True}
    persistence, seen = store(lambda _r: httpx.Response(201, json=registration))
    result = run(persistence.create_sync(create_in(), correlation_id="corr-sintetico-1"))
    assert result.jobId == JOB_ID and result.created is True
    [request] = seen
    assert request.method == "POST" and request.url.path == "/internal/v1/syncs"
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert request.headers["x-correlation-id"] == "corr-sintetico-1"
    assert json.loads(request.content) == {
        "environment": "demo", "credentialRef": "cred-sintetica-01", "baseCnpj": "99900001", "feed": "DEBITOS",
        "idempotencyKey": "chave-sintetica-1", "correlationId": "corr-sintetico-1",
    }


def test_invalid_correlation_is_not_forwarded():
    persistence, seen = store(lambda _r: httpx.Response(200, json=view()))
    run(persistence.get_sync(JOB_ID, "demo", "99900001", correlation_id="com espaço"))
    assert "x-correlation-id" not in seen[0].headers


def test_quota_exhausted_on_create_carries_next_eligible_at():
    body = {"code": "QUOTA_EXHAUSTED", "correlationId": "corr-1", "nextEligibleAt": "2026-12-05T03:00:00.000Z"}
    persistence, _ = store(lambda _r: httpx.Response(429, json=body))
    with pytest.raises(QuotaExhausted) as raised:
        run(persistence.create_sync(create_in()))
    assert raised.value.code == "QUOTA_EXHAUSTED"
    assert raised.value.next_eligible_at == datetime(2026, 12, 5, 3, 0, tzinfo=UTC)


def test_create_conflict_is_conflict():
    persistence, _ = store(lambda _r: httpx.Response(409, json={"code": "IDEMPOTENCY_CONFLICT", "correlationId": "c"}))
    with pytest.raises(Conflict) as raised:
        run(persistence.create_sync(create_in()))
    assert raised.value.code == "IDEMPOTENCY_CONFLICT" and not isinstance(raised.value, QuotaExhausted)


def test_get_sync_uses_scope_and_parses_view():
    persistence, seen = store(lambda _r: httpx.Response(200, json=view()))
    result = run(persistence.get_sync(JOB_ID, "demo", "99900001"))
    assert result.state == "PENDENTE" and result.job.maxAttempts == 64 and result.etaSeconds is None
    assert seen[0].url.path == f"/internal/v1/syncs/{JOB_ID}"
    assert dict(seen[0].url.params) == {"environment": "demo", "baseCnpj": "99900001"}


def test_get_sync_not_found():
    persistence, _ = store(lambda _r: httpx.Response(404, json={"code": "NOT_FOUND", "correlationId": "c"}))
    with pytest.raises(NotFound):
        run(persistence.get_sync(JOB_ID, "demo", "99900001"))


def test_open_intent_sends_only_lease():
    persistence, seen = store(lambda _r: httpx.Response(200, json={"slot": 1, "bucketDate": "2026-12-04"}))
    assert run(persistence.open_intent(LEASE)).slot == 1
    assert seen[0].url.path == f"/internal/v1/syncs/{JOB_ID}/open-intent"
    assert json.loads(seen[0].content) == {"leaseOwner": "worker-sintetico-1", "version": 3}


@pytest.mark.parametrize("code", ["LEASE_LOST", "OPEN_NOT_ALLOWED"])
def test_open_intent_conflicts(code):
    persistence, _ = store(lambda _r: httpx.Response(409, json={"code": code, "correlationId": "c"}))
    with pytest.raises(Conflict) as raised:
        run(persistence.open_intent(LEASE))
    assert raised.value.code == code and not isinstance(raised.value, QuotaExhausted)


def test_open_intent_quota_exhausted_is_409_with_next_eligible():
    body = {"code": "QUOTA_EXHAUSTED", "correlationId": "c", "nextEligibleAt": "2026-12-05T03:00:00.000Z"}
    persistence, _ = store(lambda _r: httpx.Response(409, json=body))
    with pytest.raises(QuotaExhausted) as raised:
        run(persistence.open_intent(LEASE))
    assert raised.value.next_eligible_at == datetime(2026, 12, 5, 3, 0, tzinfo=UTC)


def test_transition_sends_lease_and_outcome_fields_only():
    persistence, seen = store(lambda _r: httpx.Response(200, json=view()))
    run(persistence.transition_sync(LEASE, TransitionIn(outcome="OPENED", ticket="tq-1", etaSeconds=-1, delaySeconds=30)))
    assert seen[0].url.path == f"/internal/v1/syncs/{JOB_ID}/transition"
    assert json.loads(seen[0].content) == {
        "leaseOwner": "worker-sintetico-1", "version": 3, "outcome": "OPENED", "ticket": "tq-1", "etaSeconds": -1,
        "delaySeconds": 30,
    }


def test_quota_view():
    body = {"bucketDate": "2026-12-04", "tz": "America/Sao_Paulo", "limit": 2, "used": 1,
            "byOutcome": {"RESERVED": 0, "ACCEPTED": 1, "UNCERTAIN": 0, "REJECTED": 0},
            "suspendedUntil": None, "nextEligibleAt": None}
    persistence, seen = store(lambda _r: httpx.Response(200, json=body))
    assert run(persistence.sync_quota("demo", "cred-sintetica-01", "DEBITOS")).used == 1
    assert seen[0].url.path == "/internal/v1/quota"
    assert dict(seen[0].url.params) == {"environment": "demo", "credentialRef": "cred-sintetica-01", "feed": "DEBITOS"}


@pytest.mark.parametrize("data", [
    {"outcome": "OPENED", "ticket": "tq-1", "etaSeconds": 1.5, "delaySeconds": 30},
    {"outcome": "OPENED", "ticket": "tq com espaço", "etaSeconds": 1, "delaySeconds": 30},
    {"outcome": "OUTRO"},
    {"outcome": "OPEN_REJECTED", "errorCode": "texto livre"},
    {"outcome": "ABERTURA_INCERTA", "corpo": "x"},
])
def test_transition_model_is_strict(data):
    with pytest.raises(ValidationError):
        TransitionIn(**data)


@pytest.mark.parametrize("override", [
    {"credentialRef": "com espaço"}, {"baseCnpj": "1234567"}, {"feed": "OUTRO"}, {"idempotencyKey": "a b"},
    {"extra": "x"},
])
def test_create_model_is_strict(override):
    with pytest.raises(ValidationError):
        create_in(**override)
