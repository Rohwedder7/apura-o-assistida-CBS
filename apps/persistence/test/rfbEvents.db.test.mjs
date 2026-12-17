// SPEC 06F-3 (ADR 018 D6) contra PostgreSQL real: eventos da Receita em "RfbEvent" (append-only), gravados na mesma
// transação do fato, sob SAVEPOINT. Somente dados sintéticos; nenhum valor fiscal, token, raiz ou URL.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, batchBody, claim, createDatabase, createSync, enqueue, expireLease, jobBody, jobOp, makeDue,
  prismaCli, server, sha, syncBody, syncOp, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let userId;
let companyId;
const ROOT = "EVTA0001";
const SHARED_ROOT = "EVTB0001";
const REF = `rfb-${"e".repeat(32)}`;

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const events = async (where = "TRUE", params = []) => db(`SELECT "id", "correlationId", "origem", "tipo", "ambiente",
  "versaoConfig", "jobId"::text AS "jobId", "empresaId"::text AS "empresaId", "atorId"::text AS "atorId", "codigo",
  "resultado", "duracaoMs" FROM "RfbEvent" WHERE ${where} ORDER BY "id"`, params);
const lastId = async () => (await db(`SELECT COALESCE(max("id"), 0)::int AS n FROM "RfbEvent"`))[0].n;
const since = (id) => events(`"id" > $1`, [id]);
const withCorrelation = (correlation) => ({ ...AUTH, "x-correlation-id": correlation });
const post = (route, payload, correlation = "corr-evt-generico") => app.inject({
  method: "POST", url: `/internal/v1${route}`, headers: withCorrelation(correlation), payload,
});
const current = async () => (await app.inject({ method: "GET", url: "/internal/v1/rfb-config/current", headers: AUTH }))
  .json();

async function claimed(kinds, environment, baseCnpj, workerId = "worker-evt-1") {
  const response = await claim(app, { workerId, kinds, environment, baseCnpj });
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  return { leaseOwner: job.leaseOwner, version: job.version, jobId: job.id };
}
const transition = (jobId, lease, outcome, fields = {}) => syncOp(app, jobId, "transition", {
  leaseOwner: lease.leaseOwner, version: lease.version, outcome, ...fields,
});
const holder = (lease) => ({ leaseOwner: lease.leaseOwner, version: lease.version });

