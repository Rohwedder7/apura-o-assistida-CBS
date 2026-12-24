"""Persistência em memória com a mesma semântica do rascunho SAP do serviço TypeScript (SPEC 03A).

Espelha: identidade (escopo, layout, hash do bruto, hash canônico das opções), job SAP_IMPORT na criação, claim com
lease/fencing, staging idempotente por ordinal com STAGING_CONFLICT, finalização com STAGING_INCOMPLETE e conclusão do
job na mesma operação. Relógio controlado pelo teste (`advance`). Somente dados sintéticos.

SPEC 03B: espelha também a promoção (sapLots.ts) na mesma ordem de verificações: replay por hash da chave e por
rascunho, estado, staging, controles, abrangência, bruto já registrado, base, cadeia efetiva do COMPLEMENTA; e as
leituras de lotes e fatos (só promovidos).
"""
import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from cbs.jobs import ClaimedJob, JobLease, canonical_json
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError
from cbs.sap_drafts import (
    SapDraftCreateIn,
    SapDraftOut,
    SapDraftRegistration,
    SapFactPage,
    SapIssuePage,
    SapLotOut,
    SapLotPage,
    SapLotRegistration,
    SapPromotionIn,
    SapRowPage,
    StagingAck,
)
from cbs.sap_import import NFE_ROW_FIELDS

# Mesmo bodyLimit das rotas de staging no Fastify (apps/persistence/src/sapDrafts.ts): acima disso a resposta é 413.
STAGING_BODY_LIMIT = 2 * 1024 * 1024


