// SPEC 02D-3 · fatos no formato oficial (ADR 013) em PostgreSQL real (CBS_TEST_DATABASE_URL). Somente dados sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, batchBody, claim, createDatabase, createSync, prismaCli, server, sha, syncBody, syncOp, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_oficial");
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
const fresh = () => `99${String((seq += 1)).padStart(6, "0")}`;

async function request(baseCnpj, feed, ticket = null) {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt", "ticket") VALUES ($1, 'demo', 'cred-oficial', $2, $3::"Feed", $4, 'DONE', now(), $5) RETURNING "id"`,
    [randomUUID(), baseCnpj, feed, randomUUID(), ticket]);
  return rows[0].id;
}

const coverage = { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
  reviewer: null, basedOnSeq: null };

function docFact(ordinal, overrides = {}) {
  const origem = overrides.origem ?? 0;
  const documentKey = overrides.documentKey ?? "SINTETICA-NFE-0001";
  return {
    ordinal, key: `of1:${origem}:55:${documentKey}`, amount: "70.00", pa: "2026-06", metric: "DEBITO_APURADO",
    originAt: "2026-08-13T21:19:16.190Z", originSource: "ATUALIZADO_EM", origem, documento: 55, documentKey,
    sourcePointer: `/apuracao/0/debitos/${ordinal - 1}/cbs/apurado`, valueSource: "INFORMADO",
    attributes: { emissao: "2026-06-03T04:53:58Z", registro: "2026-08-13T21:19:16Z" }, ...overrides,
  };
}

function finFact(ordinal, overrides = {}) {
  return {
    ordinal, key: `of1:1:99900000000000001:${ordinal}`, amount: "103.00", pa: "2026-08", metric: "PAGAMENTO_TOTAL",
    originAt: "2026-08-27T14:48:05.000Z", originSource: "GERADO_EM", tipo: 1, numeroDarf: "99900000000000001",
    sequencial: ordinal, perspective: "CONTRIBUINTE", sourcePointer: "/apuracao/0/pagamentos/0/composicao/0/total",
    valueSource: "INFORMADO", attributes: { vencimento: "2026-09-20T00:00:00Z" }, ...overrides,
  };
}

async function promote(baseCnpj, feed, items, seed = randomUUID()) {
  const requestId = await request(baseCnpj, feed);
  const payload = batchBody({
    requestId, baseCnpj, origin: `RFB_${feed}`, sha256: sha(`${baseCnpj}-${seed}`), schemaVersion: "rfb-1.0.0.b7e342c316e7",
    recordCount: items.length, items, coverage,
  });
  return app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload });
}

