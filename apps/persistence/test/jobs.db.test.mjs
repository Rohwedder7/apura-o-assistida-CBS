// Fila durável de jobs (SPEC 01B) contra PostgreSQL real (CBS_TEST_DATABASE_URL), migrations aplicadas pelo Prisma.
// Somente dados sintéticos. Expiração de lease e backoff são simulados no banco, sem sleep.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { jobPayloadHash } from "../dist/canonical.js";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, batchBody, claim, createDatabase, enqueue, expireLease, jobBody, jobOp, makeDue, prismaCli, server,
  sha, withClient,
} from "./helpers.mjs";

const MARKER = "MARCADOR-SINTETICO-01B";
let url;
let prisma;
let app;
let rootSeq = 0;
let keySeq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_jobs");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

/** Raiz sintética exclusiva por teste: claims filtrados por ela nunca pegam jobs de outro teste. */
function freshRoot() {
  rootSeq += 1;
  return `00${String(700000 + rootSeq).padStart(6, "0")}`;
}

const freshKey = () => `chave-${(keySeq += 1)}`;

async function syncRequest({ environment = "demo", baseCnpj, feed = "DEBITOS" }) {
  const created = await prisma.syncRequest.create({
    data: { environment, baseCnpj, feed, credentialRef: "cred-demo", idempotencyKey: randomUUID(), state: "PENDING" },
    select: { id: true },
  });
  return created.id;
}

async function newJob(overrides) {
  const response = await enqueue(app, jobBody({ idempotencyKey: freshKey(), ...overrides }));
  assert.equal(response.statusCode, 201, response.body);
  return response.json();
}

function claimIn(baseCnpj, workerId, extra = {}) {
  return claim(app, { workerId, kinds: ["SYNC_FEED", "SAP_IMPORT", "RECONCILIATION"], environment: "demo", baseCnpj, ...extra });
}

async function claimed(baseCnpj, workerId, extra) {
  const response = await claimIn(baseCnpj, workerId, extra);
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

async function row(jobId) {
  return withClient(pg, url, async (client) => (await client.query(
    `SELECT "state", "version", "attempts", "maxAttempts", "leaseOwner", "step", "checkpoint", "stagingSha256", "result",
       "errorCode", "retryable", "finishedAt", "payload",
       extract(epoch from ("leaseUntil" - now()))::float8 AS "leaseLeft",
       extract(epoch from ("nextAttemptAt" - now()))::float8 AS "nextIn"
     FROM "Job" WHERE "id" = $1`, [jobId],
  )).rows[0]);
}

const countBatches = (baseCnpj) => prisma.sourceBatch.count({ where: { baseCnpj } });

function promote(body, lease) {
  return app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload: { ...body, lease } });
}

function assertCode(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.json().code, code);
}

function assertJobError(response, status, code) {
  assertCode(response, status, code);
  assert.deepEqual(Object.keys(response.json()).sort(), ["code", "correlationId"]);
  assert.ok(!response.body.includes(MARKER), "erro ecoou o payload");
}

