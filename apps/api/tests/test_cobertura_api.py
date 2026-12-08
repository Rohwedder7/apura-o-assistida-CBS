"""SPEC 02C · AT-08 · API pública GET /api/v1/cobertura (somente leitura). Somente dados sintéticos.

A persistência é um fake em memória que devolve a evidência de cobertura como o serviço TS devolveria. O GET nunca
contacta a Receita, nunca cria sincronização ou job e responde com o envelope de erro de /api/v1/.
"""
from datetime import UTC, datetime, timedelta

import pytest
from sync_fakes import FakeSyncStore
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth, rfb, rfb_download
from cbs.main import app
from cbs.persistence import Conflict, NotFound, PersistenceError, get_persistence

URL = "/api/v1/cobertura"
ENVELOPE = {"code", "message", "correlationId", "retryable"}
NOW = datetime.now(UTC).replace(microsecond=0)
BATCH = "00000000-0000-4000-8000-0000000000b1"
MARKER = "MARCADOR-SINTETICO-02C"


def stamp(minutes: int) -> str:
    return (NOW + timedelta(minutes=minutes)).isoformat()


def evidence_body(declared=True, versions=None, batches=None, cutoff=None):
    return {
        "environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS", "pa": "2026-11", "metric": "DEBITO_APURADO",
        "cutoff": cutoff or stamp(0), "asOf": stamp(0),
        "batches": batches if batches is not None else [{
            "id": BATCH, "version": 1, "sha256": "b" * 64, "capturedAt": stamp(-10), "generatedAt": stamp(-11),
            "recordCount": 2, "hasDeclaration": declared,
        }],
        "declaration": {
            "seq": 1, "state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "batchId": BATCH, "baselineRef": None,
            "reviewer": None, "validFrom": stamp(-10), "validTo": None, "rulesVersion": "cobertura-02c.1",
        } if declared else None,
        "gaps": [],
        "versions": versions if versions is not None else [{
            "itemKey": "000000000000000001", "pa": "2026-11", "metric": "DEBITO_APURADO", "amount": "1234.56",
            "originAt": stamp(-12), "originSource": "GERADO_EM", "knownAt": stamp(-10), "contentHash": "c" * 64,
            "versionSeq": 1, "batchId": BATCH,
        }],
        "truncated": False,
        "sap": {"promoted": 0, "lots": [], "truncated": False},
    }


class CoverageStore(AuthFakeStore, FakeSyncStore):
    def __init__(self):
        super().__init__()
        self.evidence = evidence_body()
        self.evidence_error: Exception | None = None
        self.evidence_calls: list[dict] = []

    async def coverage_evidence(self, environment, base_cnpj, pa, metric, cutoff=None):
        self.evidence_calls.append({"environment": environment, "baseCnpj": base_cnpj, "pa": pa, "metric": metric,
                                    "cutoff": cutoff})
        if self.evidence_error is not None:
            raise self.evidence_error
        return self.evidence

    async def create_sync(self, *args, **kwargs):  # pragma: no cover - falha se for chamado
        raise AssertionError("GET /api/v1/cobertura não pode criar sincronização")

    async def enqueue_job(self, *args, **kwargs):  # pragma: no cover
        raise AssertionError("GET /api/v1/cobertura não pode enfileirar job")


@pytest.fixture
def store():
    fake = CoverageStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    from test_auth_companies import Client, register

    http = Client()
    assert register(http).status_code == 201
    return http


@pytest.fixture
def no_rfb(monkeypatch):
    """Qualquer tentativa de montar cliente da Receita ou baixar objeto reprova o teste."""
    def forbidden(*_args, **_kwargs):
        raise AssertionError("GET /api/v1/cobertura não pode contactar a Receita")

    monkeypatch.setattr(rfb.RfbClient, "__init__", forbidden)
    monkeypatch.setattr(rfb, "build_rfb", forbidden)
    monkeypatch.setattr(rfb, "build_rfb_client", forbidden)
    monkeypatch.setattr(rfb_download.ObjectDownloader, "__init__", forbidden)


def query(**overrides):
    params = {"environment": "demo", "baseCnpj": "99900001", "pa": "2026-11", "metrica": "DEBITO_APURADO"}
    params.update(overrides)
    return {key: value for key, value in params.items() if value is not None}


def assert_envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) == ENVELOPE, data
    assert data["code"] == code
    assert data["message"]
    assert response.headers["x-correlation-id"] == data["correlationId"]
    assert MARKER not in response.text
    return data


