"""SPEC 02B · AT-05/AT-06 · link autenticado e objeto com cliente isolado (simulador; dados sintéticos).

Cobre P7 (o servidor do objeto não recebe Authorization nem Cookie), N5 (destino validado antes de qualquer requisição),
N6 (3xx e tamanho), N7 (link expirado sem requisição) e o orçamento de tempo abaixo do lease.
"""
import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from cbs.rfb import (
    REQUEST_TIMEOUT,
    SIMULATED_BASE_URL,
    RfbClient,
    RfbDownloadError,
    RfbRealDisabled,
    SimulatedTokenProvider,
    build_rfb,
)
from cbs.rfb_download import (
    DEFAULT_MAX_BYTES,
    OBJECT_TOTAL_SECONDS,
    REJECTED_CODES,
    RETRYABLE_CODES,
    SIMULATED_OBJECT_HOST,
    DownloadFailure,
    DownloadLink,
    ObjectDownloader,
    check_destination,
    parse_hosts,
    parse_max_bytes,
)
from cbs.rfb_simulator import load_simulator
from cbs.worker import LEASE_SECONDS

FIXTURE = Path(__file__).resolve().parents[3] / "fixtures" / "rfb-simulador.demo.json"
TOKEN = SimulatedTokenProvider.BEARER
HOSTS = frozenset({SIMULATED_OBJECT_HOST})
SIGNED = f"https://{SIMULATED_OBJECT_HOST}/objetos/abc?X-Assinatura=segredo-sintetico&X-Expira=1"


def run(coroutine):
    return asyncio.run(coroutine)


class Recorder:
    """Transporte do objeto que registra as requisições e responde com o que o teste pedir."""

    def __init__(self, respond=None):
        self.requests: list[httpx.Request] = []
        self.respond = respond or (lambda request: httpx.Response(200, content=b'{"ok": true}'))

    def transport(self) -> httpx.MockTransport:
        def handle(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return self.respond(request)
        return httpx.MockTransport(handle)


def fetch(recorder, url=SIGNED, expires=None, max_bytes=DEFAULT_MAX_BYTES, resolver=None, hosts=HOSTS):
    downloader = ObjectDownloader(recorder.transport(), hosts, max_bytes=max_bytes, resolver=resolver)
    return run(downloader.fetch(DownloadLink(url=url, expires_at=expires)))


def failure(recorder, **kwargs) -> DownloadFailure:
    with pytest.raises(DownloadFailure) as raised:
        fetch(recorder, **kwargs)
    return raised.value


def test_codes_are_stable_and_disjoint():
    assert RETRYABLE_CODES == {"RFB_LINK_INDISPONIVEL", "RFB_LINK_EXPIRADO", "RFB_OBJETO_INDISPONIVEL",
                               "RFB_NAO_AUTORIZADO", "ARQUIVO_TRUNCADO", "RFB_ACESSO_NEGADO",
                               "RFB_LIMITE_REQUISICOES", "RFB_ARQUIVO_INDISPONIVEL"}
    assert {"DESTINO_INVALIDO", "ARQUIVO_GRANDE_DEMAIS", "ARQUIVO_SCHEMA_INCOMPATIVEL", "ARQUIVO_TICKET_DIVERGENTE",
            "ARQUIVO_ESCOPO_DIVERGENTE", "ARQUIVO_CODIFICACAO_INVALIDA", "ARQUIVO_LOTE_ACIMA_DO_LIMITE",
            "SCHEMA_REVISAO_ADULTERADA", "RFB_SITUACAO_INCONSISTENTE"} <= REJECTED_CODES
    assert not RETRYABLE_CODES & REJECTED_CODES


def test_p7_object_request_has_no_authorization_cookie_or_default_headers():
    recorder = Recorder()
    assert fetch(recorder) == b'{"ok": true}'
    [request] = recorder.requests
    assert "authorization" not in request.headers and "cookie" not in request.headers
    assert "user-agent" not in request.headers
    assert request.headers.get("accept-encoding") == "identity"


@pytest.mark.parametrize("url", [
    f"http://{SIMULATED_OBJECT_HOST}/objetos/abc?X-Assinatura=s",
    "https://objetos.fora.invalid/objetos/abc?X-Assinatura=s",
    "https://203.0.113.7/objetos/abc?X-Assinatura=s",
    "https://[::1]/objetos/abc",
    f"https://usuario:senha@{SIMULATED_OBJECT_HOST}/objetos/abc",
    f"https://{SIMULATED_OBJECT_HOST}:8443/objetos/abc",
    "ftp://objetos.simulado.invalid/x",
    "nao-e-url",
])
def test_n5_invalid_destination_is_rejected_before_any_request(url, caplog):
    recorder = Recorder()
    with caplog.at_level(logging.DEBUG):
        error = failure(recorder, url=url)
    assert error.code == "DESTINO_INVALIDO" and not error.retryable
    assert recorder.requests == [], "nenhuma requisição ao objeto"
    assert "X-Assinatura" not in caplog.text and "objetos/abc" not in caplog.text and "senha" not in caplog.text
    assert str(error) == "DESTINO_INVALIDO"


@pytest.mark.parametrize("address", ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.0.1", "169.254.169.254",
                                     "::1", "fe80::1", "fc00::1", "0.0.0.0", "240.0.0.1", "224.0.0.1"])
