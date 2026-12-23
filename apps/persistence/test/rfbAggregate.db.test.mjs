// SPEC 04E-S1/S2 · agregação e lista tipadas em PostgreSQL real (CBS_TEST_DATABASE_URL). Somente dados sintéticos
// (raízes 96xxxxxx, chaves SINT-04E-*); nenhuma chamada à Receita. Lotes promovidos pela rota real com `historico`
// (paridade da 02H), exceto o volume acima de 50 mil documentos, gravado direto por SQL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, batchBody, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";
import { bulkDebitos } from "./fixtures/historico-volume.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_agregacao_04e");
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
const fresh = () => `96${String((seq += 1)).padStart(6, "0")}`;
const post = (path, payload) => app.inject({ method: "POST", url: `/internal/v1${path}`, headers: AUTH, payload });
const get = (path) => app.inject({ method: "GET", url: `/internal/v1${path}`, headers: AUTH });
const clock = async () => (await db(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`))[0].at;
const GERADO = "2026-08-27T14:48:05.123456Z";
const SCHEMA = { DEBITOS: "rfb-1.0.0.29bcfeed8a68", CREDITOS: "rfb-1.0.0.1cf0d4578584" };
const COLUMNS = {
  DEBITOS: [["DEBITO_APURADO", "apurado"], ["DEBITO_SALDO", "saldoDevedor"], ["DEBITO_EXTINTO", "extinto"],
    ["DEBITO_EXCEDENTE", "excedente"], ["DEBITO_INEXIGIVEL", "inexigivel"], ["DEBITO_SUSPENSO", "suspenso"],
    ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado"]],
  CREDITOS: [["CREDITO_APURADO", "apurado"], ["CREDITO_A_APROPRIAR", "aApropriar"], ["CREDITO_APROPRIADO", "apropriado"],
    ["CREDITO_UTILIZADO", "utilizado"], ["CREDITO_SALDO", "saldoCredor"], ["CREDITO_EXCEDENTE", "excedente"],
    ["CREDITO_INAPROPRIAVEL", "inapropriavel"], ["CREDITO_SUSPENSO", "suspenso"], ["CREDITO_PRESCRITO", "prescrito"],
    ["CREDITO_INUTILIZAVEL", "inutilizavel"], ["CREDITO_RESTABELECIDO", "restabelecido"],
    ["CREDITO_PEDIDO_RESSARCIMENTO", "pedidoRessarcimento"]],
};
const coverage = { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
  reviewer: null, basedOnSeq: null };

/** Registro sintético; `valores` parcial completa as chaves do feed com null (obrigatórias com o apurado). */
function registro(feed, ordinal, { chave = `SINT-04E-${ordinal}`, origem = 0, documento = 55,
  atualizacao = "2026-08-13T21:19:16.123456Z", emissao = "2026-06-03T04:53:58Z", valores = {} } = {}) {
  const base = Object.fromEntries(COLUMNS[feed].map(([, key]) => [key, null]));
  const required = feed === "DEBITOS" ? { apurado: "70.00", saldoDevedor: "70.00" } : { apurado: "50.00", saldoCredor: "50.00" };
  return {
    ordinal, pa: "2026-06", origem, documento, chave, emissao, registro: "2026-08-13T21:19:16Z", atualizacao,
    sourcePointer: `/apuracao/0/${feed.toLowerCase()}/${ordinal - 1}`, valores: { ...base, ...required, ...valores },
  };
}

function items(feed, registros) {
  let ordinal = 0;
  return registros.flatMap((item) => COLUMNS[feed].map(([metric, key]) => {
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

async function request(base, feed) {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt", "ticket") VALUES ($1, 'demo', $5, $2, $6::"Feed", $3, 'DONE', now(), $4) RETURNING "id"`,
    [randomUUID(), base, randomUUID(), `tq-${base}`, `cred-04e-${(seq += 1)}`, feed]);
  return rows[0].id;
}

