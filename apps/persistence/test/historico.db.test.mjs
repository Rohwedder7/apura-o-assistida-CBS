// SPEC 02H-S3/S4/S5 · backfill, reprocessamento da quarentena e leitura tipada vigente em PostgreSQL real
// (CBS_TEST_DATABASE_URL). Somente dados sintéticos (raízes 97xxxxxx, chaves SINT-*); nenhuma chamada à Receita.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, batchBody, claim, createDatabase, createSync, enqueue, jobBody, makeDue, prismaCli, server, sha,
  syncBody, syncOp, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_historico_jobs");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const fresh = () => `97${String((seq += 1)).padStart(6, "0")}`;
const post = (path, payload) => app.inject({ method: "POST", url: `/internal/v1${path}`, headers: AUTH, payload });
const get = (path) => app.inject({ method: "GET", url: `/internal/v1${path}`, headers: AUTH });
const coverage = { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
  reviewer: null, basedOnSeq: null };
const OLD_DEBITO = "rfb-1.0.0.b7e342c316e7";
const CUR_DEBITO = "rfb-1.0.0.29bcfeed8a68";
const SCHEMAS = { DEBITOS: CUR_DEBITO, CREDITOS: "rfb-1.0.0.1cf0d4578584", PAGAMENTOS: "rfb-1.0.0.7988a96e7b64",
  RECOLHIMENTOS: "rfb-1.0.0.09466e761091" };
const GERADO = "2026-08-27T14:48:05.123456Z";
const DEBITOS = [["DEBITO_APURADO", "apurado"], ["DEBITO_SALDO", "saldoDevedor"], ["DEBITO_EXTINTO", "extinto"],
  ["DEBITO_EXCEDENTE", "excedente"], ["DEBITO_INEXIGIVEL", "inexigivel"], ["DEBITO_SUSPENSO", "suspenso"],
  ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado"]];

function assertCode(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.json().code, code);
}

function registro(ordinal, { chave = "SINT-02H-S3-1", documento = 55, atualizacao = "2026-08-13T21:19:16.123456Z",
  apurado = "70.00", saldoDevedor = "70.00", extinto = null } = {}) {
  return {
    ordinal, pa: "2026-06", origem: 0, documento, chave, emissao: "2026-06-03T04:53:58Z",
    registro: "2026-08-13T21:19:16Z", atualizacao, sourcePointer: `/apuracao/0/debitos/${ordinal - 1}`,
    valores: { apurado, saldoDevedor, extinto, excedente: null, inexigivel: null, suspenso: null, pgtoAntecipado: null },
  };
}

function items(registros, metrics = DEBITOS) {
  let ordinal = 0;
  return registros.flatMap((item) => metrics.map(([metric, key]) => {
    ordinal += 1;
    const value = item.valores[key];
    return {
      ordinal, key: `of1:${item.origem}:${item.documento}:${item.chave}`, amount: value ?? "0.00", pa: item.pa, metric,
      originAt: item.atualizacao, originSource: "ATUALIZADO_EM", origem: item.origem, documento: item.documento,
      documentKey: item.chave, sourcePointer: `${item.sourcePointer}/cbs/${key}`,
      valueSource: value === null ? "OMITIDO_ZERO" : "INFORMADO",
      attributes: { emissao: item.emissao, registro: item.registro },
    };
  }));
}

/** Declaração da ingestão sobre a vigente do escopo (concorrência otimista da 02C). */
async function declaration(base, feed = "DEBITOS") {
  const current = (await get(`/coverage/current?environment=demo&baseCnpj=${base}&feed=${feed}`)).json().declaration;
  return { ...coverage, basedOnSeq: current?.seq ?? null };
}

const arquivo = (base, registros, ticket = `tq-${base}`) => ({
  tiqueteSolicitacao: ticket, ni: base, niInformado: base, niConsumidor: "01234567890", geradoEm: GERADO, registros,
});

async function request(base, ticket = `tq-${base}`, feed = "DEBITOS") {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt", "ticket") VALUES ($1, 'demo', $5, $2, $6::"Feed", $3, 'DONE', now(), $4) RETURNING "id"`,
    [randomUUID(), base, randomUUID(), ticket, `cred-02h-${(seq += 1)}`, feed]);
  return rows[0].id;
}

/** Lote oficial promovido sem lease. historico = null simula o lote anterior à 02H (pendente de backfill). */
async function promote(base, registros, { historico = null, schemaVersion = CUR_DEBITO, seed = randomUUID() } = {}) {
  const requestId = await request(base);
  const sha256 = sha(`${base}-${seed}`);
  const payload = batchBody({
    requestId, baseCnpj: base, origin: "RFB_DEBITOS", sha256, schemaVersion, generatedAt: GERADO,
    recordCount: registros.length, items: items(registros), coverage: await declaration(base),
    rawRef: `rfb/demo/${base}/debitos/${sha256}.json`,
    rawBytes: 100, ...(historico ? { historico } : {}),
  });
  const response = await post("/source-batches", payload);
  assert.equal(response.statusCode, 201, response.body);
  return { requestId, batchId: response.json().id, sha256 };
}

