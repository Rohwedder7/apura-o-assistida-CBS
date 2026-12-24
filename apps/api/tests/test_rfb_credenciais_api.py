"""SPEC 06D · API /api/v1/rfb (credencial no cofre, teste de conexão e consulta real). Somente dados sintéticos.

Persistência e cofre são falsos em memória; a API nunca chama a Receita (nenhum transporte da Receita existe aqui).
"""
import asyncio
import uuid
from datetime import UTC, datetime

import pytest
from sync_fakes import FakeSyncStore
from test_auth_companies import Client, register
from test_auth_companies import FakeStore as AuthFakeStore
from test_cofre import FakeBao
from test_rfb_config import MALICIOUS, MALICIOUS_API

from cbs import auth, rfb_credenciais
from cbs.cofre import Cofre, CofreConfig
from cbs.jobs import JobOut, JobRegistration
from cbs.main import app
from cbs.persistence import Conflict, NotFound, PersistenceError, get_persistence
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
        self.promoted: dict[str, dict] = {}  # jobId -> campos do lote na lista (resultBatchId, resultRecordCount)

    async def reserve_rfb_credential(self, company_id, environment, ref, last4, user_id):
        self.calls.append(f"reserve:{environment}:{last4}")
        if company_id not in self.companies:
            raise NotFound()
        row = {"id": str(uuid.uuid4()), "companyId": company_id, "environment": environment, "credentialRef": ref,
               "clientIdLast4": last4, "state": "GRAVANDO", "createdAt": datetime.now(UTC).isoformat()}
        self.credentials.append(row)
        return row

    def _orphans(self, refs):
        live = {row["credentialRef"] for row in self.credentials if row["state"] in ("ATIVA", "GRAVANDO")}
        return sorted({ref for ref in refs if ref not in live})

    async def activate_rfb_credential(self, credential_id):
        row = next(item for item in self.credentials if item["id"] == credential_id)
        old = [item for item in self.credentials if item["companyId"] == row["companyId"]
               and item["environment"] == row["environment"] and item["state"] == "ATIVA"]
        for item in old:
            item["state"] = "REVOGADA"
        row["state"] = "ATIVA"
        return {"credential": row, "orphanRefs": self._orphans([item["credentialRef"] for item in old])}

    async def discard_rfb_credential(self, credential_id):
        row = next(item for item in self.credentials if item["id"] == credential_id)
        row["state"] = "REVOGADA"
        self.calls.append("discard")
        return {"orphanRefs": self._orphans([row["credentialRef"]])}

    async def active_rfb_credential(self, company_id, environment):
        if company_id not in self.companies:
            raise NotFound()
        return next((row for row in self.credentials if row["companyId"] == company_id
                     and row["environment"] == environment and row["state"] == "ATIVA"), None)

    async def revoke_rfb_credential(self, company_id, environment, actor_user_id=None):
        # SPEC 06F-3: o ator vem da sessão ADMIN (servidor), nunca do corpo.
        self.revoked_by = [*getattr(self, "revoked_by", []), actor_user_id]
        rows = [row for row in self.credentials if row["companyId"] == company_id
                and row["environment"] == environment and row["state"] == "ATIVA"]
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
        # SPEC 06F-1: depois da repetição idempotente, como jobs.ts.
        self.assert_current_config(job.configVersion, job.environment)
        now = datetime.now(UTC).isoformat()
        row = {"id": str(uuid.uuid4()), "kind": payload["kind"], "environment": payload["environment"],
               "baseCnpj": payload["baseCnpj"], "idempotencyKey": payload["idempotencyKey"], "payloadHash": "0" * 64,
               "payload": payload["payload"], "state": "QUEUED", "version": 0, "attempts": 0, "maxAttempts": 1,
               "nextAttemptAt": now, "result": None, "createdAt": now, "updatedAt": now,
               "configVersion": job.configVersion}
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
                attempts=job["attempts"], **self.promoted.get(job["id"], {}),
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


def credential_url(company, ambiente="homologacao"):
    return f"/api/v1/rfb/empresas/{company}/credenciais/{ambiente}"


