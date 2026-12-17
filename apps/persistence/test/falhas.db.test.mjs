// Limite de 4 falhas seguidas por consulta à Receita (SYNC_FEED) contra PostgreSQL real (CBS_TEST_DATABASE_URL).
// Contador em Job.checkpoint.falhas: conta /fail retentável, lease vencido retomado, DOWNLOAD_RETRY (exceto espera de
// host), RATE_LIMITED e POLLED com HTTP 429; zera em OPENED, POLLED sem 429 e SITUACAO_CONCLUIDA; adiarAte (espera do
// orçamento de token) não conta. Somente dados sintéticos; lease e prazos simulados no banco, sem sleep.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, claim, createDatabase, createSync, enqueue, expireLease, jobBody, jobOp, makeDue, prismaCli, server,
  syncBody, syncOp, withClient,
} from "./helpers.mjs";

const TZ = "America/Sao_Paulo";
let url;
let prisma;
let app;
let appLimit1;
let appLimit4;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_falhas");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
  appLimit1 = server(prisma, { quota: { timezone: TZ, dailyLimit: 1 } });
  appLimit4 = server(prisma, { quota: { timezone: TZ, dailyLimit: 4 } });
});

after(async () => {
  await app?.close();
  await appLimit1?.close();
  await appLimit4?.close();
  await prisma?.$disconnect();
});

function fresh() {
  seq += 1;
  return { baseCnpj: `SF${String(seq).padStart(6, "0")}`, credentialRef: `cred-falhas-${seq}`, idempotencyKey: `chave-f-${seq}` };
}

async function db(sql, params = []) {
  return withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
}

async function created(scope, target = app) {
  const response = await createSync(target, syncBody(scope));
  assert.equal(response.statusCode, 201, response.body);
  return response.json();
}

/** Reclama o job do escopo (exige 200) e devolve o lease. */
async function claimed(baseCnpj, workerId = "worker-falhas-1") {
  const response = await claim(app, { workerId, kinds: ["SYNC_FEED"], environment: "demo", baseCnpj });
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  return { leaseOwner: job.leaseOwner, version: job.version };
}

const transition = (jobId, lease, outcome, fields = {}) => syncOp(app, jobId, "transition", {
  leaseOwner: lease.leaseOwner, version: lease.version, outcome, ...fields,
});
const fail = (jobId, lease, fields = {}) => jobOp(app, jobId, "fail", {
  ...lease, errorCode: "RFB_TOKEN_INDISPONIVEL", retryable: true, ...fields,
});

const jobRow = async (jobId) => (await db(
  `SELECT "state", "attempts", "checkpoint", "errorCode", "retryable",
     extract(epoch from ("nextAttemptAt" - now()))::float8 AS "nextIn"
   FROM "Job" WHERE "id" = $1`, [jobId]))[0];
const syncRow = async (requestId) => (await db(
  `SELECT "state", "errorCode", "nextAttemptAt" FROM "SyncRequest" WHERE "id" = $1`, [requestId]))[0];
const reservations = (credentialRef) => db(
  `SELECT "outcome" FROM "QuotaReservation" WHERE "credentialRef" = $1 ORDER BY "slot"`, [credentialRef]);
const falhas = (job) => job.checkpoint?.falhas ?? 0;

