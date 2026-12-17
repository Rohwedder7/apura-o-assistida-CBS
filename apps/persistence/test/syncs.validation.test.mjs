// Contrato de entrada das rotas de sincronização (SPEC 02A) sem banco: o Prisma stub falha se for tocado.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, syncBody, untouchablePrisma } from "./helpers.mjs";

const JOB_ID = "00000000-0000-4000-8000-0000000000cc";
const MARKER = "MARCADOR-SINTETICO-02A";
const CORRELATION = /^[A-Za-z0-9._:-]{1,64}$/;
let current;

function setup(opts) {
  current = untouchablePrisma();
  return server(current.prisma, opts);
}

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(method, url, payload, headers = AUTH) {
  const app = setup();
  const response = await app.inject({ method, url, headers, payload });
  await app.close();
  return response;
}

function invalid(response) {
  assert.equal(response.statusCode, 400, response.body);
  const body = response.json();
  assert.deepEqual(Object.keys(body).sort(), ["code", "correlationId"]);
  assert.equal(body.code, "INVALID");
  assert.match(body.correlationId, CORRELATION);
  assert.ok(!response.body.includes(MARKER), "resposta ecoou a entrada");
}

const lease = (extra = {}) => ({ leaseOwner: "worker-sintetico-1", version: 1, ...extra });

describe("buildServer · opções de cota", () => {
  test("fuso inválido ou limite fora de 1..4 impedem a montagem", () => {
    const { prisma } = untouchablePrisma();
    for (const quota of [
      { timezone: "Fuso/Inexistente", dailyLimit: 2 }, { timezone: "", dailyLimit: 2 },
      { timezone: "America/Sao_Paulo; DROP", dailyLimit: 2 },
      { timezone: "America/Sao_Paulo", dailyLimit: 0 }, { timezone: "America/Sao_Paulo", dailyLimit: 5 },
      { timezone: "America/Sao_Paulo", dailyLimit: 1.5 },
    ]) {
      assert.throws(() => server(prisma, { quota }), /CBS_QUOTA/);
    }
    assert.doesNotThrow(() => server(prisma, { quota: { timezone: "UTC", dailyLimit: 4 } }));
    assert.doesNotThrow(() => server(prisma));
  });
});

describe("POST /internal/v1/syncs", () => {
  test("sem token de serviço = 401", async () => {
    const response = await call("POST", "/internal/v1/syncs", syncBody(), {});
    assert.equal(response.statusCode, 401);
  });

  test("campos ausentes, extras ou fora do formato são rejeitados sem eco nem coerção", async () => {
    const required = Object.keys(syncBody());
    for (const field of required) {
      const body = syncBody();
      delete body[field];
      invalid(await call("POST", "/internal/v1/syncs", body));
    }
    for (const override of [
      { extra: MARKER }, { environment: "local" }, { environment: MARKER }, { baseCnpj: "0012345" },
      { baseCnpj: "abcdefgh" }, { baseCnpj: 12345678 }, { feed: "OUTRO" }, { feed: "debitos" },
      { idempotencyKey: "com espaço" }, { idempotencyKey: "x".repeat(129) }, { idempotencyKey: "" },
      { idempotencyKey: 1 }, { credentialRef: "com espaço" }, { credentialRef: "x".repeat(65) },
      { correlationId: "com espaço" }, { ticket: "tq-1" }, { state: "CONCLUIDA" },
    ]) {
      invalid(await call("POST", "/internal/v1/syncs", syncBody(override)));
    }
    for (const payload of [[], "x", 1]) invalid(await call("POST", "/internal/v1/syncs", payload));
  });
});

describe("GET /internal/v1/syncs/:jobId e /internal/v1/quota", () => {
  test("id e escopo obrigatórios e no formato", async () => {
    invalid(await call("GET", `/internal/v1/syncs/nao-uuid?environment=demo&baseCnpj=SIMCICLO`));
    invalid(await call("GET", `/internal/v1/syncs/${JOB_ID}`));
    invalid(await call("GET", `/internal/v1/syncs/${JOB_ID}?environment=demo`));
    invalid(await call("GET", `/internal/v1/syncs/${JOB_ID}?environment=local&baseCnpj=SIMCICLO`));
    invalid(await call("GET", `/internal/v1/syncs/${JOB_ID}?environment=demo&baseCnpj=simciclo`));
  });

  test("quota exige ambiente, credencial e recurso válidos", async () => {
    invalid(await call("GET", "/internal/v1/quota"));
    invalid(await call("GET", "/internal/v1/quota?environment=demo&credentialRef=cred-sintetica-01"));
    invalid(await call("GET", "/internal/v1/quota?environment=demo&credentialRef=com%20espaco&feed=DEBITOS"));
    invalid(await call("GET", "/internal/v1/quota?environment=demo&credentialRef=cred-sintetica-01&feed=OUTRO"));
  });
});

