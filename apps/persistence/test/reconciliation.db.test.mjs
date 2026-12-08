// SPEC 04A-2a · run persistido do motor de débitos em PostgreSQL real (CBS_TEST_DATABASE_URL): gravação do vetor A–E
// sem recálculo, replay por runKey, POST concorrente (2 e 20) = 1 run, RUN_CONFLICT, atomicidade com falha no meio,
// resultados parciais recusados, append-only (UPDATE, DELETE, TRUNCATE), CHECKs e keyset por ordinal com mais de
// 1200 resultados. Somente dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, FIXTURES_DIR, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VECTOR = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "reconciliation-run-ae.json"), "utf8"));
const base = "/internal/v1/reconciliation-runs";
let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_recon");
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

async function sqlError(sql, params = []) {
  try {
    await db(sql, params);
    return null;
  } catch (error) {
    return error;
  }
}

/** Raiz sintética nova por teste: cada caso tem o próprio escopo. */
function freshBase() {
  seq += 1;
  return `94${String(seq).padStart(6, "0")}`;
}

const vector = (overrides = {}) => ({ ...structuredClone(VECTOR), baseCnpj: freshBase(), ...overrides });

/** Run sintético com n resultados CONCILIADO (1.00 x 1.00) e chaves distintas. */
function syntheticRun(n, overrides = {}) {
  const porStatus = Object.fromEntries(Object.keys(VECTOR.contagens.porStatus).map((key) => [key, 0]));
  porStatus.CONCILIADO = n;
  const findings = Array.from({ length: n }, (_, index) => ({
    ordinal: index + 1, pa: "2027-01", natureza: "DEBITO", modelo: "55", origem: "0",
    chave: String(index + 1).padStart(44, "0"), metrica: "DEBITO_APURADO", status: "CONCILIADO", motivo: null,
    ladoObservado: null, rfb: "1.00", sap: "1.00", delta: "0.00", efeitoPonte: "0.00",
    composicao: { rfb: [{ itemId: `rfb-${index + 1}`, valor: "1.00" }], sap: [{ itemId: `sap-${index + 1}`, valor: "1.00" }] },
  }));
  const total = `${n}.00`;
  return {
    ...structuredClone(VECTOR), baseCnpj: freshBase(), runKeySha256: sha(`run-${seq}-${n}`),
    resultHash: sha(`result-${seq}-${n}`), itemCounts: { rfb: n, sap: n },
    contagens: { grupos: n, pares: n, conciliados: n, divergentes: 0, dentroDaTolerancia: 0, unilaterais: 0, porStatus },
    ponte: { totalSap: total, totalRfb: total, diferencaTotais: "0.00", somaDeltasPares: "0.00", somaSoSap: "0.00",
      somaSoReceita: "0.00", ponteCalculada: "0.00", fecha: true, naoElegiveis: [] },
    findingCount: n, findings, ...overrides,
  };
}

const post = (payload) => app.inject({ method: "POST", url: base, headers: AUTH, payload });
const get = (id, scope, suffix = "", query = "") => app.inject({
  method: "GET", headers: AUTH,
  url: `${base}/${id}${suffix}?environment=${scope.environment}&baseCnpj=${scope.baseCnpj}${query}`,
});

async function counts(baseCnpj) {
  const [row] = await db(`SELECT (SELECT count(*)::int FROM "ReconciliationRun" WHERE "baseCnpj" = $1) AS runs,
    (SELECT count(*)::int FROM "ReconciliationFinding" f JOIN "ReconciliationRun" r ON r."id" = f."runId"
      WHERE r."baseCnpj" = $1) AS findings`, [baseCnpj]);
  return row;
}

async function allFindings(id, scope, limit) {
  const items = [];
  let after = 0;
  for (;;) {
    const response = await get(id, scope, "/findings", `&afterOrdinal=${after}&limit=${limit}`);
    assert.equal(response.statusCode, 200, response.body);
    const page = response.json();
    items.push(...page.items);
    if (page.nextAfterOrdinal === null) return items;
    after = page.nextAfterOrdinal;
  }
}

