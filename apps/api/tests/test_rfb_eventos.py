"""SPEC 06F-3 (ADR 018 D6) · eventos da Receita, correlationId por contexto e log JSON com lista permitida.

Somente dados sintéticos. Persistência, cofre e Receita são falsos em memória (stub sintético da harness).
"""
import asyncio
import json
import logging
import re
import uuid
from pathlib import Path

import httpx
import pytest
import test_rfb_credenciais_api as credenciais
from test_rfb_config import ReceitaStub, create, make_worker
from test_rfb_credenciais_api import CLIENT_ID, envelope, operator_client, put_credential

from cbs import observability
from cbs.jobs import ClaimedJob, log_job_failure
from cbs.observability import current_correlation, log_event, reset_correlation, set_correlation
from cbs.persistence import Persistence, PersistenceError
from cbs.rfb import RfbConfigUnavailable
from cbs.worker import SyncWorker

# Fixtures reaproveitadas da API de credenciais (persistência e cofre falsos em memória).
bao, store, admin, company = credenciais.bao, credenciais.store, credenciais.admin, credenciais.company

URL = "/api/v1/rfb/eventos"
ISCAS = ("99900001", "isca-segredo-06f3", "https://api.receitafederal.gov.br/x", "tq-isca-06f3")
MIGRATED = ("worker.py", "jobs.py", "rfb.py", "rfb_credenciais.py", "rfb_configuracao.py", "rfb_eventos.py")
CBS_DIR = Path(__file__).resolve().parents[1] / "cbs"


def run(coroutine):
    return asyncio.run(coroutine)


def evento(**extra):
    base = {
        "id": 7, "ocorridoEm": "2026-12-16T12:00:00Z", "correlationId": "corr-evt-1", "origem": "worker",
        "tipo": "CONSULTA_ESTADO", "ambiente": "homologacao", "versaoConfig": 2,
        "jobId": "00000000-0000-4000-8000-000000000001", "empresaId": None, "atorId": None, "codigo": "OPENED",
        "resultado": "SUCESSO", "duracaoMs": None,
    }
    return {**base, **extra}


@pytest.fixture
def events(store):
    calls = []
    page = {"items": [evento()], "next": None}

    async def rfb_events(filters, before, limit):
        calls.append({"filters": filters, "before": before, "limit": limit, "correlation": current_correlation()})
        if page.get("down"):
            raise PersistenceError("fora")
        return page

    store.rfb_events = rfb_events
    return calls, page


# ---- GET /api/v1/rfb/eventos ----

def test_admin_reads_events_operator_403_anonymous_401(admin, events):
    calls, _page = events
    response = admin.call("GET", URL)
    assert response.status_code == 200, response.text
    # SPEC 06G: item sem httpStatus/motivo (persistência anterior) sai com os dois nulos.
    assert response.json() == {"itens": [{**evento(), "httpStatus": None, "motivo": None}], "proximo": None}
    assert calls[-1]["limit"] == 20 and calls[-1]["before"] is None
    operator = operator_client(admin)
    envelope(operator.call("GET", URL), 403, "FORBIDDEN")
    from test_auth_companies import Client
    anonymous = Client().call("GET", URL)
    assert anonymous.status_code == 401
    assert len(calls) == 1, "403/401 não chegam à persistência"


def test_filters_cursor_and_limit_reach_persistence(admin, events):
    calls, page = events
    job, company_id = str(uuid.uuid4()), str(uuid.uuid4())
    page["next"] = 5
    response = admin.call("GET", f"{URL}?ambiente=producao&tipo=JOB_FALHOU&resultado=FALHA&jobId={job}"
                                 f"&correlationId=corr-x.1&empresaId={company_id}&antes=9&limite=50")
    assert response.status_code == 200, response.text
    assert response.json()["proximo"] == 5
    assert calls[-1] == {"filters": {"environment": "producao", "tipo": "JOB_FALHOU", "resultado": "FALHA",
                                     "jobId": job, "correlationId": "corr-x.1", "empresaId": company_id},
                         "before": 9, "limit": 50, "correlation": calls[-1]["correlation"]}


