"""SPEC 06D · API /api/v1/rfb (credencial no cofre, teste de conexão e consulta real). Somente dados sintéticos.

Persistência e cofre são falsos em memória; a API nunca chama a Receita (nenhum transporte da Receita existe aqui).
"""
import uuid
from datetime import UTC, datetime

import pytest
from sync_fakes import FakeSyncStore
from test_auth_companies import Client, register
from test_auth_companies import FakeStore as AuthFakeStore
from test_cofre import FakeBao

from cbs import auth, rfb_credenciais
from cbs.cofre import Cofre, CofreConfig
from cbs.jobs import JobOut, JobRegistration
from cbs.main import app
from cbs.persistence import Conflict, NotFound, get_persistence
from cbs.rfb_credenciais import credential_ref, get_cofre
from cbs.syncs import SyncListItem, SyncListPage

CANARY = "segredo-sintetico-CANARIO-06d"
CLIENT_ID = "cliente-sintetico-ABCD"
CNPJ_OK = "11.222.333/0001-81"
ENVELOPE = {"code", "message", "correlationId", "retryable"}


class ApiStore(AuthFakeStore, FakeSyncStore):
    def __init__(self):
        AuthFakeStore.__init__(self)
        FakeSyncStore.__init__(self, daily_limit=4)
        self.credentials: list[dict] = []
        self.calls: list[str] = []
        self.enqueued: dict[str, dict] = {}

    async def reserve_rfb_credential(self, company_id, ref, last4, user_id):
        self.calls.append(f"reserve:{last4}")
        if company_id not in self.companies:
            raise NotFound()
        row = {"id": str(uuid.uuid4()), "companyId": company_id, "credentialRef": ref, "clientIdLast4": last4,
               "state": "GRAVANDO", "createdAt": datetime.now(UTC).isoformat()}
        self.credentials.append(row)
        return row

    def _orphans(self, refs):
        live = {row["credentialRef"] for row in self.credentials if row["state"] in ("ATIVA", "GRAVANDO")}
        return sorted({ref for ref in refs if ref not in live})

    async def activate_rfb_credential(self, credential_id):
        row = next(item for item in self.credentials if item["id"] == credential_id)
        old = [item for item in self.credentials if item["companyId"] == row["companyId"] and item["state"] == "ATIVA"]
        for item in old:
            item["state"] = "REVOGADA"
        row["state"] = "ATIVA"
        return {"credential": row, "orphanRefs": self._orphans([item["credentialRef"] for item in old])}

    async def discard_rfb_credential(self, credential_id):
        row = next(item for item in self.credentials if item["id"] == credential_id)
        row["state"] = "REVOGADA"
        self.calls.append("discard")
        return {"orphanRefs": self._orphans([row["credentialRef"]])}

    async def active_rfb_credential(self, company_id):
        if company_id not in self.companies:
            raise NotFound()
        return next((row for row in self.credentials if row["companyId"] == company_id and row["state"] == "ATIVA"),
                    None)

    async def revoke_rfb_credential(self, company_id):
        rows = [row for row in self.credentials if row["companyId"] == company_id and row["state"] == "ATIVA"]
        if not rows:
            raise NotFound()
        for row in rows:
            row["state"] = "REVOGADA"
        return {"orphanRefs": self._orphans([row["credentialRef"] for row in rows])}

    async def enqueue_job(self, job):
        payload = job.payload()
        existing = self.enqueued.get(payload["idempotencyKey"])
        if existing is not None:
            if existing["payload"] != payload["payload"]:
                raise Conflict("IDEMPOTENCY_CONFLICT")
            return JobRegistration.model_validate({**existing, "created": False})
        now = datetime.now(UTC).isoformat()
        row = {"id": str(uuid.uuid4()), "kind": payload["kind"], "environment": payload["environment"],
               "baseCnpj": payload["baseCnpj"], "idempotencyKey": payload["idempotencyKey"], "payloadHash": "0" * 64,
               "payload": payload["payload"], "state": "QUEUED", "version": 0, "attempts": 0, "maxAttempts": 1,
               "nextAttemptAt": now, "result": None, "createdAt": now, "updatedAt": now}
        self.enqueued[payload["idempotencyKey"]] = row
        return JobRegistration.model_validate({**row, "created": True})

    async def get_job(self, job_id, environment, base_cnpj):
        for row in [*self.enqueued.values(), *self.jobs.values()]:
            if row["id"] == str(job_id) and row["environment"] == environment and row["baseCnpj"] == base_cnpj:
                return JobOut.model_validate(row)
        raise NotFound()

    async def list_syncs(self, environment, base_cnpj, feed=None, after=None, limit=50, correlation_id=None):
        items = []
        for job in self.jobs.values():
            request = self.requests[job["syncRequestId"]]
            if job["environment"] != environment or job["baseCnpj"] != base_cnpj:
                continue
            items.append(SyncListItem(
                jobId=job["id"], feed=request["feed"], state=request["state"], openedAt=job["createdAt"],
                updatedAt=request["updatedAt"], concludedAt=request["concludedAt"], errorCode=request["errorCode"],
                jobState=job["state"], jobErrorCode=job["errorCode"], downloadHost=request.get("downloadHost"),
                attempts=job["attempts"],
            ))
        return SyncListPage(items=items[:limit], nextAfter=None)


