"""SPEC 02A/02B · worker sobre FakeSyncStore e simulador da Receita (AT-05, AT-06 e AT-07).

Cobre AT-07 (cota): a última abertura é disputada sem repetição cega; desfecho incerto vira estado acionável e nunca
dispara outro POST, mesmo após reinício. Cobre também a espera limitada com ETA −1. Somente dados sintéticos.
"""
import asyncio
import logging
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sync_fakes import FakeSyncStore

from cbs.persistence import Conflict, QuotaExhausted
from cbs.rawstore import RawStore
from cbs.rfb import (
    REQUEST_TIMEOUT,
    SIMULATED_BASE_URL,
    RfbClient,
    RfbDownloadError,
    SimulatedTokenProvider,
    TokenError,
)
from cbs.rfb_download import SIMULATED_OBJECT_HOST, ObjectDownloader
from cbs.rfb_feeds import FeedCatalog, default_schema_dir
from cbs.rfb_simulator import RfbSimulator, load_simulator
from cbs.syncs import SyncCreateIn
from cbs.worker import LEASE_SECONDS, WORKER_KINDS, SyncWorker

FIXTURE = Path(__file__).resolve().parents[3] / "fixtures" / "rfb-simulador.demo.json"


class Crash(BaseException):
    """Queda simulada do processo (não é capturada pelo worker)."""


def run(coroutine):
    return asyncio.run(coroutine)


def simulator() -> RfbSimulator:
    return load_simulator(FIXTURE, seed="semente-sintetica")


def rfb(sim: RfbSimulator) -> RfbClient:
    return RfbClient(SIMULATED_BASE_URL, sim.transport(), SimulatedTokenProvider())


def worker(store, sim, name="worker-sintetico-1", jitter=0.0) -> SyncWorker:
    return SyncWorker(store, rfb(sim), name, jitter=lambda: jitter)


def create(store, base="99900001", feed="DEBITOS", key=None, credential="cred-sintetica-01"):
    body = SyncCreateIn(environment="demo", credentialRef=credential, baseCnpj=base, feed=feed,
                        idempotencyKey=key or f"chave-{base}-{feed}")
    return run(store.create_sync(body))


def state(store, registration):
    return store.requests[registration.requestId]


def job(store, registration):
    return store.jobs[registration.jobId]


def test_worker_claims_only_sync_feed_and_timeouts_fit_half_lease():
    store, sim = FakeSyncStore(), simulator()
    assert run(worker(store, sim).run_once()) is None
    # SPEC 02H-S3/S4: além da consulta, só backfill e reprocessamento (sem Receita); nunca teste de token ou SAP.
    expected = ["SYNC_FEED", "RFB_BACKFILL", "RFB_REPROCESS"]
    assert store.claims == [expected] and WORKER_KINDS == expected
    total = REQUEST_TIMEOUT.connect + REQUEST_TIMEOUT.read + REQUEST_TIMEOUT.write + REQUEST_TIMEOUT.pool
    assert total < LEASE_SECONDS / 2


def test_full_cycle_persists_ticket_before_rescheduling_and_never_polls_early():
    store, sim = FakeSyncStore(), simulator()
    reg = create(store)
    w = worker(store, sim)
    assert run(w.run_once()) == "aberta"
    request, queued = state(store, reg), job(store, reg)
    assert request["state"] == "PENDENTE" and request["ticket"].startswith("sim-ciclo-")
    assert request["etaSeconds"] is None, "ETA −1 vira indisponível"
    assert queued["state"] == "QUEUED" and queued["leaseOwner"] is None
    assert queued["nextAttemptAt"] - store.now == timedelta(seconds=30)
    assert store.reservations[0]["outcome"] == "ACCEPTED"
    assert sim.post_count == 1

    assert run(w.run_once()) is None, "sem loop ativo: nada elegível antes do atraso"
    assert sim.status_count == 0
    store.advance(30)
    assert run(w.run_once()) == "consultada"
    assert state(store, reg)["state"] == "PENDENTE"
    store.advance(60)
    assert run(w.run_once()) == "consultada"
    assert state(store, reg)["state"] == "EM_PROCESSAMENTO"
    store.advance(120)
    assert run(w.run_once()) == "concluida"
    parked = job(store, reg)
    assert state(store, reg)["state"] == "CONCLUIDA"
    assert parked["step"] == "AGUARDA_DOWNLOAD" and parked["state"] == "QUEUED"
    assert parked["nextAttemptAt"] == store.now
    assert sim.post_count == 1 and sim.status_count == 3
    assert parked["attempts"] <= 1, "reagendamentos planejados não consomem tentativas"


