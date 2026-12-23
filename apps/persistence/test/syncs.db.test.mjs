// Sincronização com a Receita (SPEC 02A, ADR 006) contra PostgreSQL real (CBS_TEST_DATABASE_URL).
// Cobre AT-07 (cota): reserva atômica da última abertura, nenhuma repetição cega e estado acionável.
// Somente dados sintéticos. Lease, prazo e suspensão são simulados no banco, sem sleep.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, claim, createDatabase, createSync, expireLease, makeDue, prismaCli, server, syncBody, syncOp,
  withClient,
} from "./helpers.mjs";

const TZ = "America/Sao_Paulo";
const MARKER = "MARCADOR-SINTETICO-02A";
let url;
let prisma;
let app;
let appLimit1;
let appLimit4;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_syncs");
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

/** Raiz e credencial exclusivas por teste: buckets e claims de testes diferentes nunca se misturam. */
function fresh() {
  seq += 1;
  return { baseCnpj: `SD${String(seq).padStart(6, "0")}`, credentialRef: `cred-teste-${seq}`, idempotencyKey: `chave-${seq}` };
}

async function created(overrides, target = app) {
  const response = await createSync(target, syncBody(overrides));
  assert.equal(response.statusCode, 201, response.body);
  return response.json();
}

async function claimed(baseCnpj, workerId = "worker-sintetico-1") {
  const response = await claim(app, { workerId, kinds: ["SYNC_FEED"], environment: "demo", baseCnpj });
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  return { leaseOwner: job.leaseOwner, version: job.version };
}

const view = (jobId, baseCnpj, environment = "demo") => app.inject({
  method: "GET", url: `/internal/v1/syncs/${jobId}?environment=${environment}&baseCnpj=${baseCnpj}`, headers: AUTH,
});

const quota = (credentialRef, feed = "DEBITOS", target = app) => target.inject({
  method: "GET", url: `/internal/v1/quota?environment=demo&credentialRef=${credentialRef}&feed=${feed}`, headers: AUTH,
});

async function db(sql, params = []) {
  return withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
}

const syncRow = async (requestId) => (await db(
  `SELECT "state", "ticket", "etaSeconds", "errorCode", "remoteErrorCode", "remoteOpenedAt", "updatedAt",
     extract(epoch from ("nextAttemptAt" - now()))::float8 AS "nextIn"
   FROM "SyncRequest" WHERE "id" = $1`, [requestId]))[0];

const jobRow = async (jobId) => (await db(
  `SELECT "state", "version", "attempts", "maxAttempts", "leaseOwner", "leaseUntil", "step", "checkpoint", "errorCode",
     "retryable", "finishedAt", "payload", "idempotencyKey", "correlationId", "syncRequestId"::text AS "syncRequestId",
     "nextAttemptAt", extract(epoch from ("nextAttemptAt" - now()))::float8 AS "nextIn"
   FROM "Job" WHERE "id" = $1`, [jobId]))[0];

const reservations = (credentialRef) => db(
  `SELECT "requestId"::text AS "requestId", "slot", "outcome", "suspendedUntil", "resolvedAt", "quotaTz",
     to_char("bucketDate", 'YYYY-MM-DD') AS "bucketDate"
   FROM "QuotaReservation" WHERE "credentialRef" = $1 ORDER BY "slot", "reservedAt"`, [credentialRef]);

/** Início do próximo dia no fuso da cota (+60 s), calculado pelo próprio banco. */
const nextBucketStart = async () => (await db(
  `SELECT ((date_trunc('day', now() AT TIME ZONE $1) + interval '1 day') AT TIME ZONE $1) AS "at"`, [TZ]))[0].at;

const transition = (jobId, lease, outcome, fields = {}) => syncOp(app, jobId, "transition", {
  leaseOwner: lease.leaseOwner, version: lease.version, outcome, ...fields,
});

function assertCode(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.json().code, code);
  assert.ok(!response.body.includes(MARKER));
}

