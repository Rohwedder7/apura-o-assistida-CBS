import assert from "node:assert/strict";
import { test } from "node:test";
import {
  centsToDecimal, formatCents, formatMoney, formatSignedMoney, isDecimal, parseCents, sumDecimals,
} from "../src/lib/money.ts";

test("valida somente string decimal com duas casas", () => {
  for (const ok of ["0.00", "-0.10", "1234567890123456.78"]) assert.equal(isDecimal(ok), true, ok);
  for (const bad of ["1,5", "1e3", "NaN", "", "1.5", "1.234", " 1.00", "+1.00", "Infinity"]) assert.equal(isDecimal(bad), false, bad);
});

test("converte para centavos em bigint sem perda acima de 2^53", () => {
  assert.equal(parseCents("1234567890123456.78"), 123456789012345678n);
  assert.equal(parseCents("-0.10"), -10n);
  assert.equal(parseCents("-0.00"), 0n);
  assert.throws(() => parseCents("1,5"));
  assert.throws(() => parseCents("1e3"));
  assert.throws(() => parseCents("NaN"));
  assert.throws(() => parseCents(""));
});

test("formata em pt-BR com sinal de menos tipográfico", () => {
  assert.equal(formatMoney("-0.00"), "R$ 0,00");
  assert.equal(formatMoney("0.10"), "R$ 0,10");
  assert.equal(formatMoney("-0.10"), "−R$ 0,10");
  assert.equal(formatMoney("1234567890123456.78"), "R$ 1.234.567.890.123.456,78");
  assert.equal(formatMoney("2123.45"), "R$ 2.123,45");
  assert.equal(formatMoney(null), "—");
  assert.equal(formatCents(-123456n), "−R$ 1.234,56");
});

test("diferença mostra + para positivo e nada para zero", () => {
  assert.equal(formatSignedMoney("0.10"), "+R$ 0,10");
  assert.equal(formatSignedMoney("-0.10"), "−R$ 0,10");
  assert.equal(formatSignedMoney("0.00"), "R$ 0,00");
  assert.equal(formatSignedMoney("-0.00"), "R$ 0,00");
  assert.equal(formatSignedMoney(null), "—");
});

test("soma exata em centavos (0.10 + 0.20 = 0.30)", () => {
  assert.equal(sumDecimals(["0.10", "0.20"]), "0.30");
  assert.equal(sumDecimals([]), "0.00");
  assert.equal(sumDecimals(["-0.10", "0.05"]), "-0.05");
  assert.equal(centsToDecimal(-5n), "-0.05");
  assert.equal(centsToDecimal(123456789012345678n), "1234567890123456.78");
});
