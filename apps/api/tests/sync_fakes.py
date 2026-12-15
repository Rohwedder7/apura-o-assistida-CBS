"""Persistência em memória com a mesma máquina de estados da sincronização do serviço TypeScript (SPEC 02A).

Espelha: criação com cota, claim com lease/fencing, open-intent, transições, download imediato/retry e fail. Relógio
controlado pelo teste (`advance`). Somente dados sintéticos.

SPEC 06F: também espelha a leitura da configuração da Receita (`GET /internal/v1/rfb-config/current` e
`/versions/{v}`): `config_versions` é a tabela append-only `RfbConfigVersion` (seed v1), `add_config` grava uma versão
nova e `config_down` simula a persistência fora. `configVersion` do job (nulo = 1) é posto direto no fake até a
06F-1 gravá-lo na criação.
"""
import copy
import hashlib
import uuid
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Any

from cbs.batches import BatchRegistration, SourceBatchIn
from cbs.coverage import Declaration
from cbs.jobs import ClaimedJob, JobLease
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, QuotaExhausted
from cbs.syncs import OpenIntent, QuotaView, SyncCreateIn, SyncRegistration, SyncView, TransitionIn

# Seed v1 da migration 202612150001 (SPEC 06F): QAS ativo, caminhos padrão da 06E e nenhum host autorizado.
SEED_CONFIG: dict[str, Any] = {
    "version": 1, "activeEnvironment": "homologacao",
    "homologacaoApiPath": "/prr-apuracao-cbs/v2", "homologacaoTokenPath": "/token",
    "producaoApiPath": "/apuracao-cbs/v2", "producaoTokenPath": "/token",
    "homologacaoDownloadHosts": [], "producaoDownloadHosts": [], "change": "SEED", "actorUserId": None,
    "subjectEnvironment": None, "subjectHost": None, "createdAt": "2026-12-04T12:00:00Z",
}
SYNTHETIC_ADMIN = "00000000-0000-4000-8000-00000000ad01"

QUOTA_TZ = timezone(timedelta(hours=-3))  # America/Sao_Paulo sem horário de verão
OPENING = ("ABRINDO",)
POLLING = ("PENDENTE", "EM_PROCESSAMENTO")
TRANSITIONS: dict[str, tuple[str, ...]] = {
    "OPENED": OPENING, "ABERTURA_INCERTA": OPENING, "OPEN_REJECTED": OPENING, "RATE_LIMITED": OPENING,
    "POLLED": POLLING, "SITUACAO_CONCLUIDA": POLLING, "SITUACAO_ERRO": POLLING, "SITUACAO_EXPIRADA": POLLING,
    "DEADLINE_EXCEEDED": POLLING, "DOWNLOAD_RETRY": ("CONCLUIDA",),
    "DOWNLOAD_REJECTED": ("CONCLUIDA",), "DOWNLOAD_EXPIRED": ("CONCLUIDA",),
    "LOCAL_REJECTED": ("SOLICITADA", "COTA_ESGOTADA"),
}


def clamp(seconds: int) -> int:
    return min(max(seconds, 30), 300)


