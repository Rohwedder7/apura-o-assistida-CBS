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

async function request(baseCnpj, feed) {
  const rows = await db(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
       "updatedAt") VALUES ($1, 'demo', 'cred-oficial', $2, $3::"Feed", $4, 'DONE', now()) RETURNING "id"`,
    [randomUUID(), baseCnpj, feed, randomUUID()]);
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
