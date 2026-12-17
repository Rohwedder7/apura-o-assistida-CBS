"""SPEC 02E · API pública de leitura RFB (/api/v1/sincronizacoes, /lotes-rfb, /fatos-rfb). Somente dados sintéticos.

A persistência é um fake em memória que reprova qualquer escrita de sincronização, job ou lote; todo transporte HTTP
de rede (Receita) falha se for usado. Os GETs só leem dados locais.
"""
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth
from cbs.batches import SourceBatchOut, SourceBatchPage
from cbs.main import app
from cbs.persistence import CursorNotFound, NotFound, get_persistence
from cbs.syncs import (
    RfbFactOut,
    RfbFactPage,
    RfbLatestFactOut,
    RfbLotFactPage,
    SyncListItem,
    SyncListPage,
    ingestion_state,
)

BASE = "99900001"
JOB_A = "00000000-0000-4000-8000-00000000000a"
JOB_B = "00000000-0000-4000-8000-00000000000b"
LOT_A = "00000000-0000-4000-8000-0000000000a1"
LOT_B = "00000000-0000-4000-8000-0000000000b1"
FACT = "00000000-0000-4000-8000-0000000000f1"
NI = "NI-SENTINELA-02E-77788899"
RAW_REF = "rfb/demo/sentinela-rawref.json"
TICKET = "tq-sentinela-02e"
URL_SENTINELA = "https://receita.sentinela.invalid"
ENVELOPE = {"code", "message", "correlationId", "retryable"}
NOW = datetime(2026, 12, 4, 13, 0, tzinfo=UTC)


def sync_item(job_id=JOB_A, **overrides):
    row: dict[str, Any] = {
        "jobId": job_id, "feed": "DEBITOS", "state": "PENDENTE", "openedAt": NOW, "updatedAt": NOW,
        "concludedAt": None, "errorCode": None, "remoteErrorCode": None, "rejectionPath": None, "rejectedSha256": None,
        "jobState": "QUEUED", "jobErrorCode": None, "nextAttemptAt": NOW, "resultBatchId": None,
    }
    row.update(overrides)
    return SyncListItem.model_validate(row)


def fact(**overrides):
    row: dict[str, Any] = {
        "id": FACT, "batchId": LOT_A, "ordinal": 1, "feed": "DEBITOS", "pa": "2026-11", "metric": "DEBITO_APURADO",
        "amount": "0.00", "valueSource": "OMITIDO_ZERO", "itemKey": "of1:0:55:SINTETICA-NFE-0002", "origem": 0,
        "documento": 55, "documentKey": "SINTETICA-NFE-0002", "tipo": None, "numeroDarf": None, "sequencial": None,
        "perspective": None, "sourcePointer": "/apuracao/0/debitos/1/cbs/apurado", "versionSeq": 2, "originAt": NOW,
        "originSource": "ATUALIZADO_EM", "knownAt": NOW,
    }
    row.update(overrides)
    return RfbFactOut.model_validate(row)


