// SPEC 03A · rascunho de importação SAP em PostgreSQL real (CBS_TEST_DATABASE_URL): identidade e replay, lease com
// fencing, staging idempotente e append-only, finalização atômica com o job e nenhuma promoção. Somente dados
// sintéticos (layout sap-sint-1); relógio = now()/clock_timestamp() do banco, sem sleep.
// AT-03 (parcela 03A): staging com inconsistência finaliza BLOQUEADO, nunca VALIDADO, o que impede a confirmação.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { canonicalJson } from "../dist/canonical.js";
import {
  ADMIN_URL, AUTH, claim, createDatabase, expireLease, jobOp, prismaCli, sapDraftBody, sapDraftOp, sapIssue,
  sapNfeDraftBody, sapNfeOptions, sapNfeRow, sapOptions, sapRow, server, sha, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_sap");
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

/** Erro do PostgreSQL (ou null) de uma instrução isolada. */
async function sqlError(sql, params = []) {
  try {
    await db(sql, params);
    return null;
  } catch (error) {
    return error;
  }
}

function freshBase() {
  seq += 1;
  return `5A${String(seq).padStart(6, "0")}`;
}

async function created(overrides = {}) {
  const response = await sapDraftOp(app, "POST", "", sapDraftBody(overrides));
  assert.equal(response.statusCode, 201, response.body);
  return response.json();
}

async function claimSap(baseCnpj, workerId = "sap-worker-1") {
  const response = await claim(app, { workerId, kinds: ["SAP_IMPORT"], environment: "demo", baseCnpj, leaseSeconds: 120 });
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

const leaseOf = (job, baseCnpj) => ({ environment: "demo", baseCnpj, leaseOwner: job.leaseOwner, version: job.version });
const appendRows = (draftId, lease, items) => sapDraftOp(app, "POST", `/${draftId}/rows`, { ...lease, items });
const appendIssues = (draftId, lease, items) => sapDraftOp(app, "POST", `/${draftId}/issues`, { ...lease, items });
const finalize = (draftId, lease, extra) => sapDraftOp(app, "POST", `/${draftId}/finalize`, {
  ...lease, ignored: { LINHA_VAZIA: 2 }, stagingSha256: sha("staging-sap"), ...extra,
});
const view = (draftId, baseCnpj, suffix = "") => app.inject({
  method: "GET", headers: AUTH, url: `/internal/v1/sap-drafts/${draftId}${suffix}${suffix.includes("?") ? "&" : "?"}environment=demo&baseCnpj=${baseCnpj}`,
});

describe("criação: identidade, replay e conflito", () => {
  test("cria rascunho RECEBIDO e job SAP_IMPORT na mesma transação; optionsSha256 é o hash canônico", async () => {
    const baseCnpj = freshBase();
    const body = sapDraftBody({ baseCnpj, correlationId: "corr-sap-1" });
    const draft = await created(body);
    assert.equal(draft.created, true);
    assert.equal(draft.state, "RECEBIDO");
    const expected = createHash("sha256").update(canonicalJson(body.options), "utf8").digest("hex");
    assert.equal(draft.optionsSha256, expected);
    const [job] = await db(`SELECT "kind", "state", "payload", "idempotencyKey", "correlationId", "baseCnpj"
      FROM "Job" WHERE "id" = $1`, [draft.jobId]);
    assert.deepEqual(job, { kind: "SAP_IMPORT", state: "QUEUED", payload: { draftId: draft.draftId },
      idempotencyKey: `sap-draft-${draft.draftId}`, correlationId: "corr-sap-1", baseCnpj });
  });

  test("replay devolve o mesmo rascunho; mapeamento diferente sobre o mesmo bruto cria outro rascunho", async () => {
    const baseCnpj = freshBase();
    const first = await created({ baseCnpj });
    const replay = await sapDraftOp(app, "POST", "", sapDraftBody({ baseCnpj }));
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual([replay.json().draftId, replay.json().jobId, replay.json().created], [first.draftId, first.jobId, false]);

    const remapped = await created({ baseCnpj, options: sapOptions({ mapeamento: {
      cnpj_base: "cnpj_base", competencia: "competencia", chave_documento: "chave", valor: "valor_cbs" } }) });
    assert.notEqual(remapped.draftId, first.draftId);
    assert.notEqual(remapped.optionsSha256, first.optionsSha256);
    const refs = await db(`SELECT DISTINCT "rawRef" FROM "SapImportDraft" WHERE "baseCnpj" = $1`, [baseCnpj]);
    assert.equal(refs.length, 1, "mesmo bruto content-addressed");
    const jobs = await db(`SELECT count(*)::int AS n FROM "Job" WHERE "baseCnpj" = $1`, [baseCnpj]);
    assert.equal(jobs[0].n, 2);
  });

  test("mesma identidade com bruto declarado diferente é 409 IDEMPOTENCY_CONFLICT", async () => {
    const baseCnpj = freshBase();
    await created({ baseCnpj });
    const conflict = await sapDraftOp(app, "POST", "", sapDraftBody({ baseCnpj, rawBytes: 513 }));
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.equal(conflict.json().code, "IDEMPOTENCY_CONFLICT");
  });

  test("criações concorrentes da mesma identidade convergem para um rascunho e um job", async () => {
    const baseCnpj = freshBase();
    const responses = await Promise.all(Array.from({ length: 6 }, () => sapDraftOp(app, "POST", "", sapDraftBody({ baseCnpj }))));
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 200, 201]);
    assert.equal(new Set(responses.map((r) => r.json().draftId)).size, 1);
    const counts = await db(`SELECT (SELECT count(*)::int FROM "SapImportDraft" WHERE "baseCnpj" = $1) AS drafts,
      (SELECT count(*)::int FROM "Job" WHERE "baseCnpj" = $1) AS jobs`, [baseCnpj]);
    assert.deepEqual(counts[0], { drafts: 1, jobs: 1 });
  });

  test("leitura é escopada: outra raiz é 404 e a resposta interna traz opções e rawRef", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    assert.equal((await view(draft.draftId, freshBase())).statusCode, 404);
    const response = await view(draft.draftId, baseCnpj);
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.deepEqual(body.options, sapOptions());
    assert.equal(body.rawRef, `sap/demo/${baseCnpj}/${sha("sap-bruto")}.csv`);
    assert.equal(body.job.state, "QUEUED");
    assert.equal(body.rowCount, null);
  });

  test("CHECK e gatilho do banco recusam rawRef incoerente e rascunho sem job, mesmo fora da rota", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const error = await sqlError(`INSERT INTO "SapImportDraft" ("id", "environment", "baseCnpj", "layoutVersion",
        "rawSha256", "optionsSha256", "options", "format", "rawRef", "rawBytes", "jobId")
      SELECT gen_random_uuid(), 'demo', $1::text, 'sap-sint-2', "rawSha256", "optionsSha256", "options", 'CSV',
        'demo/' || $1::text || '/RFB_DEBITOS/x.json', 10, "jobId" FROM "SapImportDraft" WHERE "id" = $2`,
    [baseCnpj, draft.draftId]);
    // Mesmo job (passa pelo gatilho de inserção): quem recusa é o CHECK, antes do índice único de jobId.
    assert.equal(error?.code, "23514");
    assert.equal(error?.constraint, "SapImportDraft_raw_ref_check");
    const orphan = await sqlError(`INSERT INTO "SapImportDraft" ("id", "environment", "baseCnpj", "layoutVersion",
        "rawSha256", "optionsSha256", "options", "format", "rawRef", "rawBytes", "jobId")
      SELECT gen_random_uuid(), "environment", "baseCnpj", 'sap-sint-2', "rawSha256", "optionsSha256", "options", "format",
        "rawRef", "rawBytes", gen_random_uuid() FROM "SapImportDraft" WHERE "id" = $1`, [draft.draftId]);
    assert.equal(orphan?.code, "55000", "rascunho sem job SAP_IMPORT do mesmo escopo é recusado pelo gatilho");
  });
});

