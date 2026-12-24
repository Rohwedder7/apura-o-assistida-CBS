// SPEC 03C · F1: rota, navegação e download do arquivo modelo da importação SAP. Dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { baixarModeloSap, COLUNAS_MODELO, MODELO_SAP_PATH } from "../src/lib/importacao-sap.ts";
import { PENDING } from "../src/lib/capabilities.ts";
import { navItems, resolveRoute } from "../src/lib/routes.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("/importacoes é página para os dois perfis, com item na navegação e sem a barra da demonstração", () => {
  for (const role of ["ADMIN", "OPERADOR"] as const) {
    assert.deepEqual(resolveRoute("/importacoes", role), { kind: "page", id: "importacoes", title: "Importação SAP", fiscal: false });
    assert.deepEqual(navItems(role).find((item) => item.to === "/importacoes"), { to: "/importacoes", label: "Importação SAP", icon: "importacoes" });
  }
});

test("o modelo é baixado por GET na mesma origem, como binário, com o nome do servidor", async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 255, 128]);
  let chamada: [string, RequestInit] | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    chamada = [url, init];
    return new Response(bytes, { headers: { "Content-Disposition": 'attachment; filename="modelo-importacao-sap-nfe.xlsx"' } });
  }) as typeof fetch;
  const { blob, filename } = await baixarModeloSap();
  assert.equal(chamada![0], "/api/v1/importacoes/modelo");
  assert.equal(chamada![0], `/api${MODELO_SAP_PATH}`);
  assert.equal(chamada![1].method, "GET");
  assert.equal(chamada![1].credentials, "same-origin");
  assert.equal(filename, "modelo-importacao-sap-nfe.xlsx");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("a tela explica as mesmas colunas do arquivo, na mesma ordem", () => {
  const modulo = read("../../api/cbs/sap_modelo.py");
  const nomes = [...modulo.matchAll(/^ {4}Coluna\("([^"]+)"/gm)].map((match) => match[1]);
  assert.equal(nomes.length, 8);
  assert.deepEqual(COLUNAS_MODELO.map((coluna) => coluna.nome), nomes);
});

test("a tela avisa que o envio não existe e que só dados fictícios são permitidos; não simula envio", () => {
  const page = read("../src/pages/imports/index.tsx");
  assert.match(page, /envio do arquivo por esta tela ainda não está disponível/i);
  assert.match(page, /dados fictícios/i);
  assert.match(page, /ErrorState/);
  assert.match(page, /role="status"|tone="success"/);
  assert.doesNotMatch(page, /type="file"|#[0-9a-fA-F]{6}\b/);
  assert.match(PENDING.importacaoSap.text, /envio/i);
  assert.match(PENDING.importacaoSap.text, /modelo/i);
});
