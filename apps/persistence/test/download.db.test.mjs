// SPEC 02B · AT-05/AT-06 · conclusão acorda o job, outcomes, prazo de 48 h e lease obrigatório na
// promoção de SYNC_FEED. PostgreSQL real (CBS_TEST_DATABASE_URL), migrations aplicadas pelo Prisma. Somente dados
// sintéticos. Prazo e lease são simulados no banco, sem sleep.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, batchBody, claim, createDatabase, createSync, expireLease, makeDue, prismaCli, server, sha, syncBody,
  syncOp, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_download");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

function fresh() {
  seq += 1;
  return { baseCnpj: `DL${String(seq).padStart(6, "0")}`, credentialRef: `cred-download-${seq}`, idempotencyKey: `chave-dl-${seq}` };
}

async function db(sql, params = []) {
  return withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
}

async function claimed(baseCnpj, workerId = "worker-sintetico-1") {
  const response = await claim(app, { workerId, kinds: ["SYNC_FEED"], environment: "demo", baseCnpj });
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  return { leaseOwner: job.leaseOwner, version: job.version, jobId: job.id, checkpoint: job.checkpoint };
}

const transition = (jobId, lease, outcome, fields = {}) => syncOp(app, jobId, "transition", {
  leaseOwner: lease.leaseOwner, version: lease.version, outcome, ...fields,
});

const view = (jobId, baseCnpj) => app.inject({
  method: "GET", url: `/internal/v1/syncs/${jobId}?environment=demo&baseCnpj=${baseCnpj}`, headers: AUTH,
});

const syncRow = async (requestId) => (await db(
  `SELECT "state", "ticket", "errorCode", "concludedAt", "nextAttemptAt",
     extract(epoch from ("nextAttemptAt" - now()))::float8 AS "nextIn"
   FROM "SyncRequest" WHERE "id" = $1`, [requestId]))[0];

const jobRow = async (jobId) => (await db(
  `SELECT "state", "version", "attempts", "leaseOwner", "step", "checkpoint", "errorCode", "retryable", "result",
     "finishedAt", extract(epoch from ("nextAttemptAt" - now()))::float8 AS "nextIn"
   FROM "Job" WHERE "id" = $1`, [jobId]))[0];

const promote = (body, lease) => app.inject({
  method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
  payload: lease === undefined ? body : { ...body, lease },
});

function assertCode(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.json().code, code);
}

/** Solicitação em CONCLUIDA (pelo fluxo real da 02A) e o job reclamado de novo para o download. */
async function concluded(scope = fresh()) {
  const created = await createSync(app, syncBody(scope));
  assert.equal(created.statusCode, 201, created.body);
  const sync = created.json();
  let lease = await claimed(scope.baseCnpj);
  assert.equal((await syncOp(app, sync.jobId, "open-intent", {
    leaseOwner: lease.leaseOwner, version: lease.version,
  })).statusCode, 200);
  const opened = await transition(sync.jobId, lease, "OPENED", { ticket: `tq-${scope.baseCnpj}`, etaSeconds: -1, delaySeconds: 30 });
  assert.equal(opened.statusCode, 200, opened.body);
  await makeDue(pg, url, sync.jobId);
  lease = await claimed(scope.baseCnpj, "worker-sintetico-2");
  const done = await transition(sync.jobId, lease, "SITUACAO_CONCLUIDA");
  assert.equal(done.statusCode, 200, done.body);
  return { ...sync, ...scope, conclusion: done.json() };
}

async function downloading(scope) {
  const sync = await concluded(scope);
  return { ...sync, lease: await claimed(sync.baseCnpj, "worker-download") };
}

function feedBatch(sync, seed, overrides = {}) {
  return batchBody({
    requestId: sync.requestId, baseCnpj: sync.baseCnpj, origin: "RFB_DEBITOS", sha256: sha(seed),
    schemaVersion: "sint1.0123456789ab", rawRef: `rfb/demo/${sync.baseCnpj}/debitos/${sha(seed)}.json`, rawBytes: 321,
    ...overrides,
  });
}

const promotionLease = (sync) => ({ jobId: sync.jobId, owner: sync.lease.leaseOwner, version: sync.lease.version });

