"""SPEC 02A · API pública /api/v1/sincronizacoes e envelope de erro de /api/v1/. Somente dados sintéticos.

A persistência é um fake em memória (auth + máquina de estados da sincronização); nenhuma Receita é contactada: a API
nunca abre consulta, só registra a solicitação e lê o estado local.
"""
import re
import uuid

import pytest
from sync_fakes import FakeSyncStore
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth
from cbs.jobs import JobLease
from cbs.main import app
from cbs.persistence import get_persistence
from cbs.syncs import TransitionIn

MARKER = "MARCADOR-SINTETICO-02A"
UUID_RE = re.compile(r"^[0-9a-f-]{36}$")
ENVELOPE = {"code", "message", "correlationId", "retryable"}
URL = "/api/v1/sincronizacoes"


class ApiStore(AuthFakeStore, FakeSyncStore):
    pass


@pytest.fixture
def store():
    fake = ApiStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    from test_auth_companies import Client, register

    http = Client()
    assert register(http).status_code == 201
    return http


@pytest.fixture
def anonymous(store):
    from test_auth_companies import Client

    return Client()


def body(**overrides):
    data = {"environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS"}
    data.update(overrides)
    return data


def post(http, payload=None, key="chave-sintetica-1", headers=None):
    all_headers = {} if key is None else {"Idempotency-Key": key}
    all_headers.update(headers or {})
    # Bytes UTF-8: permite testar cabeçalhos não ASCII enviados por um cliente hostil.
    encoded = {name: value.encode("utf-8") for name, value in all_headers.items()}
    return http.call("POST", URL, json=body() if payload is None else payload, headers=encoded)


def assert_envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) - {"nextEligibleAt"} == ENVELOPE, data
    assert data["code"] == code
    assert isinstance(data["message"], str) and data["message"]
    assert response.headers["x-correlation-id"] == data["correlationId"]
    assert MARKER not in response.text
    return data


def test_post_registers_and_returns_202_with_job_id(client, store):
    response = post(client)
    assert response.status_code == 202, response.text
    data = response.json()
    assert set(data) == {"jobId", "situacao", "reused", "correlationId"}
    assert data["situacao"] == "SOLICITADA" and data["reused"] is False
    assert UUID_RE.match(data["jobId"])
    assert response.headers["x-correlation-id"] == data["correlationId"]
    request = store.requests[store.jobs[data["jobId"]]["syncRequestId"]]
    assert request["credentialRef"] == "cred-sintetica-01" and request["idempotencyKey"] == "chave-sintetica-1"
    assert data["correlationId"] in store.correlations
    assert "cred-sintetica-01" not in response.text


def test_identical_repetition_reuses_the_job(client):
    first = post(client).json()
    second = post(client)
    assert second.status_code == 202
    assert second.json()["jobId"] == first["jobId"] and second.json()["reused"] is True


def test_same_key_with_other_feed_is_conflict(client):
    post(client)
    assert_envelope(post(client, body(feed="CREDITOS")), 409, "IDEMPOTENCY_CONFLICT")


def test_correlation_id_is_echoed_when_valid_and_replaced_when_not(client):
    valid = post(client, headers={"X-Correlation-Id": "corr-sintetico-02a"})
    assert valid.json()["correlationId"] == "corr-sintetico-02a" == valid.headers["x-correlation-id"]
    replaced = post(client, key="outra-chave", headers={"X-Correlation-Id": f"com espaço {MARKER}"})
    assert replaced.json()["correlationId"] != f"com espaço {MARKER}"
    assert re.fullmatch(r"[A-Za-z0-9._:-]{1,64}", replaced.json()["correlationId"])
    assert MARKER not in replaced.text and MARKER not in replaced.headers["x-correlation-id"]


@pytest.mark.parametrize("payload", [
    body(extra=MARKER), body(credentialRef=MARKER), body(baseCnpj="1234567"), body(baseCnpj="simciclo"),
    body(baseCnpj=MARKER), body(feed="OUTRO"), body(feed=MARKER), {"environment": "demo", "feed": "DEBITOS"},
    body(baseCnpj=12345678), [], "texto",
])
def test_invalid_body_is_422_envelope_without_echo(client, store, payload):
    assert_envelope(post(client, payload), 422, "INVALID")
    assert store.requests == {}