def put_credential(http, company, client_id=CLIENT_ID, secret=CANARY, headers=None, ambiente="homologacao"):
    return http.call("PUT", credential_url(company, ambiente),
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
    read = admin.call("GET", credential_url(company))
    assert read.json() | {"atualizadaEm": None} == {"ambiente": "homologacao", "sigla": "QAS", "situacao": "ATIVA",
                                                    "clientIdFinal": "ABCD", "atualizadaEm": None}
    assert CANARY not in read.text


def test_replace_destroys_orphan_and_revoke_destroys_in_vault(admin, store, company, bao):
    put_credential(admin, company)
    put_credential(admin, company, client_id="outro-cliente-WXYZ")
    assert credential_ref(CLIENT_ID) not in bao.kv, "referência órfã destruída"
    assert credential_ref("outro-cliente-WXYZ") in bao.kv
    assert admin.call("DELETE", credential_url(company)).status_code == 204
    assert bao.kv == {}
    assert admin.call("GET", credential_url(company)).json()["situacao"] == "SEM"
    envelope(admin.call("DELETE", credential_url(company)), 404, "SEM_CREDENCIAL")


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
                "aberturasPorDia": 4, "tokensPorHora": 2, "versaoConfiguracao": 1}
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
    assert asyncio.run(rfb_credenciais.active_environment(store)) == "homologacao"


def _down(store):
    store.config_down = True


def _tampered(store):
    store.config_versions[-1]["producaoTokenPath"] = "//evil.example/token"


def _demo(store):
    store.config_versions[-1]["activeEnvironment"] = "demo"


@pytest.mark.parametrize("break_config", [_down, _tampered, _demo])
def test_unavailable_environment_turns_real_mode_off(admin, store, company, break_config):
    """SPEC 06F-1: configuração indisponível, adulterada ou fora do conjunto = nada vira produção; modo real desligado."""
    put_credential(admin, company)
    break_config(store)
    data = admin.call("GET", "/api/v1/rfb/status").json()
    assert data["modoReal"] is False and data["ambiente"] is None
    envelope(post_query(admin, company), 409, "MODO_REAL_DESLIGADO")
    envelope(post_test(admin, company), 409, "MODO_REAL_DESLIGADO")
    assert store.requests == {} and store.enqueued == {}


def post_test(http, company, raiz="11222333", key="teste-1", versao=1):
    return http.call("POST", f"/api/v1/rfb/empresas/{company}/teste-conexao",
                     json={"confirmacaoRaiz": raiz, "versaoConfiguracao": versao}, headers={"Idempotency-Key": key})


def post_query(http, company, raiz="11222333", key="consulta-1", feed="DEBITOS", versao=1):
    return http.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": feed, "confirmacaoRaiz": raiz, "versaoConfiguracao": versao,
    }, headers={"Idempotency-Key": key})


def test_guards_mode_confirmation_and_credential(admin, store, company, monkeypatch):
    envelope(post_test(admin, company), 409, "SEM_CREDENCIAL")
    envelope(post_query(admin, company, raiz="11222334"), 422, "CONFIRMACAO_DIVERGENTE")
    put_credential(admin, company)
    envelope(post_query(admin, company, raiz="1122233"), 422, "CONFIRMACAO_DIVERGENTE")
    no_key = admin.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333", "versaoConfiguracao": 1})
    envelope(no_key, 422, "CHAVE_IDEMPOTENCIA_INVALIDA")
    with_env = admin.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333", "versaoConfiguracao": 1,
        "environment": "demo"},
        headers={"Idempotency-Key": "k"})
    assert with_env.status_code == 422, "o navegador não escolhe ambiente"
    monkeypatch.setenv("CBS_RFB_REAL_UI", "false")
    envelope(post_query(admin, company), 409, "MODO_REAL_DESLIGADO")
    envelope(post_test(admin, company), 409, "MODO_REAL_DESLIGADO")
    assert store.requests == {} and store.enqueued == {}


FEEDS = ("DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS")


@pytest.mark.parametrize("feed", FEEDS)
def test_06i_four_feeds_create_a_real_query_with_every_guard(admin, store, company, monkeypatch, feed):
    """SPEC 06I: os quatro feeds abrem consulta real; cada guarda da 06D/06F vale igual para todos."""
    envelope(post_query(admin, company, feed=feed), 409, "SEM_CREDENCIAL")
    put_credential(admin, company)
    envelope(post_query(admin, company, feed=feed, raiz="11222334"), 422, "CONFIRMACAO_DIVERGENTE")
    envelope(post_query(admin, company, feed=feed, versao=99), 409, "CONFIG_DESATUALIZADA")
    crossed = admin.call("POST", "/api/v1/rfb/consultas", json={
        "companyId": company, "feed": feed, "confirmacaoRaiz": "11222333", "versaoConfiguracao": 1},
        headers={"Idempotency-Key": "k", "Origin": "http://outra.origem.invalid"})
    assert crossed.status_code == 403
    with monkeypatch.context() as patch:
        patch.setenv("CBS_RFB_REAL_UI", "false")
        envelope(post_query(admin, company, feed=feed), 409, "MODO_REAL_DESLIGADO")
    assert store.requests == {}, "nenhuma recusa cria job"

    created = post_query(admin, company, feed=feed)
    assert created.status_code == 202, created.text
    [request] = store.requests.values()
    assert request["feed"] == feed and request["environment"] == "homologacao"
    [job] = store.jobs.values()
    assert job["payload"] == {"feed": feed, "credentialRef": credential_ref(CLIENT_ID)}
    listing = admin.call("GET", f"/api/v1/rfb/consultas?companyId={company}").json()
    assert [item["feed"] for item in listing["itens"]] == [feed]


