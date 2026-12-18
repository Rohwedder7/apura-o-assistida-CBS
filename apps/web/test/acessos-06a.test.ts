// SPEC 06A · acesso por empresa na interface: helpers puros, contrato do usuário e textos. Dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatRaiz, planoDeAcesso } from "../src/lib/acessos.ts";
import { acessosSchema, userSchema } from "../src/lib/api.ts";
import { can, CAPABILITY_LABEL, NO_COMPANY_TITLE, semEmpresaLiberada } from "../src/lib/permissions.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("formatRaiz formata 8 caracteres e devolve o resto sem mexer", () => {
  assert.equal(formatRaiz("11222333"), "11.222.333");
  assert.equal(formatRaiz("12ABC345"), "12.ABC.345");
  assert.equal(formatRaiz("123"), "123");
});

test("planoDeAcesso envia só o que mudou, em ordem por raiz", () => {
  const inicial = { "22333444": "LEITURA", "11222333": "SEM", "33444555": "OPERACAO" } as const;
  assert.deepEqual(planoDeAcesso({ ...inicial }, { ...inicial }), []);
  assert.deepEqual(planoDeAcesso({ ...inicial }, { "22333444": "SEM", "11222333": "OPERACAO", "33444555": "OPERACAO" }), [
    { baseCnpj: "11222333", papel: "OPERACAO" }, { baseCnpj: "22333444", papel: "SEM" },
  ]);
});

test("userSchema aceita acessos e assume lista vazia quando ausentes", () => {
  const base = { id: "u1", email: "op@exemplo.test", name: "Operadora", role: "OPERADOR", active: true };
  assert.deepEqual(userSchema.parse(base).acessos, []);
  const comAcesso = userSchema.parse({ ...base, acessos: [{ baseCnpj: "11222333", papel: "LEITURA" }] });
  assert.equal(comAcesso.acessos[0].papel, "LEITURA");
  assert.throws(() => userSchema.parse({ ...base, acessos: [{ baseCnpj: "11222333000100", papel: "LEITURA" }] }));
  assert.throws(() => userSchema.parse({ ...base, acessos: [{ baseCnpj: "11222333", papel: "ADMIN" }] }));
  assert.equal(semEmpresaLiberada(userSchema.parse(base)), true);
  assert.equal(semEmpresaLiberada(comAcesso), false);
});

test("acessosSchema lê a lista de raízes e vínculos", () => {
  const data = acessosSchema.parse({
    empresas: [{ baseCnpj: "11222333", razoes: ["Sintética A"] }],
    vinculos: [{ userId: "u1", baseCnpj: "11222333", papel: "OPERACAO", concedidoEm: "2026-12-18T12:00:00Z" }],
  });
  assert.equal(data.vinculos[0].papel, "OPERACAO");
});

test("access.manage é só ADMIN e o título do estado sem empresa é o combinado", () => {
  assert.equal(can("ADMIN", "access.manage"), true);
  assert.equal(can("OPERADOR", "access.manage"), false);
  assert.equal(CAPABILITY_LABEL["access.manage"], "Gerenciar o acesso dos usuários às empresas");
  assert.equal(NO_COMPANY_TITLE, "Nenhuma empresa liberada. Peça acesso a um administrador.");
});

test("telas: coluna Empresas, diálogo nativo e estado sem empresa nas três áreas fiscais", () => {
  const users = read("../src/pages/settings/users.tsx");
  assert.match(users, /Empresas<\/TableHead>/);
  assert.match(users, /Gerenciar acesso/);
  const dialog = read("../src/pages/settings/access-dialog.tsx");
  assert.match(dialog, /Modal/);
  for (const label of ["Sem acesso", "Leitura", "Operação"]) assert.ok(dialog.includes(`label: "${label}"`), label);
  for (const page of ["../src/pages/reports/index.tsx", "../src/pages/receita/index.tsx", "../src/pages/reconciliations/index.tsx"]) {
    assert.match(read(page), /NoCompanyState/, page);
  }
  assert.doesNotMatch(read("../src/pages/reports/export-menu.tsx"), /EXPORTACAO_BLOQUEADA_ATE_06A/);
});
