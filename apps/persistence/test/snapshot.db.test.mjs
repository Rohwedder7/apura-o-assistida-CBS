// SPEC 05I · leitura da Receita persistida para os relatórios (rfb-snapshot, /head, rfb-scopes) em PostgreSQL real.
// O cenário entra pelo próprio POST /internal/v1/source-batches, com a forma que o worker envia. Somente dados
// sintéticos (chaves SINT-REL-*, raízes 77xxxxxx).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, batchBody, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

const NI_SENTINELA = "NI-SENTINELA-05I-55566677";
const FORBIDDEN = ["attributes", "rawRef", "rawBytes", "contentHash", "niConsumidor", "requestId", "credentialRef"];
let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_snapshot");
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
const fresh = () => `77${String((seq += 1)).padStart(6, "0")}`;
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

/** Fato de documento no formato oficial (como o worker monta a partir do parser). */
function doc(ordinal, chave, { feed = "DEBITOS", amount = "10.00", pa = "2026-08", metric, origem = 0,
  valueSource = "INFORMADO", originAt = "2026-09-04T10:00:00.000Z" } = {}) {
  const lista = feed === "DEBITOS" ? "debitos" : "creditos";
  return {
    ordinal, key: `of1:${origem}:55:${chave}`, amount, pa, metric: metric ?? (feed === "DEBITOS" ? "DEBITO_APURADO" : "CREDITO_APURADO"),
    originAt, originSource: "ATUALIZADO_EM", origem, documento: 55, documentKey: chave,
    sourcePointer: `/apuracao/0/${lista}/${ordinal - 1}/cbs/apurado`, valueSource,
    attributes: { emissao: "2026-08-10T09:00:00Z", registro: "2026-08-10T09:30:00Z", niAdquirente: NI_SENTINELA },
  };
}

async function promote(baseCnpj, items, { feed = "DEBITOS", environment = "demo", seed = randomUUID() } = {}) {
  const requestId = randomUUID();
  await db(`INSERT INTO "SyncRequest" ("id","environment","credentialRef","baseCnpj","feed","idempotencyKey","state",
    "updatedAt") VALUES ($1,$2,'cred-sintetica-01',$3,$4::"Feed",$5,'DONE',now())`,
  [requestId, environment, baseCnpj, feed, randomUUID()]);
  const current = await get(`/internal/v1/coverage/current?environment=${environment}&baseCnpj=${baseCnpj}&feed=${feed}`);
  const basedOnSeq = current.json().declaration?.seq ?? null;
  const payload = batchBody({
    requestId, environment, baseCnpj, origin: `RFB_${feed}`, sha256: sha(`${baseCnpj}-${seed}`), recordCount: items.length,
    items, rawRef: "rfb/demo/sintetico.json", rawBytes: 99, schemaVersion: "of1.0.0.abcdef012345",
    generatedAt: "2026-09-05T11:00:00.000Z",
    coverage: { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
      reviewer: null, basedOnSeq },
  });
  const response = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload });
  assert.ok([200, 201].includes(response.statusCode), response.body);
  const [row] = await db(`SELECT to_char("capturedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "capturedAt"
    FROM "SourceBatch" WHERE "id" = $1`, [response.json().id]);
  return { ...response.json(), capturedAt: row.capturedAt };
}

async function snapshotAll(query, limit = 1000) {
  const facts = [];
  let afterId = null;
  for (let page = 0; page < 100; page += 1) {
    const response = await get(`/internal/v1/rfb-snapshot?${query}&limit=${limit}${afterId ? `&after=${afterId}` : ""}`);
    assert.equal(response.statusCode, 200, response.body);
    facts.push(...response.json().facts);
    afterId = response.json().nextAfter;
    if (!afterId) return facts;
  }
  throw new Error("paginação sem fim");
}

