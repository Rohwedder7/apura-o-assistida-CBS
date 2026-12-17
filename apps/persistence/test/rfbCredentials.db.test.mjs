// SPEC 06D (ADR 016) contra PostgreSQL real: referência da credencial, teste de conexão, recusa local que não prende
// cota e host de download. Dados sintéticos; nenhum client_id completo, segredo ou token é gravado.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, claim, createDatabase, createSync, enqueue, jobOp, prismaCli, server, syncBody, syncOp, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let quatro;
let userId;
let seq = 0;

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const ref = (seed) => `rfb-${seed.padStart(32, "0").slice(-32)}`;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_rfbcred");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
  quatro = server(prisma, { quota: { timezone: "America/Sao_Paulo", dailyLimit: 4 } });
  [{ id: userId }] = await db(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role", "updatedAt")
    VALUES (gen_random_uuid(), 'admin@sintetico.invalid', 'Admin sintético', $1, 'ADMIN', now()) RETURNING "id"::text`,
  ["x".repeat(40)]);
});

after(async () => {
  await app?.close();
  await quatro?.close();
  await prisma?.$disconnect();
});

async function company() {
  seq += 1;
  const cnpj = `9990${String(seq).padStart(4, "0")}000100`;
  const [{ id }] = await db(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
    VALUES (gen_random_uuid(), $1, 'Empresa sintética', now()) RETURNING "id"::text`, [cnpj]);
  return id;
}

const post = (path, payload) => app.inject({ method: "POST", url: `/internal/v1/rfb-credentials${path}`, headers: AUTH, payload });
const reserve = (companyId, credentialRef, last4 = "0001", environment = "producao") => post("/reservations", {
  companyId, environment, credentialRef, clientIdLast4: last4, createdByUserId: userId,
});
const active = (companyId, environment = "producao") => app.inject({
  method: "GET", url: `/internal/v1/rfb-credentials/active?companyId=${companyId}&environment=${environment}`, headers: AUTH,
});
const usable = async (environment, credentialRef) => app.inject({
  method: "GET", url: `/internal/v1/rfb-credentials/usable?environment=${environment}&credentialRef=${credentialRef}`,
  headers: AUTH,
});

describe("SPEC 06D · referência da credencial", () => {
  test("reservar, ativar e substituir: uma ATIVA por empresa; a anterior órfã é informada", async () => {
    const empresa = await company();
    const first = await reserve(empresa, ref("a1"));
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(first.json().state, "GRAVANDO");
    assert.equal((await active(empresa)).json().credential, null, "GRAVANDO não é ativa");
    const activated = await post(`/${first.json().id}/activate`);
    assert.equal(activated.statusCode, 200, activated.body);
    assert.deepEqual(activated.json().orphanRefs, []);
    assert.equal((await active(empresa)).json().credential.clientIdLast4, "0001");

    const second = (await reserve(empresa, ref("a2"), "0002")).json();
    const replaced = await post(`/${second.id}/activate`);
    assert.deepEqual(replaced.json().orphanRefs, [ref("a1")]);
    const rows = await db(`SELECT "state", "revokedAt" IS NOT NULL AS "revoked" FROM "RfbCredential"
      WHERE "companyId" = $1 ORDER BY "createdAt"`, [empresa]);
    assert.deepEqual(rows, [{ state: "REVOGADA", revoked: true }, { state: "ATIVA", revoked: false }]);
    assert.equal((await post(`/${second.id}/activate`)).statusCode, 409, "ativar duas vezes = 409");
  });

  test("o mesmo client_id em duas empresas compartilha a referência: revogar uma não a torna órfã", async () => {
    const shared = ref("b1");
    const [a, b] = [await company(), await company()];
    for (const empresa of [a, b]) {
      const reserved = (await reserve(empresa, shared)).json();
      assert.equal((await post(`/${reserved.id}/activate`)).statusCode, 200);
    }
    const revokedA = await post("/revoke", { companyId: a, environment: "producao" });
    assert.equal(revokedA.statusCode, 200, revokedA.body);
    assert.deepEqual(revokedA.json().orphanRefs, []);
    const revokedB = await post("/revoke", { companyId: b, environment: "producao" });
    assert.deepEqual(revokedB.json().orphanRefs, [shared]);
    assert.equal((await post("/revoke", { companyId: b, environment: "producao" })).statusCode, 404);
  });

  test("GRAVANDO em andamento protege a referência; descartar libera", async () => {
    const shared = ref("c1");
    const [a, b] = [await company(), await company()];
    const ativa = (await reserve(a, shared)).json();
    await post(`/${ativa.id}/activate`);
    const pendente = (await reserve(b, shared)).json();
    assert.deepEqual((await post("/revoke", { companyId: a, environment: "producao" })).json().orphanRefs, []);
    const discarded = await post(`/${pendente.id}/discard`);
    assert.equal(discarded.statusCode, 200);
    assert.deepEqual(discarded.json().orphanRefs, [shared]);
    assert.equal((await post(`/${pendente.id}/discard`)).statusCode, 409);
  });

  test("empresa inexistente = 404; índice parcial e CHECKs barram estados inválidos no banco", async () => {
    const missing = await reserve(randomUUID(), ref("d1"));
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().code, "COMPANY_NOT_FOUND");
    const empresa = await company();
    const reserved = (await reserve(empresa, ref("d2"))).json();
    await post(`/${reserved.id}/activate`);
    await assert.rejects(db(`INSERT INTO "RfbCredential" ("id", "companyId", "environment", "credentialRef", "clientIdLast4",
      "state", "createdByUserId") VALUES (gen_random_uuid(), $1, 'producao', $2, '0003', 'ATIVA', $3)`,
    [empresa, ref("d3"), userId]), /RfbCredential_one_active_key/);
    await assert.rejects(db(`UPDATE "RfbCredential" SET "environment" = 'demo' WHERE "id" = $1`, [reserved.id]),
      /RfbCredential_environment_check/);
    await assert.rejects(db(`UPDATE "RfbCredential" SET "state" = 'REVOGADA' WHERE "id" = $1`, [reserved.id]),
      /RfbCredential_revoked_check/);
  });
});