describe("A3 intenção idempotente", () => {
  test("mesma chave e payload (chaves em outra ordem) = mesmo jobId (201 e 200)", async () => {
    const baseCnpj = freshRoot();
    const payload = { feed: "DEBITOS", window: { start: "2026-11-01", end: "2026-11-30" }, marca: MARKER };
    const first = await enqueue(app, jobBody({ baseCnpj, payload, correlationId: "corr-sintetico-a3" }));
    const reordered = { marca: MARKER, window: { end: "2026-11-30", start: "2026-11-01" }, feed: "DEBITOS" };
    const second = await enqueue(app, jobBody({ baseCnpj, payload: reordered }));
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(first.json().created, true);
    assert.equal(second.json().created, false);
    assert.equal(second.json().id, first.json().id);
    assert.equal(first.json().payloadHash, jobPayloadHash(payload, null));
    assert.equal(first.json().state, "QUEUED");
    assert.equal(first.json().version, 0);
    assert.equal(first.json().attempts, 0);
    assert.equal(first.json().maxAttempts, 5);
    assert.equal(first.json().correlationId, "corr-sintetico-a3");
    assert.ok(!("payload" in first.json()), "enqueue não devolve payload");
    assert.equal(await prisma.job.count({ where: { baseCnpj } }), 1);
  });

  test("mesma chave em outro escopo ou kind = identidades independentes", async () => {
    const rootA = freshRoot();
    const rootB = freshRoot();
    const ids = [];
    for (const override of [
      { baseCnpj: rootA }, { baseCnpj: rootB }, { baseCnpj: rootA, environment: "homologacao" },
      { baseCnpj: rootA, kind: "SAP_IMPORT" },
    ]) {
      const response = await enqueue(app, jobBody({ idempotencyKey: "chave-compartilhada", ...override }));
      assert.equal(response.statusCode, 201, response.body);
      ids.push(response.json().id);
    }
    assert.equal(new Set(ids).size, 4);
  });

  test("mesma chave com payload ou syncRequestId diferente = 409 IDEMPOTENCY_CONFLICT sem eco", async () => {
    const baseCnpj = freshRoot();
    await newJob({ baseCnpj, idempotencyKey: "chave-conflito", payload: { marca: MARKER, n: 1 } });
    assertJobError(await enqueue(app, jobBody({ baseCnpj, idempotencyKey: "chave-conflito", payload: { marca: MARKER, n: 2 } })),
      409, "IDEMPOTENCY_CONFLICT");
    const requestId = await syncRequest({ baseCnpj });
    assertJobError(await enqueue(app, jobBody({
      baseCnpj, idempotencyKey: "chave-conflito", payload: { marca: MARKER, n: 1 }, syncRequestId: requestId,
    })), 409, "IDEMPOTENCY_CONFLICT");
    assert.equal(await prisma.job.count({ where: { baseCnpj } }), 1);
  });

  test("concorrência: iguais simultâneas = 201+200 (8 = um 201); diferentes = 201+409", async () => {
    const baseCnpj = freshRoot();
    const same = await Promise.all(Array.from({ length: 8 }, () => enqueue(app, jobBody({ baseCnpj, idempotencyKey: "corrida" }))));
    assert.deepEqual(same.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
    assert.equal(new Set(same.map((r) => r.json().id)).size, 1);

    const pair = await Promise.all([
      enqueue(app, jobBody({ baseCnpj, idempotencyKey: "corrida-2", payload: { n: 1 } })),
      enqueue(app, jobBody({ baseCnpj, idempotencyKey: "corrida-2", payload: { n: 2 } })),
    ]);
    assert.deepEqual(pair.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal(await prisma.job.count({ where: { baseCnpj } }), 2);
  });

  test("syncRequestId: inexistente 404, escopo ou kind divergente 409, já usada 409", async () => {
    const baseCnpj = freshRoot();
    assertJobError(await enqueue(app, jobBody({ baseCnpj, idempotencyKey: freshKey(), syncRequestId: randomUUID() })),
      404, "REQUEST_NOT_FOUND");
    const requestId = await syncRequest({ baseCnpj });
    for (const override of [
      { baseCnpj: freshRoot() }, { environment: "homologacao" }, { kind: "SAP_IMPORT" },
    ]) {
      assertJobError(await enqueue(app, jobBody({ baseCnpj, idempotencyKey: freshKey(), syncRequestId: requestId, ...override })),
        409, "SCOPE_MISMATCH");
    }
    await newJob({ baseCnpj, syncRequestId: requestId });
    assertJobError(await enqueue(app, jobBody({ baseCnpj, idempotencyKey: freshKey(), syncRequestId: requestId })),
      409, "REQUEST_HAS_JOB");
    assert.equal(await prisma.job.count({ where: { baseCnpj } }), 1);
  });

  test("GET exige o escopo do job e nunca devolve payload nem checkpoint", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj, payload: { marca: MARKER } });
    const found = await app.inject({ method: "GET", url: `/internal/v1/jobs/${job.id}?environment=demo&baseCnpj=${baseCnpj}`, headers: AUTH });
    assert.equal(found.statusCode, 200);
    assert.equal(found.json().id, job.id);
    assert.equal(found.json().state, "QUEUED");
    assert.ok(!("payload" in found.json()) && !("checkpoint" in found.json()));
    assert.ok(!found.body.includes(MARKER));
    for (const scope of [`environment=demo&baseCnpj=${freshRoot()}`, `environment=homologacao&baseCnpj=${baseCnpj}`]) {
      assertJobError(await app.inject({ method: "GET", url: `/internal/v1/jobs/${job.id}?${scope}`, headers: AUTH }), 404, "NOT_FOUND");
    }
  });
});

