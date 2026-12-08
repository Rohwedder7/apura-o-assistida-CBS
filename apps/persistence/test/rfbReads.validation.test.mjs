// SPEC 02E · contrato de entrada das leituras RFB sem banco: o Prisma stub falha se for tocado. Somente dados sintéticos.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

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
    ]) {
      const response = await get(url);
      assert.equal(response.statusCode, 400, url);
      assert.ok(!response.body.includes(MARKER), url);
    }
  });
});
