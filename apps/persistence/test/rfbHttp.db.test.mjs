// SPEC 06G contra PostgreSQL real: código HTTP e motivo nos eventos da Receita, sem inundar, token por job, lote com
// o status do GET e a trilha de auditoria por consulta. Somente dados sintéticos; nenhum valor fiscal, token ou URL.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, batchBody, claim, createDatabase, createSync, enqueue, jobBody, jobOp, makeDue, prismaCli, server,
  sha, syncBody, syncOp, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
const OTHER_ROOT = "99906999";
// Uma raiz por teste: o claim por raiz nunca pega o job de outro teste.
let ROOT = "99906000";
let rootSeq = 0;
const freshRoot = () => { rootSeq += 1; ROOT = `9990${6000 + rootSeq}`; return ROOT; };

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const events = (where, params = []) => db(`SELECT "id", "tipo", "codigo", "resultado", "httpStatus", "motivo",
  "jobId"::text AS "jobId", "correlationId", "duracaoMs" FROM "RfbEvent" WHERE ${where} ORDER BY "id"`, params);
const lastId = async () => (await db(`SELECT COALESCE(max("id"), 0)::int AS n FROM "RfbEvent"`))[0].n;
const holder = (lease) => ({ leaseOwner: lease.leaseOwner, version: lease.version });
const post = (route, payload, correlation) => app.inject({
  method: "POST", url: `/internal/v1${route}`, headers: { ...AUTH, "x-correlation-id": correlation }, payload,
});
const audit = (jobId, root = ROOT) => app.inject({
  method: "GET", url: `/internal/v1/rfb-audit/${jobId}?baseCnpj=${root}`, headers: AUTH,
});

async function claimed(kinds, environment, baseCnpj = ROOT) {
  const response = await claim(app, { workerId: "worker-06g", kinds, environment, baseCnpj });
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  return { leaseOwner: job.leaseOwner, version: job.version };
}
const transition = (jobId, lease, outcome, fields = {}) => syncOp(app, jobId, "transition", {
  ...holder(lease), outcome, ...fields,
});

