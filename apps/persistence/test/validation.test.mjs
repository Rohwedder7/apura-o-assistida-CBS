// Contrato de entrada das rotas de lote sem banco: o Prisma stub falha se for tocado.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, batchBody, sapBody, server, sha, untouchablePrisma } from "./helpers.mjs";

const BATCH_ID = "00000000-0000-4000-8000-0000000000aa";
const SCOPE = "environment=demo&baseCnpj=00123456";
let current;

function setup() {
  current = untouchablePrisma();
  return server(current.prisma);
}

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
});

async function post(url, payload, headers = AUTH) {
  const app = setup();
  const response = await app.inject({ method: "POST", url, headers, payload });
  await app.close();
  return response;
}

async function get(url, headers = AUTH) {
  const app = setup();
  const response = await app.inject({ method: "GET", url, headers });
  await app.close();
  return response;
}

function assertInvalid(response, secret) {
  assert.equal(response.statusCode, 400, response.body);
  assert.deepEqual(response.json(), { code: "INVALID" });
  if (secret !== undefined) assert.ok(!response.body.includes(String(secret)), "resposta ecoou a entrada");
}

describe("POST /internal/v1/source-batches", () => {
  test("N1 valor como número JSON é rejeitado (sem coerção para string)", async () => {
    const body = batchBody({ items: [{ ordinal: 1, key: "0000123", amount: 123456.78 }] });
    assertInvalid(await post("/internal/v1/source-batches", body));
  });

  test("N1 chave numérica e ordinal em texto são rejeitados", async () => {
    assertInvalid(await post("/internal/v1/source-batches", batchBody({ items: [{ ordinal: 1, key: 123, amount: null }] })));
    assertInvalid(await post("/internal/v1/source-batches", batchBody({ items: [{ ordinal: "1", key: "a", amount: null }] })));
    assertInvalid(await post("/internal/v1/source-batches", batchBody({ recordCount: "2" })));
    assertInvalid(await post("/internal/v1/source-batches", batchBody({ schemaVersion: 1 })));
  });

  for (const amount of ["1.234", "1,5", "1", "12345678901234567.00", "1.2", " 1.00", "+1.00", "1e3", ""]) {
    test(`N2 valor ${JSON.stringify(amount)} fora do formato decimal com duas casas`, async () => {
      const body = batchBody({ items: [{ ordinal: 1, key: "k", amount }] });
      assertInvalid(await post("/internal/v1/source-batches", body));
    });
  }

  test("N3 sha256 maiúsculo, curto ou não hexadecimal", async () => {
    for (const value of [sha("x").toUpperCase(), sha("x").slice(1), "g".repeat(64)]) {
      assertInvalid(await post("/internal/v1/source-batches", batchBody({ sha256: value })), value);
    }
  });

  test("N3 propriedade extra no lote ou no item", async () => {
    assertInvalid(await post("/internal/v1/source-batches", batchBody({ extra: "x" })));
    assertInvalid(await post("/internal/v1/source-batches", batchBody({
      items: [{ ordinal: 1, key: "k", amount: "1.00", extra: true }],
    })));
  });

  test("N3 mais de 20.000 itens (SPEC 02D, D13)", async () => {
    const items = Array.from({ length: 20_001 }, (_, index) => ({ ordinal: index + 1, key: `k${index}`, amount: "1.00" }));
    assertInvalid(await post("/internal/v1/source-batches", batchBody({ items })));
  });

  test("N3 escopo inválido: raiz, ambiente e origem", async () => {
    for (const override of [
      { baseCnpj: "0012345" }, { baseCnpj: "00123456a" }, { baseCnpj: 123456 },
      { environment: "local" }, { origin: "DEBITOS" }, { origin: "RFB_OUTRO" },
      { requestId: "nao-uuid" }, { generatedAt: "ontem" }, { recordCount: -1 },
    ]) {
      assertInvalid(await post("/internal/v1/source-batches", batchBody(override)));
    }
  });

  test("N4 rawRef com URL assinada ou query é rejeitado sem eco", async () => {
    const signed = `https://storage.example/obj?X-Amz-${"Signature"}=${"ab".repeat(8)}`;
    // Pontos e barras são permitidos pelo padrão, mas segmentos "..", barra inicial e esquema não.
    for (const rawRef of [signed, "bucket/obj?token=1", "../../etc", "/abs/obj", "s3://bucket/obj", "a b", "x".repeat(129)]) {
      assertInvalid(await post("/internal/v1/source-batches", batchBody({ rawRef })), rawRef);
    }
  });

  test("N7 ordinal duplicado responde 409 antes de tocar o banco", async () => {
    const response = await post("/internal/v1/source-batches", batchBody({
      items: [{ ordinal: 1, key: "a", amount: "1.00" }, { ordinal: 1, key: "b", amount: "2.00" }],
    }));
    assert.equal(response.statusCode, 409);
    assert.deepEqual(response.json(), { code: "DUPLICATE_ORDINAL" });
  });

  test("corpo acima de 16 MiB é recusado (SPEC 02D, ampliado na 02H: limite só desta rota)", async () => {
    const response = await post("/internal/v1/source-batches", batchBody({ rawRef: "a", pad: "x".repeat(16 * 1024 * 1024 + 1) }));
    assert.equal(response.statusCode, 413);
    assert.ok(!response.body.includes("xxxx"));
  });
});

