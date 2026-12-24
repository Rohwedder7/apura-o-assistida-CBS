// SPEC 03B · AT-04 · confirmação do rascunho SAP VALIDADO em PostgreSQL real (CBS_TEST_DATABASE_URL): uma versão por
// confirmação concorrente, replay idempotente, prévia/base desatualizadas, rascunho bloqueado, controles exatos,
// mesmo bruto com outro mapeamento, correção como versão nova (a anterior continua recuperável), SUBSTITUI/COMPLEMENTA
// disjuntos, nenhuma mutação em recusa, guardas append-only e evidência SAP por corte. Somente dados sintéticos
// (layouts sap-sint-1 e sap-nfe-1); relógio = clock_timestamp() do banco, sem sleep.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, claim, createDatabase, prismaCli, sapBody, sapDraftBody, sapDraftOp, sapIssue, sapNfeDraftBody,
  sapNfeOptions, sapNfeRow, sapOptions, sapRow, server, sha, withClient,
} from "./helpers.mjs";

let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_sap_promo");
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
  return `95${String(seq).padStart(6, "0")}`;
}

/** Chave de documento sintética (44 dígitos) por número. */
const docKey = (n) => String(n).padStart(44, "7");

/** Linha APTA sintética: chave, PA e valor escolhidos pelo teste. */
const row = (ordinal, baseCnpj, { key = ordinal, pa = "2027-01", amount = `${ordinal}.50` } = {}) => sapRow(ordinal, {
  cnpjBase: baseCnpj, pa, documentKey: docKey(key), amount,
  original: { cnpj_base: baseCnpj, competencia: pa, chave_documento: docKey(key), valor: amount.replace(".", ",") },
});

/**
 * Rascunho finalizado por um lease SAP_IMPORT real (fluxo 03A): cria, reivindica, grava linhas/inconsistências e
 * finaliza. Devolve a visão interna do rascunho (totais, contagens, staging).
 */
async function draftWith(baseCnpj, rows, { raw = "bruto", options, issues = [], finalize = true, build = sapDraftBody } = {}) {
  const body = build({ baseCnpj, rawSha256: sha(`${baseCnpj}-${raw}`), ...(options ? { options } : {}) });
  const createdResponse = await sapDraftOp(app, "POST", "", body);
  assert.equal(createdResponse.statusCode, 201, createdResponse.body);
  const draft = createdResponse.json();
  if (!finalize) return (await view(draft.draftId, baseCnpj)).json();
  const claimed = await claim(app, {
    workerId: "sap-worker-promo", kinds: ["SAP_IMPORT"], environment: "demo", baseCnpj, leaseSeconds: 120,
  });
  assert.equal(claimed.statusCode, 200, claimed.body);
  const job = claimed.json();
  assert.equal(job.id, draft.jobId);
  const lease = { environment: "demo", baseCnpj, leaseOwner: job.leaseOwner, version: job.version };
  if (rows.length) {
    const appended = await sapDraftOp(app, "POST", `/${draft.draftId}/rows`, { ...lease, items: rows });
    assert.equal(appended.statusCode, 200, appended.body);
  }
  if (issues.length) {
    const appended = await sapDraftOp(app, "POST", `/${draft.draftId}/issues`, { ...lease, items: issues });
    assert.equal(appended.statusCode, 200, appended.body);
  }
  const done = await sapDraftOp(app, "POST", `/${draft.draftId}/finalize`, {
    ...lease, rowCount: rows.length, issueCount: issues.length, ignored: {}, stagingSha256: sha(`${baseCnpj}-${raw}-staging`),
  });
  assert.equal(done.statusCode, 200, done.body);
  return done.json();
}

const view = (draftId, baseCnpj) => app.inject({
  method: "GET", headers: AUTH, url: `/internal/v1/sap-drafts/${draftId}?environment=demo&baseCnpj=${baseCnpj}`,
});

/** Corpo de confirmação coerente com o rascunho (controles = totais do rascunho, abrangência = PAs dos totais). */
function promotion(draft, overrides = {}) {
  return {
    environment: "demo", baseCnpj: draft.baseCnpj, idempotencyKey: `confirmacao-${randomUUID()}`,
    stagingSha256: draft.stagingSha256, baseVersion: null, mode: "SUBSTITUI",
    controls: { rows: draft.acceptedCount, totals: draft.totals },
    coverage: { competencias: [...new Set(draft.totals.map((total) => total.pa))], branches: "TODAS" },
    ...overrides,
  };
}

const promote = (draftId, body) => app.inject({
  method: "POST", url: `/internal/v1/sap-drafts/${draftId}/promote`, headers: AUTH, payload: body,
});
const lots = (baseCnpj, extra = "") => app.inject({
  method: "GET", headers: AUTH,
  url: `/internal/v1/sap-lots?environment=demo&baseCnpj=${baseCnpj}&layoutVersion=sap-sint-1${extra}`,
});
const lot = (id, baseCnpj, suffix = "") => app.inject({
  method: "GET", headers: AUTH,
  url: `/internal/v1/sap-lots/${id}${suffix}${suffix.includes("?") ? "&" : "?"}environment=demo&baseCnpj=${baseCnpj}`,
});

