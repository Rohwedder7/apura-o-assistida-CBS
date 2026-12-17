"""SPEC 06G · código HTTP da última resposta e motivo em cada passo do worker (cliente → worker → persistência).

Transporte sintético em memória (httpx.MockTransport) e persistência falsa (FakeSyncStore). Nada vai à Receita.
Os marcadores sintéticos (raiz, tíquete, token, URL assinada) nunca podem aparecer no que segue para a persistência.
"""
import asyncio
import json
import logging

import httpx
import pytest
from sync_fakes import FakeSyncStore

from cbs.observability import current_job, reset_job, set_job
from cbs.rawstore import RawStore
from cbs.rfb import RealTokenProvider, RfbClient, TokenError
from cbs.rfb_download import SIMULATED_OBJECT_HOST, ObjectDownloader
from cbs.rfb_feeds import FeedCatalog, default_schema_dir
from cbs.rfb_http import MOTIVOS
from cbs.syncs import SyncCreateIn
from cbs.worker import SyncWorker

BASE = "https://rfb.sintetico.invalid/apuracao-cbs/v2"
ROOT = "99900001"
TICKET = "TIQ-SINTETICO-06G"
TOKEN = "token-sintetico-06g"
SIGNED = f"https://{SIMULATED_OBJECT_HOST}/obj/arquivo-06g?assinatura=marcador-06g"
MARKERS = (ROOT, TICKET, TOKEN, "marcador-06g", "corpo-sintetico-06g")


def run(coroutine):
    return asyncio.run(coroutine)


class FixedToken:
    async def token(self, credential_ref):
        return TOKEN


class Script:
    """Respostas por (método, sufixo do caminho); cada item é status+corpo ou uma exceção do httpx."""

    def __init__(self, **routes):
        self.routes = {key: list(value) for key, value in routes.items()}
        self.calls: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        key = ("open" if request.method == "POST" else "status" if "/situacao/" in path
               else "link" if "/download/" in path else "object")
        self.calls.append(key)
        item = self.routes[key].pop(0) if len(self.routes[key]) > 1 else self.routes[key][0]
        if isinstance(item, Exception):
            raise item
        status, body = item
        content = body if isinstance(body, bytes) else json.dumps(body).encode()
        return httpx.Response(status, content=content, headers={"content-type": "application/json"})


class Store(FakeSyncStore):
    def sent(self):
        return [t.model_dump(exclude_none=True) for t in self.transitions]


def make(script: Script, tmp_path=None):
    store = Store()
    transport = httpx.MockTransport(script.handler)
    client = RfbClient(BASE, transport, FixedToken())
    downloader = ObjectDownloader(transport, frozenset({SIMULATED_OBJECT_HOST}))
    worker = SyncWorker(store, client, "worker-06g", jitter=lambda: 0.0, downloader=downloader,
                        catalog=FeedCatalog.load(default_schema_dir()),
                        raw_store=RawStore(tmp_path) if tmp_path else None)
    reg = run(store.create_sync(SyncCreateIn(environment="demo", credentialRef="cred-06g", baseCnpj=ROOT,
                                             feed="DEBITOS", idempotencyKey="chave-06g")))
    return store, worker, reg


def no_markers(value):
    # O tíquete do OPENED é o próprio contrato da 02A (fica na solicitação); fora dele, nenhum marcador.
    value = [{k: v for k, v in item.items() if k != "ticket"} for item in value]
    text = json.dumps(value, default=str)
    for marker in MARKERS:
        assert marker not in text, marker


OPENED_BODY = {"tiqueteSolicitacao": TICKET, "tEASegundos": 30}


def test_open_http_500_is_uncertain_with_status_and_reason():
    script = Script(open=[(500, {"mensagemErro": "corpo-sintetico-06g"})])
    store, worker, _ = make(script)
    assert run(worker.run_once()) == "abertura_incerta"
    [sent] = store.sent()
    assert sent["outcome"] == "ABERTURA_INCERTA" and sent["httpStatus"] == 500 and sent["motivo"] == "HTTP_INESPERADO"
    no_markers(store.sent())