/** Solicitação já em ABRINDO (slot reservado), com o lease vigente do worker. */
async function opening(scope = fresh()) {
  const sync = await created(scope);
  const lease = await claimed(scope.baseCnpj);
  const intent = await syncOp(app, sync.jobId, "open-intent", lease);
  assert.equal(intent.statusCode, 200, intent.body);
  return { ...sync, ...scope, lease };
}

/** Solicitação em PENDENTE (tíquete aceito) com novo lease para polling. */
async function polling(scope = fresh(), ticket = `tq-${scope.baseCnpj}`) {
  const sync = await opening(scope);
  const opened = await transition(sync.jobId, sync.lease, "OPENED", { ticket, etaSeconds: -1, delaySeconds: 30 });
  assert.equal(opened.statusCode, 200, opened.body);
  await makeDue(pg, url, sync.jobId);
  return { ...sync, lease: await claimed(scope.baseCnpj, "worker-sintetico-2") };
}

describe("POST /internal/v1/syncs (criação)", () => {
  test("cria SyncRequest e Job SYNC_FEED na mesma transação; repetição reaproveita", async () => {
    const scope = fresh();
    const response = await app.inject({
      method: "POST", url: "/internal/v1/syncs", headers: { ...AUTH, "x-correlation-id": "corr-sintetico-02a" },
      payload: syncBody(scope),
    });
    assert.equal(response.statusCode, 201, response.body);
    const body = response.json();
    assert.deepEqual(Object.keys(body).sort(), ["created", "jobId", "requestId", "state"]);
    assert.equal(body.state, "SOLICITADA");
    assert.equal(body.created, true);
    const job = await jobRow(body.jobId);
    assert.equal(job.state, "QUEUED");
    assert.equal(job.maxAttempts, 64);
    assert.equal(job.idempotencyKey, `sync-${body.requestId}`);
    assert.equal(job.syncRequestId, body.requestId);
    assert.equal(job.correlationId, "corr-sintetico-02a");
    assert.deepEqual(job.payload, { feed: "DEBITOS", credentialRef: scope.credentialRef });
    const row = await syncRow(body.requestId);
    assert.equal(row.state, "SOLICITADA");

    const again = await createSync(app, syncBody(scope));
    assert.equal(again.statusCode, 200, again.body);
    assert.deepEqual(again.json(), { ...body, created: false });
    assert.equal(await prisma.syncRequest.count({ where: { baseCnpj: scope.baseCnpj } }), 1);
  });

  test("mesma chave com outro recurso ou raiz = 409 IDEMPOTENCY_CONFLICT sem criar nada", async () => {
    const scope = fresh();
    await created(scope);
    assertCode(await createSync(app, syncBody({ ...scope, feed: "CREDITOS" })), 409, "IDEMPOTENCY_CONFLICT");
    assertCode(await createSync(app, syncBody({ ...scope, baseCnpj: "SDOUTRA1" })), 409, "IDEMPOTENCY_CONFLICT");
    assert.equal(await prisma.syncRequest.count({ where: { credentialRef: scope.credentialRef } }), 1);
  });

  test("criações concorrentes com a mesma chave convergem para uma solicitação", async () => {
    const scope = fresh();
    const responses = await Promise.all(Array.from({ length: 5 }, () => createSync(app, syncBody(scope))));
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 201]);
    assert.equal(new Set(responses.map((r) => r.json().jobId)).size, 1);
    assert.equal(await prisma.syncRequest.count({ where: { baseCnpj: scope.baseCnpj } }), 1);
    assert.equal(await prisma.job.count({ where: { baseCnpj: scope.baseCnpj } }), 1);
  });

  test("bucket comprometido = 429 QUOTA_EXHAUSTED com nextEligibleAt; repetição não checa cota", async () => {
    const scope = fresh();
    const first = await created(scope, appLimit1);
    const blocked = await createSync(appLimit1, syncBody({ ...scope, idempotencyKey: "outra-chave", baseCnpj: "SDOUTRA2" }));
    assertCode(blocked, 429, "QUOTA_EXHAUSTED");
    assert.equal(new Date(blocked.json().nextEligibleAt).getTime(), (await nextBucketStart()).getTime());
    assert.equal(await prisma.syncRequest.count({ where: { credentialRef: scope.credentialRef } }), 1);
    const again = await createSync(appLimit1, syncBody(scope));
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().jobId, first.jobId);
  });
});

