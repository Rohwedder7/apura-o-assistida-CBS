// SPEC 05I · contrato de entrada de rfb-snapshot, /head e rfb-scopes sem banco: o Prisma stub falha se for tocado.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const MARKER = "MARCADOR-SINTETICO-05I";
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
  `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=DEBITOS`,
  `/internal/v1/rfb-snapshot/head?${scope}&pa=2026-08`,
  "/internal/v1/rfb-scopes?environment=demo",
];

describe("05I · leitura da Receita persistida · validação", () => {
  test("sem token de serviço = 401", async () => {
    for (const url of routes) assert.equal((await get(url, {})).statusCode, 401, url);
  });

  test("escopo, feed, PA, limite, cursor e corte malformados = 400 sem eco", async () => {
    for (const url of [
      `/internal/v1/rfb-snapshot?environment=demo&pa=2026-08&feed=DEBITOS`,
      `/internal/v1/rfb-snapshot?baseCnpj=99900001&pa=2026-08&feed=DEBITOS`,
      `/internal/v1/rfb-snapshot?environment=${MARKER}&baseCnpj=99900001&pa=2026-08&feed=DEBITOS`,
      `/internal/v1/rfb-snapshot?environment=demo&baseCnpj=${MARKER}&pa=2026-08&feed=DEBITOS`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=PAGAMENTOS`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=${MARKER}`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-13&feed=DEBITOS`,
      `/internal/v1/rfb-snapshot?${scope}&feed=DEBITOS`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=DEBITOS&limit=0`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=DEBITOS&limit=1001`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=DEBITOS&after=${MARKER}`,
      `/internal/v1/rfb-snapshot?${scope}&pa=2026-08&feed=DEBITOS&corteConhecimento=${MARKER}`,
      `/internal/v1/rfb-snapshot/head?${scope}`,
      `/internal/v1/rfb-snapshot/head?${scope}&pa=${MARKER}`,
      `/internal/v1/rfb-snapshot/head?${scope}&pa=2026-08&corteConhecimento=ontem`,
      `/internal/v1/rfb-snapshot/head?environment=demo&pa=2026-08`,
      "/internal/v1/rfb-scopes",
      `/internal/v1/rfb-scopes?environment=${MARKER}`,
    ]) {
      const response = await get(url);
      assert.equal(response.statusCode, 400, url);
      assert.deepEqual(response.json(), { code: "INVALID" }, url);
      assert.ok(!response.body.includes(MARKER), url);
    }
  });
});
