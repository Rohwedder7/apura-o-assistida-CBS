import assert from "node:assert/strict";
import { test } from "node:test";
import { cn } from "../src/lib/utils.ts";

// Tokens de recuo e raio (index.css) precisam ser conhecidos pelo tailwind-merge; senão `p-0` não anula `p-gutter`
// e os painéis com corpo sem recuo (tabelas de borda a borda) ficam desalinhados do título.
test("cn resolve conflito entre tokens de recuo e utilitários padrão", () => {
  assert.equal(cn("p-gutter", "p-0"), "p-0");
  assert.equal(cn("px-gutter py-3", "px-4"), "py-3 px-4");
  assert.equal(cn("p-4", "p-gutter"), "p-gutter");
  assert.equal(cn("pl-4", "pl-gutter"), "pl-gutter");
});

test("cn resolve conflito entre tokens de raio", () => {
  assert.equal(cn("rounded-surface", "rounded-chip"), "rounded-chip");
  assert.equal(cn("rounded-md", "rounded-control"), "rounded-control");
  assert.equal(cn("rounded-surface", "rounded-b-none"), "rounded-surface rounded-b-none");
});

// Revisão 05F: raio de pílula e a elevação única (`shadow-elev`, alias de --elevation) entram no merge.
test("cn: rounded-pill anula raio padrão anterior", () => {
  assert.equal(cn("rounded-md", "rounded-pill"), "rounded-pill");
});

test("cn: raio nomeado posterior anula rounded-pill", () => {
  assert.equal(cn("rounded-pill", "rounded-surface"), "rounded-surface");
});

test("cn: shadow-elev anula sombra padrão anterior", () => {
  assert.equal(cn("shadow-sm", "shadow-elev"), "shadow-elev");
});

test("cn: shadow-none anula shadow-elev", () => {
  assert.equal(cn("shadow-elev", "shadow-none"), "shadow-none");
});

test("cn: shadow-elev convive com cor de sombra (outro grupo)", () => {
  assert.equal(cn("shadow-elev", "shadow-signal-ok"), "shadow-elev shadow-signal-ok");
});

// 05G: a sombra de card do painel de análise (`shadow-card`, alias de --analise-sombra) é tamanho de sombra.
test("cn: shadow-card anula sombra padrão anterior e é anulada por shadow-none", () => {
  assert.equal(cn("shadow-sm", "shadow-card"), "shadow-card");
  assert.equal(cn("shadow-card", "shadow-none"), "shadow-none");
  assert.equal(cn("shadow-elev", "shadow-card"), "shadow-card");
});
