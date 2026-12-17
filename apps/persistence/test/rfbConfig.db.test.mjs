// SPEC 06F-1 (ADR 018) contra PostgreSQL real: configuração da Receita append-only, troca de ambiente e versão do job.
// Somente dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, FIXTURES_DIR, claim, createDatabase, createSync, enqueue, jobBody, prismaCli, server, syncBody,
  withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let userId;

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const get = (route) => app.inject({ method: "GET", url: `/internal/v1/rfb-config${route}`, headers: AUTH });
const switchTo = (environment, expectedVersion) => app.inject({
  method: "POST", url: "/internal/v1/rfb-config/environment", headers: AUTH,
  payload: { environment, expectedVersion, actorUserId: userId },
});
const current = async () => (await get("/current")).json();
/** Troca para o ambiente pedido a partir da versão vigente e devolve a versão resultante. */
const activate = async (environment) => (await switchTo(environment, (await current()).version)).json();
const count = async (table) => (await db(`SELECT count(*)::int AS n FROM "${table}"`))[0].n;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_rfbconfig");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
  [{ id: userId }] = await db(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role", "updatedAt")
    VALUES (gen_random_uuid(), 'admin@sintetico.invalid', 'Admin sintético', $1, 'ADMIN', now()) RETURNING "id"::text`,
  ["x".repeat(40)]);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe("SPEC 06F-1 · versões da configuração", () => {
  test("seed v1: QAS ativo, caminhos padrão, sem host, sem ator; a linha tem só os campos do contrato", async () => {
    const response = await get("/current");
    assert.equal(response.statusCode, 200, response.body);
    const { createdAt, ...row } = response.json();
    assert.match(createdAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    assert.deepEqual(row, {
      version: 1, activeEnvironment: "homologacao", homologacaoApiPath: "/prr-apuracao-cbs/v2",
      homologacaoTokenPath: "/token", producaoApiPath: "/apuracao-cbs/v2", producaoTokenPath: "/token",
      homologacaoDownloadHosts: [], producaoDownloadHosts: [], change: "SEED", actorUserId: null,
      subjectEnvironment: null, subjectHost: null,
    });
    assert.deepEqual((await get("/versions/1")).json(), response.json());
    assert.equal((await get("/versions/999")).statusCode, 404);
  });

  test("trocar cria versão nova; repetir o ambiente não cria; versão velha = 409", async () => {
    const before = await current();
    const switched = await switchTo("producao", before.version);
    assert.equal(switched.statusCode, 201, switched.body);
    assert.equal(switched.json().version, before.version + 1);
    assert.equal(switched.json().activeEnvironment, "producao");
    assert.equal(switched.json().change, "AMBIENTE");
    assert.equal(switched.json().actorUserId, userId);
    assert.equal(switched.json().subjectEnvironment, "producao");
    const same = await switchTo("producao", switched.json().version);
    assert.equal(same.statusCode, 200);
    assert.equal(same.json().version, switched.json().version);
    const stale = await switchTo("homologacao", before.version);
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "CONFIG_DESATUALIZADA");
    assert.equal((await current()).version, switched.json().version);
  });

  test("duas trocas simultâneas sobre a mesma versão: só uma grava", async () => {
    const { version, activeEnvironment } = await activate("homologacao");
    assert.equal(activeEnvironment, "homologacao");
    const results = await Promise.all([switchTo("producao", version), switchTo("producao", version)]);
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal((await current()).version, version + 1);
  });

  test("ambiente fora do conjunto, demo ou campo extra = 400", async () => {
    const { version } = await current();
    for (const environment of ["demo", "qas", ""]) assert.equal((await switchTo(environment, version)).statusCode, 400);
  });

  test("UPDATE, DELETE e TRUNCATE são recusados pelo banco", async () => {
    for (const sql of [
      `UPDATE "RfbConfigVersion" SET "activeEnvironment" = 'producao'`,
      `DELETE FROM "RfbConfigVersion"`, `TRUNCATE "RfbConfigVersion"`,
    ]) await assert.rejects(db(sql), (error) => error.code === "55000", sql);
  });

  test("CHECKs recusam caminho adulterado, host inválido e versão sem ator", async () => {
    const insert = (overrides) => {
      const row = {
        version: 9000, activeEnvironment: "homologacao", homologacaoApiPath: "/prr-apuracao-cbs/v2",
        homologacaoTokenPath: "/token", producaoApiPath: "/apuracao-cbs/v2", producaoTokenPath: "/token",
        homologacaoDownloadHosts: [], producaoDownloadHosts: [], change: "AMBIENTE", actorUserId: userId, ...overrides,
      };
      const names = Object.keys(row);
      return db(`INSERT INTO "RfbConfigVersion" (${names.map((n) => `"${n}"`).join(",")})
        VALUES (${names.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
    };
    for (const bad of [
      { activeEnvironment: "demo" }, { homologacaoApiPath: "https://evil.example/x" },
      { homologacaoApiPath: "/apuracao-cbs/v2" }, { producaoApiPath: "/apuracao-cbs/v2/../x" },
      { homologacaoTokenPath: "//evil.example/token" }, { producaoTokenPath: "/token?x=1" },
      { homologacaoDownloadHosts: ["a.example", "com,virgula.example"] }, { producaoDownloadHosts: ["10.0.0.1"] },
      { producaoDownloadHosts: ["objetos.internal"] }, { change: "OUTRA" }, { actorUserId: null },
    ]) await assert.rejects(insert(bad), (error) => error.code === "23514", JSON.stringify(bad));
  });
});

