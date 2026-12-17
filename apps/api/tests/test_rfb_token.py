"""SPEC 02D-1 · provedor de token real (OAuth2 client credentials) e configuração do modo real (ADR 013, D3-D5).

Somente dados sintéticos. O endpoint de token é um httpx.MockTransport; nenhum teste abre socket nem contata a
Receita. SPEC 06D: a credencial vem de um leitor assíncrono (o cofre, aqui um falso em memória).
"""
import asyncio
import base64
import json
import logging
import socket
from urllib.parse import parse_qs

import httpx
import pytest

from cbs.cofre import CofreIndisponivel, SegredoAusente
from cbs.persistence import Conflict, Persistence, TokenBudgetExhausted
from cbs.rfb import (
    REAL_REQUIRED_VARIABLES,
    REMOVED_VARIABLES,
    RealRfb,
    RealTokenProvider,
    RfbConfigError,
    RfbConfigUnavailable,
    RfbRealDisabled,
    TokenError,
    build_rfb,
    real_config,
)
from cbs.rfb_download import DEFAULT_MAX_BYTES

CLIENT_ID = "cliente-sintetico-02d"
CLIENT_SECRET = "segredo-sintetico-NAO-LOGAR-02d"
ACCESS_TOKEN = "tokensinteticoNAOLOGAR02d"
TOKEN_URL = "https://api.receitafederal.gov.br/token"
REF = "rfb-" + "1" * 32


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class FakeReservations:
    """Mesma regra do serviço TypeScript: uma renovação em voo (RESERVED < 60 s) e 2 por hora deslizante."""

    def __init__(self, clock: Clock) -> None:
        self.clock = clock
        self.rows: list[dict] = []
        self.payloads: list[dict] = []

    async def reserve_rfb_token(self, environment: str, credential_ref: str, holder: str) -> str:
        self.payloads.append({"environment": environment, "credentialRef": credential_ref, "holder": holder})
        now = self.clock()
        window = [row for row in self.rows if row["scope"] == (environment, credential_ref) and now - row["at"] < 3600]
        if any(row["outcome"] == "RESERVED" and now - row["at"] < 60 for row in window):
            raise Conflict("TOKEN_RENEWAL_IN_PROGRESS")
        if len(window) >= 2:
            raise TokenBudgetExhausted(None)
        reservation = f"res-{len(self.rows) + 1}"
        self.rows.append({"id": reservation, "scope": (environment, credential_ref), "at": now, "outcome": "RESERVED"})
        return reservation

    async def resolve_rfb_token(self, reservation_id: str, outcome: str, holder: str, **http: object) -> None:
        row = next(row for row in self.rows if row["id"] == reservation_id)
        assert row["outcome"] == "RESERVED"
        row["outcome"] = outcome


class FakeVault:
    """Leitor de credencial por referência (o rfb-worker lê o cofre). `error` simula cofre parado ou segredo ausente."""

    def __init__(self) -> None:
        self.reads: list[str] = []
        self.error: Exception | None = None
        self.pairs = {REF: (CLIENT_ID, CLIENT_SECRET)}

    async def ler(self, credential_ref: str) -> tuple[str, str]:
        self.reads.append(credential_ref)
        if self.error is not None:
            raise self.error
        if credential_ref not in self.pairs:
            raise SegredoAusente()
        return self.pairs[credential_ref]


@pytest.fixture
def credentials():
    return FakeVault()


def token_server(posts: list[httpx.Request], expires_in=600, status=200, body=None):
    def handler(request: httpx.Request) -> httpx.Response:
        posts.append(request)
        if status != 200:
            return httpx.Response(status, json={"error": "invalid_client"})
        return httpx.Response(200, json=body if body is not None else {
            "access_token": ACCESS_TOKEN, "token_type": "Bearer", "expires_in": expires_in,
        })

    return httpx.MockTransport(handler)


def provider(credentials, transport, reservations, clock, holder="worker-a") -> RealTokenProvider:
    return RealTokenProvider(
        token_url=TOKEN_URL, credentials=lambda: credentials.ler(REF), credential_ref=REF,
        environment="producao", holder=holder, transport=transport, reservations=reservations, clock=clock,
    )