describe("05I · rfb-snapshot", () => {
  test("versão vigente com lotes sobrepostos, corte de conhecimento, procedência, lote e só emissao/registro", async () => {
    const root = fresh();
    const v1 = await promote(root, [doc(1, "SINT-REL-0001", { amount: "10.00" }), doc(2, "SINT-REL-0002", { amount: "20.00" })]);
    const v2 = await promote(root, [doc(1, "SINT-REL-0001", { amount: "12.50", originAt: "2026-09-05T10:00:00.000Z" })]);
    const query = `environment=demo&baseCnpj=${root}&pa=2026-08&feed=DEBITOS`;
    const response = await get(`/internal/v1/rfb-snapshot?${query}`);
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(!response.body.includes(NI_SENTINELA), "attributes crus nunca saem");
    noForbiddenKeys(response.json(), "snapshot");
    const facts = response.json().facts;
    assert.deepEqual(facts.map((f) => [f.documentKey, f.amount, f.versionSeq, f.loteId]),
      [["SINT-REL-0001", "12.50", 2, v2.id], ["SINT-REL-0002", "20.00", 1, v1.id]]);
    const [first] = facts;
    assert.equal(first.procedencia, "RECEITA_FEDERAL");
    assert.match(first.loteSha256, /^[0-9a-f]{64}$/);
    assert.equal(first.loteVersao, 2);
    assert.equal(first.emissao, "2026-08-10T09:00:00Z");
    assert.equal(first.registro, "2026-08-10T09:30:00Z");
    assert.equal(first.schemaVersion, "of1.0.0.abcdef012345");
    for (const key of ["loteCapturedAt", "loteGeneratedAt", "originAt", "knownAt", "sourcePointer", "valueSource", "origem",
      "documento", "itemKey", "metric", "pa", "feed"]) {
      assert.ok(key in first, `campo ${key}`);
    }

    // Corte de conhecimento anterior ao lote 2: o que se sabia então.
    const past = await get(`/internal/v1/rfb-snapshot?${query}&corteConhecimento=${v1.capturedAt}`);
    assert.equal(past.statusCode, 200, past.body);
    assert.deepEqual(past.json().facts.map((f) => [f.documentKey, f.amount, f.loteId]),
      [["SINT-REL-0001", "10.00", v1.id], ["SINT-REL-0002", "20.00", v1.id]]);
    const future = await get(`/internal/v1/rfb-snapshot?${query}&corteConhecimento=2999-01-01T00:00:00Z`);
    assert.equal(future.statusCode, 409);
    assert.deepEqual(future.json(), { code: "CUTOFF_IN_FUTURE" });

    const head = await get(`/internal/v1/rfb-snapshot/head?environment=demo&baseCnpj=${root}&pa=2026-08`);
    assert.equal(head.statusCode, 200, head.body);
    noForbiddenKeys(head.json(), "head");
    assert.match(head.json().corteConhecimento, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    const atHead = await get(`/internal/v1/rfb-snapshot?${query}&corteConhecimento=${head.json().corteConhecimento}`);
    assert.deepEqual(atHead.json().facts.map((f) => f.id), facts.map((f) => f.id), "snapshot no corte do cabeça");
    const debitos = head.json().feeds.DEBITOS;
    assert.equal(debitos.loteId, v2.id);
    assert.equal(debitos.versao, 2);
    assert.equal(debitos.procedencia, "RECEITA_FEDERAL");
    assert.equal(debitos.temFatosNoPa, true);
    assert.deepEqual(debitos.cobertura.state, "INDETERMINADA");
    assert.deepEqual(debitos.cobertura.reasons, ["SEM_BASELINE"]);
    assert.equal(debitos.cobertura.seq, 2);
    assert.equal(head.json().feeds.CREDITOS, undefined, "feed sem lote fica ausente");
    const headPast = await get(`/internal/v1/rfb-snapshot/head?environment=demo&baseCnpj=${root}&pa=2026-08&corteConhecimento=${v1.capturedAt}`);
    assert.equal(headPast.json().feeds.DEBITOS.loteId, v1.id);
    assert.equal(headPast.json().feeds.DEBITOS.cobertura.seq, 1);
    assert.equal(headPast.json().corteConhecimento, v1.capturedAt);
    const otherPa = await get(`/internal/v1/rfb-snapshot/head?environment=demo&baseCnpj=${root}&pa=2026-07`);
    assert.equal(otherPa.json().feeds.DEBITOS.temFatosNoPa, false);
  });

  test("isolamento por ambiente, raiz, feed e PA; escopo vazio = vazio", async () => {
    const a = fresh();
    const b = fresh();
    await promote(a, [doc(1, "SINT-REL-0101")]);
    await promote(b, [doc(1, "SINT-REL-0201")]);
    await promote(a, [doc(1, "SINT-REL-0301", { feed: "CREDITOS" })], { feed: "CREDITOS" });
    await promote(a, [doc(1, "SINT-REL-0401", { pa: "2026-09" })]);
    await promote(a, [doc(1, "SINT-REL-0501")], { environment: "homologacao" });
    const keys = async (query) => (await snapshotAll(query)).map((f) => f.documentKey);
    assert.deepEqual(await keys(`environment=demo&baseCnpj=${a}&pa=2026-08&feed=DEBITOS`), ["SINT-REL-0101"]);
    assert.deepEqual(await keys(`environment=demo&baseCnpj=${a}&pa=2026-08&feed=CREDITOS`), ["SINT-REL-0301"]);
    assert.deepEqual(await keys(`environment=demo&baseCnpj=${a}&pa=2026-09&feed=DEBITOS`), ["SINT-REL-0401"]);
    assert.deepEqual(await keys(`environment=homologacao&baseCnpj=${a}&pa=2026-08&feed=DEBITOS`), ["SINT-REL-0501"]);
    const empty = fresh();
    assert.deepEqual((await get(`/internal/v1/rfb-snapshot?environment=demo&baseCnpj=${empty}&pa=2026-08&feed=DEBITOS`)).json(),
      { facts: [], nextAfter: null });
    const head = await get(`/internal/v1/rfb-snapshot/head?environment=demo&baseCnpj=${empty}&pa=2026-08`);
    assert.deepEqual(head.json().feeds, {});
    // Cursor de outro escopo = 404 CURSOR_NOT_FOUND.
    const [bFact] = await snapshotAll(`environment=demo&baseCnpj=${b}&pa=2026-08&feed=DEBITOS`);
    const cross = await get(`/internal/v1/rfb-snapshot?environment=demo&baseCnpj=${a}&pa=2026-08&feed=DEBITOS&after=${bFact.id}`);
    assert.equal(cross.statusCode, 404);
    assert.equal(cross.json().code, "CURSOR_NOT_FOUND");

    const scopes = await get("/internal/v1/rfb-scopes?environment=demo");
    assert.equal(scopes.statusCode, 200, scopes.body);
    const mine = scopes.json().scopes.filter((s) => [a, b].includes(s.baseCnpj));
    assert.deepEqual(mine, [{ baseCnpj: a, pas: ["2026-08", "2026-09"] }, { baseCnpj: b, pas: ["2026-08"] }]);
    // SPEC 06H: o salto pelo índice devolve o mesmo que a varredura de todos os fatos de documento do ambiente.
    const todos = await db(`SELECT DISTINCT "baseCnpj", "pa" FROM "RfbFactVersion" WHERE "environment" = 'demo'
      AND "feed" IN ('DEBITOS', 'CREDITOS') AND "documentKey" IS NOT NULL ORDER BY 1, 2`);
    assert.deepEqual(scopes.json().scopes.flatMap((s) => s.pas.map((pa) => [s.baseCnpj, pa])), todos.map((r) => [r.baseCnpj, r.pa]));
    const homolog = (await get("/internal/v1/rfb-scopes?environment=homologacao")).json().scopes;
    assert.deepEqual(homolog.filter((s) => s.baseCnpj === a), [{ baseCnpj: a, pas: ["2026-08"] }]);
  });

  test("lote sem fatos (Receita sem documentos) aparece no head sem fatos no PA", async () => {
    const root = fresh();
    const empty = await promote(root, [], { feed: "CREDITOS" });
    await promote(root, [doc(1, "SINT-REL-0601")]);
    const head = (await get(`/internal/v1/rfb-snapshot/head?environment=demo&baseCnpj=${root}&pa=2026-08`)).json();
    assert.equal(head.feeds.CREDITOS.loteId, empty.id);
    assert.equal(head.feeds.CREDITOS.temFatosNoPa, false);
    assert.equal(head.feeds.DEBITOS.temFatosNoPa, true);
  });

  test("02F · arquivo antigo que chega tarde não vence (maior originAt; ADR 008)", async () => {
    const root = fresh();
    const query = `environment=demo&baseCnpj=${root}&pa=2026-08&feed=DEBITOS`;
    const recente = await promote(root, [doc(1, "SINT-VIG-0001", { amount: "100.00", originAt: "2026-09-05T10:00:00.000Z" })]);
    const antigo = await promote(root, [doc(1, "SINT-VIG-0001", { amount: "80.00", originAt: "2026-09-04T10:00:00.000Z" })]);
    const facts = await snapshotAll(query);
    assert.deepEqual(facts.map((f) => [f.documentKey, f.amount, f.versionSeq, f.loteId, f.conflitoVersao]),
      [["SINT-VIG-0001", "100.00", 1, recente.id, false]]);
    // No corte do primeiro lote só ele era conhecido; no corte do segundo o mais novo continua vigente.
    const noPrimeiro = await snapshotAll(`${query}&corteConhecimento=${recente.capturedAt}`);
    assert.deepEqual(noPrimeiro.map((f) => f.amount), ["100.00"]);
    const noSegundo = await snapshotAll(`${query}&corteConhecimento=${antigo.capturedAt}`);
    assert.deepEqual(noSegundo.map((f) => f.amount), ["100.00"]);
    const ultimas = await get(`/internal/v1/rfb-facts?environment=demo&baseCnpj=${root}&feed=DEBITOS&pa=2026-08`);
    assert.deepEqual(ultimas.json().facts.map((f) => [f.amount, f.versionSeq]), [["100.00", 1]]);
  });

  test("02F · versão mais nova vence; corte anterior mostra o que se sabia", async () => {
    const root = fresh();
    const query = `environment=demo&baseCnpj=${root}&pa=2026-08&feed=DEBITOS`;
    const v1 = await promote(root, [doc(1, "SINT-VIG-0101", { amount: "80.00", originAt: "2026-09-04T10:00:00.000Z" })]);
    await promote(root, [doc(1, "SINT-VIG-0101", { amount: "100.00", originAt: "2026-09-05T10:00:00.000Z" })]);
    assert.deepEqual((await snapshotAll(query)).map((f) => [f.amount, f.versionSeq]), [["100.00", 2]]);
    assert.deepEqual((await snapshotAll(`${query}&corteConhecimento=${v1.capturedAt}`)).map((f) => [f.amount, f.versionSeq]),
      [["80.00", 1]]);
  });

  test("02F · empate de originAt: mesmo conteúdo = uma linha (menor versionSeq); divergente = conflito", async () => {
    const root = fresh();
    const query = `environment=demo&baseCnpj=${root}&pa=2026-08&feed=DEBITOS`;
    const at = "2026-09-05T10:00:00.000Z";
    const primeiro = await promote(root, [doc(1, "SINT-VIG-0201", { amount: "50.00", originAt: at }),
      doc(2, "SINT-VIG-0202", { amount: "70.00", originAt: at })]);
    await promote(root, [doc(1, "SINT-VIG-0201", { amount: "50.00", originAt: at })]);
    const segundo = await promote(root, [doc(1, "SINT-VIG-0202", { amount: "71.00", originAt: at })]);
    const facts = await snapshotAll(query);
    assert.deepEqual(facts.map((f) => [f.documentKey, f.amount, f.versionSeq, f.loteId, f.conflitoVersao]), [
      ["SINT-VIG-0201", "50.00", 1, primeiro.id, false],
      ["SINT-VIG-0202", "70.00", 1, primeiro.id, true],
    ]);
    noForbiddenKeys(facts, "snapshot 02F");
    // Antes do lote divergente não havia conflito.
    const antes = await snapshotAll(`${query}&corteConhecimento=${primeiro.capturedAt}`);
    assert.deepEqual(antes.map((f) => [f.documentKey, f.conflitoVersao]),
      [["SINT-VIG-0201", false], ["SINT-VIG-0202", false]]);
    const depois = await snapshotAll(`${query}&corteConhecimento=${segundo.capturedAt}`);
    assert.deepEqual(depois.map((f) => f.conflitoVersao), [false, true]);
    // SPEC 02H-S0: a última versão (rfb-facts) usa a mesma janela de empate e sinaliza o conflito.
    const fatosUrl = `/internal/v1/rfb-facts?environment=demo&baseCnpj=${root}&feed=DEBITOS&pa=2026-08`;
    const ultimas = (await get(fatosUrl)).json().facts;
    assert.deepEqual(ultimas.map((f) => [f.documentKey, f.amount, f.versionSeq, f.conflitoVersao]), [
      ["SINT-VIG-0201", "50.00", 1, false],
      ["SINT-VIG-0202", "70.00", 1, true],
    ]);
    noForbiddenKeys(ultimas, "rfb-facts 02H");
    // Conflito antigo superado por versão mais nova deixa de ser conflito.
    await promote(root, [doc(1, "SINT-VIG-0202", { amount: "72.00", originAt: "2026-09-06T10:00:00.000Z" })]);
    const resolvido = await snapshotAll(query);
    assert.deepEqual(resolvido.map((f) => [f.documentKey, f.amount, f.conflitoVersao]),
      [["SINT-VIG-0201", "50.00", false], ["SINT-VIG-0202", "72.00", false]]);
    assert.deepEqual((await get(fatosUrl)).json().facts.map((f) => [f.amount, f.conflitoVersao]),
      [["50.00", false], ["72.00", false]]);
  });

  test("02F · outro ambiente ou raiz não interfere na versão vigente", async () => {
    const a = fresh();
    const b = fresh();
    const at = "2026-09-05T10:00:00.000Z";
    await promote(a, [doc(1, "SINT-VIG-0301", { amount: "100.00", originAt: at })]);
    await promote(a, [doc(1, "SINT-VIG-0301", { amount: "999.00", originAt: "2026-09-07T10:00:00.000Z" })],
      { environment: "homologacao" });
    await promote(a, [doc(1, "SINT-VIG-0301", { amount: "55.00", originAt: at })], { environment: "homologacao" });
    await promote(b, [doc(1, "SINT-VIG-0301", { amount: "11.00", originAt: at })]);
    const demo = await snapshotAll(`environment=demo&baseCnpj=${a}&pa=2026-08&feed=DEBITOS`);
    assert.deepEqual(demo.map((f) => [f.amount, f.conflitoVersao]), [["100.00", false]]);
    const homolog = await snapshotAll(`environment=homologacao&baseCnpj=${a}&pa=2026-08&feed=DEBITOS`);
    assert.deepEqual(homolog.map((f) => [f.amount, f.conflitoVersao]), [["999.00", false]]);
    const outra = await snapshotAll(`environment=demo&baseCnpj=${b}&pa=2026-08&feed=DEBITOS`);
    assert.deepEqual(outra.map((f) => [f.amount, f.conflitoVersao]), [["11.00", false]]);
  });

  test("keyset sem repetir nem perder; 20.000 fatos lidos em menos de 2 s", { timeout: 180_000 }, async () => {
    const root = fresh();
    const items = Array.from({ length: 20_000 }, (_, index) => doc(index + 1, `SINT-REL-${String(index).padStart(6, "0")}`,
      { amount: `${index}.01` }));
    await promote(root, items);
    const query = `environment=demo&baseCnpj=${root}&pa=2026-08&feed=DEBITOS`;
    const small = await snapshotAll(`environment=demo&baseCnpj=${root}&pa=2026-08&feed=DEBITOS`, 1000);
    const started = performance.now();
    const all = await snapshotAll(query, 1000);
    const elapsed = performance.now() - started;
    assert.equal(all.length, 20_000);
    assert.equal(new Set(all.map((f) => f.id)).size, 20_000);
    assert.deepEqual(all.map((f) => f.id), small.map((f) => f.id));
    assert.ok(elapsed < 2000, `20.000 fatos em ${Math.round(elapsed)} ms`);
    const tiny = await get(`/internal/v1/rfb-snapshot?${query}&limit=3`);
    assert.equal(tiny.json().facts.length, 3);
    assert.equal(tiny.json().nextAfter, tiny.json().facts[2].id);
  });
});