let seq = 0;
async function newSync(environment = "homologacao", correlationId = undefined, root = ROOT) {
  seq += 1;
  const created = await createSync(app, syncBody({ environment, credentialRef: `cred-06g-${seq}`, baseCnpj: root,
    idempotencyKey: `sync-06g-${seq}`, ...(correlationId ? { correlationId } : {}) }));
  assert.equal(created.statusCode, 201, created.body);
  return created.json();
}
async function opening(environment = "homologacao", correlationId = undefined) {
  const sync = await newSync(environment, correlationId);
  const lease = await claimed(["SYNC_FEED"], environment);
  assert.equal((await syncOp(app, sync.jobId, "open-intent", holder(lease))).statusCode, 200);
  return { ...sync, lease };
}
async function opened(environment = "homologacao") {
  const sync = await opening(environment);
  const done = await transition(sync.jobId, sync.lease, "OPENED",
    { ticket: `tq-06g-${seq}`, etaSeconds: -1, delaySeconds: 30, httpStatus: 201 });
  assert.equal(done.statusCode, 200, done.body);
  await makeDue(pg, url, sync.jobId);
  return sync;
}

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_rfbhttp_ev");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe("SPEC 06G · código HTTP nas transições", () => {
  test("abertura sintética HTTP 500 = ABERTURA_INCERTA com httpStatus 500 e motivo HTTP_INESPERADO", async () => {
    freshRoot();
    const sync = await opening();
    const done = await transition(sync.jobId, sync.lease, "ABERTURA_INCERTA",
      { httpStatus: 500, motivo: "HTTP_INESPERADO" });
    assert.equal(done.statusCode, 200, done.body);
    const [row] = await events(`"jobId" = $1 AND "tipo" = 'CONSULTA_ESTADO'`, [sync.jobId]);
    assert.deepEqual({ codigo: row.codigo, resultado: row.resultado, httpStatus: row.httpStatus, motivo: row.motivo },
      { codigo: "ABERTURA_INCERTA", resultado: "FALHA", httpStatus: 500, motivo: "HTTP_INESPERADO" });
  });

  test("valores fora do contrato = 400 sem transição (99, 600, \"200\", motivo fora da lista)", async () => {
    freshRoot();
    const sync = await opening();
    const mark = await lastId();
    for (const fields of [{ httpStatus: 99 }, { httpStatus: 600 }, { httpStatus: "200" }, { httpStatus: 200.5 },
      { motivo: "OUTRO" }, { motivo: "timeout" }, { motivo: 1 }]) {
      const refused = await transition(sync.jobId, sync.lease, "ABERTURA_INCERTA", fields);
      assert.equal(refused.statusCode, 400, JSON.stringify(fields));
      assert.equal(refused.json().code, "INVALID");
    }
    const [state] = await db(`SELECT s."state" FROM "SyncRequest" s JOIN "Job" j ON j."syncRequestId" = s."id"
      WHERE j."id" = $1`, [sync.jobId]);
    assert.equal(state.state, "ABRINDO", "nenhuma transição aplicada");
    assert.equal(await lastId(), mark, "nenhum evento");
    // Campos novos são admitidos em qualquer outcome (inclusive os que não aceitam outros opcionais).
    assert.equal((await transition(sync.jobId, sync.lease, "RATE_LIMITED",
      { retryAfterSeconds: 60, httpStatus: 429 })).statusCode, 200);
  });

  test("POLLED: evento só quando vem HTTP/motivo e a tripla muda; sem HTTP nunca", async () => {
    freshRoot();
    const sync = await opened();
    const mark = await lastId();
    for (const fields of [
      { situacao: "PENDENTE", httpStatus: 200 }, { situacao: "PENDENTE", httpStatus: 200 },
      { situacao: "EM_PROCESSAMENTO", httpStatus: 200 }, { situacao: "EM_PROCESSAMENTO" },
      { situacao: "EM_PROCESSAMENTO", httpStatus: 429 }, { situacao: "EM_PROCESSAMENTO", httpStatus: 429 },
    ]) {
      const lease = await claimed(["SYNC_FEED"], "homologacao");
      const polled = await transition(sync.jobId, lease, "POLLED", { delaySeconds: 30, ...fields });
      assert.equal(polled.statusCode, 200, polled.body);
      await makeDue(pg, url, sync.jobId);
    }
    const rows = await events(`"id" > $1`, [mark]);
    assert.deepEqual(rows.map(({ codigo, resultado, httpStatus }) => ({ codigo, resultado, httpStatus })), [
      { codigo: "PENDENTE", resultado: "PENDENTE", httpStatus: 200 },
      { codigo: "EM_PROCESSAMENTO", resultado: "PENDENTE", httpStatus: 200 },
      { codigo: "EM_PROCESSAMENTO", resultado: "PENDENTE", httpStatus: 429 },
    ]);
  });

  test("DOWNLOAD_RETRY com OBJETO_HTTP: novo status = novo evento; repetido não", async () => {
    freshRoot();
    const sync = await opened();
    let lease = await claimed(["SYNC_FEED"], "homologacao");
    await transition(sync.jobId, lease, "SITUACAO_CONCLUIDA", { httpStatus: 200 });
    const mark = await lastId();
    for (const status of [500, 500, 503]) {
      lease = await claimed(["SYNC_FEED"], "homologacao");
      const retried = await transition(sync.jobId, lease, "DOWNLOAD_RETRY",
        { errorCode: "RFB_OBJETO_INDISPONIVEL", delaySeconds: 60, httpStatus: status, motivo: "OBJETO_HTTP" });
      assert.equal(retried.statusCode, 200, retried.body);
      await makeDue(pg, url, sync.jobId);
    }
    const rows = await events(`"id" > $1`, [mark]);
    assert.deepEqual(rows.map(({ httpStatus, motivo }) => ({ httpStatus, motivo })), [
      { httpStatus: 500, motivo: "OBJETO_HTTP" }, { httpStatus: 503, motivo: "OBJETO_HTTP" },
    ]);
  });
});