describe("gravação do run calculado pela FastAPI", () => {
  test("A–E: 201, run e resultados gravados como vieram (texto, Decimal, composição), sem recálculo", async () => {
    const body = vector();
    const response = await post(body);
    assert.equal(response.statusCode, 201, response.body);
    const run = response.json();
    assert.equal(run.created, true);
    assert.equal(run.resultHash, VECTOR.resultHash);
    assert.equal(run.runKeySha256, VECTOR.runKeySha256);
    assert.equal(run.corte, "2027-02-10T12:00:00.000000Z");
    assert.equal(run.tolerancia, "0.00");
    assert.deepEqual(run.agregacao, VECTOR.agregacao);
    assert.deepEqual(run.contagens, VECTOR.contagens);
    assert.deepEqual(run.ponte, VECTOR.ponte);
    assert.deepEqual([run.rfbItems, run.sapItems, run.findingCount], [4, 5, 5]);
    assert.deepEqual([run.evidenceKind, run.coverageOrigin], ["SINTETICA_SOFTWARE", "INJETADA"]);
    assert.deepEqual(await get(run.id, body).then((r) => r.json()), (({ created, ...rest }) => rest)(run));
    const items = await allFindings(run.id, body, 2);
    // SPEC 04A-2b: cada resultado traz o id público (UUID do finding), aditivo; o resto é o que a FastAPI mandou.
    assert.ok(items.every((item) => UUID.test(item.id)), "id UUID em cada resultado");
    assert.equal(new Set(items.map((item) => item.id)).size, 5);
    assert.deepEqual(items.map(({ id, ...rest }) => rest), VECTOR.findings);
    assert.equal(typeof items[0].chave, "string");
    assert.deepEqual(await counts(body.baseCnpj), { runs: 1, findings: 5 });
  });

  test("replay com o mesmo runKey e o mesmo resultHash = 200 com o mesmo run, sem duplicar", async () => {
    const body = vector();
    const first = (await post(body)).json();
    const again = await post(structuredClone(body));
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().id, first.id);
    assert.equal(again.json().created, false);
    assert.deepEqual(await counts(body.baseCnpj), { runs: 1, findings: 5 });
  });

  test("mesmo runKey com outro resultHash = 409 RUN_CONFLICT; nada muda", async () => {
    const body = vector();
    const first = (await post(body)).json();
    const conflict = await post({ ...structuredClone(body), resultHash: sha("outro-resultado") });
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.equal(conflict.json().code, "RUN_CONFLICT");
    assert.deepEqual(await counts(body.baseCnpj), { runs: 1, findings: 5 });
    assert.equal((await get(first.id, body)).json().resultHash, VECTOR.resultHash);
  });

  test("mesmo runKey em outra raiz é outro run (UNIQUE por escopo)", async () => {
    const one = vector();
    const other = vector();
    const [a, b] = [(await post(one)).json(), (await post(other)).json()];
    assert.notEqual(a.id, b.id);
    assert.equal((await get(a.id, other)).statusCode, 404, "run de outra raiz não é lido");
    assert.equal((await get("00000000-0000-4000-8000-000000000000", one)).statusCode, 404);
  });

  for (const parallel of [2, 20]) {
    test(`concorrência: ${parallel} POST simultâneos do mesmo run = 1 run (1 x 201, ${parallel - 1} x 200)`, async () => {
      const body = vector();
      const responses = await Promise.all(Array.from({ length: parallel }, () => post(structuredClone(body))));
      const statuses = responses.map((response) => response.statusCode).sort();
      assert.deepEqual(statuses, [...Array(parallel - 1).fill(200), 201], responses.map((r) => r.body).join("\n"));
      assert.equal(new Set(responses.map((response) => response.json().id)).size, 1);
      assert.deepEqual(await counts(body.baseCnpj), { runs: 1, findings: 5 });
    });
  }

  test("atomicidade: falha no meio (resultado recusado pelo banco) não deixa run nem resultado", async () => {
    const body = vector();
    body.findings[1].delta = "0.20"; // passa no schema e na coerência mecânica; o CHECK delta = SAP - RFB recusa
    const response = await post(body);
    assert.equal(response.statusCode, 500, response.body);
    assert.equal(response.json().code, "INTERNAL");
    assert.ok(!response.body.includes("0.20") && !response.body.includes(VECTOR.findings[1].chave));
    assert.deepEqual(await counts(body.baseCnpj), { runs: 0, findings: 0 });
    const ok = await post({ ...body, findings: structuredClone(VECTOR.findings) });
    assert.equal(ok.statusCode, 201, "depois da falha o mesmo runKey grava normalmente");
  });

  test("valores negativos, zero e montantes acima de NUMERIC(18,2) são gravados como vieram", async () => {
    const body = syntheticRun(3);
    Object.assign(body.findings[0], { rfb: "-10.00", sap: "-10.00", delta: "0.00", efeitoPonte: "0.00" });
    Object.assign(body.findings[1], { rfb: "0.00", sap: "99999999999999999999.99", delta: "99999999999999999999.99",
      efeitoPonte: "99999999999999999999.99", status: "DIVERGENTE" });
    Object.assign(body.findings[2], { rfb: null, sap: "-5.00", delta: null, efeitoPonte: "-5.00", status: "SO_SAP" });
    body.corte = "2027-02-10T12:00:00.123456Z";
    const response = await post(body);
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().corte, "2027-02-10T12:00:00.123456Z", "corte com microssegundos preservado");
    const items = await allFindings(response.json().id, body, 500);
    assert.deepEqual(items.map((item) => [item.rfb, item.sap, item.delta, item.efeitoPonte]), [
      ["-10.00", "-10.00", "0.00", "0.00"],
      ["0.00", "99999999999999999999.99", "99999999999999999999.99", "99999999999999999999.99"],
      [null, "-5.00", null, "-5.00"],
    ]);
  });

  test("run sem grupos (entrada vazia) é gravado com findingCount 0", async () => {
    const body = syntheticRun(0, { itemCounts: { rfb: 0, sap: 0 } });
    const response = await post(body);
    assert.equal(response.statusCode, 201, response.body);
    assert.deepEqual((await get(response.json().id, body, "/findings")).json(), { items: [], nextAfterOrdinal: null });
  });
});

