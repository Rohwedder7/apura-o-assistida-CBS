// SPEC 06D · contrato de entrada das referências de credencial, do teste de conexão e do host de download, sem banco.
// Somente dados sintéticos; nenhum client_id completo, segredo ou token passa por estas rotas.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const COMPANY = "00000000-0000-4000-8000-0000000000a1";
const USER = "00000000-0000-4000-8000-0000000000b1";
const JOB_ID = "00000000-0000-4000-8000-0000000000cc";
const REF = `rfb-${"a".repeat(32)}`;
let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(method, url, payload, headers = AUTH) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  const response = await app.inject({ method, url, headers, payload });
  await app.close();
  return response;
}

const reservation = (overrides = {}) => ({
  companyId: COMPANY, environment: "producao", credentialRef: REF, clientIdLast4: "0001", createdByUserId: USER,
  ...overrides,
});

describe("POST /internal/v1/rfb-credentials/reservations", () => {
  test("sem token de serviço = 401", async () => {
    assert.equal((await call("POST", "/internal/v1/rfb-credentials/reservations", reservation(), {})).statusCode, 401);
  });

  for (const [name, body] of [
    // SPEC 06F-2: homologacao passou a ser aceito (credencial por ambiente); só os dois ambientes reais.
    ["ambiente qas (sigla, não o ambiente)", reservation({ environment: "QAS" })],
    ["ambiente demo", reservation({ environment: "demo" })],
    ["referência fora do formato", reservation({ credentialRef: "cred-sintetica-01" })],
    ["referência com maiúscula", reservation({ credentialRef: `rfb-${"A".repeat(32)}` })],
    ["final do client_id longo", reservation({ clientIdLast4: "12345" })],
    ["final do client_id vazio", reservation({ clientIdLast4: "" })],
    ["campo extra clientId", { ...reservation(), clientId: "id-sintetico" }],
    ["campo extra clientSecret", { ...reservation(), clientSecret: "segredo-sintetico" }],
    ["empresa não UUID", reservation({ companyId: "empresa" })],
    ["sem usuário", (({ createdByUserId: _ignored, ...rest }) => rest)(reservation())],
  ]) {
    test(`recusa ${name} sem tocar o banco`, async () => {
      const response = await call("POST", "/internal/v1/rfb-credentials/reservations", body);
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().code, "INVALID");
    });
  }

  test("revogar exige empresa e producao; campo extra = 400", async () => {
    for (const body of [{ companyId: COMPANY }, { companyId: COMPANY, environment: "demo" },
      { companyId: COMPANY, environment: "producao", credentialRef: REF }]) {
      const response = await call("POST", "/internal/v1/rfb-credentials/revoke", body);
      assert.equal(response.statusCode, 400, JSON.stringify(body));
    }
  });

  test("ativar e descartar com id inválido = 400", async () => {
    assert.equal((await call("POST", "/internal/v1/rfb-credentials/x/activate")).statusCode, 400);
    assert.equal((await call("POST", "/internal/v1/rfb-credentials/x/discard")).statusCode, 400);
  });

  test("consultar a ativa exige empresa UUID e producao", async () => {
    assert.equal((await call("GET", `/internal/v1/rfb-credentials/active?companyId=${COMPANY}&environment=demo`)).statusCode, 400);
    assert.equal((await call("GET", "/internal/v1/rfb-credentials/active?companyId=x&environment=producao")).statusCode, 400);
  });
});

describe("SPEC 06F-2 · GET /internal/v1/rfb-credentials/usable", () => {
  for (const query of [`environment=demo&credentialRef=${REF}`, "environment=producao&credentialRef=rfb-curto",
    `credentialRef=${REF}`, "environment=producao"]) {
    test(`fora do contrato = 400 sem tocar o banco: ${query}`, async () => {
      const response = await call("GET", `/internal/v1/rfb-credentials/usable?${query}`);
      assert.equal(response.statusCode, 400, response.body);
    });
  }
});

describe("SPEC 06D · cadastro de chave de API removido", () => {
  test("POST /internal/v1/companies/:id/api-keys não existe mais", async () => {
    const response = await call("POST", `/internal/v1/companies/${COMPANY}/api-keys`, {
      label: "sintetica", environment: "producao", secret: "segredo-sintetico",
    });
    assert.equal(response.statusCode, 404);
  });
});

describe("SPEC 06D · job RFB_TOKEN_TEST e host de download", () => {
  test("RFB_TOKEN_TEST em demo = 409 SCOPE_MISMATCH sem tocar o banco (06E: homologacao e producao são reais)", async () => {
    const response = await call("POST", "/internal/v1/jobs", {
      kind: "RFB_TOKEN_TEST", environment: "demo", baseCnpj: "00123456", idempotencyKey: "teste-1",
      payload: { credentialRef: REF },
    });
    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().code, "SCOPE_MISMATCH");
  });

  const lease = { leaseOwner: "worker-sintetico-1", version: 1 };
  for (const host of ["Host.Maiusculo.example", "sem-ponto", "host.example:443", "https://host.example", "-x.example",
    `${"a".repeat(64)}.example`, "host.example/caminho"]) {
    test(`downloadHost fora do padrão = 400: ${host.slice(0, 20)}`, async () => {
      const response = await call("POST", `/internal/v1/syncs/${JOB_ID}/transition`, {
        ...lease, outcome: "DOWNLOAD_RETRY", errorCode: "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO", delaySeconds: 900,
        downloadHost: host,
      });
      assert.equal(response.statusCode, 400, response.body);
    });
  }

  test("downloadHost só é admitido em DOWNLOAD_RETRY", async () => {
    const response = await call("POST", `/internal/v1/syncs/${JOB_ID}/transition`, {
      ...lease, outcome: "DOWNLOAD_REJECTED", errorCode: "DESTINO_INVALIDO", downloadHost: "objetos.example",
    });
    assert.equal(response.statusCode, 400, response.body);
  });
});
