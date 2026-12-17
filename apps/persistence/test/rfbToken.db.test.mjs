// Orçamento de tokens da Receita e codigoErro remoto (SPEC 02D-1, ADR 013) contra PostgreSQL real. Dados sintéticos.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, claim, createDatabase, createSync, prismaCli, server, syncBody, syncOp, withClient } from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_rfbtoken");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
const reserve = (credentialRef, holder = "worker-a", environment = "homologacao") => app.inject({
  method: "POST", url: "/internal/v1/rfb-token/reservations", headers: AUTH, payload: { environment, credentialRef, holder },
});
const resolve = (id, outcome, holder = "worker-a") => app.inject({
  method: "POST", url: `/internal/v1/rfb-token/reservations/${id}/outcome`, headers: AUTH, payload: { outcome, holder },
});
const fresh = () => `cred-token-${(seq += 1)}`;
const age = (id, seconds) => db(
  `UPDATE "RfbTokenReservation" SET "reservedAt" = now() - make_interval(secs => $2) WHERE "id" = $1`, [id, seconds]);

describe("D5 · reservas de token", () => {
  test("uma renovação em voo por credencial; depois de resolvida, a segunda entra; a terceira na hora é recusada", async () => {
    const cred = fresh();
    const first = await reserve(cred);
    assert.equal(first.statusCode, 201, first.body);
    const busy = await reserve(cred, "worker-b");
    assert.equal(busy.statusCode, 409);
    assert.equal(busy.json().code, "TOKEN_RENEWAL_IN_PROGRESS");
    assert.equal((await resolve(first.json().reservationId, "ISSUED")).statusCode, 200);
    const second = await reserve(cred, "worker-b");
    assert.equal(second.statusCode, 201);
    assert.equal((await resolve(second.json().reservationId, "FAILED", "worker-b")).statusCode, 200);
    const third = await reserve(cred);
    assert.equal(third.statusCode, 409);
    const body = third.json();
    assert.equal(body.code, "TOKEN_BUDGET_EXHAUSTED");
    assert.ok(new Date(body.nextEligibleAt) > new Date());
    const rows = await db(`SELECT "outcome" FROM "RfbTokenReservation" WHERE "credentialRef" = $1 ORDER BY "reservedAt"`, [cred]);
    assert.deepEqual(rows.map((row) => row.outcome), ["ISSUED", "FAILED"]);
  });

  test("janela deslizante: reserva com mais de 1 h sai do orçamento", async () => {
    const cred = fresh();
    const a = (await reserve(cred)).json().reservationId;
    await resolve(a, "ISSUED");
    await age(a, 3601);
    const b = (await reserve(cred)).json().reservationId;
    await resolve(b, "ISSUED");
    assert.equal((await reserve(cred)).statusCode, 201);
  });

  test("reserva RESERVED com mais de 60 s continua contando, mas não bloqueia como renovação em voo", async () => {
    const cred = fresh();
    const a = (await reserve(cred)).json().reservationId;
    await age(a, 61);
    const b = await reserve(cred, "worker-b");
    assert.equal(b.statusCode, 201);
    await resolve(b.json().reservationId, "ISSUED", "worker-b");
    const c = await reserve(cred);
    assert.equal(c.json().code, "TOKEN_BUDGET_EXHAUSTED");
  });

  test("credenciais distintas têm orçamentos separados", async () => {
    assert.equal((await reserve(fresh(), "w", "homologacao")).statusCode, 201);
    assert.equal((await reserve(fresh(), "w", "producao")).statusCode, 201);
  });

  test("SPEC 06F-1 (ADR 018 D5): a cota soma os ambientes da mesma credencial; a 3ª na hora é recusada", async () => {
    const cred = fresh();
    const qas = await reserve(cred, "w", "homologacao");
    assert.equal(qas.statusCode, 201, qas.body);
    const busy = await reserve(cred, "w", "producao");
    assert.equal(busy.statusCode, 409, "renovação em voo também vale entre ambientes");
    assert.equal(busy.json().code, "TOKEN_RENEWAL_IN_PROGRESS");
    assert.equal((await resolve(qas.json().reservationId, "ISSUED", "w")).statusCode, 200);
    const prd = await reserve(cred, "w", "producao");
    assert.equal(prd.statusCode, 201, prd.body);
    assert.equal((await resolve(prd.json().reservationId, "ISSUED", "w")).statusCode, 200);
    for (const environment of ["homologacao", "producao"]) {
      const third = await reserve(cred, "w", environment);
      assert.equal(third.statusCode, 409);
      assert.equal(third.json().code, "TOKEN_BUDGET_EXHAUSTED");
    }
    const rows = await db(`SELECT "environment" FROM "RfbTokenReservation" WHERE "credentialRef" = $1
      ORDER BY "reservedAt"`, [cred]);
    assert.deepEqual(rows.map((row) => row.environment), ["homologacao", "producao"]);
  });

  test("concorrência: 5 pedidos simultâneos geram exatamente uma reserva", async () => {
    const cred = fresh();
    const responses = await Promise.all(Array.from({ length: 5 }, (_, i) => reserve(cred, `w-${i}`)));
    assert.equal(responses.filter((response) => response.statusCode === 201).length, 1);
    assert.ok(responses.filter((response) => response.statusCode === 409)
      .every((response) => response.json().code === "TOKEN_RENEWAL_IN_PROGRESS"));
  });

  test("desfecho só uma vez e só pelo portador; CHECK recusa ambiente demo", async () => {
    const cred = fresh();
    const id = (await reserve(cred)).json().reservationId;
    assert.equal((await resolve(id, "ISSUED", "outro")).statusCode, 409);
    assert.equal((await resolve(id, "ISSUED")).statusCode, 200);
    assert.equal((await resolve(id, "FAILED")).json().code, "RESERVATION_CLOSED");
    assert.equal((await resolve("00000000-0000-4000-8000-0000000000ee", "ISSUED")).statusCode, 404);
    await assert.rejects(db(`INSERT INTO "RfbTokenReservation" ("id","environment","credentialRef","holder")
      VALUES (gen_random_uuid(), 'demo', 'c', 'h')`), /RfbTokenReservation_environment_check/);
    const columns = await db(`SELECT column_name FROM information_schema.columns WHERE table_name = 'RfbTokenReservation'`);
    assert.deepEqual(columns.map((row) => row.column_name).sort(),
      ["credentialRef", "environment", "holder", "id", "outcome", "reservedAt", "resolvedAt"]);
  });
});

