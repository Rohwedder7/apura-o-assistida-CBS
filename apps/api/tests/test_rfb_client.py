"""SPEC 02A · adaptador da Receita (RfbClient) sobre transporte simulado.

Somente dados sintéticos. Nenhum teste abre socket: o transporte é httpx.MockTransport e, nos testes da fábrica,
o socket é bloqueado para provar que nada sai para a rede.
"""
import asyncio
import json
import socket

import httpx
import pytest

from cbs.rfb import (
    FEED_PATHS,
    REQUEST_TIMEOUT,
    SIMULATED_BASE_URL,
    Opened,
    OpenRejected,
    RateLimited,
    RfbClient,
    RfbConfigError,
    RfbDownloadError,
    RfbRealDisabled,
    RfbStatusError,
    SimulatedTokenProvider,
    Status,
    UncertainOpen,
    build_rfb_client,
)
from cbs.syncs import backoff_seconds

BASE = "99900001"
MARKER = "MARCADOR-SINTETICO-02A"


def run(coroutine):
    return asyncio.run(coroutine)


def client_with(handler) -> RfbClient:
    return RfbClient(SIMULATED_BASE_URL, httpx.MockTransport(handler), SimulatedTokenProvider())


def open_with(handler, feed: str = "DEBITOS"):
    client = client_with(handler)

    async def go():
        return await client.open(feed, BASE, await client.token("cred-sintetica-01"))

    return run(go())


def created(body) -> httpx.Response:
    return httpx.Response(201, json=body)


def test_post_sends_bearer_and_exact_body():
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return created({"tiqueteSolicitacao": "tq-sintetico-1", "tEASegundos": 120, "situacao": "PENDENTE"})

    outcome = open_with(handler)
    assert outcome == Opened(ticket="tq-sintetico-1", eta_seconds=120)
    [request] = seen
    assert request.method == "POST"
    assert str(request.url) == f"{SIMULATED_BASE_URL}/debitos/{BASE}"
    assert request.headers["authorization"] == f"Bearer {SimulatedTokenProvider.BEARER}"
    assert request.headers["content-type"] == "application/json"
    assert request.content == b'{"urlRetorno":""}'
    assert json.loads(request.content) == {"urlRetorno": ""}


@pytest.mark.parametrize("feed", sorted(FEED_PATHS))
def test_each_feed_has_its_own_path(feed):
    seen: list[str] = []

    def handler(request):
        seen.append(request.url.path)
        return created({"tiqueteSolicitacao": "tq-1", "tEASegundos": 10})

    open_with(handler, feed)
    assert seen == [f"/apuracao-cbs/v2/{FEED_PATHS[feed]}/{BASE}"]


def test_eta_minus_one_becomes_unknown():
    outcome = open_with(lambda _r: created({"tiqueteSolicitacao": "tq-1", "tEASegundos": -1, "situacao": "PENDENTE"}))
    assert outcome == Opened(ticket="tq-1", eta_seconds=None)


@pytest.mark.parametrize("response", [
    created({"tiqueteSolicitacao": "tq-1", "tEASegundos": 5, "situacao": "OUTRA"}),
    created({"tEASegundos": 5, "situacao": "PENDENTE"}),
    created({"tiqueteSolicitacao": "", "tEASegundos": 5}),
    created({"tiqueteSolicitacao": "tq com espaço", "tEASegundos": 5}),
    created({"tiqueteSolicitacao": 123, "tEASegundos": 5}),
    created([]),
    httpx.Response(201),
    httpx.Response(201, content=b"nao-json"),
    httpx.Response(200, json={"tiqueteSolicitacao": "tq-1", "tEASegundos": 5}),
    httpx.Response(302, headers={"location": "https://outro.invalid/"}),
])
def test_ambiguous_success_is_uncertain(response):
    assert isinstance(open_with(lambda _r: response), UncertainOpen)


@pytest.mark.parametrize("status, code", [
    (400, "RFB_REQUISICAO_INVALIDA"), (401, "RFB_NAO_AUTORIZADO"), (403, "RFB_ACESSO_NEGADO"),
])
def test_definitive_rejection(status, code):
    outcome = open_with(lambda _r: httpx.Response(status, json={"mensagem": MARKER}))
    assert outcome == OpenRejected(error_code=code, http_status=status)
    assert MARKER not in repr(outcome)