@pytest.mark.parametrize("query", ["limite=0", "limite=51", "ambiente=demo", "tipo=OUTRO", "resultado=OK",
                                   "jobId=x", "empresaId=1", "antes=0", "correlationId=a%20b"])
def test_invalid_filter_is_422_invalid_without_persistence(admin, events, query):
    calls, _page = events
    envelope(admin.call("GET", f"{URL}?{query}"), 422, "INVALID")
    assert calls == []


def test_invalid_items_are_dropped_and_never_echoed(admin, events):
    page = events[1]
    page["items"] = [
        evento(id=9),
        evento(id=8, codigo=f"texto {ISCAS[1]}"),
        evento(id=7, tipo="OUTRO"),
        evento(id=6, extra=ISCAS[0]),
        evento(id=5, ambiente="demo"),
        evento(id=4, ocorridoEm="2026-12-16T12:00:00"),
        evento(id=3, duracaoMs=-1),
        "lixo",
        evento(id=2, correlationId=ISCAS[2]),
    ]
    page["next"] = "1"
    response = admin.call("GET", URL)
    assert response.status_code == 200
    assert [item["id"] for item in response.json()["itens"]] == [9]
    assert response.json()["proximo"] is None
    for isca in ISCAS:
        assert isca not in response.text


def test_persistence_down_is_503_and_reading_never_writes(admin, events, store):
    page = events[1]
    page["down"] = True
    envelope(admin.call("GET", URL), 503, "SERVICE_UNAVAILABLE")
    page["down"] = False
    page["items"] = {"não": "lista"}
    envelope(admin.call("GET", URL), 503, "SERVICE_UNAVAILABLE")
    assert store.enqueued == {} and not any(call.startswith(("reserve", "activate", "revoke")) for call in store.calls)


def test_request_correlation_reaches_the_persistence_call(admin, events):
    calls, _page = events
    response = admin.call("GET", URL, headers={"X-Correlation-Id": "corr-api-06f3"})
    assert response.headers["X-Correlation-Id"] == "corr-api-06f3"
    assert calls[-1]["correlation"] == "corr-api-06f3"


# ---- atorId: sempre do servidor ----

def test_actor_comes_from_the_admin_session_never_from_the_body(admin, store, company):
    me = admin.call("GET", "/api/auth/me").json()["id"]
    sent = []
    enqueue, create_sync = store.enqueue_job, store.create_sync

    async def spy_enqueue(job):
        sent.append(job.payload())
        return await enqueue(job)

    async def spy_sync(body, correlation_id=None):
        sent.append(body.payload())
        return await create_sync(body, correlation_id)

    store.enqueue_job, store.create_sync = spy_enqueue, spy_sync
    assert put_credential(admin, company).status_code == 200
    teste = admin.call("POST", f"/api/v1/rfb/empresas/{company}/teste-conexao",
                       json={"confirmacaoRaiz": "11222333", "versaoConfiguracao": 1},
                       headers={"Idempotency-Key": "teste-ator-1"})
    assert teste.status_code == 202, teste.text
    consulta = admin.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333", "versaoConfiguracao": 1},
        headers={"Idempotency-Key": "sync-ator-0"})
    assert consulta.status_code == 202, consulta.text
    assert [body["actorUserId"] for body in sent] == [me, me]
    forged = admin.call("POST", f"/api/v1/rfb/empresas/{company}/teste-conexao",
                        json={"confirmacaoRaiz": "11222333", "versaoConfiguracao": 1,
                              "actorUserId": str(uuid.uuid4())}, headers={"Idempotency-Key": "teste-ator-2"})
    envelope(forged, 422, "INVALID")
    forged_sync = admin.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333", "versaoConfiguracao": 1,
        "actorUserId": str(uuid.uuid4())}, headers={"Idempotency-Key": "sync-ator-1"})
    envelope(forged_sync, 422, "INVALID")
    assert admin.call("DELETE", f"/api/v1/rfb/empresas/{company}/credenciais/homologacao").status_code == 204
    assert store.revoked_by == [me]


def test_actor_is_outside_the_payload_hash():
    from cbs.jobs import JobEnqueueIn, job_payload_hash

    with_actor = JobEnqueueIn(kind="RFB_TOKEN_TEST", environment="homologacao", baseCnpj="99900001",
                              idempotencyKey="k", payload={"credentialRef": "r"}, actorUserId=str(uuid.uuid4()))
    assert with_actor.payload()["payload"] == {"credentialRef": "r"}
    assert job_payload_hash(with_actor.payload_, None) == job_payload_hash({"credentialRef": "r"}, None)


