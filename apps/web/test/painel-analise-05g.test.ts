import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// 05G · painel de análise de /conciliacoes: tokens --analise-* só no painel, contraste medido, sombra de card só ali,
// shell claro e sem tracejado. Lê fonte sem comentários.
const SRC = new URL("../src/", import.meta.url);
const SRC_DIR = fileURLToPath(SRC);
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const raw = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const read = (path: string) => code(raw(path));
const CSS = code(raw("index.css"));
const DESIGN = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(tsx?)$/.test(name) ? [path] : [];
  });
}
const sources = () => files(SRC_DIR).map((path) => ({ rel: relative(SRC_DIR, path).split("\\").join("/"), text: code(readFileSync(path, "utf8")) }));

const rootVar = (name: string) => CSS.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`))?.[1];
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("05G tokens --analise-*: valores do DESIGN.md e contraste AA nos pares de uso", () => {
  const t = {
    primary: rootVar("analise-primary"), hover: rootVar("analise-primary-hover"), tinta: rootVar("analise-tinta"),
    texto2: rootVar("analise-texto-2"), bg: rootVar("analise-resumo-bg"), card: rootVar("analise-resumo-card"),
    folha: rootVar("folha"), selected: rootVar("selected"),
  };
  for (const [name, value] of Object.entries(t)) assert.ok(value, `token ${name} ausente em index.css`);
  const v = t as Record<keyof typeof t, string>;
  const pairs: [string, string, string][] = [
    ["branco/primary", "#ffffff", v.primary], ["branco/hover", "#ffffff", v.hover],
    ["primary/folha", v.primary, v.folha], ["primary/card", v.primary, v.card],
    ["tinta/folha", v.tinta, v.folha], ["tinta/coluna", v.tinta, v.bg], ["tinta/card", v.tinta, v.card],
    ["texto2/folha", v.texto2, v.folha], ["texto2/coluna", v.texto2, v.bg], ["texto2/card", v.texto2, v.card],
    ["texto2/selected", v.texto2, v.selected],
  ];
  for (const [label, fg, bg] of pairs) assert.ok(contrast(fg, bg) >= 4.5, `${label}: ${contrast(fg, bg).toFixed(2)}:1`);
  // Primário como texto sobre o fundo da coluna reprova; o DESIGN.md proíbe esse uso.
  assert.ok(contrast(v.primary, v.bg) < 4.5);
  assert.match(DESIGN, /nunca sobre o fundo da coluna/);
  for (const name of ["analise-primary", "analise-tinta", "analise-texto-2", "analise-resumo-bg", "analise-resumo-card"]) {
    assert.ok(DESIGN.includes(`| \`--${name}\` | \`${rootVar(name)}\` |`), `DESIGN.md sem --${name}`);
  }
  assert.match(CSS, /--analise-sombra:\s*0 8px 24px rgb\(69 69 80 \/ \.10\)/);
  assert.match(CSS, /@media print\s*\{\s*:root\s*\{[^}]*--analise-sombra:\s*0 0 #0000/);
  assert.match(CSS, /--shadow-card:\s*var\(--analise-sombra\)/);
});