async function failOk(sync, scope, fields) {
  await makeDue(pg, url, sync.jobId);
  const lease = await claimed(scope.baseCnpj);
  const response = await fail(sync.jobId, lease, fields);
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

/** Solicitação em PENDENTE (OPENED) e job de volta à fila. */
async function pending(scope = fresh()) {
  const sync = await created(scope);
  const lease = await claimed(scope.baseCnpj);
  assert.equal((await syncOp(app, sync.jobId, "open-intent", lease)).statusCode, 200);
  const opened = await transition(sync.jobId, lease, "OPENED", { ticket: `tq-${scope.baseCnpj}`, etaSeconds: -1, delaySeconds: 30 });
  assert.equal(opened.statusCode, 200, opened.body);
  return { ...sync, scope };
}

async function step(sync, outcome, fields) {
  await makeDue(pg, url, sync.jobId);
  const lease = await claimed(sync.scope.baseCnpj);
  const response = await transition(sync.jobId, lease, outcome, fields);
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

describe("limite de 4 falhas seguidas (/fail retentável)", () => {
  test("3ª falha ainda QUEUED; 4ª encerra job e solicitação (ERRO) e não bloqueia nova solicitação", async () => {
    const scope = fresh();
    const sync = await created(scope, appLimit1);
    for (let i = 1; i <= 3; i += 1) {
      const job = await failOk(sync, scope);
      assert.equal(job.state, "QUEUED", `falha ${i}`);
      assert.equal(falhas(await jobRow(sync.jobId)), i);
    }
    assert.equal((await syncRow(sync.requestId)).state, "SOLICITADA");
    const last = await failOk(sync, scope);
    assert.equal(last.state, "FAILED");
    assert.equal(last.errorCode, "RFB_TOKEN_INDISPONIVEL", "Job.errorCode mantém a causa");
    const request = await syncRow(sync.requestId);
    assert.equal(request.state, "ERRO");
    assert.equal(request.errorCode, "RFB_TENTATIVAS_ESGOTADAS");
    assert.equal(request.nextAttemptAt, null);
    // Limite diário 1: a solicitação encerrada não conta mais como pendente.
    const next = await createSync(appLimit1, syncBody({ ...scope, idempotencyKey: `${scope.idempotencyKey}-b` }));
    assert.equal(next.statusCode, 201, next.body);
  });

  test("falha não retentável de SYNC_FEED encerra a solicitação com o próprio código", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const job = await failOk(sync, scope, { errorCode: "PAYLOAD_INVALIDO", retryable: false });
    assert.equal(job.state, "FAILED");
    const request = await syncRow(sync.requestId);
    assert.equal(request.state, "ERRO");
    assert.equal(request.errorCode, "PAYLOAD_INVALIDO");
  });

  test("3 falhas + POLLED sem 429 + 3 falhas: continua viva", async () => {
    const sync = await pending();
    for (let i = 0; i < 3; i += 1) await failOk(sync, sync.scope, { errorCode: "RFB_INDISPONIVEL" });
    assert.equal(falhas(await jobRow(sync.jobId)), 3);
    await step(sync, "POLLED", { situacao: "EM_PROCESSAMENTO", delaySeconds: 30, httpStatus: 200 });
    const zeroed = await jobRow(sync.jobId);
    assert.equal(falhas(zeroed), 0);
    assert.equal(zeroed.checkpoint.polls, 1, "o contador de polls continua");
    for (let i = 0; i < 3; i += 1) await failOk(sync, sync.scope, { errorCode: "RFB_INDISPONIVEL" });
    const job = await jobRow(sync.jobId);
    assert.equal(job.state, "QUEUED");
    assert.equal(falhas(job), 3);
    assert.equal((await syncRow(sync.requestId)).state, "EM_PROCESSAMENTO");
  });

  test("job legado (attempts=5, sem falhas no checkpoint) continua e começa a contar do zero", async () => {
    const scope = fresh();
    const sync = await created(scope);
    await db(`UPDATE "Job" SET "attempts" = 5, "checkpoint" = NULL WHERE "id" = $1`, [sync.jobId]);
    const job = await failOk(sync, scope);
    assert.equal(job.state, "QUEUED");
    assert.equal(falhas(await jobRow(sync.jobId)), 1);
  });
});

describe("transições que contam ou zeram", () => {
  test("muitos POLLED normais não encerram; 4 POLLED com HTTP 429 encerram", async () => {
    const sync = await pending();
    for (let i = 0; i < 10; i += 1) await step(sync, "POLLED", { situacao: "PENDENTE", delaySeconds: 30 });
    assert.equal((await jobRow(sync.jobId)).state, "QUEUED");
    const limited = { situacao: "PENDENTE", delaySeconds: 300, httpStatus: 429 };
    for (let i = 0; i < 3; i += 1) await step(sync, "POLLED", limited);
    assert.equal(falhas(await jobRow(sync.jobId)), 3);
    const last = await step(sync, "POLLED", limited);
    assert.equal(last.job.state, "FAILED");
    assert.equal(last.job.errorCode, "RFB_LIMITE_REQUISICOES");
    assert.equal(last.state, "ERRO");
    assert.equal(last.errorCode, "RFB_TENTATIVAS_ESGOTADAS");
    assert.equal(last.nextAttemptAt, null);
  });

  test("4 DOWNLOAD_RETRY encerram (CONCLUIDA mantém estado e ganha o código); espera de host não conta", async () => {
    const sync = await pending();
    await step(sync, "SITUACAO_CONCLUIDA", {});
    const host = { errorCode: "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO", delaySeconds: 900, downloadHost: "objetos.exemplo.test" };
    for (let i = 0; i < 6; i += 1) await step(sync, "DOWNLOAD_RETRY", host);
    assert.equal((await jobRow(sync.jobId)).state, "QUEUED");
    assert.equal(falhas(await jobRow(sync.jobId)), 0);
    for (let i = 0; i < 3; i += 1) await step(sync, "DOWNLOAD_RETRY", { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 });
    const last = await step(sync, "DOWNLOAD_RETRY", { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 });
    assert.equal(last.job.state, "FAILED");
    assert.equal(last.job.errorCode, "ARQUIVO_TRUNCADO");
    assert.equal(last.state, "CONCLUIDA");
    assert.equal(last.errorCode, "RFB_TENTATIVAS_ESGOTADAS");
    assert.equal(last.nextAttemptAt, null);
  });

  test("4 RATE_LIMITED encerram: COTA_ESGOTADA → ERRO e reservas REJECTED", async () => {
    const scope = fresh();
    const sync = await created(scope, appLimit4);
    let view;
    for (let i = 0; i < 4; i += 1) {
      await db(`UPDATE "QuotaReservation" SET "suspendedUntil" = now() - interval '1 second' WHERE "credentialRef" = $1`,
        [scope.credentialRef]);
      await makeDue(pg, url, sync.jobId);
      const lease = await claimed(scope.baseCnpj);
      const intent = await syncOp(appLimit4, sync.jobId, "open-intent", lease);
      assert.equal(intent.statusCode, 200, intent.body);
      const response = await transition(sync.jobId, lease, "RATE_LIMITED", { retryAfterSeconds: 60, httpStatus: 429 });
      assert.equal(response.statusCode, 200, response.body);
      view = response.json();
      if (i < 3) assert.equal(view.state, "COTA_ESGOTADA");
    }
    assert.equal(view.job.state, "FAILED");
    assert.equal(view.job.errorCode, "RFB_LIMITE_REQUISICOES");
    assert.equal(view.state, "ERRO");
    assert.equal(view.errorCode, "RFB_TENTATIVAS_ESGOTADAS");
    assert.deepEqual((await reservations(scope.credentialRef)).map((r) => r.outcome), ["REJECTED", "REJECTED", "REJECTED", "REJECTED"]);
  });
});

describe("lease vencido e espera de orçamento", () => {
  test("4 leases vencidos abandonam: ABRINDO → ABERTURA_INCERTA e reserva UNCERTAIN", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const lease = await claimed(scope.baseCnpj);
    assert.equal((await syncOp(app, sync.jobId, "open-intent", lease)).statusCode, 200);
    for (let i = 1; i <= 3; i += 1) {
      await expireLease(pg, url, sync.jobId);
      await claimed(scope.baseCnpj);
      assert.equal(falhas(await jobRow(sync.jobId)), i);
    }
    await expireLease(pg, url, sync.jobId);
    const none = await claim(app, { workerId: "worker-falhas-1", kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: scope.baseCnpj });
    assert.equal(none.statusCode, 204, none.body);
    const job = await jobRow(sync.jobId);
    assert.equal(job.state, "FAILED");
    assert.equal(job.errorCode, "JOB_ABANDONED");
    const request = await syncRow(sync.requestId);
    assert.equal(request.state, "ABERTURA_INCERTA");
    assert.equal(request.errorCode, "ABERTURA_INCERTA");
    assert.deepEqual((await reservations(scope.credentialRef)).map((r) => r.outcome), ["UNCERTAIN"]);
  });

  test("adiarAte devolve à fila sem contar falha nem tentativa", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const lease = await claimed(scope.baseCnpj);
    const later = new Date(Date.now() + 10 * 60_000).toISOString();
    const response = await fail(sync.jobId, lease, { errorCode: "RFB_TOKEN_COTA_ESGOTADA", adiarAte: later });
    assert.equal(response.statusCode, 200, response.body);
    const job = await jobRow(sync.jobId);
    assert.equal(job.state, "QUEUED");
    assert.equal(job.attempts, 0);
    assert.equal(falhas(job), 0);
    assert.ok(Math.abs(job.nextIn - 600) < 10, String(job.nextIn));
    // Horário no passado: mínimo de 30 s.
    await makeDue(pg, url, sync.jobId);
    const again = await claimed(scope.baseCnpj);
    const past = await fail(sync.jobId, again, { errorCode: "RFB_TOKEN_COTA_ESGOTADA", adiarAte: "2026-01-01T00:00:00Z" });
    assert.equal(past.statusCode, 200, past.body);
    assert.ok(Math.abs((await jobRow(sync.jobId)).nextIn - 30) < 5);
    assert.equal((await syncRow(sync.requestId)).state, "SOLICITADA");
  });

  test("adiarAte fora de SYNC_FEED retentável = 400 INVALID sem mudar o job", async () => {
    const queued = await enqueue(app, jobBody({ kind: "SAP_IMPORT", idempotencyKey: `sap-falhas-${(seq += 1)}`, baseCnpj: "SF999999" }));
    assert.equal(queued.statusCode, 201, queued.body);
    const response = await claim(app, { workerId: "worker-falhas-1", kinds: ["SAP_IMPORT"], environment: "demo", baseCnpj: "SF999999" });
    const job = response.json();
    const lease = { leaseOwner: job.leaseOwner, version: job.version };
    const later = new Date(Date.now() + 60_000).toISOString();
    const refused = await fail(job.id, lease, { adiarAte: later });
    assert.equal(refused.statusCode, 400, refused.body);
    assert.equal((await jobRow(job.id)).state, "RUNNING");
    const scope = fresh();
    const sync = await created(scope);
    const syncLease = await claimed(scope.baseCnpj);
    const notRetryable = await fail(sync.jobId, syncLease, { retryable: false, adiarAte: later });
    assert.equal(notRetryable.statusCode, 400, notRetryable.body);
  });
});