describe("D3/D4 conclusão acorda o job e grava concludedAt", () => {
  test("SITUACAO_CONCLUIDA: job elegível já (0 s), step AGUARDA_DOWNLOAD, concludedAt e visão com o tempo decorrido", async () => {
    const sync = await concluded();
    const job = await jobRow(sync.jobId);
    assert.equal(job.state, "QUEUED");
    assert.equal(job.step, "AGUARDA_DOWNLOAD");
    assert.ok(job.nextIn <= 0.5, `deveria ficar elegível imediatamente: ${job.nextIn}`);
    const row = await syncRow(sync.requestId);
    assert.equal(row.state, "CONCLUIDA");
    assert.ok(row.concludedAt instanceof Date);
    assert.equal(sync.conclusion.concludedAt, row.concludedAt.toISOString());
    assert.ok(sync.conclusion.downloadElapsedSeconds >= 0 && sync.conclusion.downloadElapsedSeconds < 60);
    const again = await claimed(sync.baseCnpj, "worker-download");
    assert.equal(again.jobId, sync.jobId, "o job concluído é reclamado sem esperar 47 h");
  });

  test("CHECK: CONCLUIDA exige concludedAt", async () => {
    const sync = await concluded();
    await assert.rejects(
      db(`UPDATE "SyncRequest" SET "concludedAt" = NULL WHERE "id" = $1`, [sync.requestId]),
      (error) => error.code === "23514" && error.constraint === "SyncRequest_concluded_check",
    );
  });
});