@pytest.mark.parametrize("feed", ["DARF", "pagamentos", "Recolhimentos", "", " PAGAMENTOS", None])
def test_06i_unknown_feed_is_422_without_job(admin, store, company, feed):
    put_credential(admin, company)
    assert post_query(admin, company, feed=feed).status_code == 422
    assert store.requests == {} and store.jobs == {}


@pytest.mark.parametrize("feed, other", [("PAGAMENTOS", "RECOLHIMENTOS"), ("RECOLHIMENTOS", "DEBITOS")])
def test_06i_same_key_with_another_feed_conflicts_and_quota_is_per_feed(admin, store, company, feed, other):
    put_credential(admin, company)
    assert post_query(admin, company, feed=feed).status_code == 202
    envelope(post_query(admin, company, feed=other), 409, "IDEMPOTENCY_CONFLICT")
    assert len(store.requests) == 1
    for index in range(2, 5):
        assert post_query(admin, company, feed=feed, key=f"consulta-{index}").status_code == 202
    envelope(post_query(admin, company, feed=feed, key="consulta-5"), 429, "QUOTA_EXHAUSTED")
    assert post_query(admin, company, feed=other, key="consulta-outra").status_code == 202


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


@pytest.mark.parametrize(("extra", "expected"), [
    ({"resultRecordCount": 0}, 0), ({"resultRecordCount": 7}, 7), ({"resultRecordCount": None}, None), ({}, None),
])
def test_06i_list_shows_the_file_record_count_and_unknown_is_never_zero(admin, store, company, extra, expected):
    put_credential(admin, company)
    job_id = post_query(admin, company).json()["jobId"]
    listed = admin.call("GET", "/api/v1/rfb/consultas", params={"companyId": company}).json()["itens"][0]
    assert listed["ingestao"]["registros"] is None  # ainda sem arquivo

    job = store.jobs[job_id]
    job["state"] = "SUCCEEDED"
    store.requests[job["syncRequestId"]]["state"] = "CONCLUIDA"
    store.promoted[job_id] = {"resultBatchId": "00000000-0000-4000-8000-0000000000aa", **extra}
    listed = admin.call("GET", "/api/v1/rfb/consultas", params={"companyId": company}).json()["itens"][0]
    assert listed["ingestao"]["estado"] == "PROMOVIDA"
    assert listed["ingestao"]["registros"] == expected and type(listed["ingestao"]["registros"]) is type(expected)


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


def test_production_is_explicit_and_credential_keeps_its_scope(admin, store, company):
    """SPEC 06F-2: credencial por ambiente com a mesma referência derivada (sem recadastro no cofre); o ambiente da
    consulta vem da versão informada e os históricos não se misturam."""
    put_credential(admin, company)
    put_credential(admin, company, ambiente="producao")
    assert post_query(admin, company, key="qas").status_code == 202
    store.add_config(activeEnvironment="producao", change="AMBIENTE", subjectEnvironment="producao")
    assert post_query(admin, company, key="prod", versao=2).status_code == 202
    environments = sorted(request["environment"] for request in store.requests.values())
    assert environments == ["homologacao", "producao"]
    assert {request["credentialRef"] for request in store.requests.values()} == {credential_ref(CLIENT_ID)}
    assert len(admin.call("GET", f"/api/v1/rfb/consultas?companyId={company}").json()["itens"]) == 1
    store.add_config(activeEnvironment="homologacao", change="AMBIENTE", subjectEnvironment="homologacao")
    assert len(admin.call("GET", f"/api/v1/rfb/consultas?companyId={company}").json()["itens"]) == 1
    assert credential_ref(CLIENT_ID) == "rfb-" + __import__("hashlib").sha256(
        f"producao|{CLIENT_ID}".encode()).hexdigest()[:32], "referência inalterada: sem recadastro"


# ---- SPEC 06F-1 · ambiente ativo escolhido no sistema (/api/v1/rfb/configuracao) ----