describe("POST /internal/v1/syncs/:jobId/open-intent", () => {
  test("lease obrigatório, tipado e sem extras", async () => {
    const url = `/internal/v1/syncs/${JOB_ID}/open-intent`;
    for (const body of [
      {}, { leaseOwner: "w" }, { version: 1 }, lease({ version: "1" }), lease({ version: -1 }), lease({ version: 1.5 }),
      lease({ leaseOwner: "com espaço" }), lease({ extra: MARKER }), lease({ slot: 1 }),
    ]) {
      invalid(await call("POST", url, body));
    }
    invalid(await call("POST", `/internal/v1/syncs/nao-uuid/open-intent`, lease()));
  });
});

describe("POST /internal/v1/syncs/:jobId/transition", () => {
  const url = `/internal/v1/syncs/${JOB_ID}/transition`;
  const valid = {
    OPENED: { ticket: "tq-sintetico-1", etaSeconds: -1, delaySeconds: 30 },
    ABERTURA_INCERTA: {},
    OPEN_REJECTED: { errorCode: "RFB_NAO_AUTORIZADO" },
    RATE_LIMITED: { retryAfterSeconds: 600 },
    POLLED: { situacao: "EM_PROCESSAMENTO", delaySeconds: 60 },
    SITUACAO_CONCLUIDA: {},
    SITUACAO_ERRO: { errorCode: "RFB_SITUACAO_ERRO" },
    SITUACAO_EXPIRADA: {},
    DEADLINE_EXCEEDED: {},
    // SPEC 02B (ADR 007).
    DOWNLOAD_RETRY: { errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60 },
    DOWNLOAD_REJECTED: { errorCode: "DESTINO_INVALIDO" },
    DOWNLOAD_EXPIRED: { errorCode: "RFB_SITUACAO_EXPIRADA" },
  };
  const extras = {
    ticket: "tq-x", etaSeconds: 1, delaySeconds: 30, retryAfterSeconds: 1, situacao: "PENDENTE", errorCode: "X",
  };

  test("cada outcome exige seus campos e proíbe os demais", async () => {
    for (const [outcome, fields] of Object.entries(valid)) {
      for (const field of Object.keys(fields)) {
        const body = { ...lease(), outcome, ...fields };
        delete body[field];
        invalid(await call("POST", url, body));
      }
      for (const [field, value] of Object.entries(extras)) {
        if (field in fields || (outcome === "POLLED" && field === "etaSeconds")) continue;
        invalid(await call("POST", url, { ...lease(), outcome, ...fields, [field]: value }));
      }
    }
  });

  test("valores fora da faixa ou do formato", async () => {
    for (const body of [
      { ...lease(), outcome: "OUTRO" },
      { ...lease(), outcome: "OPENED", ...valid.OPENED, etaSeconds: -2 },
      { ...lease(), outcome: "OPENED", ...valid.OPENED, etaSeconds: 1.5 },
      { ...lease(), outcome: "OPENED", ...valid.OPENED, delaySeconds: -1 },
      { ...lease(), outcome: "OPENED", ...valid.OPENED, ticket: "tq com espaço" },
      { ...lease(), outcome: "OPENED", ...valid.OPENED, ticket: MARKER.repeat(10) },
      { ...lease(), outcome: "POLLED", ...valid.POLLED, situacao: "CONCLUIDA" },
      { ...lease(), outcome: "RATE_LIMITED", retryAfterSeconds: 0 },
      { ...lease(), outcome: "RATE_LIMITED", retryAfterSeconds: "600" },
      { ...lease(), outcome: "OPEN_REJECTED", errorCode: "texto livre" },
      { ...lease(), outcome: "SITUACAO_ERRO", errorCode: MARKER.toLowerCase() },
      { outcome: "ABERTURA_INCERTA" },
      { ...lease(), outcome: "ABERTURA_INCERTA", corpoReceita: MARKER },
      { ...lease(), outcome: "DOWNLOAD_EXPIRED", errorCode: "ARQUIVO_TRUNCADO" },
      { ...lease(), outcome: "DOWNLOAD_RETRY", errorCode: "ARQUIVO_TRUNCADO", delaySeconds: "60" },
      { ...lease(), outcome: "DOWNLOAD_REJECTED", errorCode: "https://objetos.simulado.invalid/x?assinatura=1" },
      // SPEC 02G: SITUACAO_EXPIRADA aceita remoteErrorCode opcional, só no padrão de D6.
      { ...lease(), outcome: "SITUACAO_EXPIRADA", remoteErrorCode: "expirada" },
      { ...lease(), outcome: "SITUACAO_EXPIRADA", remoteErrorCode: MARKER },
      { ...lease(), outcome: "SITUACAO_EXPIRADA", remoteErrorCode: "1234567" },
      { ...lease(), outcome: "SITUACAO_EXPIRADA", remoteErrorCode: 12 },
      { ...lease(), outcome: "SITUACAO_EXPIRADA", remoteErrorCode: "EXPIRADA", mensagemErro: MARKER },
      { ...lease(), outcome: "SITUACAO_CONCLUIDA", remoteErrorCode: "EXPIRADA" },
      { ...lease(), outcome: "POLLED", ...valid.POLLED, remoteErrorCode: "EXPIRADA" },
    ]) {
      invalid(await call("POST", url, body));
    }
  });
});
