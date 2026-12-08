import assert from "node:assert/strict";
import { test } from "node:test";
import { can, CAPABILITIES } from "../src/lib/permissions.ts";

test("ADMIN tem todas as capacidades", () => {
  for (const capability of CAPABILITIES) assert.equal(can("ADMIN", capability), true, capability);
});

test("OPERADOR só consulta", () => {
  assert.equal(can("OPERADOR", "fiscal.view"), true);
  assert.equal(can("OPERADOR", "companies.view"), true);
  assert.equal(can("OPERADOR", "system.view"), true);
  assert.equal(can("OPERADOR", "companies.create"), false);
  assert.equal(can("OPERADOR", "apiKeys.manage"), false);
  assert.equal(can("OPERADOR", "users.manage"), false);
});