def test_n5_private_network_is_rejected_by_the_injected_resolver(address):
    recorder = Recorder()
    error = failure(recorder, resolver=lambda host: [address])
    assert error.code == "DESTINO_INVALIDO" and recorder.requests == []


def test_resolver_failure_or_empty_answer_fails_closed():
    def broken(host):
        raise OSError("sem DNS")

    for resolver in (broken, lambda host: []):
        recorder = Recorder()
        assert failure(recorder, resolver=resolver).code == "DESTINO_INVALIDO"
        assert recorder.requests == []


def test_public_answer_from_resolver_is_accepted():
    recorder = Recorder()
    assert fetch(recorder, resolver=lambda host: ["8.8.8.8"]) == b'{"ok": true}'


def test_check_destination_is_pure_and_case_insensitive_on_host():
    check_destination(SIGNED.replace("objetos.simulado", "OBJETOS.Simulado"), HOSTS, None)
    with pytest.raises(DownloadFailure):
        check_destination(SIGNED, frozenset(), None)


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_n6_any_redirect_is_invalid_destination_and_not_followed(status):
    recorder = Recorder(lambda request: httpx.Response(status, headers={"Location": "https://10.0.0.1/x"}))
    assert failure(recorder).code == "DESTINO_INVALIDO"
    assert len(recorder.requests) == 1


def test_n6_declared_content_length_above_limit_is_rejected_before_reading():
    recorder = Recorder(lambda request: httpx.Response(200, content=b"x" * 101))
    assert failure(recorder, max_bytes=100).code == "ARQUIVO_GRANDE_DEMAIS"


def test_n6_streamed_body_above_limit_aborts():
    async def chunks():
        for _ in range(10):
            yield b"x" * 64

    recorder = Recorder(lambda request: httpx.Response(200, content=chunks()))
    assert failure(recorder, max_bytes=100).code == "ARQUIVO_GRANDE_DEMAIS"


def test_body_shorter_than_content_length_is_truncated_and_retryable():
    recorder = Recorder(lambda request: httpx.Response(200, headers={"Content-Length": "50"},
                                                       stream=httpx.ByteStream(b'{"parcial":')))
    error = failure(recorder)
    assert error.code == "ARQUIVO_TRUNCADO" and error.retryable


def test_compressed_object_is_refused():
    recorder = Recorder(lambda request: httpx.Response(200, content=b"\x1f\x8b", headers={"Content-Encoding": "gzip"}))
    assert failure(recorder).code == "ARQUIVO_CODIFICACAO_INVALIDA"


@pytest.mark.parametrize("status, code", [(403, "RFB_NAO_AUTORIZADO"), (401, "RFB_NAO_AUTORIZADO"),
                                          (404, "RFB_OBJETO_INDISPONIVEL"), (500, "RFB_OBJETO_INDISPONIVEL")])
def test_object_http_errors_map_to_retryable_codes(status, code):
    error = failure(Recorder(lambda request: httpx.Response(status)))
    assert error.code == code and error.retryable