describe("02D-3 · fatos oficiais", () => {
  test("lote antigo (sint-2) continua aceito e grava colunas novas nulas", async () => {
    const base = fresh();
    const response = await promote(base, "DEBITOS", [{
      ordinal: 1, key: "K1", amount: "10.00", pa: "2026-11", metric: "DEBITO_APURADO",
      originAt: "2026-12-01T12:00:00.000Z", originSource: "GERADO_EM",
    }]);
    assert.equal(response.statusCode, 201, response.body);
    const [row] = await db(`SELECT "valueSource", "origem", "attributes" FROM "RfbFactVersion" WHERE "baseCnpj" = $1`, [base]);
    assert.deepEqual(row, { valueSource: null, origem: null, attributes: null });
  });

  test("mesma chave com origem 0 e 20 não colide; colunas oficiais e attributes gravados", async () => {
    const base = fresh();
    const response = await promote(base, "DEBITOS", [docFact(1), docFact(2, { origem: 20 }),
      docFact(3, { metric: "DEBITO_PGTO_ANTECIPADO", amount: "0.00", valueSource: "OMITIDO_ZERO" })]);
    assert.equal(response.statusCode, 201, response.body);
    const rows = await db(`SELECT "itemKey", "origem", "documentKey", "valueSource", "attributes", "sourcePointer"
      FROM "RfbFactVersion" WHERE "baseCnpj" = $1 ORDER BY "ordinal"`, [base]);
    assert.deepEqual(rows.map((row) => row.itemKey), [
      "of1:0:55:SINTETICA-NFE-0001", "of1:20:55:SINTETICA-NFE-0001", "of1:0:55:SINTETICA-NFE-0001"]);
    assert.equal(rows[2].valueSource, "OMITIDO_ZERO");
    assert.deepEqual(rows[0].attributes, { emissao: "2026-06-03T04:53:58Z", registro: "2026-08-13T21:19:16Z" });
    const items = await db(`SELECT "itemKey" FROM "SourceBatchItem" i JOIN "SourceBatch" b ON b."id" = i."batchId"
      WHERE b."baseCnpj" = $1 ORDER BY i."ordinal"`, [base]);
    assert.equal(items.length, 3);
  });

  test("financeiro: pagamento grava DARF, sequencial e perspectiva", async () => {
    const base = fresh();
    const response = await promote(base, "PAGAMENTOS", [finFact(1), finFact(2, { tipo: 2, key: "of1:2:99900000000000001:2" })]);
    assert.equal(response.statusCode, 201, response.body);
    const rows = await db(`SELECT "tipo", "numeroDarf", "sequencial", "perspective" FROM "RfbFactVersion"
      WHERE "baseCnpj" = $1 ORDER BY "ordinal"`, [base]);
    assert.deepEqual(rows[1], { tipo: 2, numeroDarf: "99900000000000001", sequencial: 2, perspective: "CONTRIBUINTE" });
  });

  for (const [name, feed, item] of [
    ["itemKey incoerente", "DEBITOS", docFact(1, { key: "of1:20:55:SINTETICA-NFE-0001" })],
    ["forma mista", "DEBITOS", docFact(1, { tipo: 1 })],
    ["forma incompleta", "DEBITOS", (({ documentKey, ...rest }) => rest)(docFact(1))],
    ["omitido com valor", "DEBITOS", docFact(1, { valueSource: "OMITIDO_ZERO" })],
    ["documento em feed financeiro", "PAGAMENTOS", docFact(1, { metric: "PAGAMENTO_TOTAL" })],
    ["perspectiva errada", "RECOLHIMENTOS", finFact(1, { metric: "RECOLHIMENTO_TOTAL" })],
    ["recolhimento tipo 2", "RECOLHIMENTOS", finFact(1, { metric: "RECOLHIMENTO_TOTAL", perspective: "ADQUIRENTE",
      tipo: 2, key: "of1:2:99900000000000001:1" })],
    ["attributes com chave livre", "DEBITOS", docFact(1, { attributes: { livre: "x" } })],
    ["attributes com número", "DEBITOS", docFact(1, { attributes: { emissao: 1 } })],
    ["campos oficiais sem fato", "DEBITOS", { ordinal: 1, key: "of1:0:55:X", amount: "1.00", origem: 0 }],
  ]) {
    test(`recusa ${name} sem gravar nada`, async () => {
      const base = fresh();
      const response = await promote(base, feed, [item]);
      assert.equal(response.statusCode, 400, response.body);
      const [{ n }] = await db(`SELECT count(*)::int AS n FROM "SourceBatch" WHERE "baseCnpj" = $1`, [base]);
      assert.equal(n, 0);
    });
  }

  test("chave de 100 caracteres cabe na identidade (itemKey 109)", async () => {
    const base = fresh();
    const documentKey = "K".repeat(100);
    const response = await promote(base, "CREDITOS", [docFact(1, { documentKey, metric: "CREDITO_PEDIDO_RESSARCIMENTO" })]);
    assert.equal(response.statusCode, 201, response.body);
    const [row] = await db(`SELECT length("itemKey") AS n FROM "RfbFactVersion" WHERE "baseCnpj" = $1`, [base]);
    assert.equal(row.n, 109);
  });

  test("CHECKs do banco recusam forma oficial incoerente inserida direto", async () => {
    const base = fresh();
    assert.equal((await promote(base, "DEBITOS", [docFact(1)])).statusCode, 201);
    const [row] = await db(`SELECT * FROM "RfbFactVersion" WHERE "baseCnpj" = $1`, [base]);
    const insert = (overrides) => db(`INSERT INTO "RfbFactVersion" ("id","environment","baseCnpj","feed","itemKey","pa",
      "metric","amount","originAt","originSource","knownAt","contentHash","versionSeq","batchId","ordinal","origem",
      "documento","documentKey","sourcePointer","valueSource","attributes")
      VALUES (gen_random_uuid(),'demo',$1,'DEBITOS',$2,'2026-06','DEBITO_SALDO',$3,now(),'ATUALIZADO_EM',now(),$4,9,$5,1,
      $6,55,'SINTETICA-NFE-0001','/a',$7,$8)`, [base, overrides.itemKey ?? row.itemKey, overrides.amount ?? 1,
      row.contentHash, row.batchId, overrides.origem ?? 0, overrides.valueSource ?? "INFORMADO",
      overrides.attributes ?? "{}"]);
    await assert.rejects(insert({ itemKey: "of1:20:55:SINTETICA-NFE-0001" }), /official_form_check/);
    await assert.rejects(insert({ valueSource: "OMITIDO_ZERO", amount: 5 }), /value_source_check/);
    await assert.rejects(insert({ attributes: '{"livre":"x"}' }), /attributes_check/);
    await assert.rejects(insert({ origem: 99, itemKey: "of1:99:55:SINTETICA-NFE-0001" }), /origem_check/);
  });

  test("02G · origem e documento novos (tabela 1.5) são aceitos e gravados; antigos continuam válidos", async () => {
    const fact = (ordinal, origem, documento, metric) => docFact(ordinal, {
      origem, documento, metric, key: `of1:${origem}:${documento}:SINTETICA-NFE-02G-${ordinal}`,
      documentKey: `SINTETICA-NFE-02G-${ordinal}`,
    });
    const debitos = fresh();
    const novo = await promote(debitos, "DEBITOS", [fact(1, 56, 98, "DEBITO_APURADO"), fact(2, 23, 83, "DEBITO_APURADO"),
      fact(3, 34, 55, "DEBITO_APURADO")]);
    assert.equal(novo.statusCode, 201, novo.body);
    const rows = await db(`SELECT "origem", "documento", "itemKey" FROM "RfbFactVersion" WHERE "baseCnpj" = $1
      ORDER BY "ordinal"`, [debitos]);
    assert.deepEqual(rows.map((row) => [row.origem, row.documento]), [[56, 98], [23, 83], [34, 55]]);
    assert.equal(rows[0].itemKey, "of1:56:98:SINTETICA-NFE-02G-1");
    // Histórico: crédito com origem/documento retirados na 1.5 continua aceito na fronteira e no banco.
    const creditos = fresh();
    const antigo = await promote(creditos, "CREDITOS", [fact(1, 21, 64, "CREDITO_APURADO"), fact(2, 55, 94, "CREDITO_APURADO")]);
    assert.equal(antigo.statusCode, 201, antigo.body);
    // Fora da união continua recusado sem gravar nada.
    const fora = fresh();
    assert.equal((await promote(fora, "DEBITOS", [fact(1, 57, 55, "DEBITO_APURADO")])).statusCode, 400);
    assert.equal((await promote(fora, "DEBITOS", [fact(1, 0, 99, "DEBITO_APURADO")])).statusCode, 400);
    const [{ n }] = await db(`SELECT count(*)::int AS n FROM "SourceBatch" WHERE "baseCnpj" = $1`, [fora]);
    assert.equal(n, 0);
    // O CHECK do banco recusa o que está fora da união (a aceitação já foi provada pela promoção acima).
    const [row] = await db(`SELECT * FROM "RfbFactVersion" WHERE "baseCnpj" = $1 AND "ordinal" = 1`, [debitos]);
    const insert = (origem, documento) => db(`INSERT INTO "RfbFactVersion" ("id","environment","baseCnpj","feed","itemKey",
      "pa","metric","amount","originAt","originSource","knownAt","contentHash","versionSeq","batchId","ordinal","origem",
      "documento","documentKey","sourcePointer","valueSource","attributes")
      VALUES (gen_random_uuid(),'demo',$1,'DEBITOS',$2,'2026-06','DEBITO_SALDO',1,now(),'ATUALIZADO_EM',now(),$3,9,$4,1,
      $5,$6,'K','/a','INFORMADO','{}')`, [debitos, `of1:${origem}:${documento}:K`, row.contentHash, row.batchId, origem,
      documento]);
    await assert.rejects(insert(35, 55), /origem_check/);
    await assert.rejects(insert(0, 84), /documento_check/);
  });

  test("volume: 20.000 fatos numa transação; 20.001 recusados", { timeout: 120_000 }, async () => {
    const base = fresh();
    const items = Array.from({ length: 20_000 }, (_, index) => finFact(index + 1, {
      key: `of1:1:99900000000000001:${index + 1}`,
    }));
    const started = Date.now();
    const response = await promote(base, "PAGAMENTOS", items);
    assert.equal(response.statusCode, 201, response.body);
    assert.ok(Date.now() - started < 30_000, "lote de 20.000 deve caber na transação de 30 s");
    const [{ n }] = await db(`SELECT count(*)::int AS n FROM "RfbFactVersion" WHERE "baseCnpj" = $1`, [base]);
    assert.equal(n, 20_000);
    const over = await promote(fresh(), "PAGAMENTOS", [...items, finFact(20_001)]);
    assert.equal(over.statusCode, 400);
  });

  test("DOWNLOAD_REJECTED grava rejectionPath e rejectedSha256; formatos inválidos recusados pelo CHECK", async () => {
    const base = fresh();
    const id = await request(base, "DEBITOS");
    await db(`UPDATE "SyncRequest" SET "rejectionPath" = '/apuracao/0/debitos/0/cbs', "rejectedSha256" = $2
      WHERE "id" = $1`, [id, sha("bruto")]);
    await assert.rejects(db(`UPDATE "SyncRequest" SET "rejectionPath" = 'sem-barra' WHERE "id" = $1`, [id]),
      /rejection_path_check/);
    await assert.rejects(db(`UPDATE "SyncRequest" SET "rejectedSha256" = 'XYZ' WHERE "id" = $1`, [id]),
      /rejected_sha256_check/);
  });

  test("LOCAL_REJECTED: SOLICITADA com raiz alfanumérica vai a ERRO sem reserva de cota e sem bloquear o bucket", async () => {
    const body = syncBody({ baseCnpj: "SIMLEGAD", credentialRef: "cred-d11", idempotencyKey: "d11-1" });
    const sync = (await createSync(app, body)).json();
    const job = (await claim(app, { workerId: "worker-sintetico-1", kinds: ["SYNC_FEED"], environment: "demo",
      baseCnpj: "SIMLEGAD" })).json();
    const response = await syncOp(app, sync.jobId, "transition", {
      leaseOwner: job.leaseOwner, version: job.version, outcome: "LOCAL_REJECTED", errorCode: "RAIZ_NAO_SUPORTADA_RFB",
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().state, "ERRO");
    assert.equal(response.json().job.state, "FAILED");
    const [{ n }] = await db(`SELECT count(*)::int AS n FROM "QuotaReservation" WHERE "requestId" = $1`, [sync.requestId]);
    assert.equal(n, 0);
    for (const key of ["d11-2", "d11-3"]) {
      const created = await createSync(app, syncBody({ baseCnpj: "99900001", credentialRef: "cred-d11", idempotencyKey: key }));
      assert.equal(created.statusCode, 201, "a solicitação recusada não ocupa a cota pendente");
    }
  });
});

// ---- SPEC 02H-S1 · histórico tipado gravado com paridade na promoção (somente dados sintéticos) ----

const DOC_COLUMNS = {
  DEBITOS: [["DEBITO_APURADO", "apurado"], ["DEBITO_SALDO", "saldoDevedor"], ["DEBITO_EXTINTO", "extinto"],
    ["DEBITO_EXCEDENTE", "excedente"], ["DEBITO_INEXIGIVEL", "inexigivel"], ["DEBITO_SUSPENSO", "suspenso"],
    ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado"]],
  CREDITOS: [["CREDITO_APURADO", "apurado"], ["CREDITO_A_APROPRIAR", "aApropriar"], ["CREDITO_APROPRIADO", "apropriado"],
    ["CREDITO_UTILIZADO", "utilizado"], ["CREDITO_SALDO", "saldoCredor"], ["CREDITO_EXCEDENTE", "excedente"],
    ["CREDITO_INAPROPRIAVEL", "inapropriavel"], ["CREDITO_SUSPENSO", "suspenso"], ["CREDITO_PRESCRITO", "prescrito"],
    ["CREDITO_INUTILIZAVEL", "inutilizavel"], ["CREDITO_RESTABELECIDO", "restabelecido"],
    ["CREDITO_PEDIDO_RESSARCIMENTO", "pedidoRessarcimento"]],
};
const GERADO = "2026-08-27T14:48:05.123456Z";
const HIST_TABLES = ["RfbArquivo", "RfbDebitoVersao", "RfbCreditoVersao", "RfbDarfVersao", "RfbDarfComposicao",
  "RfbSchemaDrift"];

function docRegistro(feed, index, valores, overrides = {}) {
  const chave = `SINTETICA-02H-${feed}-${index}`;
  return {
    ordinal: index, pa: "2026-06", origem: 0, documento: 55, chave, emissao: "2026-06-03T04:53:58Z",
    registro: "2026-08-13T21:19:16Z", atualizacao: "2026-08-13T21:19:16.123456Z",
    sourcePointer: `/apuracao/0/${feed === "DEBITOS" ? "debitos" : "creditos"}/${index - 1}`,
    valores: Object.fromEntries(DOC_COLUMNS[feed].map(([, key]) => [key, key in valores ? valores[key] : null])),
    ...overrides,
  };
}

/** Itens EAV coerentes com os registros de documento (o que o parser emite). */
function docItems(feed, registros) {
  let ordinal = 0;
  return registros.flatMap((registro) => DOC_COLUMNS[feed].map(([metric, key]) => {
    ordinal += 1;
    const value = registro.valores[key];
    return {
      ordinal, key: `of1:${registro.origem}:${registro.documento}:${registro.chave}`, amount: value ?? "0.00",
      pa: registro.pa, metric, originAt: registro.atualizacao, originSource: "ATUALIZADO_EM", origem: registro.origem,
      documento: registro.documento, documentKey: registro.chave, sourcePointer: `${registro.sourcePointer}/cbs/x`,
      valueSource: value === null ? "OMITIDO_ZERO" : "INFORMADO",
      attributes: { emissao: registro.emissao, registro: registro.registro },
    };
  }));
}

function finItems(feed, darfs) {
  let ordinal = 0;
  const prefix = feed === "PAGAMENTOS" ? "PAGAMENTO" : "RECOLHIMENTO";
  return darfs.flatMap((darf) => darf.composicao.flatMap((item) => ["principal", "multa", "juros", "total"].map((name) => {
    ordinal += 1;
    return {
      ordinal, key: `of1:${darf.tipo}:${darf.numeroDarf}:${item.sequencial}`, amount: item[name], pa: item.pa,
      metric: `${prefix}_${name.toUpperCase()}`, originAt: GERADO, originSource: "GERADO_EM", tipo: darf.tipo,
      numeroDarf: darf.numeroDarf, sequencial: item.sequencial,
      perspective: feed === "PAGAMENTOS" ? "CONTRIBUINTE" : "ADQUIRENTE", sourcePointer: `${item.sourcePointer}/${name}`,
      valueSource: "INFORMADO", attributes: { vencimento: item.vencimento },
    };
  })));
}

function composicao(ordinal, overrides = {}) {
  return {
    ordinal, sequencial: ordinal, pa: "2026-08", vencimento: "2026-09-20", niContribuinte: null, niFornecedor: null,
    chaveDfe: null, principal: "100.00", multa: "0.00", juros: "3.00", total: "103.00",
    sourcePointer: `/apuracao/0/pagamentos/0/composicao/${ordinal - 1}`, ...overrides,
  };
}

function arquivo(base, registros, overrides = {}) {
  return {
    tiqueteSolicitacao: `tq-02h-${base}`, ni: base, niInformado: base, niConsumidor: "01234567890", geradoEm: GERADO,
    registros, ...overrides,
  };
}

async function promoteHist(base, feed, items, historico, { recordCount, seed = randomUUID(), ticket } = {}) {
  const requestId = await request(base, feed, ticket === undefined ? `tq-02h-${base}` : ticket);
  const payload = batchBody({
    requestId, baseCnpj: base, origin: `RFB_${feed}`, sha256: sha(`${base}-${seed}`), schemaVersion: "rfb-1.0.0.29bcfeed8a68",
    generatedAt: GERADO, recordCount: recordCount ?? historico.registros.reduce(
      (total, registro) => total + (registro.composicao ? registro.composicao.length : 1), 0),
    items, coverage, historico,
  });
  return { payload, response: await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload }) };
}