@pytest.mark.parametrize("status, code", [(400, "RFB_REQUISICAO_INVALIDA"), (401, "RFB_NAO_AUTORIZADO")])
def test_open_rejection_keeps_sanitized_remote_code_and_drops_message(status, code):
    """SPEC 02D (D6): codigoErro só se casar com o padrão; mensagemErro é descartada."""
    body = {"codigoErro": "CNPJ_INVALIDO", "mensagemErro": MARKER}
    outcome = open_with(lambda _r: httpx.Response(status, json=body))
    assert outcome == OpenRejected(error_code=code, remote_code="CNPJ_INVALIDO", http_status=status)
    assert MARKER not in repr(outcome)


@pytest.mark.parametrize("raw, kept", [
    ("NAO_AUTORIZADO", "NAO_AUTORIZADO"), ("401", "401"), (401, "401"), ("123456", "123456"),
    ("1234567", None), ("minusculo", None), ("_COMECA", None), ("A" * 65, None), ("COM ESPACO", None),
    ("NAO\nLOG", None), (True, None), (None, None), ("", None), ({"x": 1}, None), ("ÇÃO", None),
])
def test_remote_code_pattern(raw, kept):
    outcome = open_with(lambda _r: httpx.Response(400, json={"codigoErro": raw, "mensagemErro": MARKER}))
    assert outcome == OpenRejected(error_code="RFB_REQUISICAO_INVALIDA", remote_code=kept, http_status=400)


@pytest.mark.parametrize("status", [404, 500])
def test_open_404_or_500_stays_uncertain_with_remote_code(status):
    """D7: abertura 500/404/inesperado continua ABERTURA_INCERTA sem repetir; o codigoErro saneado vai junto."""
    outcome = open_with(lambda _r: httpx.Response(status, json={"codigoErro": "ERRO_INTERNO", "mensagemErro": MARKER}))
    assert isinstance(outcome, UncertainOpen)
    assert outcome.remote_code == "ERRO_INTERNO"
    assert MARKER not in repr(outcome)


@pytest.mark.parametrize("header, expected", [("120", 120), (None, 3600), ("abc", 3600), ("0", 1), ("999999", 86400)])
def test_rate_limited_carries_bounded_retry_after(header, expected):
    headers = {} if header is None else {"retry-after": header}
    assert open_with(lambda _r: httpx.Response(429, headers=headers)) == RateLimited(retry_after_seconds=expected)


@pytest.mark.parametrize("failure", [
    httpx.ReadTimeout("sintetico"), httpx.WriteTimeout("sintetico"), httpx.ConnectError("sintetico"),
    httpx.RemoteProtocolError("sintetico"),
])
def test_transport_failure_is_uncertain(failure):
    def handler(_request):
        raise failure

    outcome = open_with(handler)
    assert isinstance(outcome, UncertainOpen)


@pytest.mark.parametrize("status", [500, 502, 503, 504])
def test_server_error_is_uncertain(status):
    outcome = open_with(lambda _r: httpx.Response(status, text=MARKER))
    assert isinstance(outcome, UncertainOpen)
    assert MARKER not in repr(outcome)


def test_status_reads_situacao_and_unknown_eta():
    seen: list[httpx.Request] = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"situacao": "EM_PROCESSAMENTO", "tEASegundos": -1})

    client = client_with(handler)

    async def go():
        return await client.status("tq-sintetico-1", await client.token("cred-sintetica-01"))

    assert run(go()) == Status(situacao="EM_PROCESSAMENTO", eta_seconds=None)
    [request] = seen
    assert request.method == "GET"
    assert str(request.url) == f"{SIMULATED_BASE_URL}/situacao/tq-sintetico-1"
    assert request.headers["authorization"] == f"Bearer {SimulatedTokenProvider.BEARER}"


@pytest.mark.parametrize("response, code", [
    (httpx.Response(200, json={"situacao": "OUTRA"}), "RFB_RESPOSTA_INVALIDA"),
    (httpx.Response(200, content=b"nao-json"), "RFB_RESPOSTA_INVALIDA"),
    (httpx.Response(400), "RFB_REQUISICAO_INVALIDA"),
    (httpx.Response(401), "RFB_NAO_AUTORIZADO"),
    (httpx.Response(403), "RFB_ACESSO_NEGADO"),
    (httpx.Response(404), "RFB_TIQUETE_DESCONHECIDO"),
    (httpx.Response(500, text=MARKER), "RFB_INDISPONIVEL"),
    (httpx.Response(429), "RFB_LIMITE_REQUISICOES"),
])
def test_status_failures_have_stable_codes(response, code):
    client = client_with(lambda _r: response)
    with pytest.raises(RfbStatusError) as raised:
        run(client.status("tq-1", SimulatedTokenProvider.BEARER))
    assert raised.value.code == code
    assert MARKER not in str(raised.value)