async function claimKind(base, kind, workerId = "worker-hist-1") {
  const response = await claim(app, { workerId, kinds: [kind], environment: "demo", baseCnpj: base });
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  return { job, lease: { jobId: job.id, owner: job.leaseOwner, version: job.version },
    holder: { leaseOwner: job.leaseOwner, version: job.version } };
}

const jobRow = async (id) => (await db(`SELECT "kind", "state", "errorCode", "retryable", "result", "idempotencyKey",
  "payload" FROM "Job" WHERE "id" = $1`, [id]))[0];

describe("02H-S3 · backfill dos lotes oficiais sem histórico", () => {
  test("lote com código retirado: pendente, um job por lote, contexto, gravação BACKFILL com knownAt = capturedAt; segunda execução não grava", async () => {
    const base = fresh();
    const antigo = [registro(1, { documento: 64 }), registro(2, { chave: "SINT-02H-S3-2", extinto: "1.00" })];
    const old = await promote(base, antigo, { schemaVersion: OLD_DEBITO });
    const novo = [registro(1, { chave: "SINT-02H-S3-9" })];
    await promote(base, novo, { historico: arquivo(base, novo) });
    // Lote sint-2 (sem forma oficial) fica fora do backfill.
    const sint = await request(base);
    assert.equal((await post("/source-batches", batchBody({ requestId: sint, baseCnpj: base, sha256: sha(`${base}-sint`) })))
      .statusCode, 201);

    let status = (await get(`/rfb-history/status?environment=demo&baseCnpj=${base}`)).json();
    assert.deepEqual(status.pendentes, { total: 1, loteIds: [old.batchId] });

    const first = await post("/rfb-history/backfill-jobs", { environment: "demo", baseCnpj: base });
    assert.equal(first.statusCode, 202, first.body);
    const [created] = first.json().jobs;
    assert.deepEqual({ ...created, jobId: undefined }, { jobId: undefined, batchId: old.batchId, created: true });
    const again = await post("/rfb-history/backfill-jobs", { environment: "demo", baseCnpj: base });
    assert.equal(again.statusCode, 200, again.body);
    assert.deepEqual(again.json().jobs, [{ ...created, created: false }]);
    assert.equal((await jobRow(created.jobId)).idempotencyKey, `backfill:${old.batchId}:1`);

    const { lease, holder } = await claimKind(base, "RFB_BACKFILL");
    const context = await post(`/rfb-history/jobs/${lease.jobId}/context`, holder);
    assert.equal(context.statusCode, 200, context.body);
    assert.deepEqual(context.json(), {
      kind: "RFB_BACKFILL", batchId: old.batchId, requestId: old.requestId, feed: "DEBITOS",
      rawRef: `rfb/demo/${base}/debitos/${old.sha256}.json`, sha256: old.sha256, schemaVersion: OLD_DEBITO,
      ticket: `tq-${base}`,
    });

    const written = await post("/rfb-history/backfill", { lease, batchId: old.batchId, historico: arquivo(base, antigo) });
    assert.equal(written.statusCode, 201, written.body);
    assert.deepEqual(written.json(), { batchId: old.batchId, resultado: "GRAVADO" });
    const [file] = await db(`SELECT a."escritaPor", a."schemaVersion", a."registros", a."knownAt" = b."capturedAt" AS "mesmoInstante",
      (SELECT bool_and(d."knownAt" = b."capturedAt") FROM "RfbDebitoVersao" AS d WHERE d."batchId" = b."id") AS "linhas",
      (SELECT array_agg(d."documento" ORDER BY d."ordinal") FROM "RfbDebitoVersao" AS d WHERE d."batchId" = b."id") AS "docs"
      FROM "RfbArquivo" AS a JOIN "SourceBatch" AS b ON b."id" = a."batchId" WHERE a."batchId" = $1`, [old.batchId]);
    assert.deepEqual(file, { escritaPor: "BACKFILL", schemaVersion: OLD_DEBITO, registros: 2, mesmoInstante: true,
      linhas: true, docs: [64, 55] });
    const job = await jobRow(lease.jobId);
    assert.deepEqual([job.state, job.result], ["SUCCEEDED", { batchId: old.batchId }]);

    // Replay do mesmo POST (job já concluído) e nova rodada: nada é gravado de novo.
    const replay = await post("/rfb-history/backfill", { lease, batchId: old.batchId, historico: arquivo(base, antigo) });
    assert.deepEqual([replay.statusCode, replay.json().resultado], [200, "EXISTENTE"]);
    const none = await post("/rfb-history/backfill-jobs", { environment: "demo", baseCnpj: base });
    assert.deepEqual([none.statusCode, none.json().jobs], [200, []]);
    assert.equal((await db(`SELECT count(*)::int AS n FROM "RfbDebitoVersao" WHERE "batchId" = $1`, [old.batchId]))[0].n, 2);

    // Banco misto (INGESTAO + BACKFILL + sint-2): nada pendente e paridade EAV × tipado sem diferença.
    status = (await get(`/rfb-history/status?environment=demo&baseCnpj=${base}`)).json();
    assert.deepEqual(status.pendentes, { total: 0, loteIds: [] });
    assert.deepEqual(status.concluidos, { INGESTAO: 1, BACKFILL: 1, REPROCESSAMENTO: 0 });
    assert.deepEqual(status.paridade, { conferidos: 2, divergentes: 0, loteIds: [] });
    assert.equal(status.jobs.RFB_BACKFILL.SUCCEEDED, 1);
    assert.doesNotMatch(JSON.stringify(status), /01234567890|tq-/, "nem NI nem tíquete no status");
  });

  test("segundo job do mesmo lote só conclui; lote inexistente = 404 e de outro escopo = SCOPE_MISMATCH", async () => {
    const base = fresh();
    const lote = [registro(1)];
    const old = await promote(base, lote);
    assert.equal((await post("/rfb-history/backfill-jobs", { environment: "demo", baseCnpj: base })).statusCode, 202);
    const first = await claimKind(base, "RFB_BACKFILL");
    assertCode(await post("/rfb-history/backfill", { lease: first.lease, batchId: randomUUID(), historico: arquivo(base, lote) }),
      404, "NOT_FOUND");
    const other = fresh();
    const foreign = await promote(other, lote);
    assertCode(await post("/rfb-history/backfill", { lease: first.lease, batchId: foreign.batchId,
      historico: arquivo(other, lote) }), 409, "SCOPE_MISMATCH");
    assert.equal((await post("/rfb-history/backfill", { lease: first.lease, batchId: old.batchId,
      historico: arquivo(base, lote) })).statusCode, 201);
    // Job concorrente criado fora da rota (corrida residual): encontra o histórico gravado e só conclui.
    await db(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload",
      "updatedAt") VALUES (gen_random_uuid(), 'RFB_BACKFILL', 'demo', $1, $2, $3, $4::jsonb, now())`,
    [base, `backfill:${old.batchId}:9`, sha("x"), JSON.stringify({ batchId: old.batchId })]);
    const second = await claimKind(base, "RFB_BACKFILL");
    const done = await post("/rfb-history/backfill", { lease: second.lease, batchId: old.batchId, historico: arquivo(base, lote) });
    assert.deepEqual([done.statusCode, done.json().resultado], [200, "EXISTENTE"]);
    assert.equal((await jobRow(second.lease.jobId)).state, "SUCCEEDED");
    assert.equal((await db(`SELECT count(*)::int AS n FROM "RfbArquivo" WHERE "batchId" = $1`, [old.batchId]))[0].n, 1);
  });

  test("paridade divergente e bruto ausente viram drift BACKFILL terminal sem gravar; nova rodada cria outro job", async () => {
    const base = fresh();
    const lote = [registro(1, { apurado: "70.00" })];
    const old = await promote(base, lote);
    await post("/rfb-history/backfill-jobs", { environment: "demo", baseCnpj: base });
    const first = await claimKind(base, "RFB_BACKFILL");
    const divergent = await post("/rfb-history/backfill", { lease: first.lease, batchId: old.batchId,
      historico: arquivo(base, [registro(1, { apurado: "71.00" })]) });
    assert.equal(divergent.statusCode, 200, divergent.body);
    assert.deepEqual(divergent.json(), { batchId: old.batchId, resultado: "DRIFT", codigo: "PARIDADE_DIVERGENTE" });
    let job = await jobRow(first.lease.jobId);
    assert.deepEqual([job.state, job.errorCode, job.retryable], ["FAILED", "PARIDADE_DIVERGENTE", false]);
    assert.equal((await db(`SELECT count(*)::int AS n FROM "RfbArquivo" WHERE "batchId" = $1`, [old.batchId]))[0].n, 0);

    const retry = await post("/rfb-history/backfill-jobs", { environment: "demo", baseCnpj: base });
    assert.equal(retry.statusCode, 202, retry.body);
    assert.equal((await jobRow(retry.json().jobs[0].jobId)).idempotencyKey, `backfill:${old.batchId}:2`);
    const second = await claimKind(base, "RFB_BACKFILL");
    const missing = await post(`/rfb-history/jobs/${second.lease.jobId}/drift`, { ...second.holder, codigo: "BRUTO_AUSENTE" });
    assert.equal(missing.statusCode, 200, missing.body);
    job = await jobRow(second.lease.jobId);
    assert.deepEqual([job.state, job.errorCode], ["FAILED", "BRUTO_AUSENTE"]);
    const drifts = await db(`SELECT "etapa", "codigo", "schemaVersion", "sha256", "requestId"::text, "batchId"::text
      FROM "RfbSchemaDrift" WHERE "baseCnpj" = $1 ORDER BY "codigo"`, [base]);
    assert.deepEqual(drifts, [
      { etapa: "BACKFILL", codigo: "BRUTO_AUSENTE", schemaVersion: CUR_DEBITO, sha256: old.sha256, requestId: old.requestId,
        batchId: old.batchId },
      { etapa: "BACKFILL", codigo: "PARIDADE_DIVERGENTE", schemaVersion: CUR_DEBITO, sha256: old.sha256,
        requestId: old.requestId, batchId: old.batchId },
    ]);
    const status = (await get(`/rfb-history/status?environment=demo&baseCnpj=${base}`)).json();
    assert.deepEqual(status.drift, [{ etapa: "BACKFILL", codigo: "BRUTO_AUSENTE", total: 1 },
      { etapa: "BACKFILL", codigo: "PARIDADE_DIVERGENTE", total: 1 }]);
    assert.equal(status.pendentes.total, 1);
  });

  test("POST /jobs genérico recusa os tipos novos; código de drift fora do formato = 400", async () => {
    for (const kind of ["RFB_BACKFILL", "RFB_REPROCESS"]) {
      assertCode(await enqueue(app, jobBody({ kind, idempotencyKey: `generico-${kind}` })), 400, "INVALID");
    }
    assertCode(await post(`/rfb-history/jobs/${randomUUID()}/drift`, { leaseOwner: "w", version: 1, codigo: "minusculo" }),
      400, "INVALID");
    assertCode(await post(`/rfb-history/jobs/${randomUUID()}/context`, { leaseOwner: "w", version: 1 }), 404, "NOT_FOUND");
  });
});

// ---- S4 · reprocessamento da quarentena ----

async function rejected(base, { errorCode = "ARQUIVO_SCHEMA_INCOMPATIVEL", rawSeed = "bruto" } = {}) {
  const scope = { baseCnpj: base, credentialRef: `cred-${base}`, idempotencyKey: `chave-${base}` };
  const created = await createSync(app, syncBody(scope));
  assert.equal(created.statusCode, 201, created.body);
  const sync = created.json();
  const next = async (worker) => {
    const response = await claim(app, { workerId: worker, kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: base });
    assert.equal(response.statusCode, 200, response.body);
    return { leaseOwner: response.json().leaseOwner, version: response.json().version };
  };
  let lease = await next("w1");
  assert.equal((await syncOp(app, sync.jobId, "open-intent", lease)).statusCode, 200);
  assert.equal((await syncOp(app, sync.jobId, "transition", { ...lease, outcome: "OPENED", ticket: `tq-${base}`,
    etaSeconds: -1, delaySeconds: 30 })).statusCode, 200);
  await makeDue(pg, url, sync.jobId);
  lease = await next("w2");
  assert.equal((await syncOp(app, sync.jobId, "transition", { ...lease, outcome: "SITUACAO_CONCLUIDA" })).statusCode, 200);
  lease = await next("w3");
  const rawSha = sha(`${base}-${rawSeed}`);
  const fields = errorCode === "ARQUIVO_SCHEMA_INCOMPATIVEL"
    ? { rejectionPath: "/apuracao/0/debitos/0/documento", rejectedSha256: rawSha, schemaVersion: OLD_DEBITO } : {};
  const done = await syncOp(app, sync.jobId, "transition", { ...lease, outcome: "DOWNLOAD_REJECTED", errorCode, ...fields });
  assert.equal(done.statusCode, 200, done.body);
  return { jobId: sync.jobId, requestId: sync.requestId, rawSha };
}

const reprocess = (base, jobId, schemaVersions = SCHEMAS) => post("/rfb-history/reprocess-jobs",
  { environment: "demo", baseCnpj: base, jobId, schemaVersions });

async function promoteReprocess(base, quarantined, lease, registros, overrides = {}) {
  return post("/source-batches", batchBody({
    requestId: quarantined.requestId, baseCnpj: base, origin: "RFB_DEBITOS", sha256: quarantined.rawSha,
    schemaVersion: CUR_DEBITO, generatedAt: GERADO, recordCount: registros.length, items: items(registros),
    coverage: await declaration(base),
    rawRef: `rfb/demo/${base}/debitos/${quarantined.rawSha}.json`, rawBytes: 100, historico: arquivo(base, registros),
    lease, ...overrides,
  }));
}

describe("02H-S4 · reprocessamento da quarentena", () => {
  test("promove uma vez pelo lote com lease: REPROCESSAMENTO, solicitação e job original intactos, idempotente; arquivo antigo não vence", async () => {
    const base = fresh();
    // Versão mais nova do mesmo documento, conhecida antes do reprocessamento.
    const newer = [registro(1, { documento: 64, atualizacao: "2026-08-20T10:00:00Z", apurado: "200.00", saldoDevedor: "200.00" })];
    await promote(base, newer, { historico: arquivo(base, newer) });
    const quarantined = await rejected(base);
    const before = await db(`SELECT "state", "errorCode", "updatedAt" FROM "SyncRequest" WHERE "id" = $1`, [quarantined.requestId]);

    const first = await reprocess(base, quarantined.jobId);
    assert.equal(first.statusCode, 202, first.body);
    assert.deepEqual({ ...first.json(), jobId: undefined }, { jobId: undefined, requestId: quarantined.requestId,
      schemaVersion: CUR_DEBITO, created: true });
    const same = await reprocess(base, quarantined.jobId);
    assert.deepEqual([same.statusCode, same.json().jobId, same.json().created], [200, first.json().jobId, false]);
    assert.equal((await jobRow(first.json().jobId)).idempotencyKey, `reproc:${quarantined.requestId}:${CUR_DEBITO}`);

    const { lease, holder } = await claimKind(base, "RFB_REPROCESS");
    const context = (await post(`/rfb-history/jobs/${lease.jobId}/context`, holder)).json();
    assert.deepEqual(context, { kind: "RFB_REPROCESS", requestId: quarantined.requestId, feed: "DEBITOS",
      rejectedSha256: quarantined.rawSha, rejectionPath: "/apuracao/0/debitos/0/documento", schemaVersion: CUR_DEBITO,
      ticket: `tq-${base}` });

    const older = [registro(1, { documento: 64, apurado: "100.00", saldoDevedor: "100.00" })];
    // Guardas: hash diferente do bruto recusado e declaração COMPLETA são recusados.
    assertCode(await promoteReprocess(base, { ...quarantined, rawSha: sha("outro") }, lease, older), 409, "SCOPE_MISMATCH");
    assertCode(await promoteReprocess(base, quarantined, lease, older, { coverage: { ...coverage, state: "COMPLETA",
      baselineRef: "baseline-1", reviewer: "fiscal-1" } }), 400, "INVALID");
    const promoted = await promoteReprocess(base, quarantined, lease, older);
    assert.equal(promoted.statusCode, 201, promoted.body);
    const batchId = promoted.json().id;
    const [file] = await db(`SELECT a."escritaPor", a."knownAt" = b."capturedAt" AS "agora" FROM "RfbArquivo" AS a
      JOIN "SourceBatch" AS b ON b."id" = a."batchId" WHERE a."batchId" = $1`, [batchId]);
    assert.deepEqual(file, { escritaPor: "REPROCESSAMENTO", agora: true });
    assert.deepEqual(await db(`SELECT "state", "errorCode", "updatedAt" FROM "SyncRequest" WHERE "id" = $1`,
      [quarantined.requestId]), before, "a solicitação recusada fica como estava");
    const original = await jobRow(quarantined.jobId);
    assert.deepEqual([original.state, original.errorCode, original.result], ["FAILED", "ARQUIVO_SCHEMA_INCOMPATIVEL", null]);
    const job = await jobRow(lease.jobId);
    assert.deepEqual([job.state, job.result], ["SUCCEEDED", { batchId }]);
    const [declaration] = await db(`SELECT "state" FROM "FeedCoverage" WHERE "batchId" = $1`, [batchId]);
    assert.equal(declaration.state, "INDETERMINADA");

    // Replay do mesmo lote com o lease antigo = 200 sem gravar; repetir o pedido = mesmo job; outro schema = não elegível.
    assert.equal((await promoteReprocess(base, quarantined, lease, older)).statusCode, 200);
    assert.deepEqual([(await reprocess(base, quarantined.jobId)).statusCode], [200]);
    assertCode(await reprocess(base, quarantined.jobId, { ...SCHEMAS, DEBITOS: "rfb-1.0.0.ffffffffffff" }), 409, "NAO_ELEGIVEL");
    assert.equal((await db(`SELECT count(*)::int AS n FROM "SourceBatch" WHERE "requestId" = $1`, [quarantined.requestId]))[0].n, 1);

    // O arquivo antigo reprocessado (atualizacao menor) não vence a versão mais nova já conhecida.
    const snapshot = (await get(`/rfb-snapshot?environment=demo&baseCnpj=${base}&pa=2026-06&feed=DEBITOS`)).json();
    const apurado = snapshot.facts.find((fact) => fact.metric === "DEBITO_APURADO");
    assert.equal(apurado.amount, "200.00");

    // A listagem de sincronizações mostra a solicitação recusada com o lote reprocessado.
    const list = (await get(`/syncs?environment=demo&baseCnpj=${base}`)).json();
    const item = list.items.find((row) => row.jobId === quarantined.jobId);
    assert.deepEqual([item.jobState, item.resultBatchId, item.reprocessedBatchId], ["FAILED", null, batchId]);
  });

  test("ainda incompatível conclui com o resultado e drift REPROCESSAMENTO, sem lote; schema novo permite nova tentativa", async () => {
    const base = fresh();
    const quarantined = await rejected(base);
    const first = await reprocess(base, quarantined.jobId);
    const { lease, holder } = await claimKind(base, "RFB_REPROCESS");
    const outcome = await post(`/rfb-history/jobs/${lease.jobId}/drift`, { ...holder, codigo: "ARQUIVO_SCHEMA_INCOMPATIVEL",
      caminho: "/apuracao/0/debitos/0/origem" });
    assert.equal(outcome.statusCode, 200, outcome.body);
    const job = await jobRow(first.json().jobId);
    assert.deepEqual([job.state, job.result], ["SUCCEEDED", { codigo: "ARQUIVO_SCHEMA_INCOMPATIVEL",
      rejectionPath: "/apuracao/0/debitos/0/origem", schemaVersion: CUR_DEBITO }]);
    assert.deepEqual(await db(`SELECT "etapa", "codigo", "schemaVersion", "sha256", "batchId" FROM "RfbSchemaDrift"
      WHERE "requestId" = $1 ORDER BY "etapa"`, [quarantined.requestId]), [
      { etapa: "INGESTAO", codigo: "ARQUIVO_SCHEMA_INCOMPATIVEL", schemaVersion: OLD_DEBITO, sha256: quarantined.rawSha,
        batchId: null },
      { etapa: "REPROCESSAMENTO", codigo: "ARQUIVO_SCHEMA_INCOMPATIVEL", schemaVersion: CUR_DEBITO,
        sha256: quarantined.rawSha, batchId: null },
    ]);
    assert.equal((await db(`SELECT count(*)::int AS n FROM "SourceBatch" WHERE "baseCnpj" = $1`, [base]))[0].n, 0);
    assert.deepEqual([(await reprocess(base, quarantined.jobId)).statusCode], [200], "mesmo schema = mesmo job");
    const next = await reprocess(base, quarantined.jobId, { ...SCHEMAS, DEBITOS: "rfb-1.0.0.aaaaaaaaaaaa" });
    assert.deepEqual([next.statusCode, next.json().created], [202, true]);
  });

  test("elegibilidade: 404 fora do escopo; 409 com outro código, job não terminado ou sem hash", async () => {
    const base = fresh();
    const quarantined = await rejected(base);
    assertCode(await reprocess(fresh(), quarantined.jobId), 404, "NOT_FOUND");
    assertCode(await reprocess(base, randomUUID()), 404, "NOT_FOUND");
    const other = fresh();
    const scope = await rejected(other, { errorCode: "ARQUIVO_ESCOPO_DIVERGENTE" });
    assertCode(await reprocess(other, scope.jobId), 409, "NAO_ELEGIVEL");
    const running = fresh();
    const open = await createSync(app, syncBody({ baseCnpj: running, credentialRef: `cred-${running}`, idempotencyKey: running }));
    assertCode(await reprocess(running, open.json().jobId), 409, "NAO_ELEGIVEL");
  });

  test("lacuna da solicitação some no corte atual e continua visível no corte anterior ao reprocessamento", async () => {
    const base = fresh();
    const quarantined = await rejected(base);
    const [{ cut }] = await db(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "cut"`);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await reprocess(base, quarantined.jobId);
    const { lease } = await claimKind(base, "RFB_REPROCESS");
    assert.equal((await promoteReprocess(base, quarantined, lease, [registro(1)])).statusCode, 201);
    const evidence = (cutoff) => get(`/coverage/evidence?environment=demo&baseCnpj=${base}&pa=2026-06&metric=DEBITO_APURADO${
      cutoff ? `&cutoff=${cutoff}` : ""}`);
    const past = (await evidence(cut)).json();
    assert.deepEqual(past.gaps.map((gap) => gap.requestId), [quarantined.requestId]);
    const now = (await evidence()).json();
    assert.deepEqual(now.gaps, []);
  });

  test("evento do reprocessamento não conta como consulta no monitoramento", async () => {
    const [{ id }] = await db(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash",
      "payload", "updatedAt") VALUES (gen_random_uuid(), 'RFB_REPROCESS', 'homologacao', '97999999', 'reproc:mon', $1,
      '{}'::jsonb, now()) RETURNING "id"::text AS "id"`, [sha("mon")]);
    await db(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "versaoConfig", "jobId", "codigo",
      "resultado") VALUES ('corr-reproc', 'worker', 'CONSULTA_INGERIDA', 'homologacao', 1, $1, 'REPROCESSADA', 'SUCESSO'),
      ('corr-reproc', 'worker', 'CONSULTA_ESTADO', 'homologacao', 1, $1, 'REPROCESSAMENTO_INCOMPATIVEL', 'FALHA')`, [id]);
    const monitoring = (await get("/rfb-monitoring")).json();
    assert.equal(monitoring.ambientes.homologacao.ultimoSucesso, null);
    assert.equal(monitoring.ambientes.homologacao.ultimaFalha, null);
  });
});

