// SPEC 06A (ADR 020) contra PostgreSQL real: vínculos por raiz lidos com a sessão, concessão/revogação com trilha na
// mesma transação, auditoria append-only e empresa + vínculo atômicos. Somente dados sintéticos.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
let admin;
let operador;

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const call = (method, route, payload, correlation = "corr-acesso-db") => app.inject({
  method, url: `/internal/v1${route}`, headers: { ...AUTH, "x-correlation-id": correlation }, payload,
});
const audits = () => db(`SELECT "acao", "baseCnpj", "userId"::text AS "userId", "alvoUserId"::text AS "alvoUserId",
  "papel", "resultado", "correlationId" FROM "AccessAudit" ORDER BY "id"`);

async function newUser(email, role) {
  const response = await call("POST", "/users", {
    email, name: "Usuário sintético", role, passwordHash: "scrypt$sintetico$00000000000000000000",
  });
  assert.equal(response.statusCode, 201, response.body);
  assert.deepEqual(response.json().acessos, []);
  return response.json().id;
}

async function sessionOf(userId, seed) {
  const tokenHash = sha(`sessao-${seed}`);
  const created = await call("POST", "/sessions", {
    userId, tokenHash, expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });
  assert.equal(created.statusCode, 201, created.body);
  return tokenHash;
}

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_acesso_rotas");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
  admin = await newUser("admin-acesso@sintetico.invalid", "ADMIN");
  operador = await newUser("op-acesso@sintetico.invalid", "OPERADOR");
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe("acesso por empresa (SPEC 06A)", () => {
  test("empresa nova vincula quem criou como OPERACAO, na mesma transação e com trilha", async () => {
    const created = await call("POST", "/companies", { cnpj: "ACEA0001000100", legalName: "Sintética A", grantToUserId: admin });
    assert.equal(created.statusCode, 201, created.body);
    assert.deepEqual(await db(`SELECT "userId"::text AS "userId", "baseCnpj", "papel" FROM "UserCompanyAccess"`),
      [{ userId: admin, baseCnpj: "ACEA0001", papel: "OPERACAO" }]);
    // Segunda filial da mesma raiz: vínculo já existe, nada muda (nem trilha nova).
    const filial = await call("POST", "/companies", { cnpj: "ACEA0001000200", legalName: "Sintética A filial", grantToUserId: admin });
    assert.equal(filial.statusCode, 201);
    assert.deepEqual((await audits()).map((row) => [row.acao, row.baseCnpj, row.alvoUserId, row.papel, row.correlationId]),
      [["CONCESSAO", "ACEA0001", admin, "OPERACAO", "corr-acesso-db"]]);
  });

  test("vínculo para usuário inexistente desfaz a empresa (atômico)", async () => {
    const response = await call("POST", "/companies", {
      cnpj: "ACEZ0001000100", legalName: "Sintética Z", grantToUserId: "00000000-0000-4000-8000-00000000dead",
    });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(await db(`SELECT "cnpj" FROM "Company" WHERE "cnpj" = 'ACEZ0001000100'`), []);
    assert.deepEqual(await db(`SELECT "baseCnpj" FROM "UserCompanyAccess" WHERE "baseCnpj" = 'ACEZ0001'`), []);
  });

  test("sessão, login e lista de usuários trazem os vínculos; revogação vale na leitura seguinte", async () => {
    const token = await sessionOf(operador, "op-1");
    const before = await call("GET", `/sessions/${token}`);
    assert.deepEqual(before.json().user.acessos, []);
    const granted = await call("PUT", `/access/${operador}/ACEA0001`, { papel: "LEITURA", actorUserId: admin }, "corr-conc");
    assert.equal(granted.statusCode, 200, granted.body);
    assert.equal(granted.json().papel, "LEITURA");
    assert.deepEqual((await call("GET", `/sessions/${token}`)).json().user.acessos, [{ baseCnpj: "ACEA0001", papel: "LEITURA" }]);
    const byEmail = (await call("GET", `/users/by-email/${encodeURIComponent("op-acesso@sintetico.invalid")}`)).json();
    assert.deepEqual(byEmail.acessos, [{ baseCnpj: "ACEA0001", papel: "LEITURA" }]);
    const users = (await call("GET", "/users")).json().users;
    assert.deepEqual(users.find((item) => item.id === operador).acessos, [{ baseCnpj: "ACEA0001", papel: "LEITURA" }]);
    assert.ok(users.every((item) => !("passwordHash" in item)));
    // Mesmo papel de novo: sem mudança e sem trilha nova.
    const count = (await audits()).length;
    assert.equal((await call("PUT", `/access/${operador}/ACEA0001`, { papel: "LEITURA", actorUserId: admin })).statusCode, 200);
    assert.equal((await audits()).length, count);
    const revoked = await call("DELETE", `/access/${operador}/ACEA0001?actorUserId=${admin}`, undefined, "corr-rev");
    assert.equal(revoked.statusCode, 204);
    assert.deepEqual((await call("GET", `/sessions/${token}`)).json().user.acessos, []);
    const tail = (await audits()).slice(-2).map((row) => [row.acao, row.userId, row.alvoUserId, row.papel, row.correlationId]);
    assert.deepEqual(tail, [["CONCESSAO", admin, operador, "LEITURA", "corr-conc"], ["REVOGACAO", admin, operador, null, "corr-rev"]]);
    // Revogar o que não existe: 204 sem trilha.
    assert.equal((await call("DELETE", `/access/${operador}/ACEA0001?actorUserId=${admin}`)).statusCode, 204);
    assert.equal((await audits()).length, count + 1);
  });

  test("raiz sem empresa = 422, usuário inexistente = 404, formato inválido = 400; nada gravado", async () => {
    const count = (await audits()).length;
    const semEmpresa = await call("PUT", `/access/${operador}/ACEX0001`, { papel: "OPERACAO", actorUserId: admin });
    assert.equal(semEmpresa.statusCode, 422);
    assert.equal(semEmpresa.json().code, "ROOT_WITHOUT_COMPANY");
    const fantasma = await call("PUT", "/access/00000000-0000-4000-8000-00000000beef/ACEA0001",
      { papel: "OPERACAO", actorUserId: admin });
    assert.equal(fantasma.statusCode, 404);
    for (const [route, body] of [
      [`/access/${operador}/acea0001`, { papel: "OPERACAO", actorUserId: admin }],
      [`/access/${operador}/ACEA0001`, { papel: "ADMIN", actorUserId: admin }],
      [`/access/${operador}/ACEA0001`, { papel: "OPERACAO" }],
    ]) assert.equal((await call("PUT", route, body)).statusCode, 400, route);
    assert.equal((await audits()).length, count);
    assert.deepEqual(await db(`SELECT 1 FROM "UserCompanyAccess" WHERE "userId" = $1`, [operador]), []);
  });

  test("GET /access lista raízes com razões e os vínculos; auditoria da API valida o formato", async () => {
    await call("PUT", `/access/${operador}/ACEA0001`, { papel: "OPERACAO", actorUserId: admin });
    const listed = (await call("GET", "/access")).json();
    assert.deepEqual(listed.empresas, [{ baseCnpj: "ACEA0001", razoes: ["Sintética A", "Sintética A filial"] }]);
    assert.deepEqual(listed.vinculos.map((item) => [item.userId, item.baseCnpj, item.papel]).sort(),
      [[admin, "ACEA0001", "OPERACAO"], [operador, "ACEA0001", "OPERACAO"]].sort());
    const ok = await call("POST", "/access-audit", {
      userId: operador, acao: "EXPORTACAO", environment: "homologacao", baseCnpj: "ACEA0001",
      recurso: "/api/v1/relatorios/exportacao", formato: "csv", resultado: "SUCESSO",
    }, "corr-exp");
    assert.equal(ok.statusCode, 201, ok.body);
    const last = (await audits()).at(-1);
    assert.deepEqual([last.acao, last.correlationId], ["EXPORTACAO", "corr-exp"]);
    for (const body of [
      { userId: operador, acao: "CONCESSAO", baseCnpj: "ACEA0001", resultado: "SUCESSO" },
      { userId: operador, acao: "DETALHE", baseCnpj: "ACEA0001000100", resultado: "SUCESSO" },
      { userId: operador, acao: "DETALHE", baseCnpj: "ACEA0001", recurso: "/api/v1/x?chave=1", resultado: "SUCESSO" },
    ]) assert.equal((await call("POST", "/access-audit", body)).statusCode, 400, JSON.stringify(body));
  });
});