describe("A1 claim atômico", () => {
  test("8 claims paralelos num job = um 200 e sete 204, em várias rodadas", async () => {
    for (let round = 0; round < 5; round += 1) {
      const baseCnpj = freshRoot();
      const job = await newJob({ baseCnpj, payload: { rodada: round, marca: MARKER } });
      const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => claimIn(baseCnpj, `worker-${round}-${index}`)));
      const won = responses.filter((r) => r.statusCode === 200);
      assert.equal(won.length, 1, responses.map((r) => r.statusCode).join(","));
      assert.equal(responses.filter((r) => r.statusCode === 204).length, 7);
      const lease = won[0].json();
      assert.equal(lease.id, job.id);
      assert.equal(lease.attempts, 1);
      assert.equal(lease.version, 1);
      assert.equal(lease.state, "RUNNING");
      assert.deepEqual(lease.payload, { rodada: round, marca: MARKER }, "o worker recebe o payload no claim");
      assert.equal(lease.checkpoint, null);
      const stored = await row(job.id);
      assert.equal(stored.leaseOwner, lease.leaseOwner);
      assert.equal(stored.attempts, 1);
      assert.equal(stored.version, 1);
      assert.ok(stored.leaseLeft > 50 && stored.leaseLeft <= 60, `lease padrão de 60 s: ${stored.leaseLeft}`);
    }
  });

  test("dois jobs e 8 claims = dois leases distintos", async () => {
    const baseCnpj = freshRoot();
    const jobs = [await newJob({ baseCnpj }), await newJob({ baseCnpj })];
    const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => claimIn(baseCnpj, `worker-par-${index}`)));
    const won = responses.filter((r) => r.statusCode === 200).map((r) => r.json());
    assert.equal(won.length, 2);
    assert.deepEqual(won.map((lease) => lease.id).sort(), jobs.map((job) => job.id).sort());
    assert.equal(new Set(won.map((lease) => lease.leaseOwner)).size, 2);
  });

  test("claim filtra kind e escopo; sem job elegível = 204", async () => {
    const baseCnpj = freshRoot();
    await newJob({ baseCnpj, kind: "RECONCILIATION" });
    assert.equal((await claimIn(baseCnpj, "w", { kinds: ["SYNC_FEED"] })).statusCode, 204);
    assert.equal((await claimIn(baseCnpj, "w", { environment: "producao" })).statusCode, 204);
    assert.equal((await claimIn(freshRoot(), "w")).statusCode, 204);
    assert.equal((await claimIn(baseCnpj, "w", { kinds: ["RECONCILIATION"], leaseSeconds: 900 })).statusCode, 200);
  });
});

