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


# SPEC 06A: raízes sintéticas que a suíte anterior à 06A lê em ambientes reais. Sem `estrito`, todo usuário do fake
# tem OPERACAO nelas e nas raízes das empresas cadastradas (o comportamento antigo de "toda sessão lê tudo"); os testes
# de acesso (test_acesso_empresa.py) ligam `estrito` e declaram os vínculos um a um.
ACESSOS_PADRAO = ("00123456", "00999999", "99900001", "99900002", "SIMCICLO", "12345678")


class FakeStore(Persistence):
    """Persistência em memória com a mesma semântica de conflitos do serviço Prisma."""

    def __init__(self, estrito: bool = False) -> None:
        super().__init__("http://fake", "fake")
        self.estrito = estrito
        self.vinculos: dict[str, dict[str, str]] = {}
        self.auditoria: list[dict[str, Any]] = []
        self.auditoria_fora = False
        self.users: dict[str, dict[str, Any]] = {}
        self.sessions: dict[str, str] = {}
        self.companies: dict[str, dict[str, Any]] = {}
        self.keys: dict[str, dict[str, Any]] = {}
        self.secrets: dict[str, str] = {}
        self.codigos_sap: dict[str, str] = {}  # raiz -> código (SPEC 03C F2)
        self.down = False

    def _check(self) -> None:
        if self.down:
            raise PersistenceError("down")

    async def user_count(self):
        self._check()
        return len(self.users)

    def acessos(self, user_id: str) -> list[dict[str, str]]:
        if not self.estrito:
            raizes = {*ACESSOS_PADRAO, *(c["cnpj"][:8] for c in self.companies.values())}
            padrao = {raiz: "OPERACAO" for raiz in raizes}
            return [{"baseCnpj": r, "papel": p} for r, p in sorted({**padrao, **self.vinculos.get(user_id, {})}.items())]
        return [{"baseCnpj": r, "papel": p} for r, p in sorted(self.vinculos.get(user_id, {}).items())]

    def _public(self, user: dict[str, Any]) -> dict[str, Any]:
        return {**{k: v for k, v in user.items() if k != "passwordHash"}, "acessos": self.acessos(user["id"])}

    async def list_users(self):
        return [self._public(u) for u in self.users.values()]

    async def user_by_email(self, email):
        self._check()
        user = next((u for u in self.users.values() if u["email"] == email), None)
        return None if user is None else {**user, "acessos": self.acessos(user["id"])}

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
        return self._public(user) if user else None

    async def delete_session(self, token_hash):
        self.sessions.pop(token_hash, None)

    async def list_companies(self):
        return [{**c, "activeKeys": sum(1 for k in self.keys.values() if k["companyId"] == c["id"] and not k["revokedAt"]),
                 "sapCode": self.codigos_sap.get(c["cnpj"][:8])}
                for c in self.companies.values()]

    async def set_sap_code(self, company_id, code):
        if company_id not in self.companies:
            raise NotFound()
        raiz = self.companies[company_id]["cnpj"][:8]
        if any(valor == code and outra != raiz for outra, valor in self.codigos_sap.items()):
            raise Conflict("SAP_CODE_EXISTS")
        self.codigos_sap[raiz] = code
        return {"baseCnpj": raiz, "sapCode": code}

    async def create_company(self, cnpj, legal_name, grant_to_user_id=None):
        if any(c["cnpj"] == cnpj for c in self.companies.values()):
            raise Conflict("CNPJ_EXISTS")
        company = {"id": str(uuid.uuid4()), "cnpj": cnpj, "legalName": legal_name, "createdAt": datetime.now(UTC).isoformat()}
        self.companies[company["id"]] = company
        if grant_to_user_id is not None:
            self.vinculos.setdefault(grant_to_user_id, {}).setdefault(cnpj[:8], "OPERACAO")
        return {**company, "activeKeys": 0, "sapCode": self.codigos_sap.get(cnpj[:8])}

    # ---- SPEC 06A: vínculos e trilha (mesma semântica do serviço: raiz sem empresa = 422, usuário inexistente = 404)

    async def list_access(self):
        raizes: dict[str, list[str]] = {}
        for company in self.companies.values():
            raizes.setdefault(company["cnpj"][:8], []).append(company["legalName"])
        return {"empresas": [{"baseCnpj": r, "razoes": sorted(n)} for r, n in sorted(raizes.items())],
                "vinculos": [{"userId": u, "baseCnpj": r, "papel": p, "grantedAt": datetime.now(UTC).isoformat()}
                             for u, roots in self.vinculos.items() for r, p in sorted(roots.items())]}

    async def set_access(self, user_id, base_cnpj, papel, actor_user_id):
        from cbs.persistence import Rejected

        if user_id not in self.users:
            raise NotFound()
        if not any(c["cnpj"][:8] == base_cnpj for c in self.companies.values()):
            raise Rejected("ROOT_WITHOUT_COMPANY")
        if self.vinculos.get(user_id, {}).get(base_cnpj) != papel:
            self.vinculos.setdefault(user_id, {})[base_cnpj] = papel
            self.auditoria.append({"userId": actor_user_id, "acao": "CONCESSAO", "baseCnpj": base_cnpj,
                                   "alvoUserId": user_id, "papel": papel})
        return {"userId": user_id, "baseCnpj": base_cnpj, "papel": papel, "grantedAt": datetime.now(UTC).isoformat()}

    async def revoke_access(self, user_id, base_cnpj, actor_user_id):
        if self.vinculos.get(user_id, {}).pop(base_cnpj, None) is not None:
            self.auditoria.append({"userId": actor_user_id, "acao": "REVOGACAO", "baseCnpj": base_cnpj,
                                   "alvoUserId": user_id, "papel": None})

    async def access_audit(self, event, correlation_id=None):
        if self.auditoria_fora:
            raise PersistenceError("auditoria fora")
        self.auditoria.append({**event, "correlationId": correlation_id})

    async def list_api_keys(self, company_id):
        if company_id not in self.companies:
            raise NotFound()
        return [k for k in self.keys.values() if k["companyId"] == company_id]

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