/** Lote oficial promovido pela rota real. historico = false simula o lote anterior à 02H (pendente de backfill). */
async function promote(base, feed, registros, { historico = true } = {}) {
  const current = (await get(`/coverage/current?environment=demo&baseCnpj=${base}&feed=${feed}`)).json().declaration;
  const requestId = await request(base, feed);
  const sha256 = sha(`${base}-${randomUUID()}`);
  const arquivo = { tiqueteSolicitacao: `tq-${base}`, ni: base, niInformado: base, niConsumidor: "01234567890",
    geradoEm: GERADO, registros };
  const payload = batchBody({
    requestId, baseCnpj: base, origin: `RFB_${feed}`, sha256, schemaVersion: SCHEMA[feed], generatedAt: GERADO,
    recordCount: registros.length, items: items(feed, registros), coverage: { ...coverage, basedOnSeq: current?.seq ?? null },
    rawRef: `rfb/demo/${base}/${feed.toLowerCase()}/${sha256}.json`, rawBytes: 100,
    ...(historico ? { historico: arquivo } : {}),
  });
  const response = await post("/source-batches", payload);
  assert.equal(response.statusCode, 201, response.body);
  return response.json().id;
}

const aggregate = async (base, body = {}, feed = "DEBITOS") => {
  const response = await post("/rfb-history/aggregate", {
    environment: "demo", baseCnpj: base, feed, pa: "2026-06", conflito: "EXCLUIR_DOCUMENTO",
    medidas: COLUMNS[feed].map(([metric]) => metric), ...body,
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
};

/** Todas as páginas da lista; confere ordem estável (sem repetição) e devolve os registros e o número de páginas. */
async function allRows(base, body = {}, feed = "DEBITOS") {
  const registros = [];
  let cursor;
  let pages = 0;
  do {
    const response = await post("/rfb-history/rows", {
      environment: "demo", baseCnpj: base, feed, pa: "2026-06", conflito: "EXCLUIR_DOCUMENTO", ...body,
      ...(cursor ? { cursor } : {}),
    });
    assert.equal(response.statusCode, 200, response.body);
    const page = response.json();
    registros.push(...page.registros);
    cursor = page.nextCursor;
    pages += 1;
    assert.ok(pages < 10_000, "paginação sem fim");
  } while (cursor);
  assert.equal(new Set(registros.map((r) => r.itemKey)).size, registros.length, "registro repetido entre páginas");
  return { registros, pages };
}

const cents = (text) => BigInt(text.replace("-", "").replace(".", "")) * (text.startsWith("-") ? -1n : 1n);
const fromCents = (value) => {
  const sign = value < 0n ? "-" : "";
  const abs = (value < 0n ? -value : value).toString().padStart(3, "0");
  return `${sign}${abs.slice(0, -2)}.${abs.slice(-2)}`;
};
/** Σ de uma coluna na lista (null fora); null se nenhum registro informa. */
function sumColumn(registros, column) {
  const values = registros.map((r) => r.valores[column]).filter((v) => v !== null);
  return values.length === 0 ? null : fromCents(values.reduce((acc, v) => acc + cents(v), 0n));
}

/** EAV vigente (rfb-snapshot) por itemKey|métrica e chaves em conflito, no corte dado. */
async function snapshot(base, feed, corte) {
  const facts = [];
  let after;
  do {
    const query = `environment=demo&baseCnpj=${base}&pa=2026-06&feed=${feed}&limit=1000&corteConhecimento=${corte}`
      + (after ? `&after=${after}` : "");
    const response = await get(`/rfb-snapshot?${query}`);
    assert.equal(response.statusCode, 200, response.body);
    facts.push(...response.json().facts);
    after = response.json().nextAfter;
  } while (after);
  return facts;
}

/** Paridade EAV × tipado no mesmo corte: mesmas chaves em conflito e, fora delas, mesmo valor, origem e lote. */
async function assertParity(base, feed, corte) {
  const eav = await snapshot(base, feed, corte);
  const { registros } = await allRows(base, { conflito: "MARCAR", corteConhecimento: corte }, feed);
  const eavConflicts = new Set(eav.filter((f) => f.conflitoVersao).map((f) => f.documentKey));
  const typedConflicts = new Set(registros.filter((r) => r.conflitoVersao).map((r) => r.chave));
  assert.deepEqual([...typedConflicts].sort(), [...eavConflicts].sort(), "chaves em conflito divergem");
  const fromEav = eav.filter((f) => !eavConflicts.has(f.documentKey))
    .map((f) => [`${f.itemKey}|${f.metric}`, f.amount, f.valueSource, f.loteId, f.originAt]).sort();
  const fromTyped = registros.filter((r) => !typedConflicts.has(r.chave)).flatMap((r) => COLUMNS[feed].map(([metric, key]) => [
    `${r.itemKey}|${metric}`, r.valores[key] ?? "0.00", r.valores[key] === null ? "OMITIDO_ZERO" : "INFORMADO", r.loteId,
    r.atualizacao])).sort();
  assert.equal(fromTyped.length, fromEav.length, "quantidade de fatos diverge");
  for (let i = 0; i < fromEav.length; i += 1) {
    const [key, amount, source, lote, origin] = fromEav[i];
    const [tKey, tAmount, tSource, tLote, tOrigin] = fromTyped[i];
    assert.deepEqual([tKey, tAmount, tSource, tLote], [key, amount, source, lote]);
    assert.equal(Date.parse(tOrigin), new Date(origin).getTime(), key);
  }
  return { eav: eav.length, typed: registros.length, conflicts: [...typedConflicts] };
}

describe("04E-S1 · agregação tipada (vigência D7)", () => {
  test("02F · a versão mais nova vence (100,00, não 80,00); arquivo atrasado não vence; corte passado reproduz", async () => {
    const base = fresh();
    const cut0 = await clock();
    const novo = [registro("DEBITOS", 1, { chave: "SINT-04E-K1", atualizacao: "2026-08-20T10:00:00Z",
      valores: { apurado: "100.00", saldoDevedor: "100.00" } }), registro("DEBITOS", 2, { chave: "SINT-04E-K2" })];
    const loteNovo = await promote(base, "DEBITOS", novo);
    const cut1 = await clock();
    const atrasado = [registro("DEBITOS", 1, { chave: "SINT-04E-K1", atualizacao: "2026-08-13T10:00:00Z",
      valores: { apurado: "80.00", saldoDevedor: "80.00" } })];
    await promote(base, "DEBITOS", atrasado);

    const now = await aggregate(base);
    assert.equal(now.total.DEBITO_APURADO, "170.00");
    assert.equal(now.total.DEBITO_SALDO, "170.00");
    assert.deepEqual([now.registros, now.documentos, now.conflitos], [2, 2, { registros: 0, documentos: 0 }]);
    assert.deepEqual(now.lotes.map((l) => [l.loteId, l.registros, l.escritaPor]), [[loteNovo, 2, "INGESTAO"]]);
    assert.deepEqual(now.cobertura, { lotesOficiais: 2, semHistorico: 0, loteIdsSemHistorico: [] });
    assert.deepEqual((await aggregate(base, { corteConhecimento: cut1 })).total, now.total);
    const before = await aggregate(base, { corteConhecimento: cut0 });
    assert.deepEqual([before.total.DEBITO_APURADO, before.registros, before.lotes, before.cobertura.lotesOficiais],
      [null, 0, [], 0]);
    const parity = await assertParity(base, "DEBITOS", now.corte);
    assert.deepEqual([parity.eav, parity.typed, parity.conflicts], [14, 2, []]);
    // Mesmo corpo = mesma resposta (POST idempotente, nada gravado).
    assert.deepEqual(await aggregate(base, { corteConhecimento: now.corte }), now);
  });

  test("02H · empate divergente = conflito e o documento (todos os registros da chave) sai do total", async () => {
    const base = fresh();
    const T = "2026-08-20T10:00:00Z";
    await promote(base, "DEBITOS", [
      registro("DEBITOS", 1, { chave: "SINT-04E-EMP", atualizacao: T, valores: { apurado: "100.00", saldoDevedor: "100.00" } }),
      registro("DEBITOS", 2, { chave: "SINT-04E-EMP", origem: 20, atualizacao: T, valores: { apurado: "5.00", saldoDevedor: "5.00" } }),
      registro("DEBITOS", 3, { chave: "SINT-04E-OK", valores: { apurado: "30.00", saldoDevedor: "30.00" } }),
      registro("DEBITOS", 4, { chave: "SINT-04E-IGUAL", atualizacao: T, valores: { apurado: "9.00", saldoDevedor: "9.00" } }),
    ]);
    const primeiro = (await aggregate(base)).lotes[0].loteId;
    await promote(base, "DEBITOS", [
      registro("DEBITOS", 1, { chave: "SINT-04E-EMP", atualizacao: T, valores: { apurado: "90.00", saldoDevedor: "100.00" } }),
      registro("DEBITOS", 2, { chave: "SINT-04E-IGUAL", atualizacao: T, valores: { apurado: "9.00", saldoDevedor: "9.00" } }),
    ]);
    const result = await aggregate(base);
    assert.equal(result.total.DEBITO_APURADO, "39.00");
    assert.deepEqual([result.registros, result.documentos, result.conflitos], [2, 2, { registros: 2, documentos: 1 }]);
    // Empate com o mesmo vetor não é conflito: vence o conhecido antes (primeiro lote).
    assert.deepEqual(result.lotes.map((l) => [l.loteId, l.registros]), [[primeiro, 2]]);
    const { registros } = await allRows(base, { conflito: "MARCAR" });
    const emp = registros.filter((r) => r.chave === "SINT-04E-EMP").map((r) => [r.origem, r.conflitoVersao, r.documentoEmConflito]);
    assert.deepEqual(emp.sort(), [[0, true, true], [20, false, true]]);
    const excluded = await allRows(base);
    assert.deepEqual(excluded.registros.map((r) => r.chave).sort(), ["SINT-04E-IGUAL", "SINT-04E-OK"]);
    const parity = await assertParity(base, "DEBITOS", result.corte);
    assert.deepEqual(parity.conflicts, ["SINT-04E-EMP"]);
  });

  test("NULL ≠ 0, dimensão, crédito, pendência de histórico e corte futuro", async () => {
    const base = fresh();
    await promote(base, "DEBITOS", [
      registro("DEBITOS", 1, { chave: "SINT-04E-N1" }),
      registro("DEBITOS", 2, { chave: "SINT-04E-N2", valores: { extinto: "0.00" } }),
      registro("DEBITOS", 3, { chave: "SINT-04E-N3", origem: 20, documento: 65, valores: { extinto: "5.00" } }),
    ]);
    const result = await aggregate(base, { medidas: ["DEBITO_EXTINTO", "DEBITO_SUSPENSO"], dimensao: "origem" });
    assert.deepEqual(result.total, { DEBITO_EXTINTO: "5.00", DEBITO_SUSPENSO: null });
    assert.deepEqual(result.informados, { DEBITO_EXTINTO: 2, DEBITO_SUSPENSO: 0 });
    assert.deepEqual(result.semValor, { DEBITO_EXTINTO: 1, DEBITO_SUSPENSO: 3 });
    assert.deepEqual(result.grupos.map((g) => [g.chave, g.total.DEBITO_EXTINTO, g.registros]), [[0, "0.00", 2], [20, "5.00", 1]]);
    const filtered = await aggregate(base, { filtros: { documento: [65] } });
    assert.deepEqual([filtered.registros, filtered.total.DEBITO_APURADO], [1, "70.00"]);

    const pendente = await promote(base, "DEBITOS", [registro("DEBITOS", 1, { chave: "SINT-04E-SEMHIST" })], { historico: false });
    const pending = await aggregate(base);
    assert.deepEqual(pending.cobertura, { lotesOficiais: 2, semHistorico: 1, loteIdsSemHistorico: [pendente] });
    assert.equal(pending.registros, 3, "lote sem histórico não aparece no tipado");

    await promote(base, "CREDITOS", [
      registro("CREDITOS", 1, { chave: "SINT-04E-C1", valores: { saldoCredor: "40.00", apropriado: "50.00" } }),
      registro("CREDITOS", 2, { chave: "SINT-04E-C2", valores: { saldoCredor: "-2.00" } }),
    ]);
    const credit = await aggregate(base, {}, "CREDITOS");
    assert.equal(credit.total.CREDITO_SALDO, "38.00");
    assert.equal(credit.total.CREDITO_APROPRIADO, "50.00");
    assert.equal(credit.total.CREDITO_PEDIDO_RESSARCIMENTO, null);
    assert.deepEqual(credit.cobertura, { lotesOficiais: 1, semHistorico: 0, loteIdsSemHistorico: [] });
    await assertParity(base, "CREDITOS", credit.corte);

    const future = await post("/rfb-history/aggregate", { environment: "demo", baseCnpj: base, feed: "DEBITOS", pa: "2026-06",
      conflito: "EXCLUIR_DOCUMENTO", medidas: ["DEBITO_APURADO"], corteConhecimento: "2999-01-01T00:00:00Z" });
    assert.equal(future.statusCode, 409);
    assert.equal(future.json().code, "CUTOFF_IN_FUTURE");
    // Escopo isolado: outra raiz não vê nada.
    const other = await aggregate(fresh());
    assert.deepEqual([other.registros, other.total.DEBITO_APURADO, other.lotes], [0, null, []]);
  });
});

describe("04E-S2 · lista tipada com keyset", () => {
  test("Σ da lista paginada = total da agregação em vários filtros e ordenações; ordem estável", async () => {
    const base = fresh();
    const registros = Array.from({ length: 31 }, (_, i) => registro("DEBITOS", i + 1, {
      chave: `SINT-04E-L${String(i % 29).padStart(2, "0")}`, origem: i >= 29 ? 20 : 0, documento: i % 3 === 0 ? 65 : 55,
      emissao: `2026-06-${String((i % 28) + 1).padStart(2, "0")}T12:00:00Z`,
      atualizacao: `2026-08-${String((i % 27) + 1).padStart(2, "0")}T10:00:00Z`,
      valores: { apurado: `${(i * 7) % 50}.${String(i).padStart(2, "0")}`, saldoDevedor: `${i}.10`,
        extinto: i % 4 === 0 ? null : `${i % 5}.00`, suspenso: i % 2 === 0 ? `-${i + 1}.00` : null },
    }));
    await promote(base, "DEBITOS", registros);
    await promote(base, "DEBITOS", [registro("DEBITOS", 1, { chave: "SINT-04E-L03", documento: 65, atualizacao: "2026-08-04T10:00:00Z",
      valores: { apurado: "1.00", saldoDevedor: "1.00" } })]);  // empate divergente com o registro de i = 3
    const combos = [
      [{}, {}],
      [{ ordenar: "DEBITO_APURADO", direcao: "desc" }, {}],
      [{ ordenar: "DEBITO_EXTINTO" }, {}],
      [{ ordenar: "DEBITO_SUSPENSO", direcao: "desc" }, { origem: [0] }],
      [{ ordenar: "emissao", direcao: "desc" }, { documento: [65] }],
      [{ ordenar: "atualizacao" }, { atualizacaoDe: "2026-08-05T00:00:00Z", atualizacaoAntesDe: "2026-08-20T00:00:00Z" }],
      [{ ordenar: "chave", direcao: "desc" }, { chave: "l1" }],
      [{ ordenar: "origem", direcao: "desc" }, { valor: { medida: "DEBITO_EXTINTO", min: "1.00", max: "3.00" } }],
      [{ ordenar: "documento" }, { emissaoDe: "2026-06-10T00:00:00Z" }],
    ];
    for (const [order, filtros] of combos) {
      const label = JSON.stringify({ order, filtros });
      const total = await aggregate(base, { filtros });
      const { registros: page, pages } = await allRows(base, { ...order, filtros, limit: 4 });
      assert.equal(page.length, total.registros, label);
      assert.equal(new Set(page.map((r) => r.chave)).size, total.documentos, label);
      for (const [metric, column] of COLUMNS.DEBITOS) {
        assert.equal(sumColumn(page, column), total.total[metric], `${label} ${metric}`);
        assert.equal(page.filter((r) => r.valores[column] === null).length, total.semValor[metric], `${label} ${metric}`);
      }
      assert.ok(pages >= Math.ceil(page.length / 4), label);
      assert.ok(!page.some((r) => r.chave === "SINT-04E-L03"), `${label}: documento em conflito na lista`);
      // Ordem: nulos no fim e não decrescente (ou não crescente) entre páginas.
      if (order.ordenar?.startsWith("DEBITO_")) {
        const column = COLUMNS.DEBITOS.find(([metric]) => metric === order.ordenar)[1];
        const values = page.map((r) => r.valores[column]);
        const firstNull = values.indexOf(null);
        if (firstNull >= 0) assert.ok(values.slice(firstNull).every((v) => v === null), `${label}: nulo fora do fim`);
        const present = values.filter((v) => v !== null).map(cents);
        for (let i = 1; i < present.length; i += 1) {
          assert.ok(order.direcao === "desc" ? present[i - 1] >= present[i] : present[i - 1] <= present[i], label);
        }
      }
    }
    const single = await allRows(base, { ordenar: "DEBITO_APURADO", direcao: "desc", limit: 1000 });
    const paged = await allRows(base, { ordenar: "DEBITO_APURADO", direcao: "desc", limit: 3 });
    assert.deepEqual(paged.registros.map((r) => r.itemKey), single.registros.map((r) => r.itemKey), "ordem muda com a página");
  });

  test("04E-S6 · ordem por chave = ordem de bytes (COLLATE C), estável entre páginas, registros da chave contíguos", async () => {
    const base = fresh();
    const chaves = ["SINT-04E-a1", "SINT-04E-B2", "SINT-04E-_3", "SINT-04E-Z4", "SINT-04E-b5", "SINT-04E-A6"];
    const registros = chaves.flatMap((chave, i) => [
      registro("DEBITOS", 2 * i + 1, { chave, valores: { apurado: `${i + 1}.00`, saldoDevedor: `${i + 1}.00` } }),
      registro("DEBITOS", 2 * i + 2, { chave, origem: 20, valores: { apurado: "1.00", saldoDevedor: "1.00" } }),
    ]);
    await promote(base, "DEBITOS", registros);
    const bytes = [...chaves].sort();  // ordem de unidades de código = ordem de bytes UTF-8 para ASCII (Python idem)
    for (const direcao of ["asc", "desc"]) {
      const esperado = direcao === "asc" ? bytes : [...bytes].reverse();
      for (const limit of [1, 3, 1000]) {
        const { registros: page } = await allRows(base, { ordenar: "chave", direcao, limit });
        const ordem = page.map((r) => r.chave).filter((chave, i, all) => i === 0 || all[i - 1] !== chave);
        assert.deepEqual(ordem, esperado, `${direcao} limit ${limit}: chave fora da ordem de bytes ou não contígua`);
        for (let i = 1; i < page.length; i += 1) {
          if (page[i].chave === page[i - 1].chave) assert.ok(page[i - 1].itemKey < page[i].itemKey, "desempate por itemKey");
        }
      }
    }
  });

  test("06H-F3 · a chave é parte do itemKey nas duas tabelas: nenhuma versão pode trocar a chave de um itemKey", async () => {
    const base = fresh();
    for (const [feed, tabela] of [["DEBITOS", "RfbDebitoVersao"], ["CREDITOS", "RfbCreditoVersao"]]) {
      await promote(base, feed, [registro(feed, 1, { chave: "SINT-06H-K1" })]);
      const copia = (chave) => db(`INSERT INTO "${tabela}" SELECT (jsonb_populate_record(t, jsonb_build_object(
        'id', gen_random_uuid(), 'ordinal', 2, 'pa', '2026-07', 'chave', $2::text))).* FROM "${tabela}" AS t
        WHERE t."baseCnpj" = $1`, [base, chave]);
      // Mesmo itemKey (of1:0:55:SINT-06H-K1) com outra chave: recusado pelo CHECK do banco.
      await assert.rejects(copia("SINT-06H-K2"), (error) => error.code === "23514"
        && error.constraint === `${tabela}_item_key_check`);
      await copia("SINT-06H-K1");  // a mesma linha com a chave certa entra: a recusa acima é só pela chave
    }
  });

  test("06H-F3 · página por chave empurrada para a vigência = página calculada sobre a vigência inteira", async () => {
    const base = fresh();
    const T = "2026-08-20T10:00:00Z";
    const chaves = Array.from({ length: 17 }, (_, i) => `SINT-06H-${"aBcD_eZ"[i % 7]}${String(i).padStart(2, "0")}`);
    const lote = (dia, valor, usadas) => {
      let ordinal = 0;
      // Origem 21 com valor igual em todos os lotes: registro sem conflito próprio num documento em conflito.
      return usadas.flatMap((chave) => { const i = chaves.indexOf(chave);
        return (i % 4 === 0 ? [0, 20, 21] : [0]).map((origem) => registro("DEBITOS", ordinal += 1, {
          chave, origem, atualizacao: i % 5 === 0 ? T : `2026-08-${dia}T10:00:00Z`,
          valores: { apurado: origem === 21 ? "7.00" : `${valor + i}.00`, saldoDevedor: "1.00",
            extinto: i % 3 === 0 ? null : "2.00" } })); });
    };
    const cortes = [];
    await promote(base, "DEBITOS", lote("21", 100, chaves.slice(0, 12)));
    cortes.push(await clock());
    await promote(base, "DEBITOS", lote("19", 200, chaves.slice(3)));  // atrasado, com empates divergentes em T
    cortes.push(await clock());
    await promote(base, "DEBITOS", lote("23", 300, chaves));
    cortes.push(await clock());
    // Filtro que aceita tudo: mantém a consulta antiga (vigência do escopo inteiro) e serve de referência.
    const tudo = { origem: [0, 20, 21] };
    let conflitos = 0;
    for (const corteConhecimento of cortes) {
      for (const direcao of ["asc", "desc"]) {
        const body = { ordenar: "chave", direcao, conflito: "MARCAR", corteConhecimento };
        const { registros: referencia } = await allRows(base, { ...body, filtros: tudo, limit: 1000 });
        conflitos += referencia.filter((r) => r.documentoEmConflito && !r.conflitoVersao).length;
        for (const limit of [1, 2, 5, 1000]) {
          const { registros } = await allRows(base, { ...body, limit });
          assert.deepEqual(registros, referencia, `${corteConhecimento} ${direcao} limit ${limit}`);
        }
      }
    }
    assert.ok(conflitos > 0, "o cenário precisa de registro sem conflito próprio num documento em conflito");
  });

  test("volume acima de 50 mil documentos percorrido por keyset; Σ = total", async () => {
    const base = fresh();
    const started = Date.now();
    await withClient(pg, url, (client) => bulkDebitos(client, { base, documentos: 60_000, versoes: 1 }));
    const inserted = Date.now() - started;
    const t0 = Date.now();
    const total = await aggregate(base, { medidas: ["DEBITO_APURADO", "DEBITO_EXTINTO"] });
    const aggregateMs = Date.now() - t0;
    assert.equal(total.registros, 60_000);
    assert.equal(total.documentos, 60_000);
    const t1 = Date.now();
    const { registros, pages } = await allRows(base, { limit: 1000 });
    const rowsMs = Date.now() - t1;
    assert.equal(registros.length, 60_000);
    assert.equal(pages, 60);
    assert.equal(sumColumn(registros, "apurado"), total.total.DEBITO_APURADO);
    assert.equal(sumColumn(registros, "extinto"), total.total.DEBITO_EXTINTO);
    assert.equal(registros.filter((r) => r.valores.extinto === null).length, total.semValor.DEBITO_EXTINTO);
    // SPEC 06H · F3: a página por chave (a que a leitura dos relatórios usa), ainda sem estatísticas da carga recente:
    // mesmo conjunto, e nenhum plano que cresça com o quadrado do escopo.
    const t2 = Date.now();
    const porChave = await allRows(base, { ordenar: "chave", conflito: "MARCAR", limit: 1000 });
    const chaveMs = Date.now() - t2;
    assert.deepEqual(porChave.registros.map((r) => [r.chave, r.valores.apurado]), registros
      .map((r) => [r.chave, r.valores.apurado]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    assert.ok(chaveMs < rowsMs, `por chave ${chaveMs} ms; vigência inteira por página ${rowsMs} ms`);
    console.log(`# 06H volume 60k por chave: ${porChave.pages} páginas em ${chaveMs} ms`);
    console.log(`# 04E volume 60k: inserção ${inserted} ms; agregação ${aggregateMs} ms; lista 60 páginas ${rowsMs} ms`);
  });
});