describe("SPEC 06D · teste de conexão e recusas locais", () => {
  test("RFB_TOKEN_TEST em producao tem uma tentativa e guarda o desfecho no result", async () => {
    const created = await enqueue(app, {
      kind: "RFB_TOKEN_TEST", environment: "producao", baseCnpj: "99900001", idempotencyKey: "teste-conexao-1",
      payload: { credentialRef: ref("e1") },
    });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().maxAttempts, 1);
    const job = (await claim(app, { workerId: "rfb-worker-1", kinds: ["RFB_TOKEN_TEST"], environment: "producao" })).json();
    assert.equal(job.id, created.json().id);
    assert.deepEqual(job.payload, { credentialRef: ref("e1") });
    const done = await jobOp(app, job.id, "complete", {
      leaseOwner: job.leaseOwner, version: job.version,
      result: { codigo: "RFB_TOKEN_RECUSADO", httpStatus: 401, erroOauth: "invalid_client" },
    });
    assert.equal(done.statusCode, 200, done.body);
    assert.deepEqual(done.json().result, { codigo: "RFB_TOKEN_RECUSADO", httpStatus: 401, erroOauth: "invalid_client" });
  });

  test("SPEC 06E: RFB_TOKEN_TEST em homologacao (Produção Restrita) é aceito e só o worker de homologacao o reclama", async () => {
    const created = await enqueue(app, {
      kind: "RFB_TOKEN_TEST", environment: "homologacao", baseCnpj: "99900001", idempotencyKey: "teste-qas-1",
      payload: { credentialRef: ref("q1") },
    });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().maxAttempts, 1);
    const prod = await claim(app, { workerId: "rfb-worker-1", kinds: ["RFB_TOKEN_TEST"], environment: "producao" });
    assert.equal(prod.statusCode, 204, prod.body);
    const qas = (await claim(app, { workerId: "rfb-worker-1", kinds: ["RFB_TOKEN_TEST"], environment: "homologacao" })).json();
    assert.equal(qas.id, created.json().id);
  });

  test("regressão: falha terminal de token via fail_job deixava SOLICITADA ocupando a cota; LOCAL_REJECTED libera", async () => {
    const bucket = { environment: "producao", credentialRef: ref("f1"), baseCnpj: "99900002", feed: "DEBITOS" };
    const first = (await createSync(app, syncBody({ ...bucket, idempotencyKey: "f1-a" }))).json();
    const second = (await createSync(app, syncBody({ ...bucket, idempotencyKey: "f1-b" }))).json();
    const blocked = await createSync(app, syncBody({ ...bucket, idempotencyKey: "f1-c" }));
    assert.equal(blocked.statusCode, 429, "duas pendentes esgotam o limite 2");

    // Antes da 06D o worker chamava fail_job não retentável e a solicitação continuava SOLICITADA. Agora a própria
    // persistência encerra a solicitação de todo SYNC_FEED que termina FAILED (ERRO com o código), liberando a cota.
    let job = (await claim(app, { workerId: "rfb-worker-1", kinds: ["SYNC_FEED"], environment: "producao" })).json();
    await jobOp(app, job.id, "fail", { leaseOwner: job.leaseOwner, version: job.version, errorCode: "RFB_TOKEN_RECUSADO",
      retryable: false });
    const [stuck] = await db(`SELECT s."state" FROM "SyncRequest" s JOIN "Job" j ON j."syncRequestId" = s."id"
      WHERE j."id" = $1`, [job.id]);
    assert.equal(stuck.state, "ERRO");
    assert.equal((await createSync(app, syncBody({ ...bucket, idempotencyKey: "f1-d" }))).statusCode, 201);

    // Agora: LOCAL_REJECTED com o código de token tira a outra solicitação de SOLICITADA, sem reserva de cota.
    job = (await claim(app, { workerId: "rfb-worker-1", kinds: ["SYNC_FEED"], environment: "producao" })).json();
    assert.ok([first.jobId, second.jobId].includes(job.id));
    const rejected = await syncOp(app, job.id, "transition", {
      leaseOwner: job.leaseOwner, version: job.version, outcome: "LOCAL_REJECTED", errorCode: "RFB_TOKEN_RECUSADO",
    });
    assert.equal(rejected.statusCode, 200, rejected.body);
    assert.equal(rejected.json().state, "ERRO");
    assert.equal(rejected.json().errorCode, "RFB_TOKEN_RECUSADO");
    const [{ n }] = await db(`SELECT count(*)::int AS n FROM "QuotaReservation" WHERE "credentialRef" = $1`, [ref("f1")]);
    assert.equal(n, 0);
  });

  test("LOCAL_REJECTED aceita CONFIRMACAO_EXPIRADA e RFB_CREDENCIAL_INDISPONIVEL; código fora da lista = 400", async () => {
    for (const [index, errorCode] of ["CONFIRMACAO_EXPIRADA", "RFB_CREDENCIAL_INDISPONIVEL", "RFB_TOKEN_INDISPONIVEL"].entries()) {
      const sync = (await createSync(app, syncBody({ environment: "producao", credentialRef: ref(`g${index}`),
        baseCnpj: "99900003", idempotencyKey: `g-${index}` }))).json();
      const job = (await claim(app, { workerId: "rfb-worker-1", kinds: ["SYNC_FEED"], environment: "producao",
        baseCnpj: "99900003" })).json();
      assert.equal(job.id, sync.jobId);
      const response = await syncOp(app, job.id, "transition", {
        leaseOwner: job.leaseOwner, version: job.version, outcome: "LOCAL_REJECTED", errorCode,
      });
      assert.equal(response.statusCode, errorCode === "RFB_TOKEN_INDISPONIVEL" ? 400 : 200, `${errorCode}: ${response.body}`);
      if (response.statusCode === 400) {
        await jobOp(app, job.id, "fail", { leaseOwner: job.leaseOwner, version: job.version, errorCode, retryable: false });
      }
    }
  });

  test("cota diária 4 na sobreposição real: a 5ª solicitação do dia = 429", async () => {
    const bucket = { environment: "producao", credentialRef: ref("h1"), baseCnpj: "99900004", feed: "CREDITOS" };
    for (let index = 1; index <= 4; index += 1) {
      const created = await createSync(quatro, syncBody({ ...bucket, idempotencyKey: `h-${index}` }));
      assert.equal(created.statusCode, 201, created.body);
    }
    const fifth = await createSync(quatro, syncBody({ ...bucket, idempotencyKey: "h-5" }));
    assert.equal(fifth.statusCode, 429);
    assert.equal(fifth.json().code, "QUOTA_EXHAUSTED");
  });
});

