"""SPEC 03A · worker SAP_IMPORT: lê o bruto privado, valida em streaming e grava o staging sob lease. Dados sintéticos.

Cobre recuperação (lease perdido, persistência fora do ar, bruto ausente, reenvio divergente) e prova que a leitura não
promove SapImport nem muda a cobertura SAP (continua INDETERMINADA até a 03B). AT-02: CSV e XLSX geram o mesmo
staging normalizado. AT-03: fórmula e chave danificada viram inconsistência posicionada e o rascunho fica BLOQUEADO.
AT-21 (parcial, sem regra fiscal): sobreprecisão e sinal negativo preservam o original e nunca são arredondados.
"""
import asyncio
import logging
from datetime import UTC, datetime

import pytest
from sap_fakes import FakeSapStore
from sap_fixtures import BASE, KEY_A, MAPPING, csv_bytes, xlsx_bytes

from cbs.coverage import CoverageEvidence, assess
from cbs.persistence import Conflict, PersistenceError
from cbs.rawstore import SapRawStore
from cbs.sap_drafts import SapDraftCreateIn
from cbs.sap_import import ImportContext, Limits
from cbs.sap_worker import SapWorker

ALLOWED_CALLS = {"claim", "get", "heartbeat", "checkpoint", "rows", "issues", "finalize", "fail"}


@pytest.fixture
def raw(tmp_path):
    root = tmp_path / "sap"
    root.mkdir()
    return SapRawStore(root)


@pytest.fixture
def store():
    return FakeSapStore()


def enqueue(store, raw, data, fmt="CSV", **overrides):
    ctx = {"environment": "demo", "baseCnpj": BASE, "layoutVersion": "sap-sint-1", "localidade": "pt-BR",
           "mapeamento": dict(MAPPING), **({"separador": ";"} if fmt == "CSV" else {"aba": "Saidas"}), **overrides}
    options = ImportContext.model_validate(ctx).options(fmt)
    stored = raw.put("demo", BASE, fmt, data)
    body = SapDraftCreateIn(environment="demo", baseCnpj=BASE, layoutVersion="sap-sint-1", rawSha256=stored.sha256,
                            format=fmt, rawRef=stored.ref, rawBytes=stored.size, options=options)
    registration = asyncio.run(store.create_sap_draft(body))
    store.calls.clear()
    return registration


def run(worker):
    return asyncio.run(worker.run_once())


def many_rows(count):
    return [[BASE, "2027-01", f"{index:044d}", "1,00"] for index in range(1, count + 1)]