@pytest.mark.parametrize("key", [None, "", "com espaço", "x" * 129, f"ç{MARKER}"])
def test_idempotency_key_is_required_and_bounded(client, store, key):
    assert_envelope(post(client, key=key), 422, "INVALID")
    assert store.requests == {}


@pytest.mark.parametrize("environment", ["homologacao", "producao"])
def test_only_demo_environment_is_supported(client, store, environment):
    data = assert_envelope(post(client, body(environment=environment)), 422, "AMBIENTE_NAO_SUPORTADO")
    assert data["retryable"] is False
    assert store.requests == {}


def test_without_session_is_401_envelope(anonymous, store):
    data = assert_envelope(post(anonymous), 401, "UNAUTHENTICATED")
    assert data["retryable"] is False
    assert_envelope(anonymous.call("GET", f"{URL}/{uuid.uuid4()}?environment=demo&baseCnpj=99900001"),
                    401, "UNAUTHENTICATED")
    assert store.requests == {}


def test_cross_origin_write_is_403_envelope(client, store):
    response = post(client, headers={"Origin": "http://evil.example"})
    assert_envelope(response, 403, "FORBIDDEN")
    assert store.requests == {}


def test_quota_exhausted_is_429_with_retry_after_and_next_eligible(client, store):
    store.daily_limit = 1
    assert post(client).status_code == 202
    response = post(client, body(baseCnpj="99900002"), key="outra-chave")
    data = assert_envelope(response, 429, "QUOTA_EXHAUSTED")
    assert data["retryable"] is True
    assert data["nextEligibleAt"].startswith(store.next_bucket_at().strftime("%Y-%m-%dT%H:%M:%S"))
    assert int(response.headers["retry-after"]) >= 1


def test_get_returns_local_state_without_touching_transport(client, store):
    job_id = post(client).json()["jobId"]
    before = dict(store.requests[store.jobs[job_id]["syncRequestId"]])
    response = client.call("GET", f"{URL}/{job_id}?environment=demo&baseCnpj=99900001",
                           headers={"X-Correlation-Id": "corr-get-1"})
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data) == {"jobId", "situacao", "terminal", "feed", "ticket", "etaSeconds", "etaKnown", "nextAttemptAt",
                         "updatedAt", "job", "error", "simulated", "correlationId"}
    assert data["jobId"] == job_id and data["situacao"] == "SOLICITADA" and data["terminal"] is False
    assert data["feed"] == "DEBITOS" and data["ticket"] is None
    assert data["etaSeconds"] is None and data["etaKnown"] is False
    assert data["job"] == {"state": "QUEUED", "attempts": 0}
    assert data["error"] is None and data["simulated"] is True
    assert data["correlationId"] == "corr-get-1" == response.headers["x-correlation-id"]
    assert store.claims == [], "GET nunca reclama job nem abre consulta"
    assert store.requests[store.jobs[job_id]["syncRequestId"]] == before


def test_get_after_uncertain_open_is_terminal_and_actionable(client, store):
    job_id = post(client).json()["jobId"]
    claimed = __import__("asyncio").run(store.claim_job("worker-sintetico", ["SYNC_FEED"]))
    lease = JobLease(jobId=uuid.UUID(job_id), owner=claimed.leaseOwner, version=claimed.version)
    __import__("asyncio").run(store.open_intent(lease))
    __import__("asyncio").run(store.transition_sync(lease, TransitionIn(outcome="ABERTURA_INCERTA")))
    data = client.call("GET", f"{URL}/{job_id}?environment=demo&baseCnpj=99900001").json()
    assert data["situacao"] == "ABERTURA_INCERTA" and data["terminal"] is True
    assert data["error"]["code"] == "ABERTURA_INCERTA" and data["error"]["retryable"] is False
    assert "Receita" in data["error"]["message"]
    assert data["job"]["state"] == "FAILED"