describe("SPEC 06I · cota por feed", () => {
  test("com limite 4, a 5ª abertura de um feed é 429 e os outros três feeds da mesma credencial seguem aceitos", async () => {
    const scope = fresh();
    for (const feed of ["PAGAMENTOS", "RECOLHIMENTOS"]) {
      for (let index = 1; index <= 4; index += 1) {
        await created({ ...scope, feed, idempotencyKey: `${feed}-${index}` }, appLimit4);
      }
      assertCode(await createSync(appLimit4, syncBody({ ...scope, feed, idempotencyKey: `${feed}-5` })), 429, "QUOTA_EXHAUSTED");
    }
    for (const feed of ["DEBITOS", "CREDITOS"]) {
      await created({ ...scope, feed, idempotencyKey: `${feed}-1` }, appLimit4);
    }
    const counts = await db(`SELECT "feed"::text AS "feed", count(*)::int AS "n" FROM "SyncRequest"
      WHERE "credentialRef" = $1 GROUP BY "feed" ORDER BY "feed"::text`, [scope.credentialRef]);
    assert.deepEqual(counts.map((row) => [row.feed, row.n]),
      [["CREDITOS", 1], ["DEBITOS", 1], ["PAGAMENTOS", 4], ["RECOLHIMENTOS", 4]]);
  });

  test("mesma chave com outro feed financeiro = 409 sem criar nada", async () => {
    const scope = fresh();
    await created({ ...scope, feed: "PAGAMENTOS" }, appLimit4);
    assertCode(await createSync(appLimit4, syncBody({ ...scope, feed: "RECOLHIMENTOS" })), 409, "IDEMPOTENCY_CONFLICT");
    assert.equal(await prisma.syncRequest.count({ where: { credentialRef: scope.credentialRef } }), 1);
  });
});

describe("GET /internal/v1/syncs/:jobId e /internal/v1/quota", () => {
  test("visão composta sem payload nem credencial; escopo divergente = 404; leitura não altera nada", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const before = await syncRow(sync.requestId);
    const response = await view(sync.jobId, scope.baseCnpj);
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.equal(body.requestId, sync.requestId);
    assert.equal(body.jobId, sync.jobId);
    assert.equal(body.state, "SOLICITADA");
    assert.equal(body.feed, "DEBITOS");
    assert.equal(body.ticket, null);
    assert.equal(body.etaSeconds, null);
    assert.equal(body.job.state, "QUEUED");
    assert.equal(body.job.maxAttempts, 64);
    for (const forbidden of ["payload", "checkpoint", "credentialRef", "idempotencyKey"]) {
      assert.ok(!(forbidden in body) && !(forbidden in body.job), forbidden);
    }
    assert.ok(!response.body.includes(scope.credentialRef));
    assertCode(await view(sync.jobId, "SDOUTRA3"), 404, "NOT_FOUND");
    assertCode(await view(sync.jobId, scope.baseCnpj, "homologacao"), 404, "NOT_FOUND");
    const after = await syncRow(sync.requestId);
    assert.deepEqual([after.state, after.updatedAt.getTime()], [before.state, before.updatedAt.getTime()], "GET não escreve");
  });

  test("contadores do bucket por desfecho", async () => {
    const scope = fresh();
    const empty = await quota(scope.credentialRef);
    assert.equal(empty.statusCode, 200, empty.body);
    assert.equal(empty.json().used, 0);
    assert.equal(empty.json().limit, 2);
    assert.equal(empty.json().tz, TZ);
    assert.equal(empty.json().nextEligibleAt, null);
    const sync = await opening(scope);
    await transition(sync.jobId, sync.lease, "ABERTURA_INCERTA");
    const after = (await quota(scope.credentialRef)).json();
    assert.equal(after.used, 1);
    assert.deepEqual(after.byOutcome, { RESERVED: 0, ACCEPTED: 0, UNCERTAIN: 1, REJECTED: 0 });
    assert.match(after.bucketDate, /^\d{4}-\d{2}-\d{2}$/);
    const full = (await quota(scope.credentialRef, "DEBITOS", appLimit1)).json();
    assert.equal(new Date(full.nextEligibleAt).getTime(), (await nextBucketStart()).getTime());
  });
});