describe("SPEC 06F-1 · versão fixada no job", () => {
  const real = (overrides) => jobBody({
    environment: "homologacao", baseCnpj: "99900001", payload: { feed: "DEBITOS" }, ...overrides,
  });
  const realSync = (overrides) => syncBody({ environment: "homologacao", baseCnpj: "99900001", ...overrides });

  test("job grava a versão vigente e o claim a devolve", async () => {
    const { version } = await activate("homologacao");
    const created = await enqueue(app, real({ idempotencyKey: "v-job-1", configVersion: version }));
    assert.equal(created.statusCode, 201, created.body);
    const [row] = await db(`SELECT "configVersion" FROM "Job" WHERE "id" = $1`, [created.json().id]);
    assert.equal(row.configVersion, version);
    const claimed = await claim(app, {
      workerId: "worker-sintetico-1", kinds: ["SYNC_FEED"], environment: "homologacao", baseCnpj: "99900001",
    });
    assert.equal(claimed.statusCode, 200, claimed.body);
    assert.equal(claimed.json().configVersion, version);
  });

  test("versão velha ou ambiente diferente do ativo = 409 sem job; repetição idempotente continua 200", async () => {
    const { version } = await activate("homologacao");
    const body = real({ idempotencyKey: "v-job-2", configVersion: version });
    const first = await enqueue(app, body);
    assert.equal(first.statusCode, 201, first.body);
    const wrong = await enqueue(app, real({ idempotencyKey: "v-job-3", environment: "producao", configVersion: version }));
    assert.equal(wrong.statusCode, 409);
    assert.equal(wrong.json().code, "CONFIG_DESATUALIZADA");
    await activate("producao");
    const jobs = await count("Job");
    const stale = await enqueue(app, real({ idempotencyKey: "v-job-4", configVersion: version }));
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "CONFIG_DESATUALIZADA");
    assert.equal(await count("Job"), jobs);
    const repeated = await enqueue(app, body);
    assert.equal(repeated.statusCode, 200, repeated.body);
    assert.equal(repeated.json().id, first.json().id);
  });

  test("sincronização: grava a versão nos dois registros; versão velha não cria solicitação nem job", async () => {
    const { version } = await activate("homologacao");
    const body = realSync({ idempotencyKey: "v-sync-1", configVersion: version });
    const created = await createSync(app, body);
    assert.equal(created.statusCode, 201, created.body);
    const [row] = await db(`SELECT s."configVersion" AS "sync", j."configVersion" AS "job" FROM "SyncRequest" s
      JOIN "Job" j ON j."syncRequestId" = s."id" WHERE s."id" = $1`, [created.json().requestId]);
    assert.deepEqual(row, { sync: version, job: version });
    await activate("producao");
    const [requests, jobs] = [await count("SyncRequest"), await count("Job")];
    const stale = await createSync(app, realSync({ idempotencyKey: "v-sync-2", configVersion: version }));
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "CONFIG_DESATUALIZADA");
    assert.deepEqual([await count("SyncRequest"), await count("Job")], [requests, jobs]);
    assert.equal((await createSync(app, body)).statusCode, 200);
  });

  test("demo sem versão continua aceito e grava nulo", async () => {
    const created = await enqueue(app, jobBody({ idempotencyKey: "v-demo-1" }));
    assert.equal(created.statusCode, 201, created.body);
    const [row] = await db(`SELECT "configVersion" FROM "Job" WHERE "id" = $1`, [created.json().id]);
    assert.equal(row.configVersion, null);
  });
});