def test_at08_first_file_without_baseline_is_indeterminate_and_blocks_full_closing(client, store, no_rfb):
    """AT-08: primeiro arquivo sem baseline: RFB INDETERMINADA, SAP pendente, combinado nunca COMPLETA."""
    response = client.call("GET", URL, params=query())
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data) == {"escopo", "corte", "rfb", "sap", "combinado", "bloqueio", "correlationId"}
    assert data["escopo"] == {"environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS", "pa": "2026-11",
                              "metrica": "DEBITO_APURADO"}
    assert data["rfb"]["situacao"] == "INDETERMINADA"
    assert "SEM_BASELINE" in data["rfb"]["motivos"]
    assert data["rfb"]["abrangencia"] == {"lotes": 1, "fatosVisiveis": 1, "conflitos": 0, "lacunas": 0}
    evidence = data["rfb"]["evidencia"]
    assert evidence["declaracaoSeq"] == 1 and evidence["lotes"] == [BATCH] and evidence["truncada"] is False
    assert evidence["versoes"] == [{
        "chave": "000000000000000001", "versao": 1, "valor": "1234.56", "origemEm": stamp(-12).replace("+00:00", "Z"),
        "fonteOrigem": "GERADO_EM", "conhecidoEm": stamp(-10).replace("+00:00", "Z"), "lote": BATCH,
    }]
    assert len(evidence["hash"]) == 64
    assert data["sap"] == {"situacao": "INDETERMINADA", "motivos": ["SAP_NAO_IMPORTADO"],
                           "evidencia": {"promovidos": 0, "lotes": [], "truncada": False}}
    assert data["combinado"]["situacao"] == "INDETERMINADA"
    assert data["bloqueio"]["fechamentoCompleto"] is True
    assert data["correlationId"] == response.headers["x-correlation-id"]
    assert store.evidence_calls == [{"environment": "demo", "baseCnpj": "99900001", "pa": "2026-11",
                                     "metric": "DEBITO_APURADO", "cutoff": None}]
    assert store.jobs == {} and store.requests == {}, "GET não cria job nem solicitação"


def test_cutoff_is_forwarded_as_aware_instant(client, store, no_rfb):
    cut = stamp(-5)
    response = client.call("GET", URL, params=query(corte=cut))
    assert response.status_code == 200, response.text
    assert store.evidence_calls[0]["cutoff"] == datetime.fromisoformat(cut)


def test_no_promoted_batch_is_indeterminate(client, store):
    store.evidence = evidence_body(batches=[], versions=[], declared=False)
    data = client.call("GET", URL, params=query()).json()
    assert data["rfb"]["situacao"] == "INDETERMINADA" and data["rfb"]["motivos"] == ["SEM_LOTE_PROMOVIDO"]


def test_legacy_sint1_batch_is_indeterminate(client, store):
    store.evidence = evidence_body(declared=False, versions=[])
    data = client.call("GET", URL, params=query()).json()
    assert data["rfb"]["motivos"] == ["LOTE_SEM_PA_METRICA"]


def test_401_without_session(store):
    from test_auth_companies import Client

    response = Client().call("GET", URL, params=query())
    assert_envelope(response, 401, "UNAUTHENTICATED")
    assert store.evidence_calls == []


def test_404_when_scope_has_no_sync_request(client, store):
    store.evidence_error = NotFound(None)
    assert_envelope(client.call("GET", URL, params=query()), 404, "ESCOPO_SEM_SINCRONIZACAO")


@pytest.mark.parametrize("params", [
    query(pa="2026-13"), query(pa="202611"), query(metrica="DEBITO_INVENTADO"), query(baseCnpj="simciclo"),
    query(corte="2026-12-01T10:00:00"), query(corte="ontem"), query(pa=None), query(metrica=None),
    query(metrica=MARKER),
])
def test_422_invalid_query_never_echoes_values(client, store, params):
    assert_envelope(client.call("GET", URL, params=params), 422, "INVALID")
    assert store.evidence_calls == []


def test_422_unsupported_environment(client, store):
    assert_envelope(client.call("GET", URL, params=query(environment="producao")), 422, "AMBIENTE_NAO_SUPORTADO")
    assert store.evidence_calls == []


def test_422_cutoff_in_future(client, store):
    store.evidence_error = Conflict("CUTOFF_IN_FUTURE")
    assert_envelope(client.call("GET", URL, params=query(corte=stamp(60))), 422, "CORTE_FUTURO")


def test_503_when_persistence_is_unavailable(client, store):
    store.evidence_error = PersistenceError("indisponível")
    data = assert_envelope(client.call("GET", URL, params=query()), 503, "SERVICE_UNAVAILABLE")
    assert data["retryable"] is True


def test_503_when_persistence_returns_malformed_evidence(client, store):
    store.evidence = {**evidence_body(), "versions": [{"itemKey": "x"}]}
    assert_envelope(client.call("GET", URL, params=query()), 503, "SERVICE_UNAVAILABLE")


def test_post_is_not_allowed(client, store):
    assert_envelope(client.call("POST", URL, params=query()), 405, "METHOD_NOT_ALLOWED")