class ReadOnlyStore(AuthFakeStore):
    """Auth em memória + leituras RFB; escritas de sincronização, job ou lote reprovam o teste."""

    def __init__(self):
        super().__init__()
        self.syncs: dict[str, list[SyncListItem]] = {BASE: [sync_item(JOB_A), sync_item(JOB_B, feed="CREDITOS")]}
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def __getattr__(self, name):
        if name.startswith(("create_sync", "transition", "open_intent", "register_", "enqueue", "claim", "complete",
                            "fail_", "heartbeat", "checkpoint", "reserve_", "resolve_")):
            raise AssertionError(f"escrita proibida em GET: {name}")
        raise AttributeError(name)

    async def list_syncs(self, environment, base_cnpj, feed=None, after=None, limit=50, correlation_id=None):
        self.calls.append(("list_syncs", {"environment": environment, "base": base_cnpj, "feed": feed, "after": after,
                                          "limit": limit}))
        rows = [row for row in self.syncs.get(base_cnpj, []) if feed is None or row.feed == feed]
        if after is not None:
            ids = [row.jobId for row in rows]
            if after not in ids:
                raise CursorNotFound()
            rows = rows[ids.index(after) + 1:]
        page = rows[:limit]
        return SyncListPage(items=page, nextAfter=page[-1].jobId if len(rows) > limit else None)

    async def list_source_batches(self, environment, base_cnpj, origin, limit=50, after_version=0):
        self.calls.append(("list_source_batches", {"origin": origin, "limit": limit, "after": after_version}))
        if base_cnpj != BASE:
            return SourceBatchPage(batches=[], nextAfterVersion=None)
        batch = SourceBatchOut.model_validate({
            "id": LOT_A, "requestId": JOB_A, "environment": "demo", "baseCnpj": BASE, "origin": origin,
            "sha256": "a" * 64, "version": 1, "schemaVersion": "rfb-1.0.0", "generatedAt": NOW, "capturedAt": NOW,
            "recordCount": 2, "rawRef": RAW_REF, "rawBytes": 99, "itemCount": 2,
        })
        return SourceBatchPage(batches=[batch], nextAfterVersion=None)

    async def list_rfb_lot_facts(self, lot_id, environment, base_cnpj, after_ordinal=0, limit=100):
        self.calls.append(("list_rfb_lot_facts", {"lot": str(lot_id), "after": after_ordinal, "limit": limit}))
        if str(lot_id) != LOT_A or base_cnpj != BASE:
            raise NotFound()
        return RfbLotFactPage(facts=[fact(), fact(ordinal=2, amount="-12.50", valueSource="INFORMADO")],
                              nextAfterOrdinal=None)

    async def list_rfb_facts(self, environment, base_cnpj, feed, pa, after=None, limit=100):
        self.calls.append(("list_rfb_facts", {"feed": feed, "pa": pa, "after": after, "limit": limit}))
        if after is not None and after != FACT:
            raise CursorNotFound()
        sint = fact(itemKey="K1", valueSource=None, origem=None, documento=None, documentKey=None, sourcePointer=None,
                    originSource="GERADO_EM", amount="12.50")
        # SPEC 02H-S0: a última versão traz o sinal de empate divergente (mesma janela do snapshot).
        latest = [RfbLatestFactOut.model_validate({**row.model_dump(), "conflitoVersao": conflict})
                  for row, conflict in ((sint, False), (fact(), True))]
        return RfbFactPage(facts=latest, nextAfter=None)


@pytest.fixture
def store(monkeypatch):
    async def no_network(*_args, **_kwargs):
        raise AssertionError("transporte de rede (Receita) chamado em GET local")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    fake = ReadOnlyStore()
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


def get(http, path, **params):
    query = {"environment": "demo", "baseCnpj": BASE}
    query.update({key: value for key, value in params.items() if value is not None})
    return http.call("GET", path, params=query)


def envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) == ENVELOPE and data["code"] == code and data["message"]
    return data


def no_sentinels(response):
    for sentinel in (NI, RAW_REF, TICKET, URL_SENTINELA, "rawRef", "rawBytes", "attributes", "credentialRef",
                     "idempotencyKey", "contentHash", "requestId", "mensagemErro", "ticket", "payload"):
        assert sentinel not in response.text, sentinel


# ---- derivação pura ----

@pytest.mark.parametrize(("situacao", "job", "batch", "expected"), [
    ("CONCLUIDA", "SUCCEEDED", LOT_A, "PROMOVIDA"),
    ("DONE", "SUCCEEDED", LOT_A, "PROMOVIDA"),
    ("CONCLUIDA", "FAILED", None, "REJEITADA"),
    ("CONCLUIDA", "QUEUED", None, "AGUARDANDO_DOWNLOAD"),
    ("CONCLUIDA", "RUNNING", None, "AGUARDANDO_DOWNLOAD"),
    ("CONCLUIDA", "SUCCEEDED", None, "INDETERMINADA"),
    ("ERRO", "FAILED", None, "SEM_ARQUIVO"),
    ("EXPIRADA", "FAILED", None, "SEM_ARQUIVO"),
    ("ABERTURA_INCERTA", "FAILED", None, "SEM_ARQUIVO"),
    ("SOLICITADA", "QUEUED", None, "NAO_INICIADA"),
    ("ABRINDO", "RUNNING", None, "NAO_INICIADA"),
    ("COTA_ESGOTADA", "QUEUED", None, "NAO_INICIADA"),
    ("PENDENTE", "QUEUED", None, "NAO_INICIADA"),
    ("EM_PROCESSAMENTO", "QUEUED", None, "NAO_INICIADA"),
    ("DONE", "QUEUED", None, "INDETERMINADA"),
    ("PENDING", "QUEUED", None, "INDETERMINADA"),
])
def test_ingestion_state_table(situacao, job, batch, expected):
    assert ingestion_state(situacao, job, batch) == expected


