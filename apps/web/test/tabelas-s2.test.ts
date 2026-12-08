import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// S2 · linha selecionada, paginação em círculos e regra de elevação. Lê fonte sem comentários.
const SRC = new URL("../src/", import.meta.url);
const raw = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const read = (path: string) => code(raw(path));
const HEX = /#[0-9a-fA-F]{3,8}\b/;

test("S2 table: linha selecionada em --selected com filetes primary em td/th, 600 no identificador, sem azul sólido nem sombra", () => {
  const table = read("components/ui/table.tsx");
  for (const needed of ["data-[state=selected]:bg-selected", "data-[state=selected]:hover:bg-selected", "border-primary",
    "data-[state=selected]:[&>td]:border-y", "data-[state=selected]:[&>th]:border-y", "forced-colors:"]) {
    assert.ok(table.includes(needed), `table.tsx sem ${needed}`);
  }
  assert.match(table, /\[data-ident\]\]:font-semibold/);
  assert.doesNotMatch(table, /data-\[state=selected\]:bg-primary/);
  assert.doesNotMatch(table, /shadow/);
  assert.doesNotMatch(table, HEX);
  assert.match(table, /export (const SELECTED_ITEM|\{[^}]*SELECTED_ITEM)/);
  const item = table.match(/SELECTED_ITEM\s*=\s*"([^"]+)"/)?.[1] ?? "";
  for (const needed of ["bg-selected", "border-y", "border-primary"]) assert.ok(item.includes(needed), `SELECTED_ITEM sem ${needed}`);
});

test("S2 pagination: círculos de 36/44 px, atual em primary com aria-current, nomes acessíveis e sem sombra", () => {
  const pager = read("components/ui/pagination.tsx");
  for (const needed of ["rounded-pill", "size-9", "pointer-coarse:size-11", 'aria-current', "bg-primary text-primary-foreground",
    "sr-only", "Primeira página", "Página anterior", "Próxima página", "hidden sm:", "aria-hidden", "<nav", "aria-label",
    "forced-colors:", "disabled:"]) {
    assert.ok(pager.includes(needed), `pagination.tsx sem ${needed}`);
  }
  for (const banned of ["shadow", "overflow-hidden"]) assert.ok(!pager.includes(banned), `pagination.tsx com ${banned}`);
  assert.doesNotMatch(pager, HEX);
  for (const name of ["Pager", "PageStep", "PageNumber"]) assert.match(pager, new RegExp(`export function ${name}\\b`));
});

test("S2 /conciliacoes: Pager com números, texto Página X de Y, linha selecionada anunciada", () => {
  const results = read("pages/reconciliations/results.tsx");
  for (const needed of ["Pager", "PageStep", "PageNumber", "pageItems", "Página {pagina} de {pages}", "<caption", 'role="region"',
    "StatusDot", "aria-current", "data-ident", "<DetailButton", "SELECTED_ITEM"]) {
    assert.ok(results.includes(needed), `results.tsx sem ${needed}`);
  }
  for (const banned of ["Number(", "parseFloat", "toFixed"]) assert.ok(!results.includes(banned), `results.tsx com ${banned}`);
});

test("S2 /execucoes: cursor só com Primeira/Anterior/Próxima em círculos, sem inventar contagem de páginas", () => {
  const runs = read("pages/runs/index.tsx");
  for (const needed of ["Pager", "PageStep", "Grupos", "onFirst", "onPrevious", "onNext", "selected === row.id", "aria-current",
    "data-ident", "SELECTED_ITEM", "rounded-b-[calc(var(--radius-surface)-1px)]"]) {
    assert.ok(runs.includes(needed), `runs/index.tsx sem ${needed}`);
  }
  assert.ok(!runs.includes("Página {"), "runs/index.tsx inventa contagem de páginas");
  assert.ok(!runs.includes("PageNumber"), "runs/index.tsx sem total não pode numerar páginas");
});

test("S2 empresas: linha recém-criada só com data-state, identificador marcado, sem aria-current", () => {
  const companies = read("pages/settings/companies.tsx");
  assert.ok(companies.includes("data-state="));
  assert.ok(companies.includes("data-ident"));
  assert.ok(!companies.includes("aria-current"));
});

test("S2 elevação: nenhum painel recebe shadow-elev, comentários e DESIGN.md coerentes", () => {
  const card = raw("components/ui/card.tsx");
  const css = raw("index.css");
  assert.ok(!card.includes("exceto painel de topo"));
  assert.ok(!css.includes("só painel de topo"));
  assert.ok(!code(card).includes("shadow"));
  const design = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");
  for (const needed of ["Pager", "PageStep", "PageNumber", "aria-current", "forced-colors", "Página X de Y", "Grupos a a b de N"]) {
    assert.ok(design.includes(needed), `DESIGN.md sem ${needed}`);
  }
});