describe("SPEC 06G · fail, token, teste e lote", () => {
  test("fail 500 → 503 → 503 = dois JOB_ADIADO; 400 sem efeito para valor inválido", async () => {
    freshRoot();
    const sync = await newSync();
    const mark = await lastId();
    for (const status of [500, 503, 503]) {
      const lease = await claimed(["SYNC_FEED"], "homologacao");
      const failed = await jobOp(app, sync.jobId, "fail", { ...holder(lease), errorCode: "RFB_INDISPONIVEL",
        retryable: true, httpStatus: status, motivo: "HTTP_INESPERADO" });
      assert.equal(failed.statusCode, 200, failed.body);
      await makeDue(pg, url, sync.jobId);
    }
    const rows = await events(`"id" > $1`, [mark]);
    assert.deepEqual(rows.map(({ tipo, httpStatus }) => ({ tipo, httpStatus })), [
      { tipo: "JOB_ADIADO", httpStatus: 500 }, { tipo: "JOB_ADIADO", httpStatus: 503 },
    ]);
    const lease = await claimed(["SYNC_FEED"], "homologacao");
    for (const extra of [{ httpStatus: 600 }, { httpStatus: "503" }, { motivo: "X" }]) {
      const refused = await jobOp(app, sync.jobId, "fail", { ...holder(lease), errorCode: "RFB_INDISPONIVEL",
        retryable: true, ...extra });
      assert.equal(refused.statusCode, 400);
    }
    const [job] = await db(`SELECT "state" FROM "Job" WHERE "id" = $1`, [sync.jobId]);
    assert.equal(job.state, "RUNNING", "fail recusado não mexe no job");
  });

  test("token: evento do job (status, motivo, duração da reserva); mesmo correlationId em dois jobs não mistura", async () => {
    freshRoot();
    const a = await newSync("homologacao", "corr-06g-repetido");
    const b = await newSync("homologacao", "corr-06g-repetido");
    const mark = await lastId();
    const cases = [[a.jobId, "ISSUED", { httpStatus: 200 }, "rfb-" + "a".repeat(32)],
      [b.jobId, "FAILED", { motivo: "TIMEOUT" }, "rfb-" + "b".repeat(32)]];
    for (const [jobId, outcome, http, ref] of cases) {
      const reserved = await post("/rfb-token/reservations",
        { environment: "homologacao", credentialRef: ref, holder: "worker-06g" }, "corr-06g-repetido");
      assert.equal(reserved.statusCode, 201, reserved.body);
      const done = await post(`/rfb-token/reservations/${reserved.json().reservationId}/outcome`,
        { outcome, holder: "worker-06g", jobId, ...http }, "corr-06g-repetido");
      assert.equal(done.statusCode, 200, done.body);
    }
    const rows = await events(`"id" > $1 AND "tipo" = 'TOKEN_DESFECHO'`, [mark]);
    assert.deepEqual(rows.map(({ jobId, codigo, httpStatus, motivo }) => ({ jobId, codigo, httpStatus, motivo })), [
      { jobId: a.jobId, codigo: "ISSUED", httpStatus: 200, motivo: null },
      { jobId: b.jobId, codigo: "FAILED", httpStatus: null, motivo: "TIMEOUT" },
    ]);
    assert.ok(rows.every((row) => Number.isInteger(row.duracaoMs) && row.duracaoMs >= 0));
    // Valor inválido no desfecho = 400 e a reserva continua aberta.
    const reserved = await post("/rfb-token/reservations",
      { environment: "homologacao", credentialRef: "rfb-" + "c".repeat(32), holder: "worker-06g" }, "corr-06g-x");
    const bad = await post(`/rfb-token/reservations/${reserved.json().reservationId}/outcome`,
      { outcome: "ISSUED", holder: "worker-06g", httpStatus: 99 }, "corr-06g-x");
    assert.equal(bad.statusCode, 400);
    const [open] = await db(`SELECT "outcome" FROM "RfbTokenReservation" WHERE "id" = $1`, [reserved.json().reservationId]);
    assert.equal(open.outcome, "RESERVED");
  });

  test("TESTE_CONCLUIDO lê httpStatus/motivo do result validando (inválido = nulo)", async () => {
    freshRoot();
    const mark = await lastId();
    for (const [key, result] of [["teste-06g-1", { codigo: "OK", httpStatus: 200 }],
      ["teste-06g-2", { codigo: "RFB_TOKEN_INDISPONIVEL", httpStatus: "200", motivo: "texto livre" }],
      ["teste-06g-3", { codigo: "RFB_TOKEN_INDISPONIVEL", motivo: "TIMEOUT" }]]) {
      const created = (await enqueue(app, jobBody({ kind: "RFB_TOKEN_TEST", environment: "homologacao", baseCnpj: ROOT,
        idempotencyKey: key, payload: { credentialRef: "rfb-" + "d".repeat(32) } }))).json();
      const lease = await claimed(["RFB_TOKEN_TEST"], "homologacao");
      assert.equal((await jobOp(app, created.id, "complete", { ...holder(lease), result })).statusCode, 200);
    }
    const rows = await events(`"id" > $1 AND "tipo" = 'TESTE_CONCLUIDO'`, [mark]);
    assert.deepEqual(rows.map(({ httpStatus, motivo }) => ({ httpStatus, motivo })), [
      { httpStatus: 200, motivo: null }, { httpStatus: null, motivo: null }, { httpStatus: null, motivo: "TIMEOUT" },
    ]);
  });

  test("lote: httpStatus vai ao CONSULTA_INGERIDA, fora do hash e da identidade; 400 para valor inválido", async () => {
    freshRoot();
    const sync = await opened();
    let lease = await claimed(["SYNC_FEED"], "homologacao");
    await transition(sync.jobId, lease, "SITUACAO_CONCLUIDA", { httpStatus: 200 });
    lease = await claimed(["SYNC_FEED"], "homologacao");
    const body = batchBody({ requestId: sync.requestId, environment: "homologacao", baseCnpj: ROOT,
      origin: "RFB_DEBITOS", sha256: sha("lote-06g"), rawRef: `rfb/homologacao/${ROOT}/debitos/x.json`, rawBytes: 64 });
    const leaseBody = { jobId: sync.jobId, owner: lease.leaseOwner, version: lease.version };
    const bad = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: { ...body, lease: leaseBody, httpStatus: "200" } });
    assert.equal(bad.statusCode, 400);
    const promoted = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: { ...body, lease: leaseBody, httpStatus: 200 } });
    assert.equal(promoted.statusCode, 201, promoted.body);
    const [ingested] = await events(`"jobId" = $1 AND "tipo" = 'CONSULTA_INGERIDA'`, [sync.jobId]);
    assert.equal(ingested.httpStatus, 200);
    // Mesmo conteúdo (replay com o mesmo lease), outro status ou nenhum: mesma identidade, nenhum evento novo.
    const mark = await lastId();
    for (const extra of [{ httpStatus: 503 }, {}]) {
      const repeated = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
        payload: { ...body, lease: leaseBody, ...extra } });
      assert.equal(repeated.statusCode, 200, repeated.body);
      assert.equal(repeated.json().id, promoted.json().id);
      assert.equal(repeated.json().sha256, sha("lote-06g"));
    }
    assert.equal(await lastId(), mark);
    const [{ n }] = await db(`SELECT count(*)::int AS n FROM "SourceBatch" WHERE "requestId" = $1`, [sync.requestId]);
    assert.equal(n, 1);
  });
});

