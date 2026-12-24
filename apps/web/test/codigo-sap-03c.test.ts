// SPEC 03C · F2: código SAP por empresa na tela Empresas. Dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { companySchema } from "../src/lib/api.ts";
import { aplicarCodigoSap, codigoSapValido, motivoSomenteLeitura, normalizarCodigoSap, salvarCodigoSap } from "../src/lib/codigo-sap.ts";
import { can } from "../src/lib/permissions.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const empresa = (id: string, cnpj: string, sapCode: string | null = null) =>
  ({ id, cnpj, legalName: "Sintética", createdAt: "2026-12-24T00:00:00Z", activeKeys: 0, sapCode });

test("normaliza maiúsculas e preserva zeros como texto; só aceita 4 letras ASCII ou números", () => {
  assert.equal(normalizarCodigoSap(" 0a1b "), "0A1B");
  assert.equal(normalizarCodigoSap("0001"), "0001");
  for (const valor of ["0001", "0a1b", " AB12 "]) assert.equal(codigoSapValido(valor), true, valor);
  for (const valor of ["", "001", "00001", "00-1", "ßab", "١٢٣٤"]) assert.equal(codigoSapValido(valor), false, valor);
});

test("o código volta como texto, por empresa, e ausência é null", () => {
  assert.equal(companySchema.parse(empresa("a", "11222333000100", "0001")).sapCode, "0001");
  assert.equal(companySchema.parse(empresa("a", "11222333000100")).sapCode, null);
  assert.throws(() => companySchema.parse({ ...empresa("a", "11222333000100"), sapCode: 1 }));
});

test("salvar usa PUT na mesma origem com o código em texto e aplica a todos os CNPJs da raiz", async () => {
  let chamada: [string, RequestInit] | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    chamada = [url, init];
    return new Response(JSON.stringify({ baseCnpj: "11222333", sapCode: "0001" }));
  }) as typeof fetch;
  const salvo = await salvarCodigoSap("id-a", "0001");
  assert.equal(chamada![0], "/api/companies/id-a/sap-code");
  assert.equal(chamada![1].method, "PUT");
  assert.equal(chamada![1].body, '{"code":"0001"}');
  const lista = aplicarCodigoSap([empresa("a", "11222333000100"), empresa("f", "11222333000200"), empresa("b", "22333444000100", "0002")], salvo);
  assert.deepEqual(lista.map((item) => item.sapCode), ["0001", "0001", "0002"]);
});

test("somente leitura tem motivo: OPERADOR e ADMIN com vínculo de Leitura", () => {
  assert.equal(can("OPERADOR", "companies.sapCode"), false);
  const leitura = [{ baseCnpj: "11222333", papel: "LEITURA" as const }];
  const operacao = [{ baseCnpj: "11222333", papel: "OPERACAO" as const }];
  assert.match(motivoSomenteLeitura({ role: "OPERADOR", acessos: operacao }, "11222333000100")!, /administradores/);
  assert.match(motivoSomenteLeitura({ role: "ADMIN", acessos: leitura }, "11222333000200")!, /somente leitura/i);
  assert.equal(motivoSomenteLeitura({ role: "ADMIN", acessos: operacao }, "11222333000100"), undefined);
  // Empresa recém-criada: a sessão da tela ainda não tem o vínculo; o servidor decide.
  assert.equal(motivoSomenteLeitura({ role: "ADMIN", acessos: [] }, "11222333000100"), undefined);
});

test("a tela diz que vale para matriz e filiais e usa os componentes existentes", () => {
  const page = readFileSync(new URL("../src/pages/settings/companies.tsx", import.meta.url), "utf8");
  assert.match(page, /matriz e (todas )?as filiais/i);
  for (const usado of ["Modal", "Field", "motivoSomenteLeitura"]) assert.ok(page.includes(usado), usado);
  assert.doesNotMatch(page, /#[0-9a-fA-F]{6}\b/);
});