describe("transições com lease", () => {
  test("heartbeat estende leaseUntil sem mudar version; checkpoint grava step e staging", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj });
    const lease = await claimed(baseCnpj, "w-hb", { leaseSeconds: 30 });
    assert.ok((await row(job.id)).leaseLeft <= 30);
    const beat = await jobOp(app, job.id, "heartbeat", { leaseOwner: "w-hb", version: 1, leaseSeconds: 600 });
    assert.equal(beat.statusCode, 200, beat.body);
    assert.equal(beat.json().version, 1);
    const stored = await row(job.id);
    assert.ok(stored.leaseLeft > 590, `heartbeat não estendeu: ${stored.leaseLeft}`);
    assert.equal(stored.version, lease.version);

    const staged = await jobOp(app, job.id, "checkpoint", {
      leaseOwner: "w-hb", version: 1, step: "STAGED", checkpoint: { cursor: "p2" }, stagingSha256: sha("hb"),
    });
    assert.equal(staged.statusCode, 200, staged.body);
    assert.equal(staged.json().version, 1);
    const again = await jobOp(app, job.id, "checkpoint", { leaseOwner: "w-hb", version: 1, step: "VALIDATED" });
    assert.equal(again.statusCode, 200);
    const after = await row(job.id);
    assert.equal(after.step, "VALIDATED");
    assert.deepEqual(after.checkpoint, { cursor: "p2" }, "checkpoint omitido preserva o anterior");
    assert.equal(after.stagingSha256, sha("hb"));
    assert.equal(after.version, 1);
  });

  test("lease expirado, versão antiga ou owner errado = 409 LEASE_LOST", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj });
    await claimed(baseCnpj, "w-a");
    for (const [operation, extra] of [
      ["heartbeat", {}], ["checkpoint", { step: "STAGED" }], ["complete", {}], ["fail", { errorCode: "X", retryable: true }],
    ]) {
      assertJobError(await jobOp(app, job.id, operation, { leaseOwner: "outro", version: 1, ...extra }), 409, "LEASE_LOST");
      assertJobError(await jobOp(app, job.id, operation, { leaseOwner: "w-a", version: 0, ...extra }), 409, "LEASE_LOST");
    }
    assertJobError(await jobOp(app, randomUUID(), "heartbeat", { leaseOwner: "w-a", version: 1 }), 409, "LEASE_LOST");
    await expireLease(pg, url, job.id);
    assertJobError(await jobOp(app, job.id, "heartbeat", { leaseOwner: "w-a", version: 1 }), 409, "LEASE_LOST");
    assertJobError(await jobOp(app, job.id, "complete", { leaseOwner: "w-a", version: 1 }), 409, "LEASE_LOST");
    const stored = await row(job.id);
    assert.equal(stored.state, "RUNNING");
    assert.equal(stored.version, 1);
  });

  test("complete conclui, sobe a versão e o estado terminal não transita", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj });
    await claimed(baseCnpj, "w-c");
    const done = await jobOp(app, job.id, "complete", { leaseOwner: "w-c", version: 1, result: { linhas: 3 } });
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().state, "SUCCEEDED");
    assert.equal(done.json().version, 2);
    const stored = await row(job.id);
    assert.deepEqual(stored.result, { linhas: 3 });
    assert.equal(stored.leaseOwner, null);
    assert.ok(stored.finishedAt);
    for (const version of [1, 2]) {
      assertJobError(await jobOp(app, job.id, "complete", { leaseOwner: "w-c", version }), 409, "LEASE_LOST");
      assertJobError(await jobOp(app, job.id, "fail", { leaseOwner: "w-c", version, errorCode: "X", retryable: true }), 409, "LEASE_LOST");
    }
    assert.equal((await claimIn(baseCnpj, "w-c2")).statusCode, 204);
    assert.equal((await row(job.id)).state, "SUCCEEDED");
  });

  test("fail retryable volta a QUEUED com backoff 30 s, 60 s e teto de 15 min", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj });
    await claimed(baseCnpj, "w-f");
    const failed = await jobOp(app, job.id, "fail", { leaseOwner: "w-f", version: 1, errorCode: "RFB_TIMEOUT", retryable: true });
    assert.equal(failed.statusCode, 200, failed.body);
    assert.equal(failed.json().state, "QUEUED");
    let stored = await row(job.id);
    assert.equal(stored.leaseOwner, null);
    assert.equal(stored.errorCode, "RFB_TIMEOUT");
    assert.equal(stored.retryable, true);
    assert.equal(stored.finishedAt, null);
    assert.ok(stored.nextIn > 28 && stored.nextIn <= 30, `backoff 1: ${stored.nextIn}`);
    assert.equal((await claimIn(baseCnpj, "w-f2")).statusCode, 204, "claim antes de nextAttemptAt");

    await makeDue(pg, url, job.id);
    const second = await claimed(baseCnpj, "w-f2");
    assert.equal(second.attempts, 2);
    assert.equal(second.version, 2);
    await jobOp(app, job.id, "fail", { leaseOwner: "w-f2", version: 2, errorCode: "RFB_TIMEOUT", retryable: true });
    stored = await row(job.id);
    assert.ok(stored.nextIn > 58 && stored.nextIn <= 60, `backoff 2: ${stored.nextIn}`);

    // Teto: com attempts alto o atraso fica em 15 min.
    await withClient(pg, url, (client) => client.query(
      `UPDATE "Job" SET "maxAttempts" = 30, "attempts" = 19, "nextAttemptAt" = now() - interval '1 second' WHERE "id" = $1`, [job.id],
    ));
    const late = await claimed(baseCnpj, "w-f3");
    await jobOp(app, job.id, "fail", { leaseOwner: "w-f3", version: late.version, errorCode: "RFB_TIMEOUT", retryable: true });
    stored = await row(job.id);
    assert.ok(stored.nextIn > 898 && stored.nextIn <= 900, `teto: ${stored.nextIn}`);
  });

  test("fail não retryable ou na última tentativa = FAILED terminal", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj });
    await claimed(baseCnpj, "w-n");
    const failed = await jobOp(app, job.id, "fail", { leaseOwner: "w-n", version: 1, errorCode: "LAYOUT_INVALIDO", retryable: false });
    assert.equal(failed.json().state, "FAILED");
    assert.equal(failed.json().version, 2);
    assert.ok((await row(job.id)).finishedAt);
    assert.equal((await claimIn(baseCnpj, "w-n2")).statusCode, 204);

    const last = await newJob({ baseCnpj });
    await withClient(pg, url, (client) => client.query(`UPDATE "Job" SET "maxAttempts" = 1 WHERE "id" = $1`, [last.id]));
    await claimed(baseCnpj, "w-n3");
    const exhausted = await jobOp(app, last.id, "fail", { leaseOwner: "w-n3", version: 1, errorCode: "RFB_TIMEOUT", retryable: true });
    assert.equal(exhausted.json().state, "FAILED");
  });

  test("lease expirado com tentativas esgotadas = FAILED/JOB_ABANDONED e claim 204", async () => {
    const baseCnpj = freshRoot();
    const job = await newJob({ baseCnpj });
    await withClient(pg, url, (client) => client.query(`UPDATE "Job" SET "maxAttempts" = 2 WHERE "id" = $1`, [job.id]));
    await claimed(baseCnpj, "w-x1");
    await expireLease(pg, url, job.id);
    const second = await claimed(baseCnpj, "w-x2");
    assert.equal(second.attempts, 2);
    await expireLease(pg, url, job.id);
    assert.equal((await claimIn(baseCnpj, "w-x3")).statusCode, 204);
    const stored = await row(job.id);
    assert.equal(stored.state, "FAILED");
    assert.equal(stored.errorCode, "JOB_ABANDONED");
    assert.equal(stored.retryable, false);
    assert.equal(stored.leaseOwner, null);
    assert.equal(stored.version, 3);
    assert.ok(stored.finishedAt);
  });
});

