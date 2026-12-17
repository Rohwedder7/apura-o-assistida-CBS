// SPEC 06F-2 · contrato de entrada das escritas da configuração da Receita, sem banco. Somente dados sintéticos.
// Caminho ou host fora do padrão é recusado ANTES de qualquer acesso ao Prisma (nem lock, nem leitura).
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const USER = "00000000-0000-4000-8000-0000000000b1";
let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(method, url, payload) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  const response = await app.inject({ method, url: `/internal/v1/rfb-config${url}`, headers: AUTH, payload });
  await app.close();
  return response;
}

const paths = (overrides = {}) => ({
  expectedVersion: 1, environment: "producao", apiPath: "/apuracao-cbs/v2", tokenPath: "/token", actorUserId: USER,
  ...overrides,
});
const host = (overrides = {}) => ({
  expectedVersion: 1, environment: "homologacao", host: "objetos.sintetico.example", actorUserId: USER, ...overrides,
});

const MALICIOUS = [
  "//evil.example/token", "@evil.example/token", "https://evil.example/token", "https://api.receitafederal.gov.br/token",
  "/../token", "/a/../token", "/%2f/token", "/x%2Ftoken", "\\token", "/x\\token", "/token\r\nHost: evil", "/token\n",
  "/token?x=1", "/token#x", "/Token", " /token", "/a/b/c/d/token", "", "token", "/", "/ｔoken",
];

describe("POST /internal/v1/rfb-config/paths", () => {
  for (const bad of MALICIOUS) {
    test(`token ${JSON.stringify(bad).slice(0, 30)} = 422 PATH_INVALID`, async () => {
      const response = await call("POST", "/paths", paths({ tokenPath: bad }));
      assert.equal(response.statusCode, 422, response.body);
      assert.equal(response.json().code, "PATH_INVALID");
      assert.ok(!response.body.includes("evil"), "nunca ecoa o valor");
    });
  }
  for (const [environment, apiPath] of [["producao", "/prr-apuracao-cbs/v2"], ["homologacao", "/apuracao-cbs/v2"],
    ["producao", "//evil.example/apuracao-cbs/v2"], ["producao", "/apuracao-cbs/v2/../x"], ["producao", "/apuracao-cbs/v2%2f"],
    ["producao", "/apuracao-cbs/v2?x"], ["producao", "/apuracao-cbs/v2#x"], ["producao", "/apuracao-cbs/v0"],
    ["producao", "/apuracao-cbs/v100"], ["producao", "/apuracao-cbs/v2\r\n"]]) {
    test(`api ${environment} ${JSON.stringify(apiPath).slice(0, 30)} = 422`, async () => {
      const response = await call("POST", "/paths", paths({ environment, apiPath }));
      assert.equal(response.statusCode, 422, response.body);
    });
  }
  for (const [name, body] of [["demo", paths({ environment: "demo" })], ["campo extra", { ...paths(), url: "x" }],
    ["sem ator", (({ actorUserId: _ignored, ...rest }) => rest)(paths())], ["versão 0", paths({ expectedVersion: 0 })],
    ["versão texto", paths({ expectedVersion: "1" })]]) {
    test(`corpo fora do contrato (${name}) = 400`, async () => {
      assert.equal((await call("POST", "/paths", body)).statusCode, 400);
    });
  }
});

describe("POST /internal/v1/rfb-config/hosts/*", () => {
  for (const bad of ["10.0.0.7", "objetos.internal", "objetos.local", "x.localhost", "x.invalid",
    "api.receitafederal.gov.br", "*.sintetico.example", "Objetos.Example", "objetos.example:443", "sem-ponto",
    "https://objetos.example", ""]) {
    test(`autorizar ${JSON.stringify(bad)} = 422 HOST_NOT_OBSERVED`, async () => {
      const response = await call("POST", "/hosts/authorize", host({ host: bad }));
      assert.equal(response.statusCode, 422, response.body);
      assert.equal(response.json().code, "HOST_NOT_OBSERVED");
    });
  }
  test("revogar com campo extra ou ambiente demo = 400", async () => {
    assert.equal((await call("POST", "/hosts/revoke", { ...host(), extra: 1 })).statusCode, 400);
    assert.equal((await call("POST", "/hosts/revoke", host({ environment: "demo" }))).statusCode, 400);
  });
});

describe("GET /internal/v1/rfb-config/{hosts/observed,history}", () => {
  for (const url of ["/hosts/observed", "/hosts/observed?environment=demo", "/history?limit=0", "/history?limit=51",
    "/history?before=0", "/history?before=x"]) {
    test(`${url} = 400`, async () => {
      assert.equal((await call("GET", url)).statusCode, 400);
    });
  }
});