def test_logout_invalidates_the_session_for_a_replayed_cookie(client, store):
    """O cliente descarta o cookie no logout; aqui o mesmo valor é reapresentado para provar a invalidação no servidor."""
    register(client)
    replayed = {"Cookie": f"{auth.COOKIE}={client.http.cookies[auth.COOKIE]}"}
    assert Client().call("GET", "/api/auth/me", headers=replayed).status_code == 200
    assert client.call("POST", "/api/auth/logout").status_code == 204
    assert store.sessions == {}
    assert Client().call("GET", "/api/auth/me", headers=replayed).status_code == 401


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


def test_legacy_api_keys_are_listed_and_revoked_but_no_longer_created(client, store):
    """SPEC 06D: cadastro de chave nova saiu (a credencial da Receita vai ao cofre); as antigas seguem visíveis e
    revogáveis, sem segredo na resposta."""
    register(client)
    company = client.call("POST", "/api/companies", json={"cnpj": CNPJ, "legalName": "Empresa"}).json()
    secret = "chave-sintetica-ABCD1234"
    key_id = str(uuid.uuid4())
    store.keys[key_id] = {"id": key_id, "companyId": company["id"], "label": "Integra", "environment": "homologacao",
                          "lastFour": secret[-4:], "createdAt": datetime.now(UTC).isoformat(), "revokedAt": None}
    created = client.call("POST", f"/api/companies/{company['id']}/api-keys",
                          json={"label": "Integra", "environment": "homologacao", "secret": secret})
    assert created.status_code == 405
    listing = client.call("GET", f"/api/companies/{company['id']}/api-keys")
    assert secret not in listing.text and listing.json()[0]["lastFour"] == "1234"
    assert client.call("GET", "/api/companies").json()[0]["activeKeys"] == 1
    assert client.call("DELETE", f"/api/companies/{company['id']}/api-keys/{key_id}").status_code == 204
    assert client.call("DELETE", f"/api/companies/{company['id']}/api-keys/{key_id}").status_code == 404
    assert client.call("GET", "/api/companies").json()[0]["activeKeys"] == 0



def test_cross_origin_writes_are_rejected(client):
    response = client.call("POST", "/api/auth/login", json={"email": "a@b.co", "password": "x"},
                           headers={"Origin": "http://evil.example"})
    assert response.status_code == 403


def test_persistence_outage_is_a_503_not_a_500(client, store):
    store.down = True
    assert client.call("GET", "/api/auth/bootstrap").status_code == 503
