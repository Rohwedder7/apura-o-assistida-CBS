"""SPEC 02A · simulador determinístico da Receita (httpx.MockTransport). Somente dados sintéticos."""
import asyncio
import json
import logging
import re
from pathlib import Path

import httpx
import pytest

from cbs.rfb import (
    SIMULATED_BASE_URL,
    SIMULATED_HOST,
    Opened,
    OpenRejected,
    RateLimited,
    RfbClient,
    RfbStatusError,
    SimulatedTokenProvider,
    Status,
    UncertainOpen,
)
from cbs.rfb_simulator import RfbSimulator, load_simulator

FIXTURE = Path(__file__).resolve().parents[3] / "fixtures" / "rfb-simulador.demo.json"
TOKEN = SimulatedTokenProvider.BEARER


def run(coroutine):
    return asyncio.run(coroutine)


def simulator(seed: str = "semente-sintetica") -> RfbSimulator:
    return load_simulator(FIXTURE, seed=seed)


def client(sim: RfbSimulator) -> RfbClient:
    return RfbClient(SIMULATED_BASE_URL, sim.transport(), SimulatedTokenProvider())


def open_(sim: RfbSimulator, base: str, feed: str = "DEBITOS"):
    return run(client(sim).open(feed, base, TOKEN))


def test_fixture_is_synthetic_and_consistent():
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert data["host"] == SIMULATED_HOST == "rfb.simulado.invalid"
    # SPEC 02D: raízes numéricas fictícias 99900001..99900012, na ordem dos cenários.
    assert list(data["raizes"]) == [f"999{index:05d}" for index in range(1, 13)]
    for root, scenario in data["raizes"].items():
        assert re.fullmatch(r"999[0-9]{5}", root)
        assert scenario in data["cenarios"]
    assert data["raizes"]["99900001"] == "ciclo" and data["raizes"]["99900008"] == "erro"
    assert data["cenarioPadrao"] in data["cenarios"]


def test_same_seed_gives_same_tickets_and_counts_posts():
    first, second = simulator(), simulator()
    a, b = open_(first, "99900001"), open_(second, "99900001")
    assert isinstance(a, Opened) and a == b
    assert first.post_count == 1 and first.posts_by_scenario == {"ciclo": 1}
    again = open_(first, "99900001")
    assert isinstance(again, Opened) and again.ticket != a.ticket
    assert first.post_count == 2
    assert open_(simulator("outra-semente"), "99900001").ticket != a.ticket


def test_ticket_never_contains_the_root():
    opened = open_(simulator(), "99900001")
    assert "99900001" not in opened.ticket and "simciclo" not in opened.ticket.lower()


def test_only_the_invalid_simulated_host_is_accepted():
    sim = simulator()
    other = RfbClient("https://api.receitafederal.gov.br/apuracao-cbs/v2", sim.transport(), SimulatedTokenProvider())
    outcome = run(other.open("DEBITOS", "99900001", TOKEN))
    assert isinstance(outcome, UncertainOpen)
    assert sim.post_count == 0
    with pytest.raises(ValueError):
        RfbSimulator({"host": "api.receitafederal.gov.br", "cenarioPadrao": "x", "raizes": {}, "cenarios": {"x": {}}})


def test_cycle_progresses_per_ticket_with_unknown_eta():
    sim = simulator()
    opened = open_(sim, "99900001")
    assert opened.eta_seconds is None
    rfb = client(sim)
    seen = [run(rfb.status(opened.ticket, TOKEN)) for _ in range(4)]
    assert [status.situacao for status in seen] == ["PENDENTE", "EM_PROCESSAMENTO", "CONCLUIDA", "CONCLUIDA"]
    assert seen[0] == Status(situacao="PENDENTE", eta_seconds=None)
    assert sim.status_count == 4


def test_timeout_scenario_counts_the_post_and_is_uncertain():
    sim = simulator()
    assert isinstance(open_(sim, "99900004"), UncertainOpen)
    assert sim.post_count == 1 and sim.posts_by_scenario == {"timeout": 1}


@pytest.mark.parametrize("root, expected", [
    ("99900005", RateLimited(retry_after_seconds=600)),
    ("99900006", OpenRejected(error_code="RFB_ACESSO_NEGADO", remote_code="ACESSO_NEGADO")),
    ("99900007", OpenRejected(error_code="RFB_REQUISICAO_INVALIDA", remote_code="REQUISICAO_INVALIDA")),
])
def test_definitive_scenarios(root, expected):
    assert open_(simulator(), root) == expected


@pytest.mark.parametrize("root", ["99900010", "99900012"])
def test_ambiguous_scenarios_are_uncertain(root):
    assert isinstance(open_(simulator(), root), UncertainOpen)


def test_unknown_root_uses_default_scenario():
    sim = simulator()
    assert isinstance(open_(sim, "99999999"), Opened)
    assert sim.posts_by_scenario == {"ciclo": 1}


def test_unknown_ticket_is_404():
    with pytest.raises(RfbStatusError) as raised:
        run(client(simulator()).status("tq-inexistente", TOKEN))
    assert raised.value.code == "RFB_TIQUETE_DESCONHECIDO"


def test_ticket_survives_simulator_restart_with_same_seed():
    opened = open_(simulator(), "99900008")
    restarted = simulator()
    rfb = client(restarted)
    assert [run(rfb.status(opened.ticket, TOKEN)).situacao for _ in range(3)] == ["PENDENTE", "ERRO", "ERRO"]


def test_requires_bearer():
    sim = simulator()

    async def go():
        async with httpx.AsyncClient(transport=sim.transport()) as http:
            return await http.post(f"{SIMULATED_BASE_URL}/debitos/99900001", json={"urlRetorno": ""})

    assert run(go()).status_code == 401
    assert sim.post_count == 0


def test_post_log_has_no_ticket_or_root(caplog):
    sim = simulator()
    with caplog.at_level(logging.INFO, logger="cbs.rfb_simulator"):
        opened = open_(sim, "99900001", "CREDITOS")
    lines = [record.getMessage() for record in caplog.records if "rfb_sim_post" in record.getMessage()]
    assert lines == ["rfb_sim_post cenario=ciclo feed=CREDITOS status=201"]
    assert opened.ticket not in caplog.text and "99900001" not in caplog.text


def test_simulator_rejects_alphanumeric_root_without_request():
    """SPEC 02D (D11): o cliente recusa raiz alfanumérica antes de qualquer HTTP."""
    sim = simulator()
    with pytest.raises(ValueError):
        open_(sim, "SIMNOVO1")
    assert sim.post_count == 0