let seq = 0;
function scope() {
  seq += 1;
  return { key: `evt-${seq}`, ref: `cred-evt-${seq}` };
}

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_rfbevents");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
  [{ id: userId }] = await db(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role", "updatedAt")
    VALUES (gen_random_uuid(), 'evt@sintetico.invalid', 'Admin sintético', $1, 'ADMIN', now()) RETURNING "id"::text`,
  ["x".repeat(40)]);
  [{ id: companyId }] = await db(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
    VALUES (gen_random_uuid(), $1, 'Empresa sintética A', now()) RETURNING "id"::text`, [`${ROOT}000190`]);
  // Duas empresas com a mesma raiz: o evento não escolhe uma delas (empresaId nulo).
  await db(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt") VALUES
    (gen_random_uuid(), $1, 'Empresa sintética B1', now()), (gen_random_uuid(), $2, 'Empresa sintética B2', now())`,
  [`${SHARED_ROOT}000190`, `${SHARED_ROOT}000270`]);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe("SPEC 06F-3 · sequência troca → ativação → teste → consulta → ingestão", () => {
  test("cada fato grava exatamente um evento, na ordem, sem payload; leituras, claim, heartbeat e POLLED não", async () => {
    const start = await lastId();
    // 1. Troca de endereços da QAS (versão 1 → 2).
    const changed = await post("/rfb-config/paths", {
      expectedVersion: (await current()).version, environment: "homologacao", actorUserId: userId,
      apiPath: "/prr-apuracao-cbs/v3", tokenPath: "/token",
    }, "corr-evt-config");
    assert.equal(changed.statusCode, 201, changed.body);
    const version = changed.json().version;
    // 2. Ativação da credencial da QAS.
    const reserved = await post("/rfb-credentials/reservations", {
      companyId, environment: "homologacao", credentialRef: REF, clientIdLast4: "WXYZ", createdByUserId: userId,
    }, "corr-evt-cred");
    assert.equal(reserved.statusCode, 201, reserved.body);
    assert.equal((await post(`/rfb-credentials/${reserved.json().id}/activate`, undefined, "corr-evt-cred"))
      .statusCode, 200);
    // 3. Teste de conexão: solicitado, token emitido, concluído.
    const created = await enqueue(app, jobBody({
      kind: "RFB_TOKEN_TEST", environment: "homologacao", baseCnpj: ROOT, idempotencyKey: "teste-evt-1",
      payload: { credentialRef: REF }, correlationId: "corr-evt-teste", configVersion: version, actorUserId: userId,
    }));
    assert.equal(created.statusCode, 201, created.body);
    const testJob = created.json().id;
    const repeated = await enqueue(app, jobBody({
      kind: "RFB_TOKEN_TEST", environment: "homologacao", baseCnpj: ROOT, idempotencyKey: "teste-evt-1",
      payload: { credentialRef: REF }, correlationId: "corr-evt-teste", configVersion: version, actorUserId: userId,
    }));
    assert.equal(repeated.statusCode, 200, "repetição idempotente não gera evento");
    const testLease = await claimed(["RFB_TOKEN_TEST"], "homologacao", ROOT);
    assert.equal((await jobOp(app, testJob, "heartbeat", holder(testLease))).statusCode, 200);
    assert.equal((await jobOp(app, testJob, "checkpoint", { ...holder(testLease), step: "TOKEN" })).statusCode, 200);
    const reservation = await post("/rfb-token/reservations",
      { environment: "homologacao", credentialRef: REF, holder: "worker-evt-1" }, "corr-evt-teste");
    assert.equal(reservation.statusCode, 201, reservation.body);
    const outcome = await post(`/rfb-token/reservations/${reservation.json().reservationId}/outcome`,
      { outcome: "ISSUED", holder: "worker-evt-1" }, "corr-evt-teste");
    assert.equal(outcome.statusCode, 200, outcome.body);
    const done = await jobOp(app, testJob, "complete", { ...holder(testLease), result: { codigo: "OK", httpStatus: 200 } });
    assert.equal(done.statusCode, 200, done.body);
    // 4. Consulta: solicitada, aberta, situação consultada (sem evento), concluída, ingerida.
    const sync = await createSync(app, syncBody({
      environment: "homologacao", credentialRef: REF, baseCnpj: ROOT, idempotencyKey: "sync-evt-1",
      correlationId: "corr-evt-sync", configVersion: version, actorUserId: userId,
    }));
    assert.equal(sync.statusCode, 201, sync.body);
    const { jobId, requestId } = sync.json();
    let lease = await claimed(["SYNC_FEED"], "homologacao", ROOT);
    assert.equal((await syncOp(app, jobId, "open-intent", holder(lease))).statusCode, 200);
    assert.equal((await transition(jobId, lease, "OPENED", { ticket: "tq-evt-1", etaSeconds: -1, delaySeconds: 30 }))
      .statusCode, 200);
    await makeDue(pg, url, jobId);
    lease = await claimed(["SYNC_FEED"], "homologacao", ROOT);
    assert.equal((await transition(jobId, lease, "POLLED", { situacao: "EM_PROCESSAMENTO", delaySeconds: 30 }))
      .statusCode, 200);
    await makeDue(pg, url, jobId);
    lease = await claimed(["SYNC_FEED"], "homologacao", ROOT);
    assert.equal((await transition(jobId, lease, "SITUACAO_CONCLUIDA")).statusCode, 200);
    lease = await claimed(["SYNC_FEED"], "homologacao", ROOT);
    const promoted = await app.inject({
      method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: {
        ...batchBody({
          requestId, environment: "homologacao", baseCnpj: ROOT, origin: "RFB_DEBITOS", sha256: sha("evt-lote"),
          rawRef: `rfb/homologacao/${ROOT}/debitos/${sha("evt-lote")}.json`, rawBytes: 64,
        }),
        lease: { jobId, owner: lease.leaseOwner, version: lease.version },
      },
    });
    assert.equal(promoted.statusCode, 201, promoted.body);
    // 5. Leituras e claim vazio não geram evento.
    const before = await lastId();
    await app.inject({ method: "GET", url: `/internal/v1/syncs/${jobId}?environment=homologacao&baseCnpj=${ROOT}`,
      headers: AUTH });
    await app.inject({ method: "GET", url: `/internal/v1/jobs/${testJob}?environment=homologacao&baseCnpj=${ROOT}`,
      headers: AUTH });
    await app.inject({ method: "GET", url: "/internal/v1/rfb-events", headers: AUTH });
    await app.inject({ method: "GET", url: "/internal/v1/rfb-config/history", headers: AUTH });
    assert.equal((await claim(app, { workerId: "w-vazio", kinds: ["SYNC_FEED"], environment: "producao" })).statusCode,
      204);
    assert.equal(await lastId(), before, "leitura ou claim vazio gravou evento");

    const rows = await since(start);
    const shape = rows.map(({ tipo, origem, codigo, resultado, correlationId, ambiente }) =>
      ({ tipo, origem, codigo, resultado, correlationId, ambiente }));
    assert.deepEqual(shape, [
      { tipo: "CONFIG_ALTERADA", origem: "api", codigo: "ENDERECOS", resultado: "SUCESSO",
        correlationId: "corr-evt-config", ambiente: "homologacao" },
      { tipo: "CREDENCIAL_ALTERADA", origem: "api", codigo: "ATIVADA", resultado: "SUCESSO",
        correlationId: "corr-evt-cred", ambiente: "homologacao" },
      { tipo: "TESTE_SOLICITADO", origem: "api", codigo: "SOLICITADO", resultado: "PENDENTE",
        correlationId: "corr-evt-teste", ambiente: "homologacao" },
      { tipo: "TOKEN_DESFECHO", origem: "worker", codigo: "ISSUED", resultado: "SUCESSO",
        correlationId: "corr-evt-teste", ambiente: "homologacao" },
      { tipo: "TESTE_CONCLUIDO", origem: "worker", codigo: "OK", resultado: "SUCESSO",
        correlationId: "corr-evt-teste", ambiente: "homologacao" },
      { tipo: "CONSULTA_SOLICITADA", origem: "api", codigo: "DEBITOS", resultado: "PENDENTE",
        correlationId: "corr-evt-sync", ambiente: "homologacao" },
      { tipo: "CONSULTA_ESTADO", origem: "worker", codigo: "OPENED", resultado: "SUCESSO",
        correlationId: "corr-evt-sync", ambiente: "homologacao" },
      { tipo: "CONSULTA_ESTADO", origem: "worker", codigo: "SITUACAO_CONCLUIDA", resultado: "SUCESSO",
        correlationId: "corr-evt-sync", ambiente: "homologacao" },
      { tipo: "CONSULTA_INGERIDA", origem: "worker", codigo: "PROMOVIDA", resultado: "SUCESSO",
        correlationId: "corr-evt-sync", ambiente: "homologacao" },
    ]);
    const [config, credential, asked, token, concluded, syncAsked, opened, remoteDone, ingested] = rows;
    assert.equal(config.versaoConfig, version);
    assert.equal(config.atorId, userId);
    assert.equal(config.jobId, null);
    assert.equal(credential.empresaId, companyId);
    assert.equal(credential.atorId, userId);
    for (const row of [asked, concluded, syncAsked, opened, remoteDone, ingested]) {
      assert.equal(row.versaoConfig, version);
      assert.equal(row.empresaId, companyId, "raiz com uma só empresa resolve o empresaId");
    }
    assert.equal(asked.jobId, testJob);
    assert.equal(asked.atorId, userId);
    assert.equal(syncAsked.atorId, userId);
    assert.equal(concluded.jobId, testJob);
    assert.equal(opened.jobId, jobId);
    assert.ok(Number.isInteger(token.duracaoMs) && token.duracaoMs >= 0);
    assert.ok(Number.isInteger(concluded.duracaoMs) && concluded.duracaoMs >= 0);
    assert.ok(Number.isInteger(remoteDone.duracaoMs) && remoteDone.duracaoMs >= 0);
    // Nenhuma coluna carrega a raiz, o ticket, a referência da credencial ou o host.
    const dump = JSON.stringify(rows);
    for (const secret of [ROOT, "tq-evt-1", REF, "WXYZ", "receitafederal"]) assert.ok(!dump.includes(secret), secret);
  });

  test("raiz compartilhada por duas empresas: empresaId nulo; demo nunca gera evento", async () => {
    const start = await lastId();
    const shared = await createSync(app, syncBody({ environment: "producao", credentialRef: "cred-evt-shared",
      baseCnpj: SHARED_ROOT, idempotencyKey: "sync-evt-shared" }));
    assert.equal(shared.statusCode, 201, shared.body);
    const demo = await createSync(app, syncBody({ environment: "demo", baseCnpj: ROOT, idempotencyKey: "sync-evt-demo" }));
    assert.equal(demo.statusCode, 201, demo.body);
    const lease = await claimed(["SYNC_FEED"], "demo", ROOT);
    assert.equal((await syncOp(app, demo.json().jobId, "open-intent", holder(lease))).statusCode, 200);
    assert.equal((await transition(demo.json().jobId, lease, "OPENED", { ticket: "tq-demo", etaSeconds: -1,
      delaySeconds: 30 })).statusCode, 200);
    const rows = await since(start);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tipo, "CONSULTA_SOLICITADA");
    assert.equal(rows[0].ambiente, "producao");
    assert.equal(rows[0].empresaId, null);
    assert.equal(rows[0].atorId, null);
    assert.equal(rows[0].versaoConfig, 1, "job sem configVersion usa a versão 1");
  });
});

describe("SPEC 06F-3 · estados de consulta, adiamento e falha", () => {
  test("RATE_LIMITED = PENDENTE; cota bloqueada no open-intent = COTA_ESGOTADA; DOWNLOAD_RETRY só se o código muda", async () => {
    const { key, ref } = scope();
    const start = await lastId();
    const sync = (await createSync(app, syncBody({ environment: "producao", credentialRef: ref, baseCnpj: ROOT,
      idempotencyKey: key }))).json();
    let lease = await claimed(["SYNC_FEED"], "producao", ROOT);
    assert.equal((await syncOp(app, sync.jobId, "open-intent", holder(lease))).statusCode, 200);
    assert.equal((await transition(sync.jobId, lease, "RATE_LIMITED", { retryAfterSeconds: 600 })).statusCode, 200);
    await makeDue(pg, url, sync.jobId);
    lease = await claimed(["SYNC_FEED"], "producao", ROOT);
    const blocked = await syncOp(app, sync.jobId, "open-intent", holder(lease));
    assert.equal(blocked.statusCode, 409, blocked.body);
    assert.equal(blocked.json().code, "QUOTA_EXHAUSTED");
    const rows = (await since(start)).map(({ tipo, codigo, resultado }) => ({ tipo, codigo, resultado }));
    assert.deepEqual(rows, [
      { tipo: "CONSULTA_SOLICITADA", codigo: "DEBITOS", resultado: "PENDENTE" },
      { tipo: "CONSULTA_ESTADO", codigo: "RATE_LIMITED", resultado: "PENDENTE" },
      { tipo: "CONSULTA_ESTADO", codigo: "COTA_ESGOTADA", resultado: "PENDENTE" },
    ]);

    // Download: a mesma falha repetida não gera ruído; um código novo gera; recusa terminal = FALHA.
    const other = scope();
    const conc = (await createSync(app, syncBody({ environment: "producao", credentialRef: other.ref, baseCnpj: ROOT,
      idempotencyKey: other.key }))).json();
    lease = await claimed(["SYNC_FEED"], "producao", ROOT);
    await syncOp(app, conc.jobId, "open-intent", holder(lease));
    await transition(conc.jobId, lease, "OPENED", { ticket: "tq-evt-dl", etaSeconds: -1, delaySeconds: 30 });
    await makeDue(pg, url, conc.jobId);
    lease = await claimed(["SYNC_FEED"], "producao", ROOT);
    await transition(conc.jobId, lease, "SITUACAO_CONCLUIDA");
    const mark = await lastId();
    for (const code of ["RFB_DOWNLOAD_INDISPONIVEL", "RFB_DOWNLOAD_INDISPONIVEL", "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO"]) {
      lease = await claimed(["SYNC_FEED"], "producao", ROOT);
      const retried = await transition(conc.jobId, lease, "DOWNLOAD_RETRY", { errorCode: code, delaySeconds: 60 });
      assert.equal(retried.statusCode, 200, retried.body);
      await makeDue(pg, url, conc.jobId);
    }
    lease = await claimed(["SYNC_FEED"], "producao", ROOT);
    assert.equal((await transition(conc.jobId, lease, "DOWNLOAD_REJECTED", { errorCode: "ARQUIVO_INVALIDO" }))
      .statusCode, 200);
    const download = await since(mark);
    assert.deepEqual(download.map(({ codigo, resultado }) => ({ codigo, resultado })), [
      { codigo: "RFB_DOWNLOAD_INDISPONIVEL", resultado: "PENDENTE" },
      { codigo: "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO", resultado: "PENDENTE" },
      { codigo: "ARQUIVO_INVALIDO", resultado: "FALHA" },
    ]);
    assert.ok(download.every((row) => row.tipo === "CONSULTA_ESTADO"), "transition não duplica com JOB_FALHOU");
    assert.ok(Number.isInteger(download[2].duracaoMs) && download[2].duracaoMs >= 0, "terminal mede desde a abertura");
  });

  test("fail que reenfileira: JOB_ADIADO só quando o código muda; terminal = JOB_FALHOU; JOB_ABANDONED na persistência", async () => {
    const { key, ref } = scope();
    const sync = (await createSync(app, syncBody({ environment: "producao", credentialRef: ref, baseCnpj: ROOT,
      idempotencyKey: key, correlationId: "corr-evt-fail" }))).json();
    const start = await lastId();
    for (const [code, retryable] of [["RFB_CONFIG_INDISPONIVEL", true], ["RFB_CONFIG_INDISPONIVEL", true],
      ["SERVICE_UNAVAILABLE", true], ["RFB_CREDENCIAL_INDISPONIVEL", false]]) {
      const lease = await claimed(["SYNC_FEED"], "producao", ROOT);
      const failed = await jobOp(app, sync.jobId, "fail", { ...holder(lease), errorCode: code, retryable });
      assert.equal(failed.statusCode, 200, failed.body);
      await makeDue(pg, url, sync.jobId);
    }
    const rows = await since(start);
    assert.deepEqual(rows.map(({ tipo, codigo, resultado, origem, correlationId }) =>
      ({ tipo, codigo, resultado, origem, correlationId })), [
      { tipo: "JOB_ADIADO", codigo: "RFB_CONFIG_INDISPONIVEL", resultado: "PENDENTE", origem: "worker",
        correlationId: "corr-evt-fail" },
      { tipo: "JOB_ADIADO", codigo: "SERVICE_UNAVAILABLE", resultado: "PENDENTE", origem: "worker",
        correlationId: "corr-evt-fail" },
      { tipo: "JOB_FALHOU", codigo: "RFB_CREDENCIAL_INDISPONIVEL", resultado: "FALHA", origem: "worker",
        correlationId: "corr-evt-fail" },
    ]);
    assert.ok(rows[2].duracaoMs >= 0);

    // Lease vencido sem tentativa restante (teste de conexão: uma tentativa) = JOB_ABANDONED, origem persistence.
    const test1 = (await enqueue(app, jobBody({ kind: "RFB_TOKEN_TEST", environment: "producao", baseCnpj: ROOT,
      idempotencyKey: "teste-evt-abandono", payload: { credentialRef: REF }, correlationId: "corr-evt-aband" })))
      .json();
    await claimed(["RFB_TOKEN_TEST"], "producao", ROOT);
    await expireLease(pg, url, test1.id);
    const mark = await lastId();
    assert.equal((await claim(app, { workerId: "worker-evt-2", kinds: ["RFB_TOKEN_TEST"], environment: "producao" }))
      .statusCode, 204);
    const abandoned = await since(mark);
    assert.equal(abandoned.length, 1);
    assert.deepEqual({ ...abandoned[0], id: undefined, duracaoMs: undefined }, {
      id: undefined, correlationId: "corr-evt-aband", origem: "persistence", tipo: "JOB_FALHOU", ambiente: "producao",
      versaoConfig: 1, jobId: test1.id, empresaId: companyId, atorId: null, codigo: "JOB_ABANDONED",
      resultado: "FALHA", duracaoMs: undefined,
    });
  });

  test("teste concluído com código fora do padrão vira INTERNAL/FALHA; fail de SAP_IMPORT não é evento da Receita", async () => {
    const created = (await enqueue(app, jobBody({ kind: "RFB_TOKEN_TEST", environment: "homologacao", baseCnpj: ROOT,
      idempotencyKey: "teste-evt-cod", payload: { credentialRef: REF } }))).json();
    const lease = await claimed(["RFB_TOKEN_TEST"], "homologacao", ROOT);
    const mark = await lastId();
    assert.equal((await jobOp(app, created.id, "complete", { ...holder(lease), result: { codigo: "texto livre <x>" } }))
      .statusCode, 200);
    const [row] = await since(mark);
    assert.equal(row.tipo, "TESTE_CONCLUIDO");
    assert.equal(row.codigo, "INTERNAL");
    assert.equal(row.resultado, "FALHA");

    const sap = (await enqueue(app, jobBody({ kind: "SAP_IMPORT", environment: "producao", baseCnpj: ROOT,
      idempotencyKey: "sap-evt-1", payload: { draft: "x" } }))).json();
    const sapLease = await claimed(["SAP_IMPORT"], "producao", ROOT);
    const before = await lastId();
    assert.equal((await jobOp(app, sap.id, "fail", { ...holder(sapLease), errorCode: "X", retryable: false }))
      .statusCode, 200);
    assert.equal(await lastId(), before);
  });
});

describe("SPEC 06F-3 · atomicidade do evento", () => {
  test("fato revertido não deixa evento (falha no COMMIT depois do INSERT do evento)", async () => {
    const { key, ref } = scope();
    const sync = (await createSync(app, syncBody({ environment: "producao", credentialRef: ref, baseCnpj: ROOT,
      idempotencyKey: key }))).json();
    const lease = await claimed(["SYNC_FEED"], "producao", ROOT);
    await db(`CREATE FUNCTION evt_teste_reverte() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW."errorCode" = 'FORCAR_REVERSAO' THEN RAISE EXCEPTION 'reversao sintetica'; END IF; RETURN NEW; END $$`);
    await db(`CREATE CONSTRAINT TRIGGER evt_teste_reverte AFTER UPDATE ON "Job" DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION evt_teste_reverte()`);
    const mark = await lastId();
    try {
      const silenced = process.stderr.write;
      process.stderr.write = () => true;
      let failed;
      try {
        failed = await jobOp(app, sync.jobId, "fail", { ...holder(lease), errorCode: "FORCAR_REVERSAO", retryable: false });
      } finally {
        process.stderr.write = silenced;
      }
      assert.equal(failed.statusCode, 500, failed.body);
    } finally {
      await db(`DROP TRIGGER evt_teste_reverte ON "Job"`);
      await db(`DROP FUNCTION evt_teste_reverte()`);
    }
    assert.equal(await lastId(), mark, "evento sobreviveu ao fato revertido");
    const [job] = await db(`SELECT "state", "errorCode" FROM "Job" WHERE "id" = $1`, [sync.jobId]);
    assert.equal(job.state, "RUNNING");
  });

  test("INSERT do evento falhando não muda o desfecho do token, a abertura nem o complete; log só com tipo, causa e correlationId", async () => {
    await db(`CREATE FUNCTION evt_teste_recusa() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'recusa sintetica ${"isca-evento-123"}'; END $$`);
    await db(`CREATE TRIGGER evt_teste_recusa BEFORE INSERT ON "RfbEvent" FOR EACH ROW EXECUTE FUNCTION evt_teste_recusa()`);
    const lines = [];
    const original = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => {
      lines.push(String(chunk));
      return typeof rest.at(-1) === "function" ? (rest.at(-1)(), true) : true;
    };
    const mark = await lastId();
    let reservationId;
    let sync;
    let testJob;
    try {
      const ref = `rfb-${"f".repeat(32)}`;
      const reservation = await post("/rfb-token/reservations",
        { environment: "producao", credentialRef: ref, holder: "worker-evt-x" }, "corr-evt-falha-token");
      assert.equal(reservation.statusCode, 201, reservation.body);
      reservationId = reservation.json().reservationId;
      const outcome = await post(`/rfb-token/reservations/${reservationId}/outcome`,
        { outcome: "FAILED", holder: "worker-evt-x" }, "corr-evt-falha-token");
      assert.equal(outcome.statusCode, 200, outcome.body);

      const s = scope();
      sync = (await createSync(app, syncBody({ environment: "producao", credentialRef: s.ref, baseCnpj: ROOT,
        idempotencyKey: s.key, correlationId: "corr-evt-falha-sync" }))).json();
      assert.ok(sync.jobId, "criação segue sem o evento");
      const lease = await claimed(["SYNC_FEED"], "producao", ROOT);
      assert.equal((await syncOp(app, sync.jobId, "open-intent", holder(lease))).statusCode, 200);
      // O worker repassa o correlationId do job no cabeçalho (ContextVar do Python).
      const opened = await post(`/syncs/${sync.jobId}/transition`, { ...holder(lease), outcome: "OPENED",
        ticket: "tq-evt-falha", etaSeconds: -1, delaySeconds: 30 }, "corr-evt-falha-sync");
      assert.equal(opened.statusCode, 200, opened.body);

      testJob = (await enqueue(app, jobBody({ kind: "RFB_TOKEN_TEST", environment: "producao", baseCnpj: ROOT,
        idempotencyKey: "teste-evt-falha", payload: { credentialRef: ref } }))).json().id;
      const testLease = await claimed(["RFB_TOKEN_TEST"], "producao", ROOT);
      assert.equal((await jobOp(app, testJob, "complete", { ...holder(testLease), result: { codigo: "OK" } }))
        .statusCode, 200);
    } finally {
      process.stderr.write = original;
      await db(`DROP TRIGGER evt_teste_recusa ON "RfbEvent"`);
      await db(`DROP FUNCTION evt_teste_recusa()`);
    }
    assert.equal(await lastId(), mark);
    const [token] = await db(`SELECT "outcome" FROM "RfbTokenReservation" WHERE "id" = $1`, [reservationId]);
    assert.equal(token.outcome, "FAILED");
    const [request] = await db(`SELECT s."state", s."ticket" FROM "SyncRequest" s JOIN "Job" j ON j."syncRequestId" = s."id"
      WHERE j."id" = $1`, [sync.jobId]);
    assert.deepEqual(request, { state: "PENDENTE", ticket: "tq-evt-falha" });
    const [job] = await db(`SELECT "state" FROM "Job" WHERE "id" = $1`, [testJob]);
    assert.equal(job.state, "SUCCEEDED");

    const log = lines.join("");
    assert.ok(!log.includes("isca-evento-123"), "log contém a mensagem do banco");
    const entries = log.trim().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.event === "rfb_event_failed");
    assert.deepEqual(entries.map((entry) => entry.tipo),
      ["TOKEN_DESFECHO", "CONSULTA_SOLICITADA", "CONSULTA_ESTADO", "TESTE_SOLICITADO", "TESTE_CONCLUIDO"]);
    for (const entry of entries) {
      assert.deepEqual(Object.keys(entry).sort(), ["cause", "correlationId", "event", "tipo"]);
      assert.match(entry.cause, /^[A-Z0-9_]{1,32}$/);
    }
    assert.equal(entries[0].correlationId, "corr-evt-falha-token");
    assert.equal(entries[2].correlationId, "corr-evt-falha-sync");
  });
});

describe("SPEC 06F-3 · GET /internal/v1/rfb-events", () => {
  const list = (query = "") => app.inject({ method: "GET", url: `/internal/v1/rfb-events${query}`, headers: AUTH });

  test("ordem decrescente por id, cursor exclusivo, filtros e limite; campos do contrato apenas", async () => {
    const all = (await list("?limit=50")).json();
    assert.ok(all.items.length >= 10);
    const ids = all.items.map((item) => item.id);
    assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
    assert.deepEqual(Object.keys(all.items[0]).sort(), [
      "ambiente", "atorId", "codigo", "correlationId", "duracaoMs", "empresaId", "httpStatus", "id", "jobId", "motivo",
      "ocorridoEm", "origem", "resultado", "tipo", "versaoConfig",
    ]);
    const first = (await list("?limit=2")).json();
    assert.equal(first.items.length, 2);
    assert.equal(first.next, first.items[1].id);
    const second = (await list(`?limit=2&before=${first.next}`)).json();
    assert.ok(second.items.every((item) => item.id < first.next));
    const tipo = (await list("?tipo=CONFIG_ALTERADA")).json();
    assert.ok(tipo.items.length >= 1 && tipo.items.every((item) => item.tipo === "CONFIG_ALTERADA"));
    const amb = (await list("?environment=producao&resultado=FALHA")).json();
    assert.ok(amb.items.every((item) => item.ambiente === "producao" && item.resultado === "FALHA"));
    const corr = (await list("?correlationId=corr-evt-teste")).json();
    assert.deepEqual(corr.items.map((item) => item.tipo), ["TESTE_CONCLUIDO", "TOKEN_DESFECHO", "TESTE_SOLICITADO"]);
    const job = corr.items[0].jobId;
    assert.ok((await list(`?jobId=${job}`)).json().items.every((item) => item.jobId === job));
    assert.ok((await list(`?empresaId=${companyId}`)).json().items.every((item) => item.empresaId === companyId));
    const last = (await list(`?limit=50&before=1`)).json();
    assert.deepEqual(last, { items: [], next: null });
  });

  test("filtro fora do contrato = 400 INVALID; sem token = 401", async () => {
    for (const query of ["?limit=0", "?limit=51", "?environment=demo", "?tipo=OUTRO", "?resultado=OK", "?jobId=x",
      "?before=0", "?correlationId=com%20espaco"]) {
      const response = await list(query);
      assert.equal(response.statusCode, 400, query);
      assert.equal(response.json().code, "INVALID");
    }
    const anonymous = await app.inject({ method: "GET", url: "/internal/v1/rfb-events" });
    assert.equal(anonymous.statusCode, 401);
  });
});
