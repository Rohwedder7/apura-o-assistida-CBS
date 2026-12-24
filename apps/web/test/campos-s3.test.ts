import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// S3 · botões e campos: token de hover destrutivo, raio de controle, foco, disabled, erro e alto contraste. Lê fonte sem comentários.
const SRC = new URL("../src/", import.meta.url);
const raw = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const read = (path: string) => code(raw(path));
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const DESIGN = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? tsxFiles(path) : path.endsWith(".tsx") ? [path] : [];
  });
}

const cssVar = (css: string, name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`))?.[1];
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("S3 button: variantes só com tokens, raio de controle, alvo coarse, disabled e borda em forced-colors", () => {
  const button = read("components/ui/button.tsx");
  assert.doesNotMatch(button, HEX);
  for (const needed of ["hover:bg-destructive-hover", "hover:bg-primary-hover", "rounded-control", "pointer-coarse:min-h-11",
    "disabled:pointer-events-none", "disabled:opacity-55", "aria-disabled:", "forced-colors:"]) {
    assert.ok(button.includes(needed), `button.tsx sem ${needed}`);
  }
  for (const banned of ["shadow", "outline-none", "rounded-full", "rounded-pill", "bg-["]) {
    assert.ok(!button.includes(banned), `button.tsx com ${banned}`);
  }
  assert.match(button, /export function Button\b/);
  assert.match(button, /export const buttonClass\b/);
});

test("S3 input: campo com borda --input, raio de controle, erro mais espesso sem sombra, disabled e placeholder", () => {
  const input = read("components/ui/input.tsx");
  assert.doesNotMatch(input, HEX);
  for (const needed of ["rounded-control", "border-input", "pointer-coarse:min-h-11", "aria-[invalid=true]:border-destructive",
    "aria-[invalid=true]:border-2", "disabled:", "placeholder:text-muted-foreground"]) {
    assert.ok(input.includes(needed), `input.tsx sem ${needed}`);
  }
  for (const banned of ["border-dashed", "shadow", "outline-none", "rounded-pill", "role=\"alert\""]) {
    assert.ok(!input.includes(banned), `input.tsx com ${banned}`);
  }
  for (const needed of ["aria-describedby", "-error", "-hint", "aria-invalid"]) assert.ok(input.includes(needed), `Field sem ${needed}`);
  for (const needed of ["w-11", "aria-pressed", "Mostrar senha"]) assert.ok(input.includes(needed), `PasswordInput sem ${needed}`);
});

test("S3 token: --destructive-hover em index.css e DESIGN.md, fora da dívida, com contraste medido", () => {
  const css = raw("index.css");
  assert.match(css, /--destructive-hover:\s*#8a2323;/);
  assert.match(css, /--color-destructive-hover:\s*var\(--destructive-hover\);/);
  assert.match(DESIGN, /\| `--destructive-hover` \| `#8a2323` \|/);
  assert.ok(DESIGN.includes("Botões e campos"), "DESIGN.md sem bloco Botões e campos");
  const debt = DESIGN.split("\n").find((line) => line.includes("Dívida conhecida")) ?? "";
  assert.ok(debt.length > 0 && !debt.includes("#8a2323"), "#8a2323 continua na dívida");

  const white = "#ffffff";
  const folha = cssVar(css, "folha")!;
  assert.ok(contrast(white, cssVar(css, "destructive")!) >= 4.5);
  assert.ok(contrast(white, cssVar(css, "destructive-hover")!) >= 4.5);
  assert.ok(contrast(white, cssVar(css, "primary")!) >= 4.5);
  assert.ok(contrast(white, cssVar(css, "primary-hover")!) >= 4.5);
  assert.ok(contrast(cssVar(css, "input")!, folha) >= 3);
  assert.ok(contrast(cssVar(css, "destructive")!, folha) >= 4.5);
});

// SPEC 03C F3: o único campo de arquivo é o especificado no DESIGN.md §4 (Upload); outro exige atualizar o DESIGN antes.
const CAMPO_DE_ARQUIVO = /[/\\]pages[/\\]imports[/\\]envio\.tsx$/;
test("S3 escopo: sem campo de upload sem especificação e sem hover com hex literal", () => {
  const files = tsxFiles(fileURLToPath(SRC));
  for (const file of files) {
    const source = code(readFileSync(file, "utf8"));
    assert.ok(CAMPO_DE_ARQUIVO.test(file) || !/type=["']file["']/.test(source), `${file} tem campo de arquivo; especifique-o pelo DESIGN.md antes`);
    if (/[/\\](components[/\\]ui|pages)[/\\]/.test(file)) assert.ok(!source.includes("hover:bg-[#"), `${file} com hover em hex literal`);
  }
});