describe("promoção de SourceBatch condicionada ao lease", () => {
  async function feedJob(baseCnpj) {
    const requestId = await syncRequest({ baseCnpj });
    const job = await newJob({ baseCnpj, syncRequestId: requestId, payload: { feed: "DEBITOS" } });
    return { requestId, job };
  }

  test("A4 staging, interrupção e sucessor: uma única promoção verificável e replay 200", async () => {
    const baseCnpj = freshRoot();
    const { requestId, job } = await feedJob(baseCnpj);
    const staged = sha("a4-staging");
    const first = await claimed(baseCnpj, "worker-1");
    const checkpoint = await jobOp(app, job.id, "checkpoint", {
      leaseOwner: "worker-1", version: first.version, step: "STAGED", checkpoint: { arquivo: "parte-1" }, stagingSha256: staged,
    });
    assert.equal(checkpoint.statusCode, 200, checkpoint.body);
    // worker-1 é interrompido antes da promoção; o lease expira.
    await expireLease(pg, url, job.id);

    const second = await claimed(baseCnpj, "worker-2");
    assert.equal(second.id, job.id);
    assert.equal(second.attempts, 2);
    assert.equal(second.version, 2);
    assert.equal(second.step, "STAGED");
    assert.equal(second.stagingSha256, staged);
    // SYNC_FEED: o lease vencido retomado conta uma falha seguida (limite de 4); o resto do checkpoint é preservado.
    assert.deepEqual(second.checkpoint, { falhas: 1, arquivo: "parte-1" }, "o sucessor retoma do checkpoint");

    const body = batchBody({ requestId, baseCnpj, sha256: second.stagingSha256 });
    const lease = { jobId: job.id, owner: "worker-2", version: 2 };
    const promoted = await promote(body, lease);
    assert.equal(promoted.statusCode, 201, promoted.body);
    assert.deepEqual(Object.keys(promoted.json()).sort(), ["baseCnpj", "created", "environment", "id", "itemCount", "origin",
      "sha256", "version"], "resposta da 01A não muda");
    assert.equal(await countBatches(baseCnpj), 1);
    const stored = await row(job.id);
    assert.equal(stored.state, "SUCCEEDED");
    assert.equal(stored.version, 3);
    assert.equal(stored.leaseOwner, null);
    assert.deepEqual(stored.result, { batchId: promoted.json().id });

    const replay = await promote(body, lease);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual(replay.json(), { ...promoted.json(), created: false });
    // worker-1 atrasado com o mesmo staging também só enxerga o lote publicado.
    const late = await promote(body, { jobId: job.id, owner: "worker-1", version: 1 });
    assert.equal(late.statusCode, 200);
    assert.equal(late.json().id, promoted.json().id);
    // ...mas com outro conteúdo não publica nada.
    assertCode(await promote(batchBody({ requestId, baseCnpj, sha256: sha("a4-outro") }), { jobId: job.id, owner: "worker-1", version: 1 }),
      409, "LEASE_LOST");
    assert.equal(await countBatches(baseCnpj), 1);
    assert.equal((await row(job.id)).version, 3);
  });

  test("A2 worker antigo retorna atrasado: 409 LEASE_LOST sem gravar; sucessor publica", async () => {
    const baseCnpj = freshRoot();
    const { requestId, job } = await feedJob(baseCnpj);
    await claimed(baseCnpj, "worker-1");
    await expireLease(pg, url, job.id);
    await claimed(baseCnpj, "worker-2");

    const stale = await promote(batchBody({ requestId, baseCnpj, sha256: sha("a2-w1") }), { jobId: job.id, owner: "worker-1", version: 1 });
    assertCode(stale, 409, "LEASE_LOST");
    assert.equal(await countBatches(baseCnpj), 0);
    const stored = await row(job.id);
    assert.equal(stored.state, "RUNNING");
    assert.equal(stored.leaseOwner, "worker-2");

    const fresh = await promote(batchBody({ requestId, baseCnpj, sha256: sha("a2-w2") }), { jobId: job.id, owner: "worker-2", version: 2 });
    assert.equal(fresh.statusCode, 201, fresh.body);
    assert.equal(await countBatches(baseCnpj), 1);
  });

  test("A2 variantes: mesmo owner com versão antiga; lease expirado sem sucessor; job inexistente", async () => {
    const baseCnpj = freshRoot();
    const { requestId, job } = await feedJob(baseCnpj);
    await claimed(baseCnpj, "worker-1");
    await expireLease(pg, url, job.id);
    await claimed(baseCnpj, "worker-1");
    const body = batchBody({ requestId, baseCnpj, sha256: sha("a2-var") });
    assertCode(await promote(body, { jobId: job.id, owner: "worker-1", version: 1 }), 409, "LEASE_LOST");

    await expireLease(pg, url, job.id);
    assertCode(await promote(body, { jobId: job.id, owner: "worker-1", version: 2 }), 409, "LEASE_LOST");
    assertCode(await promote(body, { jobId: randomUUID(), owner: "worker-1", version: 2 }), 409, "LEASE_LOST");
    assert.equal(await countBatches(baseCnpj), 0);
    assert.equal((await row(job.id)).state, "RUNNING");
  });

  test("dois workers promovendo ao mesmo tempo: só um publica", async () => {
    const baseCnpj = freshRoot();
    const { requestId, job } = await feedJob(baseCnpj);
    await claimed(baseCnpj, "worker-1");
    await expireLease(pg, url, job.id);
    await claimed(baseCnpj, "worker-2");
    const responses = await Promise.all([
      promote(batchBody({ requestId, baseCnpj, sha256: sha("par-w1") }), { jobId: job.id, owner: "worker-1", version: 1 }),
      promote(batchBody({ requestId, baseCnpj, sha256: sha("par-w2") }), { jobId: job.id, owner: "worker-2", version: 2 }),
    ]);
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal(await countBatches(baseCnpj), 1);

    // O mesmo lease reenviado em paralelo: um 201 e um 200 (replay), nunca dois lotes.
    const other = freshRoot();
    const second = await feedJob(other);
    await claimed(other, "worker-3");
    const body = batchBody({ requestId: second.requestId, baseCnpj: other, sha256: sha("par-mesmo") });
    const lease = { jobId: second.job.id, owner: "worker-3", version: 1 };
    const twice = await Promise.all(Array.from({ length: 4 }, () => promote(body, lease)));
    assert.deepEqual(twice.map((r) => r.statusCode).sort(), [200, 200, 200, 201]);
    assert.equal(await countBatches(other), 1);
  });

  test("falha dentro da transação (REQUEST_HAS_BATCH) deixa o job RUNNING e sem lote novo", async () => {
    const baseCnpj = freshRoot();
    const { requestId, job } = await feedJob(baseCnpj);
    // SPEC 02B (ADR 007): promover sem lease uma solicitação com Job SYNC_FEED agora é 409 LEASE_REQUIRED, então o
    // lote anterior é gravado direto no banco; o caso testado (rejeição dentro da transação) não muda.
    assert.equal((await promote(batchBody({ requestId, baseCnpj, sha256: sha("antes") }), undefined)).json().code,
      "LEASE_REQUIRED");
    await prisma.sourceBatch.create({ data: {
      requestId, environment: "demo", baseCnpj, origin: "RFB_DEBITOS", sha256: sha("antes"), version: 1,
      schemaVersion: "1", generatedAt: new Date("2026-11-30T12:00:00Z"), recordCount: 0,
    } });
    await claimed(baseCnpj, "worker-1");
    assertCode(await promote(batchBody({ requestId, baseCnpj, sha256: sha("depois") }), { jobId: job.id, owner: "worker-1", version: 1 }),
      409, "REQUEST_HAS_BATCH");
    const stored = await row(job.id);
    assert.equal(stored.state, "RUNNING");
    assert.equal(stored.version, 1);
    assert.equal(stored.result, null);
    assert.equal(await countBatches(baseCnpj), 1);
  });

  test("lease de job de outra solicitação, escopo ou kind = 409 SCOPE_MISMATCH sem gravar", async () => {
    const baseCnpj = freshRoot();
    const { job } = await feedJob(baseCnpj);
    const otherRequest = await syncRequest({ baseCnpj });
    await claimed(baseCnpj, "worker-1");
    assertCode(await promote(batchBody({ requestId: otherRequest, baseCnpj, sha256: sha("sm") }), { jobId: job.id, owner: "worker-1", version: 1 }),
      409, "SCOPE_MISMATCH");

    const sapRoot = freshRoot();
    const sapJob = await newJob({ baseCnpj: sapRoot, kind: "SAP_IMPORT" });
    await claimed(sapRoot, "worker-2");
    const sapRequest = await syncRequest({ baseCnpj: sapRoot });
    assertCode(await promote(batchBody({ requestId: sapRequest, baseCnpj: sapRoot, sha256: sha("sm2") }), { jobId: sapJob.id, owner: "worker-2", version: 1 }),
      409, "SCOPE_MISMATCH");
    assert.equal(await countBatches(baseCnpj) + await countBatches(sapRoot), 0);
    assert.equal((await row(job.id)).state, "RUNNING");
  });
});