test("05G bloco [data-painel=\"analise\"] redefine primary, tinta, texto secundário e régua", () => {
  const block = CSS.match(/\[data-painel="analise"\]\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(block, "bloco [data-painel=\"analise\"] ausente");
  for (const needed of ["--primary: var(--analise-primary)", "--primary-hover: var(--analise-primary-hover)", "--tinta: var(--analise-tinta)",
    "--foreground: var(--analise-tinta)", "--muted-foreground: var(--analise-texto-2)", "--regua: var(--analise-divisor)"]) {
    assert.ok(block.includes(needed), `bloco sem ${needed}`);
  }
  // O primário global do produto não muda.
  assert.equal(rootVar("primary"), "#3e6ae0");
});

test("05G shadow-card só em pages/reconciliations/; Card, Panel, Button e Input sem sombra", () => {
  const users = sources().filter(({ text }) => text.includes("shadow-card")).map(({ rel }) => rel);
  assert.ok(users.length > 0, "nenhum uso de shadow-card");
  for (const rel of users) assert.ok(rel.startsWith("pages/reconciliations/"), `shadow-card fora do painel: ${rel}`);
  for (const path of ["components/ui/card.tsx", "components/ui/button.tsx", "components/ui/input.tsx"]) {
    assert.ok(!read(path).includes("shadow"), `${path} com sombra`);
  }
});

test("05G shell claro: nada de --analise ou data-painel no shell; sidebar em Mesa", () => {
  for (const file of readdirSync(new URL("components/shell/", SRC))) {
    const text = read(`components/shell/${file}`);
    assert.ok(!text.includes("analise") && !text.includes("data-painel"), `${file} usa tokens do painel`);
  }
  const sidebar = read("components/shell/sidebar.tsx");
  assert.ok(sidebar.includes("bg-mesa"), "sidebar sem bg-mesa");
  assert.doesNotMatch(sidebar, /bg-tinta\b|bg-black|bg-neutral-9|text-white/, "sidebar escura");
});

test("05G página: painel rotulado, contexto fiscal, Detalhes, sem PageHeader e sem círculo tracejado", () => {
  const page = read("pages/reconciliations/index.tsx");
  assert.ok(page.includes('data-painel="analise"'), "página sem data-painel");
  assert.ok(!page.includes("PageHeader"), "página ainda usa PageHeader");
  const panel = ["index.tsx", "context-card.tsx", "summary.tsx"].map((name) => read(`pages/reconciliations/${name}`)).join("\n");
  assert.ok(panel.includes('aria-label="Contexto fiscal"'), "faixa de contexto sem rótulo");
  assert.ok(panel.includes("Ver cobertura real"), "sem ação Ver cobertura real");
  assert.ok(read("pages/reconciliations/results.tsx").includes("Detalhes"), "results sem Detalhes");
  assert.ok(existsSync(new URL("pages/reconciliations/analysis-card.tsx", SRC)), "AnalysisCard ausente");
  assert.ok(!read("components/status-badge.tsx").includes("CircleDashed"), "status-badge com CircleDashed");
  assert.ok(read("components/status-badge.tsx").includes("export function StatusDot"), "StatusDot ausente");
  // h1 da rota continua existindo, só visualmente oculto.
  assert.match(page, /<h1[^>]*className="sr-only"[^>]*>Conciliações<\/h1>/);
});

test("05G main.tsx e AppShell: rota de análise sem barra de contexto e com main de borda a borda", () => {
  const main = read("main.tsx");
  assert.match(main, /route\.id === "conciliacoes"/);
  const shell = read("components/app-shell.tsx");
  assert.match(shell, /analise/);
  assert.match(shell, /fiscal && !analise && <ContextBar/);
});

test("05G correção: zero ícone/traço tracejado ou pontilhado em todo o src", () => {
  const hits = sources().filter(({ text }) => /Dashed|Dotted|strokeDasharray|stroke-dasharray/.test(text)).map(({ rel }) => rel);
  assert.deepEqual(hits, []);
});

test("05G correção: larguras de layout (detalhe lateral ≥1720, células 16 px ≥1360, ponte em grade ≥1360)", () => {
  const page = read("pages/reconciliations/index.tsx");
  assert.doesNotMatch(page, /\b2xl:/, "index.tsx ainda usa 2xl:");
  assert.match(page, /min-\[1720px\]:grid-cols-\[minmax\(0,1fr\)_360px\]/);
  assert.match(page, /md:ml-auto/, "busca sem md:ml-auto");
  const results = read("pages/reconciliations/results.tsx");
  assert.doesNotMatch(results, /\bxl:text-base/);
  assert.match(results, /min-\[1360px\]:text-base/);
  const summary = read("pages/reconciliations/summary.tsx");
  assert.match(summary, /min-\[1360px\]:grid-cols-\[minmax\(0,1fr\)_minmax\(240px,300px\)\]/);
  assert.match(summary, /gap-x-8/);
  assert.match(summary, /Por situação/);
  assert.match(summary, /<span className="sr-only">Débito apurado · <\/span>/);
  assert.match(DESIGN, /16 px em ≥1360/);
  assert.doesNotMatch(DESIGN, /1535/);
});

test("05G correção: Esc recolhe sem animação; forced-colors no chip pressionado e no item ativo", () => {
  const sidebar = read("components/shell/sidebar.tsx");
  assert.match(sidebar, /"Escape"\)\s*\{\s*setByPointer\(false\);\s*dispatch\(\{ type: "escape" \}\)/);
  assert.match(read("pages/reconciliations/status-filter.tsx"), /forced-colors:border-\[3px\]/);
  const nav = read("components/shell/nav.tsx");
  for (const cls of ["forced-colors:forced-color-adjust-none", "forced-colors:bg-[Highlight]", "forced-colors:text-[HighlightText]"]) assert.ok(nav.includes(cls), cls);
  assert.match(read("pages/reconciliations/bridge-chart.tsx"), /forced-colors:fill-\[CanvasText\]/);
});

test("05G correção: card Contexto e filtros só com PA, Métrica e Cobertura; faixa com ambiente, raiz, PA e corte", () => {
  const card = read("pages/reconciliations/context-card.tsx");
  const cardPart = card.slice(card.indexOf("export function ContextCard"));
  for (const term of ['term="PA"', 'term="Métrica"', 'term="Cobertura"']) assert.ok(cardPart.includes(term), term);
  for (const term of ['term="Ambiente"', 'term="Raiz do CNPJ"', 'term="Corte"']) assert.ok(!cardPart.includes(term), `card repete ${term}`);
  const strip = card.slice(card.indexOf("export function ContextStrip"), card.indexOf("function ReadOnly"));
  for (const dt of ["Ambiente", "Raiz", "PA", "Corte"]) assert.ok(strip.includes(`>${dt}</dt>`), `faixa sem ${dt}`);
  // Nenhuma classe de ocultação responsiva (hidden, sm:hidden, max-lg:hidden...) na faixa: RF-01 em todas as larguras.
  assert.doesNotMatch(strip, /[\s":]hidden[\s"]/, "faixa escondida em alguma largura");
});

test("05G correção: gráficos são role=img e não entram na ordem de Tab (sem foco invisível)", () => {
  const donut = read("pages/reconciliations/status-chart.tsx");
  assert.match(donut, /<PieChart[^>]*accessibilityLayer=\{false\}/);
  assert.match(donut, /<Pie [^>]*rootTabIndex=\{-1\}/);
  assert.match(read("pages/reconciliations/bridge-chart.tsx"), /<BarChart[^>]*accessibilityLayer=\{false\}/);
});

test("05G correção: a ponte não monta o gráfico escondido abaixo de 640 px (Recharts com largura 0)", () => {
  const summary = read("pages/reconciliations/summary.tsx");
  assert.match(summary, /matchMedia\("\(min-width: 640px\)"\)/);
  assert.doesNotMatch(summary, /hidden sm:block"><BridgeChartLazy/);
});
