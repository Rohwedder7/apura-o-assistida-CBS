// SPEC 02E · leituras RFB em PostgreSQL real (CBS_TEST_DATABASE_URL). Somente dados sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, batchBody, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

const NI_SENTINELA = "NI-SENTINELA-02E-77788899";
const FORBIDDEN = ["attributes", "rawRef", "rawBytes", "credentialRef", "ticket", "idempotencyKey", "contentHash",
  "payload", "checkpoint", "leaseOwner", "leaseUntil", "requestId"];
let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_leitura");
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
const fresh = () => `88${String((seq += 1)).padStart(6, "0")}`;
const get = (path) => app.inject({ method: "GET", url: path, headers: AUTH });

function noForbiddenKeys(value, where) {
  if (Array.isArray(value)) return value.forEach((item) => noForbiddenKeys(item, where));
  if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      assert.ok(!FORBIDDEN.includes(key), `${where}: chave proibida ${key}`);
      noForbiddenKeys(inner, where);
    }
  }
}

/** SyncRequest + Job SYNC_FEED inseridos direto (openedAt explícito, com microssegundos). */
async function sync(baseCnpj, { feed = "DEBITOS", openedAt = "2026-12-01 10:00:00.000000+00", jobState = "QUEUED",
  result = null, errorCode = null, withJob = true } = {}) {
  const requestId = randomUUID();
  const jobId = randomUUID();
  await db(`INSERT INTO "SyncRequest" ("id","environment","credentialRef","baseCnpj","feed","idempotencyKey","state",
    "openedAt","updatedAt") VALUES ($1,'demo','cred-sintetica-01',$2,$3::"Feed",$4,'SOLICITADA',$5::timestamptz,now())`,
  [requestId, baseCnpj, feed, randomUUID(), openedAt]);
  if (!withJob) return { requestId, jobId: null };
  const finished = ["SUCCEEDED", "FAILED"].includes(jobState);
  await db(`INSERT INTO "Job" ("id","kind","environment","baseCnpj","idempotencyKey","payloadHash","payload","state",
    "result","errorCode","finishedAt","syncRequestId") VALUES ($1,'SYNC_FEED','demo',$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,
    ${finished ? "now()" : "NULL"},$9)`,
  [jobId, baseCnpj, randomUUID(), sha(jobId), JSON.stringify({ feed, credentialRef: "cred-sintetica-01" }), jobState,
    result === null ? null : JSON.stringify(result), errorCode, requestId]);
  return { requestId, jobId };
}

const coverage = { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
  reviewer: null, basedOnSeq: null };

function fact(ordinal, overrides = {}) {
  return {
    ordinal, key: `K${ordinal}`, amount: "10.00", pa: "2026-11", metric: "DEBITO_APURADO",
    originAt: "2026-12-01T12:00:00.000Z", originSource: "GERADO_EM", ...overrides,
  };
}

async function promote(baseCnpj, items, basedOnSeq = null, seed = randomUUID()) {
  const { requestId } = await sync(baseCnpj, { withJob: false });
  const payload = batchBody({
    requestId, baseCnpj, origin: "RFB_DEBITOS", sha256: sha(`${baseCnpj}-${seed}`), recordCount: items.length, items,
    coverage: { ...coverage, basedOnSeq }, rawRef: "rfb/demo/sintetico.json", rawBytes: 99,
  });
  const response = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload });
  assert.ok([200, 201].includes(response.statusCode), response.body);
  return response.json();
}