def test_token_request_is_client_credentials_with_basic_and_without_scope(credentials):
    posts: list[httpx.Request] = []
    clock = Clock()
    tokens = provider(credentials, token_server(posts), FakeReservations(clock), clock)
    assert asyncio.run(tokens.token()) == ACCESS_TOKEN
    [request] = posts
    assert request.method == "POST" and str(request.url) == TOKEN_URL
    assert request.headers["content-type"] == "application/x-www-form-urlencoded"
    assert request.headers["accept"] == "application/json"
    scheme, encoded = request.headers["authorization"].split(" ", 1)
    assert scheme == "Basic"
    assert base64.b64decode(encoded).decode() == f"{CLIENT_ID}:{CLIENT_SECRET}"
    assert parse_qs(request.content.decode()) == {"grant_type": ["client_credentials"]}


def test_two_concurrent_jobs_reuse_one_token(credentials):
    """AT-07/AT-19 (token): dois jobs no mesmo instante = um único POST /token."""
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    tokens = provider(credentials, token_server(posts), reservations, clock)

    async def go():
        return await asyncio.gather(tokens.token(), tokens.token())

    assert asyncio.run(go()) == [ACCESS_TOKEN, ACCESS_TOKEN]
    assert len(posts) == 1
    assert [row["outcome"] for row in reservations.rows] == ["ISSUED"]


def test_expired_token_is_renewed_once_and_third_in_the_hour_is_refused_locally(credentials):
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    tokens = provider(credentials, token_server(posts, expires_in=600), reservations, clock)

    async def go():
        await tokens.token()
        clock.now += 600 - 60  # margem de 60 s: vencido para uso
        renewed = await asyncio.gather(tokens.token(), tokens.token())
        clock.now += 600 - 60
        with pytest.raises(TokenError) as refused:
            await tokens.token()
        return renewed, refused.value

    renewed, refused = asyncio.run(go())
    assert renewed == [ACCESS_TOKEN, ACCESS_TOKEN]
    assert len(posts) == 2  # a terceira na mesma hora não chama o endpoint de token
    assert refused.code == "RFB_TOKEN_COTA_ESGOTADA" and refused.retryable is True


@pytest.mark.parametrize("expires_in, valid_for", [(7200, 3600), (None, 3600), ("600", 3600), (-5, 3600), (120, 120)])
def test_validity_is_min_of_expires_in_and_one_hour_with_60s_margin(credentials, expires_in, valid_for):
    posts: list[httpx.Request] = []
    clock = Clock()
    body = {"access_token": ACCESS_TOKEN, "token_type": "Bearer"}
    if expires_in is not None:
        body["expires_in"] = expires_in
    tokens = provider(credentials, token_server(posts, body=body), FakeReservations(clock), clock)

    async def go():
        await tokens.token()
        clock.now += valid_for - 61
        await tokens.token()
        first = len(posts)
        clock.now += 1
        await tokens.token()
        return first, len(posts)

    assert asyncio.run(go()) == (1, 2)


def test_two_providers_share_one_renewal_in_flight(credentials):
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    release = asyncio.Event()

    async def slow(request: httpx.Request) -> httpx.Response:
        posts.append(request)
        await release.wait()
        return httpx.Response(200, json={"access_token": ACCESS_TOKEN, "token_type": "Bearer", "expires_in": 3600})

    first = provider(credentials, httpx.MockTransport(slow), reservations, clock, holder="worker-a")
    second = provider(credentials, httpx.MockTransport(slow), reservations, clock, holder="worker-b")

    async def go():
        pending = asyncio.create_task(first.token())
        await asyncio.sleep(0.01)
        with pytest.raises(TokenError) as busy:
            await second.token()
        release.set()
        return await pending, busy.value

    token, busy = asyncio.run(go())
    assert token == ACCESS_TOKEN
    assert len(posts) == 1
    assert busy.code == "RFB_TOKEN_RENOVACAO_EM_CURSO" and busy.retryable is True


def test_failed_token_request_consumes_budget_and_is_not_cached(credentials):
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    tokens = provider(credentials, token_server(posts, status=503), reservations, clock)
    with pytest.raises(TokenError) as raised:
        asyncio.run(tokens.token())
    assert raised.value.code == "RFB_TOKEN_INDISPONIVEL" and raised.value.retryable is True
    assert [row["outcome"] for row in reservations.rows] == ["FAILED"]


@pytest.mark.parametrize("status", [400, 401, 403])
def test_rejected_credential_is_not_retryable(credentials, status):
    posts: list[httpx.Request] = []
    clock = Clock()
    tokens = provider(credentials, token_server(posts, status=status), FakeReservations(clock), clock)
    with pytest.raises(TokenError) as raised:
        asyncio.run(tokens.token())
    assert raised.value.code == "RFB_TOKEN_RECUSADO" and raised.value.retryable is False
    assert CLIENT_SECRET not in repr(raised.value)