// ---- S5 · leitura tipada vigente por corte de conhecimento ----

const current = (base, cutoff) => get(`/rfb-history/current?environment=demo&baseCnpj=${base}&feed=DEBITOS&pa=2026-06${
  cutoff ? `&corteConhecimento=${cutoff}` : ""}`);
const snapshotAt = (base, cutoff) => get(`/rfb-snapshot?environment=demo&baseCnpj=${base}&pa=2026-06&feed=DEBITOS${
  cutoff ? `&corteConhecimento=${cutoff}` : ""}`);
const clock = async () => (await db(
  `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`))[0].at;

/** Mesma seleção: cada métrica do registro vigente = fato vigente do snapshot; conflito do registro = algum da métrica. */
async function assertEquivalent(base, cutoff) {
  const typed = (await current(base, cutoff)).json().registros;
  const facts = (await snapshotAt(base, cutoff)).json().facts;
  assert.equal(facts.length, typed.length * DEBITOS.length);
  for (const record of typed) {
    const mine = facts.filter((fact) => fact.itemKey === record.itemKey);
    for (const [metric, key] of DEBITOS) {
      const fact = mine.find((candidate) => candidate.metric === metric);
      assert.equal(fact.amount, record.valores[key] ?? "0.00", `${record.itemKey} ${metric}`);
      assert.equal(fact.loteId, record.loteId);
    }
    assert.equal(record.conflitoVersao, mine.some((fact) => fact.conflitoVersao));
  }
  return typed;
}