@pytest.mark.parametrize("status, body, outcome", [
    (201, OPENED_BODY, "OPENED"),
    (400, {"codigoErro": "E400"}, "OPEN_REJECTED"),
    (429, {}, "RATE_LIMITED"),
])
def test_open_records_the_response_status(status, body, outcome):
    store, worker, _ = make(Script(open=[(status, body)]))
    run(worker.run_once())
    [sent] = store.sent()
    assert sent["outcome"] == outcome and sent["httpStatus"] == status and "motivo" not in sent


@pytest.mark.parametrize("error, motivo", [
    (httpx.ReadTimeout("t"), "TIMEOUT"), (httpx.ConnectError("c"), "TRANSPORTE"),
])
def test_open_without_response_has_reason_and_no_status_with_a_single_post(error, motivo):
    script = Script(open=[error])
    store, worker, _ = make(script)
    assert run(worker.run_once()) == "abertura_incerta"
    [sent] = store.sent()
    assert sent["motivo"] == motivo and "httpStatus" not in sent
    store.advance(3600)
    assert run(worker.run_once()) is None
    assert script.calls.count("open") == 1


@pytest.mark.parametrize("body, motivo", [
    ({"semTiquete": True}, "SEM_TIQUETE"), ({"tiqueteSolicitacao": TICKET, "situacao": "OUTRA"}, "SITUACAO_DESCONHECIDA"),
])
def test_open_2xx_with_unusable_body_keeps_the_status(body, motivo):
    store, worker, _ = make(Script(open=[(201, body)]))
    run(worker.run_once())
    [sent] = store.sent()
    assert sent["httpStatus"] == 201 and sent["motivo"] == motivo


def test_ticket_conflict_keeps_201_and_reason():
    store, worker, reg = make(Script(open=[(201, OPENED_BODY)]))
    store.requests["outro"] = {**store.requests[reg.requestId], "id": "outro", "ticket": TICKET}
    assert run(worker.run_once()) == "abertura_incerta"
    incerta = store.sent()[-1]
    assert incerta == {**incerta, "outcome": "ABERTURA_INCERTA", "httpStatus": 201, "motivo": "TICKET_CONFLICT"}


def test_reclaimed_opening_is_reivindicada_without_status():
    store, worker, reg = make(Script(open=[(201, OPENED_BODY)]))
    store.requests[reg.requestId]["state"] = "ABRINDO"
    run(worker.run_once())
    [sent] = store.sent()
    assert sent["motivo"] == "REIVINDICADA" and "httpStatus" not in sent


def opened(script, tmp_path=None):
    store, worker, reg = make(script, tmp_path)
    assert run(worker.run_once()) == "aberta"
    store.advance(301)
    return store, worker, reg


def test_poll_records_status_and_failures_carry_status_and_reason():
    script = Script(open=[(201, OPENED_BODY)], status=[
        (200, {"situacao": "PENDENTE"}), (500, {}), (503, {}), httpx.ReadTimeout("t"), (200, {"situacao": "X"})])
    store, worker, _ = opened(script)
    assert run(worker.run_once()) == "consultada"
    assert store.sent()[-1]["httpStatus"] == 200
    for _ in range(4):
        store.advance(1000)
        run(worker.run_once())
    assert [(f["code"], f["http_status"], f["motivo"]) for f in store.fails] == [
        ("RFB_INDISPONIVEL", 500, "HTTP_INESPERADO"), ("RFB_INDISPONIVEL", 503, "HTTP_INESPERADO"),
        ("RFB_INDISPONIVEL", None, "TIMEOUT"), ("RFB_RESPOSTA_INVALIDA", 200, "RESPOSTA_INVALIDA")]
    no_markers(store.sent())


def concluded(script, tmp_path):
    store, worker, reg = opened(script, tmp_path)
    assert run(worker.run_once()) == "concluida"
    return store, worker, reg


LINK = (200, {"urlAssinada": SIGNED})


def test_object_not_200_is_objeto_http_with_its_status(tmp_path):
    script = Script(open=[(201, OPENED_BODY)], status=[(200, {"situacao": "CONCLUIDA"})], link=[LINK],
                    object=[(500, b"")])
    store, worker, _ = concluded(script, tmp_path)
    assert run(worker.run_once()) == "download_retentativa"
    retry = store.sent()[-1]
    assert retry["outcome"] == "DOWNLOAD_RETRY" and retry["httpStatus"] == 500 and retry["motivo"] == "OBJETO_HTTP"
    no_markers(store.sent())