def test_at07_two_workers_race_for_the_last_slot_only_one_post():
    """AT-07 (Python): limite 1, dois workers; o perdedor nunca chama o transporte."""
    store, sim = FakeSyncStore(daily_limit=2), simulator()
    first = create(store, "99900001")
    second = create(store, "99900002")
    store.daily_limit = 1
    one, two = worker(store, sim, "worker-a"), worker(store, sim, "worker-b")

    async def race():
        return await asyncio.gather(one.run_once(), two.run_once())

    results = sorted(run(race()))
    assert results == ["aberta", "cota_esgotada"]
    assert sim.post_count == 1, "transporte: 1 para o vencedor e 0 para o perdedor"
    states = sorted([state(store, first)["state"], state(store, second)["state"]])
    assert states == ["COTA_ESGOTADA", "PENDENTE"]
    loser = first if state(store, first)["state"] == "COTA_ESGOTADA" else second
    assert job(store, loser)["nextAttemptAt"] == store.next_bucket_at() + timedelta(seconds=60)
    assert len(store.reservations) == 1
    assert run(one.run_once()) is None and sim.post_count == 1


def drive_to_concluded(store, sim, w):
    reg = create(store)
    assert run(w.run_once()) == "aberta"
    store.advance(30)
    assert run(w.run_once()) == "consultada"
    store.advance(60)
    assert run(w.run_once()) == "consultada"
    store.advance(120)
    assert run(w.run_once()) == "concluida"
    return reg


def complete_worker(store, sim, raw_root, client=None):
    client = client or rfb(sim)
    return SyncWorker(
        store, client, "worker-download", jitter=lambda: 0.0,
        downloader=ObjectDownloader(
            sim.object_transport(), frozenset({SIMULATED_OBJECT_HOST}), resolver=sim.resolve_object_host,
        ),
        catalog=FeedCatalog.load(default_schema_dir()), raw_store=RawStore(raw_root),
    )