describe("SPEC 06D · host de download", () => {
  test("DOWNLOAD_RETRY grava só o hostname; repetição sem host o preserva; a leitura e a lista o devolvem", async () => {
    const sync = (await createSync(app, syncBody({ environment: "producao", credentialRef: ref("i1"), baseCnpj: "99900005",
      idempotencyKey: "i-1" }))).json();
    await db(`UPDATE "SyncRequest" SET "state" = 'CONCLUIDA', "ticket" = 'tiq-sint-i1', "remoteOpenedAt" = now(),
      "concludedAt" = now() WHERE "id" = $1`, [sync.requestId]);
    let job = (await claim(app, { workerId: "rfb-worker-1", kinds: ["SYNC_FEED"], environment: "producao",
      baseCnpj: "99900005" })).json();
    const first = await syncOp(app, job.id, "transition", {
      leaseOwner: job.leaseOwner, version: job.version, outcome: "DOWNLOAD_RETRY",
      errorCode: "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO", delaySeconds: 900, downloadHost: "armazenamento.sintetico.example",
    });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().downloadHost, "armazenamento.sintetico.example");
    assert.equal(first.json().job.errorCode, "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO");
    await db(`UPDATE "Job" SET "nextAttemptAt" = now() WHERE "id" = $1`, [job.id]);
    job = (await claim(app, { workerId: "rfb-worker-1", kinds: ["SYNC_FEED"], environment: "producao",
      baseCnpj: "99900005" })).json();
    const second = await syncOp(app, job.id, "transition", {
      leaseOwner: job.leaseOwner, version: job.version, outcome: "DOWNLOAD_RETRY",
      errorCode: "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO", delaySeconds: 900,
    });
    assert.equal(second.json().downloadHost, "armazenamento.sintetico.example");
    const list = await app.inject({ method: "GET", url: "/internal/v1/syncs?environment=producao&baseCnpj=99900005",
      headers: AUTH });
    assert.equal(list.json().items[0].downloadHost, "armazenamento.sintetico.example");
    assert.equal(typeof list.json().items[0].attempts, "number");
    await assert.rejects(db(`UPDATE "SyncRequest" SET "downloadHost" = 'Maiusculo.Example' WHERE "id" = $1`,
      [sync.requestId]), /SyncRequest_download_host_check/);
  });
});