def test_file_rejected_after_download_keeps_200(tmp_path):
    script = Script(open=[(201, OPENED_BODY)], status=[(200, {"situacao": "CONCLUIDA"})], link=[LINK],
                    object=[(200, b"nao-e-um-arquivo-valido")])
    store, worker, _ = concluded(script, tmp_path)
    run(worker.run_once())
    last = store.sent()[-1]
    assert last["outcome"] in ("DOWNLOAD_REJECTED", "DOWNLOAD_RETRY") and last["httpStatus"] == 200


def test_link_404_then_situation_records_the_404(tmp_path):
    script = Script(open=[(201, OPENED_BODY)], status=[(200, {"situacao": "CONCLUIDA"})], link=[(404, {})])
    store, worker, _ = concluded(script, tmp_path)
    assert run(worker.run_once()) == "download_retentativa"
    assert store.sent()[-1]["httpStatus"] == 404


class Reservations:
    def __init__(self):
        self.outcomes = []

    async def reserve_rfb_token(self, environment, credential_ref, holder):
        return "00000000-0000-4000-8000-000000000001"

    async def resolve_rfb_token(self, reservation_id, outcome, holder, *, http_status=None, motivo=None, job_id=None):
        self.outcomes.append((outcome, http_status, motivo, job_id))


def provider(handler, reservations):
    async def credentials():
        return "cliente-06g", "segredo-06g"

    return RealTokenProvider(token_url="https://api.receitafederal.gov.br/token", credentials=credentials,
                             credential_ref="rfb-" + "0" * 32, environment="homologacao", holder="h-06g",
                             transport=httpx.MockTransport(handler), reservations=reservations)


JOB_A = "00000000-0000-4000-8000-00000000000a"
JOB_B = "00000000-0000-4000-8000-00000000000b"


@pytest.mark.parametrize("response, expected", [
    (lambda r: httpx.Response(200, json={"access_token": TOKEN, "expires_in": 600}), ("ISSUED", 200, None)),
    (lambda r: httpx.Response(401, json={"error": "invalid_client"}), ("FAILED", 401, None)),
    (lambda r: (_ for _ in ()).throw(httpx.ReadTimeout("t")), ("FAILED", None, "TIMEOUT")),
    (lambda r: httpx.Response(200, content=b"x"), ("FAILED", 200, "RESPOSTA_INVALIDA")),
    (lambda r: httpx.Response(502, json={}), ("FAILED", 502, "HTTP_INESPERADO")),
])
def test_token_outcome_carries_status_reason_and_the_job(response, expected):
    reservations = Reservations()
    token = set_job(JOB_A)
    try:
        try:
            run(provider(response, reservations).token())
        except TokenError:
            pass
    finally:
        reset_job(token)
    assert reservations.outcomes == [(*expected, JOB_A)]
    assert current_job() is None


def test_two_jobs_with_the_same_correlation_never_mix():
    reservations = Reservations()
    issued = provider(lambda r: httpx.Response(200, json={"access_token": TOKEN, "expires_in": 1}), reservations)
    for job in (JOB_A, JOB_B):
        token = set_job(job)
        try:
            run(issued.token())
        finally:
            reset_job(token)
    assert [item[3] for item in reservations.outcomes] == [JOB_A, JOB_B]


def test_cached_token_makes_no_outcome():
    reservations = Reservations()
    issued = provider(lambda r: httpx.Response(200, json={"access_token": TOKEN, "expires_in": 3600}), reservations)
    run(issued.token())
    run(issued.token())
    assert len(reservations.outcomes) == 1


def test_reasons_are_the_closed_list():
    assert MOTIVOS == ("TIMEOUT", "TRANSPORTE", "RESPOSTA_INVALIDA", "HTTP_INESPERADO", "SEM_TIQUETE",
                       "SITUACAO_DESCONHECIDA", "TICKET_CONFLICT", "REIVINDICADA", "OBJETO_HTTP")


def test_worker_log_never_has_markers(caplog):
    caplog.set_level(logging.INFO)
    _, worker, _ = make(Script(open=[(500, {"mensagemErro": "corpo-sintetico-06g"})]))
    run(worker.run_once())
    for marker in MARKERS:
        assert marker not in caplog.text