describe("staging com lease: idempotente, append-only e com fencing", () => {
  test("fluxo completo: lotes repetidos são idempotentes, totais só de linhas aptas, job concluído junto, sem promoção", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const job = await claimSap(baseCnpj);
    assert.deepEqual(job.payload, { draftId: draft.draftId });
    const lease = leaseOf(job, baseCnpj);
    const rows = [sapRow(1), sapRow(2), sapRow(3, { pa: "2027-02", original: { competencia: "2027-02" } })];
    const first = await appendRows(draft.draftId, lease, rows.slice(0, 2));
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json(), { inserted: 2, stored: 2 });
    const again = await appendRows(draft.draftId, lease, rows);
    assert.deepEqual(again.json(), { inserted: 1, stored: 3 }, "reenvio do lote anterior não duplica");

    const divergent = await appendRows(draft.draftId, lease, [sapRow(2, { amount: "9.99" })]);
    assert.equal(divergent.statusCode, 409, divergent.body);
    assert.equal(divergent.json().code, "STAGING_CONFLICT");

    const done = await finalize(draft.draftId, lease, { rowCount: 3, issueCount: 0 });
    assert.equal(done.statusCode, 200, done.body);
    const body = done.json();
    assert.equal(body.state, "VALIDADO");
    assert.deepEqual([body.rowCount, body.acceptedCount, body.reviewCount, body.rejectedCount], [3, 3, 0, 0]);
    assert.deepEqual(body.ignored, { LINHA_VAZIA: 2 });
    assert.deepEqual(body.totals, [
      { pa: "2027-01", metric: "DEBITO_APURADO", amount: "4.00", rows: 2 },
      { pa: "2027-02", metric: "DEBITO_APURADO", amount: "3.50", rows: 1 },
    ]);
    assert.equal(body.job.state, "SUCCEEDED");
    const [jobRow] = await db(`SELECT "result", "leaseOwner" FROM "Job" WHERE "id" = $1`, [draft.jobId]);
    assert.deepEqual(jobRow, { result: { draftId: draft.draftId, state: "VALIDADO" }, leaseOwner: null });
    const promoted = await db(`SELECT (SELECT count(*)::int FROM "SapImport") AS sap,
      (SELECT count(*)::int FROM "SourceBatch" WHERE "baseCnpj" = $1) AS batches`, [baseCnpj]);
    assert.deepEqual(promoted[0], { sap: 0, batches: 0 }, "03A não promove nada");

    const page = await view(draft.draftId, baseCnpj, "/rows?limit=2");
    assert.deepEqual(page.json().items.map((r) => [r.ordinal, r.amount, r.status]), [[1, "1.50", "APTA"], [2, "2.50", "APTA"]]);
    assert.equal(page.json().nextAfter, 2);
    const rest = await view(draft.draftId, baseCnpj, "/rows?afterOrdinal=2");
    assert.deepEqual(rest.json().items.map((r) => r.ordinal), [3]);
    assert.equal(rest.json().nextAfter, null);

    const late = await appendRows(draft.draftId, lease, [sapRow(4)]);
    assert.equal(late.statusCode, 409, "lease encerrado com o job");
    assert.equal(late.json().code, "LEASE_LOST");
  });

  test("qualquer inconsistência bloqueia; revisão e sobreprecisão preservam o original e não entram nos totais", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    const rows = [
      sapRow(1),
      sapRow(2, { status: "REVISAO", amount: "-2.50", original: { valor: "-2,50" } }),
      sapRow(3, { status: "REJEITADA", amount: null, original: { valor: "1,005" } }),
    ];
    assert.equal((await appendRows(draft.draftId, lease, rows)).statusCode, 200);
    const issues = [
      sapIssue(1, { line: 3 }),
      sapIssue(2, { code: "SOBREPRECISAO", severity: "BLOQUEANTE", line: 4 }),
    ];
    assert.equal((await appendIssues(draft.draftId, lease, issues)).statusCode, 200);
    const done = await finalize(draft.draftId, lease, { rowCount: 3, issueCount: 2 });
    assert.equal(done.statusCode, 200, done.body);
    const body = done.json();
    assert.equal(body.state, "BLOQUEADO");
    assert.deepEqual([body.acceptedCount, body.reviewCount, body.rejectedCount, body.issueCount, body.blockingCount],
      [1, 1, 1, 2, 1]);
    assert.deepEqual(body.totals, [{ pa: "2027-01", metric: "DEBITO_APURADO", amount: "1.50", rows: 1 }]);
    const stored = await view(draft.draftId, baseCnpj, "/rows");
    assert.deepEqual(stored.json().items.map((r) => [r.original.valor ?? null, r.amount]),
      [["1,50", "1.50"], ["-2,50", "-2.50"], ["1,005", null]]);
    const listed = await view(draft.draftId, baseCnpj, "/issues");
    assert.deepEqual(listed.json().items.map((i) => [i.ordinal, i.code, i.line, i.column, i.field]),
      [[1, "SINAL_NEGATIVO", 3, "4", "valor"], [2, "SOBREPRECISAO", 4, "4", "valor"]]);
    assert.ok(!("value" in listed.json().items[0]));
  });

  test("sem inconsistência mas com linha não apta é STAGING_CONFLICT (o estado não é escolhido pelo worker)", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    await appendRows(draft.draftId, lease, [sapRow(1, { status: "REVISAO" })]);
    const done = await finalize(draft.draftId, lease, { rowCount: 1, issueCount: 0 });
    assert.equal(done.statusCode, 409, done.body);
    assert.equal(done.json().code, "STAGING_CONFLICT");
  });

  test("original no limite do Python (256 code points, inclusive fora do BMP e controles) é aceito e preservado", async () => {
    // O parser conta code points (len do Python); o ajv precisa contar igual, não unidades UTF-16.
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    const astral = "\u{1F600}".repeat(256);
    const control = "\u0001".repeat(256);
    const rows = [sapRow(1, { status: "REJEITADA", cnpjBase: null, pa: null, documentKey: null, amount: null,
      original: { cnpj_base: control, competencia: astral, chave_documento: control, valor: astral } })];
    const response = await appendRows(draft.draftId, lease, rows);
    assert.equal(response.statusCode, 200, response.body);
    const stored = await view(draft.draftId, baseCnpj, "/rows");
    assert.equal(stored.json().items[0].original.competencia, astral);
    assert.equal(stored.json().items[0].original.cnpj_base, control);
    const tooLong = await appendRows(draft.draftId, lease, [sapRow(2, { status: "REJEITADA", cnpjBase: null, pa: null,
      documentKey: null, amount: null, original: { valor: "\u{1F600}".repeat(257) } })]);
    assert.equal(tooLong.statusCode, 400, tooLong.body);
  });

  test("staging incompleto não finaliza: contagem ou sequência de ordinais divergente é 409 e nada muda", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    await appendRows(draft.draftId, lease, [sapRow(1), sapRow(3)]);
    for (const counts of [{ rowCount: 3, issueCount: 0 }, { rowCount: 2, issueCount: 0 }, { rowCount: 2, issueCount: 1 }]) {
      const response = await finalize(draft.draftId, lease, counts);
      assert.equal(response.statusCode, 409, response.body);
      assert.equal(response.json().code, "STAGING_INCOMPLETE");
    }
    const [state] = await db(`SELECT d."state" AS draft, j."state" AS job FROM "SapImportDraft" d JOIN "Job" j
      ON j."id" = d."jobId" WHERE d."id" = $1`, [draft.draftId]);
    assert.deepEqual(state, { draft: "RECEBIDO", job: "RUNNING" });
  });

  test("lease perdido: worker antigo recebe LEASE_LOST; o novo reenvia tudo de forma idempotente e finaliza", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const old = await claimSap(baseCnpj, "sap-worker-antigo");
    const oldLease = leaseOf(old, baseCnpj);
    assert.equal((await appendRows(draft.draftId, oldLease, [sapRow(1)])).statusCode, 200);
    await expireLease(pg, url, draft.jobId);
    const stale = await appendRows(draft.draftId, oldLease, [sapRow(2)]);
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "LEASE_LOST");

    const fresh = await claimSap(baseCnpj, "sap-worker-novo");
    assert.equal(fresh.attempts, 2);
    const lease = leaseOf(fresh, baseCnpj);
    assert.equal((await finalize(draft.draftId, oldLease, { rowCount: 1, issueCount: 0 })).json().code, "LEASE_LOST");
    const retried = await appendRows(draft.draftId, lease, [sapRow(1), sapRow(2)]);
    assert.deepEqual(retried.json(), { inserted: 1, stored: 2 });
    const done = await finalize(draft.draftId, lease, { rowCount: 2, issueCount: 0 });
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().state, "VALIDADO");
  });

  test("lease de outro rascunho ou de outro escopo não serve", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const other = await created({ baseCnpj, rawSha256: sha("outro-bruto") });
    const job = await claimSap(baseCnpj);
    const holder = job.payload.draftId === draft.draftId ? draft : other;
    const idle = holder === draft ? other : draft;
    const wrong = await appendRows(idle.draftId, leaseOf(job, baseCnpj), [sapRow(1)]);
    assert.equal(wrong.statusCode, 409);
    assert.equal(wrong.json().code, "LEASE_LOST");
    const scope = await appendRows(holder.draftId, leaseOf(job, freshBase()), [sapRow(1)]);
    assert.equal(scope.statusCode, 404);
  });

  test("/jobs/:id/complete genérico não fecha rascunho aberto", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const job = await claimSap(baseCnpj);
    const response = await jobOp(app, draft.jobId, "complete", { leaseOwner: job.leaseOwner, version: job.version });
    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().code, "SAP_DRAFT_OPEN");
    const [row] = await db(`SELECT "state" FROM "Job" WHERE "id" = $1`, [draft.jobId]);
    assert.equal(row.state, "RUNNING");
    const direct = await sqlError(`UPDATE "Job" SET "state" = 'SUCCEEDED' WHERE "id" = $1`, [draft.jobId]);
    assert.equal(direct?.code, "55000");
  });

  test("gatilhos: linhas, inconsistências e rascunho são append-only; nada entra depois da finalização", async () => {
    const baseCnpj = freshBase();
    const draft = await created({ baseCnpj });
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    await appendRows(draft.draftId, lease, [sapRow(1)]);
    await appendIssues(draft.draftId, lease, [sapIssue(1)]);
    for (const sql of [
      `UPDATE "SapImportRow" SET "amount" = 0 WHERE "draftId" = $1`,
      `DELETE FROM "SapImportRow" WHERE "draftId" = $1`,
      `UPDATE "SapImportIssue" SET "code" = 'OUTRO' WHERE "draftId" = $1`,
      `DELETE FROM "SapImportIssue" WHERE "draftId" = $1`,
      `UPDATE "SapImportDraft" SET "rawSha256" = repeat('a', 64) WHERE "id" = $1`,
      `UPDATE "SapImportDraft" SET "options" = '{}'::jsonb WHERE "id" = $1`,
      `DELETE FROM "SapImportDraft" WHERE "id" = $1`,
    ]) {
      const error = await sqlError(sql, [draft.draftId]);
      assert.equal(error?.code, "55000", sql);
    }
    for (const table of ["SapImportRow", "SapImportIssue", "SapImportDraft"]) {
      assert.equal((await sqlError(`TRUNCATE "${table}" CASCADE`))?.code, "55000", table);
    }
    const done = await finalize(draft.draftId, lease, { rowCount: 1, issueCount: 1 });
    assert.equal(done.json().state, "BLOQUEADO");
    const reopen = await sqlError(`UPDATE "SapImportDraft" SET "state" = 'VALIDADO' WHERE "id" = $1`, [draft.draftId]);
    assert.equal(reopen?.code, "55000");
    const late = await sqlError(`INSERT INTO "SapImportRow" ("id", "draftId", "ordinal", "line", "status", "original",
        "metric") VALUES (gen_random_uuid(), $1, 2, 3, 'REJEITADA', '{}'::jsonb, 'DEBITO_APURADO')`, [draft.draftId]);
    assert.equal(late?.code, "55000");
  });
});

