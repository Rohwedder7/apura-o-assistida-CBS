"""SPEC 02H-S3/S4 · backfill e reprocessamento no worker e na API. Somente dados sintéticos.

Documentos montados aqui (raiz 00123456, chaves SINT-*); nenhum exemplo oficial copiado. O cliente da Receita é um
espião que falha em qualquer uso: backfill e reprocessamento nunca podem chamá-lo (nem resolver configuração real).
"""
import asyncio
import json
import logging
import shutil
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, ClassVar
from uuid import uuid4

import pytest
import test_rfb_credenciais_api as credenciais
from pydantic import ValidationError
from test_rfb_credenciais_api import envelope, operator_client

from cbs.batches import SourceBatchIn
from cbs.historico_rfb import (
    BackfillContext,
    BackfillJobs,
    BackfillOutcome,
    DriftOutcome,
    HistoryStatus,
    ReprocessContext,
    ReprocessJob,
)
from cbs.jobs import ClaimedJob, JobClaimIn, JobEnqueueIn, JobLease
from cbs.persistence import Conflict, NotFound
from cbs.rawstore import RawHashMismatch, RawMissing, RawStore
from cbs.rfb_oficial import (
    FeedError,
    OfficialCatalog,
    build_history_catalog,
    default_official_dir,
)
from cbs.syncs import ingestion_state
from cbs.worker import REAL_WORKER_KINDS, WORKER_KINDS, SyncWorker

bao, store, admin = credenciais.bao, credenciais.store, credenciais.admin

ROOT = "00123456"
TICKET = "tq-sintetico-02h-s3"
OLD_DEBITO = "rfb-1.0.0.b7e342c316e7"
OLD_CREDITO = "rfb-1.0.0.e5520bbdb1ea"
CATALOG = OfficialCatalog.load(default_official_dir())
HISTORY = OfficialCatalog.load_history(default_official_dir())
CURRENT_DEBITO = CATALOG.schema_version("DEBITOS")


def run(coroutine):
    return asyncio.run(coroutine)


def debit(documento: int, origem: int = 0, chave: str = "SINT-02H-S3-D1") -> bytes:
    return json.dumps({
        "tiqueteSolicitacao": TICKET, "ni": ROOT, "niConsumidor": "01234567890",
        "geradoEm": "2026-08-27T14:48:05.123456-03:00",
        "apuracao": [{"pa": "06/2026", "debitos": [
            {"origem": origem, "documento": documento, "chave": chave, "emissao": "2026-06-03T04:53:58Z",
             "registro": "2026-08-13T21:19:16Z", "atualizacao": "2026-08-13T21:19:16.123456Z",
             "cbs": {"apurado": 70.0, "saldoDevedor": 70.0, "extinto": 0}},
        ]}],
    }).encode()


def credit(origem: int) -> bytes:
    return json.dumps({
        "tiqueteSolicitacao": TICKET, "ni": ROOT, "niConsumidor": "01234567890",
        "geradoEm": "2026-08-27T14:48:05Z",
        "apuracao": [{"pa": "06/2026", "creditos": [
            {"origem": origem, "documento": 55, "chave": "SINT-02H-S3-C1", "emissao": "2026-06-03T04:53:58Z",
             "registro": "2026-08-13T21:19:16Z", "atualizacao": "2026-08-13T21:19:16Z",
             "cbs": {"apurado": 10, "apropriacao": {"utilizacao": {"naoUtilizado": {"saldoCredor": 10}}}}},
        ]}],
    }).encode()


# ---- Catálogo histórico (schemas vendorizados) ----

