// SPEC 05K-S2 · contrato de entrada de /rfb-history/supplier-links sem banco: o Prisma stub falha se for tocado.
// Campo desconhecido, tipo trocado, limite fora da faixa, enum hostil e cursor forjado = 400 sem eco e sem SQL.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const MARKER = "MARCADOR-SINTETICO-05K";
const URL = "/internal/v1/rfb-history/supplier-links";
let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(method, payload, headers = AUTH) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  const response = await app.inject({ method, url: URL, headers, payload });
  await app.close();
  return response;
}

const body = (extra = {}) => ({ environment: "demo", baseCnpj: "96000001", ...extra });
const cursor = (parts) => Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");

function assertInvalid(response, label, code = "INVALID") {
  assert.equal(response.statusCode, 400, `${label}: ${response.body}`);
  assert.equal(response.json().code, code, label);
  assert.ok(!response.body.includes(MARKER), `${label}: eco do valor recebido`);
}

describe("05K-S2 · supplier-links · validação", () => {
  test("sem token de serviço = 401; GET não existe", async () => {
    assert.equal((await call("POST", body(), {})).statusCode, 401);
    assert.equal((await call("GET", undefined)).statusCode, 404);
  });

  test("campo desconhecido, ausente ou de tipo trocado = 400 sem eco", async () => {
    for (const [label, payload] of [
      ["campo desconhecido", body({ feed: MARKER })],
      ["pa não existe nesta rota", body({ pa: "2026-08" })],
      ["sem ambiente", { baseCnpj: "96000001" }],
      ["sem raiz", { environment: "demo" }],
      ["ambiente hostil", body({ environment: `demo'; DROP TABLE x; --${MARKER}` })],
      ["raiz hostil", body({ baseCnpj: `9600${MARKER}` })],
      ["limite zero", body({ limit: 0 })],
      ["limite acima", body({ limit: 1001 })],
      ["limite texto", body({ limit: "10" })],
      ["corte inválido", body({ corteConhecimento: MARKER })],
      ["cursor fora do alfabeto", body({ cursor: `${MARKER}==` })],
    ]) assertInvalid(await call("POST", payload), label);
  });

  test("cursor forjado (versão, forma ou tipo) = 400 CURSOR_INVALIDO sem tocar no banco", async () => {
    for (const [label, value] of [
      ["versão", cursor([2, "SINT"])],
      ["forma", cursor([1])],
      ["tipo", cursor([1, 42])],
      ["vazio", cursor([1, ""])],
      ["não json", Buffer.from(MARKER).toString("base64url")],
    ]) assertInvalid(await call("POST", body({ cursor: value })), label, "CURSOR_INVALIDO");
  });
});