describe("02H-S5 · leitura tipada vigente", () => {
  test("corte passado reproduz o estado; arquivo atrasado não vence; empate divergente = conflito; equivalente ao snapshot", async () => {
    const base = fresh();
    const v1 = [registro(1, { apurado: "100.00", saldoDevedor: "100.00" }), registro(2, { chave: "SINT-02H-S5-B" })];
    const first = await promote(base, v1, { historico: arquivo(base, v1) });
    const cut1 = await clock();
    const v2 = [registro(1, { atualizacao: "2026-08-20T10:00:00Z", apurado: "200.00", saldoDevedor: "200.00" })];
    const second = await promote(base, v2, { historico: arquivo(base, v2) });
    const cut2 = await clock();
    // Arquivo atrasado: atualizacao anterior, conhecido depois.
    const late = [registro(1, { atualizacao: "2026-08-01T00:00:00Z", apurado: "50.00", saldoDevedor: "50.00" })];
    await promote(base, late, { historico: arquivo(base, late) });

    const past = await assertEquivalent(base, cut1);
    assert.deepEqual(past.map((record) => [record.chave, record.valores.apurado, record.loteId]),
      [["SINT-02H-S3-1", "100.00", first.batchId], ["SINT-02H-S5-B", "70.00", first.batchId]]);
    const now = await assertEquivalent(base);
    assert.deepEqual(now.map((record) => [record.chave, record.valores.apurado, record.loteId, record.conflitoVersao]),
      [["SINT-02H-S3-1", "200.00", second.batchId, false], ["SINT-02H-S5-B", "70.00", first.batchId, false]]);
    assert.deepEqual(await assertEquivalent(base, cut2), now);

    // Empate de atualizacao com valor divergente: vence o conhecido antes e o registro sai com conflito.
    const tie = [registro(1, { atualizacao: "2026-08-20T10:00:00Z", apurado: "200.00", saldoDevedor: "150.00" })];
    await promote(base, tie, { historico: arquivo(base, tie) });
    const conflict = await assertEquivalent(base);
    assert.deepEqual(conflict[0].valores.saldoDevedor, "200.00");
    assert.equal(conflict[0].conflitoVersao, true);
    assert.equal(conflict[0].loteId, second.batchId);
  });

  test("escopo isolado: outra raiz não aparece; corte no futuro = 409; lote sem histórico fica fora", async () => {
    const base = fresh();
    const other = fresh();
    const lote = [registro(1)];
    await promote(base, lote, { historico: arquivo(base, lote) });
    await promote(other, [registro(1, { apurado: "9.00", saldoDevedor: "9.00" })], {
      historico: arquivo(other, [registro(1, { apurado: "9.00", saldoDevedor: "9.00" })]) });
    const mine = (await current(base)).json().registros;
    assert.deepEqual(mine.map((record) => record.valores.apurado), ["70.00"]);
    assertCode(await current(base, "2999-01-01T00:00:00Z"), 409, "CUTOFF_IN_FUTURE");
    const pending = fresh();
    await promote(pending, lote);
    assert.deepEqual((await current(pending)).json().registros, []);
  });
});

