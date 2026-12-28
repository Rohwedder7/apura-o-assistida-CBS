// SPEC 02E · contrato de entrada das leituras RFB sem banco: o Prisma stub falha se for tocado. Somente dados sintéticos.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, queuedPrisma, server, untouchablePrisma } from "./helpers.mjs";

const LOT = "00000000-0000-4000-8000-0000000000ee";
const MARKER = "MARCADOR-SINTETICO-02E";
let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function get(url, headers = AUTH) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  const response = await app.inject({ method: "GET", url, headers });
  await app.close();
  return response;
}

const scope = "environment=demo&baseCnpj=99900001";
const routes = [
  `/internal/v1/syncs?${scope}`,
  `/internal/v1/source-batches/${LOT}/facts?${scope}`,
  `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-11`,
];

describe("02E · leituras RFB · validação", () => {
  test("sem token de serviço = 401", async () => {
    for (const url of routes) {
      const response = await get(url, {});
      assert.equal(response.statusCode, 401, url);
    }
  });

  test("escopo ausente ou malformado = 400 sem eco", async () => {
    for (const url of routes) {
      const [path, query] = url.split("?");
      const rest = query.split("&").filter((part) => !part.startsWith("environment=") && !part.startsWith("baseCnpj="));
      for (const bad of [
        rest.join("&"), [`environment=demo`, ...rest].join("&"), [`baseCnpj=99900001`, ...rest].join("&"),
        [`environment=${MARKER}`, `baseCnpj=99900001`, ...rest].join("&"),
        [`environment=demo`, `baseCnpj=${MARKER}`, ...rest].join("&"),
        [`environment=demo`, `baseCnpj=9990000`, ...rest].join("&"),
      ]) {
        const response = await get(`${path}?${bad}`);
        assert.equal(response.statusCode, 400, `${path}?${bad}`);
        assert.ok(!response.body.includes(MARKER));
      }
    }
  });

  test("feed, PA, limite e cursor malformados = 400", async () => {
    for (const url of [
      `/internal/v1/syncs?${scope}&feed=${MARKER}`,
      `/internal/v1/syncs?${scope}&limit=0`, `/internal/v1/syncs?${scope}&limit=101`,
      `/internal/v1/syncs?${scope}&after=${MARKER}`,
      `/internal/v1/source-batches/${MARKER}/facts?${scope}`,
      `/internal/v1/source-batches/${LOT}/facts?${scope}&limit=0`,
      `/internal/v1/source-batches/${LOT}/facts?${scope}&limit=501`,
      `/internal/v1/source-batches/${LOT}/facts?${scope}&afterOrdinal=-1`,
      `/internal/v1/rfb-facts?${scope}&pa=2026-11`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS`,
      `/internal/v1/rfb-facts?${scope}&feed=SAP&pa=2026-11`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-13`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=26-11`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-11&limit=501`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-11&after=${MARKER}`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-11&cutoff=${MARKER}`,
      `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-11&cutoff=2026-12-01`,
    ]) {
      const response = await get(url);
      assert.equal(response.statusCode, 400, url);
      assert.ok(!response.body.includes(MARKER), url);
    }
  });
});

// SPEC 04A-2b.1 · corte opcional: com corte, a página e o cursor só veem o que já era conhecido; sem corte, a consulta
// é a de sempre. O filtro real fica provado em rfbReads.db.test.mjs.
describe("04A-2b.1 · rfb-facts com corte", () => {
  const CUTOFF = "2026-12-01T12:00:00.123Z";
  const facts = `/internal/v1/rfb-facts?${scope}&feed=DEBITOS&pa=2026-11`;
  const ask = async (url, ...responses) => {
    const { prisma, issued } = queuedPrisma(...responses);
    const app = server(prisma);
    try {
      return { response: await app.inject({ method: "GET", url, headers: AUTH }), issued };
    } finally {
      await app.close();
    }
  };

  test("sem cutoff a consulta não filtra knownAt", async () => {
    const { response, issued } = await ask(facts, []);
    assert.deepEqual(response.json(), { facts: [], nextAfter: null });
    assert.equal(issued.length, 1);
    assert.ok(!issued[0].sql.includes(`f."knownAt" <=`));
  });

  test("com cutoff a página e o cursor filtram knownAt no mesmo corte", async () => {
    const { response, issued } = await ask(`${facts}&cutoff=${CUTOFF}&after=${LOT}`, [{ id: LOT }], []);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(issued.length, 2);
    for (const { sql, values } of issued) {
      assert.ok(sql.includes(`f."knownAt" <= `) && values.includes(CUTOFF), sql);
    }
  });

  test("cursor de versão posterior ao corte = 404 CURSOR_NOT_FOUND", async () => {
    const { response, issued } = await ask(`${facts}&cutoff=${CUTOFF}&after=${LOT}`, []);
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().code, "CURSOR_NOT_FOUND");
    assert.equal(issued.length, 1);
  });
});
