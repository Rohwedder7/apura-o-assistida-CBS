// SPEC 05L · linhas de caixa (darf-lines), versões do documento (versions) e estado dos feeds (feeds) em PostgreSQL real
// (CBS_TEST_DATABASE_URL). Somente dados sintéticos (raízes 94xxxxxx, chaves SINT-05L-*, NI 99900xxx, DARF 999…);
// nenhuma chamada à Receita. Lotes promovidos pela rota real com `historico` (paridade da 02H).
// AT-12 (SPEC 04C): composição por sequencial com o lote de origem e RAD nas duas perspectivas.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { darfLinesQuery } from "../dist/rfbDarfLines.js";
import { ADMIN_URL, AUTH, batchBody, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_caixa_05l");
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
const fresh = () => `94${String((seq += 1)).padStart(6, "0")}`;
const post = (path, payload) => app.inject({ method: "POST", url: `/internal/v1${path}`, headers: AUTH, payload });
const get = (path) => app.inject({ method: "GET", url: `/internal/v1${path}`, headers: AUTH });
const clock = async () => (await db(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`))[0].at;
const SCHEMA = { PAGAMENTOS: "rfb-1.0.0.05l0pagament", RECOLHIMENTOS: "rfb-1.0.0.05l0recolhim",
  DEBITOS: "rfb-1.0.0.29bcfeed8a68", CREDITOS: "rfb-1.0.0.1cf0d4578584" };
const PREFIX = { PAGAMENTOS: "PAGAMENTO", RECOLHIMENTOS: "RECOLHIMENTO" };
const PERSPECTIVE = { PAGAMENTOS: "CONTRIBUINTE", RECOLHIMENTOS: "ADQUIRENTE" };
const coverage = { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
  reviewer: null, basedOnSeq: null };
const ADQ = "99900007000100";
const CONTRIB = "99900008000100";
const FORN = "99900009000100";

async function request(base, feed, environment = "demo", state = "DONE", errorCode = null) {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt", "ticket", "errorCode") VALUES ($1, $5, $6, $2, $7::"Feed", $3, $8, now(), $4, $9) RETURNING "id"`,
    [randomUUID(), base, randomUUID(), `tq-${base}-${seq}`, environment, `cred-05l-${(seq += 1)}`, feed, state, errorCode]);
  return rows[0].id;
}

async function promoteBody(base, feed, gerado, registros, items, recordCount, { historico = true, environment = "demo" } = {}) {
  const current = (await get(`/coverage/current?environment=${environment}&baseCnpj=${base}&feed=${feed}`)).json()
    .declaration;
  const requestId = await request(base, feed, environment);
  const ticket = (await db(`SELECT "ticket" FROM "SyncRequest" WHERE "id" = $1`, [requestId]))[0].ticket;
  const sha256 = sha(`${base}-${randomUUID()}`);
  const arquivo = { tiqueteSolicitacao: ticket, ni: base, niInformado: base, niConsumidor: "01234567890", geradoEm: gerado,
    registros };
  const payload = batchBody({
    requestId, environment, baseCnpj: base, origin: `RFB_${feed}`, sha256, schemaVersion: SCHEMA[feed], generatedAt: gerado,
    recordCount, items, coverage: { ...coverage, basedOnSeq: current?.seq ?? null },
    rawRef: `rfb/${environment}/${base}/${feed.toLowerCase()}/${sha256}.json`, rawBytes: 100,
    ...(historico ? { historico: arquivo } : {}),
  });
  const response = await post("/source-batches", payload);
  assert.equal(response.statusCode, 201, response.body);
  return response.json().id;
}

/**
 * Lote PAGAMENTOS ou RECOLHIMENTOS pela rota real. itens: [{darf, tipo, sequencial, pa, arrecadacao, vencimento, chave,
 * principal, multa, juros, total}] (RAD: vencimento date-time; PCONT e recolhimento: date).
 */
async function promoteDarf(base, feed, gerado, itens, options = {}) {
  const darfs = new Map();
  let ordinal = 0;
  for (const item of itens) {
    const tipo = item.tipo ?? 1;
    const key = `${item.darf}|${item.arrecadacao ?? "2026-09-15"}`;
    if (!darfs.has(key)) darfs.set(key, { numeroDarf: item.darf, tipo, dataArrecadacao: item.arrecadacao ?? "2026-09-15", composicao: [] });
    ordinal += 1;
    const rad = feed === "PAGAMENTOS" && tipo === 1;
    darfs.get(key).composicao.push({
      ordinal, sequencial: item.sequencial ?? 1, pa: item.pa ?? "2026-08",
      vencimento: item.vencimento ?? (rad ? "2026-09-20T12:00:00-03:00" : "2026-09-20"),
      niContribuinte: rad ? CONTRIB : null, niFornecedor: feed === "RECOLHIMENTOS" ? FORN : null,
      chaveDfe: item.chave ?? null, principal: item.principal ?? "10.00", multa: item.multa ?? "0.00",
      juros: item.juros ?? "0.00", total: item.total ?? "10.00", sourcePointer: `/apuracao/0/pagamentos/0/composicao/${ordinal - 1}`,
    });
  }
  const registros = [...darfs.values()].map((darf, index) => {
    const rad = feed === "PAGAMENTOS" && darf.tipo === 1;
    const pcont = feed === "PAGAMENTOS" && darf.tipo === 2;
    return { ordinal: index + 1, dataArrecadacao: darf.dataArrecadacao, numeroDarf: darf.numeroDarf, tipo: darf.tipo,
      niAdquirente: rad ? ADQ : null, niContribuinte: pcont ? CONTRIB : null, sourcePointer: `/apuracao/0/pagamentos/${index}`,
      composicao: darf.composicao };
  });
  let factOrdinal = 0;
  const items = registros.flatMap((darf) => darf.composicao.flatMap((c) => ["principal", "multa", "juros", "total"].map((column) => {
    factOrdinal += 1;
    return {
      ordinal: factOrdinal, key: `of1:${darf.tipo}:${darf.numeroDarf}:${c.sequencial}`, amount: c[column], pa: c.pa,
      metric: `${PREFIX[feed]}_${column.toUpperCase()}`, originAt: gerado, originSource: "GERADO_EM", tipo: darf.tipo,
      numeroDarf: darf.numeroDarf, sequencial: c.sequencial, perspective: PERSPECTIVE[feed],
      sourcePointer: `${c.sourcePointer}/${column}`, valueSource: "INFORMADO",
      attributes: { dataArrecadacao: darf.dataArrecadacao, vencimento: c.vencimento },
    };
  })));
  return promoteBody(base, feed, gerado, registros, items, ordinal, options);
}

async function lines(base, body = {}, status = 200) {
  const response = await post("/rfb-history/darf-lines", { environment: "demo", baseCnpj: base, feed: "PAGAMENTOS",
    base: "pa", de: "2026-01", ate: "2026-12", ...body });
  assert.equal(response.statusCode, status, response.body);
  return response.json();
}

const T0 = "2026-09-01T10:00:00.000000Z";
const T1 = "2026-09-05T11:00:00.000000Z";
const T2 = "2026-09-10T11:00:00.000000Z";
const D1 = "99900000000000701";
const D2 = "99900000000000702";
const D3 = "99900000000000703";

describe("05L-F1 · darf-lines · vigência por (pa, itemKey), uma linha só", () => {
  test("mais nova vence; arquivo atrasado não vence; corte passado reproduz; nada além do contrato", async () => {
    const base = fresh();
    const vazio = await lines(base);
    assert.deepEqual([vazio.total, vazio.totais, vazio.linhas, vazio.naoFecham, vazio.conflitos, vazio.cobertura],
      [0, null, [], 0, 0, { lotesOficiais: 0, semHistorico: 0 }]);
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D1, principal: "10.00", total: "10.00" }]);
    const antes = await clock();
    await promoteDarf(base, "PAGAMENTOS", T2, [{ darf: D1, principal: "20.00", total: "20.00" }]);
    await promoteDarf(base, "PAGAMENTOS", T0, [{ darf: D1, principal: "30.00", total: "30.00" }]);
    const agora = await lines(base);
    assert.equal(agora.total, 1);
    assert.deepEqual(agora.totais, { principal: "20.00", multa: "0.00", juros: "0.00", total: "20.00" });
    assert.deepEqual(agora.cobertura, { lotesOficiais: 3, semHistorico: 0 });
    assert.deepEqual(Object.keys(agora.linhas[0]).sort(), ["chaveDfe", "dataArrecadacao", "juros", "multa", "niAdquirente",
      "niFornecedor", "numeroDarf", "pa", "principal", "sequencial", "tipo", "total", "vencimentoData", "vencimentoEm"]);
    assert.ok(!JSON.stringify(agora).includes(CONTRIB), "NI do contribuinte não sai");
    assert.equal(agora.linhas[0].niAdquirente, ADQ);
    const passado = await lines(base, { corteConhecimento: antes });
    assert.equal(passado.corte, antes);
    assert.deepEqual([passado.total, passado.totais.total], [1, "10.00"]);
  });

  test("empate igual conta uma vez; empate divergente sai dos totais e conta em conflitos", async () => {
    const base = fresh();
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D1 }, { darf: D2, principal: "5.00", total: "5.00" }]);
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D1 }, { darf: D2, principal: "6.00", total: "6.00" }]);
    const page = await lines(base);
    assert.deepEqual([page.total, page.conflitos, page.totais.total], [1, 1, "10.00"]);
    assert.deepEqual(page.linhas.map((l) => l.numeroDarf), [D1]);
  });

  test("valores informados: linha que não fecha conta em naoFecham; centavos exatos; Σ páginas = totais", async () => {
    const base = fresh();
    const itens = Array.from({ length: 7 }, (_, i) => ({ darf: `9990000000000080${i}`, principal: `${i}.33`, multa: "0.11",
      juros: "0.01", total: i === 3 ? "99.99" : `${i}.45` }));
    await promoteDarf(base, "PAGAMENTOS", T1, itens);
    const pages = [];
    for (let pagina = 1; pagina <= 3; pagina += 1) pages.push(await lines(base, { tamanho: 3, pagina, ordenar: "numeroDarf", direcao: "asc" }));
    assert.deepEqual(pages.map((p) => p.linhas.length), [3, 3, 1]);
    const all = pages.flatMap((p) => p.linhas);
    assert.deepEqual(all.map((l) => l.numeroDarf), itens.map((i) => i.darf));
    const cents = (field) => all.reduce((sum, l) => sum + BigInt(l[field].replace(".", "")), 0n);
    for (const field of ["principal", "multa", "juros", "total"]) {
      assert.equal(cents(field), BigInt(pages[0].totais[field].replace(".", "")), field);
    }
    assert.equal(pages[0].totais.total, "120.69");
    assert.equal(pages[0].naoFecham, 1);
    assert.equal(all[3].total, "99.99", "total informado, nunca recalculado");
  });

  test("três bases de data, vencimento RAD no dia de Brasília, PCONT sem chave e filtros", async () => {
    const base = fresh();
    await promoteDarf(base, "PAGAMENTOS", T1, [
      { darf: D1, tipo: 1, pa: "2026-07", arrecadacao: "2026-08-10", vencimento: "2026-08-21T01:30:00Z", chave: "SINT-05L-K1" },
      { darf: D2, tipo: 2, pa: "2026-08", arrecadacao: "2026-09-10", vencimento: "2026-09-20" },
      { darf: D3, tipo: 2, sequencial: 1, pa: "2026-08", arrecadacao: "2026-09-12", vencimento: "2026-09-25" },
      { darf: D3, tipo: 2, sequencial: 2, pa: "2026-09", arrecadacao: "2026-09-12", vencimento: "2026-10-25" },
    ]);
    const darfs = async (body) => (await lines(base, { ordenar: "numeroDarf", direcao: "asc", ...body })).linhas
      .map((l) => `${l.numeroDarf.slice(-3)}:${l.sequencial}`);
    assert.deepEqual(await darfs({ base: "pa", de: "2026-08", ate: "2026-08" }), ["702:1", "703:1"]);
    assert.deepEqual(await darfs({ base: "arrecadacao", de: "2026-08-01", ate: "2026-08-31" }), ["701:1"]);
    // 2026-08-21T01:30Z = 20/08 22:30 em Brasília.
    assert.deepEqual(await darfs({ base: "vencimento", de: "2026-08-20", ate: "2026-08-20" }), ["701:1"]);
    assert.deepEqual(await darfs({ base: "vencimento", de: "2026-08-21", ate: "2026-08-21" }), []);
    assert.deepEqual(await darfs({ base: "vencimento", de: "2026-09-01", ate: "2026-10-31" }), ["702:1", "703:1", "703:2"]);
    assert.deepEqual(await darfs({ tipo: 1 }), ["701:1"]);
    assert.deepEqual(await darfs({ numeroDarf: D3 }), ["703:1", "703:2"]);
    assert.deepEqual(await darfs({ chave: "sint-05l-k" }), ["701:1"]);
    const rad = (await lines(base, { tipo: 1 })).linhas[0];
    assert.deepEqual([rad.vencimentoData, rad.vencimentoEm], [null, "2026-08-21T01:30:00.000000Z"]);
    const pcont = (await lines(base, { numeroDarf: D2 })).linhas[0];
    assert.deepEqual([pcont.vencimentoData, pcont.vencimentoEm, pcont.chaveDfe, pcont.niAdquirente], ["2026-09-20", null, null, null]);
    const porVencimento = await darfs({ ordenar: "vencimento", direcao: "desc" });
    assert.deepEqual(porVencimento, ["703:2", "703:1", "702:1", "701:1"]);
  });

  test("escopo isolado por raiz, ambiente e feed (as perspectivas nunca se misturam)", async () => {
    const base = fresh();
    const outra = fresh();
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D1 }]);
    await promoteDarf(base, "RECOLHIMENTOS", T1, [{ darf: D2, chave: "SINT-05L-R1", principal: "3.00", total: "3.00" }]);
    await promoteDarf(outra, "PAGAMENTOS", T1, [{ darf: D3 }]);
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D3, principal: "4.00", total: "4.00" }], { environment: "homologacao" });
    assert.deepEqual((await lines(base)).linhas.map((l) => l.numeroDarf), [D1]);
    const rec = await lines(base, { feed: "RECOLHIMENTOS" });
    assert.deepEqual([rec.linhas.map((l) => l.numeroDarf), rec.totais.total, rec.linhas[0].niFornecedor], [[D2], "3.00", FORN]);
    assert.deepEqual((await lines(base, { environment: "homologacao" })).totais.total, "4.00");
  });

  test("AT-12 · 04C critério 1: DARF com dois sequenciais = duas linhas, total = soma, cada uma com o seu lote", async () => {
    const base = fresh();
    const anterior = await promoteDarf(base, "PAGAMENTOS", T0, [{ darf: D1, tipo: 2, principal: "1.00", total: "1.00" }]);
    const lote = await promoteDarf(base, "PAGAMENTOS", T1, [
      { darf: D2, tipo: 2, sequencial: 1, principal: "10.00", multa: "2.00", juros: "1.00", total: "13.00" },
      { darf: D2, tipo: 2, sequencial: 2, principal: "20.00", multa: "4.00", juros: "3.00", total: "27.00" },
    ]);
    assert.notEqual(lote, anterior);
    const caixa = await lines(base, { numeroDarf: D2, ordenar: "numeroDarf", direcao: "asc" });
    assert.deepEqual(caixa.linhas.map((l) => [l.numeroDarf, l.sequencial, l.principal, l.multa, l.juros, l.total]), [
      [D2, 1, "10.00", "2.00", "1.00", "13.00"], [D2, 2, "20.00", "4.00", "3.00", "27.00"]]);
    assert.deepEqual([caixa.total, caixa.totais], [2, { principal: "30.00", multa: "6.00", juros: "4.00", total: "40.00" }]);
    const gravadas = await db(`SELECT "sequencial", "itemKey", "batchId"::text AS "batchId" FROM "RfbDarfComposicao"
      WHERE "baseCnpj" = $1 AND "numeroDarf" = $2 ORDER BY "sequencial"`, [base, D2]);
    assert.deepEqual(gravadas, [1, 2].map((sequencial) => ({ sequencial, itemKey: `of1:2:${D2}:${sequencial}`, batchId: lote })));
    const response = await get(`/rfb-facts?environment=demo&baseCnpj=${base}&feed=PAGAMENTOS&pa=2026-08`);
    assert.equal(response.statusCode, 200, response.body);
    const { facts } = response.json();
    const totais = facts.filter((f) => f.metric === "PAGAMENTO_TOTAL")
      .map((f) => [f.itemKey, f.amount, f.batchId, f.sourcePointer]);
    assert.deepEqual(totais, [
      [`of1:2:${D1}:1`, "1.00", anterior, "/apuracao/0/pagamentos/0/composicao/0/total"],
      [`of1:2:${D2}:1`, "13.00", lote, "/apuracao/0/pagamentos/0/composicao/0/total"],
      [`of1:2:${D2}:2`, "27.00", lote, "/apuracao/0/pagamentos/0/composicao/1/total"]]);
    assert.equal(facts.filter((f) => f.batchId === lote).length, 8);
  });

  test("AT-12 · 04C critério 2: RAD nos dois feeds conta uma vez em cada visão, mesmo com reentrega", async () => {
    const base = fresh();
    const rad = { darf: D1, tipo: 1, sequencial: 1, chave: "SINT-04C-RAD", principal: "10.00", multa: "0.20", juros: "0.13",
      total: "10.33" };
    const pagamentos = [rad, { darf: D2, tipo: 2, principal: "5.00", total: "5.00" }];
    await promoteDarf(base, "PAGAMENTOS", T1, pagamentos);
    await promoteDarf(base, "RECOLHIMENTOS", T1, [rad, { darf: D3, principal: "3.00", total: "3.00" }]);
    await promoteDarf(base, "PAGAMENTOS", T2, pagamentos); // reentrega em arquivo mais novo
    for (const [feed, exclusivo, total] of [["PAGAMENTOS", D2, "15.33"], ["RECOLHIMENTOS", D3, "13.33"]]) {
      const visao = await lines(base, { feed, ordenar: "numeroDarf", direcao: "asc" });
      assert.deepEqual(visao.linhas.map((l) => [l.numeroDarf, l.sequencial]), [[D1, 1], [exclusivo, 1]], feed);
      assert.deepEqual([visao.total, visao.totais.total, visao.conflitos], [2, total, 0], feed);
    }
  });

  test("lote sem histórico conta em semHistorico; corte futuro = 409; campo desconhecido = 400", async () => {
    const base = fresh();
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D1 }], { historico: false });
    assert.deepEqual((await lines(base)).cobertura, { lotesOficiais: 1, semHistorico: 1 });
    const futuro = await post("/rfb-history/darf-lines", { environment: "demo", baseCnpj: base, feed: "PAGAMENTOS", base: "pa",
      de: "2026-08", ate: "2026-08", corteConhecimento: "2999-01-01T00:00:00Z" });
    assert.deepEqual([futuro.statusCode, futuro.json().code], [409, "CUTOFF_IN_FUTURE"]);
    const extra = await post("/rfb-history/darf-lines", { environment: "demo", baseCnpj: base, feed: "PAGAMENTOS", base: "pa",
      de: "2026-08", ate: "2026-08", valorHash: "x" });
    assert.equal(extra.statusCode, 400);
  });

  test("EXPLAIN ANALYZE da consulta exata (volume sintético moderado)", async () => {
    const base = fresh();
    const itens = Array.from({ length: 20000 }, (_, i) => ({
      darf: `999${String(800000 + Math.floor(i / 10)).padStart(14, "0")}`, sequencial: (i % 10) + 1, tipo: 2,
      pa: `2026-${String((i % 12) + 1).padStart(2, "0")}`, principal: "1.00", total: "1.00",
    }));
    for (let lote = 0; lote < 10; lote += 1) await promoteDarf(base, "PAGAMENTOS", T1, itens.slice(lote * 2000, (lote + 1) * 2000));
    const at = await clock();
    const body = { environment: "demo", baseCnpj: base, feed: "PAGAMENTOS", base: "pa", de: "2026-01", ate: "2026-12", tamanho: 100 };
    const query = darfLinesQuery(body, at);
    const rows = await db(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.text}`, query.values);
    const [plan] = rows[0]["QUERY PLAN"];
    assert.ok(Number.isFinite(plan["Execution Time"]));
    const page = await lines(base, { tamanho: 100 });
    assert.deepEqual([page.total, page.linhas.length, page.totais.total], [20000, 100, "20000.00"]);
    const pa = darfLinesQuery({ ...body, de: "2026-08", ate: "2026-08" }, at);
    const [planPa] = (await db(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${pa.text}`, pa.values))[0]["QUERY PLAN"];
    console.log(`darf-lines EXPLAIN ANALYZE ${itens.length} composições: 12 PAs ${plan["Execution Time"].toFixed(1)} ms; `
      + `1 PA ${planPa["Execution Time"].toFixed(1)} ms`);
  });
});