class FakeSyncStore(Persistence):
    def __init__(self, *args: Any, daily_limit: int = 2, **kwargs: Any) -> None:
        super().__init__("http://fake", "fake")
        self.now = datetime(2026, 12, 4, 13, 0, tzinfo=UTC)
        self.daily_limit = daily_limit
        self.requests: dict[str, dict[str, Any]] = {}
        self.jobs: dict[str, dict[str, Any]] = {}
        self.reservations: list[dict[str, Any]] = []
        self.claims: list[list[str]] = []
        self.correlations: list[str | None] = []
        self.batches: dict[str, SourceBatchIn] = {}
        # SPEC 02C: declarações de cobertura append-only por escopo (env, raiz, feed) e falhas injetadas na promoção.
        self.coverage: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
        self.batch_conflicts: list[str] = []
        self.coverage_reads = 0
        # SPEC 06F: configuração da Receita (append-only) e ambiente pedido em cada claim.
        self.config_versions: list[dict[str, Any]] = [copy.deepcopy(SEED_CONFIG)]
        self.config_down = False
        self.config_reads: list[int | None] = []
        self.claim_environments: list[tuple[tuple[str, ...], str | None]] = []

    # ---- configuração da Receita (SPEC 06F) ----

    def add_config(self, **changes: Any) -> dict[str, Any]:
        """Nova versão a partir da vigente (snapshot completo), como a persistência faz sob o lock 727011."""
        row = {**copy.deepcopy(self.config_versions[-1]), "subjectEnvironment": None, "subjectHost": None,
               "actorUserId": SYNTHETIC_ADMIN}
        row.update(copy.deepcopy(changes))
        row["version"] = self.config_versions[-1]["version"] + 1
        row["createdAt"] = self.now.isoformat().replace("+00:00", "Z")
        self.config_versions.append(row)
        return row

    async def rfb_config_current(self) -> dict[str, Any]:
        self.config_reads.append(None)
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        return copy.deepcopy(self.config_versions[-1])

    async def rfb_config_version(self, version: int) -> dict[str, Any]:
        self.config_reads.append(version)
        if self.config_down:
            raise PersistenceError("Persistência indisponível")
        found = next((row for row in self.config_versions if row["version"] == version), None)
        if found is None:
            raise NotFound()
        return copy.deepcopy(found)

    # ---- relógio e utilidades ----

    def advance(self, seconds: float) -> None:
        self.now += timedelta(seconds=seconds)

    def bucket_date(self) -> date:
        return self.now.astimezone(QUOTA_TZ).date()

    def next_bucket_at(self) -> datetime:
        start = datetime.combine(self.bucket_date() + timedelta(days=1), datetime.min.time(), QUOTA_TZ)
        return start.astimezone(UTC)

    def _bucket(self, request: dict[str, Any]) -> list[dict[str, Any]]:
        return [r for r in self.reservations if r["environment"] == request["environment"]
                and r["credentialRef"] == request["credentialRef"] and r["feed"] == request["feed"]]

    def _blocked_until(self, request: dict[str, Any], extra_used: int = 0) -> datetime | None:
        bucket = self._bucket(request)
        used = sum(1 for r in bucket if r["bucketDate"] == self.bucket_date()) + extra_used
        suspended = max((r["suspendedUntil"] for r in bucket
                         if r["suspendedUntil"] is not None and r["suspendedUntil"] > self.now), default=None)
        full = used >= self.daily_limit
        if full and suspended:
            return max(self.next_bucket_at(), suspended)
        if full:
            return self.next_bucket_at()
        return suspended

    def job_of(self, request_id: str) -> dict[str, Any]:
        return next(job for job in self.jobs.values() if job["syncRequestId"] == request_id)

    def request_of(self, job_id: str) -> dict[str, Any]:
        return self.requests[self.jobs[job_id]["syncRequestId"]]

    # ---- criação e leitura ----

    async def create_sync(self, body: SyncCreateIn, correlation_id: str | None = None) -> SyncRegistration:
        self.correlations.append(correlation_id)
        same_key = [r for r in self.requests.values() if r["environment"] == body.environment
                    and r["credentialRef"] == body.credentialRef and r["idempotencyKey"] == body.idempotencyKey]
        if same_key:
            found = same_key[0]
            if found["baseCnpj"] != body.baseCnpj or found["feed"] != body.feed:
                raise Conflict("IDEMPOTENCY_CONFLICT")
            return SyncRegistration(requestId=found["id"], jobId=self.job_of(found["id"])["id"], state=found["state"],
                                    created=False)
        candidate = {"environment": body.environment, "credentialRef": body.credentialRef, "feed": body.feed}
        pending = sum(1 for r in self.requests.values() if r["state"] == "SOLICITADA"
                      and all(r[k] == v for k, v in candidate.items()))
        blocked = self._blocked_until(candidate, pending)
        if blocked:
            raise QuotaExhausted(blocked)
        request_id, job_id = str(uuid.uuid4()), str(uuid.uuid4())
        self.requests[request_id] = {
            "id": request_id, **candidate, "baseCnpj": body.baseCnpj, "idempotencyKey": body.idempotencyKey,
            "state": "SOLICITADA", "ticket": None, "etaSeconds": None, "errorCode": None, "remoteOpenedAt": None,
            "concludedAt": None, "nextAttemptAt": self.now, "updatedAt": self.now, "remoteErrorCode": None,
        }
        self.jobs[job_id] = {
            "id": job_id, "kind": "SYNC_FEED", "environment": body.environment, "baseCnpj": body.baseCnpj,
            "idempotencyKey": f"sync-{request_id}", "payloadHash": hashlib.sha256(job_id.encode()).hexdigest(),
            "payload": {"feed": body.feed, "credentialRef": body.credentialRef}, "state": "QUEUED", "version": 0,
            "attempts": 0, "maxAttempts": 64, "nextAttemptAt": self.now, "leaseOwner": None, "leaseUntil": None,
            "step": None, "checkpoint": None, "stagingSha256": None, "result": None, "errorCode": None,
            "retryable": None, "finishedAt": None, "correlationId": correlation_id, "syncRequestId": request_id,
            "createdAt": self.now, "updatedAt": self.now, "configVersion": None,
        }
        return SyncRegistration(requestId=request_id, jobId=job_id, state="SOLICITADA", created=True)

    def view(self, job_id: str) -> SyncView:
        job = self.jobs[job_id]
        request = self.requests[job["syncRequestId"]]
        opened = request["remoteOpenedAt"]
        return SyncView.model_validate({
            "requestId": request["id"], "jobId": job_id, "environment": request["environment"],
            "baseCnpj": request["baseCnpj"], "feed": request["feed"], "state": request["state"],
            "ticket": request["ticket"], "etaSeconds": request["etaSeconds"], "errorCode": request["errorCode"],
            "downloadHost": request.get("downloadHost"), "remoteOpenedAt": opened,
            "concludedAt": request["concludedAt"],
            "elapsedSeconds": None if opened is None else int((self.now - opened).total_seconds()),
            "downloadElapsedSeconds": None if request["concludedAt"] is None
            else int((self.now - request["concludedAt"]).total_seconds()),
            "nextAttemptAt": job["nextAttemptAt"] if job["state"] == "QUEUED" else None,
            "updatedAt": request["updatedAt"],
            "job": {key: job[key] for key in ("state", "attempts", "maxAttempts", "version", "step", "errorCode",
                                               "retryable", "correlationId")},
        })

    async def get_sync(self, job_id, environment, base_cnpj, correlation_id=None) -> SyncView:
        self.correlations.append(correlation_id)
        job = self.jobs.get(str(job_id))
        if job is None or job["environment"] != environment or job["baseCnpj"] != base_cnpj:
            raise NotFound()
        return self.view(str(job_id))

    async def sync_quota(self, environment, credential_ref, feed) -> QuotaView:
        bucket = self._bucket({"environment": environment, "credentialRef": credential_ref, "feed": feed})
        today = [r for r in bucket if r["bucketDate"] == self.bucket_date()]
        outcomes = {name: sum(1 for r in today if r["outcome"] == name)
                    for name in ("RESERVED", "ACCEPTED", "UNCERTAIN", "REJECTED")}
        return QuotaView(bucketDate=self.bucket_date().isoformat(), tz="America/Sao_Paulo", limit=self.daily_limit,
                         used=len(today), byOutcome=outcomes)

    # ---- fila (01B) ----

    async def claim_job(self, worker_id, kinds, lease_seconds=60, environment=None, base_cnpj=None):
        self.claims.append(list(kinds))
        self.claim_environments.append((tuple(kinds), environment))
        # Igual ao jobs.ts: environment nulo = qualquer ambiente, inclusive demo (por isso o worker real nunca o omite).
        environments = None if environment is None else {environment}
        for job in self.jobs.values():
            expired = job["state"] == "RUNNING" and job["leaseUntil"] < self.now
            if expired and job["attempts"] >= job["maxAttempts"]:
                job.update(state="FAILED", errorCode="JOB_ABANDONED", retryable=False, leaseOwner=None, leaseUntil=None,
                           finishedAt=self.now, version=job["version"] + 1)
        eligible = [job for job in self.jobs.values() if job["kind"] in kinds
                    and (environments is None or job["environment"] in environments) and (
            (job["state"] == "QUEUED" and job["nextAttemptAt"] <= self.now)
            or (job["state"] == "RUNNING" and job["leaseUntil"] < self.now and job["attempts"] < job["maxAttempts"]))]
        if not eligible:
            return None
        job = min(eligible, key=lambda j: (j["nextAttemptAt"], j["createdAt"]))
        job.update(state="RUNNING", leaseOwner=worker_id, leaseUntil=self.now + timedelta(seconds=lease_seconds),
                   attempts=job["attempts"] + 1, version=job["version"] + 1, updatedAt=self.now)
        return ClaimedJob.model_validate(job)

    def _holding(self, lease: JobLease) -> dict[str, Any]:
        job = self.jobs.get(str(lease.jobId))
        if (job is None or job["state"] != "RUNNING" or job["leaseOwner"] != lease.owner
                or job["version"] != lease.version or job["leaseUntil"] <= self.now):
            raise Conflict("LEASE_LOST")
        return job

    def _requeue(self, job: dict[str, Any], seconds: float, step: str, polls: str = "keep") -> None:
        checkpoint = job["checkpoint"]
        if polls == "reset":
            checkpoint = {"polls": 0}
        elif polls == "increment":
            checkpoint = {"polls": (checkpoint or {}).get("polls", 0) + 1}
        job.update(state="QUEUED", leaseOwner=None, leaseUntil=None, nextAttemptAt=self.now + timedelta(seconds=seconds),
                   attempts=max(job["attempts"] - 1, 0), step=step, checkpoint=checkpoint, errorCode=None,
                   retryable=None, updatedAt=self.now)

    def _fail(self, job: dict[str, Any], code: str) -> None:
        job.update(state="FAILED", errorCode=code, retryable=False, finishedAt=self.now, version=job["version"] + 1,
                   leaseOwner=None, leaseUntil=None, updatedAt=self.now)

    async def fail_job(self, lease: JobLease, error_code: str, retryable: bool):
        job = self._holding(lease)
        if retryable and job["attempts"] < job["maxAttempts"]:
            delay = min(30 * 2 ** (job["attempts"] - 1), 900)
            job.update(state="QUEUED", nextAttemptAt=self.now + timedelta(seconds=delay), leaseOwner=None,
                       leaseUntil=None, errorCode=error_code, retryable=True, updatedAt=self.now)
        else:
            job.update(state="FAILED", finishedAt=self.now, version=job["version"] + 1, leaseOwner=None,
                       leaseUntil=None, errorCode=error_code, retryable=retryable, updatedAt=self.now)

    async def complete_job(self, lease: JobLease, result: dict[str, Any] | None = None):
        job = self._holding(lease)
        job.update(state="SUCCEEDED", result=result, version=job["version"] + 1, finishedAt=self.now, leaseOwner=None,
                   leaseUntil=None, errorCode=None, retryable=None, updatedAt=self.now)

    def add_token_test(self, credential_ref: str, base_cnpj: str = "99900001", environment: str = "producao") -> str:
        """SPEC 06D: job RFB_TOKEN_TEST (uma tentativa) criado no relógio do fake (06E: ambiente real informado)."""
        job_id = str(uuid.uuid4())
        self.jobs[job_id] = {
            "id": job_id, "kind": "RFB_TOKEN_TEST", "environment": environment, "baseCnpj": base_cnpj,
            "idempotencyKey": f"teste-{job_id}", "payloadHash": hashlib.sha256(job_id.encode()).hexdigest(),
            "payload": {"credentialRef": credential_ref}, "state": "QUEUED", "version": 0, "attempts": 0,
            "maxAttempts": 1, "nextAttemptAt": self.now, "leaseOwner": None, "leaseUntil": None, "step": None,
            "checkpoint": None, "stagingSha256": None, "result": None, "errorCode": None, "retryable": None,
            "finishedAt": None, "correlationId": None, "syncRequestId": None, "createdAt": self.now,
            "updatedAt": self.now, "configVersion": None,
        }
        return job_id

    async def heartbeat_job(self, lease: JobLease, lease_seconds: int = 60):
        job = self._holding(lease)
        job["leaseUntil"] = self.now + timedelta(seconds=lease_seconds)
        self.heartbeats = [*getattr(self, "heartbeats", []), lease_seconds]

    async def register_source_batch(self, batch: SourceBatchIn, lease: JobLease | None = None):
        job = self._holding(lease) if lease is not None else None
        if lease is not None and job["syncRequestId"] != str(batch.requestId):
            raise Conflict("SCOPE_MISMATCH")
        if self.batch_conflicts:
            raise Conflict(self.batch_conflicts.pop(0))
        existing = next((item for item in self.batches.values()
                         if item.sha256 == batch.sha256 and item.environment == batch.environment
                         and item.baseCnpj == batch.baseCnpj and item.origin == batch.origin), None)
        if existing is not None:
            batch_id = next(key for key, value in self.batches.items() if value is existing)
            created = False
        else:
            batch_id = str(uuid.uuid4())
            if batch.coverage is not None:
                self._declare(batch, batch_id)
            self.batches[batch_id] = batch
            created = True
        if job is not None:
            request = self.requests[job["syncRequestId"]]
            request.update(errorCode=None, nextAttemptAt=None, updatedAt=self.now)
            job.update(state="SUCCEEDED", result={"batchId": batch_id}, version=job["version"] + 1,
                       finishedAt=self.now, leaseOwner=None, leaseUntil=None, updatedAt=self.now)
        versions = [item.version for item in ()]
        version = max(versions, default=0) + 1
        return BatchRegistration(
            id=batch_id, environment=batch.environment, baseCnpj=batch.baseCnpj, origin=batch.origin,
            sha256=batch.sha256, version=version, created=created, itemCount=len(batch.items),
        )

    def _declare(self, batch: SourceBatchIn, batch_id: str) -> None:
        """Espelha a 02C: basedOnSeq precisa ser a declaração aberta; a anterior é fechada no mesmo instante."""
        history = self.coverage.setdefault((batch.environment, batch.baseCnpj, batch.origin.removeprefix("RFB_")), [])
        current = next((item for item in reversed(history) if item["validTo"] is None), None)
        if batch.coverage.basedOnSeq != (current["seq"] if current else None):
            raise Conflict("COVERAGE_STALE")
        if current is not None:
            current["validTo"] = self.now
        declared = batch.coverage.model_dump(mode="json", exclude={"basedOnSeq"})
        history.append({**declared, "seq": len(history) + 1, "batchId": batch_id, "validFrom": self.now,
                        "validTo": None})

    async def current_coverage(self, environment: str, base_cnpj: str, feed: str) -> Declaration | None:
        self.coverage_reads += 1
        history = self.coverage.get((environment, base_cnpj, feed), [])
        current = next((item for item in reversed(history) if item["validTo"] is None), None)
        return None if current is None else Declaration.model_validate(current)

    # ---- sincronização (02A) ----

    async def open_intent(self, lease: JobLease) -> OpenIntent:
        job = self.jobs.get(str(lease.jobId))
        if job is None:
            raise NotFound()
        job = self._holding(lease)
        request = self.requests[job["syncRequestId"]]
        if request["state"] not in ("SOLICITADA", "COTA_ESGOTADA"):
            raise Conflict("OPEN_NOT_ALLOWED")
        blocked = self._blocked_until(request)
        if blocked:
            retry_at = blocked + timedelta(seconds=60)
            request.update(state="COTA_ESGOTADA", nextAttemptAt=retry_at, updatedAt=self.now)
            job.update(state="QUEUED", leaseOwner=None, leaseUntil=None, nextAttemptAt=retry_at,
                       attempts=max(job["attempts"] - 1, 0), step="AGUARDA_COTA", updatedAt=self.now)
            raise QuotaExhausted(blocked)
        slots = [r["slot"] for r in self._bucket(request) if r["bucketDate"] == self.bucket_date()]
        slot = max(slots, default=0) + 1
        live = [r for r in self.reservations if r["requestId"] == request["id"] and r["outcome"] != "REJECTED"]
        assert not live and slot <= 4, "índice parcial/CHECK do banco seriam violados"
        self.reservations.append({
            "requestId": request["id"], "environment": request["environment"], "credentialRef": request["credentialRef"],
            "feed": request["feed"], "bucketDate": self.bucket_date(), "slot": slot, "outcome": "RESERVED",
            "suspendedUntil": None,
        })
        request.update(state="ABRINDO", nextAttemptAt=None, errorCode=None, remoteErrorCode=None, updatedAt=self.now)
        job.update(step="ABRINDO", updatedAt=self.now)
        return OpenIntent(slot=slot, bucketDate=self.bucket_date().isoformat())

    def _resolve(self, request: dict[str, Any], outcome: str, suspend: int | None = None) -> None:
        for reservation in self.reservations:
            if reservation["requestId"] == request["id"] and reservation["outcome"] == "RESERVED":
                reservation["outcome"] = outcome
                reservation["suspendedUntil"] = None if suspend is None else self.now + timedelta(seconds=suspend)

    async def transition_sync(self, lease: JobLease, transition: TransitionIn) -> SyncView:
        job = self._holding(lease)
        request = self.requests[job["syncRequestId"]]
        outcome = transition.outcome
        if request["state"] not in TRANSITIONS[outcome]:
            raise Conflict("TRANSITION_NOT_ALLOWED")
        if outcome == "DEADLINE_EXCEEDED" and not (self.now - request["remoteOpenedAt"]).total_seconds() > 240 * 60:
            raise Conflict("TRANSITION_NOT_ALLOWED")
        if outcome == "OPENED" and any(r["ticket"] == transition.ticket and r["credentialRef"] == request["credentialRef"]
                                       for r in self.requests.values()):
            raise Conflict("TICKET_CONFLICT")
        eta = None if transition.etaSeconds is None or transition.etaSeconds < 0 else transition.etaSeconds
        request["updatedAt"] = self.now
        if transition.remoteErrorCode is not None:
            request["remoteErrorCode"] = transition.remoteErrorCode
        if outcome == "OPENED":
            delay = clamp(transition.delaySeconds)
            request.update(state="PENDENTE", ticket=transition.ticket, etaSeconds=eta, remoteOpenedAt=self.now,
                           errorCode=None, nextAttemptAt=self.now + timedelta(seconds=delay))
            self._resolve(request, "ACCEPTED")
            self._requeue(job, delay, "AGUARDA_SITUACAO", "reset")
        elif outcome == "ABERTURA_INCERTA":
            request.update(state="ABERTURA_INCERTA", errorCode="ABERTURA_INCERTA", nextAttemptAt=None)
            self._resolve(request, "UNCERTAIN")
            self._fail(job, "ABERTURA_INCERTA")
        elif outcome == "OPEN_REJECTED":
            request.update(state="ERRO", errorCode=transition.errorCode, nextAttemptAt=None)
            self._resolve(request, "REJECTED")
            self._fail(job, transition.errorCode)
        elif outcome == "RATE_LIMITED":
            seconds = transition.retryAfterSeconds
            request.update(state="COTA_ESGOTADA", errorCode=None, nextAttemptAt=self.now + timedelta(seconds=seconds))
            self._resolve(request, "REJECTED", seconds)
            self._requeue(job, seconds, "AGUARDA_COTA")
        elif outcome == "POLLED":
            delay = clamp(transition.delaySeconds)
            request.update(state=transition.situacao, etaSeconds=eta, errorCode=None,
                           nextAttemptAt=self.now + timedelta(seconds=delay))
            self._requeue(job, delay, "AGUARDA_SITUACAO", "increment")
        elif outcome == "SITUACAO_CONCLUIDA":
            request.update(state="CONCLUIDA", etaSeconds=None, errorCode=None, concludedAt=self.now,
                           nextAttemptAt=self.now)
            self._requeue(job, 0, "AGUARDA_DOWNLOAD")
        elif outcome == "DOWNLOAD_RETRY":
            delay = min(max(transition.delaySeconds, 60), 900)
            request.update(state="CONCLUIDA", errorCode=transition.errorCode,
                           nextAttemptAt=self.now + timedelta(seconds=delay))
            if transition.downloadHost is not None:
                request["downloadHost"] = transition.downloadHost
            checkpoint = job["checkpoint"] or {}
            self._requeue(job, delay, "AGUARDA_DOWNLOAD")
            job["checkpoint"] = {**checkpoint, "downloadTries": checkpoint.get("downloadTries", 0) + 1}
            job["errorCode"] = transition.errorCode
            job["retryable"] = True
        elif outcome == "DOWNLOAD_REJECTED":
            request.update(state="CONCLUIDA", errorCode=transition.errorCode, nextAttemptAt=None)
            if transition.rejectionPath is not None:
                request["rejectionPath"] = transition.rejectionPath
            if transition.rejectedSha256 is not None:
                request["rejectedSha256"] = transition.rejectedSha256
            self._fail(job, transition.errorCode)
        elif outcome == "LOCAL_REJECTED":
            request.update(state="ERRO", errorCode=transition.errorCode, nextAttemptAt=None)
            self._fail(job, transition.errorCode)
        elif outcome == "DOWNLOAD_EXPIRED":
            if transition.errorCode == "RFB_DOWNLOAD_PRAZO_EXCEDIDO" and (
                self.now - request["concludedAt"]
            ).total_seconds() <= 48 * 3600:
                raise Conflict("TRANSITION_NOT_ALLOWED")
            request.update(state="EXPIRADA", errorCode=transition.errorCode, nextAttemptAt=None)
            self._fail(job, transition.errorCode)
        else:
            code = {"SITUACAO_ERRO": transition.errorCode, "SITUACAO_EXPIRADA": "RFB_SITUACAO_EXPIRADA",
                    "DEADLINE_EXCEEDED": "RFB_PROCESSAMENTO_EXCEDIDO"}[outcome]
            state = "EXPIRADA" if outcome == "SITUACAO_EXPIRADA" else "ERRO"
            request.update(state=state, etaSeconds=None, errorCode=code, nextAttemptAt=None)
            self._fail(job, code)
        return self.view(job["id"])
