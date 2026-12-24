// SPEC 03C F2: entrada da rota interna do código SAP por empresa, sem banco. Somente dados sintéticos.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const ID = "00000000-0000-4000-8000-00000000c0de";

test("PUT sap-code recusa formato inválido, tipo não textual e campo extra antes do banco", async () => {
  const { prisma, state } = untouchablePrisma();
  const app = server(prisma);
  try {
    for (const [id, payload] of [
      [ID, {}], [ID, { code: "001" }], [ID, { code: "00001" }], [ID, { code: "00a1" }], [ID, { code: "00 1" }],
      [ID, { code: 1000 }], [ID, { code: null }], [ID, { code: "0001", baseCnpj: "SAPA0001" }], ["nao-uuid", { code: "0001" }],
    ]) {
      const response = await app.inject({ method: "PUT", url: `/internal/v1/companies/${id}/sap-code`, headers: AUTH, payload });
      assert.equal(response.statusCode, 400, JSON.stringify([id, payload]));
      assert.equal(response.json().code, "INVALID");
    }
    assert.deepEqual(state.touched, []);
  } finally { await app.close(); }
});