describe("02E · leituras RFB · banco", () => {
  test("sincronizações: escopo, keyset com openedAt idêntico e microssegundos, sem campos proibidos", async () => {
    const a = fresh();
    const b = fresh();
    const ids = [];
    ids.push((await sync(a, { openedAt: "2026-12-01 10:00:00.000001+00" })).jobId);
    ids.push((await sync(a, { openedAt: "2026-12-01 10:00:00.000002+00" })).jobId);
    ids.push((await sync(a, { openedAt: "2026-12-01 10:00:00.000002+00" })).jobId);
    ids.push((await sync(a, { openedAt: "2026-12-01 10:00:00.000002+00", feed: "CREDITOS" })).jobId);
    const foreign = (await sync(b)).jobId;

    const seen = [];
    let after = null;
    for (let page = 0; page < 10; page += 1) {
      const response = await get(`/internal/v1/syncs?environment=demo&baseCnpj=${a}&limit=1${after ? `&after=${after}` : ""}`);
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json();
      noForbiddenKeys(body, "syncs");
      assert.ok(body.items.length <= 1);
      seen.push(...body.items.map((item) => item.jobId));
      after = body.nextAfter;
      if (!after) break;
    }
    assert.equal(new Set(seen).size, seen.length, "repetição");
    assert.deepEqual([...seen].sort(), [...ids].sort(), "lacuna ou item alheio");
    assert.ok(!seen.includes(foreign));
    assert.equal(seen[seen.length - 1], ids[0], "openedAt DESC");

    const credits = await get(`/internal/v1/syncs?environment=demo&baseCnpj=${a}&feed=CREDITOS`);
    assert.deepEqual(credits.json().items.map((item) => item.jobId), [ids[3]]);

    const crossed = await get(`/internal/v1/syncs?environment=demo&baseCnpj=${a}&after=${foreign}`);
    assert.equal(crossed.statusCode, 404);
    assert.equal(crossed.json().code, "CURSOR_NOT_FOUND");
    const otherFeed = await get(`/internal/v1/syncs?environment=demo&baseCnpj=${a}&feed=DEBITOS&after=${ids[3]}`);
    assert.equal(otherFeed.json().code, "CURSOR_NOT_FOUND");
    const empty = await get(`/internal/v1/syncs?environment=demo&baseCnpj=${fresh()}`);
    assert.deepEqual(empty.json(), { items: [], nextAfter: null });
  });

  test("SPEC 06I: lote vazio informa 0; lote inexistente, de outra raiz ou id malformado fica nulo", async () => {
    const base = fresh();
    const empty = await promote(base, []);
    const foreign = await promote(fresh(), [fact(1)]);
    const cases = [[empty.id, 0], [foreign.id, null], [randomUUID(), null], ["nao-e-uuid", null]];
    for (const [batchId, expected] of cases) {
      const { jobId } = await sync(base, { jobState: "SUCCEEDED", result: { batchId } });
      const response = await get(`/internal/v1/syncs?environment=demo&baseCnpj=${base}`);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().items.find((row) => row.jobId === jobId).resultRecordCount, expected, batchId);
    }
    const { jobId } = await sync(base, { feed: "CREDITOS", jobState: "SUCCEEDED", result: { batchId: empty.id } });
    const page = (await get(`/internal/v1/syncs?environment=demo&baseCnpj=${base}&feed=CREDITOS`)).json();
    assert.equal(page.items.find((row) => row.jobId === jobId).resultRecordCount, null, "lote de outro feed");
  });

  test("sincronização com conteúdo repetido aponta o lote original em resultBatchId", async () => {
    const base = fresh();
    const original = await promote(base, [fact(1)]);
    const { jobId } = await sync(base, { jobState: "SUCCEEDED", result: { batchId: original.id } });
    const failed = await sync(base, { jobState: "FAILED", errorCode: "ARQUIVO_SCHEMA_INCOMPATIVEL" });
    await sync(base);
    const body = (await get(`/internal/v1/syncs?environment=demo&baseCnpj=${base}`)).json();
    const item = body.items.find((row) => row.jobId === jobId);
    assert.equal(item.jobState, "SUCCEEDED");
    assert.equal(item.resultBatchId, original.id);
    assert.equal(item.resultRecordCount, 1, "SPEC 06I: contagem do lote apontado");
    assert.equal(item.nextAttemptAt, null);
    const bad = body.items.find((row) => row.jobId === failed.jobId);
    assert.equal(bad.jobErrorCode, "ARQUIVO_SCHEMA_INCOMPATIVEL");
    assert.equal(bad.resultBatchId, null);
    assert.equal(bad.resultRecordCount, null);
    const queued = body.items.find((row) => row.jobState === "QUEUED");
    assert.ok(queued.nextAttemptAt, "QUEUED traz próxima tentativa");
  });

  test("fatos do lote: escopo, 404 alheio, valor string, sem attributes; rfb-facts só a última versão", async () => {
    const a = fresh();
    const b = fresh();
    const v1 = await promote(a, [
      fact(1, { amount: "10.00" }),
      fact(2, { amount: "0.00", attributes: { niAdquirente: NI_SENTINELA }, originSource: "ATUALIZADO_EM", valueSource: "OMITIDO_ZERO", origem: 0, documento: 55,
        documentKey: "SINTETICA-NFE-0002", key: "of1:0:55:SINTETICA-NFE-0002",
        sourcePointer: "/apuracao/0/debitos/1/cbs/apurado" }),
    ]);
    const v2 = await promote(a, [fact(1, { amount: "12.50", originAt: "2026-12-02T12:00:00.000Z" })], 1);
    const lotB = await promote(b, [fact(1)]);

    const lot = await get(`/internal/v1/source-batches/${v1.id}/facts?environment=demo&baseCnpj=${a}`);
    assert.equal(lot.statusCode, 200, lot.body);
    assert.ok(!lot.body.includes(NI_SENTINELA));
    noForbiddenKeys(lot.json(), "lot facts");
    const lotFacts = lot.json().facts;
    assert.deepEqual(lotFacts.map((row) => [row.ordinal, row.amount, row.versionSeq]), [[1, "10.00", 1], [2, "0.00", 1]]);
    assert.equal(lotFacts[1].valueSource, "OMITIDO_ZERO");
    assert.equal(lotFacts[1].documentKey, "SINTETICA-NFE-0002");
    assert.equal(lot.json().nextAfterOrdinal, null);

    const paged = await get(`/internal/v1/source-batches/${v1.id}/facts?environment=demo&baseCnpj=${a}&limit=1`);
    assert.equal(paged.json().nextAfterOrdinal, 1);
    const alien = await get(`/internal/v1/source-batches/${lotB.id}/facts?environment=demo&baseCnpj=${a}`);
    assert.equal(alien.statusCode, 404);
    assert.equal(alien.json().code, "NOT_FOUND");

    const latest = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${a}&feed=DEBITOS&pa=2026-11`);
    assert.equal(latest.statusCode, 200, latest.body);
    assert.ok(!latest.body.includes(NI_SENTINELA));
    noForbiddenKeys(latest.json(), "rfb-facts");
    const rows = latest.json().facts;
    assert.deepEqual(rows.map((row) => [row.itemKey, row.amount, row.versionSeq, row.batchId]),
      [["K1", "12.50", 2, v2.id], ["of1:0:55:SINTETICA-NFE-0002", "0.00", 1, v1.id]]);

    const seen = [];
    let after = null;
    for (let page = 0; page < 5; page += 1) {
      const response = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${a}&feed=DEBITOS&pa=2026-11&limit=1${after ? `&after=${after}` : ""}`);
      const body = response.json();
      seen.push(...body.facts.map((row) => row.id));
      after = body.nextAfter;
      if (!after) break;
    }
    assert.deepEqual(seen, rows.map((row) => row.id));

    const bFact = (await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${b}&feed=DEBITOS&pa=2026-11`)).json().facts[0];
    const cross = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${a}&feed=DEBITOS&pa=2026-11&after=${bFact.id}`);
    assert.equal(cross.statusCode, 404);
    assert.equal(cross.json().code, "CURSOR_NOT_FOUND");
    const otherPa = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${a}&feed=DEBITOS&pa=2026-10&after=${rows[0].id}`);
    assert.equal(otherPa.json().code, "CURSOR_NOT_FOUND");
    const none = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${a}&feed=CREDITOS&pa=2026-11`);
    assert.deepEqual(none.json(), { facts: [], nextAfter: null });

    const counted = await db(`SELECT count(*)::int AS n FROM "RfbFactVersion" WHERE "batchId" = $1`, [v1.id]);
    assert.equal(counted[0].n, 2, "fatos do lote antigo intactos");
  });

  // SPEC 04A-2b.1 (A5): leitura no corte. A mesma pergunta refeita depois devolve a mesma resposta.
  test("corte: versão e chave conhecidas depois não entram, nem como cursor; sem corte vale a última", async () => {
    const root = fresh();
    const v1 = await promote(root, [fact(1, { amount: "10.00" }), fact(2, { amount: "20.00" })]);
    const [{ cutoff }] = await db(`SELECT to_char(max("knownAt") AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff,
      pg_sleep(0.01) FROM "RfbFactVersion" WHERE "baseCnpj" = $1`, [root]);
    const facts = async (extra = "") => (await get(
      `/internal/v1/rfb-facts?environment=demo&baseCnpj=${root}&feed=DEBITOS&pa=2026-11${extra}`)).json();
    const seen = (page) => page.facts.map((row) => [row.itemKey, row.amount, row.versionSeq]);
    const before = await facts(`&cutoff=${cutoff}`);
    assert.deepEqual(seen(before), [["K1", "10.00", 1], ["K2", "20.00", 1]]);

    await promote(root, [fact(1, { amount: "11.00", originAt: "2026-12-02T12:00:00.000Z" }), fact(3, { amount: "30.00" })], 1);
    assert.deepEqual(await facts(`&cutoff=${cutoff}`), before, "o corte congela a leitura");
    const now = await facts();
    assert.deepEqual(seen(now), [["K1", "11.00", 2], ["K2", "20.00", 1], ["K3", "30.00", 1]]);

    const first = await facts(`&cutoff=${cutoff}&limit=1`);
    assert.deepEqual(seen(first), [["K1", "10.00", 1]]);
    assert.deepEqual(seen(await facts(`&cutoff=${cutoff}&limit=1&after=${first.nextAfter}`)), [["K2", "20.00", 1]]);
    const late = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${root}&feed=DEBITOS&pa=2026-11&cutoff=${cutoff}&after=${now.facts[0].id}`);
    assert.deepEqual([late.statusCode, late.json().code], [404, "CURSOR_NOT_FOUND"]);
    assert.equal(before.facts[0].batchId, v1.id);
  });
});
