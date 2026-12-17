import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const SRC = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const readRoot = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
// Remove comentários de bloco e de linha para que regras não casem com documentação.
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(tsx?|css)$/.test(name) ? [full] : [];
  });
}

test("S1 nav: item ativo em pílula azul, sem filete lateral nem sombra interna", () => {
  const nav = read("components/shell/nav.tsx");
  for (const banned of ["#34465c", "rounded-md", "shadow-[inset", "before:"]) assert.ok(!nav.includes(banned), `nav.tsx ainda tem ${banned}`);
  for (const needed of ["text-tinta-2", "bg-primary", "text-primary-foreground", "rounded-pill", "aria-current", "min-h-11"]) {
    assert.ok(nav.includes(needed), `nav.tsx sem ${needed}`);
  }
  // hover:bg-folha só no ramo inativo, para não sobrescrever o azul do ativo.
  assert.match(nav, /!exact\s*&&\s*"[^"]*hover:bg-folha/);
  assert.match(nav, /exact\s*&&\s*"[^"]*hover:bg-primary-hover/);
  assert.match(nav, /exact\s*&&\s*"[^"]*focus-visible:outline-tinta/);
});

test("05G shell: grade fixa no trilho, sem rounded-md e só clip-path como transição", () => {
  const shell = read("components/app-shell.tsx");
  const sidebar = read("components/shell/sidebar.tsx");
  assert.ok(shell.includes("lg:grid-cols-[var(--rail-w)_minmax(0,1fr)]"));
  assert.ok(!shell.includes("248px_minmax"), "grade ainda alterna para 248 px (deslocaria o conteúdo)");
  for (const [name, source] of [["app-shell", shell], ["sidebar", sidebar], ["brand", read("components/brand.tsx")]]) {
    assert.ok(!source.includes("rounded-md"), `${name} ainda tem rounded-md`);
  }
  const files = ["app-shell.tsx", ...readdirSync(new URL("components/shell/", SRC)).map((f) => `shell/${f}`)];
  for (const file of files) {
    const source = code(read(`components/${file}`)).replaceAll("transition-[clip-path]", "");
    assert.doesNotMatch(source, /transition-(all|\[)|transition-(width|grid)/, `${file} anima largura/grid`);
    if (file !== "shell/context-bar.tsx") assert.doesNotMatch(source, /animate-/, `${file} usa animação`);
  }
});

test("05G sidebar: retrátil por hover/foco, sem botão, sem preferência salva e sem dica flutuante", () => {
  const sidebar = code(read("components/shell/sidebar.tsx"));
  assert.doesNotMatch(sidebar, /<button/, "sidebar ainda tem botão de alternar");
  for (const needed of ['"Escape"', ":focus-visible", "pointerType", "motion-reduce:", "nav-hover", 'aria-label="Principal"']) {
    assert.ok(sidebar.includes(needed), `sidebar sem ${needed}`);
  }
  assert.match(sidebar, /<nav[^>]*aria-label="Principal"/);
  assert.ok(!existsSync(new URL("components/shell/rail-tip.tsx", SRC)), "rail-tip.tsx ainda existe");
  assert.ok(!existsSync(new URL("lib/nav-pref.ts", SRC)), "nav-pref.ts ainda existe");
  const users = walk(new URL(SRC).pathname).filter((file) => /nav-pref|rail-tip|localStorage/.test(code(readFileSync(file, "utf8"))))
    .map((file) => file.slice(file.indexOf("/src/") + 5));
  // SPEC 05J: a única preferência local aprovada são as colunas visíveis de /relatorios (só ids, validadas).
  assert.deepEqual(users, ["lib/relatorios-colunas.ts"]);
});

test("S1/05G elevação: shadow-elev só na topbar, no drawer, na navegação expandida e em <dialog>", () => {
  const users = walk(new URL(SRC).pathname)
    .filter((file) => !file.endsWith("index.css"))
    .filter((file) => code(readFileSync(file, "utf8")).includes("shadow-elev"))
    .map((file) => file.slice(file.indexOf("/src/") + 5))
    .sort();
  // DESIGN.md §4: elevação também em <dialog> (06D: confirmação de ação real na Receita).
  // SPEC 05J: drawer e diálogos de /relatorios (<dialog> nativo) em detail-drawer.tsx.
  assert.deepEqual(users, ["components/confirm-root-dialog.tsx", "components/shell/mobile-drawer.tsx", "components/shell/sidebar.tsx", "components/shell/topbar.tsx",
    "pages/reports/detail-drawer.tsx"]);
});

test("S1 shell: sem hex literal em components/shell/*", () => {
  for (const file of readdirSync(new URL("components/shell/", SRC))) {
    assert.doesNotMatch(code(read(`components/shell/${file}`)), /#[0-9a-fA-F]{3,8}\b/, file);
  }
});

test("S1 tabelas: canto inferior da região rolável acompanha o painel", () => {
  for (const page of ["users", "system", "companies", "api-keys"]) {
    const source = read(`pages/settings/${page}.tsx`);
    assert.ok(source.includes("rounded-b-[calc(var(--radius-surface)-1px)]"), `${page}.tsx sem canto`);
    assert.ok(!source.includes("rounded-b-[inherit]"), `${page}.tsx com inherit`);
  }
});

test("05G DESIGN.md: navegação retrátil documentada sem preferência local", () => {
  const design = readRoot("DESIGN.md");
  const railRow = design.split("\n").find((line) => line.startsWith("| `--rail-w`"));
  assert.ok(railRow && !railRow.includes("reservado"), "linha --rail-w ainda diz reservado");
  const layout = design.slice(design.indexOf("## 3. Layout"), design.indexOf("## 4. Componentes"));
  assert.match(layout, /hover/);
  assert.match(layout, /Esc/);
  assert.match(layout, /--rail-w/);
  assert.doesNotMatch(layout, /localStorage/);
});

test("06F-2 selo da Receita na topbar: só ADMIN, ícone + palavra, texto curto em 390 e completo para leitor de tela", () => {
  const badge = code(read("components/shell/rfb-badge.tsx"));
  for (const needed of ["FlaskConical", "ShieldAlert", "sr-only", "showsSeal", "RFB_CONFIG_CHANGED", "aria-hidden"]) {
    assert.ok(badge.includes(needed), `rfb-badge.tsx sem ${needed}`);
  }
  assert.doesNotMatch(badge, /setInterval|animate-|transition/);
  const shell = read("components/app-shell.tsx");
  assert.match(shell, /<RfbBadge/);
  const topbar = read("components/shell/topbar.tsx");
  assert.match(topbar, /badge/);
});