// ---- SPEC 04B · atualização posterior do crédito preserva a apropriação da versão anterior ----

const CREDITOS = [["CREDITO_APURADO", "apurado"], ["CREDITO_A_APROPRIAR", "aApropriar"], ["CREDITO_APROPRIADO", "apropriado"],
  ["CREDITO_UTILIZADO", "utilizado"], ["CREDITO_SALDO", "saldoCredor"], ["CREDITO_EXCEDENTE", "excedente"],
  ["CREDITO_INAPROPRIAVEL", "inapropriavel"], ["CREDITO_SUSPENSO", "suspenso"], ["CREDITO_PRESCRITO", "prescrito"],
  ["CREDITO_INUTILIZAVEL", "inutilizavel"], ["CREDITO_RESTABELECIDO", "restabelecido"],
  ["CREDITO_PEDIDO_RESSARCIMENTO", "pedidoRessarcimento"]];

function credito(atualizacao, apropriado) {
  const valores = { ...Object.fromEntries(CREDITOS.map(([, key]) => [key, null])), apurado: "100.00", apropriado,
    utilizado: "20.00", saldoCredor: "40.00" };
  return { ...registro(1, { chave: "SINT-04B-1", atualizacao }), sourcePointer: "/apuracao/0/creditos/0", valores };
}

