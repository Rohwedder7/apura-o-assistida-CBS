// SPEC 03B · AT-04 · contrato das rotas internas de promoção e lotes SAP, sem banco (Prisma intocável), e funções
// puras da promoção (pedido canônico, controles exatos, cadeia efetiva). Somente dados sintéticos.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { controlsMatch, effectiveChain, promotionRequestHash } from "../dist/sapLots.js";
import { AUTH, server, sha, untouchablePrisma } from "./helpers.mjs";

let current;

afterEach(() => {
  const touched = current?.state.touched ?? [];
  current = undefined;
  assert.deepEqual(touched, [], "Prisma foi acessado em teste de validação");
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

const DRAFT = "00000000-0000-4000-8000-00000000d003";
const LOT = "00000000-0000-4000-8000-00000000e003";
const scope = "environment=demo&baseCnpj=00123456";
const totals = [
  { pa: "2027-01", metric: "DEBITO_APURADO", amount: "2193.35", rows: 4 },
  { pa: "2027-02", metric: "DEBITO_APURADO", amount: "0.00", rows: 1 },
];
const body = (overrides = {}) => ({
  environment: "demo", baseCnpj: "00123456", idempotencyKey: "confirmacao-sintetica-1", stagingSha256: sha("staging"),
  baseVersion: null, mode: "SUBSTITUI", controls: { rows: 5, totals },
  coverage: { competencias: ["2027-01", "2027-02"], branches: "TODAS" }, ...overrides,
});
const promote = (payload, id = DRAFT) => inject({ method: "POST", url: `/internal/v1/sap-drafts/${id}/promote`, payload });

function assertInvalid(response) {
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().code, "INVALID");
  assert.match(response.json().correlationId, /^[A-Za-z0-9._:-]{1,64}$/);
}

describe("POST /internal/v1/sap-drafts/:id/promote (contrato)", () => {
  test("exige token, sem tocar no banco", async () => {
    for (const [method, url, payload] of [
      ["POST", `/internal/v1/sap-drafts/${DRAFT}/promote`, body()],
      ["GET", `/internal/v1/sap-lots?${scope}&layoutVersion=sap-sint-1`],
      ["GET", `/internal/v1/sap-lots/${LOT}?${scope}`],
      ["GET", `/internal/v1/sap-lots/${LOT}/facts?${scope}`],
    ]) {
      current = untouchablePrisma();
      const app = server(current.prisma);
      try {
        const response = await app.inject({ method, url, payload });
        assert.equal(response.statusCode, 401, `${method} ${url}`);
      } finally {
        await app.close();
      }
    }
  });

  test("corpo fora do contrato é 400 INVALID antes de qualquer leitura", async () => {
    const { controls, coverage } = body();
    const cases = [
      body({ extra: true }),
      body({ rawRef: "sap/demo/00123456/x.csv" }),
      body({ idempotencyKey: "" }),
      body({ idempotencyKey: "com espaço" }),
      body({ idempotencyKey: "x".repeat(129) }),
      body({ stagingSha256: "A".repeat(64) }),
      body({ baseVersion: 0 }),
      body({ baseVersion: "1" }),
      body({ mode: "MESCLA" }),
      body({ controls: { ...controls, rows: 0 } }),
      body({ controls: { ...controls, rows: "5" } }),
      body({ controls: { ...controls, totals: [] } }),
      body({ controls: { ...controls, totals: [{ ...totals[0], amount: "2193.3" }] } }),
      body({ controls: { ...controls, totals: [{ ...totals[0], amount: "-1.00" }] } }),
      body({ controls: { ...controls, totals: [{ ...totals[0], amount: 2193.35 }] } }),
      body({ controls: { ...controls, totals: [{ ...totals[0], extra: 1 }] } }),
      body({ controls: { ...controls, totals: [totals[0], totals[0]] } }),
      body({ controls: { ...controls, totals: [{ ...totals[0], pa: "2027-13" }] } }),
      body({ coverage: { ...coverage, competencias: [] } }),
      body({ coverage: { ...coverage, competencias: ["2027-01", "2027-01"] } }),
      body({ coverage: { ...coverage, competencias: Array.from({ length: 25 }, (_, i) =>
        `20${27 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`) } }),
      body({ coverage: { ...coverage, branches: "ALGUMAS" } }),
      body({ coverage: { ...coverage, verified: true } }),
      body({ environment: "sandbox" }),
    ];
    for (const payload of cases) assertInvalid(await promote(payload));
    for (const key of ["environment", "baseCnpj", "idempotencyKey", "stagingSha256", "baseVersion", "mode", "controls",
      "coverage"]) {
      const { [key]: _removed, ...rest } = body();
      assertInvalid(await promote(rest));
    }
    assertInvalid(await promote(body(), "nao-uuid"));
  });

  test("a chave de idempotência inválida nunca é ecoada", async () => {
    const response = await promote(body({ idempotencyKey: "segredo com espaço" }));
    assertInvalid(response);
    assert.equal(response.body.includes("segredo"), false);
  });

  test("consultas de lotes validam escopo, layout e paginação", async () => {
    for (const url of [
      `/internal/v1/sap-lots?${scope}`,
      `/internal/v1/sap-lots?environment=demo&layoutVersion=sap-sint-1`,
      `/internal/v1/sap-lots?${scope}&layoutVersion=sap-sint-1&limit=0`,
      `/internal/v1/sap-lots?${scope}&layoutVersion=sap-sint-1&pa=2027-13`,
      `/internal/v1/sap-lots/nao-uuid?${scope}`,
      `/internal/v1/sap-lots/${LOT}?environment=demo`,
      `/internal/v1/sap-lots/${LOT}/facts?${scope}&limit=501`,
    ]) {
      assertInvalid(await inject({ method: "GET", url }));
    }
  });
});

describe("funções puras da promoção", () => {
  test("pedido canônico: ordem de totais/competências não muda o hash; qualquer campo relevante muda", () => {
    const reference = promotionRequestHash(DRAFT, body());
    assert.match(reference, /^[0-9a-f]{64}$/);
    assert.equal(promotionRequestHash(DRAFT, body({
      idempotencyKey: "outra", controls: { rows: 5, totals: [...totals].reverse() },
      coverage: { competencias: ["2027-02", "2027-01"], branches: "TODAS" },
    })), reference, "a chave e a ordem não entram no pedido");
    for (const changed of [
      body({ baseVersion: 1 }), body({ mode: "COMPLEMENTA" }), body({ stagingSha256: sha("outro") }),
      body({ coverage: { competencias: ["2027-01", "2027-02"], branches: "PARCIAIS" } }),
      body({ controls: { rows: 5, totals: [totals[0], { ...totals[1], amount: "0.01" }] } }),
    ]) {
      assert.notEqual(promotionRequestHash(DRAFT, changed), reference);
    }
    assert.notEqual(promotionRequestHash(LOT, body()), reference, "outro rascunho = outro pedido");
  });

  test("controles: conjunto exato de totais do rascunho, linhas = aptas, valor com duas casas", () => {
    const draftTotals = [
      { pa: "2027-02", metric: "DEBITO_APURADO", amount: "0.00", rows: 1 },
      { pa: "2027-01", metric: "DEBITO_APURADO", amount: "2193.35", rows: 4 },
    ];
    assert.equal(controlsMatch({ rows: 5, totals }, 5, draftTotals), true);
    assert.equal(controlsMatch({ rows: 4, totals }, 5, draftTotals), false);
    assert.equal(controlsMatch({ rows: 5, totals }, null, draftTotals), false);
    assert.equal(controlsMatch({ rows: 5, totals }, 5, null), false);
    assert.equal(controlsMatch({ rows: 5, totals: [totals[0]] }, 5, draftTotals), false);
    assert.equal(controlsMatch({ rows: 5, totals: [totals[0], { ...totals[1], amount: "0.01" }] }, 5, draftTotals), false);
    assert.equal(controlsMatch({ rows: 5, totals: [totals[0], { ...totals[1], rows: 2 }] }, 5, draftTotals), false);
    assert.equal(controlsMatch({ rows: 5, totals: [totals[0], { ...totals[1], metric: "DEBITO_SALDO" }] }, 5, draftTotals),
      false);
  });

  test("cadeia efetiva: do lote mais novo que cobre o PA até o primeiro SUBSTITUI, inclusive", () => {
    const lots = [
      { id: "v1", version: 1, mode: "SUBSTITUI", competencias: ["2027-01", "2027-02"] },
      { id: "v2", version: 2, mode: "COMPLEMENTA", competencias: ["2027-01"] },
      { id: "v3", version: 3, mode: "SUBSTITUI", competencias: ["2027-02"] },
      { id: "v4", version: 4, mode: "COMPLEMENTA", competencias: ["2027-02"] },
    ];
    assert.deepEqual(effectiveChain(lots, "2027-01").map((lot) => lot.id), ["v2", "v1"]);
    assert.deepEqual(effectiveChain(lots, "2027-02").map((lot) => lot.id), ["v4", "v3"]);
    assert.deepEqual(effectiveChain(lots, "2027-03"), []);
    assert.deepEqual(effectiveChain([...lots].reverse(), "2027-02").map((lot) => lot.id), ["v4", "v3"]);
  });
});
