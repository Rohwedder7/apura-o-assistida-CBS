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
    # SPEC 02D: raízes numéricas fictícias 99900001..99900012, na ordem dos cenários; SPEC 05I: as duas raízes
    # sintéticas do cenário de relatórios servem os arquivos de fixtures/relatorios.
    ciclo = [root for root in data["raizes"] if root.startswith("999")]
    assert ciclo == [f"999{index:05d}" for index in range(1, 13)]
    assert {root: name for root, name in data["raizes"].items() if root not in ciclo} == {
        "00123456": "relatorios", "00999999": "relatorios"}
    for root, scenario in data["raizes"].items():
        assert re.fullmatch(r"[0-9]{8}", root)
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
    ("99900006", OpenRejected(error_code="RFB_ACESSO_NEGADO", remote_code="ACESSO_NEGADO", http_status=403)),
    ("99900007", OpenRejected(error_code="RFB_REQUISICAO_INVALIDA", remote_code="REQUISICAO_INVALIDA", http_status=400)),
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


def raw(sim: RfbSimulator, method: str, path: str, body: bytes | None = None) -> httpx.Response:
    async def go():
        async with httpx.AsyncClient(transport=sim.transport()) as http:
            return await http.request(method, f"https://{SIMULATED_HOST}/apuracao-cbs/v2/{path}", content=body,
                                      headers={"Authorization": f"Bearer {TOKEN}"})

    return run(go())


def test_open_201_has_only_ticket_and_eta():
    """SPEC 02G: o 201 oficial traz só tiqueteSolicitacao e tEASegundos (sem situacao)."""
    response = raw(simulator(), "POST", "debitos/99900001", b'{"urlRetorno":""}')
    assert response.status_code == 201
    assert set(response.json()) == {"tiqueteSolicitacao", "tEASegundos"}


@pytest.mark.parametrize("root, situacao, codigo", [("99900008", "ERRO", "ERRO_INTERNO"),
                                                    ("99900009", "EXPIRADA", "EXPIRADA")])
def test_terminal_status_carries_official_error_code(root, situacao, codigo):
    """SPEC 02G: situação 1.4 envia codigoErro em ERRO (ERRO_INTERNO) e EXPIRADA (EXPIRADA)."""
    sim = simulator()
    ticket = open_(sim, root).ticket
    bodies = [raw(sim, "GET", f"situacao/{ticket}").json() for _ in range(4)]
    final = bodies[-1]
    assert final["situacao"] == situacao and final["codigoErro"] == codigo and "mensagemErro" in final
    assert all("codigoErro" not in body for body in bodies if body["situacao"] not in ("ERRO", "EXPIRADA"))
    status = run(client(sim).status(ticket, TOKEN))
    assert status == Status(situacao=situacao, eta_seconds=0, remote_code=codigo)


def test_download_unknown_ticket_is_404_with_official_code():
    """SPEC 02G: 404 do download traz codigoErro ARQUIVO_INDISPONIVEL."""
    response = raw(simulator(), "GET", "download/sim-ciclo-" + "0" * 24)
    assert response.status_code == 404
    assert response.json()["codigoErro"] == "ARQUIVO_INDISPONIVEL"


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


# ---- SPEC 05I · E8: cenário "relatorios" (arquivos oficiais do cenário, tíquete da sessão) ----

def _baixar(sim: RfbSimulator, base: str, feed: str) -> tuple[str, bytes]:
    rfb = client(sim)
    opened = run(rfb.open(feed, base, TOKEN))
    assert isinstance(opened, Opened)
    link = run(rfb.download_link(opened.ticket, TOKEN))

    async def get(url):
        async with httpx.AsyncClient(transport=sim.object_transport()) as http:
            return await http.get(url)

    response = run(get(link.url))
    assert response.status_code == 200
    return opened.ticket, response.content