def _body_too_large(items: list[dict[str, Any]]) -> bool:
    body = json.dumps({"items": items}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return len(body) + 256 > STAGING_BODY_LIMIT  # 256: escopo e lease que acompanham os itens


class FakeSapStore(Persistence):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__("http://fake", "fake")
        self.sap_now = datetime(2027, 2, 1, 12, 0, tzinfo=UTC)
        self.drafts: dict[str, dict[str, Any]] = {}
        self.sap_jobs: dict[str, dict[str, Any]] = {}
        self.sap_rows: dict[str, dict[int, dict[str, Any]]] = {}
        self.sap_issues: dict[str, dict[int, dict[str, Any]]] = {}
        self.lots: list[dict[str, Any]] = []
        self.lot_facts: dict[str, list[dict[str, Any]]] = {}
        self.promotions: list[dict[str, Any]] = []
        self.calls: list[str] = []
        # Falhas injetadas: operação -> lista de exceções a lançar na próxima chamada.
        self.fail_next: dict[str, list[Exception]] = {}

    def advance(self, seconds: float) -> None:
        self.sap_now += timedelta(seconds=seconds)

    def _maybe_fail(self, operation: str) -> None:
        self.calls.append(operation)
        pending = self.fail_next.get(operation)
        if pending:
            raise pending.pop(0)

    # ---- criação e leitura ----

    async def create_sap_draft(self, body: SapDraftCreateIn, correlation_id: str | None = None) -> SapDraftRegistration:
        self._maybe_fail("create")
        options_sha = hashlib.sha256(canonical_json(body.options).encode("utf-8")).hexdigest()
        identity = (body.environment, body.baseCnpj, body.layoutVersion, body.rawSha256, options_sha)
        for draft in self.drafts.values():
            if draft["identity"] == identity:
                if (draft["format"], draft["rawRef"], draft["rawBytes"]) != (body.format, body.rawRef, body.rawBytes):
                    raise Conflict("IDEMPOTENCY_CONFLICT")
                return SapDraftRegistration(draftId=draft["id"], jobId=draft["jobId"], state=draft["state"],
                                            optionsSha256=options_sha, created=False)
        draft_id, job_id = str(uuid.uuid4()), str(uuid.uuid4())
        self.sap_jobs[job_id] = {
            "id": job_id, "kind": "SAP_IMPORT", "environment": body.environment, "baseCnpj": body.baseCnpj,
            "idempotencyKey": f"sap-draft-{draft_id}", "payloadHash": "0" * 64, "payload": {"draftId": draft_id},
            "checkpoint": None, "state": "QUEUED", "version": 0, "attempts": 0, "maxAttempts": 5,
            "nextAttemptAt": self.sap_now, "leaseOwner": None, "leaseUntil": None, "step": None, "stagingSha256": None,
            "result": None, "errorCode": None, "retryable": None, "finishedAt": None, "correlationId": correlation_id,
            "syncRequestId": None, "createdAt": self.sap_now, "updatedAt": self.sap_now,
        }
        self.drafts[draft_id] = {
            "id": draft_id, "identity": identity, "environment": body.environment, "baseCnpj": body.baseCnpj,
            "layoutVersion": body.layoutVersion, "rawSha256": body.rawSha256, "optionsSha256": options_sha,
            "options": body.options, "format": body.format, "rawRef": body.rawRef, "rawBytes": body.rawBytes,
            "state": "RECEBIDO", "jobId": job_id, "correlationId": correlation_id, "createdAt": self.sap_now,
            "finishedAt": None, "rowCount": None, "acceptedCount": None, "reviewCount": None, "rejectedCount": None,
            "issueCount": None, "blockingCount": None, "ignored": None, "totals": None, "stagingSha256": None,
        }
        self.sap_rows[draft_id], self.sap_issues[draft_id] = {}, {}
        return SapDraftRegistration(draftId=draft_id, jobId=job_id, state="RECEBIDO", optionsSha256=options_sha,
                                    created=True)

    def _draft(self, draft_id: Any, environment: str, base_cnpj: str) -> dict[str, Any]:
        draft = self.drafts.get(str(draft_id))
        if draft is None or draft["environment"] != environment or draft["baseCnpj"] != base_cnpj:
            raise NotFound()
        return draft

    def _view(self, draft: dict[str, Any]) -> SapDraftOut:
        job = self.sap_jobs[draft["jobId"]]
        data = {key: value for key, value in draft.items() if key != "identity"}
        lot_id = next((lot["id"] for lot in self.lots if lot["draftId"] == draft["id"]), None)
        return SapDraftOut.model_validate({**data, "job": job, "lotId": lot_id})

    async def get_sap_draft(self, draft_id, environment, base_cnpj, correlation_id=None) -> SapDraftOut:
        self._maybe_fail("get")
        return self._view(self._draft(draft_id, environment, base_cnpj))

    async def list_sap_draft_rows(self, draft_id, environment, base_cnpj, limit=100, after_ordinal=0) -> SapRowPage:
        draft = self._draft(draft_id, environment, base_cnpj)
        rows = [row for ordinal, row in sorted(self.sap_rows[draft["id"]].items()) if ordinal > after_ordinal]
        page = rows[:limit]
        return SapRowPage(items=page, nextAfter=page[-1]["ordinal"] if len(rows) > limit else None)

    async def list_sap_draft_issues(self, draft_id, environment, base_cnpj, limit=100, after_ordinal=0) -> SapIssuePage:
        draft = self._draft(draft_id, environment, base_cnpj)
        issues = [item for ordinal, item in sorted(self.sap_issues[draft["id"]].items()) if ordinal > after_ordinal]
        page = issues[:limit]
        return SapIssuePage(items=page, nextAfter=page[-1]["ordinal"] if len(issues) > limit else None)

    # ---- fila (só SAP_IMPORT) ----

    async def claim_job(self, worker_id, kinds, lease_seconds=60, environment=None, base_cnpj=None):
        self.calls.append("claim")
        for job in self.sap_jobs.values():
            expired = job["state"] == "RUNNING" and job["leaseUntil"] < self.sap_now
            if expired and job["attempts"] >= job["maxAttempts"]:
                job.update(state="FAILED", errorCode="JOB_ABANDONED", retryable=False, leaseOwner=None,
                           leaseUntil=None, finishedAt=self.sap_now, version=job["version"] + 1)
        eligible = [job for job in self.sap_jobs.values() if job["kind"] in kinds and (
            (job["state"] == "QUEUED" and job["nextAttemptAt"] <= self.sap_now)
            or (job["state"] == "RUNNING" and job["leaseUntil"] < self.sap_now
                and job["attempts"] < job["maxAttempts"]))]
        if not eligible:
            return None
        job = min(eligible, key=lambda j: (j["nextAttemptAt"], j["createdAt"]))
        job.update(state="RUNNING", leaseOwner=worker_id, leaseUntil=self.sap_now + timedelta(seconds=lease_seconds),
                   attempts=job["attempts"] + 1, version=job["version"] + 1, updatedAt=self.sap_now)
        return ClaimedJob.model_validate(job)

    def _hold(self, lease: JobLease) -> dict[str, Any]:
        job = self.sap_jobs.get(str(lease.jobId))
        if (job is None or job["state"] != "RUNNING" or job["leaseOwner"] != lease.owner
                or job["version"] != lease.version or job["leaseUntil"] <= self.sap_now):
            raise Conflict("LEASE_LOST")
        return job

    async def heartbeat_job(self, lease: JobLease, lease_seconds: int = 60):
        self._maybe_fail("heartbeat")
        job = self._hold(lease)
        job.update(leaseUntil=self.sap_now + timedelta(seconds=lease_seconds))

    async def checkpoint_job(self, lease, step, checkpoint=None, staging_sha256=None):
        self._maybe_fail("checkpoint")
        job = self._hold(lease)
        job.update(step=step, stagingSha256=staging_sha256 or job["stagingSha256"])

    async def complete_job(self, lease, result=None):
        raise AssertionError("o worker SAP nunca usa /complete genérico")

    async def fail_job(self, lease: JobLease, error_code: str, retryable: bool):
        self.calls.append("fail")
        job = self._hold(lease)
        if retryable and job["attempts"] < job["maxAttempts"]:
            delay = min(30 * 2 ** (job["attempts"] - 1), 900)
            job.update(state="QUEUED", nextAttemptAt=self.sap_now + timedelta(seconds=delay), leaseOwner=None,
                       leaseUntil=None, errorCode=error_code, retryable=True)
        else:
            job.update(state="FAILED", finishedAt=self.sap_now, version=job["version"] + 1, leaseOwner=None,
                       leaseUntil=None, errorCode=error_code, retryable=retryable)

    def expire(self, job_id: str) -> None:
        self.sap_jobs[job_id]["leaseUntil"] = self.sap_now - timedelta(seconds=1)

    # ---- staging ----

    def _staging(self, draft: SapDraftOut, lease: JobLease) -> dict[str, Any]:
        stored = self._draft(draft.id, draft.environment, draft.baseCnpj)
        if str(lease.jobId) != stored["jobId"]:
            raise Conflict("LEASE_LOST")
        self._hold(lease)
        if stored["state"] != "RECEBIDO":
            raise Conflict("DRAFT_CLOSED")
        return stored

    def _append(self, table: dict[int, dict[str, Any]], items: list[dict[str, Any]]) -> StagingAck:
        for item in items:
            if item["ordinal"] in table and table[item["ordinal"]] != item:
                raise Conflict("STAGING_CONFLICT")
        inserted = 0
        for item in items:
            if item["ordinal"] not in table:
                table[item["ordinal"]] = dict(item)
                inserted += 1
        return StagingAck(inserted=inserted, stored=len(table))

    async def append_sap_rows(self, draft, lease, items):
        self._maybe_fail("rows")
        if _body_too_large(items):
            raise PersistenceError("Persistência respondeu 413")
        stored = self._staging(draft, lease)
        assert 1 <= len(items) <= 500
        return self._append(self.sap_rows[stored["id"]], items)

    async def append_sap_issues(self, draft, lease, items):
        self._maybe_fail("issues")
        if _body_too_large(items):
            raise PersistenceError("Persistência respondeu 413")
        stored = self._staging(draft, lease)
        assert 1 <= len(items) <= 500
        return self._append(self.sap_issues[stored["id"]], items)

    async def finalize_sap_draft(self, draft, lease, row_count, issue_count, ignored, staging_sha256):
        self._maybe_fail("finalize")
        stored = self._staging(draft, lease)
        rows, issues = self.sap_rows[stored["id"]], self.sap_issues[stored["id"]]
        if (len(rows), max(rows, default=0), len(issues), max(issues, default=0)) != (
                row_count, row_count, issue_count, issue_count):
            raise Conflict("STAGING_INCOMPLETE")
        statuses = [row["status"] for row in rows.values()]
        if not issues and (not rows or any(status != "APTA" for status in statuses)):
            raise Conflict("STAGING_CONFLICT")
        totals: dict[tuple[str, str], list[Any]] = {}
        for row in rows.values():
            if row["status"] == "APTA":
                entry = totals.setdefault((row["pa"], row["metric"]), [Decimal("0.00"), 0])
                entry[0] += Decimal(row["amount"])
                entry[1] += 1
        state = "BLOQUEADO" if issues else "VALIDADO"
        stored.update(
            state=state, rowCount=len(rows), acceptedCount=statuses.count("APTA"),
            reviewCount=statuses.count("REVISAO"), rejectedCount=statuses.count("REJEITADA"), issueCount=len(issues),
            blockingCount=sum(1 for issue in issues.values() if issue["severity"] == "BLOQUEANTE"),
            ignored=dict(sorted(ignored.items())), stagingSha256=staging_sha256, finishedAt=self.sap_now,
            totals=[{"pa": pa, "metric": metric, "amount": f"{amount:.2f}", "rows": count}
                    for (pa, metric), (amount, count) in sorted(totals.items())],
        )
        job = self.sap_jobs[stored["jobId"]]
        job.update(state="SUCCEEDED", version=job["version"] + 1, leaseOwner=None, leaseUntil=None,
                   finishedAt=self.sap_now, result={"draftId": stored["id"], "state": state})
        return self._view(stored)

    # ---- promoção e lotes (SPEC 03B) ----

    @staticmethod
    def _request_hash(draft_id: str, body: SapPromotionIn) -> str:
        data = body.model_dump(mode="json")
        canonical = {
            "draftId": draft_id, "stagingSha256": data["stagingSha256"], "baseVersion": data["baseVersion"],
            "mode": data["mode"],
            "controls": {"rows": data["controls"]["rows"], "totals": sorted(
                data["controls"]["totals"], key=lambda total: (total["pa"], total["metric"]))},
            "coverage": {"competencias": sorted(data["coverage"]["competencias"]),
                         "branches": data["coverage"]["branches"]},
        }
        return hashlib.sha256(canonical_json(canonical).encode()).hexdigest()

    def _lot_out(self, lot: dict[str, Any]) -> SapLotOut:
        return SapLotOut.model_validate({key: value for key, value in lot.items() if key not in (
            "keySha256", "requestSha256", "rawRef")})

    async def promote_sap_draft(self, draft_id, body: SapPromotionIn, correlation_id=None) -> SapLotRegistration:
        self._maybe_fail("promote")
        self.promotions.append(body.model_dump(mode="json"))
        draft = self._draft(draft_id, body.environment, body.baseCnpj)
        key_sha = hashlib.sha256(body.idempotencyKey.encode()).hexdigest()
        request_sha = self._request_hash(draft["id"], body)
        scope = [lot for lot in self.lots if (lot["environment"], lot["baseCnpj"], lot["layoutVersion"]) == (
            body.environment, body.baseCnpj, draft["layoutVersion"])]
        for lot in self.lots:
            if (lot["environment"], lot["baseCnpj"], lot["keySha256"]) == (body.environment, body.baseCnpj, key_sha):
                if lot["requestSha256"] != request_sha:
                    raise Conflict("IDEMPOTENCY_CONFLICT")
                return SapLotRegistration.model_validate({**self._lot_out(lot).model_dump(), "created": False})
        for lot in self.lots:
            if lot["draftId"] == draft["id"]:
                if lot["requestSha256"] != request_sha:
                    raise Conflict("DRAFT_ALREADY_PROMOTED")
                return SapLotRegistration.model_validate({**self._lot_out(lot).model_dump(), "created": False})
        if draft["state"] != "VALIDADO":
            raise Conflict("DRAFT_NOT_VALIDATED")
        if draft["stagingSha256"] != body.stagingSha256:
            raise Conflict("PREVIEW_STALE")
        # SPEC 03C F4: o código copiado no envio ainda precisa ser o da raiz (sapLots.ts confere sob FOR SHARE).
        if draft["layoutVersion"] == "sap-nfe-1" and (
                self.codigos_sap.get(body.baseCnpj) != draft["options"]["codigoEmpresa"]):
            raise Conflict("COMPANY_CODE_CHANGED")
        declared = {(t.pa, t.metric): (f"{Decimal(t.amount):.2f}", t.rows) for t in body.controls.totals}
        stored = {(t["pa"], t["metric"]): (f"{Decimal(t['amount']):.2f}", t["rows"]) for t in draft["totals"]}
        if body.controls.rows != draft["acceptedCount"] or declared != stored:
            raise Conflict("CONTROLS_MISMATCH")
        if not {pa for pa, _ in declared} <= set(body.coverage.competencias):
            raise Conflict("COVERAGE_MISMATCH")
        if any(lot["sha256"] == draft["rawSha256"] for lot in scope):
            raise Conflict("RAW_ALREADY_PROMOTED")
        latest = max(scope, key=lambda lot: lot["version"], default=None)
        if (latest["version"] if latest else None) != body.baseVersion:
            raise Conflict("BASE_STALE")
        apt = [row for _, row in sorted(self.sap_rows[draft["id"]].items()) if row["status"] == "APTA"]
        if body.mode == "COMPLEMENTA":
            for pa in body.coverage.competencias:
                chain = []
                for lot in sorted(scope, key=lambda lot: -lot["version"]):
                    if lot["draftId"] is None or pa not in lot["coverage"]["competencias"]:
                        continue
                    chain.append(lot)
                    if lot["mode"] == "SUBSTITUI":
                        break
                if not chain:
                    raise Conflict("COMPLEMENT_WITHOUT_BASE")
                existing = {(f["documentKey"], f["pa"], f["metric"]) for lot in chain for f in self.lot_facts[lot["id"]]}
                if any((row["documentKey"], row["pa"], row["metric"]) in existing for row in apt if row["pa"] == pa):
                    raise Conflict("COMPLEMENT_OVERLAP")
        keys = [(row["documentKey"], row["pa"], row["metric"]) for row in apt]
        lot_id = str(uuid.uuid4())
        self.advance(0.001)
        lot = {
            "id": lot_id, "environment": body.environment, "baseCnpj": body.baseCnpj,
            "layoutVersion": draft["layoutVersion"], "version": (latest["version"] if latest else 0) + 1,
            "sha256": draft["rawSha256"], "rawBytes": draft["rawBytes"], "rawRef": draft["rawRef"], "draftId": draft["id"],
            "previousId": latest["id"] if latest else None, "optionsSha256": draft["optionsSha256"],
            "stagingSha256": draft["stagingSha256"], "keySha256": key_sha, "requestSha256": request_sha,
            "mode": body.mode, "promotedAt": self.sap_now, "factCount": len(apt),
            "repeatedKeys": sum(1 for key in set(keys) if keys.count(key) > 1),
            "controls": {"rows": body.controls.rows, "totals": sorted(
                body.controls.model_dump()["totals"], key=lambda total: (total["pa"], total["metric"]))},
            "coverage": {"competencias": sorted(body.coverage.competencias), "branches": body.coverage.branches,
                         "verified": False},
        }
        self.lots.append(lot)
        self.lot_facts[lot_id] = [{key: row.get(key) for key in (
            "ordinal", "sheet", "line", "cnpjBase", "pa", "documentKey", "metric", "amount", *NFE_ROW_FIELDS)}
            for row in apt]
        return SapLotRegistration.model_validate({**self._lot_out(lot).model_dump(), "created": True})

    def register_legacy_sap(self, environment: str, base_cnpj: str, layout: str, sha256: str) -> dict[str, Any]:
        """Lote legado da 01A (sem rascunho): ocupa versão e bloqueia o mesmo bruto, nunca aparece nos lotes."""
        scope = [lot for lot in self.lots if (lot["environment"], lot["baseCnpj"], lot["layoutVersion"]) == (
            environment, base_cnpj, layout)]
        lot = {"id": str(uuid.uuid4()), "environment": environment, "baseCnpj": base_cnpj, "layoutVersion": layout,
               "version": max((item["version"] for item in scope), default=0) + 1, "sha256": sha256,
               "draftId": None, "keySha256": None}
        self.lots.append(lot)
        return lot

    def _promoted(self, environment: str, base_cnpj: str) -> list[dict[str, Any]]:
        return [lot for lot in self.lots if lot["draftId"] is not None and lot["environment"] == environment
                and lot["baseCnpj"] == base_cnpj]

    async def list_sap_lots(self, environment, base_cnpj, layout_version, pa=None, after_version=0, limit=50):
        self._maybe_fail("lots")
        items = sorted((lot for lot in self._promoted(environment, base_cnpj) if lot["layoutVersion"] == layout_version
                        and lot["version"] > after_version
                        and (pa is None or pa in lot["coverage"]["competencias"])), key=lambda lot: lot["version"])
        page = items[:limit]
        versions = [lot["version"] for lot in self.lots if (lot["environment"], lot["baseCnpj"], lot["layoutVersion"]) == (
            environment, base_cnpj, layout_version)]
        return SapLotPage(items=[self._lot_out(lot) for lot in page], currentVersion=max(versions, default=None),
                          nextAfterVersion=page[-1]["version"] if len(items) > limit else None)

    def _lot(self, lot_id, environment, base_cnpj) -> dict[str, Any]:
        for lot in self._promoted(environment, base_cnpj):
            if lot["id"] == str(lot_id):
                return lot
        raise NotFound()

    async def get_sap_lot(self, lot_id, environment, base_cnpj) -> SapLotOut:
        return self._lot_out(self._lot(lot_id, environment, base_cnpj))

    async def list_sap_lot_facts(self, lot_id, environment, base_cnpj, after_ordinal=0, limit=100) -> SapFactPage:
        lot = self._lot(lot_id, environment, base_cnpj)
        facts = [fact for fact in self.lot_facts[lot["id"]] if fact["ordinal"] > after_ordinal]
        page = facts[:limit]
        return SapFactPage(items=page, nextAfter=page[-1]["ordinal"] if len(facts) > limit else None)