@pytest.mark.parametrize("body", [
    {"token_type": "Bearer", "expires_in": 600},
    {"access_token": "", "expires_in": 600},
    {"access_token": "com espaco", "expires_in": 600},
    {"access_token": ACCESS_TOKEN, "token_type": "mac"},
    [],
])
def test_malformed_token_response_is_retryable_failure(credentials, body):
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    tokens = provider(credentials, token_server(posts, body=body), reservations, clock)
    with pytest.raises(TokenError) as raised:
        asyncio.run(tokens.token())
    assert raised.value.code == "RFB_TOKEN_INDISPONIVEL"
    assert [row["outcome"] for row in reservations.rows] == ["FAILED"]


def test_401_or_403_from_the_api_never_renews_before_expiry(credentials):
    """O provedor não expõe invalidação: um 401/403 da API não gasta outro token do orçamento."""
    posts: list[httpx.Request] = []
    clock = Clock()
    tokens = provider(credentials, token_server(posts, expires_in=3600), FakeReservations(clock), clock)

    async def go():
        await tokens.token()
        clock.now += 1800
        return await tokens.token()

    assert asyncio.run(go()) == ACCESS_TOKEN
    assert len(posts) == 1
    assert not hasattr(tokens, "invalidate")


def test_logs_and_reservation_payloads_never_carry_secret_or_token(credentials, caplog):
    caplog.set_level(logging.DEBUG)
    persisted: list[bytes] = []

    def persistence(request: httpx.Request) -> httpx.Response:
        persisted.append(request.content)
        if request.url.path.endswith("/outcome"):
            return httpx.Response(200, json={"id": "11111111-1111-4111-8111-111111111111", "outcome": "ISSUED"})
        return httpx.Response(201, json={"reservationId": "11111111-1111-4111-8111-111111111111"})

    store = Persistence("http://persistencia.invalid", "token-servico-sintetico-0000000",
                        transport=httpx.MockTransport(persistence))
    posts: list[httpx.Request] = []
    tokens = provider(credentials, token_server(posts), store, Clock())
    assert asyncio.run(tokens.token()) == ACCESS_TOKEN
    assert len(persisted) == 2
    for body in persisted:
        decoded = json.loads(body)
        # SPEC 06G: o desfecho pode levar httpStatus, motivo e jobId (nunca token, segredo ou corpo).
        assert set(decoded) <= {"environment", "credentialRef", "holder", "outcome", "httpStatus", "motivo", "jobId"}
    joined = b"".join(persisted).decode() + caplog.text + repr(tokens)
    for secret in (CLIENT_SECRET, ACCESS_TOKEN, CLIENT_ID):
        assert secret not in joined


# ---- Configuração do modo real (D3): falha fechada, citando só o nome da variável. ----