describe("leitura por keyset", () => {
  test("1300 resultados: páginas de 500 e de 7 reconstroem 1..1300 sem lacuna nem repetição", async () => {
    const body = syntheticRun(1300);
    const response = await post(body);
    assert.equal(response.statusCode, 201, response.body);
    const id = response.json().id;
    for (const limit of [500, 7]) {
      const items = await allFindings(id, body, limit);
      assert.deepEqual(items.map((item) => item.ordinal), Array.from({ length: 1300 }, (_, index) => index + 1));
      assert.equal(new Set(items.map((item) => item.chave)).size, 1300);
    }
    const page = (await get(id, body, "/findings", "&afterOrdinal=1299&limit=500")).json();
    assert.deepEqual([page.items.map((item) => item.ordinal), page.nextAfterOrdinal], [[1300], null]);
    const plan = await db(`EXPLAIN SELECT "ordinal" FROM "ReconciliationFinding" WHERE "runId" = $1::uuid
      AND "ordinal" > 600 ORDER BY "ordinal" LIMIT 501`, [id]);
    assert.ok(!plan.map((row) => row["QUERY PLAN"]).join("\n").includes("Sort"), "keyset coberto pelo índice único");
  });
});

// SPEC 04A-2b · detalhe por id público: uma linha do resultado no escopo do run, só leitura, 404 igual para id
// inexistente e para outro escopo.
const detailBase = "/internal/v1/reconciliation-findings";
const detail = (id, scope) => app.inject({
  method: "GET", headers: AUTH, url: `${detailBase}/${id}?environment=${scope.environment}&baseCnpj=${scope.baseCnpj}`,
});
const RUN_SUMMARY_KEYS = ["coverageOrigin", "createdAt", "evidenceKind", "resultHash", "rfbItems", "sapItems"];

