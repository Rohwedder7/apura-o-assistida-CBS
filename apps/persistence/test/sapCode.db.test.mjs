// SPEC 03C F2 contra PostgreSQL real: um código SAP por raiz e uma raiz por código, inclusive em concorrência.
// Somente dados sintéticos.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, createDatabase, prismaCli, server, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
const ids = {};

const rows = () => withClient(pg, url, async (client) => (await client.query(
  `SELECT "code", "baseCnpj" FROM "SapCompanyCode" ORDER BY "baseCnpj"`)).rows);
const call = (method, route, payload) => app.inject({ method, url: `/internal/v1${route}`, headers: AUTH, payload });
const put = (id, code) => call("PUT", `/companies/${id}/sap-code`, { code });

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_codigo_sap_rotas");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
  for (const [name, cnpj] of [["a", "SAPA0001000100"], ["filialA", "SAPA0001000200"], ["b", "SAPB0001000100"],
    ["c", "SAPC0001000100"], ["d", "SAPD0001000100"]]) {
    const created = await call("POST", "/companies", { cnpj, legalName: `Sintética ${name}` });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().sapCode, null);
    ids[name] = created.json().id;
  }
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe("código SAP por empresa (SPEC 03C F2)", () => {
  test("0001 preserva os zeros, vale para matriz e filiais e aparece na filial criada depois", async () => {
    const saved = await put(ids.a, "0001");
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json(), { baseCnpj: "SAPA0001", sapCode: "0001" });
    const { companies } = (await call("GET", "/companies")).json();
    const code = (id) => companies.find((company) => company.id === id).sapCode;
    assert.deepEqual([code(ids.a), code(ids.filialA), code(ids.b)], ["0001", "0001", null]);
    const nova = await call("POST", "/companies", { cnpj: "SAPA0001000300", legalName: "Sintética nova filial" });
    assert.equal(nova.json().sapCode, "0001");
  });

  test("alterar troca a única linha da raiz e libera o código anterior; repetir é idempotente", async () => {
    assert.equal((await put(ids.filialA, "0A01")).statusCode, 200);
    assert.deepEqual(await rows(), [{ code: "0A01", baseCnpj: "SAPA0001" }]);
    const updatedAt = () => prisma.sapCompanyCode.findUniqueOrThrow({ where: { baseCnpj: "SAPA0001" } })
      .then((row) => row.updatedAt.toISOString());
    const antes = await updatedAt();
    assert.equal((await put(ids.a, "0A01")).statusCode, 200);
    assert.equal(await updatedAt(), antes, "mesmo código não regrava");
    assert.equal((await put(ids.b, "0001")).statusCode, 200, "o código liberado pode ser usado por outra raiz");
  });

  test("código de outra raiz = 409 sem dizer de quem, e nada muda; empresa inexistente = 404", async () => {
    const antes = await rows();
    const novo = await put(ids.c, "0001");
    assert.equal(novo.statusCode, 409);
    assert.deepEqual(novo.json(), { code: "SAP_CODE_EXISTS" });
    const troca = await put(ids.a, "0001");
    assert.deepEqual([troca.statusCode, troca.json()], [409, { code: "SAP_CODE_EXISTS" }]);
    assert.equal((await put("00000000-0000-4000-8000-00000000dead", "0009")).statusCode, 404);
    assert.deepEqual(await rows(), antes);
  });

  test("duas raízes disputam o mesmo código ao mesmo tempo: uma grava, a outra recebe 409", async () => {
    for (let round = 0; round < 10; round += 1) {
      const code = `C${String(round).padStart(3, "0")}`;
      const status = (await Promise.all([put(ids.c, code), put(ids.d, code)])).map((item) => item.statusCode).sort();
      assert.deepEqual(status, [200, 409], code);
      assert.equal((await rows()).filter((row) => row.code === code).length, 1);
    }
  });

  test("a mesma raiz em paralelo: mesmo código dá 200 nas duas; trocas cruzadas nunca dão 500", async () => {
    await withClient(pg, url, (client) => client.query(`DELETE FROM "SapCompanyCode"`));
    const same = await Promise.all([put(ids.a, "0100"), put(ids.filialA, "0100")]);
    assert.deepEqual(same.map((item) => item.statusCode), [200, 200]);
    assert.deepEqual(await rows(), [{ code: "0100", baseCnpj: "SAPA0001" }]);
    assert.equal((await put(ids.b, "0200")).statusCode, 200);
    const cross = await Promise.all([put(ids.a, "0200"), put(ids.b, "0100")]);
    assert.deepEqual(cross.map((item) => item.statusCode), [409, 409]);
    assert.deepEqual(await rows(), [{ code: "0100", baseCnpj: "SAPA0001" }, { code: "0200", baseCnpj: "SAPB0001" }]);
  });
});