describe("AT-07 · reserva atômica da cota (open-intent)", () => {
  test("AT-07 dois workers disputam a última abertura: um 200, um 409 QUOTA_EXHAUSTED e uma única reserva", async () => {
    const scope = fresh();
    const a = await created(scope);
    const b = await created({ ...scope, baseCnpj: `${scope.baseCnpj.slice(0, 7)}Z`, idempotencyKey: "chave-b" });
    const leaseA = await claimed(scope.baseCnpj, "worker-a");
    const leaseB = await claimed(`${scope.baseCnpj.slice(0, 7)}Z`, "worker-b");
    // Barreira determinística: as duas transações ficam em voo ao mesmo tempo antes de contar o bucket. Sem o advisory
    // lock do bucket, ambas contariam 0 e disputariam o slot 1 (a mutação sem o lock reprova este teste).
    const barrier = new pg.Client({ connectionString: url });
    await barrier.connect();
    let ra;
    let rb;
    try {
      await barrier.query(`BEGIN; LOCK TABLE "QuotaReservation" IN ACCESS EXCLUSIVE MODE`);
      const racing = Promise.all([
        syncOp(appLimit1, a.jobId, "open-intent", leaseA), syncOp(appLimit1, b.jobId, "open-intent", leaseB),
      ]);
      for (let i = 0; i < 200; i += 1) {
        const waiting = await db(`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE NOT l.granted AND a.datname = current_database()`);
        if (waiting[0].n >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await barrier.query("COMMIT");
      [ra, rb] = await racing;
    } finally {
      await barrier.end();
    }
    const outcomes = [ra, rb].map((r) => r.statusCode).sort();
    assert.deepEqual(outcomes, [200, 409], `${ra.body} ${rb.body}`);
    const [winner, loser] = ra.statusCode === 200 ? [a, b] : [b, a];
    const lost = ra.statusCode === 200 ? rb : ra;
    assertCode(lost, 409, "QUOTA_EXHAUSTED");
    const nextStart = await nextBucketStart();
    assert.equal(new Date(lost.json().nextEligibleAt).getTime(), nextStart.getTime());
    const won = (ra.statusCode === 200 ? ra : rb).json();
    assert.equal(won.slot, 1);

    const rows = await reservations(scope.credentialRef);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].requestId, rows[0].slot, rows[0].outcome, rows[0].quotaTz], [winner.requestId, 1, "RESERVED", TZ]);
    assert.equal((await syncRow(winner.requestId)).state, "ABRINDO");
    assert.equal((await syncRow(loser.requestId)).state, "COTA_ESGOTADA");
    const loserJob = await jobRow(loser.jobId);
    assert.equal(loserJob.state, "QUEUED");
    assert.equal(loserJob.leaseOwner, null);
    assert.equal(loserJob.nextAttemptAt.getTime(), nextStart.getTime() + 60_000);
    // O perdedor não volta antes do próximo bucket.
    const again = await claim(app, { workerId: "worker-c", kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: loser === a ? scope.baseCnpj : `${scope.baseCnpj.slice(0, 7)}Z` });
    assert.equal(again.statusCode, 204);
  });

  test("AT-07 com limite 2, três aberturas sequenciais no mesmo bucket: 200, 200, 409", async () => {
    const scope = fresh();
    const codes = [];
    for (const suffix of ["A", "B", "C"]) {
      const baseCnpj = `${scope.baseCnpj.slice(0, 7)}${suffix}`;
      const sync = await created({ ...scope, baseCnpj, idempotencyKey: `k-${suffix}` }, appLimit4);
      const lease = await claimed(baseCnpj);
      codes.push((await syncOp(app, sync.jobId, "open-intent", lease)).statusCode);
    }
    assert.deepEqual(codes, [200, 200, 409]);
    assert.deepEqual((await reservations(scope.credentialRef)).map((r) => r.slot), [1, 2]);
  });

  test("lease inválido = LEASE_LOST; estado fora de SOLICITADA/COTA_ESGOTADA = OPEN_NOT_ALLOWED; sem reserva", async () => {
    const scope = fresh();
    const sync = await created(scope);
    const lease = await claimed(scope.baseCnpj);
    assertCode(await syncOp(app, sync.jobId, "open-intent", { ...lease, version: lease.version + 1 }), 409, "LEASE_LOST");
    assertCode(await syncOp(app, sync.jobId, "open-intent", { ...lease, leaseOwner: "outro" }), 409, "LEASE_LOST");
    assertCode(await syncOp(app, "00000000-0000-4000-8000-0000000000ff", "open-intent", lease), 404, "NOT_FOUND");
    assert.equal((await syncOp(app, sync.jobId, "open-intent", lease)).statusCode, 200);
    assertCode(await syncOp(app, sync.jobId, "open-intent", lease), 409, "OPEN_NOT_ALLOWED");
    await expireLease(pg, url, sync.jobId);
    assertCode(await transition(sync.jobId, lease, "ABERTURA_INCERTA"), 409, "LEASE_LOST");
    assert.equal((await reservations(scope.credentialRef)).length, 1);
  });

  test("429 remoto suspende o bucket: outras aberturas e criações bloqueadas até suspendedUntil", async () => {
    const scope = fresh();
    const sync = await opening(scope);
    const limited = await transition(sync.jobId, sync.lease, "RATE_LIMITED", { retryAfterSeconds: 600 });
    assert.equal(limited.statusCode, 200, limited.body);
    assert.equal(limited.json().state, "COTA_ESGOTADA");
    const [reservation] = await reservations(scope.credentialRef);
    assert.equal(reservation.outcome, "REJECTED");
    assert.ok(reservation.suspendedUntil);
    const job = await jobRow(sync.jobId);
    assert.equal(job.state, "QUEUED");
    assert.ok(Math.abs(job.nextIn - 600) < 5, String(job.nextIn));

    const other = { ...scope, baseCnpj: `${scope.baseCnpj.slice(0, 7)}Q`, idempotencyKey: "chave-q" };
    const blocked = await createSync(app, syncBody(other));
    assertCode(blocked, 429, "QUOTA_EXHAUSTED");
    assert.equal(new Date(blocked.json().nextEligibleAt).getTime(), reservation.suspendedUntil.getTime());

    // Suspensão vencida: a mesma solicitação reserva de novo (índice parcial admite após REJECTED).
    await db(`UPDATE "QuotaReservation" SET "suspendedUntil" = now() - interval '1 second' WHERE "credentialRef" = $1`,
      [scope.credentialRef]);
    await makeDue(pg, url, sync.jobId);
    const lease = await claimed(scope.baseCnpj, "worker-sintetico-3");
    const reopened = await syncOp(app, sync.jobId, "open-intent", lease);
    assert.equal(reopened.statusCode, 200, reopened.body);
    assert.equal(reopened.json().slot, 2);
  });
});