describe("detalhe do resultado por id", () => {
  test("A–E: cada id devolve a mesma linha da lista + runId e o resumo mínimo do run, sem hashes de entrada", async () => {
    const body = vector();
    const run = (await post(body)).json();
    const items = await allFindings(run.id, body, 500);
    for (const item of items) {
      const response = await detail(item.id, body);
      assert.equal(response.statusCode, 200, response.body);
      const data = response.json();
      assert.deepEqual(data, {
        ...item, runId: run.id,
        run: { resultHash: run.resultHash, evidenceKind: "SINTETICA_SOFTWARE", coverageOrigin: "INJETADA",
          rfbItems: run.rfbItems, sapItems: run.sapItems, createdAt: run.createdAt },
      });
      assert.deepEqual(Object.keys(data.run).sort(), RUN_SUMMARY_KEYS);
      for (const forbidden of ["manifestSha256", "inputSha256", "runKeySha256", VECTOR.manifestSha256,
        VECTOR.inputSha256, VECTOR.runKeySha256]) {
        assert.ok(!response.body.includes(forbidden), forbidden);
      }
    }
    const soSap = (await detail(items.find((item) => item.status === "SO_SAP").id, body)).json();
    assert.deepEqual([soSap.rfb, soSap.composicao.rfb, typeof soSap.sap], [null, [], "string"]);
  });

  test("id inexistente e resultado de outra raiz = 404 NOT_FOUND idênticos", async () => {
    const one = vector();
    const other = vector();
    const run = (await post(one)).json();
    await post(other);
    const [item] = await allFindings(run.id, one, 1).then((list) => list.slice(0, 1));
    assert.equal((await detail(item.id, one)).statusCode, 200);
    const missing = await detail("00000000-0000-4000-8000-000000000000", one);
    const crossed = await detail(item.id, other);
    for (const response of [missing, crossed]) {
      assert.equal(response.statusCode, 404, response.body);
      assert.deepEqual(Object.keys(response.json()).sort(), ["code", "correlationId"]);
      assert.equal(response.json().code, "NOT_FOUND");
    }
  });

  test("o id de um run (e não de um resultado) não é aceito como id de resultado", async () => {
    const body = vector();
    const run = (await post(body)).json();
    assert.equal((await detail(run.id, body)).statusCode, 404);
  });
});