CONFIG_URL = "/api/v1/rfb/configuracao"


def switch(http, ambiente="producao", confirmacao="PRD", versao=1, headers=None, **extra):
    return http.call("PUT", f"{CONFIG_URL}/ambiente", json={"versaoBase": versao, "ambiente": ambiente,
                                                     "confirmacao": confirmacao, **extra}, headers=headers)


def operator_client(admin):
    created = admin.call("POST", "/api/users", json={"name": "Operadora", "email": "op@exemplo.test",
                                                    "password": "senha-sintetica-123"})
    assert created.status_code == 201, created.text
    operator = Client()
    assert operator.call("POST", "/api/auth/login",
                         json={"email": "op@exemplo.test", "password": "senha-sintetica-123"}).status_code == 200
    return operator


def test_reads_the_seed_with_fixed_origin_and_only_paths_from_the_database(admin, store):
    data = admin.call("GET", CONFIG_URL).json()
    assert data["versao"] == 1 and data["ambiente"] == "homologacao" and data["sigla"] == "QAS"
    assert data["ambientes"]["homologacao"] == {
        "sigla": "QAS", "caminhoApi": "/prr-apuracao-cbs/v2", "caminhoToken": "/token",
        "urlApi": "https://api.receitafederal.gov.br/prr-apuracao-cbs/v2",
        "urlToken": "https://api.receitafederal.gov.br/token", "hostsDownload": [],
        "padrao": {"caminhoApi": "/prr-apuracao-cbs/v2", "caminhoToken": "/token"}, "hostsObservados": [],
    }
    assert data["ambientes"]["producao"]["padrao"] == {"caminhoApi": "/apuracao-cbs/v2", "caminhoToken": "/token"}
    assert data["pendentes"] == {"homologacao": 0, "producao": 0}
    assert data["ambientes"]["producao"]["urlApi"] == "https://api.receitafederal.gov.br/apuracao-cbs/v2"


def test_switch_creates_a_version_with_the_actor_and_the_next_query_uses_it(admin, store, company):
    put_credential(admin, company)
    put_credential(admin, company, ambiente="producao")
    assert post_query(admin, company, key="antes").status_code == 202
    response = switch(admin)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["alterada"] is True and data["versao"] == 2 and data["ambiente"] == "producao"
    assert data["sigla"] == "PRD"
    row = store.config_versions[-1]
    admin_id = next(user["id"] for user in store.users.values() if user["role"] == "ADMIN")
    assert row["change"] == "AMBIENTE" and row["actorUserId"] == admin_id and row["subjectEnvironment"] == "producao"
    # Sem reiniciar: a próxima consulta e o próximo teste de conexão nascem em produção, na versão 2.
    assert post_query(admin, company, key="depois", versao=2).status_code == 202
    assert post_test(admin, company, key="teste-prd", versao=2).status_code == 202
    created = sorted((r["environment"], r["configVersion"]) for r in store.requests.values())
    assert created == [("homologacao", 1), ("producao", 2)]
    assert [(job["environment"], job["configVersion"]) for job in store.enqueued.values()] == [("producao", 2)]
    assert admin.call("GET", "/api/v1/rfb/status").json()["ambiente"] == "producao"
    # Repetir o mesmo ambiente não cria versão.
    again = switch(admin, versao=2)
    assert again.status_code == 200 and again.json()["alterada"] is False and again.json()["versao"] == 2
    assert len(store.config_versions) == 2


def test_jobs_pending_keep_the_environment_where_they_were_born(admin, store, company):
    put_credential(admin, company)
    job_id = post_query(admin, company, key="qas").json()["jobId"]
    assert switch(admin).status_code == 200
    assert store.jobs[job_id]["environment"] == "homologacao" and store.jobs[job_id]["configVersion"] == 1


@pytest.mark.parametrize("ambiente, confirmacao", [("producao", "QAS"), ("homologacao", "PRD")])
def test_wrong_confirmation_is_422_without_new_version(admin, store, ambiente, confirmacao):
    envelope(switch(admin, ambiente=ambiente, confirmacao=confirmacao), 422, "CONFIRMACAO_DIVERGENTE")
    assert len(store.config_versions) == 1


def test_stale_base_version_is_409_without_new_version(admin, store):
    assert switch(admin).status_code == 200
    envelope(switch(admin, ambiente="homologacao", confirmacao="QAS", versao=1), 409, "CONFIG_DESATUALIZADA")
    assert len(store.config_versions) == 2 and store.config_versions[-1]["activeEnvironment"] == "producao"