describe("SPEC 06F-2 · credencial por ambiente", () => {
  test("gravar em homologacao não toca a de producao; cada ambiente tem a sua ATIVA", async () => {
    const empresa = await company();
    const prd = (await reserve(empresa, ref("c01"), "0001", "producao")).json();
    await post(`/${prd.id}/activate`);
    const qas = await reserve(empresa, ref("c02"), "0002", "homologacao");
    assert.equal(qas.statusCode, 201, qas.body);
    assert.equal((await active(empresa, "homologacao")).json().credential, null, "GRAVANDO não é ativa");
    const activated = await post(`/${qas.json().id}/activate`);
    assert.equal(activated.statusCode, 200, activated.body);
    assert.deepEqual(activated.json().orphanRefs, []);
    assert.equal((await active(empresa, "homologacao")).json().credential.clientIdLast4, "0002");
    assert.equal((await active(empresa, "producao")).json().credential.clientIdLast4, "0001", "producao intacta");
    assert.equal((await reserve(empresa, ref("c03"), "0003", "demo")).statusCode, 400);
  });

  test("revogar PRD com o mesmo ref ATIVO em QAS: orphanRefs [] e o ref deixa de ser utilizável só em PRD", async () => {
    const empresa = await company();
    const shared = ref("c11");
    for (const environment of ["producao", "homologacao"]) {
      const reserved = (await reserve(empresa, shared, "0001", environment)).json();
      await post(`/${reserved.id}/activate`);
    }
    assert.deepEqual((await usable("producao", shared)).json(), { usable: true });
    const revoked = await post("/revoke", { companyId: empresa, environment: "producao" });
    assert.equal(revoked.statusCode, 200, revoked.body);
    assert.deepEqual(revoked.json().orphanRefs, [], "o segredo continua servindo à QAS");
    assert.deepEqual((await usable("producao", shared)).json(), { usable: false });
    assert.deepEqual((await usable("homologacao", shared)).json(), { usable: true });
    const last = await post("/revoke", { companyId: empresa, environment: "homologacao" });
    assert.deepEqual(last.json().orphanRefs, [shared], "sem uso em nenhum ambiente: órfã");
    assert.deepEqual((await usable("homologacao", shared)).json(), { usable: false });
  });

  test("usable: GRAVANDO não é utilizável; parâmetros fora do contrato = 400", async () => {
    const empresa = await company();
    await reserve(empresa, ref("c21"), "0001", "homologacao");
    assert.deepEqual((await usable("homologacao", ref("c21"))).json(), { usable: false });
    assert.equal((await usable("demo", ref("c21"))).statusCode, 400);
    assert.equal((await usable("producao", "rfb-curto")).statusCode, 400);
  });
});