// SPEC 04A-2b · keyset sob volume: 5 runs x 10000 resultados pela rota real, ANALYZE e EXPLAIN da query exata que a
// rota emite (capturada no log de queries do Prisma). Tempos são informativos, não asserção.
describe("keyset com 50 mil resultados (5 runs x 10000)", () => {
  const RUNS = 5;
  const PER_RUN = 10_000;
  let logged;
  let loggedApp;
  let queries = [];
  const runs = [];

  const planNodes = (node) => [node, ...(node.Plans ?? []).flatMap(planNodes)];
  const explain = async (sql, params) => {
    const [row] = await db(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params);
    return row["QUERY PLAN"][0];
  };
  const loggedGet = async (url) => {
    queries = [];
    const started = performance.now();
    const response = await loggedApp.inject({ method: "GET", headers: AUTH, url });
    return { response, ms: performance.now() - started, queries: [...queries] };
  };

  before(async () => {
    logged = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), log: [{ emit: "event", level: "query" }] });
    logged.$on("query", (event) => queries.push({ query: event.query, params: event.params }));
    loggedApp = server(logged);
    for (let index = 0; index < RUNS; index += 1) {
      // 10000 grupos = teto de resultados (5000 itens por lado, um grupo por item).
      const body = syntheticRun(PER_RUN, { itemCounts: { rfb: PER_RUN / 2, sap: PER_RUN / 2 } });
      const response = await post(body);
      assert.equal(response.statusCode, 201, response.body);
      runs.push({ id: response.json().id, scope: body });
    }
    await db(`ANALYZE "ReconciliationRun"`);
    await db(`ANALYZE "ReconciliationFinding"`);
  });

  after(async () => {
    await loggedApp?.close();
    await logged?.$disconnect();
  });

  test("EXPLAIN da página afterOrdinal=4000, limit=500: Index Scan no índice único, sem Seq Scan nem Sort", async (t) => {
    const { id, scope } = runs[2];
    const { response, queries: issued } = await loggedGet(
      `${base}/${id}/findings?environment=demo&baseCnpj=${scope.baseCnpj}&afterOrdinal=4000&limit=500`);
    assert.equal(response.statusCode, 200, response.body);
    const page = response.json();
    assert.deepEqual([page.items[0].ordinal, page.items.at(-1).ordinal, page.nextAfterOrdinal], [4001, 4500, 4500]);
    assert.ok(issued.length <= 2, `queries por request: ${issued.length}`);
    const keyset = issued.find((entry) => entry.query.includes(`FROM "ReconciliationFinding"`));
    assert.ok(keyset, "query keyset capturada");
    const plan = await explain(keyset.query, JSON.parse(keyset.params));
    const nodes = planNodes(plan.Plan);
    const types = nodes.map((node) => node["Node Type"]);
    assert.ok(!types.includes("Seq Scan") && !types.includes("Sort"), types.join(","));
    const scan = nodes.find((node) => node["Index Name"] === "ReconciliationFinding_runId_ordinal_key");
    assert.ok(scan && scan["Node Type"] === "Index Scan", JSON.stringify(types));
    assert.equal(plan.Plan["Actual Rows"], 501);
    const buffers = plan.Plan["Shared Hit Blocks"] + plan.Plan["Shared Read Blocks"];
    assert.ok(buffers <= 400, `buffers ${buffers}`);
    t.diagnostic(`keyset: ${types.join(" > ")}; buffers=${buffers}; execução=${plan["Execution Time"]}ms; `
      + `planejamento=${plan["Planning Time"]}ms`);
  });

  test("varredura completa 1..10000 de cada run, sem lacuna nem mistura, com no máximo 2 queries por página", async (t) => {
    const timings = [];
    for (const { id, scope } of runs) {
      const ordinals = [];
      let after = 0;
      for (;;) {
        const { response, ms, queries: issued } = await loggedGet(
          `${base}/${id}/findings?environment=demo&baseCnpj=${scope.baseCnpj}&afterOrdinal=${after}&limit=500`);
        assert.equal(response.statusCode, 200, response.body);
        assert.ok(issued.length <= 2, `queries por página: ${issued.length}`);
        timings.push(ms);
        const page = response.json();
        ordinals.push(...page.items.map((item) => item.ordinal));
        if (page.nextAfterOrdinal === null) break;
        after = page.nextAfterOrdinal;
      }
      assert.equal(ordinals.length, PER_RUN);
      assert.ok(ordinals.every((ordinal, index) => ordinal === index + 1), "1..10000 sem lacuna nem repetição");
    }
    const sorted = [...timings].sort((a, b) => a - b);
    const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(1);
    t.diagnostic(`páginas=${timings.length} (limit 500); ms/página p50=${pick(0.5)} p95=${pick(0.95)} max=${pick(1)}`);
  });

  test("detalhe por PK: 1 query, Index Scan na PK do resultado, sem Seq Scan no resultado", async (t) => {
    const { id, scope } = runs[4];
    const page = (await get(id, scope, "/findings", "&afterOrdinal=7776&limit=1")).json();
    const { response, ms, queries: issued } = await loggedGet(
      `${detailBase}/${page.items[0].id}?environment=demo&baseCnpj=${scope.baseCnpj}`);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().ordinal, 7777);
    assert.equal(issued.length, 1);
    const plan = await explain(issued[0].query, JSON.parse(issued[0].params));
    const nodes = planNodes(plan.Plan);
    assert.ok(!nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "ReconciliationFinding"),
      JSON.stringify(nodes.map((node) => node["Node Type"])));
    assert.ok(nodes.some((node) => node["Index Name"] === "ReconciliationFinding_pkey"));
    assert.equal(plan.Plan["Actual Rows"], 1);
    t.diagnostic(`detalhe: ${nodes.map((node) => `${node["Node Type"]}${node["Index Name"] ? `(${node["Index Name"]})` : ""}`)
      .join(" > ")}; execução=${plan["Execution Time"]}ms; request=${ms.toFixed(1)}ms`);
    const missing = await loggedGet(`${detailBase}/00000000-0000-4000-8000-000000000000?environment=demo&baseCnpj=${
      scope.baseCnpj}`);
    assert.deepEqual([missing.response.statusCode, missing.queries.length], [404, 1]);
  });
});