# ---- /api/v1/sincronizacoes ----

def test_list_syncs_separates_consulta_and_ingestao(client, store):
    store.syncs[BASE] = [
        sync_item(JOB_A, state="CONCLUIDA", concludedAt=NOW, jobState="SUCCEEDED", nextAttemptAt=None,
                  resultBatchId=LOT_A),
        sync_item(JOB_B, state="CONCLUIDA", concludedAt=NOW, jobState="FAILED", nextAttemptAt=None,
                  jobErrorCode="ARQUIVO_SCHEMA_INCOMPATIVEL", rejectionPath="/apuracao/0/debitos",
                  rejectedSha256="b" * 64, remoteErrorCode="E_SINT"),
    ]
    response = get(client, "/api/v1/sincronizacoes")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"itens", "proximo", "simulated", "correlationId"}
    first, second = body["itens"]
    assert set(first) == {"jobId", "feed", "solicitadaEm", "atualizadaEm", "consulta", "ingestao", "erro"}
    assert first["consulta"] == {"situacao": "CONCLUIDA", "terminal": True, "concluidaEm": "2026-12-04T13:00:00Z",
                                 "codigoErroRemoto": None}
    assert first["ingestao"] == {"estado": "PROMOVIDA", "loteId": LOT_A, "proximaTentativaEm": None, "rejeicao": None}
    assert first["erro"] is None
    assert second["ingestao"]["estado"] == "REJEITADA"
    assert second["ingestao"]["rejeicao"] == {"caminho": "/apuracao/0/debitos", "sha256": "b" * 64}
    assert second["consulta"]["codigoErroRemoto"] == "E_SINT"
    assert second["erro"]["code"] == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    assert set(second["erro"]) == {"code", "message", "retryable"}
    no_sentinels(response)


def test_list_syncs_revalidates_exposed_codes(client, store):
    store.syncs[BASE] = [sync_item(JOB_A, state="CONCLUIDA", concludedAt=NOW, jobState="FAILED",
                                   jobErrorCode="ARQUIVO_SCHEMA_INCOMPATIVEL", remoteErrorCode=URL_SENTINELA,
                                   rejectionPath=URL_SENTINELA, rejectedSha256="XYZ")]
    item = get(client, "/api/v1/sincronizacoes").json()["itens"][0]
    assert item["consulta"]["codigoErroRemoto"] is None
    assert item["ingestao"]["rejeicao"] == {"caminho": None, "sha256": None}
    store.syncs[BASE] = [sync_item(JOB_A, state="ERRO", errorCode="CODIGO_FORA_DO_CATALOGO", jobState="FAILED",
                                   jobErrorCode="RFB_SITUACAO_ERRO")]
    assert get(client, "/api/v1/sincronizacoes").json()["itens"][0]["erro"]["code"] == "INTERNAL"


def test_next_attempt_only_when_queued(client, store):
    store.syncs[BASE] = [sync_item(JOB_A, state="CONCLUIDA", concludedAt=NOW, jobState="RUNNING")]
    item = get(client, "/api/v1/sincronizacoes").json()["itens"][0]
    assert item["ingestao"] == {"estado": "AGUARDANDO_DOWNLOAD", "loteId": None, "proximaTentativaEm": None,
                                "rejeicao": None}
    store.syncs[BASE] = [sync_item(JOB_A, state="CONCLUIDA", concludedAt=NOW, jobState="QUEUED")]
    item = get(client, "/api/v1/sincronizacoes").json()["itens"][0]
    assert item["ingestao"]["proximaTentativaEm"] == "2026-12-04T13:00:00Z"


