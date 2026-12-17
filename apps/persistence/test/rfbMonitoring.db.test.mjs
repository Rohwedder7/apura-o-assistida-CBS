// SPEC 06F-4 contra PostgreSQL real: GET /internal/v1/rfb-monitoring (somente leitura, uma transação RepeatableRead,
// sem lock nem evento). Somente dados sintéticos; nenhuma raiz, referência ou identificador sai no corpo.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, createDatabase, prismaCli, server, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
const ROOT = "MONA0001";
const TZ = "America/Sao_Paulo";
const ISCAS = [ROOT, "ref-mon-a", "ref-mon-b", "ref-mon-x", "ref-mon-y", "ref-mon-p", "corr-isca-sem-uso"];

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const read = () => app.inject({ method: "GET", url: "/internal/v1/rfb-monitoring", headers: AUTH });
const eventCount = async () => (await db(`SELECT count(*)::int AS n FROM "RfbEvent"`))[0].n;
const iso = (value) => (value === null ? null : new Date(value).toISOString());

async function job(environment, kind, state, finishedAgo = null) {
  await db(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload",
      "state", "leaseOwner", "leaseUntil", "finishedAt", "errorCode")
    VALUES (gen_random_uuid(), $1, $2, $3, gen_random_uuid()::text, repeat('a', 64), '{}'::jsonb, $4::text,
      CASE WHEN $4::text = 'RUNNING' THEN 'worker-mon' END,
      CASE WHEN $4::text = 'RUNNING' THEN now() + interval '1 minute' END,
      CASE WHEN $4::text IN ('SUCCEEDED', 'FAILED') THEN now() - $5::interval END,
      CASE WHEN $4::text = 'FAILED' THEN 'FALHA_X' END)`,
  [kind, environment, ROOT, state, finishedAgo ?? "0 seconds"]);
}

async function token(environment, credentialRef, ago) {
  await db(`INSERT INTO "RfbTokenReservation" ("id", "environment", "credentialRef", "holder", "outcome", "reservedAt",
      "resolvedAt") VALUES (gen_random_uuid(), $1, $2, 'worker-mon', 'ISSUED', now() - $3::interval, now())`,
  [environment, credentialRef, ago]);
}

let syncSeq = 0;
/** Reserva de abertura no bucket (ambiente, referência, fonte); dayOffset 0 = hoje no fuso da cota. */
async function opening(environment, credentialRef, feed, slot, { dayOffset = 0, suspendFor = null } = {}) {
  syncSeq += 1;
  const [{ id }] = await db(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed",
      "idempotencyKey", "state", "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, $4::"Feed", $5, 'SOLICITADA', now())
    RETURNING "id"::text`, [environment, credentialRef, ROOT, feed, `mon-${syncSeq}`]);
  const rejected = suspendFor !== null;
  await db(`INSERT INTO "QuotaReservation" ("id", "requestId", "environment", "credentialRef", "feed", "bucketDate",
      "quotaTz", "slot", "outcome", "suspendedUntil", "reservedAt", "resolvedAt")
    VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4::"Feed", (now() AT TIME ZONE $5)::date + $6::int, $5, $7,
      $8, CASE WHEN $9::interval IS NULL THEN NULL ELSE now() + $9::interval END, now(), now())`,
  [id, environment, credentialRef, feed, TZ, dayOffset, slot, rejected ? "REJECTED" : "ACCEPTED", suspendFor]);
}