def test_download_promotes_one_batch_from_private_hash_addressed_raw(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = drive_to_concluded(store, sim, w)

    assert run(w.run_once()) == "baixada"
    assert len(store.batches) == 1
    batch_id, batch = next(iter(store.batches.items()))
    assert batch.rawRef.endswith(".json") and (tmp_path / batch.rawRef).is_file()
    assert job(store, reg)["state"] == "SUCCEEDED"
    assert job(store, reg)["result"] == {"batchId": batch_id}
    assert state(store, reg)["state"] == "CONCLUIDA"
    assert sim.link_count == 1 and sim.object_count == 1 and sim.post_count == 1


class MissingLinkOnce(RfbClient):
    def __init__(self, base: RfbClient):
        self.base = base
        self.not_found = 0

    async def token(self, credential_ref):
        return await self.base.token(credential_ref)

    async def status(self, ticket, token):
        return await self.base.status(ticket, token)

    async def open(self, feed, base_cnpj, token):
        return await self.base.open(feed, base_cnpj, token)

    async def download_link(self, ticket, token):
        if self.not_found == 0:
            self.not_found += 1
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL", not_found=True)
        return await self.base.download_link(ticket, token)


def test_link_404_rechecks_status_and_retries_same_ticket_without_new_post(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    client = MissingLinkOnce(rfb(sim))
    w = complete_worker(store, sim, tmp_path, client)
    reg = drive_to_concluded(store, sim, w)

    assert run(w.run_once()) == "download_retentativa"
    assert sim.post_count == 1 and sim.status_count == 4
    store.advance(60)
    assert run(w.run_once()) == "baixada"
    assert len(store.batches) == 1 and sim.post_count == 1
    assert state(store, reg)["ticket"].startswith("sim-ciclo-")


def test_download_window_expiry_creates_gap_without_object_request(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    drive_to_concluded(store, sim, w)
    store.advance(49 * 3600)

    assert run(w.run_once()) == "download_expirado"
    assert sim.link_count == 0 and sim.object_count == 0 and len(store.batches) == 0
    queued = next(iter(store.jobs.values()))
    assert queued["state"] == "FAILED" and queued["errorCode"] == "RFB_DOWNLOAD_PRAZO_EXCEDIDO"


def test_at07_three_requests_with_limit_two_third_is_refused_at_creation():
    store = FakeSyncStore(daily_limit=2)
    create(store, "99900001")
    create(store, "99900002")
    with pytest.raises(QuotaExhausted) as raised:
        create(store, "99900003")
    assert raised.value.next_eligible_at == store.next_bucket_at()


def test_at07_timeout_on_post_is_uncertain_and_restart_never_reposts():
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, "99900004")
    assert run(worker(store, sim).run_once()) == "abertura_incerta"
    assert sim.post_count == 1
    request = state(store, reg)
    assert request["state"] == "ABERTURA_INCERTA" and request["ticket"] is None
    assert job(store, reg)["state"] == "FAILED" and job(store, reg)["retryable"] is False
    assert store.reservations[0]["outcome"] == "UNCERTAIN"
    store.advance(3 * 24 * 3600)
    restarted = worker(store, sim, "worker-reiniciado")
    assert run(restarted.run_once()) is None
    assert sim.post_count == 1


class CrashAfterOpenIntent(FakeSyncStore):
    async def open_intent(self, lease):
        result = await super().open_intent(lease)
        raise Crash()
        return result  # pragma: no cover


class CrashBeforeRecording(FakeSyncStore):
    crashed = False

    async def transition_sync(self, lease, transition):
        if not self.crashed:
            self.crashed = True
            raise Crash()
        return await super().transition_sync(lease, transition)


class CrashAfterRecording(FakeSyncStore):
    crashed = False

    async def transition_sync(self, lease, transition):
        view = await super().transition_sync(lease, transition)
        if not self.crashed:
            self.crashed = True
            raise Crash()
        return view


@pytest.mark.parametrize("store_class, posts, final_state, outcome", [
    (CrashAfterOpenIntent, 0, "ABERTURA_INCERTA", "abertura_incerta"),
    (CrashBeforeRecording, 1, "ABERTURA_INCERTA", "abertura_incerta"),
    (CrashAfterRecording, 1, "PENDENTE", "consultada"),
])
def test_at07_crash_points_never_repeat_the_post(store_class, posts, final_state, outcome):
    store, sim = store_class(), simulator()
    reg = create(store)
    with pytest.raises(Crash):
        run(worker(store, sim, "worker-que-cai").run_once())
    assert sim.post_count == posts
    store.advance(LEASE_SECONDS + 1)
    assert run(worker(store, sim, "worker-novo").run_once()) == outcome
    assert sim.post_count == posts, "reinício não repete o POST"
    assert state(store, reg)["state"] == final_state
    assert run(worker(store, sim, "worker-terceiro").run_once()) is None


def test_eta_unknown_backs_off_with_jitter_up_to_300s_and_deadline_ends_polling():
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, "99900011")
    w = worker(store, sim, jitter=0.2)
    assert run(w.run_once()) == "aberta"
    delays = []
    while True:
        queued = job(store, reg)
        assert queued["state"] == "QUEUED" and queued["leaseOwner"] is None
        delay = (queued["nextAttemptAt"] - store.now).total_seconds()
        delays.append(delay)
        before = sim.status_count
        assert run(w.run_once()) is None, "claim imediato não encontra o job"
        assert sim.status_count == before
        store.advance(delay)
        if (store.now - state(store, reg)["remoteOpenedAt"]).total_seconds() > 240 * 60:
            break
        assert run(w.run_once()) == "consultada"
        assert sim.status_count == before + 1, "uma consulta por execução"
    assert delays[:5] == [36, 72, 144, 288, 300]
    assert all(30 <= delay <= 300 for delay in delays)
    statuses = sim.status_count
    assert run(w.run_once()) == "prazo_excedido"
    assert sim.status_count == statuses, "prazo excedido não consulta de novo"
    request = state(store, reg)
    assert request["state"] == "ERRO" and request["errorCode"] == "RFB_PROCESSAMENTO_EXCEDIDO"
    assert job(store, reg)["state"] == "FAILED"
    assert job(store, reg)["attempts"] <= 1
    assert sim.post_count == 1


@pytest.mark.parametrize("base, error_code", [("99900006", "RFB_ACESSO_NEGADO"), ("99900007", "RFB_REQUISICAO_INVALIDA")])
def test_definitive_rejection_becomes_error_without_repetition(base, error_code):
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, base)
    assert run(worker(store, sim).run_once()) == "rejeitada"
    assert state(store, reg)["state"] == "ERRO" and state(store, reg)["errorCode"] == error_code
    store.advance(3600)
    assert run(worker(store, sim).run_once()) is None
    assert sim.post_count == 1


