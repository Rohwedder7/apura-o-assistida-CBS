// SPEC 05L · contrato de entrada de /rfb-history/darf-lines, /versions e /feeds sem banco: o Prisma stub falha se for
// tocado. Campo desconhecido, tipo trocado, intervalo incoerente, limite fora da faixa e cursor forjado = 400 sem eco.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const MARKER = "MARCADOR-SINTETICO-05L";
let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(method, url, payload, headers = AUTH) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  const response = await app.inject({ method, url, headers, payload });
  await app.close();
  return response;
}

function assertInvalid(response, label, code = "INVALID") {
  assert.equal(response.statusCode, 400, `${label}: ${response.body}`);
  assert.equal(response.json().code, code, label);
  assert.ok(!response.body.includes(MARKER), `${label}: eco do valor recebido`);
}

const LINES = "/internal/v1/rfb-history/darf-lines";
const VERSIONS = "/internal/v1/rfb-history/versions";
const FEEDS = "/internal/v1/rfb-history/feeds";
const lines = (extra = {}) => ({ environment: "demo", baseCnpj: "96000001", feed: "PAGAMENTOS", base: "pa", de: "2026-08",
  ate: "2026-08", ...extra });
const versions = (extra = {}) => ({ environment: "demo", baseCnpj: "96000001", feed: "DEBITOS", pa: "2026-08",
  chave: "SINT-05L", ...extra });
const cursor = (parts) => Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");

describe("05L · darf-lines · validação", () => {
  test("sem token = 401; GET não existe", async () => {
    assert.equal((await call("POST", LINES, lines(), {})).statusCode, 401);
    assert.equal((await call("GET", LINES)).statusCode, 404);
  });

  test("campo desconhecido, tipo trocado e intervalo incoerente = 400 sem eco e sem SQL", async () => {
    for (const [label, payload] of [
      ["campo desconhecido", lines({ valor: MARKER })],
      ["feed de documento", lines({ feed: "DEBITOS" })],
      ["sem base", { environment: "demo", baseCnpj: "96000001", feed: "PAGAMENTOS", de: "2026-08", ate: "2026-08" }],
      ["base hostil", lines({ base: `pa;${MARKER}` })],
      ["PA com base de data", lines({ base: "arrecadacao" })],
      ["data com base PA", lines({ de: "2026-08-01", ate: "2026-08-31" })],
      ["data inexistente", lines({ base: "vencimento", de: "2026-02-30", ate: "2026-03-01" })],
      ["de depois de ate", lines({ de: "2026-09", ate: "2026-08" })],
      ["tipo 3", lines({ tipo: 3 })],
      ["tipo texto", lines({ tipo: "1" })],
      ["DARF curto", lines({ numeroDarf: "123" })],
      ["chave hostil", lines({ chave: `x' OR 1=1 --${MARKER}` })],
      ["ordenação desconhecida", lines({ ordenar: "valorHash" })],
      ["tamanho acima", lines({ tamanho: 101 })],
      ["página zero", lines({ pagina: 0 })],
      ["corte inválido", lines({ corteConhecimento: MARKER })],
    ]) assertInvalid(await call("POST", LINES, payload), label);
  });
});

describe("05L · versions · validação", () => {
  test("campo desconhecido, feed financeiro, limite e cursor forjado = 400", async () => {
    for (const [label, payload] of [
      ["campo desconhecido", versions({ valorHash: MARKER })],
      ["feed financeiro", versions({ feed: "PAGAMENTOS" })],
      ["sem chave", { environment: "demo", baseCnpj: "96000001", feed: "DEBITOS", pa: "2026-08" }],
      ["pa fora", versions({ pa: "2026-13" })],
      ["limite acima", versions({ limit: 201 })],
      ["cursor fora do alfabeto", versions({ cursor: `${MARKER}==` })],
    ]) assertInvalid(await call("POST", VERSIONS, payload), label);
    for (const [label, value] of [
      ["versão", cursor([2, "k", "2026-01-01T00:00:00.000000Z", "2026-01-01T00:00:00.000000Z", 1, "00000000-0000-0000-0000-000000000000"])],
      ["instante", cursor([1, "k", MARKER, "2026-01-01T00:00:00.000000Z", 1, "00000000-0000-0000-0000-000000000000"])],
      ["id", cursor([1, "k", "2026-01-01T00:00:00.000000Z", "2026-01-01T00:00:00.000000Z", 1, MARKER])],
      ["forma", cursor([1])],
    ]) assertInvalid(await call("POST", VERSIONS, versions({ cursor: value })), label, "CURSOR_INVALIDO");
  });
});

describe("05L · feeds · validação", () => {
  test("query desconhecida ou ausente = 400; POST não existe", async () => {
    assertInvalid(await call("GET", `${FEEDS}?environment=demo&baseCnpj=96000001&pa=${MARKER}`), "query desconhecida");
    assertInvalid(await call("GET", `${FEEDS}?environment=demo`), "sem raiz");
    assertInvalid(await call("GET", `${FEEDS}?environment=${MARKER}&baseCnpj=96000001`), "ambiente hostil");
    assert.equal((await call("POST", FEEDS, {})).statusCode, 404);
  });
});