describe("SPEC 06G · GET /internal/v1/rfb-audit/:jobId", () => {
  test("trilha cronológica do job com HTTP; linhas antigas nulas; legado só por protocolo único", async () => {
    freshRoot();
    const sync = await opening("producao", "corr-06g-audit");
    await transition(sync.jobId, sync.lease, "ABERTURA_INCERTA", { httpStatus: 500, motivo: "HTTP_INESPERADO" });
    // Evento legado sem jobId (worker antigo): TOKEN_DESFECHO com o mesmo correlationId e ambiente do job.
    await db(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "codigo", "resultado")
      VALUES ('corr-06g-audit', 'worker', 'TOKEN_DESFECHO', 'producao', 'ISSUED', 'SUCESSO'),
        ('corr-06g-audit', 'worker', 'TOKEN_DESFECHO', 'homologacao', 'ISSUED', 'SUCESSO'),
        ('corr-06g-audit', 'api', 'CONFIG_ALTERADA', 'producao', 'AMBIENTE', 'SUCESSO')`);
    const response = await audit(sync.jobId);
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.deepEqual(Object.keys(body).sort(), ["items", "job", "truncated"]);
    assert.equal(body.truncated, false);
    assert.deepEqual({ ...body.job, openedAt: undefined }, { id: sync.jobId, environment: "producao", feed: "DEBITOS",
      state: "ABERTURA_INCERTA", attempts: 1, correlationId: "corr-06g-audit", openedAt: undefined });
    assert.deepEqual(body.items.map(({ tipo, codigo, httpStatus, motivo, associacao }) =>
      ({ tipo, codigo, httpStatus, motivo, associacao })), [
      { tipo: "CONSULTA_SOLICITADA", codigo: "DEBITOS", httpStatus: null, motivo: null, associacao: "CONSULTA" },
      { tipo: "CONSULTA_ESTADO", codigo: "ABERTURA_INCERTA", httpStatus: 500, motivo: "HTTP_INESPERADO",
        associacao: "CONSULTA" },
      { tipo: "TOKEN_DESFECHO", codigo: "ISSUED", httpStatus: null, motivo: null, associacao: "PROTOCOLO" },
    ]);
    const ids = body.items.map((item) => item.id);
    assert.deepEqual(ids, [...ids].sort((x, y) => x - y), "ordem crescente");
    const dump = JSON.stringify(body);
    for (const secret of [ROOT, "receitafederal", "tq-06g"]) assert.ok(!dump.includes(secret), secret);

    // Um segundo job com o mesmo correlationId e ambiente: o legado deixa de ser associado (ambíguo).
    await newSync("producao", "corr-06g-audit");
    const again = (await audit(sync.jobId)).json();
    assert.ok(again.items.every((item) => item.associacao === "CONSULTA"));
  });

  test("outra raiz, job SAP, job demo e teste de conexão = 404; sem token = 401; raiz fora do padrão = 400", async () => {
    freshRoot();
    const sync = await newSync("homologacao");
    assert.equal((await audit(sync.jobId, OTHER_ROOT)).statusCode, 404);
    assert.equal((await audit("00000000-0000-4000-8000-000000000999")).statusCode, 404);
    const demo = (await createSync(app, syncBody({ environment: "demo", baseCnpj: ROOT, credentialRef: "cred-06g-demo",
      idempotencyKey: "sync-06g-demo" }))).json();
    assert.equal((await audit(demo.jobId)).statusCode, 404);
    const sap = (await enqueue(app, jobBody({ kind: "SAP_IMPORT", environment: "homologacao", baseCnpj: ROOT,
      idempotencyKey: "sap-06g-1", payload: { draft: "x" } }))).json();
    assert.equal((await audit(sap.id)).statusCode, 404);
    const tokenTest = (await enqueue(app, jobBody({ kind: "RFB_TOKEN_TEST", environment: "homologacao", baseCnpj: ROOT,
      idempotencyKey: "teste-06g-404", payload: { credentialRef: "rfb-" + "e".repeat(32) } }))).json();
    assert.equal((await audit(tokenTest.id)).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/internal/v1/rfb-audit/${sync.jobId}?baseCnpj=${ROOT}` }))
      .statusCode, 401);
    assert.equal((await audit(sync.jobId, "123")).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: `/internal/v1/rfb-audit/${sync.jobId}`, headers: AUTH }))
      .statusCode, 400);
  });

  test("limite de 200 eventos com truncado; leitura não grava evento; /rfb-events devolve as colunas novas", async () => {
    freshRoot();
    const sync = await newSync("homologacao");
    await db(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "jobId", "codigo", "resultado",
      "httpStatus") SELECT 'corr-06g-lote', 'worker', 'JOB_ADIADO', 'homologacao', $1::uuid, 'RFB_INDISPONIVEL',
      'PENDENTE', 500 FROM generate_series(1, 205)`, [sync.jobId]);
    const mark = await lastId();
    const body = (await audit(sync.jobId)).json();
    assert.equal(body.items.length, 200);
    assert.equal(body.truncated, true);
    assert.equal(await lastId(), mark, "a leitura não grava evento");
    const listed = (await app.inject({ method: "GET", url: `/internal/v1/rfb-events?jobId=${sync.jobId}&limit=1`,
      headers: AUTH })).json();
    assert.equal(listed.items[0].httpStatus, 500);
    assert.equal(listed.items[0].motivo, null);
  });
});