@pytest.mark.parametrize("base, outcome", [("99900010", "abertura_incerta"), ("99900012", "abertura_incerta")])
def test_ambiguous_success_or_5xx_is_uncertain(base, outcome):
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, base)
    assert run(worker(store, sim).run_once()) == outcome
    assert state(store, reg)["state"] == "ABERTURA_INCERTA"


def test_remote_429_suspends_bucket_and_reschedules_same_request():
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, "99900005")
    assert run(worker(store, sim).run_once()) == "limitada"
    assert state(store, reg)["state"] == "COTA_ESGOTADA"
    assert job(store, reg)["nextAttemptAt"] - store.now == timedelta(seconds=600)
    with pytest.raises(QuotaExhausted):
        create(store, "99900001")
    assert sim.post_count == 1


@pytest.mark.parametrize("base, final_state, code", [
    ("99900008", "ERRO", "RFB_SITUACAO_ERRO"), ("99900009", "EXPIRADA", "RFB_SITUACAO_EXPIRADA"),
])
def test_terminal_situations(base, final_state, code):
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, base)
    w = worker(store, sim)
    run(w.run_once())
    for _ in range(3):
        store.advance(300)
        run(w.run_once())
    assert state(store, reg)["state"] == final_state and state(store, reg)["errorCode"] == code
    assert job(store, reg)["state"] == "FAILED"


