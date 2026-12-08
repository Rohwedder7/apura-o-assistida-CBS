import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// S5 · entrada (/login, /registro): só tokens, tipografia da escala, sem cartão nem sombra, contrato do fluxo preservado. Lê fonte sem comentários.
const SRC = new URL("../src/", import.meta.url);
const raw = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const read = (path: string) => code(raw(path));
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const DESIGN = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");
const CSS = raw("index.css");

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

const FILES = ["pages/auth-layout.tsx", "pages/login.tsx", "pages/register.tsx"] as const;
const layout = () => read("pages/auth-layout.tsx");
const login = () => read("pages/login.tsx");
const register = () => read("pages/register.tsx");

test("S5 entrada: sem hex, sombra, pílula, raio arbitrário, tracejado nem outline-none", () => {
  for (const path of FILES) {
    const text = read(path);
    assert.doesNotMatch(text, HEX, `${path} com hex`);
    for (const banned of ["shadow", "rounded-full", "rounded-pill", "rounded-[", "border-dashed", "outline-none"]) {
      assert.ok(!text.includes(banned), `${path} com ${banned}`);
    }
  }
});

test("S5 tipografia: nenhum text-[Npx] fora de 12/13 px; h1 20/24 e frase do aside 24 px", () => {
  for (const path of FILES) {
    const sizes = [...read(path).matchAll(/text-\[(\d+)px\]/g)].map((m) => m[1]).filter((n) => n !== "12" && n !== "13");
    assert.deepEqual(sizes, [], `${path} com tamanho arbitrário`);
  }
  const text = layout();
  const h1 = text.match(/<h1 className="([^"]*)"/)?.[1] ?? "";
  assert.match(h1, /(^|\s)text-xl(\s|$)/, "h1 sem text-xl");
  assert.match(h1, /(^|\s)md:text-2xl(\s|$)/, "h1 sem md:text-2xl");
  const aside = block(text, "<aside");
  assert.match(aside, /<p className="[^"]*\btext-2xl\b[^"]*">Conciliação da CBS/, "frase do aside fora de text-2xl ou fora de <p>");
});

test("S5 altura: min-h-dvh, sem min-h-screen", () => {
  const text = layout();
  assert.ok(text.includes("min-h-dvh"), "sem min-h-dvh");
  assert.ok(!text.includes("min-h-screen"), "ainda com min-h-screen");
});

test("S5 estrutura: aside rotulado, um único h1 dentro de main, marca móvel lg:hidden, duas colunas >=1024", () => {
  const text = layout();
  assert.match(text, /<aside\b[^>]*aria-label="[^"]+"/, "aside sem aria-label");
  assert.match(text, /<aside\b[^>]*\bborder-r border-regua\b[^>]*\bbg-mesa\b/, "aside sem Mesa com filete");
  assert.match(text, /lg:grid-cols-\[/, "sem duas colunas em lg");
  assert.equal(text.match(/<h1\b/g)?.length, 1, "mais de um h1");
  const main = text.slice(text.indexOf("<main"), text.indexOf("</main>"));
  assert.ok(main.includes("<h1"), "h1 fora de <main>");
  assert.match(main, /<Brand className="[^"]*\blg:hidden\b/, "marca móvel sem lg:hidden");
  for (const path of ["pages/login.tsx", "pages/register.tsx"]) assert.ok(!read(path).includes("<h1"), `${path} com h1 próprio`);
});

test("S5 botão: submit com size=\"lg\" e w-full, sem h-11", () => {
  for (const path of ["pages/login.tsx", "pages/register.tsx"]) {
    const text = read(path);
    const submit = text.match(/<Button type="submit"[^>]*>/)?.[0] ?? "";
    assert.ok(submit, `${path} sem Button submit`);
    assert.ok(submit.includes('size="lg"'), `${path} submit sem size="lg"`);
    assert.match(submit, /className="[^"]*\bw-full\b/, `${path} submit sem w-full`);
    assert.ok(!text.includes("h-11"), `${path} com h-11`);
  }
});

test("S5 link: text-brand sublinhado, sem text-foreground underline", () => {
  for (const path of ["pages/login.tsx", "pages/register.tsx"]) {
    const text = read(path);
    const links = [...text.matchAll(/<Link\b[^>]*className="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(links.length >= 1, `${path} sem Link`);
    for (const cls of links) {
      assert.match(cls, /\btext-brand\b/, `${path} Link sem text-brand`);
      assert.match(cls, /\bunderline\b/, `${path} Link sem underline`);
    }
    assert.ok(!text.includes("text-foreground underline"), `${path} com text-foreground underline`);
  }
});

test("S5 carregamento do registro: LoadingState no lugar do parágrafo solto", () => {
  const text = register();
  assert.match(text, /import \{[^}]*\bLoadingState\b[^}]*\} from "@\/components\/states"/, "register.tsx sem import de LoadingState");
  assert.match(text, /<LoadingState label="[^"]+"/, "register.tsx sem <LoadingState label>");
  assert.ok(!text.includes(">Carregando…</p>"), "parágrafo Carregando… ainda presente");
});

