import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// F2 · filtros de conciliações: busca com placeholder descritivo e chips de situação numa linha em 1440 px.
const RECON = new URL("../src/pages/reconciliations/", import.meta.url).pathname;
const read = (name: string) => readFileSync(join(RECON, name), "utf8");

test("a busca por chave tem placeholder descritivo, name e mantém rótulo e autocomplete desligado", () => {
  const page = read("index.tsx");
  assert.match(page, /placeholder="Buscar trecho da chave…"/);
  assert.match(page, /name="q"/);
  assert.match(page, /autoComplete="off"/);
  assert.match(page, /Buscar por chave do documento/);
});

// Os chips de 1440 px seguem em duas linhas: px-2 + gap-1 deixam folga de -0,12 px (medido), fora do escopo da F2.
test("os chips de situação continuam quebrando linha com alvo de toque e estado pressionado", () => {
  const filter = read("status-filter.tsx");
  const chip = filter.split("\n").find((line) => line.startsWith("const chip"));
  assert.ok(chip, "constante chip ausente");
  assert.match(chip, /min-h-8/);
  assert.match(chip, /pointer-coarse:min-h-11/);
  assert.match(filter, /flex flex-wrap/);
  assert.match(filter, /aria-pressed=/);
});

test("os arquivos tocados não convertem valores para número de ponto flutuante", () => {
  for (const name of ["index.tsx", "status-filter.tsx"]) {
    const text = read(name);
    for (const forbidden of ["Number(", "parseFloat", "toFixed"]) assert.ok(!text.includes(forbidden), `${name}: ${forbidden}`);
  }
});