async function promoteCredito(base, registros) {
  const requestId = await request(base, `tq-${base}`, "CREDITOS");
  const sha256 = sha(`${base}-${randomUUID()}`);
  const response = await post("/source-batches", batchBody({
    requestId, baseCnpj: base, origin: "RFB_CREDITOS", sha256, schemaVersion: SCHEMAS.CREDITOS, generatedAt: GERADO,
    recordCount: registros.length, items: items(registros, CREDITOS), coverage: await declaration(base, "CREDITOS"),
    rawRef: `rfb/demo/${base}/creditos/${sha256}.json`, rawBytes: 100, historico: arquivo(base, registros),
  }));
  assert.equal(response.statusCode, 201, response.body);
  return response.json().id;
}

/** Apropriado e saldo do documento nas duas leituras (fatos e histórico tipado), no corte pedido ou no atual. */
async function creditoNoCorte(base, cutoff) {
  const query = `environment=demo&baseCnpj=${base}&pa=2026-06&feed=CREDITOS${cutoff ? `&corteConhecimento=${cutoff}` : ""}`;
  const { facts } = (await get(`/rfb-snapshot?${query}`)).json();
  const { registros } = (await get(`/rfb-history/current?${query}`)).json();
  assert.equal(registros.length, 1);
  const fato = (metric) => facts.find((fact) => fact.metric === metric);
  assert.equal(fato("CREDITO_APROPRIADO").loteId, registros[0].loteId);
  return { lote: registros[0].loteId, apropriado: [fato("CREDITO_APROPRIADO").amount, fato("CREDITO_APROPRIADO").valueSource],
    tipado: registros[0].valores.apropriado, saldo: fato("CREDITO_SALDO").amount };
}