// ---- F2c · versões do documento ----

const COLS = [["DEBITO_APURADO", "apurado"], ["DEBITO_SALDO", "saldoDevedor"], ["DEBITO_EXTINTO", "extinto"],
  ["DEBITO_EXCEDENTE", "excedente"], ["DEBITO_INEXIGIVEL", "inexigivel"], ["DEBITO_SUSPENSO", "suspenso"],
  ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado"]];

function debito(ordinal, { chave = "SINT-05L-D1", origem = 0, atualizacao = "2026-08-13T21:19:16.123456Z", valores = {} } = {}) {
  const base = Object.fromEntries(COLS.map(([, key]) => [key, null]));
  return { ordinal, pa: "2026-08", origem, documento: 55, chave, emissao: "2026-08-03T04:53:58Z", registro: "2026-08-13T21:19:16Z",
    atualizacao, sourcePointer: `/apuracao/0/debitos/${ordinal - 1}`,
    valores: { ...base, apurado: "70.00", saldoDevedor: "70.00", ...valores } };
}

async function promoteDebitos(base, registros, options = {}) {
  let ordinal = 0;
  const items = registros.flatMap((item) => COLS.map(([metric, key]) => {
    ordinal += 1;
    const value = item.valores[key];
    return { ordinal, key: `of1:${item.origem}:${item.documento}:${item.chave}`, amount: value ?? "0.00", pa: item.pa, metric,
      originAt: item.atualizacao, originSource: "ATUALIZADO_EM", origem: item.origem, documento: item.documento,
      documentKey: item.chave, sourcePointer: `${item.sourcePointer}/cbs/${key}`,
      valueSource: value === null ? "OMITIDO_ZERO" : "INFORMADO", attributes: { emissao: item.emissao, registro: item.registro } };
  }));
  return promoteBody(base, "DEBITOS", "2026-08-27T14:48:05.123456Z", registros, items, registros.length, options);
}

async function versions(base, body = {}, status = 200) {
  const response = await post("/rfb-history/versions", { environment: "demo", baseCnpj: base, feed: "DEBITOS", pa: "2026-08",
    chave: "SINT-05L-D1", ...body });
  assert.equal(response.statusCode, status, response.body);
  return response.json();
}

describe("05L-F2c · versions", () => {
  test("ordem D7, vigente, reentrega, null preservado, corte passado, keyset e escopo", async () => {
    const base = fresh();
    const A1 = "2026-08-13T21:19:16.123456Z";
    const A2 = "2026-08-20T10:00:00.000000Z";
    const l1 = await promoteDebitos(base, [debito(1, { atualizacao: A1 })]);
    const l2 = await promoteDebitos(base, [debito(1, { atualizacao: A1 })]); // reentrega idêntica
    const antes = await clock();
    const l3 = await promoteDebitos(base, [debito(1, { atualizacao: A2, valores: { extinto: "0.00" } }),
      debito(2, { chave: "SINT-05L-OUTRA" })]);
    const page = await versions(base);
    assert.deepEqual(page.versoes.map((v) => [v.loteId, v.atualizacao, v.vigente, v.conflito]),
      [[l3, A2, true, false], [l1, A1, false, false], [l2, A1, false, false]]);
    assert.equal(page.versoes[0].valores.extinto, "0.00");
    assert.equal(page.versoes[1].valores.extinto, null);
    assert.deepEqual(Object.keys(page.versoes[0]).sort(), ["atualizacao", "conflito", "documento", "escritaPor", "itemKey",
      "knownAt", "loteId", "loteVersao", "origem", "valores", "vigente"]);
    assert.deepEqual(page.cobertura, { lotesOficiais: 3, semHistorico: 0 });
    const passado = await versions(base, { corteConhecimento: antes });
    assert.deepEqual(passado.versoes.map((v) => [v.loteId, v.vigente]), [[l1, true], [l2, false]]);
    const vistos = [];
    let cursor;
    do {
      const p = await versions(base, { limit: 1, ...(cursor ? { cursor } : {}) });
      vistos.push(...p.versoes.map((v) => v.loteId));
      cursor = p.nextCursor;
    } while (cursor && vistos.length < 10);
    assert.deepEqual(vistos, [l3, l1, l2]);
    assert.deepEqual((await versions(fresh())).versoes, []);
    assert.deepEqual((await versions(base, { environment: "homologacao" })).versoes, []);
  });

  test("empate divergente na maior atualização = conflito; lote sem histórico em semHistorico", async () => {
    const base = fresh();
    await promoteDebitos(base, [debito(1)]);
    await promoteDebitos(base, [debito(1, { valores: { saldoDevedor: "60.00" } })]);
    const page = await versions(base);
    assert.deepEqual(page.versoes.map((v) => [v.vigente, v.conflito]), [[true, true], [false, true]]);
    await promoteDebitos(base, [debito(1, { atualizacao: "2026-08-30T00:00:00.000000Z" })], { historico: false });
    assert.deepEqual((await versions(base)).cobertura, { lotesOficiais: 3, semHistorico: 1 });
  });
});

// ---- F2b · estado dos feeds ----

describe("05L-F2b · feeds", () => {
  test("quatro feeds sempre; consulta com falha e lote antigo separados; lote vazio ≠ sem consulta; nada sensível", async () => {
    const base = fresh();
    const vazio = (await get(`/rfb-history/feeds?environment=demo&baseCnpj=${base}`)).json();
    assert.deepEqual(vazio.feeds.map((f) => [f.feed, f.consulta, f.ingestao, f.cobertura, f.lotes, f.semHistorico, f.desvios]), [
      ["DEBITOS", null, null, null, 0, 0, 0], ["CREDITOS", null, null, null, 0, 0, 0],
      ["PAGAMENTOS", null, null, null, 0, 0, 0], ["RECOLHIMENTOS", null, null, null, 0, 0, 0]]);
    await promoteDebitos(base, [debito(1)]);
    await request(base, "DEBITOS", "demo", "ERRO", "RFB_SITUACAO_ERRO");
    await promoteDarf(base, "RECOLHIMENTOS", T1, []);
    await promoteDarf(base, "PAGAMENTOS", T1, [{ darf: D1 }], { historico: false });
    const reqId = await request(base, "CREDITOS", "demo", "ERRO", "ARQUIVO_SCHEMA_INCOMPATIVEL");
    await db(`INSERT INTO "RfbSchemaDrift" ("id", "environment", "baseCnpj", "feed", "etapa", "codigo", "schemaVersion",
      "sha256", "requestId") VALUES (gen_random_uuid(), 'demo', $1, 'CREDITOS', 'INGESTAO', 'SCHEMA', 'rfb-x', $2, $3)`,
    [base, sha("drift"), reqId]);
    const response = await get(`/rfb-history/feeds?environment=demo&baseCnpj=${base}`);
    assert.equal(response.statusCode, 200);
    const feeds = Object.fromEntries(response.json().feeds.map((f) => [f.feed, f]));
    assert.deepEqual([feeds.DEBITOS.consulta.state, feeds.DEBITOS.consulta.errorCode], ["ERRO", "RFB_SITUACAO_ERRO"]);
    assert.deepEqual([feeds.DEBITOS.ingestao.version, feeds.DEBITOS.ingestao.recordCount, feeds.DEBITOS.lotes], [1, 1, 1]);
    assert.deepEqual(feeds.DEBITOS.cobertura, { state: "INDETERMINADA", reasons: ["SEM_BASELINE"] });
    assert.deepEqual([feeds.RECOLHIMENTOS.ingestao.recordCount, feeds.RECOLHIMENTOS.consulta.state], [0, "DONE"]);
    assert.deepEqual([feeds.PAGAMENTOS.semHistorico, feeds.PAGAMENTOS.lotes], [1, 1]);
    assert.deepEqual([feeds.CREDITOS.ingestao, feeds.CREDITOS.desvios, feeds.CREDITOS.consulta.errorCode],
      [null, 1, "ARQUIVO_SCHEMA_INCOMPATIVEL"]);
    const text = response.body;
    for (const sensitive of [`tq-${base}`, "01234567890", base + "000", "rawRef", "sha256", "ticket"]) {
      assert.ok(!text.includes(sensitive), `não expõe ${sensitive}`);
    }
    const outro = (await get(`/rfb-history/feeds?environment=homologacao&baseCnpj=${base}`)).json();
    assert.ok(outro.feeds.every((f) => f.lotes === 0 && f.consulta === null));
  });
});
