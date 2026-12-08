import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// S4 · estados, selos, alertas e Demonstração: só tokens, sem tracejado (05G), ícone por tom e alto contraste. Lê fonte sem comentários.
const SRC = new URL("../src/", import.meta.url);
const SRC_DIR = fileURLToPath(SRC);
const raw = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const read = (path: string) => code(raw(path));
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const DESIGN = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");
const CSS = raw("index.css");
const HEX_DEBT = new Set(["components/brand.tsx", "components/ui/chart.tsx"]);

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? tsxFiles(path) : path.endsWith(".tsx") ? [path] : [];
  });
}
const sources = () => tsxFiles(SRC_DIR).map((path) => ({ rel: relative(SRC_DIR, path).split("\\").join("/"), text: code(readFileSync(path, "utf8")) }));

const cssVar = (name: string) => CSS.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`))?.[1];
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const block = (text: string, start: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `trecho ${start} ausente`);
  const rest = text.slice(from + start.length);
  const next = rest.search(/\n(export )?(function|const|type) /);
  return text.slice(from, next < 0 ? undefined : from + start.length + next);
};

test("S4 hex: nenhum hex literal em componente fora da dívida declarada (brand.tsx, chart.tsx)", () => {
  const offenders = sources().filter(({ rel, text }) => !HEX_DEBT.has(rel) && HEX.test(text)).map(({ rel }) => rel);
  assert.deepEqual(offenders, []);
  for (const path of ["components/states.tsx", "components/ui/card.tsx", "components/demo-mark.tsx", "pages/reconciliations/summary.tsx",
    "components/status-badge.tsx", "pages/auth-layout.tsx"]) assert.doesNotMatch(read(path), HEX, path);
  assert.ok(read("components/states.tsx").includes("text-tinta-2"), "protocolo do ErrorState sem text-tinta-2");
  assert.ok(read("pages/auth-layout.tsx").includes("text-tinta-2"), "auth-layout sem text-tinta-2");
});

test("05G sem tracejado: nenhuma borda tracejada ou pontilhada; selo demo sólido; DemoFrame removido", () => {
  const dashed = sources().filter(({ text }) => /border-(dashed|dotted)|\b(dashed|dotted)\b/.test(text)).map(({ rel }) => rel).sort();
  assert.deepEqual(dashed, []);
  const card = read("components/ui/card.tsx");
  const demoLine = card.split("\n").find((line) => /^\s*demo:\s*"/.test(line)) ?? "";
  for (const needed of ["border-tinta-2", "bg-folha", "font-semibold", "text-tinta-2"]) assert.ok(demoLine.includes(needed), `Badge demo sem ${needed}`);
  const demo = read("components/demo-mark.tsx");
  assert.ok(!demo.includes("DemoFrame"), "DemoFrame ainda existe");
  assert.ok(demo.includes("FlaskConical"), "selo demo sem ícone");
  assert.deepEqual(sources().filter(({ text }) => text.includes("DemoFrame")).map(({ rel }) => rel), []);
  const states = read("components/states.tsx");
  assert.ok(block(states, "export function PendingList").includes("border-regua"), "PendingList sem filete sólido");
});

test("S4 Badge: raio de chip, sem pílula nem sombra", () => {
  const badge = block(read("components/ui/card.tsx"), "export function Badge");
  assert.ok(badge.includes("rounded-chip"));
  for (const banned of ["rounded-pill", "rounded-full", "shadow"]) assert.ok(!badge.includes(banned), `Badge com ${banned}`);
  for (const tone of ["neutral", "info", "success", "warning", "danger", "demo"]) assert.match(badge, new RegExp(`\\b${tone}:\\s*"[^"]*border-`), `Badge ${tone} sem borda`);
});

test("S4 Alert: ícone por tom aria-hidden, bodyClassName, raio de superfície com filete e sem sombra", () => {
  const alert = block(read("components/ui/card.tsx"), "export function Alert");
  assert.ok(alert.includes("bodyClassName"), "Alert sem bodyClassName");
  assert.ok(alert.includes("aria-hidden"), "ícone do Alert sem aria-hidden");
  for (const tone of ["error", "success", "info", "warning"]) assert.match(alert, new RegExp(`\\b${tone}:\\s*\\{[^}]*icon:`), `Alert ${tone} sem ícone`);
  assert.ok(alert.includes("rounded-surface") && alert.includes("border"), "Alert sem raio 12/filete");
  assert.ok(!alert.includes("shadow"), "Alert com sombra");
  assert.match(read("components/ui/card.tsx"), /from "lucide-react"/);
});

test("S4 Alert: chamadores com layout flex/grid usam bodyClassName", () => {
  const offenders: string[] = [];
  for (const { rel, text } of sources()) {
    for (const match of text.matchAll(/<Alert\b[^>]*?\bclassName="([^"]*)"/g)) {
      if (/(^|\s)(flex|grid|inline-flex|justify-between|items-start)(\s|$)/.test(match[1])) offenders.push(`${rel}: ${match[1]}`);
    }
  }
  assert.deepEqual(offenders, []);
  const callers = sources().flatMap(({ text }) => [...text.matchAll(/<Alert\b[^>]*?\bbodyClassName="([^"]*)"/g)].map((m) => m[1]));
  assert.ok(callers.length >= 5, `esperados >=5 chamadores com bodyClassName, há ${callers.length}`);
});

test("S4 LoadingState e estados: skeleton visível em forced-colors sem hex", () => {
  const loading = block(read("components/states.tsx"), "export function LoadingState");
  assert.match(loading, /forced-colors:bg-\[(GrayText|CanvasText)\]/);
  assert.doesNotMatch(loading, HEX);
});

test("05G regua-demo removido; tinta-2 (borda do selo demo) >=3:1 sobre Folha e documentado", () => {
  assert.ok(!CSS.includes("regua-demo"), "index.css ainda define regua-demo");
  assert.ok(!DESIGN.includes("--regua-demo"), "DESIGN.md ainda cita --regua-demo");
  const tinta2 = cssVar("tinta-2");
  const folha = cssVar("folha");
  assert.ok(tinta2 && folha, "tokens ausentes em index.css");
  assert.ok(contrast(tinta2, folha) >= 3, `tinta-2 ${tinta2} com ${contrast(tinta2, folha).toFixed(2)}:1 sobre Folha`);
  assert.ok(DESIGN.includes(`| \`--tinta-2\` | \`${tinta2}\` |`), "DESIGN.md desatualizado para --tinta-2");
});

test("S4 DESIGN.md: dívida só brand/chart, Alert com ícone e bodyClassName", () => {
  const debt = DESIGN.split("\n").find((line) => line.startsWith("Cor nova só com contraste medido")) ?? "";
  assert.ok(debt, "parágrafo de dívida ausente");
  for (const gone of ["#5c3030", "#5c6b7e", "#34465c"]) assert.ok(!debt.includes(gone), `dívida ainda cita ${gone}`);
  for (const kept of ["brand.tsx", "chart.tsx"]) assert.ok(debt.includes(kept), `dívida sem ${kept}`);
  assert.ok(DESIGN.includes("bodyClassName"), "DESIGN.md sem bodyClassName do Alert");
  assert.match(DESIGN, /Selos e alertas \(S4\)/);
});