@pytest.mark.parametrize("body", [
    {"versaoBase": 1, "ambiente": "demo", "confirmacao": "QAS"},
    {"versaoBase": 1, "ambiente": "producao", "confirmacao": "prd"},
    {"versaoBase": 0, "ambiente": "producao", "confirmacao": "PRD"},
    {"versaoBase": "1", "ambiente": "producao", "confirmacao": "PRD"},
    {"versaoBase": 1, "ambiente": "producao", "confirmacao": "PRD", "caminhoApi": "/apuracao-cbs/v3"},
    {"ambiente": "producao", "confirmacao": "PRD"},
])
def test_invalid_body_is_422(admin, store, body):
    assert admin.call("PUT", f"{CONFIG_URL}/ambiente", json=body).status_code == 422
    assert len(store.config_versions) == 1


def test_persistence_down_or_tampered_row_is_503(admin, store, monkeypatch):
    store.config_down = True
    envelope(admin.call("GET", CONFIG_URL), 503, "CONFIG_INDISPONIVEL")
    envelope(switch(admin), 503, "CONFIG_INDISPONIVEL")
    store.config_down = False
    store.config_versions[-1]["homologacaoApiPath"] = "https://evil.example/x"
    envelope(admin.call("GET", CONFIG_URL), 503, "CONFIG_INDISPONIVEL")

    async def tampered(*_args):
        return {**store.config_versions[0], "version": 2, "producaoTokenPath": "//evil.example/token"}

    monkeypatch.setattr(store, "rfb_config_set_environment", tampered)
    envelope(switch(admin), 503, "CONFIG_INDISPONIVEL")


def test_operator_and_cross_origin_are_403(admin, store):
    operator = operator_client(admin)
    envelope(operator.call("GET", CONFIG_URL), 403, "FORBIDDEN")
    envelope(switch(operator), 403, "FORBIDDEN")
    envelope(switch(admin, headers={"Origin": "https://fora.example"}), 403, "FORBIDDEN")
    assert len(store.config_versions) == 1


def test_version_changed_between_read_and_creation_is_409_without_job(admin, store, company, monkeypatch):
    """A API lê a versão UMA vez; se outra troca entrar antes da transação, a persistência recusa (sem job nem cota)."""
    put_credential(admin, company)
    original = store.create_sync

    async def racing(body, correlation_id=None):
        store.add_config(activeEnvironment="producao", change="AMBIENTE", subjectEnvironment="producao")
        return await original(body, correlation_id)

    monkeypatch.setattr(store, "create_sync", racing)
    envelope(post_query(admin, company), 409, "AMBIENTE_ALTERADO")
    assert store.requests == {} and store.jobs == {} and store.reservations == []


def test_query_persistence_failure_on_config_read_never_falls_back_to_production(admin, store, company, monkeypatch):
    put_credential(admin, company)

    async def boom():
        raise PersistenceError("Persistência indisponível")

    monkeypatch.setattr(store, "rfb_config_current", boom)
    monkeypatch.setattr(store, "rfb_config_version", lambda _version: boom())
    envelope(post_query(admin, company), 409, "MODO_REAL_DESLIGADO")
    envelope(post_test(admin, company), 409, "MODO_REAL_DESLIGADO")
    assert store.requests == {} and store.enqueued == {}


# ---- SPEC 06F-2 · endereços, hosts, histórico, credencial por ambiente e versão informada pela tela ----

HOST_OK = "objetos.sintetico.example"


def put_paths(http, ambiente="producao", api="/apuracao-cbs/v3", token="/token", versao=1, headers=None):
    return http.call("PUT", f"{CONFIG_URL}/enderecos/{ambiente}",
                     json={"versaoBase": versao, "caminhoApi": api, "caminhoToken": token}, headers=headers)


def post_host(http, ambiente="homologacao", host=HOST_OK, versao=1, headers=None):
    return http.call("POST", f"{CONFIG_URL}/hosts/{ambiente}", json={"versaoBase": versao, "host": host},
                     headers=headers)


def delete_host(http, ambiente="homologacao", host=HOST_OK, versao=2, body_host=None, headers=None):
    return http.call("DELETE", f"{CONFIG_URL}/hosts/{ambiente}/{host}",
                     json={"versaoBase": versao, "host": body_host or host}, headers=headers)


