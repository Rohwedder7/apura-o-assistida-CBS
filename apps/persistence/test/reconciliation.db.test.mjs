// SPEC 04A-2a · run persistido do motor de débitos em PostgreSQL real (CBS_TEST_DATABASE_URL): gravação do vetor A–E
// sem recálculo, replay por runKey, POST concorrente (2 e 20) = 1 run, RUN_CONFLICT, atomicidade com falha no meio,
// resultados parciais recusados, append-only (UPDATE, DELETE, TRUNCATE), CHECKs e keyset por ordinal com mais de
// 1200 resultados. Somente dados sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { Prisma, PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, FIXTURES_DIR, batchBody, claim, createDatabase, prismaCli, sapDraftBody, sapDraftOp, sapRow, server,
  sha, withClient,
} from "./helpers.mjs";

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

// SPEC 05B-2 · filtro por situação no banco (AT-17, AT-20).
describe("filtro por status", () => {
  /** Páginas de `limit` com o filtro: ordinais na ordem lida e o resumo, igual em todas elas. */
  async function filtered(id, body, status, limit) {
    const ordinals = [];
    let resumo;
    for (let after = 0; after !== null;) {
      const response = await get(id, body, "/findings", `&status=${status}&afterOrdinal=${after}&limit=${limit}`);
      assert.equal(response.statusCode, 200, response.body);
      const page = response.json();
      assert.ok(page.items.every((item) => item.status === status));
      if (resumo) assert.deepEqual(page.resumo, resumo);
      resumo = page.resumo;
      ordinals.push(...page.items.map((item) => item.ordinal));
      after = page.nextAfterOrdinal;
    }
    return { ordinals, resumo };
  }

  test("A–E: cada situação traz os próprios ordinais e somas; a união é a execução", async () => {
    const body = vector();
    const { id } = (await post(body)).json();
    const expected = {
      CONCILIADO: [[1, 5], "120.00", "120.00", "0.00"], DIVERGENTE: [[2], "80.00", "80.10", "0.10"],
      SO_SAP: [[3], null, "35.00", "35.00"], SO_RECEITA: [[4], "50.00", null, "-50.00"], AMBIGUO: [[], null, null, null],
    };
    const all = [];
    for (const [status, [ordinals, rfb, sap, efeitoPonte]] of Object.entries(expected)) {
      const read = await filtered(id, body, status, 1);
      assert.deepEqual(read, { ordinals, resumo: { status, grupos: ordinals.length, rfb, sap, efeitoPonte } });
      all.push(...read.ordinals);
    }
    assert.deepEqual(all.sort(), [1, 2, 3, 4, 5]);
  });

  test("situações intercaladas em 1300 resultados: páginas de 500 e de 7 sem lacuna nem repetição", async () => {
    const body = syntheticRun(1300);
    const divergent = body.findings.filter((item) => item.ordinal % 3 === 0);
    for (const item of divergent) Object.assign(item, { status: "DIVERGENTE", sap: "1.10", delta: "0.10", efeitoPonte: "0.10" });
    Object.assign(body.contagens.porStatus, { CONCILIADO: 1300 - divergent.length, DIVERGENTE: divergent.length });
    const { id } = (await post(body)).json();
    for (const limit of [500, 7]) {
      assert.deepEqual(await filtered(id, body, "DIVERGENTE", limit), {
        ordinals: divergent.map((item) => item.ordinal),
        resumo: { status: "DIVERGENTE", grupos: 433, rfb: "433.00", sap: "476.30", efeitoPonte: "43.30" },
      });
    }
  });

  test("outra raiz = 404, sem quantidade nem soma", async () => {
    const { id } = (await post(vector())).json();
    const response = await get(id, vector(), "/findings", "&status=DIVERGENTE");
    assert.equal(response.statusCode, 404);
    assert.ok(!response.body.includes("resumo"));
  });
});