async function counts(baseCnpj) {
  const [result] = await db(`SELECT
    (SELECT count(*)::int FROM "SapImport" WHERE "baseCnpj" = $1) AS "imports",
    (SELECT count(*)::int FROM "SapFact" f JOIN "SapImport" i ON i."id" = f."importId" WHERE i."baseCnpj" = $1) AS "facts",
    (SELECT count(*)::int FROM "SapCoverage" c JOIN "SapImport" i ON i."id" = c."importId" WHERE i."baseCnpj" = $1)
      AS "coverages"`, [baseCnpj]);
  return result;
}

function assertCode(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.json().code, code);
}

describe("AT-04 · confirmação do rascunho VALIDADO", () => {
  test("promove: versão 1, fatos copiados das linhas APTA com origem, abrangência não verificada, rascunho intacto", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj), row(3, baseCnpj, { pa: "2027-02" })]);
    assert.equal(draft.state, "VALIDADO");
    const before = (await db(`SELECT * FROM "SapImportDraft" WHERE "id" = $1`, [draft.id]))[0];
    const body = promotion(draft, { coverage: { competencias: ["2027-02", "2027-01"], branches: "TODAS" } });
    const response = await promote(draft.id, body);
    assert.equal(response.statusCode, 201, response.body);
    const out = response.json();
    assert.equal(out.created, true);
    assert.equal(out.version, 1);
    assert.equal(out.previousId, null);
    assert.equal(out.draftId, draft.id);
    assert.equal(out.mode, "SUBSTITUI");
    assert.equal(out.factCount, 3);
    assert.equal(out.repeatedKeys, 0);
    assert.equal(out.sha256, draft.rawSha256);
    assert.equal(out.optionsSha256, draft.optionsSha256);
    assert.equal(out.stagingSha256, draft.stagingSha256);
    assert.deepEqual(out.coverage, { competencias: ["2027-01", "2027-02"], branches: "TODAS", verified: false });
    assert.deepEqual(out.controls, { rows: 3, totals: draft.totals });
    for (const hidden of ["rawRef", "options", "keySha256", "requestSha256", "idempotencyKey"]) {
      assert.equal(hidden in out, false, `${hidden} não pode sair`);
    }
    assert.equal(response.body.includes(body.idempotencyKey), false);
    assert.equal(response.body.includes("sap/demo/"), false);

    const facts = await db(`SELECT f."ordinal", f."line", f."sheet", f."pa", f."documentKey", f."metric", f."amount"::text,
        f."rowId" = r."id" AS "sameRow"
      FROM "SapFact" f JOIN "SapImportRow" r ON r."draftId" = $2 AND r."ordinal" = f."ordinal"
      WHERE f."importId" = $1 ORDER BY f."ordinal"`, [out.id, draft.id]);
    assert.deepEqual(facts.map((fact) => [fact.ordinal, fact.line, fact.pa, fact.documentKey, fact.amount, fact.sameRow]), [
      [1, 2, "2027-01", docKey(1), "1.50", true], [2, 3, "2027-01", docKey(2), "2.50", true],
      [3, 4, "2027-02", docKey(3), "3.50", true],
    ]);
    const [stored] = await db(`SELECT "keySha256", "requestSha256", "rawRef", "promotedAt" FROM "SapImport" WHERE "id" = $1`,
      [out.id]);
    assert.match(stored.keySha256, /^[0-9a-f]{64}$/);
    assert.notEqual(stored.keySha256, body.idempotencyKey);
    assert.equal(stored.rawRef, draft.rawRef, "o bruto continua referenciado internamente");
    const after = (await db(`SELECT * FROM "SapImportDraft" WHERE "id" = $1`, [draft.id]))[0];
    assert.deepEqual(after, before, "o rascunho não muda na confirmação");
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 3, coverages: 1 });
  });

  test("replay: mesma chave ou outra chave com o mesmo pedido devolvem o mesmo lote (200), sem duplicar", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj, { pa: "2027-02" })]);
    const body = promotion(draft);
    const first = await promote(draft.id, body);
    assert.equal(first.statusCode, 201, first.body);
    const replay = await promote(draft.id, body);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().id, first.json().id);
    assert.equal(replay.json().created, false);
    // Ordem dos totais e das competências não muda o pedido canônico.
    const reordered = await promote(draft.id, { ...body, idempotencyKey: "outra-chave-mesmo-pedido",
      controls: { ...body.controls, totals: [...body.controls.totals].reverse() },
      coverage: { ...body.coverage, competencias: [...body.coverage.competencias].reverse() } });
    assert.equal(reordered.statusCode, 200, reordered.body);
    assert.equal(reordered.json().id, first.json().id);
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 2, coverages: 1 });
  });

  test("mesma chave com pedido diferente = IDEMPOTENCY_CONFLICT; outro pedido no rascunho promovido = DRAFT_ALREADY_PROMOTED", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj)]);
    const body = promotion(draft);
    assert.equal((await promote(draft.id, body)).statusCode, 201);
    assertCode(await promote(draft.id, { ...body, coverage: { ...body.coverage, branches: "PARCIAIS" } }), 409,
      "IDEMPOTENCY_CONFLICT");
    assertCode(await promote(draft.id, { ...body, idempotencyKey: "outra", coverage: { ...body.coverage, branches: "PARCIAIS" } }),
      409, "DRAFT_ALREADY_PROMOTED");
    // A mesma chave em outro rascunho do escopo também é conflito (a chave identifica uma confirmação).
    const other = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 9 })], { raw: "outro" });
    assertCode(await promote(other.id, promotion(other, { idempotencyKey: body.idempotencyKey, baseVersion: 1 })), 409,
      "IDEMPOTENCY_CONFLICT");
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 1, coverages: 1 });
  });

  test("concorrência: confirmações simultâneas do mesmo rascunho geram exatamente uma versão", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj)]);
    const body = promotion(draft);
    const responses = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      promote(draft.id, { ...body, idempotencyKey: index % 2 ? body.idempotencyKey : `concorrente-${index}` })));
    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
    assert.equal(new Set(responses.map((response) => response.json().id)).size, 1);
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 2, coverages: 1 });
  });

  test("concorrência: dois rascunhos sobre a mesma base -> uma versão nova; o outro recebe BASE_STALE", async () => {
    const baseCnpj = freshBase();
    const first = await draftWith(baseCnpj, [row(1, baseCnpj)], { raw: "a" });
    const second = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 2 })], { raw: "b" });
    const responses = await Promise.all([promote(first.id, promotion(first)), promote(second.id, promotion(second))]);
    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [201, 409]);
    assertCode(responses.find((response) => response.statusCode === 409), 409, "BASE_STALE");
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 1, coverages: 1 });
  });

  test("prévia desatualizada, rascunho bloqueado ou não finalizado: nada é gravado", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj)]);
    assertCode(await promote(draft.id, promotion(draft, { stagingSha256: sha("outra-previa") })), 409, "PREVIEW_STALE");

    const blocked = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 2 }), sapRow(2, {
      status: "REVISAO", cnpjBase: baseCnpj, amount: "-1.00", documentKey: docKey(3) })],
    { raw: "bloqueado", issues: [sapIssue(1, { line: 3 })] });
    assert.equal(blocked.state, "BLOQUEADO");
    assertCode(await promote(blocked.id, promotion({ ...blocked, totals: blocked.totals, acceptedCount: 1 })), 409,
      "DRAFT_NOT_VALIDATED");

    const received = await draftWith(baseCnpj, [], { raw: "recebido", finalize: false });
    assert.equal(received.state, "RECEBIDO");
    assertCode(await promote(received.id, promotion({ ...received, stagingSha256: sha("x"), acceptedCount: 1,
      totals: [{ pa: "2027-01", metric: "DEBITO_APURADO", amount: "1.50", rows: 1 }] })), 409, "DRAFT_NOT_VALIDATED");

    const missing = await promote(randomUUID(), promotion(draft));
    assertCode(missing, 404, "NOT_FOUND");
    const otherScope = await promote(draft.id, promotion(draft, { baseCnpj: freshBase() }));
    assertCode(otherScope, 404, "NOT_FOUND");
    assert.deepEqual(await counts(baseCnpj), { imports: 0, facts: 0, coverages: 0 });
  });

  test("controles exatos: linhas, valor, total ausente ou extra e abrangência sem o PA são recusados", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj, { pa: "2027-02", amount: "10.00" })]);
    const body = promotion(draft);
    const [january, february] = draft.totals;
    const cases = [
      { ...body, controls: { ...body.controls, rows: 3 } },
      { ...body, controls: { ...body.controls, totals: [january, { ...february, amount: "10.01" }] } },
      { ...body, controls: { ...body.controls, totals: [january, { ...february, rows: 2 }] } },
      { ...body, controls: { ...body.controls, totals: [january] } },
      { ...body, controls: { ...body.controls, totals: [january, february,
        { pa: "2027-03", metric: "DEBITO_APURADO", amount: "0.00", rows: 1 }] } },
      { ...body, controls: { ...body.controls, totals: [january, { ...february, metric: "CREDITO_APURADO" }] } },
    ];
    for (const payload of cases) assertCode(await promote(draft.id, payload), 409, "CONTROLS_MISMATCH");
    assertCode(await promote(draft.id, { ...body, coverage: { competencias: ["2027-01"], branches: "TODAS" } }), 409,
      "COVERAGE_MISMATCH");
    // Formato fora do contrato (uma casa decimal, total repetido, campo extra) é 400 antes de qualquer leitura.
    assertCode(await promote(draft.id, { ...body, controls: { ...body.controls, totals: [january, { ...february, amount: "10.0" }] } }),
      400, "INVALID");
    assertCode(await promote(draft.id, { ...body, controls: { ...body.controls, totals: [january, january, february] } }),
      400, "INVALID");
    assertCode(await promote(draft.id, { ...body, rawRef: "sap/demo/x.csv" }), 400, "INVALID");
    assert.deepEqual(await counts(baseCnpj), { imports: 0, facts: 0, coverages: 0 });
    assert.equal((await promote(draft.id, body)).statusCode, 201, "os controles exatos passam");
  });

  test("mesmo bruto com outro mapeamento (ou já registrado no legado) = RAW_ALREADY_PROMOTED, conservador", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj)], { raw: "mesmo" });
    assert.equal((await promote(draft.id, promotion(draft))).statusCode, 201);
    const remapped = await draftWith(baseCnpj, [row(1, baseCnpj)], { raw: "mesmo", options: sapOptions({
      mapeamento: { cnpj_base: "cnpj_base", competencia: "competencia", chave_documento: "chave", valor: "valor_outro" } }) });
    assert.equal(remapped.rawSha256, draft.rawSha256);
    assert.notEqual(remapped.optionsSha256, draft.optionsSha256);
    assertCode(await promote(remapped.id, promotion(remapped, { baseVersion: 1 })), 409, "RAW_ALREADY_PROMOTED");

    const legacyBase = freshBase();
    const legacy = await app.inject({ method: "POST", url: "/internal/v1/sap-imports", headers: AUTH,
      payload: sapBody({ baseCnpj: legacyBase, layoutVersion: "sap-sint-1", sha256: sha(`${legacyBase}-bruto`) }) });
    assert.equal(legacy.statusCode, 201, legacy.body);
    const afterLegacy = await draftWith(legacyBase, [row(1, legacyBase)]);
    assertCode(await promote(afterLegacy.id, promotion(afterLegacy, { baseVersion: 1 })), 409, "RAW_ALREADY_PROMOTED");
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 1, coverages: 1 });
  });

  test("correção: novo bruto vira versão 2 ligada à 1; a versão 1 continua recuperável; base antiga = BASE_STALE", async () => {
    const baseCnpj = freshBase();
    const v1Draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj)], { raw: "v1" });
    const v1 = (await promote(v1Draft.id, promotion(v1Draft))).json();
    const v2Draft = await draftWith(baseCnpj, [row(1, baseCnpj, { amount: "9.99" })], { raw: "v2" });
    assertCode(await promote(v2Draft.id, promotion(v2Draft)), 409, "BASE_STALE");
    const v2Response = await promote(v2Draft.id, promotion(v2Draft, { baseVersion: 1 }));
    assert.equal(v2Response.statusCode, 201, v2Response.body);
    const v2 = v2Response.json();
    assert.deepEqual([v2.version, v2.previousId], [2, v1.id]);

    const v3Draft = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 5 })], { raw: "v3" });
    assertCode(await promote(v3Draft.id, promotion(v3Draft, { baseVersion: 1 })), 409, "BASE_STALE");

    const old = await lot(v1.id, baseCnpj);
    assert.equal(old.statusCode, 200, old.body);
    assert.deepEqual([old.json().version, old.json().factCount], [1, 2]);
    const oldFacts = await lot(v1.id, baseCnpj, "/facts?limit=1");
    assert.deepEqual(oldFacts.json().items.map((fact) => [fact.ordinal, fact.amount]), [[1, "1.50"]]);
    assert.equal(oldFacts.json().nextAfter, 1);
    const page2 = await lot(v1.id, baseCnpj, "/facts?limit=1&afterOrdinal=1");
    assert.deepEqual(page2.json().items.map((fact) => [fact.ordinal, fact.amount, fact.documentKey]), [[2, "2.50", docKey(2)]]);

    const listed = (await lots(baseCnpj)).json();
    assert.deepEqual(listed.items.map((item) => [item.version, item.previousId]), [[1, null], [2, v1.id]]);
    assert.equal(listed.currentVersion, 2);
    assert.equal(listed.nextAfterVersion, null);
    assertCode(await lot(randomUUID(), baseCnpj), 404, "NOT_FOUND");
    assertCode(await lot(v1.id, freshBase()), 404, "NOT_FOUND");
  });

  test("lote legado entre promoções: a versão seguinte liga-se a ele; listagem só mostra promovidos", async () => {
    const baseCnpj = freshBase();
    const v1Draft = await draftWith(baseCnpj, [row(1, baseCnpj)], { raw: "p1" });
    const v1 = (await promote(v1Draft.id, promotion(v1Draft))).json();
    const legacy = await app.inject({ method: "POST", url: "/internal/v1/sap-imports", headers: AUTH,
      payload: sapBody({ baseCnpj, layoutVersion: "sap-sint-1", sha256: sha(`${baseCnpj}-legado`) }) });
    assert.equal(legacy.statusCode, 201, legacy.body);
    assert.equal(legacy.json().version, 2);
    const listed = (await lots(baseCnpj)).json();
    assert.deepEqual([listed.items.map((item) => item.id), listed.currentVersion], [[v1.id], 2]);
    assertCode(await lot(legacy.json().id, baseCnpj), 404, "NOT_FOUND");
    const v3Draft = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 3 })], { raw: "p3" });
    const v3 = await promote(v3Draft.id, promotion(v3Draft, { baseVersion: 2 }));
    assert.equal(v3.statusCode, 201, v3.body);
    assert.deepEqual([v3.json().version, v3.json().previousId], [3, legacy.json().id]);
  });

  test("COMPLEMENTA: fatos disjuntos por chave/PA/métrica; sobreposição na cadeia efetiva é recusada", async () => {
    const baseCnpj = freshBase();
    const baseDraft = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 1 })], { raw: "base" });
    assert.equal((await promote(baseDraft.id, promotion(baseDraft))).statusCode, 201);

    const overlapDraft = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 1, amount: "7.00" })], { raw: "sobrepoe" });
    assertCode(await promote(overlapDraft.id, promotion(overlapDraft, { baseVersion: 1, mode: "COMPLEMENTA" })), 409,
      "COMPLEMENT_OVERLAP");

    const newPeriod = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 1, pa: "2027-02" })], { raw: "outro-pa" });
    assertCode(await promote(newPeriod.id, promotion(newPeriod, { baseVersion: 1, mode: "COMPLEMENTA" })), 409,
      "COMPLEMENT_WITHOUT_BASE");

    const disjoint = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 2 })], { raw: "disjunto" });
    const complement = await promote(disjoint.id, promotion(disjoint, { baseVersion: 1, mode: "COMPLEMENTA" }));
    assert.equal(complement.statusCode, 201, complement.body);
    assert.deepEqual([complement.json().version, complement.json().mode], [2, "COMPLEMENTA"]);

    // Depois de um SUBSTITUI do PA, a cadeia efetiva recomeça: a chave 1 (só na v1, substituída) pode ser complementada.
    const replace = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 3 })], { raw: "substitui" });
    assert.equal((await promote(replace.id, promotion(replace, { baseVersion: 2 }))).statusCode, 201);
    const again = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 1, amount: "8.00" })], { raw: "volta-chave-1" });
    assert.equal((await promote(again.id, promotion(again, { baseVersion: 3, mode: "COMPLEMENTA" }))).statusCode, 201);
    const repeated = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 3, amount: "8.00" })], { raw: "repete-3" });
    assertCode(await promote(repeated.id, promotion(repeated, { baseVersion: 4, mode: "COMPLEMENTA" })), 409,
      "COMPLEMENT_OVERLAP");
    assert.deepEqual(await counts(baseCnpj), { imports: 4, facts: 4, coverages: 4 });
  });

  test("chaves repetidas no rascunho são contadas no lote (não bloqueiam: a 03A não as detecta)", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 1 }), row(2, baseCnpj, { key: 1 }), row(3, baseCnpj)]);
    const out = (await promote(draft.id, promotion(draft))).json();
    assert.deepEqual([out.factCount, out.repeatedKeys], [3, 1]);
  });
});