describe("guardas do banco", () => {
  async function storedRun() {
    const body = vector();
    const run = (await post(body)).json();
    return { body, run };
  }

  const runColumns = `"id", "environment", "baseCnpj", "pa", "corte", "layout", "regraVersao", "tolerancia",
    "agregacao", "manifestSha256", "inputSha256", "runKeySha256", "resultHash", "evidenceKind", "coverageOrigin",
    "rfbItems", "sapItems", "contagens", "ponte", "findingCount"`;
  const insertRun = (id, overrides = {}) => {
    const value = {
      environment: "demo", baseCnpj: freshBase(), evidenceKind: "SINTETICA_SOFTWARE", coverageOrigin: "INJETADA",
      resultHash: sha(`direto-${id}`), findingCount: 1, contagens: { grupos: 1 }, ...overrides,
    };
    return {
      sql: `INSERT INTO "ReconciliationRun" (${runColumns}) VALUES ($1::uuid, $2, $3, '2027-01', now(), 'sap-sint-1',
        'debito-normal-v1', 0, '{}'::jsonb, $4, $4, $4, $5, $6, $7, 1, 1, $8::jsonb, '{}'::jsonb, $9)`,
      params: [id, value.environment, value.baseCnpj, sha("x"), value.resultHash, value.evidenceKind,
        value.coverageOrigin, JSON.stringify(value.contagens), value.findingCount],
    };
  };
  const insertFinding = (runId, ordinal, overrides = {}) => {
    const value = { pa: "2027-01", status: "CONCILIADO", chave: "1".padStart(44, "0"), rfb: "1.00", sap: "1.00",
      delta: "0.00", ...overrides };
    return {
      sql: `INSERT INTO "ReconciliationFinding" ("id", "runId", "ordinal", "pa", "natureza", "modelo", "origem", "chave",
        "metrica", "status", "rfb", "sap", "delta", "composicao")
        VALUES (gen_random_uuid(), $1::uuid, $2, $3, 'DEBITO', '55', '0', $4, 'DEBITO_APURADO', $5, $6, $7, $8,
        '{"rfb":[],"sap":[]}'::jsonb)`,
      params: [runId, ordinal, value.pa, value.chave, value.status, value.rfb, value.sap, value.delta],
    };
  };

  test("UPDATE, DELETE e TRUNCATE são recusados no run e nos resultados", async () => {
    const { run } = await storedRun();
    for (const sql of [
      `UPDATE "ReconciliationRun" SET "resultHash" = '${"0".repeat(64)}' WHERE "id" = '${run.id}'`,
      `DELETE FROM "ReconciliationRun" WHERE "id" = '${run.id}'`,
      `TRUNCATE "ReconciliationRun" CASCADE`,
      `UPDATE "ReconciliationFinding" SET "status" = 'DIVERGENTE' WHERE "runId" = '${run.id}'`,
      `DELETE FROM "ReconciliationFinding" WHERE "runId" = '${run.id}'`,
      `TRUNCATE "ReconciliationFinding"`,
    ]) {
      const error = await sqlError(sql);
      assert.equal(error?.code, "55000", sql);
    }
    const [{ n }] = await db(`SELECT count(*)::int AS n FROM "ReconciliationFinding" WHERE "runId" = $1`, [run.id]);
    assert.equal(n, 5);
  });

  test("resultados parciais, posteriores, fora do PA ou da numeração são recusados", async () => {
    const id = "00000000-0000-4000-8000-0000000a0001";
    // Run sem resultado: o gatilho deferido recusa no commit.
    const alone = insertRun(id);
    const lonely = await sqlError(alone.sql, alone.params);
    assert.equal(lonely?.code, "55000");
    assert.match(lonely.message, /sem todos os resultados/);

    const two = "00000000-0000-4000-8000-0000000a0002";
    const partial = await withClient(pg, url, async (client) => {
      await client.query("BEGIN");
      const run = insertRun(two, { findingCount: 2, contagens: { grupos: 2 } });
      await client.query(run.sql, run.params);
      const finding = insertFinding(two, 1);
      const error = await client.query(finding.sql, finding.params).catch((e) => e);
      await client.query("ROLLBACK");
      return error;
    });
    assert.equal(partial?.code, "55000", "um de dois resultados numa instrução é recusado");

    const { run } = await storedRun();
    const late = insertFinding(run.id, 6);
    assert.equal((await sqlError(late.sql, late.params))?.code, "55000", "resultado posterior");

    const outside = await withClient(pg, url, async (client) => {
      const three = "00000000-0000-4000-8000-0000000a0003";
      const results = [];
      for (const overrides of [{ pa: "2027-02" }, {}]) {
        await client.query("BEGIN");
        const runRow = insertRun(three);
        await client.query(runRow.sql, runRow.params);
        const finding = insertFinding(three, overrides.pa ? 1 : 2, overrides);
        results.push(await client.query(finding.sql, finding.params).catch((e) => e));
        await client.query("ROLLBACK");
      }
      return results;
    });
    assert.deepEqual(outside.map((error) => error?.code), ["55000", "55000"], "PA de outro período; ordinal > n");
  });

  test("CHECKs recusam ambiente, evidência, cobertura, hash, contagens, status, chave e delta incoerentes", async () => {
    await withClient(pg, url, async (client) => {
      await client.query("BEGIN");
      const attempt = async ({ sql, params }) => {
        await client.query("SAVEPOINT t");
        try {
          await client.query(sql, params);
          await client.query("RELEASE SAVEPOINT t");
          return null;
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT t");
          return error;
        }
      };
      const id = (n) => `00000000-0000-4000-8000-0000000b${String(n).padStart(4, "0")}`;
      const runCases = [
        [{ environment: "homologacao" }, "ReconciliationRun_environment_check"],
        [{ evidenceKind: "REAL" }, "ReconciliationRun_evidence_check"],
        [{ coverageOrigin: "REAL" }, "ReconciliationRun_coverage_origin_check"],
        [{ resultHash: "A".repeat(64) }, "ReconciliationRun_hashes_check"],
        [{ contagens: { grupos: 2 } }, "ReconciliationRun_counts_check"],
        [{ contagens: { grupos: "1" } }, "ReconciliationRun_counts_check"],
        [{ findingCount: 3, contagens: { grupos: 3 } }, "ReconciliationRun_counts_check"],
      ];
      for (const [index, [overrides, constraint]] of runCases.entries()) {
        const error = await attempt(insertRun(id(index), overrides));
        assert.equal(error?.code, "23514", constraint);
        assert.equal(error.constraint, constraint);
      }
      const valid = id(99);
      assert.equal(await attempt(insertRun(valid)), null);
      const findingCases = [
        [{ status: "OK" }, "ReconciliationFinding_status_check"],
        [{ chave: "A".repeat(44) }, "ReconciliationFinding_identity_check"],
        [{ rfb: null, delta: "0.00" }, "ReconciliationFinding_delta_check"],
        [{ delta: "0.01" }, "ReconciliationFinding_delta_check"],
      ];
      for (const [overrides, constraint] of findingCases) {
        const error = await attempt(insertFinding(valid, 1, overrides));
        assert.equal(error?.code, "23514", constraint);
        assert.equal(error.constraint, constraint);
      }
      const duplicate = insertRun(id(98));
      duplicate.params[2] = "94999999";
      assert.equal(await attempt(duplicate), null);
      const again = insertRun(id(97));
      again.params[2] = "94999999";
      const unique = await attempt(again);
      assert.equal(unique?.code, "23505", "UNIQUE (environment, baseCnpj, runKeySha256)");
      await client.query("ROLLBACK");
    });
  });
});