const linhasDoLote = async (batchId) => [
  await db(`SELECT to_jsonb(c) AS linha FROM "RfbCreditoVersao" AS c WHERE c."batchId" = $1 ORDER BY c."ordinal"`, [batchId]),
  await db(`SELECT to_jsonb(f) AS linha FROM "RfbFactVersion" AS f WHERE f."batchId" = $1 ORDER BY f."metric"`, [batchId]),
];

describe("04B · apropriação conhecida por corte", () => {
  for (const [nome, tipado, esperado] of [
    ["v2 informa outro valor", "75.00", ["75.00", "INFORMADO"]],
    ["v2 omite o campo (ADR 013 D9: 0,00 no corte atual)", null, ["0.00", "OMITIDO_ZERO"]],
  ]) {
    test(`${nome}: corte anterior devolve 60.00, corte atual devolve a v2 e a v1 fica intacta`, async () => {
      const base = fresh();
      const v1 = await promoteCredito(base, [credito("2026-08-13T21:19:16.123456Z", "60.00")]);
      const cut = await clock();
      const antes = await linhasDoLote(v1);
      assert.deepEqual([antes[0].length, antes[1].length], [1, CREDITOS.length]);
      const v2 = await promoteCredito(base, [credito("2026-08-20T10:00:00Z", tipado)]);

      assert.deepEqual(await creditoNoCorte(base, cut),
        { lote: v1, apropriado: ["60.00", "INFORMADO"], tipado: "60.00", saldo: "40.00" });
      assert.deepEqual(await creditoNoCorte(base), { lote: v2, apropriado: esperado, tipado, saldo: "40.00" });
      assert.deepEqual(await linhasDoLote(v1), antes, "a v1 não é apagada nem reescrita");
    });
  }
});