@pytest.fixture
def no_network(monkeypatch):
    attempts: list[tuple] = []
    original = socket.socket

    def blocked(*args, **kwargs):
        attempts.append(args)
        raise AssertionError("rede bloqueada no teste")

    class InetBlocked(original):
        def __init__(self, family=-1, *args, **kwargs):
            if family in (socket.AF_INET, socket.AF_INET6, -1):
                blocked(family)
            super().__init__(family, *args, **kwargs)

    monkeypatch.setattr(socket, "socket", InetBlocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    return attempts


def real_env(credentials=None) -> dict[str, str]:
    """SPEC 06F: na implantação ficam só o modo, a trava e o método de autenticação; ambiente, caminhos e hosts de
    download vêm do banco (RfbConfigVersion), lidos por job."""
    return {
        "CBS_RFB_MODE": "real",
        "CBS_RFB_REAL_ENABLED": "true",
        "CBS_RFB_TOKEN_AUTH": "basic",
    }


class FakeConfig:
    """Leitura da configuração (persistência falsa): seed v1 da migration 202612150001."""

    def __init__(self) -> None:
        self.reads = 0

    async def rfb_config_current(self) -> dict:
        self.reads += 1
        return {
            "version": 1, "activeEnvironment": "homologacao",
            "homologacaoApiPath": "/prr-apuracao-cbs/v2", "homologacaoTokenPath": "/token",
            "producaoApiPath": "/apuracao-cbs/v2", "producaoTokenPath": "/token",
            "homologacaoDownloadHosts": [], "producaoDownloadHosts": [], "change": "SEED", "actorUserId": None,
        }

    async def rfb_config_version(self, version: int) -> dict:
        raise AssertionError("o job do seed (versão 1) não relê a versão")


def build(env, credentials, source=None):
    return build_rfb(env, reservations=FakeReservations(Clock()), holder="worker-a", credentials=credentials.ler,
                     config_source=source or FakeConfig())


def real_rfb(credentials, transport, reservations, clock=None) -> RealRfb:
    return RealRfb(source=FakeConfig(), transport=transport, object_transport=transport, resolver=None,
                   reservations=reservations, credentials=credentials.ler, holder="rfb-worker-1",
                   max_bytes=DEFAULT_MAX_BYTES, clock=clock or Clock())


def test_required_variables_match_adr_018():
    """SPEC 06F: na implantação só o método de autenticação é obrigatório; o resto veio para o banco."""
    assert set(REAL_REQUIRED_VARIABLES) == {"CBS_RFB_TOKEN_AUTH"}
    assert {"CBS_RFB_AMBIENTE", "CBS_RFB_DOWNLOAD_HOSTS"} <= set(REMOVED_VARIABLES)


def test_real_mode_has_no_fixed_client_and_resolves_each_job(credentials, no_network):
    """Sem cliente fixo no modo real: cada job resolve ambiente e caminhos na configuração vigente."""
    assert real_config(real_env(credentials)).max_bytes == DEFAULT_MAX_BYTES
    source = FakeConfig()
    components = build(real_env(credentials), credentials, source)
    assert components.client is None and components.downloader is None and components.environment is None
    assert isinstance(components.real, RealRfb)
    qas, qas_downloader = asyncio.run(components.real.for_job("homologacao", None))
    prod, _ = asyncio.run(components.real.for_job("producao", None))
    assert qas.base_url == "https://api.receitafederal.gov.br/prr-apuracao-cbs/v2"
    assert prod.base_url == "https://api.receitafederal.gov.br/apuracao-cbs/v2"
    assert "/prr-" not in prod.base_url, "produção nunca usa prr"
    assert qas_downloader.allowed_hosts == frozenset(), "seed sem host autorizado: nada é baixado"
    assert source.reads == 2, "configuração lida a cada job, sem cache"
    assert no_network == []


def test_job_token_goes_to_the_fixed_receita_origin(credentials):
    posts: list[httpx.Request] = []
    clock = Clock()
    rfb = real_rfb(credentials, token_server(posts), FakeReservations(clock), clock)
    client, _ = asyncio.run(rfb.for_job("homologacao", None))
    assert asyncio.run(client.token(REF)) == ACCESS_TOKEN
    [request] = posts
    assert str(request.url) == TOKEN_URL


@pytest.mark.parametrize("environment", ["demo", "PRODUCAO", "homologação", "qas", " ", None])
def test_unknown_job_environment_makes_zero_requests(credentials, environment, no_network):
    rfb = real_rfb(credentials, token_server([]), FakeReservations(Clock()))
    with pytest.raises(RfbConfigUnavailable):
        asyncio.run(rfb.for_job(environment, None))
    assert credentials.reads == [] and no_network == []


def test_real_mode_without_vault_fails_closed(no_network):
    with pytest.raises(RfbConfigError, match="CBS_COFRE_ADDR"):
        build_rfb(real_env(), reservations=FakeReservations(Clock()), holder="worker-a", config_source=FakeConfig())
    assert no_network == []


@pytest.mark.parametrize("variable, value", [
    ("CBS_RFB_ENVIRONMENT", "producao"),
    ("CBS_RFB_BASE_URL", "https://api.receitafederal.gov.br/apuracao-cbs/v2"),
    ("CBS_RFB_TOKEN_URL", "https://api.receitafederal.gov.br/token"),
    ("CBS_RFB_API_HOSTS", "api.receitafederal.gov.br"),
    ("CBS_RFB_AMBIENTE", "producao"),
    ("CBS_RFB_AMBIENTE", "homologacao"),
    ("CBS_RFB_AMBIENTE", ""),
    ("CBS_RFB_DOWNLOAD_HOSTS", "objetos.sintetico.example"),
    ("CBS_RFB_DOWNLOAD_HOSTS", ""),
])
def test_removed_variables_fail_closed(credentials, variable, value, no_network):
    """Configuração de implantação antiga (ou que foi para o banco) não pode apontar silenciosamente para outro
    ambiente ou host: presente, mesmo vazia, falha na partida citando só o nome."""
    env = real_env(credentials)
    env[variable] = value
    with pytest.raises(RfbConfigError) as raised:
        build(env, credentials)
    assert variable in str(raised.value)
    assert not value or value not in str(raised.value)
    assert no_network == []


@pytest.mark.parametrize("variable", sorted(REAL_REQUIRED_VARIABLES))
def test_each_missing_variable_fails_closed_citing_only_its_name(credentials, variable, no_network):
    env = real_env(credentials)
    value = env.pop(variable)
    with pytest.raises(RfbConfigError) as raised:
        build(env, credentials)
    assert variable in str(raised.value)
    assert value not in str(raised.value) or value in ("basic",)
    assert no_network == []


@pytest.mark.parametrize("variable, value", [
    ("CBS_RFB_TOKEN_AUTH", "post"),
    ("CBS_RFB_DOWNLOAD_MAX_BYTES", "muito"),
])
def test_invalid_values_fail_closed(credentials, variable, value, no_network):
    env = real_env(credentials)
    env[variable] = value
    with pytest.raises(RfbConfigError) as raised:
        build(env, credentials)
    assert variable in str(raised.value) and value not in str(raised.value)
    assert no_network == []


def test_real_mode_stays_off_without_the_flag(credentials, no_network):
    env = real_env(credentials)
    env["CBS_RFB_REAL_ENABLED"] = "1"
    with pytest.raises(RfbRealDisabled):
        build(env, credentials)
    env.pop("CBS_RFB_REAL_ENABLED")
    with pytest.raises(RfbRealDisabled):
        build(env, credentials)
    assert no_network == []


def test_simulated_mode_only_serves_demo_jobs():
    components = build_rfb({"CBS_RFB_MODE": "simulado", "CBS_RFB_SIM_SEED": "semente-sintetica"})
    assert components.environment == "demo" and components.real is None


# ---- SPEC 06D · credencial do cofre e um provedor por referência ----

def test_vault_unavailable_does_not_spend_token_budget(credentials):
    """O cofre é lido ANTES da reserva: cofre parado = retentável, sem reserva e sem POST /token."""
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    credentials.error = CofreIndisponivel()
    tokens = provider(credentials, token_server(posts), reservations, clock)
    with pytest.raises(TokenError) as raised:
        asyncio.run(tokens.token())
    assert raised.value.code == "RFB_COFRE_INDISPONIVEL" and raised.value.retryable is True
    assert reservations.rows == [] and posts == []


def test_missing_secret_is_terminal_without_http(credentials):
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    credentials.error = SegredoAusente()
    tokens = provider(credentials, token_server(posts), reservations, clock)
    with pytest.raises(TokenError) as raised:
        asyncio.run(tokens.token())
    assert raised.value.code == "RFB_CREDENCIAL_INDISPONIVEL" and raised.value.retryable is False
    assert reservations.rows == [] and posts == []


def test_one_provider_per_environment_token_path_and_reference_reuses_the_token(credentials):
    """Teste de conexão e consulta da mesma credencial reusam o token (um POST); outra referência tem o seu.
    SPEC 06F: a chave do cache é (ambiente, caminho do token, referência)."""
    posts: list[httpx.Request] = []
    clock = Clock()
    reservations = FakeReservations(clock)
    other = "rfb-" + "2" * 32
    credentials.pairs[other] = ("outro-cliente-sintetico", "outro-segredo-sintetico")
    rfb = real_rfb(credentials, token_server(posts), reservations, clock)
    first = rfb.provider("producao", "/token", TOKEN_URL, REF)
    assert rfb.provider("producao", "/token", TOKEN_URL, REF) is first
    assert rfb.provider("homologacao", "/token", TOKEN_URL, REF) is not first
    assert rfb.provider("producao", "/oauth2/token", TOKEN_URL, REF) is not first

    async def go():
        return [await first.token(), await rfb.provider("producao", "/token", TOKEN_URL, REF).token(),
                await rfb.provider("producao", "/token", TOKEN_URL, other).token()]

    assert asyncio.run(go()) == [ACCESS_TOKEN] * 3
    assert len(posts) == 2
    assert [payload["credentialRef"] for payload in reservations.payloads] == [REF, other]
    assert credentials.reads == [REF, other], "token em cache não relê o cofre"
    assert CLIENT_SECRET not in repr(rfb) and ACCESS_TOKEN not in repr(rfb)


@pytest.mark.parametrize("ref", ["cred-sintetica-01", "rfb-" + "A" * 32, "", None])
def test_provider_refuses_reference_outside_the_format(credentials, ref):
    rfb = real_rfb(credentials, token_server([]), FakeReservations(Clock()))
    with pytest.raises(TokenError) as raised:
        rfb.provider("producao", "/token", TOKEN_URL, ref)
    assert raised.value.code == "RFB_CREDENCIAL_INDISPONIVEL" and raised.value.retryable is False
    assert credentials.reads == []
