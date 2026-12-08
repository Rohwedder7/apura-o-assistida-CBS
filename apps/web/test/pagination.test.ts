import assert from "node:assert/strict";
import { test } from "node:test";
import { pageItems } from "../src/lib/pagination.ts";

// S2 · números de página em círculos: no máximo 7 posições, sempre a primeira, a última e a atual.
test("até 7 páginas: todas, sem reticência", () => {
  assert.deepEqual(pageItems(1, 1), [1]);
  assert.deepEqual(pageItems(3, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageItems(7, 7), [1, 2, 3, 4, 5, 6, 7]);
});

test("8 páginas: reticência do lado oposto à atual", () => {
  for (const current of [1, 2, 3, 4]) assert.deepEqual(pageItems(current, 8), [1, 2, 3, 4, 5, "gap", 8]);
  for (const current of [5, 6, 7, 8]) assert.deepEqual(pageItems(current, 8), [1, "gap", 4, 5, 6, 7, 8]);
});

test("20 páginas: atual no meio com vizinhos e duas reticências", () => {
  assert.deepEqual(pageItems(10, 20), [1, "gap", 9, 10, 11, "gap", 20]);
  assert.deepEqual(pageItems(1, 20), [1, 2, 3, 4, 5, "gap", 20]);
  assert.deepEqual(pageItems(20, 20), [1, "gap", 16, 17, 18, 19, 20]);
});

test("entradas inválidas são limitadas sem lançar", () => {
  assert.deepEqual(pageItems(Number.NaN, 3), [1, 2, 3]);
  assert.deepEqual(pageItems(0, 3), [1, 2, 3]);
  assert.deepEqual(pageItems(-4, 3), [1, 2, 3]);
  assert.deepEqual(pageItems(9, 3), [1, 2, 3]);
  assert.deepEqual(pageItems(1, 0), [1]);
  assert.deepEqual(pageItems(1, Number.NaN), [1]);
  assert.deepEqual(pageItems(2.5, 4), [1, 2, 3, 4]);
  assert.deepEqual(pageItems(Number.POSITIVE_INFINITY, 20), [1, "gap", 16, 17, 18, 19, 20]);
});

test("propriedades para total 1..30 e toda página atual", () => {
  for (let total = 1; total <= 30; total++) {
    for (let current = 1; current <= total; current++) {
      const items = pageItems(current, total);
      const label = `${current}/${total}`;
      assert.ok(items.length <= 7, `${label}: mais de 7 posições`);
      assert.equal(items[0], 1, `${label}: sem a primeira`);
      assert.equal(items[items.length - 1], total, `${label}: sem a última`);
      assert.ok(items.includes(current), `${label}: sem a atual`);
      const numbers = items.filter((item): item is number => item !== "gap");
      for (let i = 1; i < numbers.length; i++) assert.ok(numbers[i] > numbers[i - 1], `${label}: fora de ordem`);
      for (let i = 1; i < items.length; i++) {
        assert.ok(!(items[i] === "gap" && items[i - 1] === "gap"), `${label}: reticências seguidas`);
        // Reticência só onde falta página de verdade.
        if (items[i] === "gap") assert.ok((items[i + 1] as number) - (items[i - 1] as number) > 1, `${label}: reticência inútil`);
      }
      if (total <= 7) assert.equal(items.length, total, `${label}: deveria listar todas`);
      else assert.equal(items.length, 7, `${label}: deveria usar as 7 posições`);
    }
  }
});