@pytest.fixture
def bao():
    fake = FakeBao()
    fake.initialized = True
    return fake


@pytest.fixture
def store(bao, tmp_path, monkeypatch):
    fake = ApiStore()
    directory = tmp_path / "approle"
    directory.mkdir()
    (directory / "role_id").write_text("role-api")
    (directory / "secret_id").write_text("sid")
    cofre = Cofre(CofreConfig("https://openbao:8200", tmp_path / "ca.crt", directory), transport=bao.transport())
    app.dependency_overrides[get_persistence] = lambda: fake
    app.dependency_overrides[get_cofre] = lambda: cofre
    monkeypatch.setenv("CBS_RFB_REAL_UI", "true")
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def admin(store):
    http = Client()
    assert register(http).status_code == 201
    return http


@pytest.fixture
def company(admin):
    created = admin.call("POST", "/api/companies", json={"cnpj": CNPJ_OK, "legalName": "Empresa Sintética"})
    assert created.status_code == 201
    return created.json()["id"]


def put_credential(http, company, client_id=CLIENT_ID, secret=CANARY, headers=None):
    return http.call("PUT", f"/api/v1/rfb/empresas/{company}/credencial",
                     json={"clientId": client_id, "clientSecret": secret}, headers=headers)


def envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) - {"nextEligibleAt"} == ENVELOPE and data["code"] == code
    assert CANARY not in response.text and CLIENT_ID not in response.text
    return data


def test_save_returns_only_last_four_and_secret_goes_only_to_the_vault(admin, store, company, bao):
    saved = put_credential(admin, company)
    assert saved.status_code == 200, saved.text
    assert saved.json()["situacao"] == "ATIVA" and saved.json()["clientIdFinal"] == "ABCD"
    assert CANARY not in saved.text and CLIENT_ID not in saved.text
    ref = credential_ref(CLIENT_ID)
    assert bao.kv[ref] == {"client_id": CLIENT_ID, "client_secret": CANARY}
    assert all(CANARY not in str(row) and CLIENT_ID not in str(row) for row in store.credentials)
    read = admin.call("GET", f"/api/v1/rfb/empresas/{company}/credencial")
    assert read.json()["clientIdFinal"] == "ABCD" and CANARY not in read.text


def test_replace_destroys_orphan_and_revoke_destroys_in_vault(admin, store, company, bao):
    put_credential(admin, company)
    put_credential(admin, company, client_id="outro-cliente-WXYZ")
    assert credential_ref(CLIENT_ID) not in bao.kv, "referência órfã destruída"
    assert credential_ref("outro-cliente-WXYZ") in bao.kv
    assert admin.call("DELETE", f"/api/v1/rfb/empresas/{company}/credencial").status_code == 204
    assert bao.kv == {}
    assert admin.call("GET", f"/api/v1/rfb/empresas/{company}/credencial").json()["situacao"] == "SEM"
    envelope(admin.call("DELETE", f"/api/v1/rfb/empresas/{company}/credencial"), 404, "SEM_CREDENCIAL")


