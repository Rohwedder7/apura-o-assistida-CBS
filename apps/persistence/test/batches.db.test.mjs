// Rotas de lote contra PostgreSQL real (CBS_TEST_DATABASE_URL), com migrations aplicadas pelo Prisma.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, batchBody, createDatabase, prismaCli, sapBody, server, sha, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
let rootSeq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_batches");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

/** Raiz sintética exclusiva por teste, para que um teste não enxergue lotes de outro. */
function freshRoot() {
  rootSeq += 1;
  return `00${String(900000 + rootSeq).padStart(6, "0")}`;
}

async function syncRequest({ environment = "demo", baseCnpj, feed = "DEBITOS" }) {
  const created = await prisma.syncRequest.create({
    data: {
      environment, baseCnpj, feed, credentialRef: "cred-demo", idempotencyKey: randomUUID(), state: "DONE",
    },
    select: { id: true },
  });
  return created.id;
}

async function postBatch(payload) {
  return app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload });
}

async function get(path) {
  return app.inject({ method: "GET", url: path, headers: AUTH });
}

async function countBatches(baseCnpj) {
  return prisma.sourceBatch.count({ where: { baseCnpj } });
}

describe("lote oficial", () => {
  test("P1 mesmo lote duas vezes: 201 e depois 200 com o mesmo id e versão 1", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj });
    const body = batchBody({ requestId, baseCnpj, sha256: sha("p1") });
    const first = await postBatch(body);
    const second = await postBatch(body);
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(second.statusCode, 200, second.body);
    assert.deepEqual(first.json(), {
      id: first.json().id, environment: "demo", baseCnpj, origin: "RFB_DEBITOS", sha256: sha("p1"),
      version: 1, created: true, itemCount: 2,
    });
    assert.deepEqual(second.json(), { ...first.json(), created: false });
    assert.equal(await countBatches(baseCnpj), 1);
  });

  test("P2 mesmo hash em raiz, ambiente ou origem distintos gera identidades independentes", async () => {
    const hash = sha("p2");
    const rootA = freshRoot();
    const rootB = freshRoot();
    const scopes = [
      { environment: "demo", baseCnpj: rootA, feed: "DEBITOS" },
      { environment: "demo", baseCnpj: rootB, feed: "DEBITOS" },
      { environment: "homologacao", baseCnpj: rootA, feed: "DEBITOS" },
      { environment: "demo", baseCnpj: rootA, feed: "CREDITOS" },
    ];
    const ids = [];
    for (const scope of scopes) {
      const requestId = await syncRequest(scope);
      const response = await postBatch(batchBody({
        requestId, environment: scope.environment, baseCnpj: scope.baseCnpj, origin: `RFB_${scope.feed}`, sha256: hash,
      }));
      assert.equal(response.statusCode, 201, response.body);
      assert.equal(response.json().version, 1);
      ids.push(response.json().id);
    }
    assert.equal(new Set(ids).size, scopes.length);
  });

  test("P3 hash diferente no mesmo escopo recebe a versão seguinte", async () => {
    const baseCnpj = freshRoot();
    const first = await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj }), baseCnpj, sha256: sha("p3a") }));
    const second = await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj }), baseCnpj, sha256: sha("p3b") }));
    assert.equal(first.json().version, 1);
    assert.equal(second.statusCode, 201);
    assert.equal(second.json().version, 2);
  });

  test("P4 concorrência: 8 POSTs do mesmo lote = 1 id; 8 hashes distintos = versões 1..8 sem lacuna", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj });
    const body = batchBody({ requestId, baseCnpj, sha256: sha("p4") });
    const same = await Promise.all(Array.from({ length: 8 }, () => postBatch(body)));
    assert.deepEqual(same.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
    assert.equal(new Set(same.map((r) => r.json().id)).size, 1);

    const otherRoot = freshRoot();
    const requests = [];
    for (let index = 0; index < 8; index += 1) requests.push(await syncRequest({ baseCnpj: otherRoot }));
    const distinct = await Promise.all(requests.map((id, index) =>
      postBatch(batchBody({ requestId: id, baseCnpj: otherRoot, sha256: sha(`p4-${index}`) }))));
    assert.ok(distinct.every((r) => r.statusCode === 201), distinct.map((r) => r.body).join("\n"));
    assert.deepEqual(distinct.map((r) => r.json().version).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test("P5 round-trip preserva centavos, sinal, nulo, zero à esquerda na chave e na raiz", async () => {
    const baseCnpj = "00123456";
    const requestId = await syncRequest({ baseCnpj });
    const items = [
      { ordinal: 1, key: "0000123", amount: "1234.56" },
      { ordinal: 2, key: "0000124", amount: "-0.10" },
      { ordinal: 3, key: "007", amount: "0.00" },
      { ordinal: 4, key: "sem-valor", amount: null },
      { ordinal: 5, key: "maximo", amount: "9999999999999999.99" },
    ];
    const created = await postBatch(batchBody({ requestId, baseCnpj, sha256: sha("p5"), items, recordCount: 5 }));
    assert.equal(created.statusCode, 201, created.body);
    const { id } = created.json();
    assert.equal(created.json().baseCnpj, "00123456");

    const read = await get(`/internal/v1/source-batches/${id}/items?environment=demo&baseCnpj=00123456`);
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), { items, nextAfterOrdinal: null });

    const sql = await withClient(pg, url, (client) => client.query(
      `SELECT "itemKey", "amount"::text AS amount FROM "SourceBatchItem" WHERE "batchId" = $1 ORDER BY "ordinal"`, [id],
    ));
    assert.deepEqual(sql.rows, items.map((item) => ({ itemKey: item.key, amount: item.amount })));

    const batch = await get(`/internal/v1/source-batches/${id}?environment=demo&baseCnpj=00123456`);
    assert.equal(batch.json().baseCnpj, "00123456");
    assert.equal(batch.json().itemCount, 5);
  });

  test("P5 500 itens (acima do limite global de 16 KB) e paginação por ordinal", async () => {
    const baseCnpj = freshRoot();
    const items = Array.from({ length: 500 }, (_, index) => ({
      ordinal: index + 1, key: `chave-${String(index).padStart(5, "0")}`, amount: `${index}.05`,
    }));
    const created = await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj }), baseCnpj, sha256: sha("p5-500"), items }));
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().itemCount, 500);
    const scope = `environment=demo&baseCnpj=${baseCnpj}`;
    const page1 = (await get(`/internal/v1/source-batches/${created.json().id}/items?${scope}&limit=200`)).json();
    assert.equal(page1.items.length, 200);
    assert.equal(page1.nextAfterOrdinal, 200);
    const page3 = (await get(`/internal/v1/source-batches/${created.json().id}/items?${scope}&limit=200&afterOrdinal=400`)).json();
    assert.equal(page3.items.length, 100);
    assert.equal(page3.items[0].ordinal, 401);
    assert.equal(page3.nextAfterOrdinal, null);
  });

  test("P6 consulta de um escopo nunca devolve outro; GET com escopo trocado = 404", async () => {
    const rootA = freshRoot();
    const rootB = freshRoot();
    const a = (await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj: rootA }), baseCnpj: rootA, sha256: sha("p6") }))).json();
    await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj: rootB }), baseCnpj: rootB, sha256: sha("p6") }));
    await postBatch(batchBody({
      requestId: await syncRequest({ baseCnpj: rootA, environment: "homologacao" }), environment: "homologacao",
      baseCnpj: rootA, sha256: sha("p6"),
    }));
    await postBatch(batchBody({
      requestId: await syncRequest({ baseCnpj: rootA, feed: "CREDITOS" }), origin: "RFB_CREDITOS", baseCnpj: rootA, sha256: sha("p6"),
    }));

    const list = (await get(`/internal/v1/source-batches?environment=demo&baseCnpj=${rootA}&origin=RFB_DEBITOS`)).json();
    assert.deepEqual(list.batches.map((b) => b.id), [a.id]);
    assert.ok(list.batches.every((b) => b.environment === "demo" && b.baseCnpj === rootA && b.origin === "RFB_DEBITOS"));
    assert.equal(list.nextAfterVersion, null);

    for (const scope of [`environment=demo&baseCnpj=${rootB}`, `environment=homologacao&baseCnpj=${rootA}`]) {
      assert.equal((await get(`/internal/v1/source-batches/${a.id}?${scope}`)).statusCode, 404);
      assert.equal((await get(`/internal/v1/source-batches/${a.id}/items?${scope}`)).statusCode, 404);
    }
    assert.equal((await get(`/internal/v1/source-batches/${a.id}?environment=demo&baseCnpj=${rootA}`)).statusCode, 200);
  });

  test("lista paginada por versão com limit e afterVersion", async () => {
    const baseCnpj = freshRoot();
    for (let index = 0; index < 3; index += 1) {
      await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj }), baseCnpj, sha256: sha(`lista-${index}`) }));
    }
    const scope = `environment=demo&baseCnpj=${baseCnpj}&origin=RFB_DEBITOS`;
    const first = (await get(`/internal/v1/source-batches?${scope}&limit=2`)).json();
    assert.deepEqual(first.batches.map((b) => b.version), [1, 2]);
    assert.equal(first.nextAfterVersion, 2);
    const rest = (await get(`/internal/v1/source-batches?${scope}&limit=2&afterVersion=2`)).json();
    assert.deepEqual(rest.batches.map((b) => b.version), [3]);
    assert.equal(rest.nextAfterVersion, null);
  });

  test("N6 requestId inexistente, escopo divergente e solicitação já usada: nenhum lote criado", async () => {
    const baseCnpj = freshRoot();
    const missing = await postBatch(batchBody({ requestId: randomUUID(), baseCnpj, sha256: sha("n6") }));
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(missing.json(), { code: "REQUEST_NOT_FOUND" });

    const requestId = await syncRequest({ baseCnpj });
    for (const override of [
      { environment: "homologacao" }, { baseCnpj: freshRoot() }, { origin: "RFB_CREDITOS" },
    ]) {
      const response = await postBatch(batchBody({ requestId, baseCnpj, sha256: sha("n6"), ...override }));
      assert.equal(response.statusCode, 409, response.body);
      assert.deepEqual(response.json(), { code: "SCOPE_MISMATCH" });
    }
    assert.equal(await countBatches(baseCnpj), 0);

    assert.equal((await postBatch(batchBody({ requestId, baseCnpj, sha256: sha("n6") }))).statusCode, 201);
    const other = await postBatch(batchBody({ requestId, baseCnpj, sha256: sha("n6-outro") }));
    assert.equal(other.statusCode, 409);
    assert.deepEqual(other.json(), { code: "REQUEST_HAS_BATCH" });
    assert.equal(await countBatches(baseCnpj), 1);
  });

  test("N7 ordinal duplicado: 409, nada gravado e versão não consumida", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj });
    const duplicated = await postBatch(batchBody({
      requestId, baseCnpj, sha256: sha("n7"),
      items: [{ ordinal: 1, key: "a", amount: "1.00" }, { ordinal: 1, key: "b", amount: "2.00" }],
    }));
    assert.equal(duplicated.statusCode, 409);
    assert.deepEqual(duplicated.json(), { code: "DUPLICATE_ORDINAL" });
    assert.equal(await countBatches(baseCnpj), 0);
    const valid = await postBatch(batchBody({ requestId, baseCnpj, sha256: sha("n7") }));
    assert.equal(valid.statusCode, 201);
    assert.equal(valid.json().version, 1);
  });

  test("N7 o banco também impõe UNIQUE(batchId, ordinal) e dinheiro NUMERIC(18,2)", async () => {
    const baseCnpj = freshRoot();
    const { id } = (await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj }), baseCnpj, sha256: sha("n7-db") }))).json();
    await withClient(pg, url, async (client) => {
      await assert.rejects(
        client.query(`INSERT INTO "SourceBatchItem" ("id", "batchId", "ordinal", "itemKey") VALUES ($1, $2, 1, 'x')`, [randomUUID(), id]),
        (error) => error.code === "23505",
      );
      const type = await client.query(`SELECT data_type, numeric_precision, numeric_scale FROM information_schema.columns
        WHERE table_name = 'SourceBatchItem' AND column_name = 'amount'`);
      assert.deepEqual(type.rows, [{ data_type: "numeric", numeric_precision: 18, numeric_scale: 2 }]);
    });
  });
});

