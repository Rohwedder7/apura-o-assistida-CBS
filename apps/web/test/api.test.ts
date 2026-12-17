import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { z } from "zod";
import { api, ApiError, setUnauthorizedHandler } from "../src/lib/api.ts";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; setUnauthorizedHandler(() => {}); });
const respond = (status: number, body: unknown) => {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
};
const failure = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { assert.ok(error instanceof ApiError); return error; }
  assert.fail("esperava ApiError");
};

test("lê o envelope v1 com code, correlationId e retryable", async () => {
  respond(503, { code: "SERVICE_UNAVAILABLE", message: "Serviço indisponível.", correlationId: "corr-1", retryable: true });
  const error = await failure(api("GET", "/v1/cobertura", z.object({})));
  assert.equal(error.status, 503);
  assert.equal(error.message, "Serviço indisponível.");
  assert.equal(error.code, "SERVICE_UNAVAILABLE");
  assert.equal(error.correlationId, "corr-1");
  assert.equal(error.retryable, true);
});

test("mantém o formato legado {detail, fields}", async () => {
  respond(422, { detail: "CNPJ inválido", fields: { cnpj: "CNPJ inválido" } });
  const error = await failure(api("POST", "/companies", z.object({}), {}));
  assert.equal(error.message, "CNPJ inválido");
  assert.deepEqual(error.fields, { cnpj: "CNPJ inválido" });
  assert.equal(error.code, undefined);
});

test("resposta fora do schema vira erro tratável", async () => {
  respond(200, { inesperado: true });
  const error = await failure(api("GET", "/demo/dashboard", z.object({ ambiente: z.literal("demo") })));
  assert.equal(error.message, "Resposta inesperada do servidor.");
});

test("falha de rede é status 0 e 401 avisa a sessão", async () => {
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  assert.equal((await failure(api("GET", "/companies", z.array(z.object({}))))).status, 0);
  let called = 0;
  setUnauthorizedHandler(() => { called += 1; });
  respond(401, { detail: "Sessão ausente ou expirada" });
  await failure(api("GET", "/companies", z.array(z.object({}))));
  respond(401, { detail: "E-mail ou senha incorretos" });
  await failure(api("POST", "/auth/login", z.object({}), {}));
  assert.equal(called, 1);
});

test("05J: download devolve o arquivo e o nome seguro; erro segue o envelope v1", async () => {
  const { download } = await import("../src/lib/api.ts");
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "/api/v1/relatorios/exportacao?formato=csv");
    return new Response(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x3b, 0x62, 0x0d, 0x0a]), { status: 200, headers: { "Content-Disposition": 'attachment; filename="relatorio-creditos-2026-08.csv"' } });
  };
  const ok = await download("/v1/relatorios/exportacao?formato=csv", "relatorio.csv");
  assert.equal(ok.filename, "relatorio-creditos-2026-08.csv");
  assert.deepEqual([...new Uint8Array(await ok.blob.arrayBuffer())].slice(0, 3), [0xef, 0xbb, 0xbf], "BOM preservado");
  globalThis.fetch = async () => new Response("x", { status: 200, headers: { "Content-Disposition": 'attachment; filename="../x y.csv"' } });
  assert.equal((await download("/v1/x", "relatorio.csv")).filename, "relatorio.csv");
  respond(403, { code: "EXPORTACAO_BLOQUEADA_ATE_06A", message: "Exportação bloqueada.", correlationId: "corr-2", retryable: false });
  const error = await failure(download("/v1/relatorios/exportacao", "r.csv"));
  assert.equal(error.code, "EXPORTACAO_BLOQUEADA_ATE_06A");
  assert.equal(error.correlationId, "corr-2");
});