describe("SPEC 02D · outras rotas mantêm 256 KB", () => {
  test("POST /internal/v1/sap-imports acima de 256 KB = 413", async () => {
    const response = await post("/internal/v1/sap-imports", { pad: "x".repeat(300 * 1024) });
    assert.equal(response.statusCode, 413);
  });
});

describe("consultas exigem escopo completo (N5)", () => {
  for (const url of [
    "/internal/v1/source-batches",
    "/internal/v1/source-batches?environment=demo",
    "/internal/v1/source-batches?environment=demo&baseCnpj=00123456",
    "/internal/v1/source-batches?environment=demo&baseCnpj=001234&origin=RFB_DEBITOS",
    `/internal/v1/source-batches?${SCOPE}&origin=RFB_DEBITOS&limit=0`,
    `/internal/v1/source-batches?${SCOPE}&origin=RFB_DEBITOS&limit=501`,
    `/internal/v1/source-batches/${BATCH_ID}`,
    `/internal/v1/source-batches/${BATCH_ID}?environment=demo`,
    `/internal/v1/source-batches/nao-uuid?${SCOPE}`,
    `/internal/v1/source-batches/${BATCH_ID}/items`,
    `/internal/v1/source-batches/${BATCH_ID}/items?baseCnpj=00123456`,
    "/internal/v1/sap-imports",
    `/internal/v1/sap-imports?${SCOPE}`,
    `/internal/v1/sap-imports/${BATCH_ID}?baseCnpj=00123456`,
  ]) {
    test(`GET ${url} → 400`, async () => assertInvalid(await get(url)));
  }
});

describe("POST /internal/v1/sap-imports", () => {
  test("rejeita layout, hash, extras e tipos coeridos", async () => {
    for (const override of [
      { layoutVersion: "" }, { layoutVersion: "x".repeat(33) }, { layoutVersion: "a/b" },
      { sha256: sha("s").toUpperCase() }, { extra: 1 }, { rawBytes: "512" }, { baseCnpj: 123 },
      { rawRef: "https://storage.example/a?b=c" }, { environment: "outro" },
    ]) {
      assertInvalid(await post("/internal/v1/sap-imports", sapBody(override)));
    }
  });
});

describe("N8 rotas novas exigem token", () => {
  for (const [method, url] of [
    ["POST", "/internal/v1/source-batches"],
    ["GET", `/internal/v1/source-batches?${SCOPE}&origin=RFB_DEBITOS`],
    ["GET", `/internal/v1/source-batches/${BATCH_ID}?${SCOPE}`],
    ["GET", `/internal/v1/source-batches/${BATCH_ID}/items?${SCOPE}`],
    ["POST", "/internal/v1/sap-imports"],
    ["GET", `/internal/v1/sap-imports?${SCOPE}&layoutVersion=saidas-v1`],
    ["GET", `/internal/v1/sap-imports/${BATCH_ID}?${SCOPE}`],
  ]) {
    test(`${method} ${url} sem token → 401`, async () => {
      const app = setup();
      const payload = method === "POST" ? (url.includes("sap") ? sapBody() : batchBody()) : undefined;
      const response = await app.inject({ method, url, payload });
      await app.close();
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.json(), { code: "UNAUTHORIZED" });
    });
  }
});