describe("evidência SAP", () => {
  const postSap = (payload) => app.inject({ method: "POST", url: "/internal/v1/sap-imports", headers: AUTH, payload });

  test("P7 mesmo escopo/layout/hash = mesmo id; layout ou raiz distintos = outro; não colide com lote oficial", async () => {
    const baseCnpj = freshRoot();
    const hash = sha("p7");
    const first = await postSap(sapBody({ baseCnpj, sha256: hash }));
    const second = await postSap(sapBody({ baseCnpj, sha256: hash }));
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().id, first.json().id);
    assert.equal(first.json().version, 1);
    assert.equal(second.json().created, false);

    const otherLayout = await postSap(sapBody({ baseCnpj, sha256: hash, layoutVersion: "saidas-v2" }));
    const otherRoot = await postSap(sapBody({ baseCnpj: freshRoot(), sha256: hash }));
    const nextVersion = await postSap(sapBody({ baseCnpj, sha256: sha("p7-b") }));
    assert.equal(otherLayout.statusCode, 201);
    assert.equal(otherRoot.statusCode, 201);
    assert.equal(nextVersion.json().version, 2);
    assert.equal(new Set([first, otherLayout, otherRoot].map((r) => r.json().id)).size, 3);

    const official = await postBatch(batchBody({ requestId: await syncRequest({ baseCnpj }), baseCnpj, sha256: hash }));
    assert.equal(official.statusCode, 201);
    assert.equal(official.json().version, 1);
    assert.notEqual(official.json().id, first.json().id);

    const list = (await get(`/internal/v1/sap-imports?environment=demo&baseCnpj=${baseCnpj}&layoutVersion=saidas-v1`)).json();
    assert.deepEqual(list.imports.map((i) => i.version), [1, 2]);
    assert.equal((await get(`/internal/v1/sap-imports/${first.json().id}?environment=demo&baseCnpj=${baseCnpj}`)).statusCode, 200);
    assert.equal((await get(`/internal/v1/sap-imports/${first.json().id}?environment=producao&baseCnpj=${baseCnpj}`)).statusCode, 404);
  });

  test("P7 concorrência SAP: 8 POSTs do mesmo arquivo = 1 id", async () => {
    const baseCnpj = freshRoot();
    const responses = await Promise.all(Array.from({ length: 8 }, () => postSap(sapBody({ baseCnpj, sha256: sha("p7-c") }))));
    assert.equal(responses.filter((r) => r.statusCode === 201).length, 1);
    assert.equal(new Set(responses.map((r) => r.json().id)).size, 1);
  });
});