def test_no_public_route_accepts_the_internal_models_as_body():
    """JobEnqueueIn e SyncCreateIn (que carregam actorUserId) nunca são corpo de rota do navegador."""
    from cbs.jobs import JobEnqueueIn
    from cbs.main import app
    from cbs.syncs import SyncCreateIn

    for route in app.routes:
        body = getattr(getattr(route, "body_field", None), "type_", None)
        assert body not in (JobEnqueueIn, SyncCreateIn), getattr(route, "path", route)


# ---- correlationId: contexto → persistência ----

def test_persistence_uses_the_context_correlation_when_none_is_given():
    seen = []

    def handler(request):
        seen.append(request.headers.get("X-Correlation-Id"))
        return httpx.Response(200, json={"items": [], "next": None})

    store = Persistence("http://persistence.invalid", "token-sintetico", transport=httpx.MockTransport(handler))

    async def scenario():
        await store.rfb_events({}, None, 20)
        token = set_correlation("corr-ctx-1")
        try:
            await store.rfb_events({}, None, 20)
            await store._call("GET", "/rfb-events", correlation_id="corr-explicito")
        finally:
            reset_correlation(token)
        await store.rfb_events({}, None, 20)
        bad = set_correlation(f"x {ISCAS[1]}")
        try:
            await store.rfb_events({}, None, 20)
        finally:
            reset_correlation(bad)

    run(scenario())
    assert seen == [None, "corr-ctx-1", "corr-explicito", None, None]


class _Real:
    """Resolvedor por job que nunca consegue a configuração: o worker falha o job sem HTTP à Receita."""

    async def for_job(self, environment, version):
        raise RfbConfigUnavailable("indisponível")


class _Store:
    def __init__(self, correlation):
        self.correlation = correlation
        self.seen = []
        self.given = False

    async def claim_job(self, worker_id, kinds, lease_seconds=60, environment=None, base_cnpj=None):
        self.seen.append(("claim", current_correlation()))
        if self.given:
            return None
        self.given = True
        return ClaimedJob.model_validate({
            "id": "00000000-0000-4000-8000-000000000009", "kind": "SYNC_FEED", "environment": environment,
            "baseCnpj": "99900001", "idempotencyKey": "k", "payloadHash": "0" * 64, "state": "RUNNING",
            "version": 1, "attempts": 1, "maxAttempts": 64, "nextAttemptAt": "2026-12-16T12:00:00Z",
            "leaseOwner": "w-1", "leaseUntil": "2026-12-16T12:01:00Z", "step": None, "stagingSha256": None,
            "result": None, "errorCode": None, "retryable": None, "finishedAt": None,
            "correlationId": self.correlation, "syncRequestId": None, "createdAt": "2026-12-16T12:00:00Z",
            "updatedAt": "2026-12-16T12:00:00Z", "payload": {}, "checkpoint": None, "configVersion": None,
        })

    async def fail_job(self, lease, error_code, retryable, **http):
        self.seen.append(("fail", current_correlation()))


def test_worker_sets_the_job_correlation_after_claim_and_resets_it():
    store = _Store("corr-job-06f3")
    worker = SyncWorker(store, None, "w-1", real=_Real())
    outer = set_correlation("corr-de-fora")
    try:
        assert run(worker.run_once()) == "config_indisponivel"
        assert current_correlation() == "corr-de-fora", "o contexto volta ao anterior"
    finally:
        reset_correlation(outer)
    # O claim roda no contexto de quem chamou; do claim em diante, o do job.
    assert store.seen == [("claim", "corr-de-fora"), ("fail", "corr-job-06f3")]


# ---- log JSON com lista permitida ----