describe("guardas do banco (migration 202612050004)", () => {
  test("SapImport, SapFact e SapCoverage são append-only; abrangência nunca é verificada", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj)]);
    const out = (await promote(draft.id, promotion(draft))).json();
    for (const sql of [
      `UPDATE "SapImport" SET "mode" = 'COMPLEMENTA' WHERE "id" = '${out.id}'`,
      `DELETE FROM "SapImport" WHERE "id" = '${out.id}'`,
      `TRUNCATE "SapImport" CASCADE`,
      `UPDATE "SapFact" SET "amount" = 0 WHERE "importId" = '${out.id}'`,
      `DELETE FROM "SapFact" WHERE "importId" = '${out.id}'`,
      `UPDATE "SapCoverage" SET "branches" = 'PARCIAIS' WHERE "importId" = '${out.id}'`,
      `DELETE FROM "SapCoverage" WHERE "importId" = '${out.id}'`,
    ]) {
      const error = await sqlError(sql);
      assert.equal(error?.code, "55000", sql);
    }
    const legacy = await app.inject({ method: "POST", url: "/internal/v1/sap-imports", headers: AUTH,
      payload: sapBody({ baseCnpj, sha256: sha(`${baseCnpj}-legado`) }) });
    assert.equal(legacy.statusCode, 201, legacy.body);
    assert.equal((await sqlError(`UPDATE "SapImport" SET "rawBytes" = 1 WHERE "id" = $1`, [legacy.json().id]))?.code, "55000");
    assert.deepEqual(await counts(baseCnpj), { imports: 2, facts: 1, coverages: 1 });
  });

  test("inserção direta incoerente é recusada: rascunho não validado, fatos parciais, fato de outra linha, verificada", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj)]);
    const [d] = await db(`SELECT * FROM "SapImportDraft" WHERE "id" = $1`, [draft.id]);
    const insertImport = (id, extra = {}) => {
      const values = { id, version: 1, previousId: null, factCount: 2, stagingSha256: d.stagingSha256, ...extra };
      return `INSERT INTO "SapImport" ("id", "environment", "baseCnpj", "layoutVersion", "sha256", "version", "rawRef",
        "rawBytes", "draftId", "previousId", "optionsSha256", "stagingSha256", "keySha256", "requestSha256", "mode",
        "promotedAt", "factCount", "repeatedKeys", "controls")
        VALUES ('${values.id}', 'demo', '${baseCnpj}', 'sap-sint-1', '${d.rawSha256}', ${values.version}, '${d.rawRef}',
        ${d.rawBytes}, '${d.id}', ${values.previousId === null ? "NULL" : `'${values.previousId}'`}, '${d.optionsSha256}',
        '${values.stagingSha256}', '${sha("k")}', '${sha("r")}', 'SUBSTITUI', now(), ${values.factCount}, 0, '{}')`;
    };
    const id = randomUUID();
    // Staging divergente do rascunho.
    assert.equal((await sqlError(insertImport(id, { stagingSha256: sha("outro") })))?.code, "55000");
    // factCount diferente das linhas aptas.
    assert.equal((await sqlError(insertImport(id, { factCount: 1 })))?.code, "55000");
    // Versão 2 sem anterior.
    assert.equal((await sqlError(insertImport(id, { version: 2 })))?.code, "55000");
    // Lote coerente, mas sem abrangência e fatos: recusado no commit.
    assert.equal((await sqlError(insertImport(id)))?.code, "55000");
    // Lote + abrangência + só um dos dois fatos: recusado na inclusão dos fatos.
    const partial = await sqlError(`BEGIN; ${insertImport(id)};
      INSERT INTO "SapCoverage" ("importId", "competencias", "branches") VALUES ('${id}', ARRAY['2027-01']::char(7)[], 'TODAS');
      INSERT INTO "SapFact" ("id", "importId", "rowId", "ordinal", "sheet", "line", "cnpjBase", "pa", "documentKey", "metric", "amount")
        SELECT gen_random_uuid(), '${id}', "id", "ordinal", "sheet", "line", "cnpjBase", "pa", "documentKey", "metric", "amount"
        FROM "SapImportRow" WHERE "draftId" = '${d.id}' AND "ordinal" = 1; COMMIT;`);
    assert.equal(partial?.code, "55000");
    // Valor divergente da linha de origem.
    const tampered = await sqlError(`BEGIN; ${insertImport(id)};
      INSERT INTO "SapCoverage" ("importId", "competencias", "branches") VALUES ('${id}', ARRAY['2027-01']::char(7)[], 'TODAS');
      INSERT INTO "SapFact" ("id", "importId", "rowId", "ordinal", "sheet", "line", "cnpjBase", "pa", "documentKey", "metric", "amount")
        SELECT gen_random_uuid(), '${id}', "id", "ordinal", "sheet", "line", "cnpjBase", "pa", "documentKey", "metric", "amount" + 1
        FROM "SapImportRow" WHERE "draftId" = '${d.id}'; COMMIT;`);
    assert.equal(tampered?.code, "55000");
    // Abrangência verificada: CHECK.
    const verified = await sqlError(`BEGIN; ${insertImport(id)};
      INSERT INTO "SapCoverage" ("importId", "competencias", "branches", "verified")
        VALUES ('${id}', ARRAY['2027-01']::char(7)[], 'TODAS', true); COMMIT;`);
    assert.equal(verified?.code, "23514");
    // Lote legado não recebe abrangência.
    const legacy = await app.inject({ method: "POST", url: "/internal/v1/sap-imports", headers: AUTH,
      payload: sapBody({ baseCnpj, sha256: sha(`${baseCnpj}-legado`) }) });
    assert.equal((await sqlError(`INSERT INTO "SapCoverage" ("importId", "competencias", "branches")
      VALUES ('${legacy.json().id}', ARRAY['2027-01']::char(7)[], 'TODAS')`))?.code, "55000");
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 0, coverages: 0 });
    assert.equal((await promote(draft.id, promotion(draft))).statusCode, 201, "a rota continua promovendo o rascunho");
  });
});