def test_object_transport_error_is_retryable():
    def boom(request):
        raise httpx.ConnectError("falha sintética", request=request)

    assert failure(Recorder(boom)).code == "RFB_OBJETO_INDISPONIVEL"


def test_n7_expired_link_makes_no_request_and_is_retryable():
    recorder = Recorder()
    error = failure(recorder, expires=datetime.now(UTC) - timedelta(seconds=1))
    assert error.code == "RFB_LINK_EXPIRADO" and error.retryable
    assert recorder.requests == []


def test_link_repr_never_shows_the_url():
    link = DownloadLink(url=SIGNED, expires_at=None)
    assert "X-Assinatura" not in repr(link) and "objetos" not in repr(link)


def test_timeout_budget_link_plus_object_fits_the_lease():
    link = REQUEST_TIMEOUT.connect + REQUEST_TIMEOUT.read + REQUEST_TIMEOUT.write + REQUEST_TIMEOUT.pool
    assert link == 21 and OBJECT_TOTAL_SECONDS == 30
    assert link + OBJECT_TOTAL_SECONDS < LEASE_SECONDS


def test_object_total_timeout_is_enforced():
    async def slow():
        yield b"{"
        await asyncio.sleep(5)
        yield b"}"

    downloader = ObjectDownloader(Recorder(lambda request: httpx.Response(200, content=slow())).transport(), HOSTS,
                                  total_seconds=0.05)
    with pytest.raises(DownloadFailure) as raised:
        run(downloader.fetch(DownloadLink(url=SIGNED, expires_at=None)))
    assert raised.value.code == "RFB_OBJETO_INDISPONIVEL"


@pytest.mark.parametrize("text, expected", [
    ("objetos.simulado.invalid", frozenset({"objetos.simulado.invalid"})),
    (" OBJETOS.simulado.invalid , b.simulado.invalid ", frozenset({"objetos.simulado.invalid", "b.simulado.invalid"})),
])
def test_parse_hosts(text, expected):
    assert parse_hosts(text) == expected


@pytest.mark.parametrize("text", ["", " , ", "10.0.0.1", "host/caminho", "*.simulado.invalid", "a..b"])
def test_parse_hosts_rejects_empty_or_invalid(text):
    with pytest.raises(ValueError):
        parse_hosts(text)


def test_parse_max_bytes():
    assert parse_max_bytes(None) == DEFAULT_MAX_BYTES == 5 * 1024 * 1024
    assert parse_max_bytes("1024") == 1024
    for bad in ("0", "-1", "abc", str(64 * 1024 * 1024 + 1)):
        with pytest.raises(ValueError):
            parse_max_bytes(bad)


# ---- link autenticado (RfbClient.download_link) ----

def link_client(handler) -> RfbClient:
    return RfbClient(SIMULATED_BASE_URL, httpx.MockTransport(handler), SimulatedTokenProvider())