def test_log_event_keeps_only_allowed_keys_with_valid_values(caplog):
    caplog.set_level(logging.INFO, logger="cbs.teste")
    logger = logging.getLogger("cbs.teste")
    token = set_correlation("corr-log-ctx")
    try:
        log_event(logger, logging.INFO, "rfb_teste", action="ok", code="RFB_429", job=str(uuid.uuid4()),
                  ambiente="producao", versao=3, feed="DEBITOS", change="AMBIENTE", tipo="RuntimeError",
                  lote=str(uuid.uuid4()), operation="claim", raiz=ISCAS[0], url=ISCAS[2], mensagem=ISCAS[1])
        log_event(logger, logging.INFO, "rfb_teste", action=f"x {ISCAS[1]}", code=ISCAS[0], ambiente="qualquer",
                  versao=True, feed=ISCAS[0], job=ISCAS[3], correlationId=ISCAS[2])
        log_event(logger, logging.INFO, f"Evento {ISCAS[1]}", action="ok")
    finally:
        reset_correlation(token)
    lines = [json.loads(record.getMessage()) for record in caplog.records]
    assert len(lines) == 2
    assert set(lines[0]) == {"event", "action", "code", "job", "ambiente", "versao", "feed", "change", "tipo", "lote",
                             "operation", "correlationId"}
    assert lines[0]["correlationId"] == "corr-log-ctx"
    assert lines[1] == {"event": "rfb_teste"}
    for isca in ISCAS:
        assert isca not in caplog.text


def test_log_event_never_raises(monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError(ISCAS[1])

    monkeypatch.setattr(logging.Logger, "log", boom)
    log_event(logging.getLogger("cbs.teste"), logging.INFO, "rfb_teste", action="ok")
    log_job_failure("enqueue", None, "CONFLICT", None)


def test_job_failure_log_is_json_with_allowlist(caplog):
    caplog.set_level(logging.INFO, logger="cbs.jobs")
    log_job_failure("enqueue", "00000000-0000-4000-8000-000000000001", f"texto {ISCAS[1]}", ISCAS[2])
    entry = json.loads(caplog.records[-1].getMessage())
    assert entry == {"event": "job_operation_failed", "operation": "enqueue",
                     "job": "00000000-0000-4000-8000-000000000001", "code": "UNKNOWN"}


@pytest.mark.parametrize("module", MIGRATED)
def test_migrated_modules_never_call_the_logger_directly(module):
    """Teste estático: módulos migrados só registram por `log_event` (lista permitida)."""
    source = (CBS_DIR / module).read_text(encoding="utf-8")
    direct = re.findall(r"\blogger\.(debug|info|warning|error|exception|critical|log)\(", source)
    assert direct == [], f"{module} chama o logger direto: {direct}"
    assert "print(" not in source


def _full_flow(tmp_path, broken_log):
    """Fluxo real do worker (token, abertura, situação, link, objeto) contra o stub; devolve o que a Receita viu."""
    tmp_path.mkdir(parents=True, exist_ok=True)
    store, stub = __import__("sync_fakes").FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    create(store, key="log-1", version=1)
    actions = []
    original = observability.logging.Logger.log
    if broken_log:
        def boom(*_args, **_kwargs):
            raise RuntimeError("log fora")
        observability.logging.Logger.log = boom
    try:
        for _ in range(8):
            actions.append(run(worker.run_once()))
            store.advance(3600)
    finally:
        observability.logging.Logger.log = original
    return actions, (stub.token_posts, stub.open_posts, stub.status_gets, stub.link_gets, stub.object_gets,
                     list(stub.prefixes))


def test_same_receita_requests_with_and_without_log_failure(tmp_path):
    normal = _full_flow(tmp_path / "a", broken_log=False)
    broken = _full_flow(tmp_path / "b", broken_log=True)
    assert normal == broken
    assert normal[1][0] >= 1 and normal[1][1] == 1, "o fluxo chegou ao token e à abertura"


def test_worker_logs_are_json_without_root_ticket_or_reference(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    _full_flow(tmp_path, broken_log=False)
    lines = [record.getMessage() for record in caplog.records if record.name == "cbs.worker"]
    assert lines, "o worker registrou os passos"
    for line in lines:
        entry = json.loads(line)
        assert entry["event"] == "sync_worker"
        assert set(entry) <= {"event", *observability.ALLOWED_KEYS}
    text = "\n".join(lines)
    assert "99900001" not in text and CLIENT_ID not in text and "receitafederal" not in text