const countByBase = async (base) => Object.fromEntries(await Promise.all(
  ["SourceBatch", "RfbFactVersion", "FeedCoverage", ...HIST_TABLES].map(async (table) => [table, (await db(
    `SELECT count(*)::int AS n FROM "${table}" WHERE "baseCnpj" = $1`, [base]))[0].n]),
));

describe("02H-S1 · histórico tipado", () => {
  test("débito: grava arquivo e registros; omitido = NULL, zero informado = 0.00, microssegundos e knownAt dos fatos", async () => {
    const base = fresh();
    const registros = [
      docRegistro("DEBITOS", 1, { apurado: "70.00", saldoDevedor: "0.00", extinto: "70.00" }),
      docRegistro("DEBITOS", 2, { apurado: "-5.10", saldoDevedor: "-5.10", suspenso: "0.00" }, { origem: 20 }),
    ];
    const { response } = await promoteHist(base, "DEBITOS", docItems("DEBITOS", registros),
      arquivo(base, registros, { niInformado: `${base}000199` }));
    assert.equal(response.statusCode, 201, response.body);
    const [file] = await db(`SELECT "feed", "ni", "niInformado", "niConsumidor", "escritaPor", "registros", "schemaVersion",
      to_char("geradoEm" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "gerado", "knownAt", "tiqueteSolicitacao"
      FROM "RfbArquivo" WHERE "baseCnpj" = $1`, [base]);
    assert.deepEqual({ ...file, knownAt: undefined }, {
      feed: "DEBITOS", ni: base, niInformado: `${base}000199`, niConsumidor: "01234567890", escritaPor: "INGESTAO",
      registros: 2, schemaVersion: "rfb-1.0.0.29bcfeed8a68", gerado: "2026-08-27T14:48:05.123456", knownAt: undefined,
      tiqueteSolicitacao: `tq-02h-${base}`,
    });
    const rows = await db(`SELECT "ordinal", "itemKey", "apurado"::text, "saldoDevedor"::text, "extinto"::text,
      "excedente"::text, "suspenso"::text, "pgtoAntecipado"::text, "valorHash", "knownAt",
      to_char("atualizacao" AT TIME ZONE 'UTC', 'US') AS "us" FROM "RfbDebitoVersao" WHERE "baseCnpj" = $1
      ORDER BY "ordinal"`, [base]);
    assert.deepEqual(rows.map((row) => [row.ordinal, row.itemKey, row.apurado, row.saldoDevedor, row.extinto,
      row.excedente, row.suspenso, row.pgtoAntecipado, row.us]), [
      [1, `of1:0:55:SINTETICA-02H-DEBITOS-1`, "70.00", "0.00", "70.00", null, null, null, "123456"],
      [2, `of1:20:55:SINTETICA-02H-DEBITOS-2`, "-5.10", "-5.10", null, null, "0.00", null, "123456"],
    ]);
    const [fact] = await db(`SELECT "knownAt" FROM "RfbFactVersion" WHERE "baseCnpj" = $1 LIMIT 1`, [base]);
    assert.ok(rows.every((row) => row.knownAt.getTime() === fact.knownAt.getTime()));
    assert.equal(file.knownAt.getTime(), fact.knownAt.getTime());
    assert.match(rows[0].valorHash, /^[0-9a-f]{64}$/);
    // EAV continua intacto: mesmos 14 fatos (2 registros × 7 métricas), omitidos com OMITIDO_ZERO.
    const counts = await countByBase(base);
    assert.equal(counts.RfbFactVersion, 14);
    assert.equal(counts.RfbCreditoVersao, 0);
  });

  test("crédito: árvore achatada, obrigatórios preenchidos e opcionais nulos; valorHash igual para vetor igual", async () => {
    const base = fresh();
    const valores = { apurado: "10.00", saldoCredor: "4.00", utilizado: "6.00", pedidoRessarcimento: "0.00" };
    const registros = [docRegistro("CREDITOS", 1, valores),
      docRegistro("CREDITOS", 2, { ...valores, aApropriar: null }, { origem: 52, documento: 98 })];
    const { response } = await promoteHist(base, "CREDITOS", docItems("CREDITOS", registros), arquivo(base, registros));
    assert.equal(response.statusCode, 201, response.body);
    const rows = await db(`SELECT "origem", "documento", "apurado"::text, "saldoCredor"::text, "utilizado"::text,
      "pedidoRessarcimento"::text, "aApropriar"::text, "restabelecido"::text, "valorHash" FROM "RfbCreditoVersao"
      WHERE "baseCnpj" = $1 ORDER BY "ordinal"`, [base]);
    assert.deepEqual(rows.map(({ valorHash, ...row }) => row), [
      { origem: 0, documento: 55, apurado: "10.00", saldoCredor: "4.00", utilizado: "6.00", pedidoRessarcimento: "0.00",
        aApropriar: null, restabelecido: null },
      { origem: 52, documento: 98, apurado: "10.00", saldoCredor: "4.00", utilizado: "6.00", pedidoRessarcimento: "0.00",
        aApropriar: null, restabelecido: null },
    ]);
    assert.equal(rows[0].valorHash, rows[1].valorHash, "hash cobre só o vetor monetário");
  });

  test("pagamentos RAD e PCONT e recolhimento: DARF, composição, vencimento date-time × date e NIs", async () => {
    const base = fresh();
    const darfs = [
      { ordinal: 1, dataArrecadacao: "2026-08-20", numeroDarf: "09990000000000001", tipo: 1, niAdquirente: "00012345000199",
        niContribuinte: null, sourcePointer: "/apuracao/0/pagamentos/0",
        composicao: [composicao(1, { vencimento: "2026-09-20T00:00:00.000001-03:00", niContribuinte: "00098765000100",
          chaveDfe: "SINTETICA-DFE-1" })] },
      { ordinal: 2, dataArrecadacao: "2026-08-21", numeroDarf: "09990000000000002", tipo: 2, niAdquirente: null,
        niContribuinte: "00012345000199", sourcePointer: "/apuracao/0/pagamentos/1",
        composicao: [composicao(2), composicao(3, { pa: "2026-07" })] },
    ];
    const { response } = await promoteHist(base, "PAGAMENTOS", finItems("PAGAMENTOS", darfs), arquivo(base, darfs));
    assert.equal(response.statusCode, 201, response.body);
    const darfRows = await db(`SELECT "ordinal", "tipo", "numeroDarf", "niAdquirente", "niContribuinte",
      to_char("dataArrecadacao", 'YYYY-MM-DD') AS "data" FROM "RfbDarfVersao" WHERE "baseCnpj" = $1 ORDER BY "ordinal"`, [base]);
    assert.deepEqual(darfRows, [
      { ordinal: 1, tipo: 1, numeroDarf: "09990000000000001", niAdquirente: "00012345000199", niContribuinte: null, data: "2026-08-20" },
      { ordinal: 2, tipo: 2, numeroDarf: "09990000000000002", niAdquirente: null, niContribuinte: "00012345000199", data: "2026-08-21" },
    ]);
    const items = await db(`SELECT c."ordinal", c."itemKey", c."vencimentoTexto", to_char(c."vencimentoData", 'YYYY-MM-DD') AS "vd",
      to_char(c."vencimentoEm" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "ve", c."niContribuinte", c."chaveDfe",
      c."total"::text, d."ordinal" AS "darf", to_char(c."originAt" AT TIME ZONE 'UTC', 'US') AS "us"
      FROM "RfbDarfComposicao" c JOIN "RfbDarfVersao" d ON d."id" = c."darfId" WHERE c."baseCnpj" = $1 ORDER BY c."ordinal"`, [base]);
    assert.deepEqual(items, [
      { ordinal: 1, itemKey: "of1:1:09990000000000001:1", vencimentoTexto: "2026-09-20T00:00:00.000001-03:00", vd: null,
        ve: "2026-09-20T03:00:00.000001", niContribuinte: "00098765000100", chaveDfe: "SINTETICA-DFE-1", total: "103.00",
        darf: 1, us: "123456" },
      { ordinal: 2, itemKey: "of1:2:09990000000000002:2", vencimentoTexto: "2026-09-20", vd: "2026-09-20", ve: null,
        niContribuinte: null, chaveDfe: null, total: "103.00", darf: 2, us: "123456" },
      { ordinal: 3, itemKey: "of1:2:09990000000000002:3", vencimentoTexto: "2026-09-20", vd: "2026-09-20", ve: null,
        niContribuinte: null, chaveDfe: null, total: "103.00", darf: 2, us: "123456" },
    ]);
    const rec = fresh();
    const recDarfs = [{ ordinal: 1, dataArrecadacao: "2026-08-20", numeroDarf: "09990000000000003", tipo: 1,
      niAdquirente: null, niContribuinte: null, sourcePointer: "/apuracao/0/pagamentos/0",
      composicao: [composicao(1, { niFornecedor: "00055566000177", chaveDfe: "SINTETICA-DFE-9" })] }];
    const recolhido = await promoteHist(rec, "RECOLHIMENTOS", finItems("RECOLHIMENTOS", recDarfs), arquivo(rec, recDarfs));
    assert.equal(recolhido.response.statusCode, 201, recolhido.response.body);
    const [row] = await db(`SELECT "niFornecedor", "feed"::text FROM "RfbDarfComposicao" WHERE "baseCnpj" = $1`, [rec]);
    assert.deepEqual(row, { niFornecedor: "00055566000177", feed: "RECOLHIMENTOS" });
  });

  test("arquivo vazio: RfbArquivo com 0 registros e nenhuma linha tipada", async () => {
    const base = fresh();
    const { response } = await promoteHist(base, "DEBITOS", [], arquivo(base, []));
    assert.equal(response.statusCode, 201, response.body);
    const counts = await countByBase(base);
    assert.deepEqual([counts.RfbArquivo, counts.RfbDebitoVersao], [1, 0]);
  });

  test("replay do mesmo lote não duplica o histórico", async () => {
    const base = fresh();
    const registros = [docRegistro("DEBITOS", 1, { apurado: "1.00", saldoDevedor: "1.00" })];
    const first = await promoteHist(base, "DEBITOS", docItems("DEBITOS", registros), arquivo(base, registros));
    assert.equal(first.response.statusCode, 201, first.response.body);
    const before = await countByBase(base);
    const again = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload: first.payload });
    assert.equal(again.statusCode, 200, again.body);
    assert.deepEqual(await countByBase(base), before);
  });

  const registro1 = () => [docRegistro("DEBITOS", 1, { apurado: "70.00", saldoDevedor: "70.00", extinto: "0.00" })];
  for (const [name, mutate] of [
    ["valor diferente", (items, hist) => { hist.registros[0].valores.apurado = "70.01"; }],
    ["NULL onde o fato é INFORMADO", (items, hist) => { hist.registros[0].valores.extinto = null; }],
    ["valor onde o fato é OMITIDO_ZERO", (items, hist) => { hist.registros[0].valores.suspenso = "0.00"; }],
    ["registro a mais", (items, hist) => { hist.registros.push(docRegistro("DEBITOS", 2, { apurado: "1.00", saldoDevedor: "1.00" })); }],
    ["chave diferente", (items, hist) => { hist.registros[0].chave = "SINTETICA-02H-OUTRA"; }],
    ["PA diferente", (items, hist) => { hist.registros[0].pa = "2026-07"; }],
    ["atualizacao diferente", (items, hist) => { hist.registros[0].atualizacao = "2026-08-13T21:19:17Z"; }],
    ["ni de outra raiz", (items, hist) => { hist.ni = "11111111"; hist.niInformado = "11111111"; }],
    ["geradoEm diferente", (items, hist) => { hist.geradoEm = "2026-08-27T14:48:06Z"; }],
    ["tíquete de outra solicitação", (items, hist) => { hist.tiqueteSolicitacao = "tq-outro"; }],
  ]) {
    test(`paridade: ${name} = 400 HISTORICO_DIVERGENTE sem resíduo`, async () => {
      const base = fresh();
      const registros = registro1();
      const items = docItems("DEBITOS", registros);
      const hist = arquivo(base, structuredClone(registros));
      mutate(items, hist);
      const { response } = await promoteHist(base, "DEBITOS", items, hist, { recordCount: 1 });
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().code, "HISTORICO_DIVERGENTE");
      assert.deepEqual(Object.values(await countByBase(base)), Array(3 + HIST_TABLES.length).fill(0));
    });
  }

  test("paridade: recordCount diferente e fato sint-2 com histórico também divergem; forma por feed = 400 INVALID", async () => {
    const base = fresh();
    const registros = registro1();
    const contagem = await promoteHist(base, "DEBITOS", docItems("DEBITOS", registros), arquivo(base, registros), { recordCount: 2 });
    assert.equal(contagem.response.json().code, "HISTORICO_DIVERGENTE");
    const sb = fresh();
    const sint = await promoteHist(sb, "DEBITOS", [{ ordinal: 1, key: "K1", amount: "1.00", pa: "2026-06",
      metric: "DEBITO_APURADO", originAt: GERADO, originSource: "GERADO_EM" }],
    arquivo(sb, [docRegistro("DEBITOS", 1, {})].map((registro) => ({ ...registro, valores: { ...registro.valores,
      apurado: "1.00", saldoDevedor: "0.00" } }))));
    assert.equal(sint.response.json().code, "HISTORICO_DIVERGENTE");
    for (const broken of [
      { ...registros[0], valores: { ...registros[0].valores, saldoCredor: "1.00" } },
      { ...registros[0], valores: { ...registros[0].valores, apurado: null } },
      (({ chave, ...rest }) => rest)(registros[0]),
      { ...registros[0], emissao: "2026-02-30T00:00:00Z" },
    ]) {
      const other = fresh();
      const { response } = await promoteHist(other, "DEBITOS", docItems("DEBITOS", registros), arquivo(other, [broken]));
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().code, "INVALID");
    }
    const sem = fresh();
    const semCobertura = batchBody({ requestId: await request(sem, "DEBITOS"), baseCnpj: sem, sha256: sha(sem),
      recordCount: 0, items: [], historico: arquivo(sem, []) });
    assert.equal((await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
      payload: semCobertura })).statusCode, 400);
  });

  test("DARF: forma por tipo divergente da página = 400 INVALID", async () => {
    const darf = (overrides) => ({ ordinal: 1, dataArrecadacao: "2026-08-20", numeroDarf: "09990000000000001", tipo: 1,
      niAdquirente: "00012345000199", niContribuinte: null, sourcePointer: "/apuracao/0/pagamentos/0",
      composicao: [composicao(1, { vencimento: "2026-09-20T00:00:00Z" })], ...overrides });
    for (const [feed, broken] of [
      ["PAGAMENTOS", darf({ niAdquirente: null })],
      ["PAGAMENTOS", darf({ tipo: 2, niContribuinte: "00012345000199" })],
      ["PAGAMENTOS", darf({ composicao: [composicao(1)] })],
      ["PAGAMENTOS", darf({ composicao: [composicao(1, { vencimento: "2026-09-20T00:00:00Z", niFornecedor: "00055566000177" })] })],
      ["RECOLHIMENTOS", darf({ niAdquirente: null, composicao: [composicao(1)] })],
    ]) {
      const base = fresh();
      const { response } = await promoteHist(base, feed, finItems(feed, [broken]), arquivo(base, [broken]));
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().code, "INVALID", JSON.stringify(broken));
    }
  });

  test("UPDATE, DELETE e TRUNCATE recusados nas seis tabelas; CHECKs recusam linha incoerente", async () => {
    const base = fresh();
    const registros = [docRegistro("DEBITOS", 1, { apurado: "1.00", saldoDevedor: "1.00" })];
    const { response } = await promoteHist(base, "DEBITOS", docItems("DEBITOS", registros), arquivo(base, registros));
    assert.equal(response.statusCode, 201, response.body);
    const pay = fresh();
    const darfs = [{ ordinal: 1, dataArrecadacao: "2026-08-20", numeroDarf: "09990000000000001", tipo: 2,
      niAdquirente: null, niContribuinte: "00012345000199", sourcePointer: "/apuracao/0/pagamentos/0",
      composicao: [composicao(1)] }];
    assert.equal((await promoteHist(pay, "PAGAMENTOS", finItems("PAGAMENTOS", darfs), arquivo(pay, darfs))).response.statusCode, 201);
    const [{ id: requestId }] = await db(`SELECT "requestId" AS "id" FROM "SourceBatch" WHERE "baseCnpj" = $1`, [base]);
    await db(`INSERT INTO "RfbSchemaDrift" ("id", "environment", "baseCnpj", "feed", "etapa", "codigo", "caminho",
      "schemaVersion", "sha256", "requestId") VALUES (gen_random_uuid(), 'demo', $1, 'DEBITOS', 'INGESTAO',
      'ARQUIVO_SCHEMA_INCOMPATIVEL', '/apuracao/0/debitos/0/origem', 'rfb-1.0.0.29bcfeed8a68', $2, $3)`,
    [base, sha("drift"), requestId]);
    for (const table of HIST_TABLES) {
      for (const sql of [`UPDATE "${table}" SET "environment" = 'demo'`, `DELETE FROM "${table}"`, `TRUNCATE "${table}" CASCADE`]) {
        await assert.rejects(db(sql), (error) => error.code === "55000", `${table}: ${sql}`);
      }
    }
    await assert.rejects(db(`INSERT INTO "RfbSchemaDrift" ("id", "environment", "baseCnpj", "feed", "etapa", "codigo",
      "schemaVersion", "sha256", "requestId") VALUES (gen_random_uuid(), 'demo', $1, 'DEBITOS', 'INGESTAO',
      'ARQUIVO_SCHEMA_INCOMPATIVEL', 'rfb-1.0.0.29bcfeed8a68', $2, $3)`, [base, sha("drift"), requestId]),
    (error) => error.code === "23505");
    const [darf] = await db(`SELECT * FROM "RfbDarfVersao" WHERE "baseCnpj" = $1`, [pay]);
    const insertDarf = (overrides) => db(`INSERT INTO "RfbDarfVersao" ("id", "batchId", "ordinal", "environment",
      "baseCnpj", "feed", "dataArrecadacao", "numeroDarf", "tipo", "niAdquirente", "niContribuinte", "sourcePointer")
      VALUES (gen_random_uuid(), $1, $2, 'demo', $3, $4::"Feed", '2026-08-20', '09990000000000009', $5, $6, $7, '/a')`,
    [darf.batchId, overrides.ordinal ?? 9, pay, overrides.feed ?? "PAGAMENTOS", overrides.tipo ?? 1,
      overrides.niAdquirente ?? null, overrides.niContribuinte ?? null]);
    await assert.rejects(insertDarf({ tipo: 1 }), /RfbDarfVersao_forma_check/);
    await assert.rejects(insertDarf({ tipo: 2, niContribuinte: "00012345000199", niAdquirente: "00012345000199" }),
      /RfbDarfVersao_forma_check/);
    await assert.rejects(insertDarf({ feed: "RECOLHIMENTOS", tipo: 1, niAdquirente: "00012345000199" }),
      /RfbDarfVersao_forma_check/);
    await assert.rejects(insertDarf({ tipo: 1, niAdquirente: "0001234500019X" }), /RfbDarfVersao_(ni|forma)_check/);
    const insertComp = (overrides) => db(`INSERT INTO "RfbDarfComposicao" ("id", "darfId", "batchId", "ordinal",
      "environment", "baseCnpj", "feed", "numeroDarf", "tipo", "sequencial", "pa", "itemKey", "vencimentoTexto",
      "vencimentoData", "vencimentoEm", "niFornecedor", "principal", "multa", "juros", "total", "originAt", "knownAt",
      "valorHash", "sourcePointer") VALUES (gen_random_uuid(), $1, $2, 9, 'demo', $3, 'PAGAMENTOS', '09990000000000001', 2,
      9, '2026-08', 'of1:2:09990000000000001:9', 'x', $4, $5, $6, 1, 0, 0, 1, now(), now(), $7, '/a')`,
    [darf.id, darf.batchId, pay, overrides.data ?? "2026-09-20", overrides.em ?? null, overrides.fornecedor ?? null,
      sha("valor")]);
    await assert.rejects(insertComp({ data: null, em: "2026-09-20T00:00:00Z" }), /vencimento_check/);
    await assert.rejects(insertComp({ fornecedor: "00055566000177" }), /fornecedor_check/);
    await assert.rejects(db(`INSERT INTO "RfbArquivo" ("batchId", "environment", "baseCnpj", "feed", "tiqueteSolicitacao",
      "ni", "niInformado", "niConsumidor", "geradoEm", "schemaVersion", "sha256", "escritaPor", "knownAt", "registros")
      SELECT "id", 'demo', "baseCnpj", 'CREDITOS', 't', "baseCnpj", "baseCnpj", '01234567890', now(), "schemaVersion",
      "sha256", 'INGESTAO', now(), 0 FROM "SourceBatch" WHERE "baseCnpj" = $1`, [pay]), /pkey|incoerente/);
  });

  test("volume: 20.000 fatos com histórico (chave de 100) numa transação dentro de 30 s; corpo > 12 MiB aceito", { timeout: 180_000 }, async () => {
    const base = fresh();
    // 2.857 débitos × 7 métricas = 19.999 fatos (limite 20.000), chave de 100 caracteres: pior caso do documento.
    const registros = Array.from({ length: 2857 }, (_, index) => docRegistro("DEBITOS", index + 1, {
      apurado: "123456789012.34", saldoDevedor: "-123456789012.34", extinto: "0.00", excedente: "1.00",
      inexigivel: "2.00", suspenso: "3.00", pgtoAntecipado: "4.00",
    }, { chave: `${String(index).padStart(8, "0")}${"K".repeat(92)}`, origem: 56, documento: 98,
      emissao: "2026-06-03T04:53:58.123456-03:00", registro: "2026-08-13T21:19:16.123456-03:00" }));
    const items = docItems("DEBITOS", registros);
    assert.equal(items.length, 19_999);
    const requestId = await request(base, "DEBITOS", `tq-02h-${base}`);
    const payload = batchBody({ requestId, baseCnpj: base, origin: "RFB_DEBITOS", sha256: sha(base),
      schemaVersion: "rfb-1.0.0.29bcfeed8a68", generatedAt: GERADO, recordCount: registros.length, items, coverage,
      historico: arquivo(base, registros) });
    const size = Buffer.byteLength(JSON.stringify(payload));
    assert.ok(size > 12 * 1024 * 1024, `o caso precisa passar do limite antigo: ${size}`);
    const started = Date.now();
    const response = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload });
    const elapsed = Date.now() - started;
    assert.equal(response.statusCode, 201, response.body);
    assert.ok(elapsed < 30_000, `transação de 30 s: ${elapsed} ms`);
    const counts = await countByBase(base);
    assert.deepEqual([counts.RfbFactVersion, counts.RfbDebitoVersao, counts.RfbArquivo], [19_999, 2857, 1]);
    console.log(`# 02H volume: corpo ${(size / 1024 / 1024).toFixed(2)} MiB, ${elapsed} ms`);
    // Acima de 16 MiB o corpo é recusado (413) sem gravar nada.
    const other = fresh();
    const huge = { ...payload, baseCnpj: other, sha256: sha(other), requestId: await request(other, "DEBITOS"),
      historico: { ...payload.historico, tiqueteSolicitacao: "x".repeat(128) }, padding: "x".repeat(16 * 1024 * 1024) };
    const tooLarge = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload: huge });
    assert.equal(tooLarge.statusCode, 413);
    assert.equal((await countByBase(other)).SourceBatch, 0);
  });
});