def test_status_error_carries_remote_code_and_429_retry_after():
    client = client_with(lambda _r: httpx.Response(
        429, headers={"retry-after": "120"}, json={"codigoErro": "LIMITE", "mensagemErro": MARKER}))
    with pytest.raises(RfbStatusError) as raised:
        run(client.status("tq-1", SimulatedTokenProvider.BEARER))
    assert (raised.value.code, raised.value.remote_code, raised.value.retry_after) == (
        "RFB_LIMITE_REQUISICOES", "LIMITE", 120)
    client = client_with(lambda _r: httpx.Response(403, json={"codigoErro": "ACESSO_NEGADO"}))
    with pytest.raises(RfbStatusError) as raised:
        run(client.status("tq-1", SimulatedTokenProvider.BEARER))
    assert (raised.value.code, raised.value.remote_code, raised.value.retry_after) == (
        "RFB_ACESSO_NEGADO", "ACESSO_NEGADO", None)


def test_status_erro_keeps_sanitized_remote_code():
    client = client_with(lambda _r: httpx.Response(200, json={
        "situacao": "ERRO", "codigoErro": "PROCESSAMENTO_FALHOU", "mensagemErro": MARKER}))
    status = run(client.status("tq-1", SimulatedTokenProvider.BEARER))
    assert status == Status(situacao="ERRO", eta_seconds=None, remote_code="PROCESSAMENTO_FALHOU")
    assert MARKER not in repr(status)


@pytest.mark.parametrize("raw, kept", [
    ("EXPIRADA", "EXPIRADA"), (1234, "1234"), ("expirada minúscula", None), ("X" * 65, None), (None, None),
])
def test_status_expirada_keeps_sanitized_remote_code(raw, kept):
    """SPEC 02G: a situação 1.4 envia codigoErro também em EXPIRADA; mesmo saneamento de D6, mensagemErro descartada."""
    body = {"situacao": "EXPIRADA", "tEASegundos": -1, "mensagemErro": MARKER}
    if raw is not None:
        body["codigoErro"] = raw
    client = client_with(lambda _r: httpx.Response(200, json=body))
    status = run(client.status("tq-1", SimulatedTokenProvider.BEARER))
    assert status == Status(situacao="EXPIRADA", eta_seconds=None, remote_code=kept)
    assert MARKER not in repr(status)


@pytest.mark.parametrize("situacao", ["PENDENTE", "EM_PROCESSAMENTO", "CONCLUIDA"])
def test_status_non_error_situations_never_carry_remote_code(situacao):
    """SPEC 02G: codigoErro só é lido em ERRO e EXPIRADA; nas demais é ignorado mesmo se vier."""
    client = client_with(lambda _r: httpx.Response(200, json={
        "situacao": situacao, "tEASegundos": 0, "codigoErro": "INESPERADO", "mensagemErro": MARKER}))
    status = run(client.status("tq-1", SimulatedTokenProvider.BEARER))
    assert status.remote_code is None and MARKER not in repr(status)


def test_download_link_sends_accept_json_and_maps_each_status():
    seen: list[httpx.Request] = []

    def ok(request):
        seen.append(request)
        return httpx.Response(200, json={"urlAssinada": "https://objetos.simulado.invalid/objetos/x"})

    run(client_with(ok).download_link("tq-1", SimulatedTokenProvider.BEARER))
    assert seen[0].headers["accept"] == "application/json"
    codes = {}
    for status in (401, 403, 404, 429, 500):
        client = client_with(lambda _r, status=status: httpx.Response(status, json={"codigoErro": "X"}))
        with pytest.raises(RfbDownloadError) as raised:
            run(client.download_link("tq-1", SimulatedTokenProvider.BEARER))
        codes[status] = (raised.value.code, raised.value.not_found)
    assert codes == {
        401: ("RFB_NAO_AUTORIZADO", False), 403: ("RFB_ACESSO_NEGADO", False),
        404: ("RFB_ARQUIVO_INDISPONIVEL", True), 429: ("RFB_LIMITE_REQUISICOES", False),
        500: ("RFB_LINK_INDISPONIVEL", False),
    }
    assert len({code for code, _ in codes.values()}) == 5


