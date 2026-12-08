// SPEC 02C · AT-08 e AT-14 (camada de fatos) · fatos versionados, declaração de cobertura append-only e evidência
// por corte, em PostgreSQL real (CBS_TEST_DATABASE_URL). Somente dados sintéticos; relógio = clock_timestamp() do banco.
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
  url = await createDatabase(pg, "cbs_coverage");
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
const dbNow = async () => (await db(`SELECT clock_timestamp() AS now`))[0].now;

function freshBase() {
  seq += 1;
  return `CV${String(seq).padStart(6, "0")}`;
}

/** Solicitação sintética sem job (promoção sem lease, como nos testes da 01A). */
async function request(baseCnpj, feed = "DEBITOS", state = "DONE", errorCode = null) {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt", "errorCode")
     VALUES ($1, 'demo', 'cred-cobertura', $2, $3::"Feed", $4, $5, now(), $6) RETURNING "id"`,
    [randomUUID(), baseCnpj, feed, randomUUID(), state, errorCode]);
  return rows[0].id;
}

function fact(overrides = {}) {
  return {
    ordinal: 1, key: "K1", amount: "10.00", pa: "2026-11", metric: "DEBITO_APURADO",
    originAt: "2026-12-01T12:00:00.000Z", originSource: "GERADO_EM", ...overrides,
  };
}

function declaration(overrides = {}) {
  return { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
    reviewer: null, basedOnSeq: null, ...overrides };
}

async function promote(baseCnpj, seed, items, coverage = declaration(), extra = {}) {
  const requestId = extra.requestId ?? await request(baseCnpj);
  const body = batchBody({
    requestId, baseCnpj, sha256: sha(`${baseCnpj}-${seed}`), schemaVersion: "sint2.0123456789ab",
    recordCount: items.length, items, ...(coverage === undefined ? {} : { coverage }),
  });
  const payload = extra.lease ? { ...body, lease: extra.lease } : body;
  const response = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload });
  return { response, body: payload, requestId };
}

async function evidence(baseCnpj, params = {}) {
  const query = new URLSearchParams({ environment: "demo", baseCnpj, pa: "2026-11", metric: "DEBITO_APURADO", ...params });
  return app.inject({ method: "GET", url: `/internal/v1/coverage/evidence?${query}`, headers: AUTH });
}

async function counts(baseCnpj) {
  const [row] = await db(`SELECT
    (SELECT count(*)::int FROM "SourceBatch" WHERE "baseCnpj" = $1) AS "batches",
    (SELECT count(*)::int FROM "RfbFactVersion" WHERE "baseCnpj" = $1) AS "facts",
    (SELECT count(*)::int FROM "FeedCoverage" WHERE "baseCnpj" = $1) AS "declarations"`, [baseCnpj]);
  return row;
}

function assertCode(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.json().code, code);
}

describe("AT-08 primeiro arquivo e declaração append-only", () => {
  test("AT-08: primeiro lote sem baseline grava fatos v1 e declaração seq 1 INDETERMINADA aberta", async () => {
    const base = freshBase();
    const { response } = await promote(base, "a", [fact(), fact({ ordinal: 2, key: "K2", amount: "20.00" })]);
    assert.equal(response.statusCode, 201, response.body);
    const batchId = response.json().id;
    const facts = await db(`SELECT f."itemKey", f."versionSeq", f."ordinal", f."knownAt" = b."capturedAt" AS "sameClock",
        f."contentHash" FROM "RfbFactVersion" f JOIN "SourceBatch" b ON b."id" = f."batchId"
      WHERE f."baseCnpj" = $1 ORDER BY f."itemKey"`, [base]);
    assert.deepEqual(facts.map(({ contentHash, ...row }) => row), [
      { itemKey: "K1", versionSeq: 1, ordinal: 1, sameClock: true },
      { itemKey: "K2", versionSeq: 1, ordinal: 2, sameClock: true },
    ]);
    assert.ok(facts.every((row) => /^[0-9a-f]{64}$/.test(row.contentHash)));
    const declared = await db(`SELECT "seq", "state", "reasons", "side", "feed"::text AS "feed", "batchId",
        "validTo", "baselineRef" FROM "FeedCoverage" WHERE "baseCnpj" = $1`, [base]);
    assert.deepEqual(declared, [{ seq: 1, state: "INDETERMINADA", reasons: ["SEM_BASELINE"], side: "RFB", feed: "DEBITOS",
      batchId, validTo: null, baselineRef: null }]);

    const view = await evidence(base);
    assert.equal(view.statusCode, 200, view.body);
    const data = view.json();
    assert.equal(data.feed, "DEBITOS");
    assert.equal(data.declaration.seq, 1);
    assert.equal(data.declaration.state, "INDETERMINADA");
    assert.deepEqual(data.batches.map((batch) => [batch.id, batch.hasDeclaration]), [[batchId, true]]);
    assert.deepEqual(data.versions.map((version) => [version.itemKey, version.versionSeq, version.amount]),
      [["K1", 1, "10.00"], ["K2", 1, "20.00"]]);
    assert.equal(data.truncated, false);
    assert.deepEqual(data.gaps, []);
  });

  test("current devolve a declaração aberta ou null", async () => {
    const base = freshBase();
    await request(base);
    const none = await app.inject({ method: "GET", url: `/internal/v1/coverage/current?environment=demo&baseCnpj=${base}&feed=DEBITOS`, headers: AUTH });
    assert.deepEqual(none.json(), { declaration: null });
    await promote(base, "a", [fact()]);
    const open = await app.inject({ method: "GET", url: `/internal/v1/coverage/current?environment=demo&baseCnpj=${base}&feed=DEBITOS`, headers: AUTH });
    assert.equal(open.json().declaration.seq, 1);
    assert.equal(open.json().declaration.validTo, null);
  });

  test("arquivo vazio promovido depois não apaga fatos: contagem visível preservada, declaração seq 2", async () => {
    const base = freshBase();
    await promote(base, "a", [fact(), fact({ ordinal: 2, key: "K2" })]);
    const empty = await promote(base, "vazio", [], declaration({ basedOnSeq: 1 }));
    assert.equal(empty.response.statusCode, 201, empty.response.body);
    assert.equal(empty.response.json().itemCount, 0);
    assert.deepEqual(await counts(base), { batches: 2, facts: 2, declarations: 2 });
    const declared = await db(`SELECT "seq", "validFrom", "validTo" FROM "FeedCoverage" WHERE "baseCnpj" = $1 ORDER BY "seq"`, [base]);
    assert.equal(declared[0].validTo.toISOString(), declared[1].validFrom.toISOString(), "fecha no instante da nova");
    assert.equal(declared[1].validTo, null);
    const data = (await evidence(base)).json();
    assert.equal(data.versions.length, 2);
    assert.equal(data.batches.length, 2);
    assert.equal(data.declaration.seq, 2);
  });
});

describe("visão temporal por corte (AT-14, camada de fatos)", () => {
  test("atualização tardia só aparece em cortes a partir do seu knownAt", async () => {
    const base = freshBase();
    await promote(base, "v1", [fact({ amount: "10.00", originAt: "2026-12-01T12:00:00.000Z" })]);
    const cut = await dbNow();
    const second = await promote(base, "v2", [fact({ amount: "15.00", originAt: "2026-12-02T12:00:00.000Z" })],
      declaration({ basedOnSeq: 1 }));
    assert.equal(second.response.statusCode, 201, second.response.body);
    const early = (await evidence(base, { cutoff: cut.toISOString() })).json();
    assert.deepEqual(early.versions.map((version) => [version.versionSeq, version.amount]), [[1, "10.00"]]);
    assert.equal(early.declaration.seq, 1, "declaração vigente no corte");
    assert.equal(early.batches.length, 1);
    assert.equal(early.cutoff, cut.toISOString());
    const late = (await evidence(base)).json();
    assert.deepEqual(late.versions.map((version) => [version.versionSeq, version.amount]), [[1, "10.00"], [2, "15.00"]]);
    assert.ok(new Date(late.versions[1].knownAt) > cut);
    const again = (await evidence(base, { cutoff: cut.toISOString() })).json();
    assert.deepEqual(again, early, "mesmo corte = mesma evidência (reprodutível)");
  });

  test("arquivo antigo chegando depois vira versão nova, mas com originAt menor (a seleção o descarta)", async () => {
    const base = freshBase();
    await promote(base, "novo", [fact({ amount: "15.00", originAt: "2026-12-02T12:00:00.000Z" })]);
    await promote(base, "antigo", [fact({ amount: "10.00", originAt: "2026-12-01T12:00:00.000Z" })],
      declaration({ basedOnSeq: 1 }));
    const versions = (await evidence(base)).json().versions;
    assert.deepEqual(versions.map((version) => [version.versionSeq, version.amount, version.originAt]), [
      [1, "15.00", "2026-12-02T12:00:00.000Z"], [2, "10.00", "2026-12-01T12:00:00.000Z"],
    ]);
  });

  test("mesmo originAt: valor divergente gera contentHash distinto; mesmo valor, o mesmo hash", async () => {
    const base = freshBase();
    await promote(base, "a", [fact({ amount: "10.00" }), fact({ ordinal: 2, key: "K2", amount: "5.00" })]);
    await promote(base, "b", [fact({ amount: "11.00" }), fact({ ordinal: 2, key: "K2", amount: "5.00" })],
      declaration({ basedOnSeq: 1 }));
    const versions = (await evidence(base)).json().versions;
    const byKey = (key) => versions.filter((version) => version.itemKey === key).map((version) => version.contentHash);
    assert.notEqual(byKey("K1")[0], byKey("K1")[1]);
    assert.equal(byKey("K2")[0], byKey("K2")[1]);
  });

  test("lote legado (sint-1, sem fatos) aparece sem declaração; lacunas listadas; truncamento sinalizado", async () => {
    const base = freshBase();
    const legacy = await request(base);
    const old = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: batchBody({ requestId: legacy, baseCnpj: base, sha256: sha(`${base}-legado`), schemaVersion: "sint1.0123456789ab" }) });
    assert.equal(old.statusCode, 201, old.body);
    let data = (await evidence(base)).json();
    assert.equal(data.declaration, null);
    assert.deepEqual(data.batches.map((batch) => batch.hasDeclaration), [false]);
    assert.deepEqual(data.versions, []);

    const gap = await request(base, "DEBITOS", "EXPIRADA", "RFB_SITUACAO_EXPIRADA");
    await request(base, "CREDITOS", "EXPIRADA", "RFB_SITUACAO_EXPIRADA");
    await promote(base, "f", [fact(), fact({ ordinal: 2, key: "K2" }), fact({ ordinal: 3, key: "K3" })]);
    data = (await evidence(base)).json();
    assert.deepEqual(data.gaps.map((item) => [item.requestId, item.state, item.errorCode]),
      [[gap, "EXPIRADA", "RFB_SITUACAO_EXPIRADA"]], "só lacunas do mesmo feed");
    const truncated = (await evidence(base, { limit: "2" })).json();
    assert.equal(truncated.truncated, true);
    assert.equal(truncated.versions.length, 2);
  });

  test("corte no futuro: 409 CUTOFF_IN_FUTURE; escopo sem solicitação: 404", async () => {
    const base = freshBase();
    await request(base);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    assertCode(await evidence(base, { cutoff: future }), 409, "CUTOFF_IN_FUTURE");
    assertCode(await evidence(freshBase()), 404, "SCOPE_NOT_FOUND");
  });
});

describe("idempotência, concorrência e rejeições sem gravação parcial", () => {
  test("mesmo SHA: 200 sem fatos nem declaração novos", async () => {
    const base = freshBase();
    const first = await promote(base, "a", [fact()]);
    const replay = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload: first.body });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().created, false);
    assert.deepEqual(await counts(base), { batches: 1, facts: 1, declarations: 1 });
  });

  test("COVERAGE_STALE: basedOnSeq diferente da declaração aberta não grava nada", async () => {
    const base = freshBase();
    await promote(base, "a", [fact()]);
    assertCode((await promote(base, "b", [fact({ amount: "2.00" })], declaration({ basedOnSeq: null }))).response, 409, "COVERAGE_STALE");
    assertCode((await promote(base, "c", [fact({ amount: "2.00" })], declaration({ basedOnSeq: 7 }))).response, 409, "COVERAGE_STALE");
    assert.deepEqual(await counts(base), { batches: 1, facts: 1, declarations: 1 });
  });

  test("duas promoções concorrentes na mesma base: uma vence, a outra recebe COVERAGE_STALE", async () => {
    const base = freshBase();
    const results = await Promise.all([
      promote(base, "x", [fact({ amount: "1.00" })]), promote(base, "y", [fact({ amount: "2.00" })]),
    ]);
    const statuses = results.map(({ response }) => response.statusCode).sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(results.find(({ response }) => response.statusCode === 409).response.json().code, "COVERAGE_STALE");
    assert.deepEqual(await counts(base), { batches: 1, facts: 1, declarations: 1 });
  });

  test("CLOCK_REGRESSION: relógio do banco anterior ao último registro do escopo não grava nada", async () => {
    const base = freshBase();
    const requestId = await request(base);
    await db(`INSERT INTO "SourceBatch" ("id", "requestId", "environment", "baseCnpj", "origin", "sha256", "version",
        "schemaVersion", "capturedAt", "generatedAt", "recordCount")
      VALUES ($1, $2, 'demo', $3, 'RFB_DEBITOS', $4, 1, 'sint1.0123456789ab', now() + interval '1 hour', now(), 0)`,
    [randomUUID(), requestId, base, sha(`${base}-futuro`)]);
    assertCode((await promote(base, "a", [fact()])).response, 409, "CLOCK_REGRESSION");
    assert.deepEqual(await counts(base), { batches: 1, facts: 0, declarations: 0 });
  });

  test("ORIGIN_IN_FUTURE: originAt além da tolerância do relógio do banco não grava nada", async () => {
    const base = freshBase();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    assertCode((await promote(base, "a", [fact({ originAt: future })])).response, 409, "ORIGIN_IN_FUTURE");
    assert.deepEqual(await counts(base), { batches: 0, facts: 0, declarations: 0 });
  });

  test("DUPLICATE_FACT_KEY no mesmo lote: 409 sem gravação", async () => {
    const base = freshBase();
    assertCode((await promote(base, "a", [fact(), fact({ ordinal: 2, amount: "3.00" })])).response, 409, "DUPLICATE_FACT_KEY");
    assert.deepEqual(await counts(base), { batches: 0, facts: 0, declarations: 0 });
  });
});

describe("lease (SPEC 01B) preservado com fatos", () => {
  async function downloadingJob() {
    const base = freshBase();
    const created = await createSync(app, syncBody({ baseCnpj: base, credentialRef: `cred-${base}`, idempotencyKey: `k-${base}` }));
    assert.equal(created.statusCode, 201, created.body);
    const sync = created.json();
    const claimed = async (workerId) => {
      const response = await claim(app, { workerId, kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: base });
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    let job = await claimed("worker-a");
    assert.equal((await syncOp(app, sync.jobId, "open-intent", { leaseOwner: job.leaseOwner, version: job.version })).statusCode, 200);
    assert.equal((await syncOp(app, sync.jobId, "transition", { leaseOwner: job.leaseOwner, version: job.version,
      outcome: "OPENED", ticket: `tq-${base}`, etaSeconds: -1, delaySeconds: 30 })).statusCode, 200);
    await makeDue(pg, url, sync.jobId);
    job = await claimed("worker-b");
    assert.equal((await syncOp(app, sync.jobId, "transition", { leaseOwner: job.leaseOwner, version: job.version,
      outcome: "SITUACAO_CONCLUIDA" })).statusCode, 200);
    job = await claimed("worker-download");
    return { base, sync, lease: { jobId: sync.jobId, owner: job.leaseOwner, version: job.version } };
  }

  test("lease perdido: nenhuma escrita (lote, fato ou declaração)", async () => {
    const { base, sync, lease } = await downloadingJob();
    await expireLease(pg, url, sync.jobId);
    const { response } = await promote(base, "a", [fact()], declaration(), { requestId: sync.requestId, lease });
    assertCode(response, 409, "LEASE_LOST");
    assert.deepEqual(await counts(base), { batches: 0, facts: 0, declarations: 0 });
  });

  test("lease vigente: lote, fatos, declaração e conclusão do job na mesma transação; replay não grava", async () => {
    const { base, sync, lease } = await downloadingJob();
    const first = await promote(base, "a", [fact()], declaration(), { requestId: sync.requestId, lease });
    assert.equal(first.response.statusCode, 201, first.response.body);
    const [job] = await db(`SELECT "state", "result" FROM "Job" WHERE "id" = $1`, [sync.jobId]);
    assert.equal(job.state, "SUCCEEDED");
    assert.equal(job.result.batchId, first.response.json().id);
    const replay = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload: first.body });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual(await counts(base), { batches: 1, facts: 1, declarations: 1 });
  });
});

describe("CHECKs e gatilhos do banco", () => {
  async function seeded() {
    const base = freshBase();
    const { response } = await promote(base, "a", [fact()]);
    return { base, batchId: response.json().id };
  }

  test("RfbFactVersion é append-only (UPDATE/DELETE recusados)", async () => {
    const { base } = await seeded();
    await assert.rejects(db(`UPDATE "RfbFactVersion" SET "amount" = 99 WHERE "baseCnpj" = $1`, [base]), /append-only/);
    await assert.rejects(db(`DELETE FROM "RfbFactVersion" WHERE "baseCnpj" = $1`, [base]), /append-only/);
  });

  test("métrica de outro feed, PA inválido e origem desconhecida violam CHECK", async () => {
    const { base, batchId } = await seeded();
    const insert = (metric, pa, source) => db(`INSERT INTO "RfbFactVersion" ("id", "environment", "baseCnpj", "feed",
        "itemKey", "pa", "metric", "amount", "originAt", "originSource", "knownAt", "contentHash", "versionSeq", "batchId", "ordinal")
      VALUES ($1, 'demo', $2, 'DEBITOS', 'KX', $3, $4, 1, now(), $5, now(), $6, 1, $7, 1)`,
    [randomUUID(), base, pa, metric, source, "a".repeat(64), batchId]);
    await assert.rejects(insert("CREDITO_SALDO", "2026-11", "GERADO_EM"), (error) => error.code === "23514");
    await assert.rejects(insert("DEBITO_APURADO", "2026-13", "GERADO_EM"), (error) => error.code === "23514");
    await assert.rejects(insert("DEBITO_APURADO", "2026-11", "CLIENTE"), (error) => error.code === "23514");
  });

  test("FeedCoverage: COMPLETA exige baseline e revisor; uma aberta por escopo; só fecha validTo", async () => {
    const { base, batchId } = await seeded();
    const [legacyBatch] = await db(`SELECT "id" FROM "SourceBatch" WHERE "id" = $1`, [batchId]);
    assert.ok(legacyBatch);
    const otherRequest = await request(base);
    const other = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: batchBody({ requestId: otherRequest, baseCnpj: base, sha256: sha(`${base}-sem-fatos`) }) });
    const otherId = other.json().id;
    const insert = (state, baseline, reviewer, seqNo = 2) => db(`INSERT INTO "FeedCoverage" ("id", "environment",
        "baseCnpj", "side", "feed", "seq", "state", "reasons", "batchId", "baselineRef", "reviewer", "validFrom", "rulesVersion")
      VALUES ($1, 'demo', $2, 'RFB', 'DEBITOS', $3, $4, ARRAY['X'], $5, $6, $7, now(), 'cobertura-02c.1')`,
    [randomUUID(), base, seqNo, state, otherId, baseline, reviewer]);
    await assert.rejects(insert("COMPLETA", null, null), (error) => error.code === "23514");
    await assert.rejects(insert("INDETERMINADA", null, null), (error) => error.code === "23505", "segunda aberta");
    await assert.rejects(db(`UPDATE "FeedCoverage" SET "state" = 'COMPLETA' WHERE "baseCnpj" = $1`, [base]), /append-only/);
    await assert.rejects(db(`DELETE FROM "FeedCoverage" WHERE "baseCnpj" = $1`, [base]), /append-only/);
    await db(`UPDATE "FeedCoverage" SET "validTo" = clock_timestamp() WHERE "baseCnpj" = $1`, [base]);
    await assert.rejects(db(`UPDATE "FeedCoverage" SET "validTo" = NULL WHERE "baseCnpj" = $1`, [base]), /append-only/);
  });
});