def test_list_syncs_pagination_and_filters(client, store):
    first = get(client, "/api/v1/sincronizacoes", limite=1).json()
    assert [item["jobId"] for item in first["itens"]] == [JOB_A] and first["proximo"] == JOB_A
    second = get(client, "/api/v1/sincronizacoes", limite=1, apos=first["proximo"]).json()
    assert [item["jobId"] for item in second["itens"]] == [JOB_B] and second["proximo"] is None
    only = get(client, "/api/v1/sincronizacoes", feed="CREDITOS").json()
    assert [item["jobId"] for item in only["itens"]] == [JOB_B]
    assert store.calls[-1][1]["feed"] == "CREDITOS"
    empty = get(client, "/api/v1/sincronizacoes", baseCnpj="99900009")
    assert empty.status_code == 200 and empty.json()["itens"] == []


def test_list_syncs_errors(client, store, anonymous_client):
    envelope(anonymous_client.call("GET", "/api/v1/sincronizacoes", params={"environment": "demo", "baseCnpj": BASE}),
             401, "UNAUTHENTICATED")
    envelope(get(client, "/api/v1/sincronizacoes", environment="homologacao"), 422, "AMBIENTE_NAO_SUPORTADO")
    envelope(get(client, "/api/v1/sincronizacoes", baseCnpj="9990"), 422, "INVALID")
    envelope(get(client, "/api/v1/sincronizacoes", limite=0), 422, "INVALID")
    envelope(get(client, "/api/v1/sincronizacoes", limite=101), 422, "INVALID")
    envelope(get(client, "/api/v1/sincronizacoes", feed="SAP"), 422, "INVALID")
    envelope(get(client, "/api/v1/sincronizacoes", apos="nao-e-uuid"), 422, "CURSOR_INVALIDO")
    envelope(get(client, "/api/v1/sincronizacoes", apos="00000000-0000-4000-8000-000000000999"), 422, "CURSOR_INVALIDO")


@pytest.fixture
def anonymous_client(store):
    from test_auth_companies import Client

    return Client()


def test_detail_route_still_answers_by_job_id(client, store):
    # Regressão: GET /{jobId} continua roteado (o fake não implementa get_sync → AttributeError vira 500 interno).
    response = client.call("GET", f"/api/v1/sincronizacoes/{JOB_A}", params={"environment": "homologacao",
                                                                               "baseCnpj": BASE})
    envelope(response, 422, "AMBIENTE_NAO_SUPORTADO")


# ---- /api/v1/lotes-rfb ----

def test_list_lots_omits_raw_reference(client, store):
    response = get(client, "/api/v1/lotes-rfb", feed="DEBITOS", limite=10, apos=0)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["proximo"] is None
    [item] = body["itens"]
    assert set(item) == {"loteId", "feed", "versao", "sha256", "versaoEsquema", "geradoEm", "capturadoEm", "registros",
                         "itens"}
    assert item["loteId"] == LOT_A and item["feed"] == "DEBITOS" and item["registros"] == 2
    assert store.calls[-1] == ("list_source_batches", {"origin": "RFB_DEBITOS", "limit": 10, "after": 0})
    no_sentinels(response)


def test_list_lots_errors(client, store):
    envelope(get(client, "/api/v1/lotes-rfb"), 422, "INVALID")
    envelope(get(client, "/api/v1/lotes-rfb", feed="DEBITOS", environment="producao"), 422, "AMBIENTE_NAO_SUPORTADO")
    envelope(get(client, "/api/v1/lotes-rfb", feed="DEBITOS", limite=101), 422, "INVALID")
    envelope(get(client, "/api/v1/lotes-rfb", feed="DEBITOS", apos=-1), 422, "INVALID")
    assert get(client, "/api/v1/lotes-rfb", feed="DEBITOS", baseCnpj="99900009").json()["itens"] == []