describe("SPEC 06F-1 · rollback", () => {
  test("rollback-0014 remove a configuração e as colunas; a migration reaplica com o seed", async () => {
    const target = await createDatabase(pg, "cbs_rfbconfig_rollback");
    assert.equal(prismaCli(["migrate", "deploy"], target).status, 0);
    await withClient(pg, target, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      const columns = await client.query(`SELECT count(*)::int AS n FROM information_schema.columns
        WHERE "column_name" = 'configVersion' OR "table_name" = 'RfbConfigVersion'`);
      assert.equal(columns.rows[0].n, 0);
    });
    const again = prismaCli(["migrate", "deploy"], target);
    assert.equal(again.status, 0, again.output);
    await withClient(pg, target, async (client) => {
      const rows = await client.query(`SELECT "version" FROM "RfbConfigVersion"`);
      assert.deepEqual(rows.rows, [{ version: 1 }]);
    });
  });
});

// ---- SPEC 06F-2 · caminhos, hosts autorizados (com wake), pendentes e histórico ----

const write = (route, payload) => app.inject({
  method: "POST", url: `/internal/v1/rfb-config${route}`, headers: AUTH, payload: { actorUserId: userId, ...payload },
});
const setPaths = (environment, apiPath, tokenPath, expectedVersion) =>
  write("/paths", { environment, apiPath, tokenPath, expectedVersion });
const authorize = (environment, host, expectedVersion) => write("/hosts/authorize", { environment, host, expectedVersion });
const revokeHost = (environment, host, expectedVersion) => write("/hosts/revoke", { environment, host, expectedVersion });
let hostSeq = 0;

/** Solicitação real CONCLUIDA cujo job espera o host `host` (como o worker deixa depois de DOWNLOAD_RETRY). */
async function waitingOnHost(environment, host) {
  hostSeq += 1;
  const created = await createSync(app, syncBody({
    environment, baseCnpj: `9991${String(hostSeq).padStart(4, "0")}`, credentialRef: `cred-host-${hostSeq}`,
    idempotencyKey: `host-${hostSeq}`,
  }));
  assert.equal(created.statusCode, 201, created.body);
  const { requestId, jobId } = created.json();
  await db(`UPDATE "SyncRequest" SET "state" = 'CONCLUIDA', "ticket" = $2, "remoteOpenedAt" = now(),
    "concludedAt" = now(), "downloadHost" = $3, "errorCode" = 'RFB_HOST_DOWNLOAD_NAO_CONFIRMADO',
    "nextAttemptAt" = now() + interval '900 seconds' WHERE "id" = $1`, [requestId, `tiq-host-${hostSeq}`, host]);
  await db(`UPDATE "Job" SET "errorCode" = 'RFB_HOST_DOWNLOAD_NAO_CONFIRMADO', "retryable" = true,
    "nextAttemptAt" = now() + interval '900 seconds' WHERE "id" = $1`, [jobId]);
  return { requestId, jobId };
}