describe("layout sap-nfe-1 (SPEC 03C F3): atributos da nota no staging", () => {
  test("Saída e Entrada ficam em totais separados; retentativa é idempotente e nenhum lote é gravado", async () => {
    const baseCnpj = freshBase();
    const draft = await created(sapNfeDraftBody({ baseCnpj }));
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    const entrada = { operacao: "ENTRADA", cfop: "1102", metric: "CBS_ENTRADA_INFORMADA" };
    const rows = [sapNfeRow(1), sapNfeRow(2, entrada), sapNfeRow(3)];
    assert.equal((await appendRows(draft.draftId, lease, rows)).statusCode, 200);
    assert.deepEqual((await appendRows(draft.draftId, lease, rows)).json(), { inserted: 0, stored: 3 });
    for (const change of [{ cfop: "5405" }, { valorTotal: "100.01" }, { numeroNf: "9" }, { empresaCodigo: "0002" }]) {
      const divergent = await appendRows(draft.draftId, lease, [sapNfeRow(1, change)]);
      assert.equal(divergent.json().code, "STAGING_CONFLICT", JSON.stringify(change));
    }
    const done = await finalize(draft.draftId, lease, { rowCount: 3, issueCount: 0 });
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().state, "VALIDADO");
    assert.deepEqual(done.json().totals, [
      { pa: "2027-01", metric: "CBS_ENTRADA_INFORMADA", amount: "2.50", rows: 1 },
      { pa: "2027-01", metric: "DEBITO_APURADO", amount: "5.00", rows: 2 },
    ]);
    const [first] = (await view(draft.draftId, baseCnpj, "/rows?limit=1")).json().items;
    assert.deepEqual([first.empresaCodigo, first.operacao, first.cfop, first.numeroNf, first.valorTotal],
      ["0001", "SAIDA", "5102", "1", "100.00"]);
    const [lots] = await db(`SELECT count(*)::int AS n FROM "SapImport" WHERE "baseCnpj" = $1`, [baseCnpj]);
    assert.equal(lots.n, 0);
  });

  test("o código SAP faz parte da identidade; linha rejeitada guarda só o que é válido; campo novo na inconsistência", async () => {
    const baseCnpj = freshBase();
    const draft = await created(sapNfeDraftBody({ baseCnpj }));
    const other = await created(sapNfeDraftBody({ baseCnpj, options: sapNfeOptions({ codigoEmpresa: "0002" }) }));
    assert.notEqual(other.draftId, draft.draftId);
    const lease = leaseOf(await claimSap(baseCnpj), baseCnpj);
    const held = (await view(draft.draftId, baseCnpj)).json().job.state === "RUNNING" ? draft : other;
    const { operacao: _operacao, ...partial } = sapNfeRow(1, { status: "REJEITADA", metric: "OPERACAO_INVALIDA" });
    const appended = await appendRows(held.draftId, lease, [partial]);
    assert.equal(appended.statusCode, 200, appended.body);
    assert.equal((await appendRows(held.draftId, lease, [partial])).json().inserted, 0, "ausente e nulo são iguais");
    const issue = sapIssue(1, { code: "OPERACAO_INVALIDA", severity: "BLOQUEANTE", sheet: "NFe", column: "E", field: "operacao" });
    assert.equal((await appendIssues(held.draftId, lease, [issue])).statusCode, 200);
    assert.equal((await finalize(held.draftId, lease, { rowCount: 1, issueCount: 1 })).json().state, "BLOQUEADO");
    assert.equal((await view(held.draftId, baseCnpj, "/rows")).json().items[0].operacao, null);
  });

  test("CHECKs do banco recusam domínio, atributo parcial e operação incoerente com a métrica, mesmo fora da rota", async () => {
    const baseCnpj = freshBase();
    const draft = await created(sapNfeDraftBody({ baseCnpj }));
    const insert = (values) => {
      const row = { status: "APTA", metric: "DEBITO_APURADO", empresaCodigo: "0001", operacao: "SAIDA", cfop: "5102",
        numeroNf: "1", valorTotal: "100.00", ...values };
      return sqlError(`INSERT INTO "SapImportRow" ("id", "draftId", "ordinal", "line", "status", "original", "cnpjBase", "pa",
          "documentKey", "amount", "metric", "empresaCodigo", "operacao", "cfop", "numeroNf", "valorTotal")
        VALUES (gen_random_uuid(), $1, $2, 2, $3, '{}'::jsonb, '00123456', '2027-01', repeat('1', 44), 1, $4, $5, $6, $7, $8, $9)`,
      [draft.draftId, seq += 1, row.status, row.metric, row.empresaCodigo, row.operacao, row.cfop, row.numeroNf, row.valorTotal]);
    };
    const entrada = { operacao: "ENTRADA", cfop: "1102", metric: "CBS_ENTRADA_INFORMADA" };
    const nenhum = { empresaCodigo: null, operacao: null, cfop: null, numeroNf: null, valorTotal: null };
    for (const ok of [{}, entrada, nenhum, { ...nenhum, empresaCodigo: "0001", status: "REJEITADA", metric: "OPERACAO_INVALIDA" }]) {
      assert.equal(await insert(ok), null, JSON.stringify(ok));
    }
    for (const [values, constraint] of [
      [{ empresaCodigo: "ab01" }, "SapImportRow_empresa_codigo_check"],
      [{ operacao: "VENDA", status: "REJEITADA" }, "SapImportRow_operacao_check"],
      [{ cfop: "4102" }, "SapImportRow_cfop_check"],
      [{ numeroNf: "12A" }, "SapImportRow_numero_nf_check"],
      [{ valorTotal: "-0.01" }, "SapImportRow_valor_total_check"],
      [{ cfop: null }, "SapImportRow_nota_completa_check"],
      [{ ...nenhum, empresaCodigo: "0001" }, "SapImportRow_nota_completa_check"],
      [{ operacao: "ENTRADA" }, "SapImportRow_operacao_metrica_check"],
      [{ metric: "CBS_ENTRADA_INFORMADA" }, "SapImportRow_operacao_metrica_check"],
      [{ ...nenhum, metric: "CBS_ENTRADA_INFORMADA" }, "SapImportRow_operacao_metrica_check"],
      [{ operacao: null, status: "REJEITADA", metric: "CBS_ENTRADA_INFORMADA" }, "SapImportRow_operacao_metrica_check"],
    ]) {
      const error = await insert(values);
      assert.deepEqual([error?.code, error?.constraint], ["23514", constraint], JSON.stringify(values));
    }
  });
});