def observe(store, environment, host, key):
    """Solicitação que já viu `host` (como o worker grava em DOWNLOAD_RETRY) e o job esperando por ele."""
    registration = asyncio.run(store.create_sync(rfb_credenciais.SyncCreateIn(
        environment=environment, credentialRef=credential_ref(CLIENT_ID), baseCnpj="99900001", feed="DEBITOS",
        idempotencyKey=key)))
    store.requests[registration.requestId].update(state="CONCLUIDA", downloadHost=host)
    store.jobs[registration.jobId].update(errorCode="RFB_HOST_DOWNLOAD_NAO_CONFIRMADO",
                                          nextAttemptAt=store.now.replace(year=2027))
    return registration


@pytest.mark.parametrize("bad", MALICIOUS)
def test_malicious_token_path_is_422_without_calling_the_persistence(admin, store, monkeypatch, bad):
    calls = []
    monkeypatch.setattr(store, "rfb_config_set_paths", lambda *args: calls.append(args))
    for ambiente, api in (("homologacao", "/prr-apuracao-cbs/v2"), ("producao", "/apuracao-cbs/v2")):
        envelope(put_paths(admin, ambiente, api=api, token=bad), 422, "CAMINHO_INVALIDO")
    assert calls == [] and len(store.config_versions) == 1


@pytest.mark.parametrize("bad", MALICIOUS_API)
def test_malicious_api_path_is_422_without_calling_the_persistence(admin, store, monkeypatch, bad):
    calls = []
    monkeypatch.setattr(store, "rfb_config_set_paths", lambda *args: calls.append(args))
    envelope(put_paths(admin, "homologacao", api=bad), 422, "CAMINHO_INVALIDO")
    assert calls == [] and len(store.config_versions) == 1


def test_editing_paths_returns_the_full_config_and_repeating_is_unchanged(admin, store):
    response = put_paths(admin, "producao", api="/apuracao-cbs/v3", token="/oauth2/token")
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["alterada"] is True and data["versao"] == 2 and data["ambiente"] == "homologacao"
    prd = data["ambientes"]["producao"]
    assert prd["urlApi"] == "https://api.receitafederal.gov.br/apuracao-cbs/v3"
    assert prd["urlToken"] == "https://api.receitafederal.gov.br/oauth2/token"
    assert prd["padrao"] == {"caminhoApi": "/apuracao-cbs/v2", "caminhoToken": "/token"}
    assert set(data) == {"versao", "ambiente", "sigla", "alteradaEm", "ambientes", "pendentes", "alterada"}
    row = store.config_versions[-1]
    assert row["change"] == "ENDERECOS" and row["subjectEnvironment"] == "producao"
    again = put_paths(admin, "producao", api="/apuracao-cbs/v3", token="/oauth2/token", versao=2)
    assert again.status_code == 200 and again.json()["alterada"] is False and again.json()["versao"] == 2
    assert len(store.config_versions) == 2


def test_two_writes_on_the_same_base_version_one_wins(admin, store):
    assert put_paths(admin, "producao", api="/apuracao-cbs/v3").status_code == 200
    envelope(put_paths(admin, "producao", api="/apuracao-cbs/v4"), 409, "CONFIG_DESATUALIZADA")
    assert len(store.config_versions) == 2 and store.config_versions[-1]["producaoApiPath"] == "/apuracao-cbs/v3"


def test_authorize_only_an_observed_host_and_wake_only_the_same_environment_and_host(admin, store):
    envelope(post_host(admin), 422, "HOST_NAO_OBSERVADO")
    alvo = observe(store, "homologacao", HOST_OK, "h-1")
    outro = observe(store, "producao", HOST_OK, "h-2")
    observe(store, "homologacao", "10.0.0.7", "h-3")
    for bad in ("10.0.0.7", "objetos.internal", "api.receitafederal.gov.br", "*.sintetico.example", "OBJ.example"):
        envelope(post_host(admin, host=bad), 422, "HOST_NAO_OBSERVADO")
    before = admin.call("GET", CONFIG_URL).json()["ambientes"]["homologacao"]["hostsObservados"]
    assert before == [
        {"host": "10.0.0.7", "autorizado": False, "autorizavel": False, "aguardando": 1},
        {"host": HOST_OK, "autorizado": False, "autorizavel": True, "aguardando": 1},
    ]
    response = post_host(admin)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["alterada"] is True and data["ambientes"]["homologacao"]["hostsDownload"] == [HOST_OK]
    assert data["ambientes"]["producao"]["hostsDownload"] == []
    assert store.jobs[alvo.jobId]["nextAttemptAt"] == store.now
    assert store.jobs[outro.jobId]["nextAttemptAt"] > store.now
    assert admin.call("GET", "/api/v1/rfb/status").json()["downloadHostConfigurado"] is True
    again = post_host(admin, versao=2)
    assert again.status_code == 200 and again.json()["alterada"] is False