def test_download_link_sends_bearer_and_parses_expiry():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"urlAssinada": SIGNED, "urlAssinadaExpiraEm": "2026-12-05T10:00:00Z"})

    link = run(link_client(handler).download_link("sim-ciclo-abc", TOKEN))
    assert link.url == SIGNED and link.expires_at == datetime(2026, 12, 5, 10, tzinfo=UTC)
    assert seen[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert seen[0].url.path.endswith("/download/sim-ciclo-abc")


@pytest.mark.parametrize("response, code, not_found", [
    (httpx.Response(404), "RFB_ARQUIVO_INDISPONIVEL", True),
    (httpx.Response(403), "RFB_ACESSO_NEGADO", False),
    (httpx.Response(503), "RFB_LINK_INDISPONIVEL", False),
    (httpx.Response(200, json={"outro": 1}), "RFB_LINK_INDISPONIVEL", False),
    (httpx.Response(200, json={"urlAssinada": 5}), "RFB_LINK_INDISPONIVEL", False),
    (httpx.Response(200, json={"urlAssinada": SIGNED, "urlAssinadaExpiraEm": "amanha"}), "RFB_LINK_INDISPONIVEL", False),
    (httpx.Response(200, json={"urlAssinada": SIGNED, "urlAssinadaExpiraEm": "2026-12-05T10:00:00"}),
     "RFB_LINK_INDISPONIVEL", False),
])
def test_download_link_errors_are_stable_codes_without_url(response, code, not_found):
    with pytest.raises(RfbDownloadError) as raised:
        run(link_client(lambda request: response).download_link("sim-ciclo-abc", TOKEN))
    assert raised.value.code == code and raised.value.not_found is not_found
    assert str(raised.value) == code


def test_download_link_rejects_bad_ticket_without_request():
    calls = []
    with pytest.raises(RfbDownloadError):
        run(link_client(lambda request: calls.append(request) or httpx.Response(200)).download_link("../x", TOKEN))
    assert calls == []


# ---- simulador: link, host do objeto e variantes ----

def test_simulator_object_host_only_accepts_its_own_host_and_link_needs_bearer():
    sim = load_simulator(FIXTURE, seed="semente-sintetica")
    rfb = RfbClient(SIMULATED_BASE_URL, sim.transport(), SimulatedTokenProvider())
    opened = run(rfb.open("DEBITOS", "99900001", TOKEN))
    link = run(rfb.download_link(opened.ticket, TOKEN))
    assert link.url.startswith(f"https://{SIMULATED_OBJECT_HOST}/") and link.expires_at > datetime.now(UTC)
    assert opened.ticket not in link.url and "99900001" not in link.url

    async def raw(transport, url, headers=None):
        async with httpx.AsyncClient(transport=transport) as client:
            return await client.get(url, headers=headers)

    assert run(raw(sim.transport(), f"{SIMULATED_BASE_URL}/download/{opened.ticket}")).status_code == 401
    with pytest.raises(httpx.ConnectError):
        run(raw(sim.object_transport(), link.url.replace(SIMULATED_OBJECT_HOST, "objetos.fora.invalid")))
    with pytest.raises(httpx.ConnectError):
        run(raw(sim.object_transport(), f"{SIMULATED_BASE_URL}/download/{opened.ticket}"))
    assert run(raw(sim.object_transport(), link.url)).status_code == 200
    assert sim.object_count == 1 and sim.link_count == 1


def test_simulator_unknown_ticket_link_is_404():
    sim = load_simulator(FIXTURE, seed="semente-sintetica")
    rfb = RfbClient(SIMULATED_BASE_URL, sim.transport(), SimulatedTokenProvider())
    with pytest.raises(RfbDownloadError) as raised:
        run(rfb.download_link("sim-ciclo-000000000000000000000000", TOKEN))
    assert raised.value.not_found


def test_build_rfb_shares_one_simulator_and_defaults_the_allowlist():
    components = build_rfb({"CBS_RFB_MODE": "simulado", "CBS_RFB_SIM_SEED": "semente-sintetica"})
    assert components.downloader.allowed_hosts == HOSTS
    assert components.downloader.max_bytes == DEFAULT_MAX_BYTES
    custom = build_rfb({"CBS_RFB_MODE": "simulado", "CBS_RFB_DOWNLOAD_MAX_BYTES": "2048"})
    assert custom.downloader.max_bytes == 2048


def test_simulated_mode_refuses_allowlist_outside_the_simulated_domain():
    with pytest.raises(ValueError):
        build_rfb({"CBS_RFB_MODE": "simulado", "CBS_RFB_DOWNLOAD_HOSTS": "objetos.exemplo.com.br"})


def test_real_mode_without_allowlist_fails_at_boot_and_stays_disabled_without_flag():
    with pytest.raises(RfbRealDisabled):
        build_rfb({"CBS_RFB_MODE": "real"})
    with pytest.raises(ValueError):
        build_rfb({"CBS_RFB_MODE": "real", "CBS_RFB_REAL_ENABLED": "true"})


def test_empty_allowlist_denies_every_object_without_get():
    """SPEC 06F: o seed não autoriza host nenhum; lista vazia = nada é baixado (antes quebrava a resolução do job)."""
    recorder = Recorder()
    resolved: list[str] = []
    error = failure(recorder, hosts=frozenset(), resolver=lambda host: resolved.append(host) or ["8.8.8.8"])
    assert error.code == "DESTINO_INVALIDO"
    assert recorder.requests == [] and resolved == []
