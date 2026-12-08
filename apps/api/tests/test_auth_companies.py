import asyncio
import uuid
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest

from cbs import auth
from cbs.main import app
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, get_persistence
from cbs.security import hash_password, normalize_cnpj, valid_cnpj, verify_password

PASSWORD = "senha-sintetica-123"
CNPJ = "11.222.333/0001-81"


class FakeStore(Persistence):
    """Persistência em memória com a mesma semântica de conflitos do serviço Prisma."""

    def __init__(self) -> None:
        super().__init__("http://fake", "fake")
        self.users: dict[str, dict[str, Any]] = {}
        self.sessions: dict[str, str] = {}
        self.companies: dict[str, dict[str, Any]] = {}
        self.keys: dict[str, dict[str, Any]] = {}
        self.secrets: dict[str, str] = {}
        self.down = False

    def _check(self) -> None:
        if self.down:
            raise PersistenceError("down")

    async def user_count(self):
        self._check()
        return len(self.users)

    async def list_users(self):
        return [{k: v for k, v in u.items() if k != "passwordHash"} for u in self.users.values()]

    async def user_by_email(self, email):
        self._check()
        return next((u for u in self.users.values() if u["email"] == email), None)

    async def create_user(self, data):
        self._check()
        if data.get("bootstrapOnly") and self.users:
            raise Conflict("BOOTSTRAP_CLOSED")
        if any(u["email"] == data["email"] for u in self.users.values()):
            raise Conflict("EMAIL_EXISTS")
        user = {"id": str(uuid.uuid4()), "active": True, **{k: v for k, v in data.items() if k != "bootstrapOnly"}}
        self.users[user["id"]] = user
        return {k: v for k, v in user.items() if k != "passwordHash"}

    async def create_session(self, user_id, token_hash, expires_at):
        self.sessions[token_hash] = user_id

    async def session_user(self, token_hash):
        user = self.users.get(self.sessions.get(token_hash, ""))
        return {k: v for k, v in user.items() if k != "passwordHash"} if user else None

    async def delete_session(self, token_hash):
        self.sessions.pop(token_hash, None)

    async def list_companies(self):
        return [{**c, "activeKeys": sum(1 for k in self.keys.values() if k["companyId"] == c["id"] and not k["revokedAt"])}
                for c in self.companies.values()]

    async def create_company(self, cnpj, legal_name):
        if any(c["cnpj"] == cnpj for c in self.companies.values()):
            raise Conflict("CNPJ_EXISTS")
        company = {"id": str(uuid.uuid4()), "cnpj": cnpj, "legalName": legal_name, "createdAt": datetime.now(UTC).isoformat()}
        self.companies[company["id"]] = company
        return {**company, "activeKeys": 0}

    async def list_api_keys(self, company_id):
        if company_id not in self.companies:
            raise NotFound()
        return [k for k in self.keys.values() if k["companyId"] == company_id]

    async def create_api_key(self, company_id, data):
        if company_id not in self.companies:
            raise NotFound()
        key = {"id": str(uuid.uuid4()), "companyId": company_id, "label": data["label"], "environment": data["environment"],
               "lastFour": data["secret"][-4:], "createdAt": datetime.now(UTC).isoformat(), "revokedAt": None}
        self.keys[key["id"]] = key
        self.secrets[key["id"]] = data["secret"]
        return {k: v for k, v in key.items() if k != "companyId"}

    async def revoke_api_key(self, company_id, key_id):
        key = self.keys.get(key_id)
        if not key or key["companyId"] != company_id or key["revokedAt"]:
            raise NotFound()
        key["revokedAt"] = datetime.now(UTC).isoformat()


@pytest.fixture
def store():
    fake = FakeStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


class Client:
    def __init__(self) -> None:
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    def call(self, method: str, path: str, **kwargs) -> httpx.Response:
        async def run():
            return await self.http.request(method, path, **kwargs)
        return asyncio.run(run())


@pytest.fixture
def client(store):
    return Client()


def register(client: Client, email="admin@exemplo.test") -> httpx.Response:
    return client.call("POST", "/api/auth/register", json={"name": "Admin Sintético", "email": email, "password": PASSWORD})


def test_password_hash_roundtrip_and_salting():
    first, second = hash_password(PASSWORD), hash_password(PASSWORD)
    assert first != second and PASSWORD not in first
    assert verify_password(PASSWORD, first) and not verify_password("outra-senha-123", first)
    assert not verify_password(PASSWORD, "lixo")


@pytest.mark.parametrize("value, expected", [
    (CNPJ, True),
    ("11222333000180", False),
    ("00000000000000", False),
    ("1122233300018", False),
    ("12ABC34501DE35", True),
    ("12ABC34501DE34", False),
])
def test_cnpj_validation_covers_numeric_and_alphanumeric(value, expected):
    assert valid_cnpj(normalize_cnpj(value)) is expected


def test_dashboard_requires_session(client):
    assert client.call("GET", "/api/demo/dashboard").status_code == 401


def test_first_admin_registers_once_and_gets_session(client, store):
    assert client.call("GET", "/api/auth/bootstrap").json() == {"registrationOpen": True}
    response = register(client)
    assert response.status_code == 201
    assert response.json()["role"] == "ADMIN" and "passwordHash" not in response.json()
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie
    assert client.call("GET", "/api/auth/bootstrap").json() == {"registrationOpen": False}
    assert client.call("GET", "/api/auth/me").json()["email"] == "admin@exemplo.test"
    assert client.call("GET", "/api/demo/dashboard").status_code == 200
    assert register(Client(), "outro@exemplo.test").status_code == 403
    assert next(iter(store.sessions)) != client.http.cookies.get("cbs_session")  # somente o hash é persistido


