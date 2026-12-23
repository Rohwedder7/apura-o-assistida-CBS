// SPEC 06H · F1: recusa da exportação simultânea (429 EXPORTACAO_EM_ANDAMENTO) com título próprio e a mensagem do
// servidor; o menu de exportação usa o mesmo helper. Dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { tituloErroExportacao } from "../src/lib/relatorios.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("tituloErroExportacao distingue em andamento, acima do limite e falha genérica", () => {
  assert.equal(tituloErroExportacao("EXPORTACAO_EM_ANDAMENTO"), "Exportação em andamento");
  assert.equal(tituloErroExportacao("EXPORTACAO_ACIMA_DO_LIMITE"), "Recorte acima do limite de exportação");
  assert.equal(tituloErroExportacao("SERVICE_UNAVAILABLE"), "Não foi possível exportar");
  assert.equal(tituloErroExportacao(undefined), "Não foi possível exportar");
});

test("menu de exportação usa o título do helper e mantém a mensagem do servidor", () => {
  const menu = read("../src/pages/reports/export-menu.tsx");
  assert.match(menu, /tituloErroExportacao\(status\.error\.code\)/);
  assert.doesNotMatch(menu, /"Recorte acima do limite de exportação"/);
});
