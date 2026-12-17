"""SPEC 06F-4 · `GET /api/v1/rfb/monitoramento` (só ADMIN; OPERADOR 403; 401 sem sessão).

Somente dados sintéticos. Persistência e cofre falsos em memória; nenhuma chamada de rede real é permitida.
"""
import asyncio

import httpx
import pytest
import test_rfb_credenciais_api as credenciais
from test_rfb_credenciais_api import envelope, operator_client

from cbs.persistence import Persistence, PersistenceError

bao, store, admin = credenciais.bao, credenciais.store, credenciais.admin

URL = "/api/v1/rfb/monitoramento"
ISCAS = ("99900001", "ref-isca-06f4", "tq-isca-06f4", "download.isca.invalid",
         "00000000-0000-4000-8000-00000000000a")


def ocorrencia(**extra):
    return {"ocorridoEm": "2026-12-16T12:00:00Z", "tipo": "CONSULTA_INGERIDA", "codigo": "PROMOVIDA",
            "correlationId": "corr-mon-1", **extra}


def ambiente(**extra):
    return {
        "jobs": {"naFila": 1, "emExecucao": 0, "concluidos24h": 2, "falhas24h": 1},
        "aberturas": {"limiteDiario": 2, "usadasHoje": 1, "cotasBloqueadas": 0, "proximaLiberacaoEm": None},
        "ultimoSucesso": ocorrencia(), "ultimaFalha": None, **extra,
    }


def corpo(**extra):
    return {
        "geradoEm": "2026-12-16T12:30:00Z",
        "ambientes": {"homologacao": ambiente(), "producao": ambiente(ultimoSucesso=None)},
        "tokens": {"limitePorHora": 2, "reservasUltimaHora": 1, "credenciaisNoLimite": 0, "proximaLiberacaoEm": None},
        **extra,
    }


@pytest.fixture
def no_network(monkeypatch):
    """Qualquer HTTP fora do ASGI de teste (ex.: Receita) falha o teste."""
    seen = []

    async def refuse(self, request):
        seen.append(str(request.url))
        raise AssertionError("chamada de rede inesperada")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", refuse)
    return seen


@pytest.fixture
def monitor(store):
    calls = []
    state = {"body": corpo()}

    async def rfb_monitoring():
        calls.append("monitoring")
        if state.get("down"):
            raise PersistenceError("fora")
        return state["body"]

    store.rfb_monitoring = rfb_monitoring
    return calls, state


def test_admin_reads_monitoring_without_sensitive_data_or_receita(admin, monitor, no_network):
    calls, _state = monitor
    response = admin.call("GET", URL)
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data) == {"geradoEm", "versaoAtiva", "ambientes", "tokens"}
    assert data["versaoAtiva"] == {"versao": 1, "ambiente": "homologacao", "sigla": "QAS"}
    assert data["ambientes"]["homologacao"]["jobs"]["concluidos24h"] == 2
    assert data["ambientes"]["homologacao"]["ultimoSucesso"]["correlationId"] == "corr-mon-1"
    assert data["tokens"]["limitePorHora"] == 2
    assert calls == ["monitoring"]
    assert no_network == []
    for proibido in ("credentialRef", "baseCnpj", "empresaId", "jobId", "atorId", "ticket", "host", "cnpj"):
        assert proibido not in response.text


def test_operator_403_and_anonymous_401_never_reach_persistence(admin, monitor):
    calls, _state = monitor
    envelope(operator_client(admin).call("GET", URL), 403, "FORBIDDEN")
    from test_auth_companies import Client
    assert Client().call("GET", URL).status_code == 401
    assert calls == []


def test_persistence_down_is_503_never_invented_zeros(admin, monitor):
    _calls, state = monitor
    state["down"] = True
    data = envelope(admin.call("GET", URL), 503, "SERVICE_UNAVAILABLE")
    assert "ambientes" not in data and "tokens" not in data


@pytest.mark.parametrize("mutate", [
    lambda body: body.update(extra="x"),
    lambda body: body["ambientes"].update(demo=ambiente()),
    lambda body: body["ambientes"].pop("producao"),
    lambda body: body["ambientes"]["homologacao"]["jobs"].update(naFila=-1),
    lambda body: body["ambientes"]["homologacao"]["jobs"].update(naFila=True),
    lambda body: body["ambientes"]["homologacao"]["jobs"].update(naFila="1"),
    lambda body: body["ambientes"]["homologacao"].update(ultimoSucesso=ocorrencia(jobId=ISCAS[4])),
    lambda body: body["ambientes"]["homologacao"].update(ultimoSucesso=ocorrencia(credentialRef=ISCAS[1])),
    lambda body: body["ambientes"]["homologacao"].update(ultimoSucesso=ocorrencia(tipo="CONFIG_ALTERADA")),
    lambda body: body["ambientes"]["homologacao"].update(ultimaFalha=ocorrencia(codigo=f"x {ISCAS[0]}")),
    lambda body: body["ambientes"]["homologacao"].update(ultimaFalha=ocorrencia(correlationId=ISCAS[3] + " /")),
    lambda body: body["ambientes"]["homologacao"]["aberturas"].update(host=ISCAS[3]),
    lambda body: body.update(geradoEm="2026-12-16T12:30:00"),
    lambda body: body["tokens"].update(proximaLiberacaoEm="ontem"),
    lambda body: body.pop("tokens"),
])
def test_body_outside_contract_is_503_and_never_echoed(admin, monitor, mutate):
    _calls, state = monitor
    body = corpo()
    mutate(body)
    state["body"] = body
    response = admin.call("GET", URL)
    envelope(response, 503, "SERVICE_UNAVAILABLE")
    for isca in ISCAS:
        assert isca not in response.text


def test_non_dict_body_is_503(admin, monitor):
    _calls, state = monitor
    state["body"] = ["lixo"]
    envelope(admin.call("GET", URL), 503, "SERVICE_UNAVAILABLE")


def test_unreadable_config_only_nulls_active_version(admin, monitor, monkeypatch, store):
    async def boom():
        raise PersistenceError("fora")

    monkeypatch.setattr(store, "rfb_config_current", boom)
    response = admin.call("GET", URL)
    assert response.status_code == 200, response.text
    assert response.json()["versaoAtiva"] is None
    assert response.json()["ambientes"]["homologacao"]["jobs"]["naFila"] == 1


def test_persistence_client_reads_monitoring_route():
    seen = []

    def handler(request):
        seen.append((request.method, request.url.path, dict(request.url.params)))
        return httpx.Response(200, json=corpo())

    client = Persistence("http://persistence.invalid", "token-sintetico", transport=httpx.MockTransport(handler))
    assert asyncio.run(client.rfb_monitoring()) == corpo()
    assert seen == [("GET", "/internal/v1/rfb-monitoring", {})]


@pytest.mark.parametrize("response", [httpx.Response(200, json=[1]), httpx.Response(200, text="nao-json")])
def test_persistence_client_rejects_unexpected_body(response):
    client = Persistence("http://persistence.invalid", "token-sintetico",
                         transport=httpx.MockTransport(lambda _request: response))
    with pytest.raises(PersistenceError):
        asyncio.run(client.rfb_monitoring())