describe("constraints do banco", () => {
  const insert = (client, overrides) => {
    const values = {
      kind: "SYNC_FEED", state: "QUEUED", leaseOwner: null, leaseUntil: null, attempts: 0, maxAttempts: 5, errorCode: null,
      finishedAt: null, payloadHash: sha("check"), ...overrides,
    };
    return client.query(
      `INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload", "state",
         "attempts", "maxAttempts", "leaseOwner", "leaseUntil", "errorCode", "finishedAt", "updatedAt")
       VALUES ($1, $2, 'demo', '00799999', $3, $4, '{}'::jsonb, $5, $6, $7, $8, $9::timestamptz, $10, $11::timestamptz, now())`,
      [randomUUID(), values.kind, randomUUID(), values.payloadHash, values.state, values.attempts, values.maxAttempts,
        values.leaseOwner, values.leaseUntil, values.errorCode, values.finishedAt],
    );
  };

  test("CHECK rejeita estado, kind, lease, tentativas, erro e hash inválidos por INSERT direto", async () => {
    await withClient(pg, url, async (client) => {
      await insert(client, {});
      for (const overrides of [
        { state: "PAUSED" }, { kind: "OUTRO" }, { state: "RUNNING" }, { state: "RUNNING", leaseOwner: "w" },
        { state: "QUEUED", leaseOwner: "w", leaseUntil: "2026-12-04T00:00:00Z" }, { attempts: 6 }, { attempts: -1 },
        { errorCode: "com texto livre" }, { state: "FAILED", finishedAt: "2026-12-04T00:00:00Z" },
        { state: "SUCCEEDED" }, { payloadHash: "AB".repeat(32) },
      ]) {
        await assert.rejects(insert(client, overrides), (error) => error.code === "23514", JSON.stringify(overrides));
      }
    });
  });

  test("UNIQUE de idempotência e de syncRequestId no banco", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj });
    const job = await newJob({ baseCnpj, syncRequestId: requestId });
    const direct = (client, idempotencyKey, syncRequestId) => client.query(
      `INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload", "syncRequestId",
         "updatedAt") VALUES ($1, 'SYNC_FEED', 'demo', $2, $3, $4, '{}'::jsonb, $5, now())`,
      [randomUUID(), baseCnpj, idempotencyKey, sha("unique"), syncRequestId],
    );
    await withClient(pg, url, async (client) => {
      const { rows } = await client.query(`SELECT "idempotencyKey" FROM "Job" WHERE "id" = $1`, [job.id]);
      await assert.rejects(direct(client, "outra-chave", requestId), (error) => error.code === "23505");
      await assert.rejects(direct(client, rows[0].idempotencyKey, null), (error) => error.code === "23505");
    });
  });
});