def test_retired_codes_are_read_by_the_schema_of_their_own_batch():
    """Débito documento 64 e crédito origem 21 saíram da tabela 5.1 em 11/12: o schema vigente recusa, o do lote lê."""
    with pytest.raises(FeedError) as refused:
        CATALOG.parse("DEBITOS", debit(64), TICKET, ROOT)
    assert refused.value.code == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    parsed = HISTORY.parse_version(OLD_DEBITO, "DEBITOS", debit(64), TICKET, ROOT)
    assert parsed.schema_version == OLD_DEBITO
    assert [registro["documento"] for registro in parsed.historico["registros"]] == [64]
    assert parsed.facts[0].item_key == "of1:0:64:SINT-02H-S3-D1"
    assert HISTORY.parse_version(OLD_CREDITO, "CREDITOS", credit(21), TICKET, ROOT).record_count == 1
    with pytest.raises(FeedError):
        CATALOG.parse("CREDITOS", credit(21), TICKET, ROOT)
    # Código novo (documento 98) só no schema vigente; o histórico de um arquivo igual nos dois schemas é idêntico.
    with pytest.raises(FeedError):
        HISTORY.parse_version(OLD_DEBITO, "DEBITOS", debit(98), TICKET, ROOT)
    assert (HISTORY.parse_version(OLD_DEBITO, "DEBITOS", debit(55), TICKET, ROOT).historico
            == CATALOG.parse("DEBITOS", debit(55), TICKET, ROOT).historico)


def test_unknown_version_or_other_feed_is_schema_desconhecido():
    for version, feed in (("rfb-1.0.0.000000000000", "DEBITOS"), (OLD_DEBITO, "CREDITOS"), ("sint-2.x", "DEBITOS")):
        with pytest.raises(FeedError) as error:
            HISTORY.parse_version(version, feed, debit(55), TICKET, ROOT)
        assert error.value.code == "SCHEMA_DESCONHECIDO"
    assert OLD_DEBITO not in CATALOG.known_versions(), "o catálogo do download nunca aceita schema retirado"


def test_vendored_schemas_are_pinned_by_hash(tmp_path):
    copy_dir = tmp_path / "oficial"
    shutil.copytree(default_official_dir(), copy_dir)
    assert build_history_catalog({"CBS_RFB_SCHEMA_DIR": str(copy_dir)}).known_versions() == HISTORY.known_versions()
    target = copy_dir / "historico" / "debito-retorno.b7e342c316e7.schema.json"
    target.write_bytes(target.read_bytes().replace(b"\"enum\"", b"\"enum\" ", 1))
    with pytest.raises(FeedError) as error:
        OfficialCatalog.load_history(copy_dir)
    assert error.value.code == "SCHEMA_REVISAO_ADULTERADA"


def test_raw_store_tells_missing_from_tampered(tmp_path):
    raw = RawStore(tmp_path)
    stored = raw.put("demo", ROOT, "DEBITOS", debit(55))
    with pytest.raises(RawMissing):
        raw.read(RawStore.ref("demo", ROOT, "DEBITOS", "0" * 64))
    (tmp_path / stored.ref).write_bytes(debit(64))
    with pytest.raises(RawHashMismatch):
        raw.read(stored.ref)


# ---- Worker (persistência falsa, Receita espiã) ----

class SpyRfb:
    """Qualquer atributo usado = chamada à Receita = falha."""

    calls: ClassVar[list[str]] = []

    def __getattr__(self, name: str) -> Any:
        SpyRfb.calls.append(name)
        raise AssertionError(f"chamada à Receita: {name}")


class SpyReal:
    """Resolvedor do modo real: backfill/reprocessamento nunca leem configuração nem pedem token."""

    calls: ClassVar[list[str]] = []

    async def for_job(self, *args: Any) -> Any:
        SpyReal.calls.append("for_job")
        raise AssertionError("resolveu configuração real")