describe("D6 · codigoErro remoto", () => {
  test("OPEN_REJECTED grava remoteErrorCode; open-intent seguinte zera; CHECK recusa formato fora do padrão", async () => {
    seq += 1;
    const body = syncBody({ baseCnpj: `RT${String(seq).padStart(6, "0")}`, credentialRef: `cred-rt-${seq}`, idempotencyKey: `rt-${seq}` });
    const sync = (await createSync(app, body)).json();
    const job = (await claim(app, { workerId: "worker-sintetico-1", kinds: ["SYNC_FEED"], environment: "demo",
      baseCnpj: body.baseCnpj })).json();
    const lease = { leaseOwner: job.leaseOwner, version: job.version };
    assert.equal((await syncOp(app, sync.jobId, "open-intent", lease)).statusCode, 200);
    const rejected = await syncOp(app, sync.jobId, "transition", {
      ...lease, outcome: "OPEN_REJECTED", errorCode: "RFB_REQUISICAO_INVALIDA", remoteErrorCode: "CNPJ_INVALIDO",
    });
    assert.equal(rejected.statusCode, 200, rejected.body);
    assert.equal(rejected.json().remoteErrorCode, "CNPJ_INVALIDO");
    const [row] = await db(`SELECT "remoteErrorCode" FROM "SyncRequest" WHERE "id" = $1`, [sync.requestId]);
    assert.equal(row.remoteErrorCode, "CNPJ_INVALIDO");
    await db(`UPDATE "SyncRequest" SET "state" = 'SOLICITADA', "errorCode" = NULL WHERE "id" = $1`, [sync.requestId]);
    await db(`UPDATE "QuotaReservation" SET "outcome" = 'REJECTED' WHERE "requestId" = $1`, [sync.requestId]);
    await db(`UPDATE "Job" SET "state" = 'QUEUED', "nextAttemptAt" = now() - interval '1 second', "finishedAt" = NULL,
      "errorCode" = NULL, "retryable" = NULL WHERE "id" = $1`, [sync.jobId]);
    const again = (await claim(app, { workerId: "worker-sintetico-1", kinds: ["SYNC_FEED"], environment: "demo",
      baseCnpj: body.baseCnpj })).json();
    assert.equal((await syncOp(app, sync.jobId, "open-intent", { leaseOwner: again.leaseOwner, version: again.version })).statusCode, 200);
    const [cleared] = await db(`SELECT "remoteErrorCode" FROM "SyncRequest" WHERE "id" = $1`, [sync.requestId]);
    assert.equal(cleared.remoteErrorCode, null);
    await assert.rejects(db(`UPDATE "SyncRequest" SET "remoteErrorCode" = 'minusculo' WHERE "id" = $1`, [sync.requestId]),
      /SyncRequest_remote_error_code_check/);
  });
});