describe("D4 outcomes de download (origem CONCLUIDA)", () => {
  test("DOWNLOAD_RETRY: atraso 60..900 s, não consome tentativa, acumula downloadTries preservando polls", async () => {
    const sync = await downloading();
    const before = await jobRow(sync.jobId);
    const first = await transition(sync.jobId, sync.lease, "DOWNLOAD_RETRY", { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 1 });
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual([first.json().state, first.json().errorCode], ["CONCLUIDA", "ARQUIVO_TRUNCADO"]);
    let job = await jobRow(sync.jobId);
    assert.deepEqual([job.state, job.step, job.leaseOwner], ["QUEUED", "AGUARDA_DOWNLOAD", null]);
    assert.ok(job.nextIn > 58 && job.nextIn <= 60.5, `atraso mínimo 60 s: ${job.nextIn}`);
    assert.equal(job.attempts, before.attempts - 1, "reagendamento planejado não consome tentativa");
    // DOWNLOAD_RETRY (fora a espera de host) também conta falha seguida (limite de 4).
    assert.deepEqual(job.checkpoint, { polls: 0, falhas: 1, downloadTries: 1 });
    assert.equal(job.errorCode, "ARQUIVO_TRUNCADO");

    await makeDue(pg, url, sync.jobId);
    const lease = await claimed(sync.baseCnpj, "worker-download-2");
    const second = await transition(sync.jobId, lease, "DOWNLOAD_RETRY", { errorCode: "RFB_LINK_INDISPONIVEL", delaySeconds: 86400 });
    assert.equal(second.statusCode, 200, second.body);
    job = await jobRow(sync.jobId);
    assert.ok(job.nextIn > 898 && job.nextIn <= 900.5, `atraso máximo 900 s: ${job.nextIn}`);
    assert.deepEqual(job.checkpoint, { polls: 0, falhas: 2, downloadTries: 2 });
    assert.equal((await syncRow(sync.requestId)).state, "CONCLUIDA");
  });

  test("DOWNLOAD_REJECTED: job FAILED não retryable e a solicitação continua CONCLUIDA com o código", async () => {
    const sync = await downloading();
    const response = await transition(sync.jobId, sync.lease, "DOWNLOAD_REJECTED", { errorCode: "ARQUIVO_ESCOPO_DIVERGENTE" });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual([response.json().state, response.json().errorCode], ["CONCLUIDA", "ARQUIVO_ESCOPO_DIVERGENTE"]);
    const job = await jobRow(sync.jobId);
    assert.deepEqual([job.state, job.errorCode, job.retryable], ["FAILED", "ARQUIVO_ESCOPO_DIVERGENTE", false]);
    assert.ok(job.finishedAt);
    await makeDue(pg, url, sync.jobId);
    assert.equal((await claim(app, { workerId: "w", kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: sync.baseCnpj })).statusCode, 204);
  });

  test("02H · recusa de schema com schemaVersion grava um drift de INGESTAO no mesmo commit; outro código recusa o campo", async () => {
    const wrong = await downloading();
    assertCode(await transition(wrong.jobId, wrong.lease, "DOWNLOAD_REJECTED", {
      errorCode: "ARQUIVO_ESCOPO_DIVERGENTE", schemaVersion: "rfb-1.0.0.29bcfeed8a68",
    }), 400, "INVALID");
    assert.equal((await jobRow(wrong.jobId)).state, "RUNNING", "400 sem transição");

    const legacy = await downloading();
    const old = await transition(legacy.jobId, legacy.lease, "DOWNLOAD_REJECTED", {
      errorCode: "ARQUIVO_SCHEMA_INCOMPATIVEL", rejectionPath: "/apuracao/0/debitos/3/origem", rejectedSha256: sha("bruto-legado"),
    });
    assert.equal(old.statusCode, 200, old.body);
    assert.equal((await db(`SELECT count(*)::int AS n FROM "RfbSchemaDrift" WHERE "requestId" = $1`, [legacy.requestId]))[0].n, 0,
      "sem schemaVersion (worker anterior) nada de drift");

    const sync = await downloading();
    const response = await transition(sync.jobId, sync.lease, "DOWNLOAD_REJECTED", {
      errorCode: "ARQUIVO_SCHEMA_INCOMPATIVEL", rejectionPath: "/apuracao/0/debitos/3/documento",
      rejectedSha256: sha("bruto-02h"), schemaVersion: "rfb-1.0.0.29bcfeed8a68",
    });
    assert.equal(response.statusCode, 200, response.body);
    const drifts = await db(`SELECT "environment", "baseCnpj", "feed"::text, "etapa", "codigo", "caminho", "schemaVersion",
      "sha256", "batchId" FROM "RfbSchemaDrift" WHERE "requestId" = $1`, [sync.requestId]);
    assert.deepEqual(drifts, [{
      environment: "demo", baseCnpj: sync.baseCnpj, feed: "DEBITOS", etapa: "INGESTAO", codigo: "ARQUIVO_SCHEMA_INCOMPATIVEL",
      caminho: "/apuracao/0/debitos/3/documento", schemaVersion: "rfb-1.0.0.29bcfeed8a68", sha256: sha("bruto-02h"),
      batchId: null,
    }]);
    assert.deepEqual([(await jobRow(sync.jobId)).state, (await syncRow(sync.requestId)).errorCode],
      ["FAILED", "ARQUIVO_SCHEMA_INCOMPATIVEL"]);
    // A mesma identidade (etapa, solicitação, bruto, versão, código) nunca se repete.
    await assert.rejects(db(`INSERT INTO "RfbSchemaDrift" ("id", "environment", "baseCnpj", "feed", "etapa", "codigo",
      "schemaVersion", "sha256", "requestId") SELECT gen_random_uuid(), "environment", "baseCnpj", "feed", "etapa",
      "codigo", "schemaVersion", "sha256", "requestId" FROM "RfbSchemaDrift" WHERE "requestId" = $1`, [sync.requestId]),
    (error) => error.code === "23505");
  });

  test("N8 DOWNLOAD_EXPIRED por prazo só depois de 48 h (guarda no banco); EXPIRADA remota a qualquer momento", async () => {
    const sync = await downloading();
    assertCode(await transition(sync.jobId, sync.lease, "DOWNLOAD_EXPIRED", { errorCode: "RFB_DOWNLOAD_PRAZO_EXCEDIDO" }),
      409, "TRANSITION_NOT_ALLOWED");
    assert.equal((await syncRow(sync.requestId)).state, "CONCLUIDA");
    assert.equal((await jobRow(sync.jobId)).state, "RUNNING");
    await db(`UPDATE "SyncRequest" SET "concludedAt" = now() - interval '49 hours' WHERE "id" = $1`, [sync.requestId]);
    // Depois do prazo, novo DOWNLOAD_RETRY também é recusado: o limite é o prazo, não maxAttempts.
    assertCode(await transition(sync.jobId, sync.lease, "DOWNLOAD_RETRY", { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 }),
      409, "TRANSITION_NOT_ALLOWED");
    const expired = await transition(sync.jobId, sync.lease, "DOWNLOAD_EXPIRED", { errorCode: "RFB_DOWNLOAD_PRAZO_EXCEDIDO" });
    assert.equal(expired.statusCode, 200, expired.body);
    assert.deepEqual([expired.json().state, expired.json().errorCode], ["EXPIRADA", "RFB_DOWNLOAD_PRAZO_EXCEDIDO"]);
    assert.ok(expired.json().downloadElapsedSeconds >= 49 * 3600);
    const job = await jobRow(sync.jobId);
    assert.deepEqual([job.state, job.errorCode, job.retryable], ["FAILED", "RFB_DOWNLOAD_PRAZO_EXCEDIDO", false]);

    const remote = await downloading();
    const response = await transition(remote.jobId, remote.lease, "DOWNLOAD_EXPIRED", { errorCode: "RFB_SITUACAO_EXPIRADA" });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual([response.json().state, response.json().errorCode], ["EXPIRADA", "RFB_SITUACAO_EXPIRADA"]);
  });

  test("DOWNLOAD_EXPIRED com código fora do par permitido = 400 INVALID", async () => {
    const sync = await downloading();
    const response = await transition(sync.jobId, sync.lease, "DOWNLOAD_EXPIRED", { errorCode: "ARQUIVO_TRUNCADO" });
    assert.equal(response.statusCode, 400, response.body);
    assert.equal((await syncRow(sync.requestId)).state, "CONCLUIDA");
  });

  test("outcomes de download fora de CONCLUIDA = 409 TRANSITION_NOT_ALLOWED", async () => {
    const scope = fresh();
    const created = (await createSync(app, syncBody(scope))).json();
    const lease = await claimed(scope.baseCnpj);
    for (const [outcome, fields] of [
      ["DOWNLOAD_RETRY", { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 }],
      ["DOWNLOAD_REJECTED", { errorCode: "DESTINO_INVALIDO" }],
      ["DOWNLOAD_EXPIRED", { errorCode: "RFB_SITUACAO_EXPIRADA" }],
    ]) {
      assertCode(await transition(created.jobId, lease, outcome, fields), 409, "TRANSITION_NOT_ALLOWED");
    }
    assert.equal((await syncRow(created.requestId)).state, "SOLICITADA");
  });
});

