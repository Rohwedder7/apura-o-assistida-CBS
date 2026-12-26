// Sessão e token interno, sem banco: o Prisma é um substituto em memória. Somente dados sintéticos.
// Citado pelo modelo de ameaças da raiz: renomear um teste exige atualizar harness/check_threat_model.py.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTH, TOKEN, server, sha, untouchablePrisma } from "./helpers.mjs";

const USER_ID = "00000000-0000-4000-8000-00000000a001";
const HOUR = 3_600_000;

/** Guarda sessões pelo hash; `active` é o estado do usuário no momento da leitura. */
function sessionPrisma({ active = true } = {}) {
  const sessions = new Map();
  const user = {
    id: USER_ID, email: "sessao@exemplo.test", name: "Sessão Sintética", role: "OPERADOR", active,
    createdAt: new Date("2026-12-01T12:00:00.000Z"), companyAccess: [],
  };
  const prisma = {
    session: {
      create: async ({ data }) => { sessions.set(data.tokenHash, data); return { id: data.userId }; },
      findUnique: async ({ where }) => {
        const found = sessions.get(where.tokenHash);
        return found ? { expiresAt: found.expiresAt, user } : null;
      },
      deleteMany: async ({ where }) => ({ count: Number(sessions.delete(where.tokenHash)) }),
    },
  };
  return { prisma, sessions };
}

async function open(app, tokenHash, expiresAt) {
  const response = await app.inject({
    method: "POST", url: "/internal/v1/sessions", headers: AUTH,
    payload: { userId: USER_ID, tokenHash, expiresAt: new Date(expiresAt).toISOString() },
  });
  assert.equal(response.statusCode, 201, response.body);
}

const read = (app, tokenHash) => app.inject({ method: "GET", url: `/internal/v1/sessions/${tokenHash}`, headers: AUTH });

test("token interno ausente ou errado responde 401 sem tocar no banco", async () => {
  const { prisma, state } = untouchablePrisma();
  const app = server(prisma);
  try {
    const sameLength = `${TOKEN.slice(0, -1)}${TOKEN.endsWith("0") ? "1" : "0"}`;
    for (const authorization of [
      undefined, "", "Bearer", "Bearer ", `Bearer ${sameLength}`, `Bearer ${TOKEN}0`, `Bearer ${TOKEN.slice(0, -1)}`,
      `bearer ${TOKEN}`, `Basic ${TOKEN}`, TOKEN,
    ]) {
      const headers = authorization === undefined ? {} : { authorization };
      for (const [method, url] of [
        ["GET", "/internal/v1/users"], ["GET", `/internal/v1/sessions/${sha("sessao")}`], ["GET", "/internal/v1/readiness"],
      ]) {
        const response = await app.inject({ method, url, headers });
        assert.equal(response.statusCode, 401, `${method} ${url}`);
        assert.deepEqual(response.json(), { code: "UNAUTHORIZED" });
      }
    }
    assert.deepEqual(state.touched, []);
  } finally { await app.close(); }
});

test("sessão vencida responde 404 e a vigente responde 200", async () => {
  const { prisma } = sessionPrisma();
  const app = server(prisma);
  try {
    await open(app, sha("vigente"), Date.now() + HOUR);
    await open(app, sha("vencida"), Date.now() - 1);
    const valid = await read(app, sha("vigente"));
    assert.equal(valid.statusCode, 200);
    assert.equal(valid.json().user.id, USER_ID);
    const expired = await read(app, sha("vencida"));
    assert.equal(expired.statusCode, 404);
    assert.deepEqual(expired.json(), { code: "NOT_FOUND" });
  } finally { await app.close(); }
});

test("sessão de usuário inativo responde 404", async () => {
  const { prisma } = sessionPrisma({ active: false });
  const app = server(prisma);
  try {
    await open(app, sha("inativo"), Date.now() + HOUR);
    const response = await read(app, sha("inativo"));
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.json(), { code: "NOT_FOUND" });
  } finally { await app.close(); }
});

test("logout remove só a sessão encerrada e a leitura seguinte responde 404", async () => {
  const { prisma, sessions } = sessionPrisma();
  const app = server(prisma);
  try {
    await open(app, sha("encerrada"), Date.now() + HOUR);
    await open(app, sha("outra"), Date.now() + HOUR);
    assert.equal((await read(app, sha("encerrada"))).statusCode, 200);
    const logout = await app.inject({ method: "DELETE", url: `/internal/v1/sessions/${sha("encerrada")}`, headers: AUTH });
    assert.equal(logout.statusCode, 204);
    assert.equal((await read(app, sha("encerrada"))).statusCode, 404);
    assert.equal((await read(app, sha("outra"))).statusCode, 200);
    assert.deepEqual([...sessions.keys()], [sha("outra")]);
  } finally { await app.close(); }
});