def test_host_limit_is_409(admin, store):
    store.add_config(homologacaoDownloadHosts=[f"h{index}.sintetico.example" for index in range(16)],
                     change="HOST_AUTORIZADO", subjectEnvironment="homologacao", subjectHost="h0.sintetico.example")
    observe(store, "homologacao", HOST_OK, "lim")
    envelope(post_host(admin, versao=2), 409, "LIMITE_HOSTS")
    assert len(store.config_versions) == 2


def test_revoke_host_requires_matching_confirmation(admin, store):
    observe(store, "homologacao", HOST_OK, "rv")
    assert post_host(admin).status_code == 200
    envelope(delete_host(admin, body_host="outro.sintetico.example"), 422, "CONFIRMACAO_DIVERGENTE")
    response = delete_host(admin)
    assert response.status_code == 200, response.text
    assert response.json()["alterada"] is True and response.json()["ambientes"]["homologacao"]["hostsDownload"] == []
    assert store.config_versions[-1]["change"] == "HOST_REVOGADO"
    assert admin.call("GET", "/api/v1/rfb/status").json()["downloadHostConfigurado"] is False
    none = delete_host(admin, versao=3)
    assert none.status_code == 200 and none.json()["alterada"] is False


def test_stale_base_version_is_409_on_every_write(admin, store):
    store.add_config(change="ENDERECOS", subjectEnvironment="producao")
    observe(store, "homologacao", HOST_OK, "st")
    envelope(put_paths(admin), 409, "CONFIG_DESATUALIZADA")
    envelope(post_host(admin), 409, "CONFIG_DESATUALIZADA")
    envelope(delete_host(admin, versao=1), 409, "CONFIG_DESATUALIZADA")
    assert len(store.config_versions) == 2


def test_history_lists_versions_with_author_and_cursor(admin, store):
    assert switch(admin).status_code == 200
    assert put_paths(admin, versao=2).status_code == 200
    admin_id = next(user["id"] for user in store.users.values() if user["role"] == "ADMIN")
    store.user_names[admin_id] = "Admin Sintético"
    page = admin.call("GET", f"{CONFIG_URL}/historico?limite=2").json()
    assert [item["versao"] for item in page["itens"]] == [3, 2] and page["proximo"] == 2
    assert page["itens"][0] == {
        "versao": 3, "alteradaEm": page["itens"][0]["alteradaEm"], "alteracao": "ENDERECOS", "ambiente": "producao",
        "sujeitoAmbiente": "producao", "sujeitoHost": None, "autor": "Admin Sintético",
    }
    rest = admin.call("GET", f"{CONFIG_URL}/historico?antes=2").json()
    assert rest == {"itens": [rest["itens"][0]], "proximo": None}
    assert rest["itens"][0]["alteracao"] == "SEED" and rest["itens"][0]["autor"] is None
    for bad in ("limite=0", "limite=51", "antes=0", "antes=x"):
        assert admin.call("GET", f"{CONFIG_URL}/historico?{bad}").status_code == 422, bad


def test_auxiliary_reads_failing_leave_nulls_but_config_down_is_503(admin, store, monkeypatch):
    async def boom(*_args):
        raise PersistenceError("Persistência indisponível")

    monkeypatch.setattr(store, "rfb_config_pending", boom)
    monkeypatch.setattr(store, "rfb_config_observed_hosts", boom)
    data = admin.call("GET", CONFIG_URL).json()
    assert data["pendentes"] is None and data["ambientes"]["producao"]["hostsObservados"] is None
    store.config_down = True
    envelope(admin.call("GET", CONFIG_URL), 503, "CONFIG_INDISPONIVEL")
    envelope(put_paths(admin), 503, "CONFIG_INDISPONIVEL")
    envelope(admin.call("GET", f"{CONFIG_URL}/historico"), 503, "CONFIG_INDISPONIVEL")


def test_pending_counts_by_environment(admin, store, company):
    put_credential(admin, company)
    assert post_query(admin, company).status_code == 202
    assert admin.call("GET", CONFIG_URL).json()["pendentes"] == {"homologacao": 1, "producao": 0}