def test_status_timeout_is_transient():
    def handler(_request):
        raise httpx.ReadTimeout("sintetico")

    with pytest.raises(RfbStatusError) as raised:
        run(client_with(handler).status("tq-1", SimulatedTokenProvider.BEARER))
    assert raised.value.code == "RFB_INDISPONIVEL"


def test_status_rejects_ticket_with_path_characters_without_request():
    calls: list[httpx.Request] = []
    client = client_with(lambda request: calls.append(request) or httpx.Response(200))
    for ticket in ("../x", "a/b", "", "x" * 129, "a?b"):
        with pytest.raises(RfbStatusError):
            run(client.status(ticket, SimulatedTokenProvider.BEARER))
    assert calls == []


def test_open_rejects_invalid_root_or_feed_without_request():
    calls: list[httpx.Request] = []
    client = client_with(lambda request: calls.append(request) or httpx.Response(201))
    with pytest.raises(ValueError):
        run(client.open("DEBITOS", "../x", SimulatedTokenProvider.BEARER))
    with pytest.raises(ValueError):
        run(client.open("OUTRO", BASE, SimulatedTokenProvider.BEARER))
    assert calls == []


def test_timeouts_are_finite():
    for value in (REQUEST_TIMEOUT.connect, REQUEST_TIMEOUT.read, REQUEST_TIMEOUT.write, REQUEST_TIMEOUT.pool):
        assert value is not None and value > 0


@pytest.fixture
def no_network(monkeypatch):
    attempts: list[tuple] = []
    original = socket.socket

    def blocked(*args, **kwargs):
        attempts.append(args)
        raise AssertionError("rede bloqueada no teste")

    class InetBlocked(original):
        """O event loop usa socketpair AF_UNIX; somente sockets de rede (IPv4/IPv6) são proibidos."""

        def __init__(self, family=-1, *args, **kwargs):
            if family in (socket.AF_INET, socket.AF_INET6, -1):
                blocked(family)
            super().__init__(family, *args, **kwargs)

    monkeypatch.setattr(socket, "socket", InetBlocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    return attempts


def test_real_mode_without_flag_is_disabled(no_network):
    with pytest.raises(RfbRealDisabled):
        build_rfb_client({"CBS_RFB_MODE": "real"})
    with pytest.raises(RfbRealDisabled):
        build_rfb_client({"CBS_RFB_MODE": "real", "CBS_RFB_REAL_ENABLED": "1"})
    assert no_network == []


def test_real_mode_with_flag_but_no_configuration_fails_closed(no_network):
    with pytest.raises(RfbConfigError):
        build_rfb_client({"CBS_RFB_MODE": "real", "CBS_RFB_REAL_ENABLED": "true"})
    assert no_network == []


def test_unknown_mode_is_rejected():
    with pytest.raises(ValueError):
        build_rfb_client({"CBS_RFB_MODE": "outro"})


def test_default_mode_is_simulated_and_never_touches_network(no_network):
    client = build_rfb_client({"CBS_RFB_SIM_SEED": "semente-sintetica"})
    assert client.base_url == SIMULATED_BASE_URL

    async def go():
        return await client.open("DEBITOS", BASE, await client.token("cred-sintetica-01"))

    assert isinstance(run(go()), Opened)
    assert no_network == []


@pytest.mark.parametrize("attempt, jitter, expected", [
    (0, 0.0, 30), (1, 0.0, 60), (2, 0.0, 120), (3, 0.0, 240), (4, 0.0, 300), (20, 0.0, 300),
    (0, 0.2, 36), (1, -0.2, 48), (0, -0.2, 30), (4, 0.2, 300), (3, 0.2, 288),
])
def test_backoff_is_bounded_with_injected_jitter(attempt, jitter, expected):
    assert backoff_seconds(attempt, jitter) == expected


@pytest.mark.parametrize("attempt, jitter", [(-1, 0.0), (0, 0.21), (0, -0.21)])
def test_backoff_rejects_out_of_range_input(attempt, jitter):
    with pytest.raises(ValueError):
        backoff_seconds(attempt, jitter)
