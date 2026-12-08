// SPEC 02C · contrato de entrada de fatos/declaração e da evidência de cobertura, sem banco (Prisma intocável).
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, batchBody, server, untouchablePrisma } from "./helpers.mjs";

let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
});

async function inject(options) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  try {
    return await app.inject({ headers: AUTH, ...options });
  } finally {
    await app.close();
  }
}

const post = (payload) => inject({ method: "POST", url: "/internal/v1/source-batches", payload });
const get = (url, headers = AUTH) => inject({ method: "GET", url, headers });

export function fact(overrides = {}) {
  return {
    ordinal: 1, key: "0000123", amount: "80.10", pa: "2026-11", metric: "DEBITO_APURADO",
    originAt: "2026-12-04T10:00:00.000Z", originSource: "GERADO_EM", ...overrides,
  };
}

export function declaration(overrides = {}) {
  return {
    state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1",
    baselineRef: null, reviewer: null, basedOnSeq: null, ...overrides,
  };
}

function factBatch(items = [fact()], coverage = declaration(), overrides = {}) {
  return batchBody({ schemaVersion: "sint2.0123456789ab", recordCount: items.length, items, coverage, ...overrides });
}

function assertInvalid(response) {
  assert.equal(response.statusCode, 400, response.body);
  assert.deepEqual(response.json(), { code: "INVALID" });
}

describe("POST /internal/v1/source-batches · fatos e declaração (02C)", () => {
  for (const [name, change] of [
    ["pa sem métrica", { metric: undefined }], ["métrica sem pa", { pa: undefined }],
    ["sem originAt", { originAt: undefined }], ["sem originSource", { originSource: undefined }],
    ["pa fora de YYYY-MM", { pa: "2026-13" }], ["pa curto", { pa: "26-11" }],
    ["métrica minúscula", { metric: "debito_apurado" }], ["métrica desconhecida", { metric: "DEBITO_INVENTADO" }],
    ["origem desconhecida", { originSource: "CLIENTE" }], ["originAt sem data-hora", { originAt: "ontem" }],
    ["valor nulo em fato", { amount: null }],
  ]) {
    test(`item com ${name} é rejeitado`, async () => {
      const item = Object.fromEntries(Object.entries(fact(change)).filter(([, value]) => value !== undefined));
      assertInvalid(await post(factBatch([item])));
    });
  }

  test("fatos sem declaração de cobertura são rejeitados", async () => {
    const body = factBatch();
    delete body.coverage;
    assertInvalid(await post(body));
  });

  test("itens mistos (fato e legado) são rejeitados", async () => {
    assertInvalid(await post(factBatch([fact(), { ordinal: 2, key: "k2", amount: null }])));
  });

  test("declaração com itens legados (sem PA/métrica) é rejeitada", async () => {
    assertInvalid(await post(factBatch([{ ordinal: 1, key: "k", amount: "1.00" }])));
  });

  test("métrica de outro feed é rejeitada", async () => {
    assertInvalid(await post(factBatch([fact({ metric: "CREDITO_SALDO" })])));
    assertInvalid(await post(factBatch([fact({ metric: "DEBITO_APURADO" })], declaration(), { origin: "RFB_PAGAMENTOS" })));
  });

  for (const [name, change] of [
    ["estado desconhecido", { state: "OUTRA" }], ["sem motivos", { reasons: [] }],
    ["motivo minúsculo", { reasons: ["sem_baseline"] }], ["motivo repetido", { reasons: ["A", "A"] }],
    ["COMPLETA sem baseline", { state: "COMPLETA", reviewer: "revisor" }],
    ["COMPLETA sem revisor", { state: "COMPLETA", baselineRef: "baseline-1" }],
    ["basedOnSeq zero", { basedOnSeq: 0 }], ["basedOnSeq texto", { basedOnSeq: "1" }],
    ["regra com espaço", { rulesVersion: "regra 1" }], ["propriedade extra", { extra: true }],
  ]) {
    test(`declaração com ${name} é rejeitada`, async () => {
      assertInvalid(await post(factBatch([fact()], declaration(change))));
    });
  }

  test("DUPLICATE_FACT_KEY: mesma chave+PA+métrica duas vezes no lote, antes de tocar o banco", async () => {
    const response = await post(factBatch([fact(), fact({ ordinal: 2, amount: "1.00" })]));
    assert.equal(response.statusCode, 409, response.body);
    assert.deepEqual(response.json(), { code: "DUPLICATE_FACT_KEY" });
  });

  test("valor de fato como número JSON é rejeitado sem coerção", async () => {
    assertInvalid(await post(factBatch([fact({ amount: 80.1 })])));
  });
});

const EVIDENCE = "/internal/v1/coverage/evidence";
const SCOPE = "environment=demo&baseCnpj=SIMCICLO";

describe("GET /internal/v1/coverage/evidence e /current · entrada", () => {
  test("sem token: 401", async () => {
    const response = await get(`${EVIDENCE}?${SCOPE}&pa=2026-11&metric=DEBITO_APURADO`, {});
    assert.equal(response.statusCode, 401);
  });

  for (const query of [
    `${SCOPE}&metric=DEBITO_APURADO`, `${SCOPE}&pa=2026-11`, `${SCOPE}&pa=2026-13&metric=DEBITO_APURADO`,
    `${SCOPE}&pa=2026-11&metric=DEBITO_INVENTADO`, `${SCOPE}&pa=2026-11&metric=DEBITO_APURADO&limit=2001`,
    `${SCOPE}&pa=2026-11&metric=DEBITO_APURADO&limit=0`, `${SCOPE}&pa=2026-11&metric=DEBITO_APURADO&cutoff=ontem`,
    `environment=teste&baseCnpj=SIMCICLO&pa=2026-11&metric=DEBITO_APURADO`,
    `environment=demo&baseCnpj=simciclo&pa=2026-11&metric=DEBITO_APURADO`,
  ]) {
    test(`evidência rejeita ${query}`, async () => assertInvalid(await get(`${EVIDENCE}?${query}`)));
  }

  for (const query of [`${SCOPE}`, `${SCOPE}&feed=OUTRO`, `environment=demo&feed=DEBITOS`]) {
    test(`declaração vigente rejeita ${query}`, async () => assertInvalid(await get(`/internal/v1/coverage/current?${query}`)));
  }
});