// SPEC 05I · procedência persistida: o servidor grava RECEITA_FEDERAL; o cliente nunca a envia.
describe("procedência do lote (SPEC 05I)", () => {
  const procedencia = async (id) => (await withClient(pg, url, (client) => client.query(
    `SELECT "procedencia" FROM "SourceBatch" WHERE "id" = $1`, [id]))).rows[0]?.procedencia;

  test("lote RFB grava RECEITA_FEDERAL; replay do mesmo sha256 = 200 sem duplicar nem mudar a procedência", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj, feed: "CREDITOS" });
    const body = batchBody({ requestId, baseCnpj, origin: "RFB_CREDITOS", sha256: sha("proc-1") });
    const first = await postBatch(body);
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(await procedencia(first.json().id), "RECEITA_FEDERAL");
    const replay = await postBatch(body);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().id, first.json().id);
    assert.equal(await countBatches(baseCnpj), 1);
    assert.ok(!("procedencia" in first.json()), "resposta de registro inalterada");
  });

  test("corpo com procedencia (qualquer valor) = 400 INVALID e nada gravado", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj });
    for (const value of ["RECEITA_FEDERAL", "SAP"]) {
      const response = await postBatch({ ...batchBody({ requestId, baseCnpj, sha256: sha(`proc-${value}`) }), procedencia: value });
      assert.equal(response.statusCode, 400, response.body);
      assert.deepEqual(response.json(), { code: "INVALID" });
    }
    assert.equal(await countBatches(baseCnpj), 0);
  });

  test("CHECK do banco recusa procedência diferente de RECEITA_FEDERAL", async () => {
    const baseCnpj = freshRoot();
    const requestId = await syncRequest({ baseCnpj });
    const created = await postBatch(batchBody({ requestId, baseCnpj, sha256: sha("proc-check") }));
    assert.equal(created.statusCode, 201, created.body);
    await withClient(pg, url, async (client) => {
      await assert.rejects(client.query(`UPDATE "SourceBatch" SET "procedencia" = 'SAP' WHERE "id" = $1`, [created.json().id]),
        /SourceBatch_procedencia_check/);
    });
    assert.equal(await procedencia(created.json().id), "RECEITA_FEDERAL");
  });
});