@pytest.mark.parametrize("state", ["sealed", "down"])
def test_vault_sealed_or_down_is_503_without_active_row(admin, store, company, bao, state):
    setattr(bao, "sealed" if state == "sealed" else "down", True)
    envelope(put_credential(admin, company), 503, "COFRE_INDISPONIVEL")
    assert [row for row in store.credentials if row["state"] == "ATIVA"] == []


def test_write_failure_after_reservation_is_discarded(admin, store, company, bao):
    import httpx

    original = bao.kv_op

    def failing(method, path, body, token):
        if method == "POST":
            return httpx.Response(500)
        return original(method, path, body, token)

    bao.kv_op = failing
    envelope(put_credential(admin, company), 503, "COFRE_INDISPONIVEL")
    assert store.calls[-1] == "discard"
    assert [row["state"] for row in store.credentials] == ["REVOGADA"]


@pytest.mark.parametrize("client_id, secret", [
    (" com-espaco", "segredo"), ("cliente", " segredo"), ("cliente", "segredo "), ("", "segredo"),
    ("cliente", ""), ("x" * 513, "segredo"), ("cliente", "s" * 513), ("cliente com espaço", "segredo"),
])
def test_invalid_credential_is_422_without_echo(admin, company, client_id, secret):
    response = put_credential(admin, company, client_id=client_id, secret=secret + CANARY[:0])
    assert response.status_code == 422
    assert secret not in response.text or secret == ""


def test_operator_gets_403_and_cross_origin_gets_403(admin, store, company):
    created = admin.call("POST", "/api/users", json={"name": "Operadora", "email": "op@exemplo.test",
                                                    "password": "senha-sintetica-123"})
    assert created.status_code == 201
    operator = Client()
    operator.call("POST", "/api/auth/login", json={"email": "op@exemplo.test", "password": "senha-sintetica-123"})
    envelope(put_credential(operator, company), 403, "FORBIDDEN")
    envelope(operator.call("GET", "/api/v1/rfb/status"), 403, "FORBIDDEN")
    envelope(operator.call("GET", f"/api/v1/rfb/consultas?companyId={company}"), 403, "FORBIDDEN")
    envelope(put_credential(admin, company, headers={"Origin": "https://fora.example"}), 403, "FORBIDDEN")


def test_status_reports_mode_vault_and_limits(admin, monkeypatch):
    monkeypatch.setenv("CBS_QUOTA_DAILY_LIMIT", "4")
    expected = {"modoReal": True, "ambiente": "homologacao", "cofre": "OK", "downloadHostConfigurado": False,
                "aberturasPorDia": 4, "tokensPorHora": 2}
    assert admin.call("GET", "/api/v1/rfb/status").json() == expected


@pytest.mark.parametrize("variable, value", [
    ("CBS_RFB_AMBIENTE", "producao"), ("CBS_RFB_DOWNLOAD_HOSTS", "objetos.sintetico.example"),
])
def test_removed_deployment_variables_are_ignored_by_the_api(admin, store, company, monkeypatch, variable, value):
    """SPEC 06F-0: ambiente e hosts não vêm mais de variável; a 06F-1 lê o ambiente da configuração no banco."""
    put_credential(admin, company)
    monkeypatch.setenv(variable, value)
    data = admin.call("GET", "/api/v1/rfb/status").json()
    assert data["ambiente"] == "homologacao" and data["downloadHostConfigurado"] is False
    assert post_query(admin, company).status_code == 202
    assert [request["environment"] for request in store.requests.values()] == ["homologacao"]
    assert rfb_credenciais.active_environment() == "homologacao"


def test_unavailable_environment_turns_real_mode_off(admin, store, company, monkeypatch):
    """Sem ambiente resolvido (na 06F-1: configuração indisponível) nada vira produção; modo real desligado."""
    put_credential(admin, company)
    monkeypatch.setattr(rfb_credenciais, "active_environment", lambda: None)
    data = admin.call("GET", "/api/v1/rfb/status").json()
    assert data["modoReal"] is False and data["ambiente"] is None
    envelope(post_query(admin, company), 409, "MODO_REAL_DESLIGADO")
    envelope(post_test(admin, company), 409, "MODO_REAL_DESLIGADO")
    assert store.requests == {} and store.enqueued == {}