async function evento(ambiente, tipo, resultado, codigo, correlationId) {
  const [{ id }] = await db(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "codigo",
      "resultado", "jobId", "empresaId", "atorId") VALUES ($1, 'worker', $2, $3, $4, $5, gen_random_uuid(),
      gen_random_uuid(), gen_random_uuid()) RETURNING "id"`, [correlationId, tipo, ambiente, codigo, resultado]);
  return id;
}

const EMPTY_ENV = {
  jobs: { naFila: 0, emExecucao: 0, concluidos24h: 0, falhas24h: 0 },
  aberturas: { limiteDiario: 2, usadasHoje: 0, cotasBloqueadas: 0, proximaLiberacaoEm: null },
  ultimoSucesso: null, ultimaFalha: null,
};

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_rfbmonitor");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

beforeEach(async () => {
  // RfbEvent é append-only (não se apaga); as demais tabelas da agregação começam vazias em cada teste.
  await db(`DELETE FROM "QuotaReservation"; DELETE FROM "Job"; DELETE FROM "SyncRequest"; DELETE FROM "RfbTokenReservation"`);
});

describe("SPEC 06F-4 · monitoramento da integração com a Receita", () => {
  test("base vazia = zeros e nulos; a leitura não cria evento nem escreve", async () => {
    const before = await eventCount();
    const response = await read();
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.deepEqual(Object.keys(body).sort(), ["ambientes", "geradoEm", "tokens"]);
    assert.ok(!Number.isNaN(Date.parse(body.geradoEm)));
    assert.deepEqual(body.ambientes, { homologacao: EMPTY_ENV, producao: EMPTY_ENV });
    assert.deepEqual(body.tokens, { limitePorHora: 2, reservasUltimaHora: 0, credenciaisNoLimite: 0, proximaLiberacaoEm: null });
    assert.equal(await eventCount(), before, "ler o monitoramento não gera evento");
  });

  test("jobs por ambiente e situação: só SYNC_FEED/RFB_TOKEN_TEST; 25 h e demo ficam fora", async () => {
    await job("homologacao", "SYNC_FEED", "QUEUED");
    await job("homologacao", "RFB_TOKEN_TEST", "QUEUED");
    await job("homologacao", "SYNC_FEED", "RUNNING");
    await job("homologacao", "SYNC_FEED", "SUCCEEDED", "1 hour");
    await job("homologacao", "RFB_TOKEN_TEST", "SUCCEEDED", "25 hours");
    await job("homologacao", "SYNC_FEED", "FAILED", "2 hours");
    await job("homologacao", "SAP_IMPORT", "QUEUED");
    await job("producao", "SYNC_FEED", "FAILED", "30 minutes");
    await job("producao", "SYNC_FEED", "FAILED", "25 hours");
    await job("demo", "SYNC_FEED", "QUEUED");
    await job("demo", "SYNC_FEED", "SUCCEEDED", "1 hour");
    const body = (await read()).json();
    assert.deepEqual(body.ambientes.homologacao.jobs, { naFila: 2, emExecucao: 1, concluidos24h: 1, falhas24h: 1 });
    assert.deepEqual(body.ambientes.producao.jobs, { naFila: 0, emExecucao: 0, concluidos24h: 0, falhas24h: 1 });
    assert.ok(!("demo" in body.ambientes));
  });

  test("tokens: a mesma referência em QAS e PRD conta uma credencial no limite; liberação = 2ª mais recente + 1 h", async () => {
    await token("homologacao", "ref-mon-a", "10 minutes");
    await token("producao", "ref-mon-a", "20 minutes");
    await token("homologacao", "ref-mon-b", "5 minutes");
    await token("producao", "ref-mon-b", "2 hours");
    const [{ expected }] = await db(`SELECT ("reservedAt" + interval '1 hour') AS expected FROM "RfbTokenReservation"
      WHERE "credentialRef" = 'ref-mon-a' AND "environment" = 'producao'`);
    const response = await read();
    const body = response.json();
    assert.deepEqual(body.tokens, {
      limitePorHora: 2, reservasUltimaHora: 3, credenciaisNoLimite: 1, proximaLiberacaoEm: iso(expected),
    });
    for (const isca of ISCAS) assert.ok(!response.body.includes(isca), `não expõe ${isca}`);
  });

  test("aberturas: bucket cheio, suspensão de outro dia e cheio+suspenso usam a regra de syncs.ts; demo fora", async () => {
    // QAS: X cheio hoje; Y suspenso por reserva de ontem; Z com espaço.
    await opening("homologacao", "ref-mon-x", "DEBITOS", 1);
    await opening("homologacao", "ref-mon-x", "DEBITOS", 2);
    await opening("homologacao", "ref-mon-y", "CREDITOS", 1, { dayOffset: -1, suspendFor: "3 hours" });
    await opening("homologacao", "ref-mon-z", "DEBITOS", 1);
    // Suspensão vencida não bloqueia.
    await opening("homologacao", "ref-mon-w", "DEBITOS", 1, { dayOffset: -2, suspendFor: "-1 hour" });
    // PRD: cheio hoje e suspenso (de ontem) além do próximo dia = libera no fim da suspensão.
    await opening("producao", "ref-mon-p", "DEBITOS", 1);
    await opening("producao", "ref-mon-p", "DEBITOS", 2);
    await opening("producao", "ref-mon-p", "DEBITOS", 1, { dayOffset: -1, suspendFor: "30 hours" });
    await opening("demo", "ref-mon-d", "DEBITOS", 1);
    await opening("demo", "ref-mon-d", "DEBITOS", 2);
    const [{ nextDay, suspY, suspP }] = await db(`SELECT
        ((date_trunc('day', now() AT TIME ZONE $1) + interval '1 day') AT TIME ZONE $1) AS "nextDay",
        (SELECT "suspendedUntil" FROM "QuotaReservation" WHERE "credentialRef" = 'ref-mon-y') AS "suspY",
        (SELECT "suspendedUntil" FROM "QuotaReservation" WHERE "credentialRef" = 'ref-mon-p'
          AND "suspendedUntil" IS NOT NULL) AS "suspP"`, [TZ]);
    const response = await read();
    const body = response.json();
    const qasRelease = new Date(Math.min(new Date(nextDay).getTime(), new Date(suspY).getTime())).toISOString();
    assert.deepEqual(body.ambientes.homologacao.aberturas,
      { limiteDiario: 2, usadasHoje: 3, cotasBloqueadas: 2, proximaLiberacaoEm: qasRelease });
    assert.deepEqual(body.ambientes.producao.aberturas,
      { limiteDiario: 2, usadasHoje: 2, cotasBloqueadas: 1, proximaLiberacaoEm: iso(suspP) });
    for (const isca of ISCAS) assert.ok(!response.body.includes(isca), `não expõe ${isca}`);
  });

  test("último sucesso e última falha por ambiente: tipos do contrato, CONFIG_ALTERADA ignorado, sem identificadores", async () => {
    await evento("homologacao", "TESTE_CONCLUIDO", "SUCESSO", "OK", "corr-mon-1");
    const ingestao = await evento("homologacao", "CONSULTA_INGERIDA", "SUCESSO", "PROMOVIDA", "corr-mon-2");
    await evento("homologacao", "CONSULTA_ESTADO", "SUCESSO", "OPENED", "corr-mon-3");
    const falha = await evento("homologacao", "CONSULTA_ESTADO", "FALHA", "DOWNLOAD_REJECTED", "corr-mon-4");
    await evento("homologacao", "CONFIG_ALTERADA", "SUCESSO", "AMBIENTE", "corr-mon-5");
    await evento("homologacao", "CREDENCIAL_ALTERADA", "FALHA", "GRAVACAO_DESCARTADA", "corr-mon-6");
    await evento("homologacao", "JOB_ADIADO", "FALHA", "RFB_429", "corr-mon-7");
    const prdFalha = await evento("producao", "JOB_FALHOU", "FALHA", "RFB_CONFIG_INDISPONIVEL", "corr-mon-8");
    await evento("producao", "TOKEN_DESFECHO", "PENDENTE", "RESERVED", "corr-mon-9");
    const before = await eventCount();
    const response = await read();
    const body = response.json();
    const [rows] = [await db(`SELECT "id", "ocorridoEm" FROM "RfbEvent" WHERE "id" = ANY($1::int[]) ORDER BY "id"`,
      [[ingestao, falha, prdFalha]])];
    const at = Object.fromEntries(rows.map((row) => [row.id, iso(row.ocorridoEm)]));
    assert.deepEqual(body.ambientes.homologacao.ultimoSucesso,
      { ocorridoEm: at[ingestao], tipo: "CONSULTA_INGERIDA", codigo: "PROMOVIDA", correlationId: "corr-mon-2" });
    assert.deepEqual(body.ambientes.homologacao.ultimaFalha,
      { ocorridoEm: at[falha], tipo: "CONSULTA_ESTADO", codigo: "DOWNLOAD_REJECTED", correlationId: "corr-mon-4" });
    assert.equal(body.ambientes.producao.ultimoSucesso, null);
    assert.deepEqual(body.ambientes.producao.ultimaFalha,
      { ocorridoEm: at[prdFalha], tipo: "JOB_FALHOU", codigo: "RFB_CONFIG_INDISPONIVEL", correlationId: "corr-mon-8" });
    assert.doesNotMatch(response.body, /jobId|empresaId|atorId|credentialRef|baseCnpj|ticket|host/i);
    assert.equal(await eventCount(), before, "ler o monitoramento não gera evento");
  });

  test("sem autenticação de serviço = 401; parâmetro desconhecido = 400", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/internal/v1/rfb-monitoring" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/internal/v1/rfb-monitoring?environment=demo", headers: AUTH }))
      .statusCode, 400);
  });
});