const due = async (jobId) => (await db(`SELECT j."nextAttemptAt" <= now() AS "job", s."nextAttemptAt" <= now() AS "sync"
  FROM "Job" j JOIN "SyncRequest" s ON s."id" = j."syncRequestId" WHERE j."id" = $1`, [jobId]))[0];

const MALICIOUS_PATHS = [
  "//evil.example/token", "@evil.example/token", "https://evil.example/token", "/../token", "/x/../token",
  "/%2f/token", "/a%2Fb/token", "\\token", "/token\r\nX: 1", "/token?x=1", "/token#x", "/TOKEN", "token", "",
];

describe("SPEC 06F-2 · caminhos por ambiente", () => {
  test("editar caminhos cria versão ENDERECOS com sujeito; repetir o mesmo valor = 200 sem versão nova", async () => {
    const { version } = await current();
    const changed = await setPaths("homologacao", "/prr-apuracao-cbs/v3", "/oauth2/token", version);
    assert.equal(changed.statusCode, 201, changed.body);
    const row = changed.json();
    assert.equal(row.version, version + 1);
    assert.equal(row.change, "ENDERECOS");
    assert.equal(row.subjectEnvironment, "homologacao");
    assert.equal(row.homologacaoApiPath, "/prr-apuracao-cbs/v3");
    assert.equal(row.homologacaoTokenPath, "/oauth2/token");
    assert.equal(row.producaoApiPath, "/apuracao-cbs/v2", "o outro ambiente fica intacto");
    const same = await setPaths("homologacao", "/prr-apuracao-cbs/v3", "/oauth2/token", row.version);
    assert.equal(same.statusCode, 200);
    assert.equal(same.json().version, row.version);
    const back = await setPaths("homologacao", "/prr-apuracao-cbs/v2", "/token", row.version);
    assert.equal(back.statusCode, 201, back.body);
  });

  test("tabela maliciosa de caminhos: 422 PATH_INVALID sem versão nova (token e API, nos dois ambientes)", async () => {
    const { version } = await current();
    for (const bad of MALICIOUS_PATHS) {
      for (const environment of ["homologacao", "producao"]) {
        const token = await setPaths(environment, environment === "producao" ? "/apuracao-cbs/v2" : "/prr-apuracao-cbs/v2",
          bad, version);
        assert.equal(token.statusCode, 422, `${JSON.stringify(bad)}: ${token.body}`);
        assert.equal(token.json().code, "PATH_INVALID");
        const api = await setPaths(environment, bad, "/token", version);
        assert.equal(api.statusCode, 422, `${JSON.stringify(bad)}: ${api.body}`);
      }
    }
    for (const crossed of [["homologacao", "/apuracao-cbs/v2"], ["producao", "/prr-apuracao-cbs/v2"],
      ["producao", "/apuracao-cbs/v0"], ["producao", "/apuracao-cbs/v100"]]) {
      assert.equal((await setPaths(crossed[0], crossed[1], "/token", version)).statusCode, 422, crossed.join(" "));
    }
    assert.equal((await current()).version, version);
  });

  test("versão base velha = 409; duas escritas com a mesma versão base = uma vence", async () => {
    const { version } = await current();
    const results = await Promise.all([
      setPaths("producao", "/apuracao-cbs/v3", "/token", version),
      setPaths("producao", "/apuracao-cbs/v4", "/token", version),
    ]);
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal((await current()).version, version + 1);
    const stale = await setPaths("producao", "/apuracao-cbs/v2", "/token", version);
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "CONFIG_DESATUALIZADA");
    await setPaths("producao", "/apuracao-cbs/v2", "/token", version + 1);
  });

  test("ator que não é ADMIN ativo = 409 ACTOR_INVALID sem versão nova", async () => {
    const [{ id: operator }] = await db(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role", "updatedAt")
      VALUES (gen_random_uuid(), 'op@sintetico.invalid', 'Operador sintético', $1, 'OPERADOR', now()) RETURNING "id"::text`,
    ["x".repeat(40)]);
    const { version } = await current();
    const refused = await app.inject({ method: "POST", url: "/internal/v1/rfb-config/paths", headers: AUTH, payload: {
      environment: "producao", apiPath: "/apuracao-cbs/v7", tokenPath: "/token", expectedVersion: version,
      actorUserId: operator,
    } });
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().code, "ACTOR_INVALID");
    assert.equal((await current()).version, version);
  });
});

describe("SPEC 06F-2 · hosts de download", () => {
  test("host não observado no ambiente, IP observado, sufixo interno ou o host da API = 422 sem versão nova", async () => {
    await waitingOnHost("producao", "so-producao.sintetico.example");
    await waitingOnHost("homologacao", "10.0.0.7");
    const { version } = await current();
    for (const [environment, host] of [
      ["homologacao", "nunca-visto.sintetico.example"], ["homologacao", "so-producao.sintetico.example"],
      ["homologacao", "10.0.0.7"], ["homologacao", "objetos.internal"], ["homologacao", "api.receitafederal.gov.br"],
      ["homologacao", "*.sintetico.example"], ["homologacao", "Maiusculo.Example"],
    ]) {
      const refused = await authorize(environment, host, version);
      assert.equal(refused.statusCode, 422, `${host}: ${refused.body}`);
      assert.equal(refused.json().code, "HOST_NOT_OBSERVED");
    }
    assert.equal((await current()).version, version);
  });

  test("autorizar acorda na mesma transação só os jobs daquele ambiente e host", async () => {
    const host = "objetos-wake.sintetico.example";
    const alvo = await waitingOnHost("homologacao", host);
    const outroHost = await waitingOnHost("homologacao", "outro-wake.sintetico.example");
    const outroAmbiente = await waitingOnHost("producao", host);
    const { version } = await current();
    const authorized = await authorize("homologacao", host, version);
    assert.equal(authorized.statusCode, 201, authorized.body);
    const row = authorized.json();
    assert.equal(row.change, "HOST_AUTORIZADO");
    assert.equal(row.subjectEnvironment, "homologacao");
    assert.equal(row.subjectHost, host);
    assert.ok(row.homologacaoDownloadHosts.includes(host));
    assert.ok(!row.producaoDownloadHosts.includes(host));
    assert.deepEqual(await due(alvo.jobId), { job: true, sync: true });
    assert.deepEqual(await due(outroHost.jobId), { job: false, sync: false });
    assert.deepEqual(await due(outroAmbiente.jobId), { job: false, sync: false });
    const [job] = await db(`SELECT "state", "errorCode" FROM "Job" WHERE "id" = $1`, [alvo.jobId]);
    assert.deepEqual(job, { state: "QUEUED", errorCode: "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO" });
    const again = await authorize("homologacao", host, row.version);
    assert.equal(again.statusCode, 200, "já autorizado: sem versão nova");
    assert.equal(again.json().version, row.version);
  });

  test("revogar remove da lista (versão HOST_REVOGADO); revogar o que não está = 200 sem versão", async () => {
    const host = "objetos-revoga.sintetico.example";
    await waitingOnHost("producao", host);
    const authorized = (await authorize("producao", host, (await current()).version)).json();
    const revoked = await revokeHost("producao", host, authorized.version);
    assert.equal(revoked.statusCode, 201, revoked.body);
    assert.equal(revoked.json().change, "HOST_REVOGADO");
    assert.equal(revoked.json().subjectHost, host);
    assert.ok(!revoked.json().producaoDownloadHosts.includes(host));
    const none = await revokeHost("producao", host, revoked.json().version);
    assert.equal(none.statusCode, 200);
    assert.equal(none.json().version, revoked.json().version);
  });

  test("limite de 16 hosts por ambiente = 409 HOST_LIMIT", async () => {
    let { version } = await current();
    const before = (await current()).producaoDownloadHosts.length;
    for (let index = before; index < 16; index += 1) {
      const host = `limite-${index}.sintetico.example`;
      await waitingOnHost("producao", host);
      const ok = await authorize("producao", host, version);
      assert.equal(ok.statusCode, 201, ok.body);
      version = ok.json().version;
    }
    await waitingOnHost("producao", "limite-extra.sintetico.example");
    const refused = await authorize("producao", "limite-extra.sintetico.example", version);
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().code, "HOST_LIMIT");
    // Libera a lista para os testes seguintes.
    for (const host of (await current()).producaoDownloadHosts) {
      version = (await revokeHost("producao", host, version)).json().version;
    }
  });

  test("observados: DISTINCT por ambiente com autorizado, autorizável e quantos aguardam", async () => {
    const host = "observado.sintetico.example";
    await waitingOnHost("homologacao", host);
    await waitingOnHost("homologacao", host);
    const response = await get("/hosts/observed?environment=homologacao");
    assert.equal(response.statusCode, 200, response.body);
    const hosts = response.json().hosts;
    assert.deepEqual(hosts.find((item) => item.host === host),
      { host, authorized: false, authorizable: true, waiting: 2 });
    assert.deepEqual(hosts.find((item) => item.host === "10.0.0.7"),
      { host: "10.0.0.7", authorized: false, authorizable: false, waiting: 1 });
    assert.ok(!hosts.some((item) => item.host === "so-producao.sintetico.example"), "só o ambiente pedido");
    assert.ok(hosts.find((item) => item.host === "objetos-wake.sintetico.example").authorized);
    assert.equal((await get("/hosts/observed?environment=demo")).statusCode, 400);
  });
});

describe("SPEC 06F-2 · pendentes e histórico", () => {
  test("pendentes por ambiente real contam QUEUED e RUNNING, nunca demo", async () => {
    const counts = async () => (await get("/pending")).json();
    const before = await counts();
    assert.deepEqual(Object.keys(before).sort(), ["homologacao", "producao"]);
    await enqueue(app, jobBody({ idempotencyKey: "pend-demo" }));
    await waitingOnHost("producao", "pendente.sintetico.example");
    const after = await counts();
    assert.equal(after.producao, before.producao + 1);
    assert.equal(after.homologacao, before.homologacao);
  });

  test("histórico decrescente com nome do autor, sujeito e cursor", async () => {
    const page = await get("/history?limit=2");
    assert.equal(page.statusCode, 200, page.body);
    const { items, next } = page.json();
    assert.equal(items.length, 2);
    assert.ok(items[0].version > items[1].version);
    assert.deepEqual(Object.keys(items[0]).sort(), [
      "activeEnvironment", "actorName", "change", "createdAt", "subjectEnvironment", "subjectHost", "version",
    ]);
    assert.equal(items[0].actorName, "Admin sintético");
    assert.equal(next, items[1].version);
    const rest = (await get(`/history?before=${next}&limit=50`)).json();
    assert.ok(rest.items.every((item) => item.version < next));
    const last = rest.items.at(-1);
    assert.deepEqual([last.version, last.change, last.actorName], [1, "SEED", null]);
    for (const bad of ["limit=0", "limit=51", "before=0", "before=x"]) {
      assert.equal((await get(`/history?${bad}`)).statusCode, 400, bad);
    }
  });
});