describe("D2/N10 lease obrigatório na promoção de SYNC_FEED", () => {
  test("sem lease com Job = 409 LEASE_REQUIRED sem gravar; com lease = 201 e job SUCCEEDED; replay sem lease = 409", async () => {
    const sync = await downloading();
    await transition(sync.jobId, sync.lease, "DOWNLOAD_RETRY", { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 });
    await makeDue(pg, url, sync.jobId);
    sync.lease = await claimed(sync.baseCnpj, "worker-download-3");
    const body = feedBatch(sync, `n10-${sync.baseCnpj}`);

    assertCode(await promote(body), 409, "LEASE_REQUIRED");
    assert.equal(await prisma.sourceBatch.count({ where: { baseCnpj: sync.baseCnpj } }), 0);

    const promoted = await promote(body, promotionLease(sync));
    assert.equal(promoted.statusCode, 201, promoted.body);
    assert.equal(promoted.json().version, 1);
    const job = await jobRow(sync.jobId);
    assert.equal(job.state, "SUCCEEDED");
    assert.deepEqual(job.result, { batchId: promoted.json().id });
    const row = await syncRow(sync.requestId);
    assert.equal(row.state, "CONCLUIDA", "promovido = Job SUCCEEDED + result.batchId; a solicitação continua CONCLUIDA");
    assert.equal(row.errorCode, null, "a promoção limpa o código de erro da tentativa anterior");
    assert.equal(row.nextAttemptAt, null);
    const stored = await prisma.sourceBatch.findUnique({ where: { id: promoted.json().id } });
    assert.equal(stored.rawRef, body.rawRef);
    assert.equal(stored.schemaVersion, "sint1.0123456789ab");

    assertCode(await promote(body), 409, "LEASE_REQUIRED");
    const replay = await promote(body, promotionLease(sync));
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().created, false);
    assert.equal(await prisma.sourceBatch.count({ where: { baseCnpj: sync.baseCnpj } }), 1);
  });

  test("lease perdido ou versão antiga = 409 LEASE_LOST sem gravar nem mudar o job", async () => {
    const sync = await downloading();
    const stale = promotionLease(sync);
    await expireLease(pg, url, sync.jobId);
    assertCode(await promote(feedBatch(sync, `perdido-${sync.baseCnpj}`), stale), 409, "LEASE_LOST");
    const successor = await claimed(sync.baseCnpj, "worker-sucessor");
    assertCode(await promote(feedBatch(sync, `antigo-${sync.baseCnpj}`), stale), 409, "LEASE_LOST");
    assert.equal(await prisma.sourceBatch.count({ where: { baseCnpj: sync.baseCnpj } }), 0);
    const job = await jobRow(sync.jobId);
    assert.deepEqual([job.state, job.leaseOwner, job.version], ["RUNNING", "worker-sucessor", successor.version]);
  });

  test("regressão 01A: solicitação sem Job continua aceita sem lease", async () => {
    const baseCnpj = `DL9${String((seq += 1)).padStart(5, "0")}`;
    const request = await prisma.syncRequest.create({
      data: { environment: "demo", baseCnpj, feed: "DEBITOS", credentialRef: "cred-demo", idempotencyKey: randomUUID(), state: "PENDING" },
      select: { id: true },
    });
    const response = await promote(batchBody({ requestId: request.id, baseCnpj, sha256: sha(`sem-job-${baseCnpj}`) }));
    assert.equal(response.statusCode, 201, response.body);
  });
});
