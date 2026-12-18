// SPEC 05K-S2 · vínculos chave -> fornecedor pelos recolhimentos em PostgreSQL real (CBS_TEST_DATABASE_URL).
// Somente dados sintéticos (raízes 95xxxxxx, chaves SINT-05K-*, NI 99900xxx); nenhuma chamada à Receita. Lotes
// RECOLHIMENTOS promovidos pela rota real com `historico` (paridade da 02H).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { supplierLinksQuery } from "../dist/rfbSupplierLinks.js";
import { ADMIN_URL, AUTH, batchBody, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_fornecedores_05k");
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
const fresh = () => `95${String((seq += 1)).padStart(6, "0")}`;
const post = (path, payload) => app.inject({ method: "POST", url: `/internal/v1${path}`, headers: AUTH, payload });
const get = (path) => app.inject({ method: "GET", url: `/internal/v1${path}`, headers: AUTH });
const clock = async () => (await db(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`))[0].at;
const SCHEMA = "rfb-1.0.0.09466e761091";
const F1 = "99900002000100";
const F2 = "99900005000100";
const F3 = "99900006000100";
const coverage = { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
  reviewer: null, basedOnSeq: null };
const METRICS = [["principal", "RECOLHIMENTO_PRINCIPAL"], ["multa", "RECOLHIMENTO_MULTA"], ["juros", "RECOLHIMENTO_JUROS"],
  ["total", "RECOLHIMENTO_TOTAL"]];

async function request(base, environment) {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt", "ticket") VALUES ($1, $5, $6, $2, 'RECOLHIMENTOS', $3, 'DONE', now(), $4) RETURNING "id"`,
    [randomUUID(), base, randomUUID(), `tq-${base}`, environment, `cred-05k-${(seq += 1)}`]);
  return rows[0].id;
}

/**
 * Lote RECOLHIMENTOS promovido pela rota real. `itens`: [{darf, sequencial, pa, ni, chave}] (chave null = sem chaveDFE).
 * `gerado` = geradoEm do arquivo = originAt de todas as composições. historico = false simula lote anterior à 02H.
 */
async function promote(base, gerado, itens, { historico = true, environment = "demo" } = {}) {
  const current = (await get(`/coverage/current?environment=${environment}&baseCnpj=${base}&feed=RECOLHIMENTOS`)).json()
    .declaration;
  const requestId = await request(base, environment);
  const sha256 = sha(`${base}-${randomUUID()}`);
  const darfs = new Map();
  let ordinal = 0;
  for (const item of itens) {
    if (!darfs.has(item.darf)) darfs.set(item.darf, []);
    ordinal += 1;
    darfs.get(item.darf).push({
      ordinal, sequencial: item.sequencial, pa: item.pa ?? "2026-08", vencimento: "2026-09-20", niContribuinte: null,
      niFornecedor: item.ni, chaveDfe: item.chave, principal: "10.00", multa: "0.00", juros: "0.00", total: "10.00",
      sourcePointer: `/apuracao/0/pagamentos/0/composicao/${ordinal - 1}`,
    });
  }
  const registros = [...darfs.entries()].map(([numeroDarf, composicao], index) => ({
    ordinal: index + 1, dataArrecadacao: "2026-09-20", numeroDarf, tipo: 1, niAdquirente: null, niContribuinte: null,
    sourcePointer: `/apuracao/0/pagamentos/${index}`, composicao,
  }));
  let factOrdinal = 0;
  const items = registros.flatMap((darf) => darf.composicao.flatMap((c) => METRICS.map(([column, metric]) => {
    factOrdinal += 1;
    return {
      ordinal: factOrdinal, key: `of1:1:${darf.numeroDarf}:${c.sequencial}`, amount: c[column], pa: c.pa, metric,
      originAt: gerado, originSource: "GERADO_EM", tipo: 1, numeroDarf: darf.numeroDarf, sequencial: c.sequencial,
      perspective: "ADQUIRENTE", sourcePointer: `${c.sourcePointer}/${column}`, valueSource: "INFORMADO",
      attributes: { dataArrecadacao: "2026-09-20", vencimento: "2026-09-20", niFornecedor: c.niFornecedor,
        ...(c.chaveDfe ? { chaveDFE: c.chaveDfe } : {}) },
    };
  })));
  const arquivo = { tiqueteSolicitacao: `tq-${base}`, ni: base, niInformado: base, niConsumidor: "01234567890",
    geradoEm: gerado, registros };
  const payload = batchBody({
    requestId, environment, baseCnpj: base, origin: "RFB_RECOLHIMENTOS", sha256, schemaVersion: SCHEMA, generatedAt: gerado,
    recordCount: itens.length, items, coverage: { ...coverage, basedOnSeq: current?.seq ?? null },
    rawRef: `rfb/${environment}/${base}/recolhimentos/${sha256}.json`, rawBytes: 100,
    ...(historico ? { historico: arquivo } : {}),
  });
  const response = await post("/source-batches", payload);
  assert.equal(response.statusCode, 201, response.body);
  return response.json().id;
}

async function links(base, body = {}) {
  const response = await post("/rfb-history/supplier-links", { environment: "demo", baseCnpj: base, ...body });
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

const mapa = (page) => Object.fromEntries(page.links.map((link) => [link.chave, link.fornecedores]));
const T0 = "2026-09-01T10:00:00.000000Z";
const T1 = "2026-09-05T11:00:00.000000Z";
const T2 = "2026-09-10T11:00:00.000000Z";

describe("05K-S2 · supplier-links · vigência por (itemKey, pa)", () => {
  test("versão mais nova vence; arquivo atrasado não vence; corte passado reproduz; nada além de chave e NI", async () => {
    const base = fresh();
    const vazio = await links(base);
    assert.deepEqual([vazio.links, vazio.nextCursor, vazio.cobertura], [[], null, { lotesOficiais: 0, semHistorico: 0 }]);
    await promote(base, T1, [{ darf: "99900000000000101", sequencial: 1, ni: F1, chave: "SINT-05K-K1" }]);
    const antes = await clock();
    await promote(base, T2, [{ darf: "99900000000000101", sequencial: 1, ni: F2, chave: "SINT-05K-K1" }]);
    // Atrasado: geradoEm mais antigo chega depois e não vence.
    await promote(base, T0, [{ darf: "99900000000000101", sequencial: 1, ni: F3, chave: "SINT-05K-K1" }]);

    const agora = await links(base);
    assert.deepEqual(mapa(agora), { "SINT-05K-K1": [F2] });
    assert.deepEqual(agora.cobertura, { lotesOficiais: 3, semHistorico: 0 });
    assert.deepEqual(Object.keys(agora).sort(), ["cobertura", "corte", "links", "nextCursor"]);
    assert.deepEqual(Object.keys(agora.links[0]).sort(), ["chave", "fornecedores"]);
    assert.ok(!JSON.stringify(agora).includes("99900000000000101"), "número do DARF não sai");

    const passado = await links(base, { corteConhecimento: antes });
    assert.deepEqual(mapa(passado), { "SINT-05K-K1": [F1] });
    assert.equal(passado.corte, antes);
    assert.deepEqual(passado.cobertura, { lotesOficiais: 1, semHistorico: 0 });
  });

  test("empate na maior originAt: todas as versões entram (divergência visível); mesmo PA de outro item também", async () => {
    const base = fresh();
    await promote(base, T1, [{ darf: "99900000000000201", sequencial: 1, ni: F1, chave: "SINT-05K-E1" }]);
    await promote(base, T1, [{ darf: "99900000000000201", sequencial: 1, ni: F2, chave: "SINT-05K-E1" }]);
    await promote(base, T1, [
      { darf: "99900000000000202", sequencial: 1, ni: F1, chave: "SINT-05K-E2" },
      { darf: "99900000000000203", sequencial: 1, ni: F3, chave: "SINT-05K-E2" },
      { darf: "99900000000000203", sequencial: 2, ni: F3, chave: "SINT-05K-E2", pa: "2026-07" },
    ]);
    assert.deepEqual(mapa(await links(base)), { "SINT-05K-E1": [F1, F2], "SINT-05K-E2": [F1, F3] });
  });

  test("versão mais nova sem chaveDFE apaga o vínculo antigo; composição sem chave nunca aparece", async () => {
    const base = fresh();
    await promote(base, T1, [{ darf: "99900000000000301", sequencial: 1, ni: F1, chave: "SINT-05K-N1" },
      { darf: "99900000000000301", sequencial: 2, ni: F2, chave: null }]);
    assert.deepEqual(mapa(await links(base)), { "SINT-05K-N1": [F1] });
    await promote(base, T2, [{ darf: "99900000000000301", sequencial: 1, ni: F1, chave: null }]);
    assert.deepEqual(mapa(await links(base)), {});
  });

  test("escopo isolado por raiz e ambiente", async () => {
    const base = fresh();
    const outra = fresh();
    await promote(base, T1, [{ darf: "99900000000000401", sequencial: 1, ni: F1, chave: "SINT-05K-I1" }]);
    await promote(outra, T1, [{ darf: "99900000000000402", sequencial: 1, ni: F2, chave: "SINT-05K-I2" }]);
    await promote(base, T1, [{ darf: "99900000000000403", sequencial: 1, ni: F3, chave: "SINT-05K-I3" }],
      { environment: "homologacao" });
    assert.deepEqual(mapa(await links(base)), { "SINT-05K-I1": [F1] });
    const real = await post("/rfb-history/supplier-links", { environment: "homologacao", baseCnpj: base });
    assert.deepEqual(mapa(real.json()), { "SINT-05K-I3": [F3] });
    assert.deepEqual(mapa(await links(fresh())), {});
  });

  test("keyset pela chave em ordem de bytes, sem repetição; cursor de página e limite", async () => {
    const base = fresh();
    const chaves = ["SINT-05K-b", "SINT-05K-B", "SINT-05K-a", "SINT-05K-A", "SINT-05K-1"];
    await promote(base, T1, chaves.map((chave, i) => ({ darf: `9990000000000050${i}`, sequencial: 1, ni: F1, chave })));
    const vistos = [];
    let cursor;
    let paginas = 0;
    do {
      const page = await links(base, { limit: 2, ...(cursor ? { cursor } : {}) });
      vistos.push(...page.links.map((link) => link.chave));
      cursor = page.nextCursor;
      paginas += 1;
    } while (cursor && paginas < 10);
    assert.equal(paginas, 3);
    assert.deepEqual(vistos, [...chaves].sort((a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b)))));
  });

  test("lote sem histórico tipado conta em semHistorico; corte futuro = 409; campo desconhecido = 400", async () => {
    const base = fresh();
    await promote(base, T1, [{ darf: "99900000000000601", sequencial: 1, ni: F1, chave: "SINT-05K-P1" }],
      { historico: false });
    await promote(base, T2, [{ darf: "99900000000000602", sequencial: 1, ni: F2, chave: "SINT-05K-P2" }]);
    const page = await links(base);
    assert.deepEqual(page.cobertura, { lotesOficiais: 2, semHistorico: 1 });
    assert.deepEqual(mapa(page), { "SINT-05K-P2": [F2] });
    const futuro = await post("/rfb-history/supplier-links", { environment: "demo", baseCnpj: base,
      corteConhecimento: "2999-01-01T00:00:00Z" });
    assert.equal(futuro.statusCode, 409);
    assert.equal(futuro.json().code, "CUTOFF_IN_FUTURE");
    const extra = await post("/rfb-history/supplier-links", { environment: "demo", baseCnpj: base, valor: "1" });
    assert.equal(extra.statusCode, 400);
  });

  test("EXPLAIN ANALYZE da consulta exata (volume sintético moderado)", async () => {
    const base = fresh();
    const itens = Array.from({ length: 20000 }, (_, i) => ({
      darf: `999${String(700000 + Math.floor(i / 10)).padStart(14, "0")}`, sequencial: (i % 10) + 1, ni: i % 7 ? F1 : F2,
      chave: `SINT-05K-V${String(i % 15000).padStart(5, "0")}`,
    }));
    for (let lote = 0; lote < 10; lote += 1) await promote(base, T1, itens.slice(lote * 2000, (lote + 1) * 2000));
    const at = await clock();
    const query = supplierLinksQuery({ environment: "demo", baseCnpj: base, limit: 1000 }, at, null);
    const rows = await db(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.text}`, query.values);
    const [plan] = rows[0]["QUERY PLAN"];
    assert.ok(Number.isFinite(plan["Execution Time"]));
    const page = await links(base, { limit: 1000 });
    assert.equal(page.links.length, 1000);
    console.log(`supplier-links EXPLAIN ANALYZE ${itens.length} composições: execução ${plan["Execution Time"].toFixed(1)} ms; `
      + `nó raiz ${plan.Plan["Node Type"]}`);
  });
});