class HistoryStore:
    def __init__(self, kind: str, environment: str, context: dict[str, Any]):
        now = datetime(2026, 12, 17, 12, tzinfo=UTC)
        self.job = ClaimedJob.model_validate({
            "id": str(uuid4()), "kind": kind, "environment": environment, "baseCnpj": ROOT, "idempotencyKey": "k",
            "payloadHash": "0" * 64, "state": "RUNNING", "version": 3, "attempts": 1, "maxAttempts": 5,
            "nextAttemptAt": now, "leaseOwner": "w", "createdAt": now, "updatedAt": now, "payload": {},
        })
        self.context = context
        self.calls: list[tuple[str, Any]] = []
        self.batches: list[tuple[SourceBatchIn, JobLease | None]] = []
        self.claimed = False
        self.backfill_result = "GRAVADO"

    async def claim_job(self, worker_id, kinds, lease_seconds=60, environment=None, base_cnpj=None):
        self.calls.append(("claim", tuple(kinds)))
        if self.claimed or self.job.kind not in kinds or environment not in (None, self.job.environment):
            return None
        self.claimed = True
        return self.job

    async def rfb_history_context(self, lease):
        self.calls.append(("context", lease.jobId))
        data = {**self.context}
        return BackfillContext.model_validate(data) if data["kind"] == "RFB_BACKFILL" else ReprocessContext.model_validate(data)

    async def rfb_history_drift(self, lease, codigo, caminho=None):
        self.calls.append(("drift", (codigo, caminho)))
        etapa = "BACKFILL" if self.job.kind == "RFB_BACKFILL" else "REPROCESSAMENTO"
        return DriftOutcome(etapa=etapa, codigo=codigo)

    async def rfb_history_backfill(self, lease, batch_id, historico):
        self.calls.append(("backfill", (batch_id, historico)))
        return BackfillOutcome(batchId=batch_id, resultado=self.backfill_result,
                               codigo="PARIDADE_DIVERGENTE" if self.backfill_result == "DRIFT" else None)

    async def heartbeat_job(self, lease, lease_seconds=60):
        self.calls.append(("heartbeat", lease_seconds))

    async def fail_job(self, lease, error_code, retryable, **_kwargs):
        self.calls.append(("fail", (error_code, retryable)))

    async def current_coverage(self, environment, base_cnpj, feed):
        return None

    async def register_source_batch(self, batch, lease=None, *, http_status=None):
        self.batches.append((batch, lease))
        from cbs.batches import BatchRegistration
        return BatchRegistration(id=str(uuid4()), environment=batch.environment, baseCnpj=batch.baseCnpj,
                                 origin=batch.origin, sha256=batch.sha256, version=1, created=True, itemCount=1)

    def of(self, name: str) -> list[Any]:
        return [value for call, value in self.calls if call == name]


def worker(store: HistoryStore, raw_root: Path, *, real: bool = False) -> SyncWorker:
    SpyRfb.calls.clear()
    SpyReal.calls.clear()
    common = {"catalog": CATALOG, "raw_store": RawStore(raw_root), "history_catalog": HISTORY}
    if real:
        return SyncWorker(store, None, "rfb-worker-sint", real=SpyReal(), environment=None, kinds=REAL_WORKER_KINDS,
                          **common)
    return SyncWorker(store, SpyRfb(), "worker-sint", environment="demo", **common)


def backfill_context(stored, schema_version=OLD_DEBITO, **extra):
    return {"kind": "RFB_BACKFILL", "batchId": str(uuid4()), "requestId": str(uuid4()), "feed": "DEBITOS",
            "rawRef": stored.ref, "sha256": stored.sha256, "schemaVersion": schema_version, "ticket": TICKET, **extra}