describe("RFB_TOKEN_COTA_ENCERRADA (LOCAL_REJECTED com liberaEm)", () => {
  test("encerra sem reserva e expõe o horário de liberação na visão e na lista", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const lease = await claimed(scope.baseCnpj);
    const liberaEm = new Date(Date.now() + 45 * 60_000);
    liberaEm.setMilliseconds(0);
    const response = await transition(sync.jobId, lease, "LOCAL_REJECTED", {
      errorCode: "RFB_TOKEN_COTA_ENCERRADA", liberaEm: liberaEm.toISOString(),
    });
    assert.equal(response.statusCode, 200, response.body);
    const view = response.json();
    assert.equal(view.state, "ERRO");
    assert.equal(view.errorCode, "RFB_TOKEN_COTA_ENCERRADA");
    assert.equal(view.job.state, "FAILED");
    assert.equal(new Date(view.nextAttemptAt).getTime(), liberaEm.getTime());
    assert.deepEqual(await reservations(scope.credentialRef), []);
    const list = await app.inject({
      method: "GET", url: `/internal/v1/syncs?environment=demo&baseCnpj=${scope.baseCnpj}`, headers: AUTH,
    });
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(new Date(list.json().items[0].nextAttemptAt).getTime(), liberaEm.getTime());
  });

  test("liberaEm só com RFB_TOKEN_COTA_ENCERRADA; código fora da lista = 400", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const lease = await claimed(scope.baseCnpj);
    const liberaEm = new Date(Date.now() + 60_000).toISOString();
    const other = await transition(sync.jobId, lease, "LOCAL_REJECTED", { errorCode: "CONFIRMACAO_EXPIRADA", liberaEm });
    assert.equal(other.statusCode, 400, other.body);
    const wrongOutcome = await transition(sync.jobId, lease, "RATE_LIMITED", { retryAfterSeconds: 60, liberaEm });
    assert.equal(wrongOutcome.statusCode, 400, wrongOutcome.body);
    assert.equal((await syncRow(sync.requestId)).state, "SOLICITADA");
  });
});