def test_operator_and_cross_origin_are_403_on_every_new_route(admin, store, company):
    operator = operator_client(admin)
    observe(store, "homologacao", HOST_OK, "op")
    cross = {"Origin": "https://fora.example"}
    for http, headers in ((operator, None), (admin, cross)):
        envelope(put_paths(http, headers=headers), 403, "FORBIDDEN")
        envelope(post_host(http, headers=headers), 403, "FORBIDDEN")
        envelope(delete_host(http, versao=1, headers=headers), 403, "FORBIDDEN")
        envelope(put_credential(http, company, headers=headers), 403, "FORBIDDEN")
        envelope(http.call("DELETE", credential_url(company), headers=headers), 403, "FORBIDDEN")
    envelope(operator.call("GET", f"{CONFIG_URL}/historico"), 403, "FORBIDDEN")
    envelope(operator.call("GET", credential_url(company)), 403, "FORBIDDEN")
    assert len(store.config_versions) == 1 and store.credentials == []


def test_saving_qas_keeps_production_without_credential(admin, store, company):
    """Regressão principal da 06F-2: gravar em homologacao não cria nem altera a credencial de producao."""
    assert put_credential(admin, company, ambiente="homologacao").json()["situacao"] == "ATIVA"
    prd = admin.call("GET", credential_url(company, "producao")).json()
    assert prd == {"ambiente": "producao", "sigla": "PRD", "situacao": "SEM", "clientIdFinal": None,
                   "atualizadaEm": None}
    assert [(row["environment"], row["state"]) for row in store.credentials] == [("homologacao", "ATIVA")]
    assert admin.call("GET", f"/api/v1/rfb/empresas/{company}/credenciais/demo").status_code == 422
    assert admin.call("GET", f"/api/v1/rfb/empresas/{company}/credencial").status_code == 404, "rota antiga removida"


def test_revoking_production_keeps_the_secret_used_by_qas(admin, store, company, bao):
    put_credential(admin, company, ambiente="homologacao")
    put_credential(admin, company, ambiente="producao")
    assert admin.call("DELETE", credential_url(company, "producao")).status_code == 204
    assert credential_ref(CLIENT_ID) in bao.kv, "a QAS ainda usa a mesma referência"
    assert admin.call("GET", credential_url(company)).json()["situacao"] == "ATIVA"
    assert admin.call("DELETE", credential_url(company)).status_code == 204
    assert bao.kv == {}


def test_version_is_required_and_must_be_a_strict_integer(admin, store, company):
    put_credential(admin, company)
    for versao in (None, "1", 0, 1.0, True):
        body = {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": "11222333"}
        if versao is not None:
            body["versaoConfiguracao"] = versao
        response = admin.call("POST", "/api/v1/rfb/consultas", json=body, headers={"Idempotency-Key": "v"})
        assert response.status_code == 422, versao
    assert store.requests == {}


def test_old_version_repeats_idempotently_but_a_new_key_gets_ambiente_alterado(admin, store, company):
    put_credential(admin, company)
    put_credential(admin, company, ambiente="producao")
    first = post_query(admin, company, key="k-1")
    assert first.status_code == 202
    assert switch(admin).status_code == 200
    repeated = post_query(admin, company, key="k-1")
    assert repeated.status_code == 202 and repeated.json()["jobId"] == first.json()["jobId"]
    reservations = len(store.reservations)
    envelope(post_query(admin, company, key="k-2"), 409, "AMBIENTE_ALTERADO")
    envelope(post_test(admin, company, key="t-2"), 409, "AMBIENTE_ALTERADO")
    assert len(store.requests) == 1 and store.enqueued == {} and len(store.reservations) == reservations
    assert post_query(admin, company, key="k-3", versao=2).status_code == 202


def test_same_environment_new_version_is_config_desatualizada_and_unknown_version_too(admin, store, company):
    put_credential(admin, company)
    store.add_config(homologacaoApiPath="/prr-apuracao-cbs/v3", change="ENDERECOS", subjectEnvironment="homologacao")
    envelope(post_query(admin, company), 409, "CONFIG_DESATUALIZADA")
    envelope(post_query(admin, company, key="x", versao=99), 409, "CONFIG_DESATUALIZADA")
    envelope(post_test(admin, company, versao=99), 409, "CONFIG_DESATUALIZADA")
    assert store.requests == {} and store.enqueued == {} and store.reservations == []


def test_old_version_without_credential_returns_the_version_error_not_sem_credencial(admin, store, company):
    put_credential(admin, company, ambiente="producao")
    assert switch(admin).status_code == 200
    envelope(post_query(admin, company, versao=1), 409, "AMBIENTE_ALTERADO")
    envelope(post_test(admin, company, versao=1), 409, "AMBIENTE_ALTERADO")
    assert switch(admin, ambiente="homologacao", confirmacao="QAS", versao=2).status_code == 200
    envelope(post_query(admin, company, versao=3), 409, "SEM_CREDENCIAL")
