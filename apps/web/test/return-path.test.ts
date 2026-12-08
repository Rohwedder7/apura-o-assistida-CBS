import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetReturnPath, rememberReturnPath, safeReturnPath, takeReturnPath } from "../src/lib/return-path.ts";
import { PAGES } from "../src/lib/routes.ts";

test("rejeita destino externo, esquema, barra invertida, codificação e controle", () => {
  const hostile: unknown[] = [
    "//evil", "//evil.com/conciliacoes", "https://evil", "/\\evil", "\\\\evil", "\\evil",
    "javascript:alert(1)", "data:text/html,x", "%2f%2f", "/%2f%2fevil", "/conciliacoes%0d%0a",
    "/conciliacoes\r\nSet-Cookie: x", "/conciliacoes\n", "\t/conciliacoes", " /conciliacoes",
    "//conciliacoes", "/conciliacoes?situacao=divergente\r\n",
  ];
  for (const raw of hostile) assert.equal(safeReturnPath(raw), null, JSON.stringify(raw));
});

test("rejeita rota fora da lista e entradas que não são texto", () => {
  const invalid: unknown[] = [
    "/nada", "/login", "/registro", "/", "/api/auth/me", "/assets/x.js", "", null, undefined, 42, {},
    ["/conciliacoes"], `/conciliacoes?${"q=a&".repeat(80)}`,
  ];
  for (const raw of invalid) assert.equal(safeReturnPath(raw), null, JSON.stringify(raw));
});

test("aceita rotas conhecidas e descarta hash, barra final e query fora da lista", () => {
  for (const page of PAGES) assert.equal(safeReturnPath(page.path), page.path);
  assert.equal(safeReturnPath("/relatorios"), "/relatorios");
  assert.equal(safeReturnPath("/conciliacoes/"), "/conciliacoes");
  assert.equal(safeReturnPath("/configuracoes/empresas?empresa=x#h"), "/configuracoes/empresas");
  assert.equal(safeReturnPath("/conciliacoes#frag"), "/conciliacoes");
});

test("conciliações mantém só situação e página válidas (sem busca nem documento)", () => {
  assert.equal(safeReturnPath("/conciliacoes?situacao=divergente&pagina=2&q=1234&doc=ABC"), "/conciliacoes?situacao=divergente&pagina=2");
  assert.equal(safeReturnPath("/conciliacoes?situacao=xxx&pagina=0"), "/conciliacoes");
});

test("o destino guardado é de uso único e não é sobrescrito por valor inválido", () => {
  forgetReturnPath();
  assert.equal(takeReturnPath(), null);
  rememberReturnPath("/relatorios");
  rememberReturnPath("//evil.com");
  rememberReturnPath("/login");
  assert.equal(takeReturnPath(), "/relatorios");
  assert.equal(takeReturnPath(), null);
  rememberReturnPath("/configuracoes/sistema");
  forgetReturnPath();
  assert.equal(takeReturnPath(), null);
});