def test_status_failure_is_retried_through_job_backoff_keeping_the_ticket():
    store, sim = FakeSyncStore(), simulator()
    reg = create(store)
    w = worker(store, sim)
    run(w.run_once())
    ticket = state(store, reg)["ticket"]

    def unavailable(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    broken = SyncWorker(store, RfbClient(SIMULATED_BASE_URL, httpx.MockTransport(unavailable), SimulatedTokenProvider()),
                        "worker-sem-rede", jitter=lambda: 0.0)
    store.advance(30)
    assert run(broken.run_once()) == "falha_consulta"
    assert job(store, reg)["state"] == "QUEUED" and job(store, reg)["errorCode"] == "RFB_INDISPONIVEL"
    assert state(store, reg)["state"] == "PENDENTE" and state(store, reg)["ticket"] == ticket
    store.advance(60)
    assert run(w.run_once()) == "consultada"
    assert sim.post_count == 1


class TicketConflictStore(FakeSyncStore):
    async def transition_sync(self, lease, transition):
        if transition.outcome == "OPENED":
            raise Conflict("TICKET_CONFLICT")
        return await super().transition_sync(lease, transition)


def test_ticket_conflict_is_recorded_as_uncertain():
    store, sim = TicketConflictStore(), simulator()
    reg = create(store)
    assert run(worker(store, sim).run_once()) == "abertura_incerta"
    assert state(store, reg)["state"] == "ABERTURA_INCERTA"


def test_lease_lost_during_open_intent_makes_no_post():
    class LeaseLost(FakeSyncStore):
        async def open_intent(self, lease):
            raise Conflict("LEASE_LOST")

    store, sim = LeaseLost(), simulator()
    create(store)
    assert run(worker(store, sim).run_once()) == "lease_perdido"
    assert sim.post_count == 0


def test_worker_logs_have_no_root_or_ticket(caplog):
    store, sim = FakeSyncStore(), simulator()
    reg = create(store)
    with caplog.at_level(logging.INFO):
        w = worker(store, sim)
        run(w.run_once())
        store.advance(30)
        run(w.run_once())
    ticket = state(store, reg)["ticket"]
    assert "sync_worker" in caplog.text
    assert "99900001" not in caplog.text and ticket not in caplog.text
    assert "cred-sintetica-01" not in caplog.text


def test_invalid_payload_fails_the_job_without_post():
    store, sim = FakeSyncStore(), simulator()
    reg = create(store)
    job(store, reg)["payload"] = {"feed": "OUTRO", "credentialRef": "cred-sintetica-01"}
    assert run(worker(store, sim).run_once()) == "payload_invalido"
    assert job(store, reg)["state"] == "FAILED" and job(store, reg)["errorCode"] == "PAYLOAD_INVALIDO"
    # Job SYNC_FEED que termina FAILED encerra a solicitação (não fica SOLICITADA ocupando a cota pendente).
    assert state(store, reg)["state"] == "ERRO" and state(store, reg)["errorCode"] == "PAYLOAD_INVALIDO"
    assert sim.post_count == 0


# ---- SPEC 02C · fatos e declaração de cobertura enviados na promoção (AT-08) ----


def test_at08_download_sends_facts_and_first_declaration_is_indeterminate(tmp_path):
    """AT-08: primeiro arquivo sem baseline: declaração INDETERMINADA/SEM_BASELINE e fatos com PA/métrica/origem."""
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    drive_to_concluded(store, sim, w)

    assert run(w.run_once()) == "baixada"
    batch = next(iter(store.batches.values()))
    assert batch.schemaVersion.startswith("rfb-1.0.0.")
    # SPEC 02D: formato oficial; PA 11/2026 vira 2026-11, várias métricas por item e origem = atualizacao.
    assert batch.items and all(item.pa == "2026-11" for item in batch.items)
    assert {item.metric for item in batch.items} >= {"DEBITO_APURADO", "DEBITO_SALDO", "DEBITO_PGTO_ANTECIPADO"}
    assert all(item.originSource == "ATUALIZADO_EM" and item.originAt <= batch.generatedAt for item in batch.items)
    keys = {item.__dict__["key"] for item in batch.items}
    assert keys == {"of1:0:55:SIMULADA-NFE-DEBITO-0001", "of1:20:55:SIMULADA-NFE-DEBITO-0001"}
    apurado = next(item for item in batch.items if item.metric == "DEBITO_APURADO" and item.origem == 0)
    assert str(apurado.amount) == "1234.56" and apurado.valueSource == "INFORMADO"
    assert apurado.sourcePointer == "/apuracao/0/debitos/0/cbs/apurado"
    assert next(item for item in batch.items if item.metric == "DEBITO_PGTO_ANTECIPADO").valueSource == "OMITIDO_ZERO"
    assert store.heartbeats == [120], "lease estendido antes de registrar o lote"
    assert batch.coverage.state == "INDETERMINADA" and batch.coverage.reasons == ["SEM_BASELINE"]
    assert batch.coverage.basedOnSeq is None and batch.coverage.baselineRef is None
    history = store.coverage[("demo", "99900001", "DEBITOS")]
    assert [(item["seq"], item["state"], item["validTo"]) for item in history] == [(1, "INDETERMINADA", None)]


def test_second_download_is_based_on_the_open_declaration(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    drive_to_concluded(store, sim, w)
    assert run(w.run_once()) == "baixada"
    store.advance(3600)
    reg = create(store, key="chave-segunda")
    store.daily_limit = 10
    assert run(w.run_once()) == "aberta"
    store.advance(30)
    assert run(w.run_once()) == "consultada"
    store.advance(60)
    assert run(w.run_once()) == "consultada"
    store.advance(120)
    assert run(w.run_once()) == "concluida"
    assert run(w.run_once()) == "baixada"
    second = store.batches[job(store, reg)["result"]["batchId"]]
    assert second.coverage.basedOnSeq == 1 and second.coverage.reasons == ["SEM_BASELINE"]
    history = store.coverage[("demo", "99900001", "DEBITOS")]
    assert [item["seq"] for item in history] == [1, 2] and history[0]["validTo"] is not None


def test_stale_coverage_is_reread_and_retried_once_safely(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = drive_to_concluded(store, sim, w)
    store.batch_conflicts = ["COVERAGE_STALE"]
    reads = store.coverage_reads

    assert run(w.run_once()) == "baixada"
    assert store.coverage_reads - reads == 2, "relê a declaração aberta antes de repetir"
    assert len(store.batches) == 1 and job(store, reg)["state"] == "SUCCEEDED"
    assert sim.object_count == 1, "repetição local: o objeto não é baixado de novo"


def test_persistently_stale_coverage_fails_the_job_as_retryable(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = drive_to_concluded(store, sim, w)
    store.batch_conflicts = ["COVERAGE_STALE"] * 3

    assert run(w.run_once()) == "cobertura_concorrente"
    queued = job(store, reg)
    assert queued["errorCode"] == "COVERAGE_STALE" and queued["retryable"] is True
    assert store.batches == {}


def test_clock_regression_fails_retryable_without_batch(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = drive_to_concluded(store, sim, w)
    store.batch_conflicts = ["CLOCK_REGRESSION"]

    assert run(w.run_once()) == "relogio_regrediu"
    queued = job(store, reg)
    assert queued["errorCode"] == "CLOCK_REGRESSION" and queued["retryable"] is True
    assert store.batches == {}


@pytest.mark.parametrize("conflict, code", [("DUPLICATE_FACT_KEY", "ARQUIVO_FATO_DUPLICADO"),
                                            ("ORIGIN_IN_FUTURE", "ARQUIVO_DATA_FUTURA")])
def test_fact_rejections_from_persistence_become_download_rejected(tmp_path, conflict, code):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = drive_to_concluded(store, sim, w)
    store.batch_conflicts = [conflict]

    assert run(w.run_once()) == "arquivo_rejeitado"
    assert state(store, reg)["errorCode"] == code
    assert job(store, reg)["state"] == "FAILED" and store.batches == {}


def test_lease_lost_on_promotion_writes_nothing(tmp_path):
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    drive_to_concluded(store, sim, w)
    store.batch_conflicts = ["LEASE_LOST"]

    assert run(w.run_once()) == "lease_perdido"
    assert store.batches == {} and store.coverage == {}


# ---- SPEC 02D-1 · erros HTTP, codigoErro saneado e token real (ADR 013) ----

def scripted(handlers):
    """Cliente cujo transporte responde por método: POST = abertura, GET situacao/download."""

    def handler(request: httpx.Request) -> httpx.Response:
        kind = "open" if request.method == "POST" else ("link" if "/download/" in request.url.path else "status")
        return handlers[kind](request)

    return RfbClient(SIMULATED_BASE_URL, httpx.MockTransport(handler), SimulatedTokenProvider())


def opened(_request):
    return httpx.Response(201, json={"tiqueteSolicitacao": "tq-sintetico-02d", "tEASegundos": -1})


@pytest.mark.parametrize("status, code", [(400, "RFB_REQUISICAO_INVALIDA"), (401, "RFB_NAO_AUTORIZADO"),
                                          (403, "RFB_ACESSO_NEGADO")])
def test_open_rejection_persists_sanitized_remote_code(status, code):
    store = FakeSyncStore()
    reg = create(store)
    client = scripted({"open": lambda _r: httpx.Response(status, json={
        "codigoErro": "CODIGO_SINTETICO", "mensagemErro": "mensagem sintetica que nao pode ser gravada"})})
    assert run(SyncWorker(store, client, "w1", jitter=lambda: 0.0).run_once()) == "rejeitada"
    request = state(store, reg)
    assert (request["state"], request["errorCode"], request["remoteErrorCode"]) == ("ERRO", code, "CODIGO_SINTETICO")
    assert "mensagem" not in repr(request)


@pytest.mark.parametrize("status", [404, 500])
def test_open_404_or_500_is_uncertain_once_with_remote_code(status):
    store = FakeSyncStore()
    reg = create(store)
    posts = []

    def fail(request):
        posts.append(request)
        return httpx.Response(status, json={"codigoErro": "ERRO_INTERNO"})

    w = SyncWorker(store, scripted({"open": fail}), "w1", jitter=lambda: 0.0)
    assert run(w.run_once()) == "abertura_incerta"
    assert state(store, reg)["state"] == "ABERTURA_INCERTA"
    assert state(store, reg)["remoteErrorCode"] == "ERRO_INTERNO"
    store.advance(3600)
    assert run(w.run_once()) is None
    assert len(posts) == 1


def test_open_intent_clears_previous_remote_code():
    store = FakeSyncStore()
    reg = create(store)
    state(store, reg)["remoteErrorCode"] = "ANTERIOR"
    run(SyncWorker(store, scripted({"open": opened}), "w1", jitter=lambda: 0.0).run_once())
    assert state(store, reg)["remoteErrorCode"] is None


def test_status_429_reschedules_as_polled_bounded_by_300s():
    store = FakeSyncStore()
    reg = create(store)
    limited = scripted({"open": opened, "status": lambda _r: httpx.Response(429, headers={"retry-after": "120"})})
    w = SyncWorker(store, limited, "w1", jitter=lambda: 0.0)
    run(w.run_once())
    store.advance(30)
    assert run(w.run_once()) == "limitada_situacao"
    assert state(store, reg)["state"] == "PENDENTE"
    assert job(store, reg)["state"] == "QUEUED"
    assert job(store, reg)["nextAttemptAt"] - store.now == timedelta(seconds=120)
    huge = scripted({"open": opened, "status": lambda _r: httpx.Response(429, headers={"retry-after": "9000"})})
    store.advance(120)
    run(SyncWorker(store, huge, "w2", jitter=lambda: 0.0).run_once())
    assert job(store, reg)["nextAttemptAt"] - store.now == timedelta(seconds=300)


@pytest.mark.parametrize("status, code", [(400, "RFB_REQUISICAO_INVALIDA"), (403, "RFB_ACESSO_NEGADO"),
                                          (404, "RFB_TIQUETE_DESCONHECIDO"), (500, "RFB_INDISPONIVEL")])
def test_other_status_errors_fail_retryable_keeping_ticket(status, code):
    store = FakeSyncStore()
    reg = create(store)
    w = SyncWorker(store, scripted({"open": opened, "status": lambda _r: httpx.Response(status)}), "w1",
                   jitter=lambda: 0.0)
    run(w.run_once())
    store.advance(30)
    assert run(w.run_once()) == "falha_consulta"
    assert job(store, reg)["state"] == "QUEUED" and job(store, reg)["errorCode"] == code
    assert state(store, reg)["ticket"] == "tq-sintetico-02d"


def test_unknown_situation_never_promotes():
    store = FakeSyncStore()
    reg = create(store)
    w = SyncWorker(store, scripted({"open": opened,
                                    "status": lambda _r: httpx.Response(200, json={"situacao": "NOVA"})}),
                   "w1", jitter=lambda: 0.0)
    run(w.run_once())
    store.advance(30)
    assert run(w.run_once()) == "falha_consulta"
    assert state(store, reg)["state"] == "PENDENTE"
    assert job(store, reg)["errorCode"] == "RFB_RESPOSTA_INVALIDA"
    assert store.batches == {}


def test_situacao_erro_persists_remote_code():
    store = FakeSyncStore()
    reg = create(store)
    erro = scripted({"open": opened, "status": lambda _r: httpx.Response(200, json={
        "situacao": "ERRO", "codigoErro": "FALHA_PROCESSAMENTO", "mensagemErro": "texto sintetico"})})
    w = SyncWorker(store, erro, "w1", jitter=lambda: 0.0)
    run(w.run_once())
    store.advance(30)
    run(w.run_once())
    request = state(store, reg)
    assert (request["state"], request["errorCode"], request["remoteErrorCode"]) == (
        "ERRO", "RFB_SITUACAO_ERRO", "FALHA_PROCESSAMENTO")


@pytest.mark.parametrize("raw, kept", [("EXPIRADA", "EXPIRADA"), ("fora do padrão", None), (None, None)])
def test_situacao_expirada_persists_sanitized_remote_code(raw, kept):
    """SPEC 02G: EXPIRADA repassa o codigoErro saneado; sem código (ou fora do padrão) a transição segue sem ele."""
    store = FakeSyncStore()
    reg = create(store)
    body = {"situacao": "EXPIRADA", "tEASegundos": -1, "mensagemErro": "texto sintetico"}
    if raw is not None:
        body["codigoErro"] = raw
    sent: list = []
    original = store.transition_sync

    async def spy(lease, transition):
        sent.append(transition)
        return await original(lease, transition)

    store.transition_sync = spy
    w = SyncWorker(store, scripted({"open": opened, "status": lambda _r: httpx.Response(200, json=body)}),
                   "w1", jitter=lambda: 0.0)
    run(w.run_once())
    store.advance(30)
    run(w.run_once())
    request = state(store, reg)
    assert (request["state"], request["errorCode"], request["remoteErrorCode"]) == (
        "EXPIRADA", "RFB_SITUACAO_EXPIRADA", kept)
    final = sent[-1]
    assert final.outcome == "SITUACAO_EXPIRADA" and final.remoteErrorCode == kept
    assert "texto sintetico" not in final.model_dump_json()


class FailingTokens:
    def __init__(self, error):
        self.error = error

    async def token(self, credential_ref=None):
        raise self.error


@pytest.mark.parametrize("retryable", [True, False])
def test_token_error_fails_job_before_open_intent(retryable):
    store, sim = FakeSyncStore(), simulator()
    reg = create(store)
    client = RfbClient(SIMULATED_BASE_URL, sim.transport(), FailingTokens(TokenError("RFB_TOKEN_COTA_ESGOTADA",
                                                                                     retryable)))
    assert run(SyncWorker(store, client, "w1", jitter=lambda: 0.0).run_once()) == "sem_token"
    # Não retentável: o job FAILED encerra a solicitação (ERRO), em vez de deixá-la SOLICITADA.
    assert state(store, reg)["state"] == ("SOLICITADA" if retryable else "ERRO")
    assert store.reservations == []
    assert job(store, reg)["errorCode"] == "RFB_TOKEN_COTA_ESGOTADA"
    assert job(store, reg)["state"] == ("QUEUED" if retryable else "FAILED")
    assert sim.post_count == 0


def test_worker_claims_only_its_environment():
    store, sim = FakeSyncStore(), simulator()
    create(store)
    seen = []
    original = store.claim_job

    async def spy(worker_id, kinds, lease_seconds=60, environment=None, base_cnpj=None):
        seen.append(environment)
        return await original(worker_id, kinds, lease_seconds, environment, base_cnpj)

    store.claim_job = spy
    real = SyncWorker(store, rfb(sim), "w-real", jitter=lambda: 0.0, environment="homologacao")
    assert run(real.run_once()) is None, "job demo nunca vai ao worker real"
    assert sim.post_count == 0
    demo = SyncWorker(store, rfb(sim), "w-demo", jitter=lambda: 0.0, environment="demo")
    assert run(demo.run_once()) == "aberta"
    assert seen == ["homologacao", "demo"]


# ---- SPEC 02D-4 · virada: raiz numérica (D11), rejeição com caminho e hash, quatro feeds oficiais ----

def test_alphanumeric_root_already_queued_is_rejected_without_http():
    """D11: job enfileirado antes da 02D com raiz alfanumérica termina em ERRO sem POST nem reserva de cota."""
    store, sim = FakeSyncStore(), simulator()
    reg = create(store, "SIMCICLO")
    assert run(worker(store, sim).run_once()) == "raiz_nao_suportada"
    assert state(store, reg)["state"] == "ERRO" and state(store, reg)["errorCode"] == "RAIZ_NAO_SUPORTADA_RFB"
    assert job(store, reg)["state"] == "FAILED"
    assert sim.post_count == 0 and store.reservations == []


@pytest.mark.parametrize("feed", ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"])
def test_four_official_feeds_are_promoted_from_the_simulator(tmp_path, feed):
    """AT-05: ciclo oficial (POST, situação, link, objeto) promove o lote no formato oficial uma vez."""
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = create(store, feed=feed)
    for _ in range(6):
        if run(w.run_once()) == "baixada":
            break
        store.advance(300)
    batch = store.batches[job(store, reg)["result"]["batchId"]]
    assert batch.origin == f"RFB_{feed}" and batch.schemaVersion.startswith("rfb-1.0.0.")
    assert all(item.valueSource in ("INFORMADO", "OMITIDO_ZERO") for item in batch.items)
    assert sim.post_count == 1


class BadObjectSimulator(RfbSimulator):
    def _object_handle(self, request):
        response = super()._object_handle(request)
        body = response.content.replace(b'"origem": 20', b'"origem": 99', 1)
        return httpx.Response(response.status_code, content=body)


def test_rejected_file_records_json_pointer_and_raw_hash(tmp_path):
    """AT-06/AT-19: lote incompatível fica em quarentena com caminho JSON e hash do bruto guardado."""
    import hashlib
    import json as jsonlib

    store = FakeSyncStore()
    sim = BadObjectSimulator(jsonlib.loads(FIXTURE.read_text(encoding="utf-8")), seed="semente-sintetica")
    w = complete_worker(store, sim, tmp_path)
    reg = create(store)
    for _ in range(6):
        action = run(w.run_once())
        if action == "arquivo_rejeitado":
            break
        store.advance(300)
    request = state(store, reg)
    assert request["errorCode"] == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    assert request["rejectionPath"] == "/apuracao/0/debitos/1/origem"
    stored = [path for path in tmp_path.rglob("*") if path.is_file()]
    assert stored, "o bruto recusado continua guardado"
    assert request["rejectedSha256"] == hashlib.sha256(stored[0].read_bytes()).hexdigest()
    assert store.batches == {}