def test_get_with_eta_and_ticket(client, store):
    job_id = post(client).json()["jobId"]
    asyncio = __import__("asyncio")
    claimed = asyncio.run(store.claim_job("worker-sintetico", ["SYNC_FEED"]))
    lease = JobLease(jobId=uuid.UUID(job_id), owner=claimed.leaseOwner, version=claimed.version)
    asyncio.run(store.open_intent(lease))
    asyncio.run(store.transition_sync(lease, TransitionIn(outcome="OPENED", ticket="tq-sintetico-9", etaSeconds=90,
                                                          delaySeconds=30)))
    data = client.call("GET", f"{URL}/{job_id}?environment=demo&baseCnpj=99900001").json()
    assert data["situacao"] == "PENDENTE" and data["ticket"] == "tq-sintetico-9"
    assert data["etaSeconds"] == 90 and data["etaKnown"] is True and data["nextAttemptAt"]


def test_get_out_of_scope_is_404_and_missing_scope_is_422(client):
    job_id = post(client).json()["jobId"]
    assert_envelope(client.call("GET", f"{URL}/{job_id}?environment=demo&baseCnpj=SIMOUTRA"), 404, "NOT_FOUND")
    assert_envelope(client.call("GET", f"{URL}/{uuid.uuid4()}?environment=demo&baseCnpj=99900001"), 404, "NOT_FOUND")
    assert_envelope(client.call("GET", f"{URL}/{job_id}"), 422, "INVALID")
    assert_envelope(client.call("GET", f"{URL}/{job_id}?environment=demo"), 422, "INVALID")
    assert_envelope(client.call("GET", f"{URL}/nao-uuid?environment=demo&baseCnpj=99900001"), 422, "INVALID")
    assert_envelope(client.call("GET", f"{URL}/{job_id}?environment=homologacao&baseCnpj=99900001"),
                    422, "AMBIENTE_NAO_SUPORTADO")


def test_v1_router_errors_use_envelope(client):
    assert_envelope(client.call("PUT", URL, json={}), 405, "METHOD_NOT_ALLOWED")
    assert_envelope(client.call("GET", "/api/v1/nao-existe"), 404, "NOT_FOUND")


def test_persistence_outage_is_503_envelope_on_v1_and_detail_on_legacy(client, store):
    store.down = True

    async def down(*_args, **_kwargs):
        from cbs.persistence import PersistenceError

        raise PersistenceError("down")

    store.create_sync = down
    data = assert_envelope(post(client), 503, "SERVICE_UNAVAILABLE")
    assert data["retryable"] is True
    legacy = client.call("GET", "/api/auth/bootstrap")
    assert legacy.status_code == 503 and set(legacy.json()) == {"detail"}


def test_legacy_routes_keep_detail_format(client, anonymous):
    invalid = client.call("POST", "/api/companies", json={"cnpj": "11.222.333/0001-80", "legalName": "Outra"})
    assert invalid.status_code == 422 and set(invalid.json()) == {"detail", "fields"}
    assert "x-correlation-id" not in invalid.headers
    unauthenticated = anonymous.call("GET", "/api/auth/me")
    assert unauthenticated.status_code == 401 and set(unauthenticated.json()) == {"detail"}
    cross = client.call("POST", "/api/auth/login", json={"email": "a@b.co", "password": "x"},
                        headers={"Origin": "http://evil.example"})
    assert cross.status_code == 403 and set(cross.json()) == {"detail"}
    assert client.call("GET", "/api/nao-existe").json() == {"detail": "Not Found"}


# ---- SPEC 06E · defeito: o simulador gravava dados para a raiz de uma empresa cadastrada ----

def test_demo_refuses_root_of_registered_company(client, store):
    """Raiz de empresa cadastrada (fora das raízes sintéticas do simulador) nunca é simulada: o resultado seria
    gravado e exibido como se viesse da Receita. Nenhuma solicitação é criada."""
    created = client.call("POST", "/api/companies", json={"cnpj": "11222333000181", "legalName": "Empresa Sintética"})
    assert created.status_code == 201, created.text
    assert_envelope(post(client, body(baseCnpj="11222333")), 422, "RAIZ_DE_EMPRESA_CADASTRADA")
    assert store.requests == {}


def test_demo_keeps_working_for_synthetic_roots_even_if_registered(client, store):
    created = client.call("POST", "/api/companies", json={"cnpj": "99900001000150", "legalName": "Sintética demo"})
    assert created.status_code == 201, created.text
    assert post(client, body(baseCnpj="99900001")).status_code == 202


def test_demo_unregistered_root_still_simulates(client, store):
    assert post(client, body(baseCnpj="11222333")).status_code == 202