def test_backfill_reads_the_raw_by_its_own_schema_without_any_receita_call(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    stored = RawStore(tmp_path).put("homologacao", ROOT, "DEBITOS", debit(64))
    fake = HistoryStore("RFB_BACKFILL", "homologacao", backfill_context(stored))
    w = worker(fake, tmp_path, real=True)
    assert "RFB_BACKFILL" in w.kinds and "RFB_REPROCESS" in w.kinds
    assert run(w.run_once()) == "historico_gravado"
    [(batch_id, historico)] = fake.of("backfill")
    assert batch_id == fake.context["batchId"]
    assert [registro.documento for registro in historico.registros] == [64]
    assert historico.registros[0].valores["extinto"] == Decimal("0.00")
    assert historico.registros[0].valores["excedente"] is None
    assert SpyReal.calls == [] and SpyRfb.calls == []
    assert TICKET not in caplog.text and "01234567890" not in caplog.text


@pytest.mark.parametrize("case", ["ausente", "adulterado", "sha_do_lote", "schema", "sem_ref", "sem_tiquete"])
def test_backfill_terminal_failures_are_drift_without_writing(tmp_path, case):
    raw = RawStore(tmp_path)
    stored = raw.put("demo", ROOT, "DEBITOS", debit(64))
    context = backfill_context(stored)
    expected = {"ausente": "BRUTO_AUSENTE", "adulterado": "HASH_DIVERGENTE", "sha_do_lote": "HASH_DIVERGENTE",
                "schema": "SCHEMA_DESCONHECIDO", "sem_ref": "BRUTO_AUSENTE", "sem_tiquete": "TIQUETE_AUSENTE"}[case]
    if case == "ausente":
        (tmp_path / stored.ref).unlink()
    elif case == "adulterado":
        (tmp_path / stored.ref).write_bytes(debit(55))
    elif case == "sha_do_lote":
        context["sha256"] = "f" * 64
    elif case == "schema":
        context["schemaVersion"] = "rfb-1.0.0.000000000000"
    elif case == "sem_ref":
        context["rawRef"] = None
    else:
        context["ticket"] = None
    fake = HistoryStore("RFB_BACKFILL", "demo", context)
    assert run(worker(fake, tmp_path).run_once()) == "historico_drift"
    assert fake.of("drift") == [(expected, None)]
    assert fake.of("backfill") == [] and SpyRfb.calls == []


def test_backfill_drift_from_persistence_parity_is_logged_not_raised(tmp_path):
    stored = RawStore(tmp_path).put("demo", ROOT, "DEBITOS", debit(55))
    fake = HistoryStore("RFB_BACKFILL", "demo", backfill_context(stored, schema_version=CURRENT_DEBITO))
    fake.backfill_result = "DRIFT"
    assert run(worker(fake, tmp_path).run_once()) == "historico_drift"


def reprocess_context(digest, **extra):
    return {"kind": "RFB_REPROCESS", "requestId": str(uuid4()), "feed": "DEBITOS", "rejectedSha256": digest,
            "rejectionPath": "/apuracao/0/debitos/0/documento", "schemaVersion": CURRENT_DEBITO, "ticket": TICKET,
            **extra}


def test_reprocess_promotes_the_quarantined_raw_once_with_the_job_lease_and_no_receita(tmp_path):
    # Arquivo com código novo (documento 98), recusado pelo schema anterior e aceito pelo vigente.
    stored = RawStore(tmp_path).put("producao", ROOT, "DEBITOS", debit(98))
    fake = HistoryStore("RFB_REPROCESS", "producao", reprocess_context(stored.sha256))
    w = worker(fake, tmp_path, real=True)
    assert run(w.run_once()) == "reprocessada"
    [(batch, lease)] = fake.batches
    assert lease is not None and str(lease.jobId) == fake.job.id
    assert str(batch.requestId) == fake.context["requestId"] and batch.sha256 == stored.sha256
    assert batch.rawRef == stored.ref and batch.schemaVersion == CURRENT_DEBITO
    assert batch.coverage is not None and batch.coverage.state == "INDETERMINADA"
    assert batch.historico is not None and batch.historico.registros[0].documento == 98
    assert SpyReal.calls == [] and SpyRfb.calls == []
    assert run(w.run_once()) is None, "um job, uma promoção"


def test_reprocess_still_incompatible_concludes_with_drift_and_no_batch(tmp_path):
    stored = RawStore(tmp_path).put("demo", ROOT, "DEBITOS", debit(64))
    fake = HistoryStore("RFB_REPROCESS", "demo", reprocess_context(stored.sha256))
    assert run(worker(fake, tmp_path).run_once()) == "historico_drift"
    [(code, path)] = fake.of("drift")
    assert code == "ARQUIVO_SCHEMA_INCOMPATIVEL" and path and path.startswith("/apuracao/0/debitos/0")
    assert fake.batches == [] and SpyRfb.calls == []


def test_reprocess_missing_raw_and_other_schema_version(tmp_path):
    fake = HistoryStore("RFB_REPROCESS", "demo", reprocess_context("a" * 64))
    assert run(worker(fake, tmp_path).run_once()) == "historico_drift"
    assert fake.of("drift") == [("BRUTO_AUSENTE", None)]
    other = HistoryStore("RFB_REPROCESS", "demo", reprocess_context("a" * 64, schemaVersion="rfb-1.0.0.ffffffffffff"))
    assert run(worker(other, tmp_path).run_once()) == "schema_divergente"
    assert other.of("fail") == [("SCHEMA_VERSAO_DIVERGENTE", True)]
    assert other.batches == []


def test_real_worker_claims_history_only_in_real_environments(tmp_path):
    fake = HistoryStore("RFB_BACKFILL", "demo", backfill_context(RawStore(tmp_path).put("demo", ROOT, "DEBITOS",
                                                                                         debit(64))))
    assert run(worker(fake, tmp_path, real=True).run_once()) is None, "demo nunca vai ao rfb-worker"
    assert {call for call in fake.calls if call[0] == "claim"} == {("claim", ("SYNC_FEED", "RFB_TOKEN_TEST",
                                                                              "RFB_BACKFILL", "RFB_REPROCESS"))}
    assert WORKER_KINDS == ["SYNC_FEED", "RFB_BACKFILL", "RFB_REPROCESS"]


# ---- Contratos ----

def test_generic_enqueue_refuses_history_kinds_and_claim_accepts_them():
    for kind in ("RFB_BACKFILL", "RFB_REPROCESS"):
        with pytest.raises(ValidationError):
            JobEnqueueIn(kind=kind, environment="demo", baseCnpj=ROOT, idempotencyKey="k", payload={})
    claim = JobClaimIn(workerId="w", kinds=["SYNC_FEED", "RFB_TOKEN_TEST", "RFB_BACKFILL", "RFB_REPROCESS"])
    assert claim.payload()["kinds"][-1] == "RFB_REPROCESS"


def test_status_and_context_models_are_strict():
    status = {"pendentes": {"total": 0, "loteIds": []}, "concluidos": {"INGESTAO": 1, "BACKFILL": 0, "REPROCESSAMENTO": 0},
              "jobs": {"RFB_BACKFILL": {"QUEUED": 0, "RUNNING": 0, "SUCCEEDED": 0, "FAILED": 0},
                       "RFB_REPROCESS": {"QUEUED": 0, "RUNNING": 0, "SUCCEEDED": 0, "FAILED": 0}},
              "drift": [], "paridade": {"conferidos": 1, "divergentes": 0, "loteIds": []}}
    HistoryStatus.model_validate(status)
    with pytest.raises(ValidationError):
        HistoryStatus.model_validate({**status, "niConsumidor": "01234567890"})
    context = backfill_context(type("S", (), {"ref": "rfb/demo/00123456/debitos/" + "a" * 64 + ".json",
                                              "sha256": "a" * 64})())
    assert TICKET not in repr(BackfillContext.model_validate(context))


def test_reprocessed_request_is_listed_as_ingested():
    assert ingestion_state("CONCLUIDA", "FAILED", None) == "REJEITADA"
    assert ingestion_state("CONCLUIDA", "FAILED", None, "lote-1") == "PROMOVIDA"
    assert ingestion_state("CONCLUIDA", "SUCCEEDED", "lote-1", None) == "PROMOVIDA"


# ---- API /api/v1/historico-rfb (só ADMIN, mesma origem, sem Receita) ----

@pytest.fixture
def history(store):
    calls: list[tuple[str, Any]] = []
    state: dict[str, Any] = {}

    async def backfill_jobs(environment, base_cnpj):
        calls.append(("backfill", (environment, base_cnpj)))
        return BackfillJobs.model_validate(state.get("jobs", {"jobs": [
            {"jobId": str(uuid4()), "batchId": str(uuid4()), "created": True}], "restantes": False}))

    async def reprocess_job(environment, base_cnpj, job_id, schema_versions):
        calls.append(("reprocess", (environment, base_cnpj, str(job_id), dict(schema_versions))))
        if state.get("reprocess") == "404":
            raise NotFound()
        if state.get("reprocess") == "409":
            raise Conflict("NAO_ELEGIVEL")
        return ReprocessJob(jobId=str(uuid4()), requestId=str(uuid4()), schemaVersion=CURRENT_DEBITO,
                            created=state.get("reprocess") != "200")

    async def history_status(environment, base_cnpj):
        calls.append(("status", (environment, base_cnpj)))
        return HistoryStatus.model_validate({
            "pendentes": {"total": 1, "loteIds": [str(uuid4())]},
            "concluidos": {"INGESTAO": 2, "BACKFILL": 1, "REPROCESSAMENTO": 0},
            "jobs": {"RFB_BACKFILL": {"QUEUED": 1, "RUNNING": 0, "SUCCEEDED": 1, "FAILED": 0},
                     "RFB_REPROCESS": {"QUEUED": 0, "RUNNING": 0, "SUCCEEDED": 0, "FAILED": 0}},
            "drift": [{"etapa": "BACKFILL", "codigo": "BRUTO_AUSENTE", "total": 1}],
            "paridade": {"conferidos": 3, "divergentes": 0, "loteIds": []},
        })

    store.rfb_history_backfill_jobs = backfill_jobs
    store.rfb_history_reprocess_job = reprocess_job
    store.rfb_history_status = history_status
    return calls, state


def test_admin_backfill_status_and_reprocess(admin, history):
    calls, state = history
    created = admin.call("POST", "/api/v1/historico-rfb/backfill", json={"environment": "demo", "baseCnpj": ROOT})
    assert created.status_code == 202, created.text
    assert set(created.json()) == {"jobs", "restantes"} and created.json()["jobs"][0]["criado"] is True
    state["jobs"] = {"jobs": [], "restantes": False}
    assert admin.call("POST", "/api/v1/historico-rfb/backfill",
                      json={"environment": "demo", "baseCnpj": ROOT}).status_code == 200
    status = admin.call("GET", f"/api/v1/historico-rfb/status?environment=demo&baseCnpj={ROOT}")
    assert status.status_code == 200 and status.json()["paridade"]["divergentes"] == 0
    job = str(uuid4())
    body = {"environment": "homologacao", "baseCnpj": ROOT, "jobId": job}
    accepted = admin.call("POST", "/api/v1/historico-rfb/reprocessamentos", json=body)
    assert accepted.status_code == 202 and accepted.json()["versaoEsquema"] == CURRENT_DEBITO
    [(_, (environment, base, sent_job, schemas))] = [call for call in calls if call[0] == "reprocess"]
    assert (environment, base, sent_job) == ("homologacao", ROOT, job)
    assert schemas == {feed: CATALOG.schema_version(feed) for feed in ("DEBITOS", "CREDITOS", "PAGAMENTOS",
                                                                         "RECOLHIMENTOS")}
    state["reprocess"] = "200"
    assert admin.call("POST", "/api/v1/historico-rfb/reprocessamentos", json=body).status_code == 200
    state["reprocess"] = "404"
    envelope(admin.call("POST", "/api/v1/historico-rfb/reprocessamentos", json=body), 404, "NOT_FOUND")
    state["reprocess"] = "409"
    envelope(admin.call("POST", "/api/v1/historico-rfb/reprocessamentos", json=body), 409, "NAO_ELEGIVEL")
    for text in (created.text, status.text, accepted.text):
        assert "tq-" not in text and "01234567890" not in text and "rawRef" not in text


def test_operator_403_cross_origin_403_and_invalid_body_never_reach_persistence(admin, history):
    calls, _state = history
    operator = operator_client(admin)
    scope = {"environment": "demo", "baseCnpj": ROOT}
    envelope(operator.call("POST", "/api/v1/historico-rfb/backfill", json=scope), 403, "FORBIDDEN")
    envelope(operator.call("GET", f"/api/v1/historico-rfb/status?environment=demo&baseCnpj={ROOT}"), 403, "FORBIDDEN")
    envelope(operator.call("POST", "/api/v1/historico-rfb/reprocessamentos", json={**scope, "jobId": str(uuid4())}),
             403, "FORBIDDEN")
    envelope(admin.call("POST", "/api/v1/historico-rfb/backfill", json=scope,
                        headers={"Origin": "https://fora.example"}), 403, "FORBIDDEN")
    assert admin.call("POST", "/api/v1/historico-rfb/backfill", json={**scope, "extra": 1}).status_code == 422
    assert admin.call("POST", "/api/v1/historico-rfb/reprocessamentos", json={**scope, "jobId": "x"}).status_code == 422
    assert calls == []