def test_registration_validates_input_without_echoing_values(client):
    response = client.call("POST", "/api/auth/register", json={"name": "A", "email": "sem-arroba", "password": "curta"})
    assert response.status_code == 422
    assert "curta" not in response.text
    assert set(response.json()["fields"]) == {"email", "password"}


def test_login_logout_and_uniform_failures(client):
    register(client)
    other = Client()
    bad_password = other.call("POST", "/api/auth/login", json={"email": "admin@exemplo.test", "password": "errada-errada"})
    unknown = other.call("POST", "/api/auth/login", json={"email": "ninguem@exemplo.test", "password": PASSWORD})
    assert bad_password.status_code == unknown.status_code == 401
    assert bad_password.json() == unknown.json()
    ok = other.call("POST", "/api/auth/login", json={"email": " ADMIN@exemplo.test ", "password": PASSWORD})
    assert ok.status_code == 200
    assert other.call("POST", "/api/auth/logout").status_code == 204
    assert other.call("GET", "/api/auth/me").status_code == 401


def test_login_is_rate_limited_per_email(client):
    register(client)
    for _ in range(auth.MAX_FAILURES):
        assert client.call("POST", "/api/auth/login", json={"email": "admin@exemplo.test", "password": "errada-errada"}).status_code == 401
    blocked = client.call("POST", "/api/auth/login", json={"email": "admin@exemplo.test", "password": PASSWORD})
    assert blocked.status_code == 429


def test_only_admin_creates_users_and_duplicates_conflict(client):
    register(client)
    created = client.call("POST", "/api/users", json={"name": "Operadora", "email": "op@exemplo.test", "password": PASSWORD})
    assert created.status_code == 201 and created.json()["role"] == "OPERADOR"
    assert client.call("POST", "/api/users", json={"name": "Dup", "email": "op@exemplo.test", "password": PASSWORD}).status_code == 409
    operator = Client()
    operator.call("POST", "/api/auth/login", json={"email": "op@exemplo.test", "password": PASSWORD})
    assert operator.call("GET", "/api/users").status_code == 403
    assert operator.call("POST", "/api/companies", json={"cnpj": CNPJ, "legalName": "X"}).status_code == 403
    assert operator.call("GET", "/api/companies").status_code == 200
    assert Client().call("GET", "/api/users").status_code == 401


def test_company_cnpj_is_normalized_text_and_unique(client):
    register(client)
    created = client.call("POST", "/api/companies", json={"cnpj": CNPJ, "legalName": "  Empresa Sintética Ltda  "})
    assert created.status_code == 201
    assert created.json()["cnpj"] == "11222333000181" and created.json()["legalName"] == "Empresa Sintética Ltda"
    assert client.call("POST", "/api/companies", json={"cnpj": "11222333000181", "legalName": "Outra"}).status_code == 409
    invalid = client.call("POST", "/api/companies", json={"cnpj": "11.222.333/0001-80", "legalName": "Outra"})
    assert invalid.status_code == 422 and "CNPJ inválido" in invalid.json()["detail"]


def test_api_key_secret_is_never_returned(client, store):
    register(client)
    company = client.call("POST", "/api/companies", json={"cnpj": CNPJ, "legalName": "Empresa"}).json()
    secret = "chave-sintetica-ABCD1234"
    created = client.call("POST", f"/api/companies/{company['id']}/api-keys",
                          json={"label": "Integra", "environment": "homologacao", "secret": secret})
    assert created.status_code == 201
    listing = client.call("GET", f"/api/companies/{company['id']}/api-keys")
    for body in (created.text, listing.text):
        assert secret not in body and "secret" not in body.lower().replace("secretciphertext", "")
    assert created.json()["lastFour"] == "1234"
    assert client.call("GET", "/api/companies").json()[0]["activeKeys"] == 1
    revoke = client.call("DELETE", f"/api/companies/{company['id']}/api-keys/{created.json()['id']}")
    assert revoke.status_code == 204
    assert client.call("DELETE", f"/api/companies/{company['id']}/api-keys/{created.json()['id']}").status_code == 404
    assert client.call("GET", "/api/companies").json()[0]["activeKeys"] == 0


def test_api_key_rejects_bad_environment_and_unknown_company(client):
    register(client)
    body = {"label": "K", "environment": "dev", "secret": "chave-sintetica-1"}
    company = client.call("POST", "/api/companies", json={"cnpj": CNPJ, "legalName": "Empresa"}).json()
    assert client.call("POST", f"/api/companies/{company['id']}/api-keys", json=body).status_code == 422
    body["environment"] = "producao"
    assert client.call("POST", f"/api/companies/{uuid.uuid4()}/api-keys", json=body).status_code == 404
    assert client.call("POST", "/api/companies/nao-e-uuid/api-keys", json=body).status_code == 422


def test_cross_origin_writes_are_rejected(client):
    response = client.call("POST", "/api/auth/login", json={"email": "a@b.co", "password": "x"},
                           headers={"Origin": "http://evil.example"})
    assert response.status_code == 403


def test_persistence_outage_is_a_503_not_a_500(client, store):
    store.down = True
    assert client.call("GET", "/api/auth/bootstrap").status_code == 503