@pytest.mark.parametrize(("base", "feed", "arquivo"), [
    ("00123456", "DEBITOS", "rfb-debitos.json"), ("00123456", "CREDITOS", "rfb-creditos.json"),
    ("00999999", "DEBITOS", "rfb-debitos.json"), ("00123456", "RECOLHIMENTOS", "rfb-recolhimentos.json"),
    ("00123456", "PAGAMENTOS", "rfb-pagamentos.json"),
])
def test_relatorios_serve_o_arquivo_do_cenario_com_o_tiquete_da_sessao(base, feed, arquivo):
    from decimal import Decimal

    from cbs.rfb_oficial import build_official_catalog

    ticket, data = _baixar(simulator(), base, feed)
    assert ticket.startswith("sim-relatorios-")
    original = (FIXTURE.parent / "relatorios" / base / arquivo).read_bytes()
    literal = json.loads(original)["tiqueteSolicitacao"]
    assert data == original.replace(json.dumps(literal).encode(), json.dumps(ticket).encode())
    catalogo = build_official_catalog()
    servido = catalogo.parse(feed, data, ticket, base)
    referencia = catalogo.parse(feed, original, literal, base)
    assert servido.record_count == referencia.record_count > 0
    assert [(f.item_key, f.metric, f.amount) for f in servido.facts] == [
        (f.item_key, f.metric, f.amount) for f in referencia.facts]
    assert all(isinstance(f.amount, Decimal) for f in servido.facts)


def test_relatorios_sem_arquivo_serve_o_objeto_oficial_vazio_deterministico():
    from cbs.rfb_oficial import build_official_catalog

    ticket, data = _baixar(simulator(), "00999999", "CREDITOS")
    lote = build_official_catalog().parse("CREDITOS", data, ticket, "00999999")
    assert lote.facts == () and lote.record_count == 0
    documento = json.loads(data)
    assert documento["apuracao"] == [] and documento["geradoEm"] == "2026-09-05T11:00:00Z"
    _ticket2, outro = _baixar(simulator("outra-semente"), "00999999", "CREDITOS")
    assert json.loads(outro)["geradoEm"] == documento["geradoEm"]


def test_raiz_desconhecida_continua_no_ciclo_e_ciclo_nao_le_arquivo():
    sim = simulator()
    ticket, data = _baixar(sim, "99900003", "DEBITOS")
    assert ticket.startswith("sim-ciclo-")
    assert json.loads(data)["apuracao"][0]["pa"] == "11/2026"
    assert open_(sim, "88800001").ticket.startswith("sim-ciclo-")


def test_relatorios_so_no_host_simulado():
    sim = simulator()
    rfb = client(sim)
    opened = run(rfb.open("DEBITOS", "00123456", TOKEN))
    link = run(rfb.download_link(opened.ticket, TOKEN))

    async def get(url):
        async with httpx.AsyncClient(transport=sim.object_transport()) as http:
            return await http.get(url)

    with pytest.raises(httpx.ConnectError):
        run(get(link.url.replace("objetos.simulado.invalid", "objetos.fora.invalid")))


def test_relatorios_com_arquivo_adulterado_nao_e_servido(tmp_path):
    import shutil

    copia = tmp_path / "fixtures"
    shutil.copytree(FIXTURE.parent / "relatorios", copia / "relatorios")
    shutil.copy(FIXTURE, copia / FIXTURE.name)
    alvo = copia / "relatorios" / "00123456" / "rfb-debitos.json"
    alvo.write_text(alvo.read_text(encoding="utf-8").replace('"tiqueteSolicitacao"', '"tiquete"'), encoding="utf-8")
    sim = load_simulator(copia / FIXTURE.name, seed="s")
    rfb = client(sim)
    opened = run(rfb.open("DEBITOS", "00123456", TOKEN))
    link = run(rfb.download_link(opened.ticket, TOKEN))

    async def get(url):
        async with httpx.AsyncClient(transport=sim.object_transport()) as http:
            return await http.get(url)

    assert run(get(link.url)).status_code == 500