def post_test(http, company, raiz="11222333", key="teste-1"):
    return http.call("POST", f"/api/v1/rfb/empresas/{company}/teste-conexao", json={"confirmacaoRaiz": raiz},
                     headers={"Idempotency-Key": key})


def post_query(http, company, raiz="11222333", key="consulta-1", feed="DEBITOS"):
    return http.call("POST", "/api/v1/rfb/consultas", json={"companyId": company, "feed": feed, "confirmacaoRaiz": raiz},
                     headers={"Idempotency-Key": key})


def test_guards_mode_confirmation_and_credential(admin, store, company, monkeypatch):
    envelope(post_test(admin, company), 409, "SEM_CREDENCIAL")
    envelope(post_query(admin, company, raiz="11222334"), 422, "CONFIRMACAO_DIVERGENTE")
    put_credential(admin, company)
    envelope(post_query(admin, company, raiz="1122233"), 422, "CONFIRMACAO_DIVERGENTE")
    no_key = admin.call("POST", "/api/v1/rfb/consultas",
                        json={"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333"})
    envelope(no_key, 422, "CHAVE_IDEMPOTENCIA_INVALIDA")
    bad_feed = post_query(admin, company, feed="PAGAMENTOS")
    assert bad_feed.status_code == 422
    with_env = admin.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333", "environment": "demo"},
        headers={"Idempotency-Key": "k"})
    assert with_env.status_code == 422, "o navegador não escolhe ambiente"
    monkeypatch.setenv("CBS_RFB_REAL_UI", "false")
    envelope(post_query(admin, company), 409, "MODO_REAL_DESLIGADO")
    envelope(post_test(admin, company), 409, "MODO_REAL_DESLIGADO")
    assert store.requests == {} and store.enqueued == {}


def test_alphanumeric_root_is_refused(admin, store):
    created = admin.call("POST", "/api/companies", json={"cnpj": "12ABC34501DE35", "legalName": "Alfanumérica"})
    assert created.status_code == 201, created.text
    envelope(post_query(admin, created.json()["id"], raiz="12ABC345"), 422, "RAIZ_NAO_SUPORTADA_RFB")


def test_connection_test_is_a_single_attempt_job_and_its_result_is_read_back(admin, store, company):
    put_credential(admin, company)
    created = post_test(admin, company)
    assert created.status_code == 202, created.text
    teste_id = created.json()["testeId"]
    assert post_test(admin, company).json()["testeId"] == teste_id, "mesma chave reaproveita"
    [row] = store.enqueued.values()
    assert row["kind"] == "RFB_TOKEN_TEST" and row["environment"] == "homologacao" and row["baseCnpj"] == "11222333"
    assert row["payload"] == {"credentialRef": credential_ref(CLIENT_ID)}
    url = f"/api/v1/rfb/empresas/{company}/teste-conexao/{teste_id}"
    assert admin.call("GET", url).json()["estado"] == "AGUARDANDO"
    row.update(state="SUCCEEDED", result={"codigo": "RFB_TOKEN_RECUSADO", "httpStatus": 401,
                                          "erroOauth": "invalid_client", "extra": "corpo"},
               finishedAt=datetime.now(UTC).isoformat())
    data = admin.call("GET", url).json()
    assert data["estado"] == "FALHOU" and data["codigo"] == "RFB_TOKEN_RECUSADO"
    assert data["httpStatus"] == 401 and data["erroOauth"] == "invalid_client" and "corpo" not in str(data)
    row["result"] = {"codigo": "CONFIRMACAO_EXPIRADA"}
    assert admin.call("GET", url).json()["estado"] == "EXPIRADO"
    row["result"] = {"codigo": "OK"}
    assert admin.call("GET", url).json()["estado"] == "OK"
    envelope(admin.call("GET", f"/api/v1/rfb/empresas/{company}/teste-conexao/{uuid.uuid4()}"), 404,
             "TESTE_NAO_ENCONTRADO")