# ---- fatos ----

def test_lot_facts_preserve_value_and_source(client, store):
    response = get(client, f"/api/v1/lotes-rfb/{LOT_A}/fatos", limite=500)
    assert response.status_code == 200, response.text
    first, second = response.json()["itens"]
    assert set(first) == {"loteId", "ordinal", "feed", "pa", "metrica", "valor", "valueSource", "identidade",
                          "perspectiva", "caminhoOrigem", "versaoFato", "origemEm", "origemFonte", "conhecidoEm"}
    assert first["valor"] == "0.00" and first["valueSource"] == "OMITIDO_ZERO"
    assert second["valor"] == "-12.50"
    assert first["identidade"] == {"itemKey": "of1:0:55:SINTETICA-NFE-0002", "origem": 0, "documento": 55,
                                   "chave": "SINTETICA-NFE-0002", "tipo": None, "numeroDarf": None, "sequencial": None}
    assert first["caminhoOrigem"] == "/apuracao/0/debitos/1/cbs/apurado" and first["versaoFato"] == 2
    no_sentinels(response)


def test_lot_facts_errors(client, store):
    envelope(get(client, f"/api/v1/lotes-rfb/{LOT_B}/fatos"), 404, "LOTE_RFB_NAO_ENCONTRADO")
    envelope(get(client, f"/api/v1/lotes-rfb/{LOT_A}/fatos", limite=501), 422, "INVALID")
    envelope(get(client, f"/api/v1/lotes-rfb/{LOT_A}/fatos", limite=0), 422, "INVALID")
    envelope(get(client, f"/api/v1/lotes-rfb/{LOT_A}/fatos", environment="homologacao"), 422, "AMBIENTE_NAO_SUPORTADO")


def test_latest_facts_semantics(client, store):
    response = get(client, "/api/v1/fatos-rfb", feed="DEBITOS", pa="2026-11")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["semantica"] == "ULTIMA_VERSAO_CONHECIDA"
    assert set(body) == {"itens", "proximo", "semantica"}
    sint = body["itens"][0]
    assert [item["conflitoVersao"] for item in body["itens"]] == [False, True]
    assert set(sint) == {"loteId", "ordinal", "feed", "pa", "metrica", "valor", "valueSource", "identidade",
                         "perspectiva", "caminhoOrigem", "versaoFato", "origemEm", "origemFonte", "conhecidoEm",
                         "conflitoVersao"}
    assert sint["identidade"] == {"itemKey": "K1", "origem": None, "documento": None, "chave": None, "tipo": None,
                                  "numeroDarf": None, "sequencial": None}
    assert sint["valueSource"] is None and sint["valor"] == "12.50"
    assert store.calls[-1] == ("list_rfb_facts", {"feed": "DEBITOS", "pa": "2026-11", "after": None, "limit": 100})
    no_sentinels(response)


def test_latest_facts_errors(client, store):
    envelope(get(client, "/api/v1/fatos-rfb", feed="DEBITOS"), 422, "INVALID")
    envelope(get(client, "/api/v1/fatos-rfb", pa="2026-11"), 422, "INVALID")
    envelope(get(client, "/api/v1/fatos-rfb", feed="DEBITOS", pa="2026-13"), 422, "INVALID")
    envelope(get(client, "/api/v1/fatos-rfb", feed="DEBITOS", pa="2026-11", limite=501), 422, "INVALID")
    envelope(get(client, "/api/v1/fatos-rfb", feed="DEBITOS", pa="2026-11", apos="x"), 422, "CURSOR_INVALIDO")
    envelope(get(client, "/api/v1/fatos-rfb", feed="DEBITOS", pa="2026-11", apos=LOT_B), 422, "CURSOR_INVALIDO")
    envelope(get(client, "/api/v1/fatos-rfb", feed="DEBITOS", pa="2026-11", environment="homologacao"), 422,
             "AMBIENTE_NAO_SUPORTADO")