// SPEC 04A-2b.4 · lista dos runs de um escopo. O run é append-only: cada teste usa a própria raiz.
describe("lista de runs do escopo", () => {
  const PA = "2027-01";
  const RESUMO = ["contagens", "corte", "createdAt", "evidenceKind", "findingCount", "id"];
  const list = (baseCnpj, query = "", pa = PA) => app.inject({
    method: "GET", headers: AUTH, url: `${base}?environment=demo&baseCnpj=${baseCnpj}&pa=${pa}${query}`,
  });
  const porId = (a, b) => (a < b ? 1 : -1);

  /** n runs sem resultados num único INSERT: todos com o mesmo createdAt (o CURRENT_TIMESTAMP da transação). */
  const empatados = (baseCnpj, n, createdAt = null) => db(`
    INSERT INTO "ReconciliationRun" ("id", "environment", "baseCnpj", "pa", "corte", "layout", "regraVersao",
      "tolerancia", "agregacao", "manifestSha256", "inputSha256", "runKeySha256", "resultHash", "evidenceKind",
      "coverageOrigin", "rfbItems", "sapItems", "contagens", "ponte", "findingCount", "createdAt")
    SELECT gen_random_uuid(), 'demo', $1::text, '${PA}', '2027-02-10T12:00:00Z', 'sap-sint-1', 'debito-normal-v1', 0,
      '{}'::jsonb, repeat('a', 64), repeat('b', 64), encode(sha256(convert_to(concat_ws(':', $1::text, $4::text, g), 'UTF8')), 'hex'),
      repeat('c', 64), 'SINTETICA_SOFTWARE', 'INJETADA', 0, 0, $2::jsonb, '{}'::jsonb, 0,
      coalesce($4::text::timestamptz, CURRENT_TIMESTAMP)
    FROM generate_series(1, $3::int) AS g RETURNING "id"::text AS id`,
  [baseCnpj, JSON.stringify(syntheticRun(0).contagens), n, createdAt]).then((rows) => rows.map((row) => row.id));

  async function todas(baseCnpj, limit) {
    const ids = [];
    let after = "";
    for (;;) {
      const response = await list(baseCnpj, `&limit=${limit}${after}`);
      assert.equal(response.statusCode, 200, response.body);
      const page = response.json();
      ids.push(...page.items.map((item) => item.id));
      if (page.nextAfterId === null) return ids;
      assert.ok(ids.length < 100, "a paginação não termina");
      assert.equal(page.items.length, limit);
      after = `&after=${page.nextAfterId}`;
    }
  }

  test("lista os runs do escopo por createdAt e id, sem hashes", async () => {
    const baseCnpj = freshBase();
    const antigo = (await post(syntheticRun(3, { baseCnpj }))).json();
    const gravado = syntheticRun(0, { baseCnpj, runKeySha256: sha("lista-gravado"), evidenceKind: "DADOS_GRAVADOS",
      coverageOrigin: "DERIVADA", corte: "2027-02-10T12:00:00.123456Z" });
    const recente = (await post(gravado)).json();
    const response = await list(baseCnpj);
    assert.equal(response.statusCode, 200, response.body);
    const { items, nextAfterId } = response.json();
    assert.equal(nextAfterId, null);
    assert.deepEqual(items, [recente, antigo].map((run) => Object.fromEntries(RESUMO.map((key) => [key, run[key]]))));
    assert.deepEqual(items.map((item) => item.evidenceKind), ["DADOS_GRAVADOS", "SINTETICA_SOFTWARE"]);
    assert.equal(items[0].corte, "2027-02-10T12:00:00.123456Z", "microssegundos preservados");
    for (const item of items) assert.deepEqual(Object.keys(item).sort(), RESUMO);
  });

  test("não lista run de outra raiz ou PA; escopo sem runs é lista vazia; cursor de outro escopo = 404", async () => {
    const baseCnpj = freshBase();
    const outra = freshBase();
    const [daRaiz] = await empatados(baseCnpj, 1);
    const [daOutra] = await empatados(outra, 1);
    assert.deepEqual((await list(baseCnpj)).json().items.map((item) => item.id), [daRaiz]);
    assert.deepEqual((await list(outra)).json().items.map((item) => item.id), [daOutra]);
    assert.deepEqual((await list(baseCnpj, "", "2027-02")).json(), { items: [], nextAfterId: null });
    for (const response of [await list(baseCnpj, `&after=${daOutra}`), await list(baseCnpj, `&after=${daRaiz}`, "2027-02"),
      await list(baseCnpj, `&after=${randomUUID()}`)]) {
      assert.equal(response.statusCode, 404, response.body);
      assert.equal(response.json().code, "CURSOR_NOT_FOUND");
    }
  });

  test("keyset desempata por id e percorre todas as páginas, sem repetir nem pular", async () => {
    const baseCnpj = freshBase();
    // Do mais antigo para o mais novo: 3, 7 e 2 runs, cada grupo com um único createdAt. Só um microssegundo separa os
    // dois últimos grupos: um cursor com a precisão do Date do JS erraria a página.
    const grupos = [];
    for (const [n, createdAt] of [[3, "2027-01-09T09:00:00Z"], [7, "2027-01-10T08:00:00.000001Z"],
      [2, "2027-01-10T08:00:00.000002Z"]]) grupos.unshift((await empatados(baseCnpj, n, createdAt)).sort(porId));
    const esperado = grupos.flat();
    for (const limit of [1, 2, 3, 5, 12, 50]) assert.deepEqual(await todas(baseCnpj, limit), esperado, `limit=${limit}`);
  });

  test("2000 runs na raiz: página e EXPLAIN ANALYZE", async (t) => {
    const baseCnpj = freshBase();
    const ids = (await empatados(baseCnpj, 2000)).sort(porId);
    await db(`ANALYZE "ReconciliationRun"`);
    const capturadas = [];
    const espiao = new Proxy(prisma, { get: (alvo, nome) => (nome !== "$queryRaw" ? Reflect.get(alvo, nome)
      : (strings, ...values) => { capturadas.push(Prisma.sql(strings, ...values)); return alvo.$queryRaw(strings, ...values); }) });
    const medida = server(espiao);
    const tempos = [];
    try {
      for (const after of ["", `&after=${ids[999]}`, `&after=${ids[1989]}`]) {
        for (let volta = 0; volta < 20; volta += 1) {
          const inicio = performance.now();
          const response = await medida.inject({ method: "GET", headers: AUTH,
            url: `${base}?environment=demo&baseCnpj=${baseCnpj}&pa=${PA}${after}` });
          tempos.push(performance.now() - inicio);
          assert.equal(response.statusCode, 200, response.body);
          const inicioPagina = after === "" ? 0 : ids.indexOf(after.slice(7)) + 1;
          assert.deepEqual(response.json().items.map((item) => item.id), ids.slice(inicioPagina, inicioPagina + 10));
        }
      }
    } finally {
      await medida.close();
    }
    tempos.sort((a, b) => a - b);
    const maximo = tempos.at(-1);
    t.diagnostic(`rota: mediana ${tempos[30].toFixed(1)} ms, máximo ${maximo.toFixed(1)} ms em ${tempos.length} leituras`);
    // As consultas emitidas pela rota: a primeira página e a do meio (relê o cursor, depois lê a página).
    for (const [nome, consulta] of [["primeira", capturadas[0]], ["cursor", capturadas[20]], ["meio", capturadas[21]]]) {
      const [linha] = await db(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${consulta.text}`, consulta.values);
      const plano = linha["QUERY PLAN"][0];
      const nos = [];
      const visitar = (no) => { nos.push(no["Index Name"] ? `${no["Node Type"]}(${no["Index Name"]})` : no["Node Type"]);
        (no.Plans ?? []).forEach(visitar); };
      visitar(plano.Plan);
      t.diagnostic(`${nome}: ${nos.join(" > ")}; buffers=${plano.Plan["Shared Hit Blocks"] + plano.Plan["Shared Read Blocks"]}; `
        + `execução=${plano["Execution Time"]} ms; planejamento=${plano["Planning Time"]} ms`);
      assert.ok(plano["Execution Time"] < 500, `${nome}: ${plano["Execution Time"]} ms`);
    }
    assert.ok(maximo < 500, `rota: ${maximo} ms`);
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

// SPEC 04A-2b.1 · run de dados gravados: o itemId é só uma referência; o detalhe resolve lote, aba, linha e
// sourcePointer nos fatos reais, sempre no ambiente e na raiz do run (A4 e A8).
describe("ponteiro do run de dados gravados", () => {
  const PA = "2027-01";
  const KEY = `${"3".repeat(20)}55${"1".repeat(22)}`;
  const OTHER_KEY = `${"3".repeat(20)}55${"2".repeat(22)}`;
  const POINTER = "/apuracao/0/debitos/0/cbs/apurado";

  /** Lote SAP promovido pela rota real; devolve o importId. */
  async function sapLot(baseCnpj, rows) {
    const created = await sapDraftOp(app, "POST", "", sapDraftBody({ baseCnpj, rawSha256: sha(`${baseCnpj}-gravado`) }));
    assert.equal(created.statusCode, 201, created.body);
    const { draftId } = created.json();
    const job = (await claim(app, { workerId: "sap-worker-gravado", kinds: ["SAP_IMPORT"], environment: "demo", baseCnpj,
      leaseSeconds: 120 })).json();
    const lease = { environment: "demo", baseCnpj, leaseOwner: job.leaseOwner, version: job.version };
    const items = rows.map(({ key, amount, sheet = null }, index) => sapRow(index + 1, {
      cnpjBase: baseCnpj, pa: PA, documentKey: key, amount, sheet, line: index + 5 }));
    const appended = await sapDraftOp(app, "POST", `/${draftId}/rows`, { ...lease, items });
    assert.equal(appended.statusCode, 200, appended.body);
    const done = await sapDraftOp(app, "POST", `/${draftId}/finalize`, { ...lease, rowCount: rows.length, issueCount: 0,
      ignored: {}, stagingSha256: sha(`${baseCnpj}-gravado-staging`) });
    assert.equal(done.statusCode, 200, done.body);
    const draft = done.json();
    const promoted = await sapDraftOp(app, "POST", `/${draftId}/promote`, {
      environment: "demo", baseCnpj, idempotencyKey: `gravado-${randomUUID()}`, stagingSha256: draft.stagingSha256,
      baseVersion: null, mode: "SUBSTITUI", controls: { rows: draft.acceptedCount, totals: draft.totals },
      coverage: { competencias: [PA], branches: "TODAS" },
    });
    assert.equal(promoted.statusCode, 201, promoted.body);
    const [lot] = await db(`SELECT "id"::text AS id FROM "SapImport" WHERE "baseCnpj" = $1`, [baseCnpj]);
    return lot.id;
  }

  /** Débito oficial da Receita pela rota real; devolve {id, batchId, ordinal}. */
  async function rfbFact(baseCnpj, key, amount) {
    const requestId = randomUUID();
    await db(`INSERT INTO "SyncRequest" ("id","environment","credentialRef","baseCnpj","feed","idempotencyKey","state",
      "openedAt","updatedAt") VALUES ($1,'demo','cred-sintetica-01',$2,'DEBITOS',$3,'SOLICITADA',now(),now())`,
    [requestId, baseCnpj, randomUUID()]);
    const response = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: batchBody({
        requestId, baseCnpj, sha256: sha(`${baseCnpj}-rfb`), recordCount: 1, rawRef: "rfb/demo/sintetico.json", rawBytes: 99,
        items: [{ ordinal: 1, key: `of1:0:55:${key}`, amount, pa: PA, metric: "DEBITO_APURADO",
          originAt: "2026-12-01T12:00:00.000Z", originSource: "ATUALIZADO_EM", valueSource: "INFORMADO", origem: 0,
          documento: 55, documentKey: key, sourcePointer: POINTER,
          attributes: { emissao: "2026-11-03T04:53:58Z", registro: "2026-12-01T12:00:00Z" } }],
        coverage: { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
          reviewer: null, basedOnSeq: null },
      }) });
    assert.equal(response.statusCode, 201, response.body);
    const [row] = await db(`SELECT "id"::text AS id, "batchId"::text AS "batchId", "ordinal" FROM "RfbFactVersion"
      WHERE "baseCnpj" = $1`, [baseCnpj]);
    return row;
  }

  /** Run gravado de um grupo com a composição pedida. */
  const savedRun = (baseCnpj, rfb, sap) => {
    const body = syntheticRun(1, { baseCnpj, evidenceKind: "DADOS_GRAVADOS", coverageOrigin: "DERIVADA",
      itemCounts: { rfb: rfb.length, sap: sap.length } });
    Object.assign(body.findings[0], { chave: KEY, composicao: {
      rfb: rfb.map((itemId) => ({ itemId, valor: "1.00" })), sap: sap.map((itemId) => ({ itemId, valor: "1.00" })) } });
    return body;
  };
  const firstDetail = async (body) => {
    const run = await post(body);
    assert.equal(run.statusCode, 201, run.body);
    assert.deepEqual([run.json().evidenceKind, run.json().coverageOrigin], ["DADOS_GRAVADOS", "DERIVADA"]);
    const [item] = await allFindings(run.json().id, body, 10);
    const response = await detail(item.id, body);
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };

  test("lote, aba, linha e sourcePointer da raiz do run; ponteiro de outra raiz ou de outro documento não resolve", async () => {
    const mine = freshBase();
    const other = freshBase();
    const myLot = await sapLot(mine, [{ key: KEY, amount: "1.00", sheet: "NFe" }, { key: KEY, amount: "2.00" },
      { key: OTHER_KEY, amount: "3.00" }]);
    const otherLot = await sapLot(other, [{ key: KEY, amount: "1.00", sheet: "NFe" }]);
    const myFact = await rfbFact(mine, KEY, "1.00");
    const otherFact = await rfbFact(other, KEY, "1.00");

    const good = await firstDetail(savedRun(mine, [`rfb:${myFact.id}`], [`sap:${myLot}:1`, `sap:${myLot}:2`]));
    assert.deepEqual(good.ponteiros, {
      rfb: [{ itemId: `rfb:${myFact.id}`, batchId: myFact.batchId, ordinal: 1, sourcePointer: POINTER }],
      sap: [{ itemId: `sap:${myLot}:1`, importId: myLot, ordinal: 1, sheet: "NFe", line: 5 },
        { itemId: `sap:${myLot}:2`, importId: myLot, ordinal: 2, sheet: null, line: 6 }],
    });

    const forged = await firstDetail(savedRun(mine, [`rfb:${otherFact.id}`],
      [`sap:${otherLot}:1`, `sap:${myLot}:3`, `sap:${myLot}:99`]));
    assert.deepEqual(forged.ponteiros, { rfb: [], sap: [] }, "outra raiz, outro documento e linha inexistente");
    assert.equal(forged.composicao.sap.length, 3, "a composição gravada continua visível");
    // O mesmo ponteiro resolve para o dono dele: a recusa acima é do escopo, não do dado.
    const theirs = await firstDetail(savedRun(other, [`rfb:${otherFact.id}`], [`sap:${otherLot}:1`]));
    assert.deepEqual([theirs.ponteiros.rfb.length, theirs.ponteiros.sap.length], [1, 1]);
  });

  test("chave fora de 44 dígitos: o ponteiro da Receita resolve só na raiz e no documento do resultado", async () => {
    const mine = freshBase();
    const other = freshBase();
    const CURTA = "SINTETICA NFE\n0001";
    const myFact = await rfbFact(mine, CURTA, "1.00");
    const otherFact = await rfbFact(other, CURTA, "1.00");
    const curta = (baseCnpj, factId, chave = CURTA) => {
      const body = savedRun(baseCnpj, [`rfb:${factId}`], []);
      Object.assign(body.findings[0], { chave, status: "NAO_COMPARAVEL", sap: null, delta: null, efeitoPonte: null });
      Object.assign(body, { runKeySha256: sha(randomUUID()) });
      return body;
    };
    const good = await firstDetail(curta(mine, myFact.id));
    assert.deepEqual([good.chave, good.ponteiros], [CURTA, {
      rfb: [{ itemId: `rfb:${myFact.id}`, batchId: myFact.batchId, ordinal: 1, sourcePointer: POINTER }], sap: [] }]);
    assert.equal((await detail(good.id, { environment: "demo", baseCnpj: other })).statusCode, 404);
    assert.deepEqual((await firstDetail(curta(mine, otherFact.id))).ponteiros.rfb, [], "fato de outra raiz");
    // Sem normalizar: a mesma chave sem a quebra de linha é outro documento.
    assert.deepEqual((await firstDetail(curta(mine, myFact.id, CURTA.replace("\n", " ")))).ponteiros.rfb, []);
  });

  test("run gravado é idempotente; run sintético segue sem ponteiros", async () => {
    const body = savedRun(freshBase(), [`rfb:${randomUUID()}`], [`sap:${randomUUID()}:1`]);
    const first = await post(body);
    const again = await post(structuredClone(body));
    assert.deepEqual([first.statusCode, again.statusCode, again.json().id], [201, 200, first.json().id]);
    const plain = vector();
    const run = (await post(plain)).json();
    const [item] = await allFindings(run.id, plain, 10);
    assert.ok(!Object.hasOwn((await detail(item.id, plain)).json(), "ponteiros"));
  });
});

// SPEC 04A-2b.5 · chave da Receita fora de 44 dígitos, gravada como veio.
describe("chave fora de 44 dígitos", () => {
  /** Run de dados gravados só com NAO_COMPARAVEL, um por chave. */
  const semComparacao = (chaves) => {
    const body = syntheticRun(chaves.length, { evidenceKind: "DADOS_GRAVADOS", coverageOrigin: "DERIVADA",
      itemCounts: { rfb: chaves.length, sap: 0 } });
    Object.assign(body.contagens, { pares: 0, conciliados: 0 });
    Object.assign(body.contagens.porStatus, { CONCILIADO: 0, NAO_COMPARAVEL: chaves.length });
    body.findings.forEach((item, index) => Object.assign(item, { chave: chaves[index], status: "NAO_COMPARAVEL",
      motivo: "CHAVE_FORA_DO_FORMATO_44", sap: null, delta: null, efeitoPonte: null,
      composicao: { rfb: [{ itemId: `rfb:${randomUUID()}`, valor: "1.00" }], sap: [] } }));
    return body;
  };

  test("espaço, Unicode, quebra de linha e 100 emojis voltam idênticos; repetir = 200", async () => {
    const chaves = ["1", "1".repeat(43), "1".repeat(45), " NFE 0002 ", "é-ção", `${"1".repeat(44)}\n`, "\u{1f9fe}".repeat(100)];
    const body = semComparacao(chaves);
    const response = await post(body);
    assert.equal(response.statusCode, 201, response.body);
    const items = await allFindings(response.json().id, body, 3);
    assert.deepEqual(items.map((item) => item.chave), chaves);
    assert.ok(items.every((item) => item.rfb === "1.00" && item.sap === null && item.motivo === "CHAVE_FORA_DO_FORMATO_44"));
    const again = await post(structuredClone(body));
    assert.deepEqual([again.statusCode, again.json().id], [200, response.json().id]);
  });

  test("2000 resultados com chave de 100 caracteres (teto de versões da Receita) em uma gravação", async () => {
    const body = semComparacao(Array.from({ length: 2000 }, (_, index) => String(index).padStart(100, "K")));
    const response = await post(body);
    assert.equal(response.statusCode, 201, response.body);
    const items = await allFindings(response.json().id, body, 500);
    assert.deepEqual([items.length, items.at(-1).chave.length], [2000, 100]);
  });

  test("outra situação ou run sintético = 400 e nada é gravado", async () => {
    const outra = semComparacao(["CURTA"]);
    outra.findings[0].status = "COBERTURA_PENDENTE";
    const sintetico = { ...semComparacao(["CURTA"]), evidenceKind: "SINTETICA_SOFTWARE", coverageOrigin: "INJETADA" };
    for (const body of [outra, sintetico]) {
      const response = await post(body);
      assert.equal(response.statusCode, 400, response.body);
      assert.ok(!response.body.includes("CURTA"));
      assert.deepEqual(await counts(body.baseCnpj), { runs: 0, findings: 0 });
    }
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
      delta: "0.00", metrica: "DEBITO_APURADO", ...overrides };
    return {
      sql: `INSERT INTO "ReconciliationFinding" ("id", "runId", "ordinal", "pa", "natureza", "modelo", "origem", "chave",
        "metrica", "status", "rfb", "sap", "delta", "composicao")
        VALUES (gen_random_uuid(), $1::uuid, $2, $3, 'DEBITO', '55', '0', $4, $9, $5, $6, $7, $8,
        '{"rfb":[],"sap":[]}'::jsonb)`,
      params: [runId, ordinal, value.pa, value.chave, value.status, value.rfb, value.sap, value.delta, value.metrica],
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
      `TRUNCATE "ReconciliationFinding" CASCADE`,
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
      const SEM_SAP = { sap: null, delta: null };
      const findingCases = [
        [{ status: "OK" }, "ReconciliationFinding_status_check"],
        [{ chave: "A".repeat(44) }, "ReconciliationFinding_key_format_check"],
        [{ chave: `${"1".repeat(44)}\n` }, "ReconciliationFinding_key_format_check"],
        [{ ...SEM_SAP, chave: "CURTA", status: "COBERTURA_PENDENTE" }, "ReconciliationFinding_key_format_check"],
        [{ ...SEM_SAP, chave: "", status: "NAO_COMPARAVEL" }, "ReconciliationFinding_key_format_check"],
        [{ metrica: "debito" }, "ReconciliationFinding_identity_check"],
        [{ rfb: null, delta: "0.00" }, "ReconciliationFinding_delta_check"],
        [{ delta: "0.01" }, "ReconciliationFinding_delta_check"],
      ];
      for (const [overrides, constraint] of findingCases) {
        const error = await attempt(insertFinding(valid, 1, overrides));
        assert.equal(error?.code, "23514", constraint);
        assert.equal(error.constraint, constraint);
      }
      // O CHECK não vê o tipo do run: num run sintético, quem recusa a chave fora de 44 é só o coherentRun.
      assert.equal(await attempt(insertFinding(valid, 1, { ...SEM_SAP, chave: "CURTA", status: "NAO_COMPARAVEL" })), null);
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
