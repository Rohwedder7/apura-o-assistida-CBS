import assert from "node:assert/strict";
import { test } from "node:test";
import { navItems, normalizePath, resolveRoute } from "../src/lib/routes.ts";

test("normaliza barra final e barras repetidas", () => {
  assert.equal(normalizePath("/conciliacoes/"), "/conciliacoes");
  assert.equal(normalizePath("//configuracoes//empresas/"), "/configuracoes/empresas");
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath(""), "/");
});

test("raiz e legados redirecionam (P10)", () => {
  assert.deepEqual(resolveRoute("/", "ADMIN"), { kind: "redirect", to: "/conciliacoes" });
  assert.deepEqual(resolveRoute("/configuracoes", "OPERADOR"), { kind: "redirect", to: "/configuracoes/empresas" });
  assert.deepEqual(resolveRoute("/empresas", "ADMIN"), { kind: "redirect", to: "/configuracoes/empresas" });
  assert.deepEqual(resolveRoute("/usuarios", "ADMIN"), { kind: "redirect", to: "/configuracoes/usuarios" });
  assert.deepEqual(resolveRoute("/login", "ADMIN"), { kind: "redirect", to: "/conciliacoes" });
  assert.deepEqual(resolveRoute("/registro", "OPERADOR"), { kind: "redirect", to: "/conciliacoes" });
});

test("rotas válidas resolvem para página com título", () => {
  const route = resolveRoute("/conciliacoes", "OPERADOR");
  assert.equal(route.kind, "page");
  if (route.kind === "page") { assert.equal(route.id, "conciliacoes"); assert.equal(route.fiscal, true); }
  const settings = resolveRoute("/configuracoes/sistema", "OPERADOR");
  assert.equal(settings.kind === "page" && settings.fiscal, false);
});

test("OPERADOR recebe estado restrito em chaves e usuários (N1)", () => {
  assert.equal(resolveRoute("/configuracoes/chaves", "OPERADOR").kind, "restricted");
  assert.equal(resolveRoute("/configuracoes/usuarios", "OPERADOR").kind, "restricted");
  assert.equal(resolveRoute("/configuracoes/usuarios", "ADMIN").kind, "page");
});

test("rota desconhecida é não encontrada (N9)", () => {
  assert.equal(resolveRoute("/nada", "ADMIN").kind, "not-found");
});

test("navegação esconde o que o perfil não usa (P1, P2)", () => {
  const labels = (role: "ADMIN" | "OPERADOR") => navItems(role).flatMap((item) => [item.label, ...(item.children ?? []).map((child) => child.label)]);
  assert.deepEqual(labels("ADMIN"), ["Conciliações", "Sincronização", "Importação SAP", "Execução sintética", "Relatórios", "Dashboards", "Receita Federal", "Configurações", "Empresas", "Credenciais da Receita", "Conexão com a Receita", "Usuários", "Sistema"]);
  assert.deepEqual(labels("OPERADOR"), ["Conciliações", "Sincronização", "Importação SAP", "Execução sintética", "Relatórios", "Dashboards", "Configurações", "Empresas", "Sistema"]);
});

test("sincronização simulada é rota própria, sem contexto da demonstração, para os dois perfis", () => {
  for (const role of ["ADMIN", "OPERADOR"] as const) {
    const route = resolveRoute("/sincronizacoes", role);
    assert.equal(route.kind, "page");
    if (route.kind === "page") { assert.equal(route.id, "sincronizacoes"); assert.equal(route.fiscal, false); }
  }
});

test("execução sintética é rota própria, sem contexto da demonstração, para os dois perfis", () => {
  for (const role of ["ADMIN", "OPERADOR"] as const) {
    const route = resolveRoute("/execucoes", role);
    assert.equal(route.kind, "page");
    if (route.kind === "page") { assert.equal(route.id, "execucoes"); assert.equal(route.fiscal, false); }
  }
});

test("relatórios (05H) têm faixa de contexto própria, sem a barra da demonstração", () => {
  for (const role of ["ADMIN", "OPERADOR"] as const) {
    const route = resolveRoute("/relatorios", role);
    assert.equal(route.kind, "page");
    if (route.kind === "page") { assert.equal(route.id, "relatorios"); assert.equal(route.fiscal, false); }
  }
});

test("SPEC 06D/06E: /receita só para ADMIN, sem a barra da demonstração; o endereço antigo redireciona", () => {
  const admin = resolveRoute("/receita", "ADMIN");
  assert.equal(admin.kind, "page");
  if (admin.kind === "page") { assert.equal(admin.id, "receita"); assert.equal(admin.fiscal, false); }
  assert.equal(resolveRoute("/receita", "OPERADOR").kind, "restricted");
  assert.deepEqual(resolveRoute("/receita-producao", "ADMIN"), { kind: "redirect", to: "/receita" });
  assert.equal(resolveRoute("/configuracoes/chaves", "OPERADOR").kind, "restricted");
});

test("SPEC 06F-2: /configuracoes/receita é 'Conexão com a Receita', em Configurações, só ADMIN", () => {
  const admin = resolveRoute("/configuracoes/receita", "ADMIN");
  assert.equal(admin.kind, "page");
  if (admin.kind === "page") {
    assert.equal(admin.id, "conexao"); assert.equal(admin.title, "Conexão com a Receita");
    assert.equal(admin.section, "Configurações"); assert.equal(admin.fiscal, false);
  }
  assert.equal(resolveRoute("/configuracoes/receita/", "ADMIN").kind, "page");
  assert.equal(resolveRoute("/configuracoes/receita", "OPERADOR").kind, "restricted");
  const settings = navItems("ADMIN").find((item) => item.children)!.children!;
  assert.deepEqual(settings.find((item) => item.to === "/configuracoes/receita"), { to: "/configuracoes/receita", label: "Conexão com a Receita", icon: "conexao" });
  assert.equal(navItems("OPERADOR").flatMap((item) => item.children ?? []).some((item) => item.to === "/configuracoes/receita"), false);
});