def test_query_creates_qas_sync_by_default_with_derived_reference_and_fifth_is_429(admin, store, company):
    put_credential(admin, company)
    first = post_query(admin, company)
    assert first.status_code == 202, first.text
    job_id = first.json()["jobId"]
    again = post_query(admin, company).json()
    assert again["jobId"] == job_id and again["reused"] is True
    [request] = store.requests.values()
    assert request["environment"] == "homologacao" and request["credentialRef"] == credential_ref(CLIENT_ID)
    for index in range(2, 5):
        assert post_query(admin, company, key=f"consulta-{index}").status_code == 202
    fifth = envelope(post_query(admin, company, key="consulta-5"), 429, "QUOTA_EXHAUSTED")
    assert fifth["nextEligibleAt"]

    detail = admin.call("GET", f"/api/v1/rfb/consultas/{job_id}?companyId={company}")
    assert detail.status_code == 200 and detail.json()["simulated"] is False
    assert detail.json()["situacao"] == "SOLICITADA" and detail.json()["aguardandoHost"] is False
    listing = admin.call("GET", f"/api/v1/rfb/consultas?companyId={company}")
    assert len(listing.json()["itens"]) == 4
    envelope(admin.call("GET", f"/api/v1/rfb/consultas/{uuid.uuid4()}?companyId={company}"), 404,
             "CONSULTA_NAO_ENCONTRADA")


def test_waiting_host_is_shown_with_deadline_and_not_as_error(admin, store, company):
    put_credential(admin, company)
    job_id = post_query(admin, company).json()["jobId"]
    request = store.request_of(job_id)
    request.update(state="CONCLUIDA", concludedAt=store.now, downloadHost="objetos.stub-receita.example",
                   errorCode="RFB_HOST_DOWNLOAD_NAO_CONFIRMADO")
    store.jobs[job_id].update(errorCode="RFB_HOST_DOWNLOAD_NAO_CONFIRMADO")
    data = admin.call("GET", f"/api/v1/rfb/consultas/{job_id}?companyId={company}").json()
    assert data["aguardandoHost"] is True and data["downloadHost"] == "objetos.stub-receita.example"
    assert data["erro"] is None and data["prazoDownloadAte"].startswith("2026-12-06")


def test_demo_routes_ignore_production_rows(admin, store, company):
    put_credential(admin, company)
    post_query(admin, company)
    demo = admin.call("GET", "/api/v1/sincronizacoes?environment=demo&baseCnpj=11222333")
    assert demo.status_code == 200 and demo.json()["itens"] == []
    prod = admin.call("GET", "/api/v1/sincronizacoes?environment=producao&baseCnpj=11222333")
    assert prod.status_code == 422


def test_production_is_explicit_and_credential_keeps_its_scope(admin, store, company, monkeypatch):
    """SPEC 06E (ADR 017): a mesma credencial (escopo `producao` no banco e no cofre) serve aos dois ambientes; o
    ambiente da consulta vem só da implantação e os históricos não se misturam."""
    put_credential(admin, company)
    assert post_query(admin, company, key="qas").status_code == 202
    original = rfb_credenciais.active_environment
    monkeypatch.setattr(rfb_credenciais, "active_environment", lambda: "producao")
    assert post_query(admin, company, key="prod").status_code == 202
    environments = sorted(request["environment"] for request in store.requests.values())
    assert environments == ["homologacao", "producao"]
    assert {request["credentialRef"] for request in store.requests.values()} == {credential_ref(CLIENT_ID)}
    assert len(admin.call("GET", f"/api/v1/rfb/consultas?companyId={company}").json()["itens"]) == 1
    monkeypatch.setattr(rfb_credenciais, "active_environment", original)
    assert len(admin.call("GET", f"/api/v1/rfb/consultas?companyId={company}").json()["itens"]) == 1
    assert credential_ref(CLIENT_ID) == "rfb-" + __import__("hashlib").sha256(
        f"producao|{CLIENT_ID}".encode()).hexdigest()[:32], "referência inalterada: sem recadastro"