test("S5 campos: Input/PasswordInput dentro de Field; login 2, registro 4; Alert de erro", () => {
  const labels = (text: string) => [...text.matchAll(/<Field label="([^"]+)"[^>]*>\{\(props\) =>\s*<(Input|PasswordInput) \{\.\.\.props\}/g)].map((m) => m[1]);
  assert.deepEqual(labels(login()), ["E-mail", "Senha"]);
  assert.deepEqual(labels(register()), ["Nome", "E-mail", "Senha", "Confirmar senha"]);
  for (const path of ["pages/login.tsx", "pages/register.tsx"]) {
    const text = read(path);
    assert.equal(text.match(/<(Input|PasswordInput)\b/g)?.length, labels(text).length, `${path} com campo fora de Field`);
    assert.match(text, /<Alert>\{/, `${path} sem Alert de erro`);
  }
});

test("S5 contrato do fluxo preservado (strings e símbolos)", () => {
  const l = login();
  for (const s of ["noValidate", "autoFocus", 'autoComplete="username"', 'autoComplete="current-password"', "takeReturnPath() ?? \"/\"",
    "navigate(", "useRegistrationOpen()", "disabled={busy || !email || !password}", '"Entrando…"', '"Entrar"', '"Não foi possível entrar."',
    "setPassword(\"\")", 'to="/registro"', "Criar o administrador", "Não tem acesso? Peça a um administrador para criar o seu usuário.",
    'api("GET", "/auth/bootstrap"']) assert.ok(l.includes(s), `login.tsx sem ${s}`);
  const r = register();
  for (const s of ["export const MIN_PASSWORD = 10", '"Informe o nome"', '"Informe um e-mail válido"', "`Use ao menos ${MIN_PASSWORD} caracteres`",
    '"As senhas não coincidem"', "noValidate", "autoFocus", 'autoComplete="new-password"', "registerFirstAdmin(", "useRegistrationOpen()",
    'if (open === false) return <Redirect to="/login" />;', '"Criando…"', '"Criar administrador"', 'navigate("/", true)', 'to="/login"']) assert.ok(r.includes(s), `register.tsx sem ${s}`);
});

test("S5 contraste de tokens usados na entrada", () => {
  const pairs: [string, string, number][] = [["muted-foreground", "mesa", 4.5], ["tinta-2", "mesa", 4.5], ["brand", "folha", 4.5], ["primary", "primary-foreground", 4.5]];
  for (const [fg, bg, min] of pairs) {
    const a = cssVar(fg), b = cssVar(bg);
    assert.ok(a && b, `token ${fg}/${bg} ausente`);
    assert.ok(contrast(a, b) >= min, `${fg} sobre ${bg}: ${contrast(a, b).toFixed(2)}:1`);
  }
});

test("S5 DESIGN.md: bloco Entrada (S5), critério 11, dívida e sombra inalteradas", () => {
  assert.ok(DESIGN.includes("**Entrada (S5)**"), "DESIGN.md sem bloco Entrada (S5)");
  const entry = DESIGN.slice(DESIGN.indexOf("**Entrada (S5)**"));
  const section = entry.slice(0, entry.search(/\n- \*\*|\n## /));
  for (const s of ["min-h-dvh", 'size="lg"', "text-brand", "sem cartão", "painel de topo"]) assert.ok(section.includes(s), `bloco Entrada sem ${s}`);
  assert.match(DESIGN, /\n11\. Entrada conforme §4 \(Entrada\)/, "critério 11 ausente");
  const debt = DESIGN.split("\n").find((line) => line.startsWith("Cor nova só com contraste medido")) ?? "";
  const debtFiles = [...debt.matchAll(/`([\w-]+\.tsx)`/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(debtFiles)].sort(), ["brand.tsx", "chart.tsx"]);
  const shadow = DESIGN.split("\n").find((line) => line.startsWith("Um raio por papel")) ?? "";
  assert.ok(shadow.includes("apenas na topbar, em `<dialog>` e no drawer"), "linha de sombra do §2 alterada");
  assert.doesNotMatch(shadow, /entrada|login|registro/i, "linha de sombra cita a entrada");
});
