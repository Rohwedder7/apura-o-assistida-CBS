// SPEC 04E-S1/S2 · contrato de entrada de /rfb-history/aggregate e /rows sem banco: o Prisma stub falha se for tocado.
// Valor hostil em enum, campo desconhecido, cursor forjado e filtro incoerente = 400 sem eco e sem SQL.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const MARKER = "MARCADOR-SINTETICO-04E";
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

const AGG = "/internal/v1/rfb-history/aggregate";
const ROWS = "/internal/v1/rfb-history/rows";
const scope = { environment: "demo", baseCnpj: "96000001", feed: "DEBITOS", pa: "2026-06" };
const agg = (extra = {}) => ({ ...scope, conflito: "EXCLUIR_DOCUMENTO", medidas: ["DEBITO_APURADO"], ...extra });
const rows = (extra = {}) => ({ ...scope, conflito: "MARCAR", ...extra });
const cursor = (parts) => Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");

function assertInvalid(response, label, code = "INVALID") {
  assert.equal(response.statusCode, 400, `${label}: ${response.body}`);
  assert.equal(response.json().code, code, label);
  assert.ok(!response.body.includes(MARKER), `${label}: eco do valor recebido`);
  assert.ok(!response.body.includes("DROP"), `${label}: eco do valor recebido`);
}

describe("04E-S1/S2 · agregação e lista tipadas · validação", () => {
  test("sem token de serviço = 401; GET não existe (POST só pelo corpo)", async () => {
    assert.equal((await call("POST", AGG, agg(), {})).statusCode, 401);
    assert.equal((await call("POST", ROWS, rows(), {})).statusCode, 401);
    assert.equal((await call("GET", `${AGG}?environment=demo`)).statusCode, 404);
    assert.equal((await call("GET", `${ROWS}?environment=demo`)).statusCode, 404);
  });

  test("campo desconhecido no topo, nos filtros ou no valor = 400", async () => {
    for (const [label, url, body] of [
      ["topo agg", AGG, agg({ sql: MARKER })],
      ["topo rows", ROWS, rows({ where: MARKER })],
      ["filtros", AGG, agg({ filtros: { [MARKER]: 1 } })],
      ["valor", ROWS, rows({ filtros: { valor: { medida: "DEBITO_APURADO", min: "1.00", extra: MARKER } } })],
      ["sem conflito", AGG, { ...scope, medidas: ["DEBITO_APURADO"] }],
      ["sem medidas", AGG, { ...scope, conflito: "EXCLUIR_DOCUMENTO" }],
      ["medidas vazias", AGG, agg({ medidas: [] })],
      ["medida repetida", AGG, agg({ medidas: ["DEBITO_APURADO", "DEBITO_APURADO"] })],
      ["tipo trocado", ROWS, rows({ limit: "10" })],
    ]) assertInvalid(await call("POST", url, body), label);
  });

  test("valores hostis em enums e filtros não viram SQL", async () => {
    const hostile = `x"; DROP TABLE "RfbDebitoVersao"; --${MARKER}`;
    for (const [label, url, body] of [
      ["ambiente", AGG, agg({ environment: hostile })],
      ["raiz", AGG, agg({ baseCnpj: hostile })],
      ["feed", AGG, agg({ feed: hostile })],
      ["pa", AGG, agg({ pa: hostile })],
      ["medida", AGG, agg({ medidas: [hostile] })],
      ["medida com aspas", AGG, agg({ medidas: ['apurado"'] })],
      ["coluna em vez de medida", AGG, agg({ medidas: ["apurado"] })],
      ["dimensão", AGG, agg({ dimensao: hostile })],
      ["conflito", AGG, agg({ conflito: "MARCAR" })],
      ["conflito rows", ROWS, rows({ conflito: hostile })],
      ["ordenar", ROWS, rows({ ordenar: hostile })],
      ["ordenar coluna crua", ROWS, rows({ ordenar: "saldoDevedor" })],
      ["direção", ROWS, rows({ direcao: hostile })],
      ["origem", ROWS, rows({ filtros: { origem: [999] } })],
      ["documento", ROWS, rows({ filtros: { documento: [hostile] } })],
      ["chave", ROWS, rows({ filtros: { chave: hostile } })],
      ["emissão", ROWS, rows({ filtros: { emissaoDe: hostile } })],
      ["valor medida", ROWS, rows({ filtros: { valor: { medida: hostile, min: "1" } } })],
      ["valor min", ROWS, rows({ filtros: { valor: { medida: "DEBITO_APURADO", min: hostile } } })],
      ["corte", AGG, agg({ corteConhecimento: hostile })],
      ["limite 0", ROWS, rows({ limit: 0 })],
      ["limite acima", ROWS, rows({ limit: 1001 })],
      ["cursor fora do alfabeto", ROWS, rows({ cursor: `${MARKER}==` })],
    ]) assertInvalid(await call("POST", url, body), label);
  });

  test("medida de outro feed, filtro incoerente e ordenação de outro feed = 400 antes do banco", async () => {
    for (const [label, url, body] of [
      ["medida de crédito em débitos", AGG, agg({ medidas: ["CREDITO_APURADO"] })],
      ["ordenação de crédito em débitos", ROWS, rows({ ordenar: "CREDITO_SALDO" })],
      ["valor de crédito em débitos", ROWS, rows({ filtros: { valor: { medida: "CREDITO_SALDO", min: "1" } } })],
      ["valor sem limite", ROWS, rows({ filtros: { valor: { medida: "DEBITO_APURADO" } } })],
      ["mín > máx", AGG, agg({ filtros: { valor: { medida: "DEBITO_APURADO", min: "10.00", max: "9.99" } } })],
      ["emissão de >= antes de", AGG, agg({ filtros: { emissaoDe: "2026-06-02T03:00:00Z", emissaoAntesDe: "2026-06-02T03:00:00Z" } })],
      ["atualização invertida", ROWS, rows({ filtros: { atualizacaoDe: "2026-07-01T00:00:00Z", atualizacaoAntesDe: "2026-06-01T00:00:00Z" } })],
    ]) assertInvalid(await call("POST", url, body), label);
  });

  test("cursor forjado (outra ordenação, valor fora do tipo, forma inválida) = 400 CURSOR_INVALIDO sem SQL", async () => {
    for (const [label, body] of [
      ["não é JSON", rows({ cursor: "bm9wZQ" })],
      ["outra ordenação", rows({ ordenar: "chave", cursor: cursor([1, "itemKey", "asc", false, "a", "a"]) })],
      ["outra direção", rows({ cursor: cursor([1, "itemKey", "desc", false, "a", "a"]) })],
      ["valor numérico com SQL", rows({ ordenar: "DEBITO_APURADO", cursor: cursor([1, "DEBITO_APURADO", "asc", false, `1; ${MARKER}`, "a"]) })],
      ["instante fora do formato", rows({ ordenar: "emissao", cursor: cursor([1, "emissao", "asc", false, "ontem", "a"]) })],
      ["nulo com valor", rows({ cursor: cursor([1, "itemKey", "asc", true, "a", "a"]) })],
      ["versão desconhecida", rows({ cursor: cursor([2, "itemKey", "asc", false, "a", "a"]) })],
      ["itemKey longo", rows({ cursor: cursor([1, "itemKey", "asc", false, "a", "k".repeat(129)]) })],
    ]) assertInvalid(await call("POST", ROWS, body), label, "CURSOR_INVALIDO");
  });
});