def test_csv_import_is_validated_and_job_finished_atomically(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    assert run(SapWorker(store, raw, "w1")) == "validado"
    draft = store.drafts[registration.draftId]
    assert draft["state"] == "VALIDADO" and draft["rowCount"] == 2 and draft["acceptedCount"] == 2
    assert draft["totals"] == [{"pa": "2027-01", "metric": "DEBITO_APURADO", "amount": "1612.46", "rows": 2}]
    assert store.sap_jobs[registration.jobId]["state"] == "SUCCEEDED"
    assert store.sap_rows[registration.draftId][1]["documentKey"] == KEY_A
    assert set(store.calls) <= ALLOWED_CALLS
    assert run(SapWorker(store, raw, "w1")) is None


def test_at02_xlsx_and_csv_stage_identical_normalized_rows(store, raw):
    csv_draft = enqueue(store, raw, csv_bytes())
    xlsx_draft = enqueue(store, raw, xlsx_bytes(), "XLSX")
    worker = SapWorker(store, raw, "w1")
    assert run(worker) == "validado" and run(worker) == "validado"
    fields = ("status", "cnpjBase", "pa", "documentKey", "amount", "metric")
    staged = [[{key: row[key] for key in fields} for row in store.sap_rows[item.draftId].values()]
              for item in (csv_draft, xlsx_draft)]
    assert staged[0] == staged[1]
    assert [row["amount"] for row in staged[0]] == ["1234.56", "377.90"]


def test_at03_blocking_issues_are_staged_with_positions(store, raw):
    rows = [[BASE, "2027-01", KEY_A, "=1+1"], [BASE, "2027-01", "123", "1,00"]]
    registration = enqueue(store, raw, xlsx_bytes(rows=rows), "XLSX")
    assert run(SapWorker(store, raw, "w1")) == "bloqueado"
    draft = store.drafts[registration.draftId]
    assert draft["state"] == "BLOQUEADO" and draft["blockingCount"] == 2 and draft["acceptedCount"] == 0
    issues = [(i["code"], i["line"], i["column"]) for i in store.sap_issues[registration.draftId].values()]
    assert issues == [("FORMULA_EM_CAMPO_MAPEADO", 2, "D"), ("CHAVE_INVALIDA", 3, "C")]


def test_at21_partial_overprecision_and_sign_keep_original_and_need_review(store, raw):
    rows = [[BASE, "2027-01", KEY_A, "10,005"], [BASE, "2027-01", KEY_A, "-10,00"]]
    registration = enqueue(store, raw, csv_bytes(rows=rows))
    assert run(SapWorker(store, raw, "w1")) == "bloqueado"
    staged = list(store.sap_rows[registration.draftId].values())
    assert [row["original"]["valor"] for row in staged] == ["10,005", "-10,00"]
    assert all(row["status"] != "APTA" for row in staged)
    codes = {issue["code"] for issue in store.sap_issues[registration.draftId].values()}
    assert {"SOBREPRECISAO", "SINAL_NEGATIVO"} <= codes
    # Nenhum arredondamento nem conversão de sinal: o total de linhas aptas fica vazio.
    assert store.drafts[registration.draftId]["totals"] == []


def test_lease_lost_mid_staging_is_recovered_by_next_worker_without_duplicates(store, raw, caplog):
    registration = enqueue(store, raw, csv_bytes(rows=many_rows(1203)))
    first = SapWorker(store, raw, "w1")
    original = store.append_sap_rows
    sent = []

    async def flaky(draft, lease, items):
        sent.append(len(items))
        if len(sent) == 2:
            store.expire(registration.jobId)
        return await original(draft, lease, items)

    store.append_sap_rows = flaky
    with caplog.at_level(logging.INFO, logger="cbs.sap_worker"):
        assert run(first) == "lease_perdido"
    assert len(store.sap_rows[registration.draftId]) == 500
    assert store.drafts[registration.draftId]["state"] == "RECEBIDO"
    store.append_sap_rows = original
    assert run(SapWorker(store, raw, "w2")) == "validado"
    draft = store.drafts[registration.draftId]
    assert draft["rowCount"] == 1203 and len(store.sap_rows[registration.draftId]) == 1203
    assert store.sap_jobs[registration.jobId]["attempts"] == 2
    assert BASE not in caplog.text and KEY_A not in caplog.text


def test_persistence_outage_leaves_job_for_reclaim_after_lease(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    store.fail_next["finalize"] = [PersistenceError("down")]
    with pytest.raises(PersistenceError):
        run(SapWorker(store, raw, "w1"))
    assert store.sap_jobs[registration.jobId]["state"] == "RUNNING"
    assert run(SapWorker(store, raw, "w2")) is None  # lease ainda válido
    store.advance(SapWorker.LEASE_SECONDS + 1)
    assert run(SapWorker(store, raw, "w2")) == "validado"
    assert store.drafts[registration.draftId]["rowCount"] == 2


def test_missing_raw_is_retryable_then_fails_terminally(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    for path in raw.root.rglob("*.csv"):
        path.unlink()
    worker = SapWorker(store, raw, "w1")
    for attempt in range(1, 6):
        assert run(worker) == "bruto_indisponivel"
        job = store.sap_jobs[registration.jobId]
        assert job["errorCode"] == "BRUTO_SAP_INDISPONIVEL" and job["attempts"] == attempt
        store.advance(3600)
    assert store.sap_jobs[registration.jobId]["state"] == "FAILED"
    assert store.drafts[registration.draftId]["state"] == "RECEBIDO"


def test_tampered_raw_is_not_read(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    for path in raw.root.rglob("*.csv"):
        path.write_bytes(csv_bytes(rows=many_rows(1)))
    assert run(SapWorker(store, raw, "w1")) == "bruto_indisponivel"
    assert not store.sap_rows[registration.draftId]


def test_divergent_staging_fails_without_retry(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    store.fail_next["rows"] = [Conflict("STAGING_CONFLICT")]
    assert run(SapWorker(store, raw, "w1")) == "staging_divergente"
    job = store.sap_jobs[registration.jobId]
    assert job["state"] == "FAILED" and job["errorCode"] == "STAGING_DIVERGENTE" and job["retryable"] is False


def test_incomplete_staging_on_finalize_fails_without_retry(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    store.fail_next["finalize"] = [Conflict("STAGING_INCOMPLETE")]
    assert run(SapWorker(store, raw, "w1")) == "staging_divergente"
    assert store.sap_jobs[registration.jobId]["state"] == "FAILED"


def test_invalid_stored_options_fail_without_retry(store, raw):
    registration = enqueue(store, raw, csv_bytes())
    store.drafts[registration.draftId]["options"] = {"formato": "CSV"}
    assert run(SapWorker(store, raw, "w1")) == "opcoes_invalidas"
    assert store.sap_jobs[registration.jobId]["errorCode"] == "CONTEXTO_INVALIDO"


def test_heartbeat_between_batches_keeps_the_lease(store, raw):
    enqueue(store, raw, csv_bytes(rows=many_rows(1001)))
    original = store.append_sap_rows

    async def slow(draft, lease, items):
        store.advance(SapWorker.LEASE_SECONDS * 0.6)
        return await original(draft, lease, items)

    store.append_sap_rows = slow
    assert run(SapWorker(store, raw, "w1")) == "validado"
    assert store.calls.count("heartbeat") >= 2


def test_parse_limits_are_applied_in_worker(store, raw):
    registration = enqueue(store, raw, csv_bytes(rows=many_rows(3)))
    assert run(SapWorker(store, raw, "w1", limits=Limits(data_rows=2))) == "bloqueado"
    issues = [issue["code"] for issue in store.sap_issues[registration.draftId].values()]
    assert issues == ["LIMITE_LINHAS_EXCEDIDO"] and not store.sap_rows[registration.draftId]


def test_reading_never_promotes_and_sap_coverage_stays_indeterminate(store, raw):
    enqueue(store, raw, csv_bytes())
    assert run(SapWorker(store, raw, "w1")) == "validado"
    assert set(store.calls) <= ALLOWED_CALLS
    now = datetime(2027, 2, 1, tzinfo=UTC)
    evidence = CoverageEvidence(environment="demo", baseCnpj=BASE, feed="DEBITOS", pa="2027-01",
                                metric="DEBITO_APURADO", cutoff=now, asOf=now, batches=[], declaration=None, gaps=[],
                                versions=[], truncated=False, sap={"promoted": 0, "lots": [], "truncated": False})
    result = assess(evidence)
    assert result.sap.situacao == "INDETERMINADA" and "SAP_NAO_IMPORTADO" in result.sap.motivos
    assert result.combinado.situacao == "INDETERMINADA" and result.bloqueio.fechamentoCompleto is True


def test_staging_batches_respect_the_persistence_body_limit(store, raw):
    """Células longas com caracteres de controle (escapados como \\u0001 no JSON) ainda cabem: o lote é limitado também
    por bytes, não só pelos 500 itens; caso contrário a persistência responderia 413 em todas as tentativas."""
    noisy = "\x01" * 256
    rows = [[noisy, noisy, noisy, noisy] for _ in range(500)]
    registration = enqueue(store, raw, csv_bytes(rows=rows))
    assert run(SapWorker(store, raw, "w1")) == "bloqueado"
    draft = store.drafts[registration.draftId]
    assert draft["rowCount"] == 500 and len(store.sap_rows[registration.draftId]) == 500
    assert store.sap_rows[registration.draftId][1]["original"]["valor"] == noisy
    assert store.calls.count("rows") > 1
