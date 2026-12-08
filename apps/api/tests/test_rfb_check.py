"""SPEC 02D/06B · teste de conexão com a Receita: só o token, nenhuma consulta fiscal.

Somente dados sintéticos e httpx.MockTransport; nenhum teste abre socket nem contata a Receita.
"""
import asyncio
from pathlib import Path

import httpx
import pytest

from cbs.persistence import TokenBudgetExhausted
from cbs.rfb_check import run

CLIENT_ID = "cliente-sintetico-check"
CLIENT_SECRET = "segredo-sintetico-NAO-IMPRIMIR"
ACCESS_TOKEN = "tokensinteticoNAOIMPRIMIR"
ROOT = Path(__file__).resolve().parents[3]


class Reservations:
    def __init__(self, exhausted: bool = False) -> None:
        self.exhausted = exhausted
        self.outcomes: list[str] = []

    async def reserve_rfb_token(self, environment, credential_ref, holder):
        if self.exhausted:
            raise TokenBudgetExhausted(None)
        return "11111111-1111-1111-1111-111111111111"

    async def resolve_rfb_token(self, reservation_id, outcome, holder):
        self.outcomes.append(outcome)


@pytest.fixture
def env(tmp_path):
    (tmp_path / "client_id").write_text(CLIENT_ID, encoding="utf-8")
    (tmp_path / "client_secret").write_text(CLIENT_SECRET, encoding="utf-8")
    return {
        "CBS_RFB_MODE": "real", "CBS_RFB_REAL_ENABLED": "true", "CBS_RFB_ENVIRONMENT": "producao",
        "CBS_RFB_BASE_URL": "https://api.sintetico.invalid/apuracao-cbs/v2",
        "CBS_RFB_TOKEN_URL": "https://api.sintetico.invalid/token",
        "CBS_RFB_API_HOSTS": "api.sintetico.invalid", "CBS_RFB_DOWNLOAD_HOSTS": "download.invalid",
        "CBS_RFB_CLIENT_ID_FILE": str(tmp_path / "client_id"),
        "CBS_RFB_CLIENT_SECRET_FILE": str(tmp_path / "client_secret"),
        "CBS_RFB_CREDENTIAL_REF": "cred-teste", "CBS_RFB_TOKEN_AUTH": "basic",
    }


def check(env, handler=None, *, execute, reservations=None):
    calls: list[httpx.Request] = []

    def record(request):
        calls.append(request)
        assert handler is not None, "nenhuma chamada era esperada"
        return handler(request)

    lines: list[str] = []
    code = asyncio.run(run(env, execute=execute, transport=httpx.MockTransport(record),
                           reservations=reservations or Reservations(), out=lines.append))
    output = "\n".join(lines)
    for forbidden in (CLIENT_ID, CLIENT_SECRET, ACCESS_TOKEN):
        assert forbidden not in output
    return code, output, calls


def test_without_execute_only_validates_configuration(env):
    code, output, calls = check(env, execute=False)
    assert (code, calls) == (0, [])
    assert "Nenhuma chamada foi feita" in output


def test_missing_variable_is_named_and_nothing_is_sent(env):
    del env["CBS_RFB_CLIENT_SECRET_FILE"]
    code, output, calls = check(env, execute=True)
    assert (code, calls) == (2, [])
    assert "CBS_RFB_CLIENT_SECRET_FILE" in output


def test_simulated_mode_is_refused(env):
    env["CBS_RFB_MODE"] = "simulado"
    code, _, calls = check(env, execute=True)
    assert (code, calls) == (2, [])


def test_success_calls_only_the_token_endpoint(env):
    reservations = Reservations()
    code, output, calls = check(
        env, lambda _: httpx.Response(200, json={"access_token": ACCESS_TOKEN, "token_type": "Bearer"}),
        execute=True, reservations=reservations,
    )
    assert code == 0
    assert [(c.method, c.url.path) for c in calls] == [("POST", "/token")]
    assert reservations.outcomes == ["ISSUED"]
    assert "Token obtido" in output


def test_refusal_reports_http_status_and_standard_oauth_error(env):
    code, output, _ = check(
        env, lambda _: httpx.Response(401, json={"error": "invalid_client", "error_description": CLIENT_ID}),
        execute=True,
    )
    assert code == 1
    assert "RFB_TOKEN_RECUSADO" in output and "401" in output and "invalid_client" in output


def test_non_standard_error_text_is_not_printed(env):
    code, output, _ = check(env, lambda _: httpx.Response(400, json={"error": "texto livre do servidor"}), execute=True)
    assert code == 1
    assert "texto livre" not in output


def test_exhausted_budget_does_not_call(env):
    code, output, calls = check(env, execute=True, reservations=Reservations(exhausted=True))
    assert (code, calls) == (1, [])
    assert "RFB_TOKEN_COTA_ESGOTADA" in output


def test_egress_exists_only_in_the_opt_in_override():
    base = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    override = (ROOT / "compose.rfb-real.yaml").read_text(encoding="utf-8")
    assert "egress" not in base and "CBS_RFB_REAL_ENABLED:" not in base
    assert 'profiles: ["rfb-real"]' in override and "${CBS_RFB_CRED_DIR:?" in override
    assert "\n  worker:" not in override  # o worker continua simulado e sem saída
