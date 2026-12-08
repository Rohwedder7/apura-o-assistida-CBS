// Contrato de entrada das reservas de token e do codigoErro remoto (SPEC 02D-1) sem banco.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const JOB_ID = "00000000-0000-4000-8000-0000000000cc";
const RES_ID = "00000000-0000-4000-8000-0000000000dd";
let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(url, payload, headers = AUTH) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  const response = await app.inject({ method: "POST", url, headers, payload });
  await app.close();
  return response;
}

const reserve = (overrides = {}) => ({
  environment: "homologacao", credentialRef: "cred-sintetica-01", holder: "worker-sintetico-1", ...overrides,
});

describe("POST /internal/v1/rfb-token/reservations", () => {
  test("sem token de serviço = 401", async () => {
    assert.equal((await call("/internal/v1/rfb-token/reservations", reserve(), {})).statusCode, 401);
  });

  for (const [name, body] of [
    ["ambiente demo", reserve({ environment: "demo" })],
    ["credencial com espaço", reserve({ credentialRef: "cred x" })],
    ["portador vazio", reserve({ holder: "" })],
    ["campo extra (token)", { ...reserve(), accessToken: "x" }],
    ["campo extra (segredo)", { ...reserve(), clientSecret: "x" }],
    ["sem credencial", { environment: "producao", holder: "w" }],
  ]) {
    test(`recusa ${name} sem tocar o banco`, async () => {
      const response = await call("/internal/v1/rfb-token/reservations", body);
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().code, "INVALID");
    });
  }

  for (const body of [{ outcome: "RESERVED", holder: "w" }, { outcome: "ISSUED" }, { outcome: "ISSUED", holder: "w", token: "x" }]) {
    test(`desfecho inválido ${JSON.stringify(body)} = 400`, async () => {
      const response = await call(`/internal/v1/rfb-token/reservations/${RES_ID}/outcome`, body);
      assert.equal(response.statusCode, 400, response.body);
    });
  }
});

describe("POST /internal/v1/syncs/:jobId/transition · remoteErrorCode", () => {
  const lease = { leaseOwner: "worker-sintetico-1", version: 1 };
  for (const code of ["minusculo", "1234567", "_X", "A".repeat(65), "COM ESPACO", 401]) {
    test(`recusa codigoErro fora do padrão: ${String(code).slice(0, 12)}`, async () => {
      const response = await call(`/internal/v1/syncs/${JOB_ID}/transition`, {
        ...lease, outcome: "OPEN_REJECTED", errorCode: "RFB_REQUISICAO_INVALIDA", remoteErrorCode: code,
      });
      assert.equal(response.statusCode, 400, response.body);
    });
  }
  for (const outcome of ["OPENED", "POLLED", "SITUACAO_CONCLUIDA", "DOWNLOAD_RETRY"]) {
    test(`${outcome} não admite remoteErrorCode`, async () => {
      const response = await call(`/internal/v1/syncs/${JOB_ID}/transition`, {
        ...lease, outcome, remoteErrorCode: "X", ticket: "tq", etaSeconds: 1, delaySeconds: 30,
        situacao: "PENDENTE", errorCode: "X",
      });
      assert.equal(response.statusCode, 400, response.body);
    });
  }
});

describe("POST /internal/v1/syncs/:jobId/transition · rejectionPath e rejectedSha256 (SPEC 02D-3)", () => {
  const lease = { leaseOwner: "worker-sintetico-1", version: 1 };
  for (const extra of [
    { rejectionPath: "sem/barra-inicial" }, { rejectionPath: "/a b" }, { rejectedSha256: "ABC" },
    { rejectionPath: `/${"x".repeat(65)}` },
  ]) {
    test(`DOWNLOAD_REJECTED recusa ${JSON.stringify(extra).slice(0, 40)}`, async () => {
      const response = await call(`/internal/v1/syncs/${JOB_ID}/transition`, {
        ...lease, outcome: "DOWNLOAD_REJECTED", errorCode: "ARQUIVO_SCHEMA_INCOMPATIVEL", ...extra,
      });
      assert.equal(response.statusCode, 400, response.body);
    });
  }
  test("DOWNLOAD_RETRY não admite rejectionPath", async () => {
    const response = await call(`/internal/v1/syncs/${JOB_ID}/transition`, {
      ...lease, outcome: "DOWNLOAD_RETRY", errorCode: "ARQUIVO_TRUNCADO", delaySeconds: 60, rejectionPath: "/a",
    });
    assert.equal(response.statusCode, 400, response.body);
  });
});

describe("POST /internal/v1/syncs/:jobId/transition · LOCAL_REJECTED (SPEC 02D, D11)", () => {
  test("exige errorCode RAIZ_NAO_SUPORTADA_RFB e nenhum outro campo", async () => {
    const lease = { leaseOwner: "worker-sintetico-1", version: 1 };
    for (const body of [{ outcome: "LOCAL_REJECTED" }, { outcome: "LOCAL_REJECTED", errorCode: "OUTRO" },
      { outcome: "LOCAL_REJECTED", errorCode: "RAIZ_NAO_SUPORTADA_RFB", ticket: "tq" }]) {
      const response = await call(`/internal/v1/syncs/${JOB_ID}/transition`, { ...lease, ...body });
      assert.equal(response.statusCode, 400, response.body);
    }
  });
});