describe("evidência SAP na cobertura (corte, abrangência, PA fora)", () => {
  const evidence = (baseCnpj, params = {}) => app.inject({
    method: "GET", headers: AUTH, url: `/internal/v1/coverage/evidence?${new URLSearchParams({
      environment: "demo", baseCnpj, pa: "2027-01", metric: "DEBITO_APURADO", ...params })}`,
  });
  const syncRequest = (baseCnpj) => db(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj",
      "feed", "idempotencyKey", "state", "updatedAt") VALUES ($1, 'demo', 'cred-sap', $2, 'DEBITOS', $3, 'DONE', now())`,
  [randomUUID(), baseCnpj, randomUUID()]);

  test("sem lote: promoted 0; com lote PARCIAIS: lote, filiais, fatos e soma do PA/métrica; PA fora: lista vazia", async () => {
    const baseCnpj = freshBase();
    await syncRequest(baseCnpj);
    const empty = await evidence(baseCnpj);
    assert.equal(empty.statusCode, 200, empty.body);
    assert.deepEqual(empty.json().sap, { promoted: 0, lots: [], truncated: false });

    const draft = await draftWith(baseCnpj, [row(1, baseCnpj), row(2, baseCnpj, { amount: "10.25" })]);
    const out = (await promote(draft.id, promotion(draft, { coverage: { competencias: ["2027-01"], branches: "PARCIAIS" } })))
      .json();
    const [{ promotedAt }] = await db(`SELECT "promotedAt" FROM "SapImport" WHERE "id" = $1`, [out.id]);
    const now = await evidence(baseCnpj);
    assert.deepEqual(now.json().sap, { promoted: 1, truncated: false, lots: [{
      id: out.id, version: 1, layoutVersion: "sap-sint-1", mode: "SUBSTITUI", promotedAt: promotedAt.toISOString(),
      competencias: ["2027-01"], branches: "PARCIAIS", verified: false, facts: 2, amount: "11.75" }] });
    const before = await evidence(baseCnpj, { cutoff: new Date(promotedAt.getTime() - 1).toISOString() });
    assert.deepEqual(before.json().sap, { promoted: 0, lots: [], truncated: false });
    const atCut = await evidence(baseCnpj, { cutoff: promotedAt.toISOString() });
    assert.equal(atCut.json().sap.lots.length, 1, "promotedAt <= corte entra");
    const outside = await evidence(baseCnpj, { pa: "2027-02" });
    assert.deepEqual(outside.json().sap, { promoted: 1, lots: [], truncated: false });
    const otherMetric = await evidence(baseCnpj, { metric: "DEBITO_SALDO" });
    assert.deepEqual([otherMetric.json().sap.lots[0].facts, otherMetric.json().sap.lots[0].amount], [0, "0.00"]);
  });

  test("sem solicitação RFB do escopo a evidência continua 404, mesmo com lote SAP", async () => {
    const baseCnpj = freshBase();
    const draft = await draftWith(baseCnpj, [row(1, baseCnpj)]);
    assert.equal((await promote(draft.id, promotion(draft))).statusCode, 201);
    assertCode(await evidence(baseCnpj), 404, "SCOPE_NOT_FOUND");
  });

  test("limite: mais lotes que o limite marca truncated", async () => {
    const baseCnpj = freshBase();
    await syncRequest(baseCnpj);
    const first = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 1 })], { raw: "l1" });
    await promote(first.id, promotion(first));
    const second = await draftWith(baseCnpj, [row(1, baseCnpj, { key: 2 })], { raw: "l2" });
    await promote(second.id, promotion(second, { baseVersion: 1, mode: "COMPLEMENTA" }));
    const limited = await evidence(baseCnpj, { limit: "1" });
    assert.deepEqual([limited.json().sap.lots.map((item) => item.version), limited.json().sap.truncated], [[2], true]);
  });
});

describe("lote do arquivo modelo sap-nfe-1 (SPEC 03C F4)", () => {
  // Código próprio por raiz: a tabela tem unicidade global.
  const codeOf = (baseCnpj) => baseCnpj.slice(-4);
  const register = (baseCnpj, code = codeOf(baseCnpj)) => db(`INSERT INTO "SapCompanyCode" ("code", "baseCnpj", "updatedAt")
    VALUES ($1, $2, now()) ON CONFLICT ("baseCnpj") DO UPDATE SET "code" = $1`, [code, baseCnpj]);
  const saida = (ordinal, baseCnpj, { key = ordinal, ...extra } = {}) => sapNfeRow(ordinal, {
    cnpjBase: baseCnpj, documentKey: docKey(key), empresaCodigo: codeOf(baseCnpj), ...extra });
  const entrada = (ordinal, baseCnpj, extra = {}) => saida(ordinal, baseCnpj, {
    operacao: "ENTRADA", cfop: "1102", metric: "CBS_ENTRADA_INFORMADA", ...extra });
  const nfeDraft = (baseCnpj, rows, raw = "nfe") => draftWith(baseCnpj, rows, {
    raw, build: sapNfeDraftBody, options: sapNfeOptions({ codigoEmpresa: codeOf(baseCnpj) }) });
  const evidence = async (baseCnpj, metric = "DEBITO_APURADO") => {
    const response = await app.inject({ method: "GET", headers: AUTH, url: `/internal/v1/coverage/evidence?${
      new URLSearchParams({ environment: "demo", baseCnpj, pa: "2027-01", metric })}` });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().sap;
  };
  const syncRequest = (baseCnpj) => db(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj",
      "feed", "idempotencyKey", "state", "updatedAt") VALUES ($1, 'demo', 'cred-sap', $2, 'DEBITOS', $3, 'DONE', now())`,
  [randomUUID(), baseCnpj, randomUUID()]);

  test("a mesma chave como Saída e Entrada vira dois fatos, sem repetição, com totais separados e atributos da nota", async () => {
    const baseCnpj = freshBase();
    await register(baseCnpj);
    const draft = await nfeDraft(baseCnpj, [
      saida(1, baseCnpj, { key: 7, amount: "0.90" }), entrada(2, baseCnpj, { key: 7, amount: "0.90", numeroNf: "7" })]);
    const response = await promote(draft.id, promotion(draft));
    assert.equal(response.statusCode, 201, response.body);
    const saved = response.json();
    assert.deepEqual([saved.layoutVersion, saved.version, saved.factCount, saved.repeatedKeys], ["sap-nfe-1", 1, 2, 0]);
    assert.deepEqual(saved.controls.totals, [
      { pa: "2027-01", metric: "CBS_ENTRADA_INFORMADA", amount: "0.90", rows: 1 },
      { pa: "2027-01", metric: "DEBITO_APURADO", amount: "0.90", rows: 1 }]);
    const { items } = (await lot(saved.id, baseCnpj, "/facts")).json();
    assert.deepEqual(items.map((item) => [item.documentKey, item.metric, item.amount]), [
      [docKey(7), "DEBITO_APURADO", "0.90"], [docKey(7), "CBS_ENTRADA_INFORMADA", "0.90"]]);
    assert.deepEqual(items[1], {
      ordinal: 2, sheet: "NFe", line: 3, cnpjBase: baseCnpj, pa: "2027-01", documentKey: docKey(7),
      metric: "CBS_ENTRADA_INFORMADA", amount: "0.90", empresaCodigo: codeOf(baseCnpj), operacao: "ENTRADA", cfop: "1102",
      numeroNf: "7", valorTotal: "100.00" });
    const seen = (await view(draft.id, baseCnpj)).json();
    assert.equal(seen.lotId, saved.id, "o rascunho informa o lote que gerou");
  });

  test("lote só de Entradas não gera débito nem fato que cubra o débito", async () => {
    const baseCnpj = freshBase();
    await register(baseCnpj);
    await syncRequest(baseCnpj);
    const draft = await nfeDraft(baseCnpj, [entrada(1, baseCnpj, { amount: "50.00" }), entrada(2, baseCnpj, { amount: "5.00" })]);
    assert.equal((await view(draft.id, baseCnpj)).json().lotId, null);
    assert.equal((await promote(draft.id, promotion(draft))).statusCode, 201);
    const [{ debitos }] = await db(`SELECT count(*)::int AS "debitos" FROM "SapFact" WHERE "cnpjBase" = $1
      AND "metric" = 'DEBITO_APURADO'`, [baseCnpj]);
    assert.equal(debitos, 0);
    const sap = await evidence(baseCnpj);
    assert.deepEqual(sap.lots.map((item) => [item.layoutVersion, item.facts, item.amount]), [["sap-nfe-1", 0, "0.00"]]);
  });

  test("código SAP trocado ou ausente recusa o rascunho sem gravar; o lote já gravado continua respondendo ao replay", async () => {
    const baseCnpj = freshBase();
    const draft = await nfeDraft(baseCnpj, [saida(1, baseCnpj)]);
    assertCode(await promote(draft.id, promotion(draft)), 409, "COMPANY_CODE_CHANGED");
    await register(baseCnpj, `N${baseCnpj.slice(-3)}`);
    assertCode(await promote(draft.id, promotion(draft)), 409, "COMPANY_CODE_CHANGED");
    assert.deepEqual(await counts(baseCnpj), { imports: 0, facts: 0, coverages: 0 });

    await register(baseCnpj);
    const body = promotion(draft);
    assert.equal((await promote(draft.id, body)).statusCode, 201);
    await register(baseCnpj, `N${baseCnpj.slice(-3)}`);
    const replay = await promote(draft.id, body);
    assert.deepEqual([replay.statusCode, replay.json().created], [200, false]);
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 1, coverages: 1 });
  });

  test("troca de código em andamento: a confirmação espera e decide pelo código que ficou", async () => {
    const baseCnpj = freshBase();
    await register(baseCnpj);
    const draft = await nfeDraft(baseCnpj, [saida(1, baseCnpj)]);
    await withClient(pg, url, async (client) => {
      await client.query("BEGIN");
      await client.query(`UPDATE "SapCompanyCode" SET "code" = $1 WHERE "baseCnpj" = $2`, [`N${baseCnpj.slice(-3)}`, baseCnpj]);
      const pending = promote(draft.id, promotion(draft));
      // Só solta a troca depois que a confirmação estiver de fato bloqueada por ela.
      for (let waiting = 0, tries = 0; waiting === 0; tries += 1) {
        assert.ok(tries < 500, "a confirmação não esperou a troca de código");
        [{ waiting }] = await db(`SELECT count(*)::int AS "waiting" FROM pg_stat_activity
          WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`);
      }
      await client.query("COMMIT");
      assertCode(await pending, 409, "COMPANY_CODE_CHANGED");
    });
    assert.deepEqual(await counts(baseCnpj), { imports: 0, facts: 0, coverages: 0 });
  });

  test("duplo clique com Saída e Entrada grava um lote só", async () => {
    const baseCnpj = freshBase();
    await register(baseCnpj);
    const draft = await nfeDraft(baseCnpj, [saida(1, baseCnpj), entrada(2, baseCnpj)]);
    const body = promotion(draft);
    const answers = await Promise.all([promote(draft.id, body), promote(draft.id, body)]);
    assert.deepEqual(answers.map((item) => item.statusCode).sort(), [200, 201]);
    assert.equal(answers[0].json().id, answers[1].json().id);
    assert.deepEqual(await counts(baseCnpj), { imports: 1, facts: 2, coverages: 1 });
  });

  test("substituir com filiais parciais troca o período inteiro, Saídas e Entradas; outro período fica; complementar soma o que falta", async () => {
    const baseCnpj = freshBase();
    await register(baseCnpj);
    await syncRequest(baseCnpj);
    const first = await nfeDraft(baseCnpj, [
      saida(1, baseCnpj, { amount: "10.00" }), entrada(2, baseCnpj), saida(3, baseCnpj, { pa: "2027-02" })], "v1");
    assert.equal((await promote(first.id, promotion(first))).statusCode, 201);
    // Entrada da chave 1, que já existe como Saída: complemento aceito, porque a operação é outra.
    const extra = await nfeDraft(baseCnpj, [entrada(1, baseCnpj, { key: 1 })], "v2");
    assert.equal((await promote(extra.id, promotion(extra, { baseVersion: 1, mode: "COMPLEMENTA" }))).statusCode, 201);
    assert.deepEqual((await evidence(baseCnpj)).lots.map((item) => [item.version, item.facts]), [[2, 0], [1, 1]]);
    const partial = await nfeDraft(baseCnpj, [entrada(1, baseCnpj, { key: 9 })], "v3");
    assert.equal((await promote(partial.id, promotion(partial, {
      baseVersion: 2, coverage: { competencias: ["2027-01"], branches: "PARCIAIS" } }))).statusCode, 201);
    // A cadeia vai do mais novo até o primeiro SUBSTITUI: em 01/2027 só vale a versão 3; em 02/2027, a versão 1.
    const covering = async (pa) => (await app.inject({ method: "GET", headers: AUTH,
      url: `/internal/v1/sap-lots?environment=demo&baseCnpj=${baseCnpj}&layoutVersion=sap-nfe-1&pa=${pa}` })).json()
      .items.map((item) => [item.version, item.mode]);
    assert.deepEqual(await covering("2027-01"), [[1, "SUBSTITUI"], [2, "COMPLEMENTA"], [3, "SUBSTITUI"]]);
    assert.deepEqual(await covering("2027-02"), [[1, "SUBSTITUI"]]);
    const late = await nfeDraft(baseCnpj, [saida(1, baseCnpj, { key: 1 })], "v4");
    assert.equal((await promote(late.id, promotion(late, { baseVersion: 3, mode: "COMPLEMENTA" }))).statusCode, 201,
      "a chave 1 saiu da cadeia com a substituição parcial, então não conta como repetida");
  });
});