describe("transições (máquina de estados em SQL)", () => {
  test("ciclo SOLICITADA→ABRINDO→PENDENTE→EM_PROCESSAMENTO→CONCLUIDA com tíquete gravado antes do reagendamento", async () => {
    const scope = fresh();
    const sync = await opening(scope);
    const opened = await transition(sync.jobId, sync.lease, "OPENED", { ticket: "tq-ciclo-1", etaSeconds: -1, delaySeconds: 5 });
    assert.equal(opened.statusCode, 200, opened.body);
    assert.equal(opened.json().state, "PENDENTE");
    let row = await syncRow(sync.requestId);
    assert.equal(row.ticket, "tq-ciclo-1");
    assert.equal(row.etaSeconds, null);
    assert.ok(row.remoteOpenedAt);
    assert.equal((await reservations(scope.credentialRef))[0].outcome, "ACCEPTED");
    let job = await jobRow(sync.jobId);
    assert.equal(job.state, "QUEUED");
    assert.equal(job.leaseOwner, null);
    assert.equal(job.attempts, 0, "reagendamento planejado não consome tentativa");
    assert.ok(job.nextIn > 28 && job.nextIn <= 30.5, `atraso limitado a 30 s: ${job.nextIn}`);
    assert.deepEqual(job.checkpoint, { polls: 0 });
    const early = await claim(app, { workerId: "w", kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: scope.baseCnpj });
    assert.equal(early.statusCode, 204, "sem loop ativo");

    await makeDue(pg, url, sync.jobId);
    let lease = await claimed(scope.baseCnpj, "worker-2");
    const polled = await transition(sync.jobId, lease, "POLLED", { situacao: "EM_PROCESSAMENTO", etaSeconds: 120, delaySeconds: 86400 });
    assert.equal(polled.statusCode, 200, polled.body);
    row = await syncRow(sync.requestId);
    assert.equal(row.state, "EM_PROCESSAMENTO");
    assert.equal(row.etaSeconds, 120);
    job = await jobRow(sync.jobId);
    assert.ok(job.nextIn > 298 && job.nextIn <= 300.5, `atraso limitado a 300 s: ${job.nextIn}`);
    assert.deepEqual(job.checkpoint, { polls: 1 });

    await makeDue(pg, url, sync.jobId);
    lease = await claimed(scope.baseCnpj, "worker-3");
    const done = await transition(sync.jobId, lease, "SITUACAO_CONCLUIDA");
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().state, "CONCLUIDA");
    job = await jobRow(sync.jobId);
    assert.equal(job.state, "QUEUED", "aguarda o download da 02B");
    assert.equal(job.step, "AGUARDA_DOWNLOAD");
    // SPEC 02B (ADR 007, emenda ao ADR 006): a conclusão acorda o job já (0 s), sem estacionar 47 h.
    assert.ok(job.nextIn <= 0.5, String(job.nextIn));
    assert.equal(job.finishedAt, null);
  });

  test("ABERTURA_INCERTA: reserva UNCERTAIN, job FAILED não retryable, nada mais é reclamado", async () => {
    const scope = fresh();
    const sync = await opening(scope);
    const response = await transition(sync.jobId, sync.lease, "ABERTURA_INCERTA");
    assert.equal(response.statusCode, 200, response.body);
    const row = await syncRow(sync.requestId);
    assert.deepEqual([row.state, row.ticket, row.errorCode], ["ABERTURA_INCERTA", null, "ABERTURA_INCERTA"]);
    assert.equal((await reservations(scope.credentialRef))[0].outcome, "UNCERTAIN");
    const job = await jobRow(sync.jobId);
    assert.deepEqual([job.state, job.errorCode, job.retryable], ["FAILED", "ABERTURA_INCERTA", false]);
    assert.ok(job.finishedAt);
    await makeDue(pg, url, sync.jobId);
    assert.equal((await claim(app, { workerId: "w", kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: scope.baseCnpj })).statusCode, 204);
  });

  test("OPEN_REJECTED vira ERRO com código estável e job FAILED", async () => {
    const sync = await opening();
    const response = await transition(sync.jobId, sync.lease, "OPEN_REJECTED", { errorCode: "RFB_NAO_AUTORIZADO" });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual([response.json().state, response.json().errorCode], ["ERRO", "RFB_NAO_AUTORIZADO"]);
    const job = await jobRow(sync.jobId);
    assert.deepEqual([job.state, job.errorCode, job.retryable], ["FAILED", "RFB_NAO_AUTORIZADO", false]);
    assert.equal((await reservations(sync.credentialRef))[0].outcome, "REJECTED");
  });

  test("SITUACAO_ERRO e SITUACAO_EXPIRADA são terminais", async () => {
    const erro = await polling();
    const e = await transition(erro.jobId, erro.lease, "SITUACAO_ERRO", { errorCode: "RFB_SITUACAO_ERRO" });
    assert.deepEqual([e.statusCode, e.json().state, e.json().errorCode], [200, "ERRO", "RFB_SITUACAO_ERRO"]);
    assert.equal((await jobRow(erro.jobId)).state, "FAILED");
    const expirada = await polling();
    const x = await transition(expirada.jobId, expirada.lease, "SITUACAO_EXPIRADA");
    assert.deepEqual([x.statusCode, x.json().state, x.json().errorCode], [200, "EXPIRADA", "RFB_SITUACAO_EXPIRADA"]);
    assert.deepEqual([(await jobRow(expirada.jobId)).state, (await jobRow(expirada.jobId)).errorCode],
      ["FAILED", "RFB_SITUACAO_EXPIRADA"]);
    assert.equal((await syncRow(expirada.requestId)).remoteErrorCode, null);
  });

  test("SPEC 02G: SITUACAO_EXPIRADA grava o remoteErrorCode saneado; formato inválido é recusado sem efeito", async () => {
    const recusada = await polling();
    for (const remoteErrorCode of ["expirada", "1234567", "TEXTO LIVRE"]) {
      const bad = await transition(recusada.jobId, recusada.lease, "SITUACAO_EXPIRADA", { remoteErrorCode });
      assert.equal(bad.statusCode, 400, bad.body);
    }
    assert.deepEqual([(await syncRow(recusada.requestId)).state, (await syncRow(recusada.requestId)).remoteErrorCode],
      ["PENDENTE", null]);
    assert.equal((await jobRow(recusada.jobId)).state, "RUNNING");
    const comCodigo = await polling();
    const x = await transition(comCodigo.jobId, comCodigo.lease, "SITUACAO_EXPIRADA", { remoteErrorCode: "EXPIRADA" });
    assert.equal(x.statusCode, 200, x.body);
    assert.deepEqual([x.json().state, x.json().errorCode, x.json().remoteErrorCode],
      ["EXPIRADA", "RFB_SITUACAO_EXPIRADA", "EXPIRADA"]);
    const row = await syncRow(comCodigo.requestId);
    assert.deepEqual([row.state, row.errorCode, row.remoteErrorCode], ["EXPIRADA", "RFB_SITUACAO_EXPIRADA", "EXPIRADA"]);
    assert.deepEqual([(await jobRow(comCodigo.jobId)).state, (await jobRow(comCodigo.jobId)).errorCode],
      ["FAILED", "RFB_SITUACAO_EXPIRADA"]);
  });

  test("DEADLINE_EXCEEDED só depois de 240 min desde a abertura aceita", async () => {
    const sync = await polling();
    assertCode(await transition(sync.jobId, sync.lease, "DEADLINE_EXCEEDED"), 409, "TRANSITION_NOT_ALLOWED");
    const view1 = (await view(sync.jobId, sync.baseCnpj)).json();
    assert.ok(view1.elapsedSeconds >= 0 && view1.elapsedSeconds < 60);
    await db(`UPDATE "SyncRequest" SET "remoteOpenedAt" = now() - interval '241 minutes' WHERE "id" = $1`, [sync.requestId]);
    const response = await transition(sync.jobId, sync.lease, "DEADLINE_EXCEEDED");
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual([response.json().state, response.json().errorCode], ["ERRO", "RFB_PROCESSAMENTO_EXCEDIDO"]);
    assert.ok(response.json().elapsedSeconds >= 241 * 60);
    assert.equal((await jobRow(sync.jobId)).retryable, false);
  });

  test("tíquete duplicado = 409 TICKET_CONFLICT e nada muda", async () => {
    const first = await polling(fresh(), "tq-duplicado");
    // O tíquete é único por (ambiente, credencial): mesma credencial, outra raiz.
    const second = await opening({ ...fresh(), credentialRef: first.credentialRef });
    assertCode(await transition(second.jobId, second.lease, "OPENED", { ticket: "tq-duplicado", etaSeconds: 1, delaySeconds: 30 }),
      409, "TICKET_CONFLICT");
    assert.equal((await syncRow(second.requestId)).state, "ABRINDO");
    assert.equal((await jobRow(second.jobId)).state, "RUNNING");
    assert.equal((await syncRow(first.requestId)).ticket, "tq-duplicado");
  });

  test("matriz estado × outcome: só a tabela da ADR 006 é aceita", async () => {
    const fields = {
      OPENED: () => ({ ticket: `tq-m-${(seq += 1)}`, etaSeconds: 10, delaySeconds: 30 }),
      ABERTURA_INCERTA: () => ({}),
      OPEN_REJECTED: () => ({ errorCode: "RFB_REQUISICAO_INVALIDA" }),
      RATE_LIMITED: () => ({ retryAfterSeconds: 60 }),
      POLLED: () => ({ situacao: "EM_PROCESSAMENTO", delaySeconds: 30 }),
      SITUACAO_CONCLUIDA: () => ({}),
      SITUACAO_ERRO: () => ({ errorCode: "RFB_SITUACAO_ERRO" }),
      SITUACAO_EXPIRADA: () => ({}),
      DEADLINE_EXCEEDED: () => ({}),
      // SPEC 02B (ADR 007): outcomes de download, só a partir de CONCLUIDA.
      DOWNLOAD_RETRY: () => ({ errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 }),
      DOWNLOAD_REJECTED: () => ({ errorCode: "DESTINO_INVALIDO" }),
      DOWNLOAD_EXPIRED: () => ({ errorCode: "RFB_SITUACAO_EXPIRADA" }),
    };
    const opening = ["OPENED", "ABERTURA_INCERTA", "OPEN_REJECTED", "RATE_LIMITED"];
    const polling = ["POLLED", "SITUACAO_CONCLUIDA", "SITUACAO_ERRO", "SITUACAO_EXPIRADA", "DEADLINE_EXCEEDED"];
    const download = ["DOWNLOAD_RETRY", "DOWNLOAD_REJECTED", "DOWNLOAD_EXPIRED"];
    const allowed = { ABRINDO: opening, PENDENTE: polling, EM_PROCESSAMENTO: polling, CONCLUIDA: download };
    const states = ["SOLICITADA", "ABRINDO", "COTA_ESGOTADA", "ABERTURA_INCERTA", "PENDENTE", "EM_PROCESSAMENTO",
      "CONCLUIDA", "ERRO", "EXPIRADA"];
    const mismatches = [];
    for (const state of states) {
      for (const outcome of Object.keys(fields)) {
        const scope = fresh();
        const sync = await created(scope);
        const lease = await claimed(scope.baseCnpj);
        await db(`UPDATE "SyncRequest" SET "state" = $2::text,
            "ticket" = CASE WHEN $2::text IN ('PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA') THEN 'tq-matriz-' || $3 END,
            "remoteOpenedAt" = CASE WHEN $2::text IN ('PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA') THEN now() - interval '5 hours' END,
            "concludedAt" = CASE WHEN $2::text = 'CONCLUIDA' THEN now() - interval '1 hour' END,
            "errorCode" = CASE WHEN $2::text IN ('ERRO', 'ABERTURA_INCERTA', 'EXPIRADA') THEN 'CODIGO_SINTETICO' END
          WHERE "id" = $1`, [sync.requestId, state, scope.baseCnpj]);
        const response = await transition(sync.jobId, lease, outcome, fields[outcome]());
        const expected = (allowed[state] ?? []).includes(outcome) ? 200 : 409;
        if (response.statusCode !== expected
          || (expected === 409 && response.json().code !== "TRANSITION_NOT_ALLOWED")) {
          mismatches.push(`${state}×${outcome}: ${response.statusCode} ${response.body}`);
        }
        if (expected === 409) {
          assert.equal((await syncRow(sync.requestId)).state, state, `${state}×${outcome} alterou o estado`);
          assert.equal((await jobRow(sync.jobId)).state, "RUNNING", `${state}×${outcome} alterou o job`);
        }
      }
    }
    assert.deepEqual(mismatches, []);
  });
});
