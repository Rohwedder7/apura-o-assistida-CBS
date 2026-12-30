// Migrations em PostgreSQL real, inclusive recuperação AT-06 (CBS_TEST_DATABASE_URL); bases sintéticas descartáveis.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import {
  ADMIN_URL, AUTH, FIXTURES_DIR, PERSISTENCE_DIR, createDatabase, prismaCli, server, sha, withClient,
} from "./helpers.mjs";

const NEW_MIGRATION = "202612040002_lote_escopo_versao";
const JOB_MIGRATION = "202612040003_job_fila";
const QUOTA_MIGRATION = "202612040004_cota_sync_estados";
const DOWNLOAD_MIGRATION = "202612050001_download_rfb";
const COVERAGE_MIGRATION = "202612050002_cobertura_fatos";
const SAP_MIGRATION = "202612050003_sap_rascunho";
const PROMO_MIGRATION = "202612050004_sap_promocao";
const RECON_MIGRATION = "202612050005_conciliacao_run";
const TOKEN_MIGRATION = "202612070001_rfb_token_erros";
const OFFICIAL_MIGRATION = "202612070002_fatos_oficiais";
const PROCEDENCIA_MIGRATION = "202612090001_procedencia_lote";
const COFRE_MIGRATION = "202612110001_cofre_credencial_rfb";
const CONFIG_MIGRATION = "202612150001_config_receita";
const CRED_ENV_MIGRATION = "202612160001_rfb_credencial_ambiente";
const EVENT_MIGRATION = "202612170001_rfb_eventos";
const HTTP_MIGRATION = "202612180001_rfb_http";
const DOMINIO_MIGRATION = "202612190001_rfb_dominio_15";
const HISTORICO_MIGRATION = "202612200001_rfb_historico_tipado";
const JOBS_HISTORICO_MIGRATION = "202612200002_rfb_jobs_historico";
const ACCESS_MIGRATION = "202612210001_acesso_por_empresa";
const SAP_CODE_MIGRATION = "202612240001_codigo_sap_empresa";
const SAP_NFE_MIGRATION = "202612240002_sap_nfe_staging";
const GRAVADOS_MIGRATION = "202612270001_conciliacao_dados_gravados";
const CHAVE_MIGRATION = "202612280001_conciliacao_chave_oficial";
const TRATATIVA_MIGRATION = "202612290001_tratativa";
const DECISAO_MIGRATION = "202612290002_tratativa_decisao";
const FECHAMENTO_MIGRATION = "202612290003_fechamento_execucao";
const LEGACY_MIGRATIONS = ["202612030001_init", "202612040001_auth_empresas"];
let legacyDir;
let through0002Dir;
let through0003Dir;
let through0004Dir;
let through0005Dir;
let through0006Dir;
let through0007Dir;
let through0008Dir;
let through0009Dir;
let through0010Dir;
let through0011Dir;

function copyMigrations(names) {
  const dir = mkdtempSync(path.join(tmpdir(), "cbs-legacy-migrations-"));
  const source = path.join(PERSISTENCE_DIR, "prisma", "migrations");
  cpSync(path.join(source, "migration_lock.toml"), path.join(dir, "migration_lock.toml"));
  for (const name of names) cpSync(path.join(source, name), path.join(dir, name), { recursive: true });
  return dir;
}

before(() => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  legacyDir = copyMigrations(LEGACY_MIGRATIONS);
  through0002Dir = copyMigrations([...LEGACY_MIGRATIONS, NEW_MIGRATION]);
  through0003Dir = copyMigrations([...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION]);
  through0004Dir = copyMigrations([...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION]);
  through0005Dir = copyMigrations([...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION]);
  through0006Dir = copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
  ]);
  through0007Dir = copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
    SAP_MIGRATION,
  ]);
  through0008Dir = copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
    SAP_MIGRATION, PROMO_MIGRATION,
  ]);
  through0009Dir = copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
    SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION,
  ]);
  through0010Dir = copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
    SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION,
  ]);
  through0011Dir = copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
    SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION,
  ]);
});

after(() => {
  rmSync(legacyDir, { recursive: true, force: true });
  rmSync(through0002Dir, { recursive: true, force: true });
  rmSync(through0003Dir, { recursive: true, force: true });
  rmSync(through0004Dir, { recursive: true, force: true });
  rmSync(through0005Dir, { recursive: true, force: true });
  rmSync(through0006Dir, { recursive: true, force: true });
  rmSync(through0007Dir, { recursive: true, force: true });
  rmSync(through0008Dir, { recursive: true, force: true });
  rmSync(through0009Dir, { recursive: true, force: true });
  rmSync(through0010Dir, { recursive: true, force: true });
  rmSync(through0011Dir, { recursive: true, force: true });
});

function deployLegacy(url, dir = legacyDir) {
  const result = prismaCli(["migrate", "deploy", "--config", "test/legacy.prisma.config.ts"], url,
    { CBS_TEST_MIGRATIONS_PATH: dir });
  assert.equal(result.status, 0, result.output);
}

const deployAll = (url) => prismaCli(["migrate", "deploy"], url);
const drift = (url) => prismaCli(
  ["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"], url,
);

async function snapshot(client) {
  const requests = await client.query(`SELECT "id" FROM "SyncRequest" ORDER BY "id"`);
  const batches = await client.query(`SELECT "id", "requestId", "schemaVersion", "recordCount",
    "capturedAt", "generatedAt" FROM "SourceBatch" ORDER BY "id"`);
  return { requests: requests.rows, batches: batches.rows };
}

async function columns(client, table) {
  const result = await client.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY column_name`,
    [table],
  );
  return result.rows.map((row) => row.column_name);
}

async function readiness(url) {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const app = server(prisma);
  try {
    return (await app.inject({ method: "GET", url: "/internal/v1/readiness", headers: AUTH })).statusCode;
  } finally {
    await app.close();
    await prisma.$disconnect();
  }
}

describe("migration 202612040002", () => {
  test("P8 base vazia: todas as migrations aplicam e o esquema não deriva do schema.prisma", async () => {
    const url = await createDatabase(pg, "cbs_empty");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
  });

  test("P9/P10 base legada: preserva contagens e IDs, faz backfill e readiness passa de 503 a 200", async () => {
    const url = await createDatabase(pg, "cbs_legacy");
    deployLegacy(url);
    await withClient(pg, url, (client) => client.query(readFileSync(path.join(FIXTURES_DIR, "legacy-starter.sql"), "utf8")));
    const before = await withClient(pg, url, snapshot);
    assert.equal(before.requests.length, 7);
    assert.equal(before.batches.length, 5);
    assert.equal(await readiness(url), 503, "migration pendente deve deixar a persistência indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(drift(url).status, 0);
    assert.equal(await readiness(url), 200);

    await withClient(pg, url, async (client) => {
      assert.deepEqual(await snapshot(client), before);
      const { rows } = await client.query(`SELECT "id", "environment", "baseCnpj", "origin", "sha256", "version",
        "rawRef", "rawBytes" FROM "SourceBatch" ORDER BY "id"`);
      const lower = (pair) => pair.repeat(32);
      assert.deepEqual(rows.map((row) => [row.environment, row.baseCnpj, row.origin, row.sha256, row.version, row.rawRef, row.rawBytes]), [
        ["demo", "00123456", "RFB_DEBITOS", lower("a1"), 2, null, null],
        ["demo", "00123456", "RFB_DEBITOS", lower("b2"), 1, null, null],
        ["demo", "00123456", "RFB_CREDITOS", lower("a1"), 1, null, null],
        ["homologacao", "00123456", "RFB_DEBITOS", lower("a1"), 1, null, null],
        ["demo", "00654321", "RFB_DEBITOS", lower("a1"), 1, null, null],
      ]);
      const failed = await client.query(
        `SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "finished_at" IS NULL OR "rolled_back_at" IS NOT NULL`,
      );
      assert.equal(failed.rows[0].n, 0);
    });

    // A sequência continua após o backfill: próximo lote do escopo legado recebe a versão 3.
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const app = server(prisma);
    try {
      const response = await app.inject({
        method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
        payload: {
          requestId: "10000000-0000-4000-8000-000000000007", environment: "demo", baseCnpj: "00123456",
          origin: "RFB_DEBITOS", sha256: sha("legado-novo"), schemaVersion: "1",
          generatedAt: "2026-11-06T09:00:00Z", recordCount: 0,
        },
      });
      assert.equal(response.statusCode, 201, response.body);
      assert.equal(response.json().version, 3);
      // Repetir um hash legado (gravado em maiúsculas) devolve o lote existente.
      const repeated = await app.inject({
        method: "POST", url: "/internal/v1/source-batches", headers: AUTH,
        payload: {
          requestId: "10000000-0000-4000-8000-000000000007", environment: "demo", baseCnpj: "00123456",
          origin: "RFB_DEBITOS", sha256: "a1".repeat(32), schemaVersion: "1",
          generatedAt: "2026-11-06T09:00:00Z", recordCount: 0,
        },
      });
      assert.equal(repeated.statusCode, 200, repeated.body);
      assert.equal(repeated.json().id, "20000000-0000-4000-8000-000000000001");
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
  });

  test("N9 base com (escopo, hash) duplicado: aborta com mensagem clara e esquema intacto", async () => {
    const url = await createDatabase(pg, "cbs_dup");
    deployLegacy(url);
    await withClient(pg, url, (client) => client.query(readFileSync(path.join(FIXTURES_DIR, "legacy-duplicates.sql"), "utf8")));
    const before = await withClient(pg, url, snapshot);
    const columnsBefore = await withClient(pg, url, (client) => columns(client, "SourceBatch"));

    const deployed = deployAll(url);
    assert.notEqual(deployed.status, 0, "deploy deveria falhar");
    assert.match(deployed.output, /CBS 01A: 1 grupo\(s\) de SourceBatch com o mesmo escopo e sha256/);

    await withClient(pg, url, async (client) => {
      assert.deepEqual(await snapshot(client), before);
      assert.deepEqual(await columns(client, "SourceBatch"), columnsBefore);
      assert.deepEqual(await columns(client, "SourceBatchItem"), []);
      assert.deepEqual(await columns(client, "SapImport"), []);
      assert.deepEqual(await columns(client, "Job"), [], "0003 não pode ser aplicada depois de 0002 falhar");
      assert.deepEqual(await columns(client, "QuotaReservation"), [], "0004 não pode ser aplicada depois de 0002 falhar");
      const hashes = await client.query(`SELECT "sha256" FROM "SourceBatch" ORDER BY "id"`);
      assert.deepEqual(hashes.rows.map((row) => row.sha256), ["C3".repeat(32), "c3".repeat(32)]);
      const record = await client.query(
        `SELECT "finished_at" IS NULL AS failed FROM "_prisma_migrations" WHERE "migration_name" = $1`, [NEW_MIGRATION],
      );
      // O Prisma registra a tentativa como falha; recuperação: corrigir dados e `prisma migrate resolve --rolled-back`.
      assert.deepEqual(record.rows, [{ failed: true }]);
    });
    assert.equal(await readiness(url), 503);
  });
});

describe("migration 202612040003 (fila de jobs)", () => {
  test("base legada em 0002: readiness 503; 0003 preserva contagens e IDs, cria Job vazia e readiness 200", async () => {
    const url = await createDatabase(pg, "cbs_job_legacy");
    deployLegacy(url);
    await withClient(pg, url, (client) => client.query(readFileSync(path.join(FIXTURES_DIR, "legacy-starter.sql"), "utf8")));
    deployLegacy(url, through0002Dir);
    const before = await withClient(pg, url, async (client) => ({
      ...(await snapshot(client)),
      scoped: (await client.query(`SELECT "id", "environment", "baseCnpj", "origin", "sha256", "version"
        FROM "SourceBatch" ORDER BY "id"`)).rows,
    }));
    assert.equal(before.requests.length, 7);
    assert.equal(before.batches.length, 5);
    assert.deepEqual(await withClient(pg, url, (client) => columns(client, "Job")), []);
    assert.equal(await readiness(url), 503, "sem a tabela Job a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);

    await withClient(pg, url, async (client) => {
      const after = {
        ...(await snapshot(client)),
        scoped: (await client.query(`SELECT "id", "environment", "baseCnpj", "origin", "sha256", "version"
          FROM "SourceBatch" ORDER BY "id"`)).rows,
      };
      assert.deepEqual(after, before);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Job"`)).rows[0].n, 0);
      const applied = await client.query(
        `SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
         ORDER BY "migration_name"`,
      );
      // A 0006 (02C, ADR 008), a 0007 (03A, ADR 009), a 0008 (03B, ADR 010) e a 0009 (04A-2a, ADR 012) são aditivas:
      // só criam tabelas e colunas anuláveis novas, sem tocar nas contagens acima.
      assert.deepEqual(applied.rows.map((row) => row.migration_name), [
        ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
        SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
        COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
        HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION, SAP_CODE_MIGRATION,
        SAP_NFE_MIGRATION, GRAVADOS_MIGRATION, CHAVE_MIGRATION, TRATATIVA_MIGRATION, DECISAO_MIGRATION,
        FECHAMENTO_MIGRATION,
      ]);
      // Mudança intencional da 02A (ADR 006): a 0003 não toca SyncRequest, mas o deploy completo inclui a 0004, que
      // acrescenta etaSeconds, errorCode e remoteOpenedAt; a 0005 (02B, ADR 007) acrescenta concludedAt. A relação com
      // Job continua só em Job.syncRequestId. A 0013 (06D, ADR 016) acrescenta downloadHost e a 0014 (06F-1, ADR 018)
      // configVersion.
      assert.deepEqual(await columns(client, "SyncRequest"), [
        "baseCnpj", "concludedAt", "configVersion", "credentialRef", "downloadHost", "environment", "errorCode", "etaSeconds", "feed", "id", "idempotencyKey",
        "nextAttemptAt", "openedAt", "rejectedSha256", "rejectionPath", "remoteErrorCode", "remoteOpenedAt", "state",
        "ticket", "updatedAt",
      ]);
    });
  });
});

const SYNC_COLUMNS_0003 = [
  "baseCnpj", "credentialRef", "environment", "feed", "id", "idempotencyKey", "nextAttemptAt", "openedAt", "state",
  "ticket", "updatedAt",
];

/** Erro do PostgreSQL ao executar `sql`; null quando a instrução passa. */
async function sqlError(client, sql, params = []) {
  await client.query("SAVEPOINT tentativa");
  try {
    await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT tentativa");
    return null;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT tentativa");
    return error;
  }
}

const insertSync = (id, state, extra = {}) => ({
  sql: `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "ticket",
          "state", "errorCode", "etaSeconds", "remoteOpenedAt", "updatedAt")
        VALUES ($1::uuid, 'demo', 'cred-sintetica-01', '00999999', 'DEBITOS', $7, $2, $3, $4, $5, $6, now())`,
  params: [id, extra.ticket ?? null, state, extra.errorCode ?? null, extra.etaSeconds ?? null, extra.remoteOpenedAt ?? null, id],
});

const insertReservation = (id, requestId, slot, extra = {}) => ({
  sql: `INSERT INTO "QuotaReservation" ("id", "requestId", "environment", "credentialRef", "feed", "bucketDate",
          "quotaTz", "slot", "outcome", "suspendedUntil", "resolvedAt")
        VALUES ($1, $2, 'demo', 'cred-sintetica-01', 'DEBITOS', $3, 'America/Sao_Paulo', $4, $5, $6, $7)`,
  params: [id, requestId, extra.bucketDate ?? "2026-12-04", slot, extra.outcome ?? "RESERVED", extra.suspendedUntil ?? null,
    extra.resolvedAt ?? null],
});

describe("migration 202612040004 (cota e estados da sincronização, SPEC 02A)", () => {
  test("base legada em 0003: estados DONE/PENDING intactos, colunas novas nulas, QuotaReservation vazia, sem drift", async () => {
    const url = await createDatabase(pg, "cbs_quota_legacy");
    deployLegacy(url);
    await withClient(pg, url, (client) => client.query(readFileSync(path.join(FIXTURES_DIR, "legacy-starter.sql"), "utf8")));
    deployLegacy(url, through0003Dir);
    const stateOf = (client) => client.query(
      `SELECT "id", "state", "ticket", "updatedAt", "nextAttemptAt" FROM "SyncRequest" ORDER BY "id"`,
    );
    const before = await withClient(pg, url, async (client) => (await stateOf(client)).rows);
    assert.deepEqual(before.map((row) => row.state), ["DONE", "DONE", "DONE", "DONE", "DONE", "PENDING", "PENDING"]);
    assert.equal(await readiness(url), 503, "sem a 0004 a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual((await stateOf(client)).rows, before, "a migration não reescreve linhas");
      const added = await client.query(`SELECT count(*)::int AS n FROM "SyncRequest"
        WHERE "etaSeconds" IS NOT NULL OR "errorCode" IS NOT NULL OR "remoteOpenedAt" IS NOT NULL`);
      assert.equal(added.rows[0].n, 0);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "QuotaReservation"`)).rows[0].n, 0);
    });
  });

  test("estado fora do conjunto aborta a 0004 com contagem e sem alterar o esquema", async () => {
    const url = await createDatabase(pg, "cbs_quota_bad");
    deployLegacy(url, through0003Dir);
    await withClient(pg, url, (client) => client.query(
      `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state", "updatedAt")
       VALUES ('40000000-0000-4000-8000-000000000001', 'demo', 'cred-demo', '00123456', 'DEBITOS', 'idem-x', 'ESTRANHO', now())`,
    ));
    const deployed = deployAll(url);
    assert.notEqual(deployed.status, 0, "deploy deveria falhar");
    assert.match(deployed.output, /CBS 02A: 1 SyncRequest\(s\) com estado fora do conjunto permitido/);
    assert.ok(!deployed.output.includes("ESTRANHO"), "a mensagem traz só a contagem");
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await columns(client, "SyncRequest"), SYNC_COLUMNS_0003);
      assert.deepEqual(await columns(client, "QuotaReservation"), []);
      const row = await client.query(`SELECT "state" FROM "SyncRequest"`);
      assert.deepEqual(row.rows, [{ state: "ESTRANHO" }]);
    });
    assert.equal(await readiness(url), 503);
  });

  test("rollback manual do ADR 006 roda sem erro, volta ao esquema da 0003 e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_quota_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      // Ordem inversa: a 0009 (04A-2a), a 0008 (03B), a 0007 (03A), a 0006 (02C) e a 0005 (02B) saem antes da 0004.
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0009.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0008.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0007.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0006.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0005.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0004.sql"), "utf8"));
      assert.deepEqual(await columns(client, "SyncRequest"), SYNC_COLUMNS_0003);
      assert.deepEqual(await columns(client, "QuotaReservation"), []);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [QUOTA_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
  });

  test("CHECKs de estado, coerência e cota rejeitam o que a máquina de estados não admite", async () => {
    const url = await createDatabase(pg, "cbs_quota_checks");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await client.query("BEGIN");
      const id = (n) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      const rejects = async (statement, constraint) => {
        const error = await sqlError(client, statement.sql, statement.params);
        assert.ok(error, `deveria violar ${constraint}`);
        assert.ok(["23514", "23505"].includes(error.code), `${constraint}: ${error.code}`);
        if (constraint) assert.equal(error.constraint, constraint);
      };
      const accepts = async (statement) => assert.equal(await sqlError(client, statement.sql, statement.params), null);

      await rejects(insertSync(id(1), "ESTRANHO"), "SyncRequest_state_check");
      await rejects(insertSync(id(2), "PENDENTE", { remoteOpenedAt: "2026-12-04T10:00:00Z" }), "SyncRequest_ticket_state_check");
      await rejects(insertSync(id(3), "PENDENTE", { ticket: "tq-1" }), "SyncRequest_remote_opened_check");
      await rejects(insertSync(id(4), "ERRO"), "SyncRequest_error_state_check");
      await rejects(insertSync(id(5), "ABERTURA_INCERTA", { ticket: "tq-5", errorCode: "ABERTURA_INCERTA" }),
        "SyncRequest_ticket_state_check");
      await rejects(insertSync(id(6), "SOLICITADA", { etaSeconds: -1 }), "SyncRequest_eta_check");
      await rejects(insertSync(id(7), "ERRO", { errorCode: "texto livre" }), "SyncRequest_error_code_check");
      for (const [index, state] of ["SOLICITADA", "ABRINDO", "COTA_ESGOTADA", "DONE", "PENDING"].entries()) {
        await accepts(insertSync(id(10 + index), state));
      }
      await accepts(insertSync(id(20), "PENDENTE", { ticket: "tq-20", remoteOpenedAt: "2026-12-04T10:00:00Z", etaSeconds: 0 }));
      await accepts(insertSync(id(21), "ABERTURA_INCERTA", { errorCode: "ABERTURA_INCERTA" }));
      await accepts(insertSync(id(22), "ERRO", { errorCode: "RFB_NAO_AUTORIZADO" }));
      await rejects(insertSync(id(23), "PENDENTE", { ticket: "tq-20", remoteOpenedAt: "2026-12-04T10:00:00Z" }),
        "SyncRequest_environment_credentialRef_ticket_key");

      const r = (n) => `60000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      await rejects(insertReservation(r(1), id(20), 0), "QuotaReservation_slot_check");
      await rejects(insertReservation(r(2), id(20), 5), "QuotaReservation_slot_check");
      await rejects(insertReservation(r(3), id(20), 1, { outcome: "OUTRO", resolvedAt: "2026-12-04T10:00:00Z" }),
        "QuotaReservation_outcome_check");
      await rejects(insertReservation(r(4), id(20), 1, { resolvedAt: "2026-12-04T10:00:00Z" }),
        "QuotaReservation_resolved_check");
      await rejects(insertReservation(r(5), id(20), 1, { outcome: "ACCEPTED" }), "QuotaReservation_resolved_check");
      await rejects(insertReservation(r(6), id(20), 1, { outcome: "ACCEPTED", resolvedAt: "2026-12-04T10:00:00Z",
        suspendedUntil: "2026-12-04T11:00:00Z" }), "QuotaReservation_suspended_check");
      await accepts(insertReservation(r(7), id(20), 1));
      await rejects(insertReservation(r(8), id(21), 1), "QuotaReservation_environment_credentialRef_feed_bucketDate__key");
      await rejects(insertReservation(r(9), id(20), 2), "QuotaReservation_requestId_live_key");
      await accepts(insertReservation(r(10), id(22), 2, { outcome: "REJECTED", resolvedAt: "2026-12-04T10:00:00Z",
        suspendedUntil: "2026-12-04T11:00:00Z" }));
      await accepts(insertReservation(r(11), id(22), 3));
      const fk = await sqlError(client, `DELETE FROM "SyncRequest" WHERE "id" = $1`, [id(20)]);
      assert.equal(fk?.code, "23503", "FK RESTRICT protege a reserva");
      await client.query("ROLLBACK");
    });
  });
});

const PARKED_REQUEST = "70000000-0000-4000-8000-000000000001";
const PARKED_JOB = "70000000-0000-4000-8000-0000000000a1";
const RUNNING_REQUEST = "70000000-0000-4000-8000-000000000002";
const RUNNING_JOB = "70000000-0000-4000-8000-0000000000a2";
const LATER_JOB = "70000000-0000-4000-8000-0000000000a3";
const LATER_REQUEST = "70000000-0000-4000-8000-000000000003";

/** Base em 0004 com o que a 02A deixa: job estacionado 47 h em AGUARDA_DOWNLOAD e solicitações em outros estados. */
async function seedParked(client) {
  const request = (id, state, ticket, key) => client.query(
    `INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "ticket", "state",
       "remoteOpenedAt", "nextAttemptAt", "updatedAt")
     VALUES ($1, 'demo', 'cred-sintetica-01', 'SIMCICLO', 'DEBITOS', $4, $3, $2,
       CASE WHEN $2::varchar IN ('PENDENTE', 'CONCLUIDA') THEN now() - interval '2 hours' END,
       now() + interval '47 hours', now() - interval '90 minutes')`, [id, state, ticket, key]);
  const job = (id, requestId, step, nextAttempt) => client.query(
    `INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload", "maxAttempts",
       "syncRequestId", "step", "checkpoint", "nextAttemptAt", "updatedAt")
     VALUES ($1::uuid, 'SYNC_FEED', 'demo', 'SIMCICLO', $1::varchar, $2,
       '{"feed":"DEBITOS","credentialRef":"cred-sintetica-01"}'::jsonb, 64, $3::uuid, $4,
       '{"polls":3}'::jsonb, ${nextAttempt}, now())`, [id, sha(id), requestId, step]);
  await request(PARKED_REQUEST, "CONCLUIDA", "sim-ciclo-estacionado", "idem-estacionado");
  await job(PARKED_JOB, PARKED_REQUEST, "AGUARDA_DOWNLOAD", "now() + interval '47 hours'");
  await request(RUNNING_REQUEST, "PENDENTE", "sim-ciclo-consultando", "idem-consultando");
  await job(RUNNING_JOB, RUNNING_REQUEST, "AGUARDA_SITUACAO", "now() + interval '2 minutes'");
  await request(LATER_REQUEST, "SOLICITADA", null, "idem-solicitada");
  await job(LATER_JOB, LATER_REQUEST, null, "now() + interval '3 hours'");
}

describe("migration 202612050001 (download da Receita, SPEC 02B)", () => {
  test("P6 base em 0004 com job estacionado: backfill de concludedAt, job acordado, demais intactos, sem drift", async () => {
    const url = await createDatabase(pg, "cbs_download_legacy");
    deployLegacy(url, through0004Dir);
    await withClient(pg, url, seedParked);
    const untouched = (client) => client.query(
      `SELECT "id", "nextAttemptAt", "step", "checkpoint", "state", "attempts" FROM "Job" WHERE "id" <> $1 ORDER BY "id"`,
      [PARKED_JOB]);
    const before = await withClient(pg, url, async (client) => ({
      others: (await untouched(client)).rows,
      updatedAt: (await client.query(`SELECT "updatedAt" FROM "SyncRequest" WHERE "id" = $1`, [PARKED_REQUEST])).rows[0].updatedAt,
    }));
    assert.equal(await readiness(url), 503, "sem a 0005 a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      const sync = (await client.query(`SELECT "state", "concludedAt", "nextAttemptAt" <= now() AS "due" FROM "SyncRequest"
        WHERE "id" = $1`, [PARKED_REQUEST])).rows[0];
      assert.equal(sync.state, "CONCLUIDA");
      assert.equal(sync.concludedAt.toISOString(), before.updatedAt.toISOString(), "backfill = updatedAt");
      assert.equal(sync.due, true);
      const parked = (await client.query(`SELECT "state", "step", "checkpoint", "attempts", "nextAttemptAt" <= now() AS "due"
        FROM "Job" WHERE "id" = $1`, [PARKED_JOB])).rows[0];
      assert.deepEqual(parked, { state: "QUEUED", step: "AGUARDA_DOWNLOAD", checkpoint: { polls: 3 }, attempts: 0, due: true });
      assert.deepEqual((await untouched(client)).rows, before.others, "só o job estacionado muda");
      const others = await client.query(`SELECT count(*)::int AS n FROM "SyncRequest" WHERE "concludedAt" IS NOT NULL`);
      assert.equal(others.rows[0].n, 1);
    });

    // O job acordado é reclamado já, sem esperar as 47 h da 02A.
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const app = server(prisma);
    try {
      const claimed = await app.inject({ method: "POST", url: "/internal/v1/jobs/claim", headers: AUTH,
        payload: { workerId: "worker-pos-migracao", kinds: ["SYNC_FEED"], environment: "demo", baseCnpj: "SIMCICLO" } });
      assert.equal(claimed.statusCode, 200, claimed.body);
      assert.equal(claimed.json().id, PARKED_JOB);
      const view = await app.inject({ method: "GET", url: `/internal/v1/syncs/${PARKED_JOB}?environment=demo&baseCnpj=SIMCICLO`,
        headers: AUTH });
      assert.equal(view.json().concludedAt, before.updatedAt.toISOString());
      assert.ok(view.json().downloadElapsedSeconds >= 90 * 60);
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
  });

  test("rollback manual do ADR 007 remove concludedAt e o CHECK e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_download_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0009.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0008.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0007.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0006.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0005.sql"), "utf8"));
      assert.ok(!(await columns(client, "SyncRequest")).includes("concludedAt"));
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [DOWNLOAD_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
  });
});

const LEGACY_REQUEST = "00000000-0000-4000-8000-0000000c0001";
const LEGACY_BATCH = "00000000-0000-4000-8000-0000000c00b1";

async function seedLegacyBatch(client) {
  await client.query(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey",
      "state", "updatedAt") VALUES ($1, 'demo', 'cred-legado', 'SIMCICLO', 'DEBITOS', 'idem-legado', 'DONE', now())`,
  [LEGACY_REQUEST]);
  await client.query(`INSERT INTO "SourceBatch" ("id", "requestId", "environment", "baseCnpj", "origin", "sha256", "version",
      "schemaVersion", "generatedAt", "recordCount") VALUES ($1, $2, 'demo', 'SIMCICLO', 'RFB_DEBITOS', $3, 1,
      'sint1.0123456789ab', now(), 1)`, [LEGACY_BATCH, LEGACY_REQUEST, sha("legado-sint1")]);
  await client.query(`INSERT INTO "SourceBatchItem" ("id", "batchId", "ordinal", "itemKey", "amount")
    VALUES ('00000000-0000-4000-8000-0000000c0101', $1, 1, '000000000000000001', 1234.56)`, [LEGACY_BATCH]);
}

describe("migration 202612050002 (fatos versionados e cobertura, SPEC 02C)", () => {
  test("base em 0005 com lote sint-1: 0006 é aditiva, lote intacto e sem fatos, evidência sem declaração, sem drift", async () => {
    const url = await createDatabase(pg, "cbs_coverage_legacy");
    deployLegacy(url, through0005Dir);
    await withClient(pg, url, seedLegacyBatch);
    const before = await withClient(pg, url, snapshot);
    assert.equal(await readiness(url), 503, "sem a 0006 a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await snapshot(client), before, "lotes e solicitações preservados");
      const facts = await client.query(`SELECT count(*)::int AS n FROM "RfbFactVersion"`);
      const declared = await client.query(`SELECT count(*)::int AS n FROM "FeedCoverage"`);
      assert.deepEqual([facts.rows[0].n, declared.rows[0].n], [0, 0], "sint-1 nunca é reclassificado");
    });
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const app = server(prisma);
    try {
      const view = await app.inject({ method: "GET", headers: AUTH,
        url: "/internal/v1/coverage/evidence?environment=demo&baseCnpj=SIMCICLO&pa=2026-11&metric=DEBITO_APURADO" });
      assert.equal(view.statusCode, 200, view.body);
      assert.equal(view.json().declaration, null);
      assert.deepEqual(view.json().batches.map((batch) => [batch.id, batch.hasDeclaration]), [[LEGACY_BATCH, false]]);
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
  });

  test("rollback manual do ADR 008 remove tabelas e gatilhos, preserva lotes e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_coverage_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedLegacyBatch);
    const before = await withClient(pg, url, snapshot);
    await withClient(pg, url, async (client) => {
      // Ordem inversa: a 0009, a 0008 e a 0007 saem antes da 0006.
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0009.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0008.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0007.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0006.sql"), "utf8"));
      assert.deepEqual(await columns(client, "RfbFactVersion"), []);
      assert.deepEqual(await columns(client, "FeedCoverage"), []);
      const functions = await client.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'cbs_%append_only%'`);
      assert.equal(functions.rows[0].n, 0);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [COVERAGE_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.deepEqual(await snapshot(client), before);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
  });
});

const SAP_TABLES = ["SapImportDraft", "SapImportRow", "SapImportIssue"];

async function sapSnapshot(client) {
  const legacy = await client.query(`SELECT "id", "environment", "baseCnpj", "layoutVersion", "sha256", "version"
    FROM "SapImport" ORDER BY "id"`);
  const jobs = await client.query(`SELECT "id", "kind", "state" FROM "Job" ORDER BY "id"`);
  return { ...(await snapshot(client)), legacy: legacy.rows, jobs: jobs.rows };
}

async function seedLegacySap(client) {
  await seedLegacyBatch(client);
  await client.query(`INSERT INTO "SapImport" ("id", "environment", "baseCnpj", "layoutVersion", "sha256", "version")
    VALUES ('00000000-0000-4000-8000-0000000c05a1', 'demo', 'SIMCICLO', 'saidas-v1', $1, 1)`, [sha("sap-legado")]);
}

describe("migration 202612050003 (rascunho SAP, SPEC 03A)", () => {
  test("base em 0006 com SapImport legado: 0007 é aditiva, nada promovido nem reclassificado, sem drift", async () => {
    const url = await createDatabase(pg, "cbs_sap_legacy");
    deployLegacy(url, through0006Dir);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    assert.equal(await readiness(url), 503, "sem a 0007 a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await sapSnapshot(client), before, "SapImport, lotes, jobs e solicitações preservados");
      for (const table of SAP_TABLES) {
        const count = await client.query(`SELECT count(*)::int AS n FROM "${table}"`);
        assert.equal(count.rows[0].n, 0, `${table} nasce vazia`);
      }
    });
  });

  test("rollback manual do ADR 009 remove tabelas e gatilhos, preserva SapImport e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_sap_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0009.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0008.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0007.sql"), "utf8"));
      for (const table of SAP_TABLES) assert.deepEqual(await columns(client, table), []);
      const functions = await client.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'cbs_sap_%'`);
      assert.equal(functions.rows[0].n, 0);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [SAP_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.deepEqual(await sapSnapshot(client), before);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
  });
});

const PROMO_TABLES = ["SapFact", "SapCoverage"];
const PROMO_COLUMNS = ["controls", "draftId", "factCount", "keySha256", "mode", "optionsSha256", "previousId",
  "promotedAt", "repeatedKeys", "requestSha256", "stagingSha256"];

describe("migration 202612050004 (promoção SAP, SPEC 03B)", () => {
  test("base em 0007 com SapImport legado: 0008 é aditiva, legado intacto com campos nulos, sem drift, readiness 503->200", async () => {
    const url = await createDatabase(pg, "cbs_promo_legacy");
    deployLegacy(url, through0007Dir);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    assert.equal(await readiness(url), 503, "sem a 0008 a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await sapSnapshot(client), before, "SapImport legado, lotes, jobs e solicitações preservados");
      const legacy = await client.query(`SELECT ${PROMO_COLUMNS.map((column) => `"${column}"`).join(", ")} FROM "SapImport"`);
      assert.equal(legacy.rows.length, 1);
      assert.ok(Object.values(legacy.rows[0]).every((value) => value === null), "lote legado sem campos de promoção");
      for (const table of [...SAP_TABLES, ...PROMO_TABLES]) {
        const count = await client.query(`SELECT count(*)::int AS n FROM "${table}"`);
        assert.equal(count.rows[0].n, 0, `${table} vazia`);
      }
      // Legado continua aceito pela rota 01A depois da 0008 (campos de promoção nulos), mas é append-only.
      const update = await client.query(`UPDATE "SapImport" SET "rawBytes" = 1`).catch((error) => error);
      assert.equal(update.code, "55000");
    });
  });

  test("rollback manual do ADR 010 remove fatos, abrangência, colunas e gatilhos, preserva o legado e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_promo_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0009.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0008.sql"), "utf8"));
      for (const table of PROMO_TABLES) assert.deepEqual(await columns(client, table), []);
      const remaining = (await columns(client, "SapImport")).filter((column) => PROMO_COLUMNS.includes(column));
      assert.deepEqual(remaining, []);
      const functions = await client.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'cbs_sap_promo_%'`);
      assert.equal(functions.rows[0].n, 0);
      const triggers = await client.query(`SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relname = 'SapImport' AND NOT t.tgisinternal`);
      assert.equal(triggers.rows[0].n, 0);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [PROMO_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.deepEqual(await sapSnapshot(client), before);
      // Sem a 0008 o legado volta a ser o da 03A: rascunhos intactos (tabelas da 0007 continuam).
      for (const table of SAP_TABLES) assert.notDeepEqual(await columns(client, table), []);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
  });
});

const RECON_TABLES = ["ReconciliationRun", "ReconciliationFinding"];

describe("migration 202612050005 (run de conciliação, SPEC 04A-2a)", () => {
  test("base em 0008 com SapImport legado: 0009 é aditiva, tabelas vazias, sem drift, readiness 503->200", async () => {
    const url = await createDatabase(pg, "cbs_recon_legacy");
    deployLegacy(url, through0008Dir);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    assert.equal(await readiness(url), 503, "sem a 0009 a persistência deve ficar indisponível");

    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await sapSnapshot(client), before, "SapImport legado, lotes, jobs e solicitações preservados");
      for (const table of RECON_TABLES) {
        const count = await client.query(`SELECT count(*)::int AS n FROM "${table}"`);
        assert.equal(count.rows[0].n, 0, `${table} nasce vazia`);
      }
    });
  });

  test("rollback manual do ADR 012 remove tabelas, funções e gatilhos, preserva o resto e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_recon_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    // Um run gravado pela rota: o rollback o apaga junto com as tabelas (ADR 012).
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const app = server(prisma);
    try {
      const vector = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "reconciliation-run-ae.json"), "utf8"));
      const created = await app.inject({ method: "POST", url: "/internal/v1/reconciliation-runs", headers: AUTH,
        payload: vector });
      assert.equal(created.statusCode, 201, created.body);
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0009.sql"), "utf8"));
      for (const table of RECON_TABLES) assert.deepEqual(await columns(client, table), []);
      const functions = await client.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'cbs_recon_%'`);
      assert.equal(functions.rows[0].n, 0);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [RECON_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.deepEqual(await sapSnapshot(client), before);
      // A 0008 continua intacta.
      for (const table of PROMO_TABLES) assert.notDeepEqual(await columns(client, table), []);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
  });
});

describe("migration 202612070001 (token e codigoErro, SPEC 02D-1)", () => {
  test("base em 0009 com legado: 0010 é aditiva, sem drift, readiness 503->200; rollback-0010 volta e reaplica", async () => {
    const url = await createDatabase(pg, "cbs_token_migration");
    deployLegacy(url, through0009Dir);
    await withClient(pg, url, seedLegacySap);
    const before = await withClient(pg, url, sapSnapshot);
    assert.equal(await readiness(url), 503, "sem a 0010 a persistência deve ficar indisponível");
    assert.equal(deployAll(url).status, 0);
    assert.equal(drift(url).status, 0);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await sapSnapshot(client), before);
      const nulls = await client.query(`SELECT count(*)::int AS n FROM "SyncRequest" WHERE "remoteErrorCode" IS NOT NULL`);
      assert.equal(nulls.rows[0].n, 0);
      await client.query(`INSERT INTO "RfbTokenReservation" ("id","environment","credentialRef","holder")
        VALUES (gen_random_uuid(), 'homologacao', 'cred-sintetica-01', 'worker-a')`);
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0010.sql"), "utf8"));
      assert.deepEqual(await columns(client, "RfbTokenReservation"), []);
      assert.ok(!(await columns(client, "SyncRequest")).includes("remoteErrorCode"));
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [TOKEN_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.deepEqual(await sapSnapshot(client), before);
    });
    assert.equal(await readiness(url), 503);
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
  });
});

const SINT2_BATCH = "00000000-0000-4000-8000-0000000d0b01";

/** Lote sint-2 promovido (fatos e declaração), gravado em SQL na base 0010 como a 02C o gravaria. */
async function seedSint2Facts(client) {
  await seedLegacyBatch(client);
  const request = "00000000-0000-4000-8000-0000000d0a01";
  await client.query(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey",
      "state", "updatedAt") VALUES ($1, 'demo', 'cred-legado', 'SIMCICLO', 'DEBITOS', 'idem-sint2', 'DONE', now())`, [request]);
  await client.query(`INSERT INTO "SourceBatch" ("id", "requestId", "environment", "baseCnpj", "origin", "sha256", "version",
      "schemaVersion", "generatedAt", "recordCount", "capturedAt") VALUES ($1, $2, 'demo', 'SIMCICLO', 'RFB_DEBITOS', $3, 2,
      'sint2.0123456789ab', '2026-12-04T10:00:00Z', 2, now() - interval '1 hour')`, [SINT2_BATCH, request, sha("sint2")]);
  for (const [ordinal, key, amount] of [[1, "000DEB001", "1234.56"], [2, "000DEB002", "0.00"]]) {
    await client.query(`INSERT INTO "SourceBatchItem" ("id", "batchId", "ordinal", "itemKey", "amount")
      VALUES (gen_random_uuid(), $1, $2, $3, $4)`, [SINT2_BATCH, ordinal, key, amount]);
    await client.query(`INSERT INTO "RfbFactVersion" ("id", "environment", "baseCnpj", "feed", "itemKey", "pa", "metric",
        "amount", "originAt", "originSource", "knownAt", "contentHash", "versionSeq", "batchId", "ordinal")
      VALUES (gen_random_uuid(), 'demo', 'SIMCICLO', 'DEBITOS', $1, '2026-11', 'DEBITO_APURADO', $2,
        '2026-12-04T10:00:00Z', 'GERADO_EM', now() - interval '1 hour', $3, 1, $4, $5)`,
    [key, amount, sha(`conteudo-${key}`), SINT2_BATCH, ordinal]);
  }
  await client.query(`INSERT INTO "FeedCoverage" ("id", "environment", "baseCnpj", "side", "feed", "seq", "state", "reasons",
      "batchId", "validFrom", "rulesVersion") VALUES (gen_random_uuid(), 'demo', 'SIMCICLO', 'RFB', 'DEBITOS', 1,
      'INDETERMINADA', ARRAY['SEM_BASELINE'], $1, now() - interval '1 hour', 'cobertura-02c.1')`, [SINT2_BATCH]);
}

async function evidenceJson(url) {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const app = server(prisma);
  try {
    const response = await app.inject({ method: "GET", headers: AUTH,
      url: "/internal/v1/coverage/evidence?environment=demo&baseCnpj=SIMCICLO&pa=2026-11&metric=DEBITO_APURADO&cutoff=2026-12-07T00:00:00Z" });
    assert.equal(response.statusCode, 200, response.body);
    return response.body;
  } finally {
    await app.close();
    await prisma.$disconnect();
  }
}

const factSnapshot = async (client) => (await client.query(`SELECT "itemKey", "pa", "metric", "amount"::text, "originAt",
  "knownAt", "contentHash", "versionSeq", "batchId", "ordinal" FROM "RfbFactVersion" ORDER BY "batchId", "ordinal"`)).rows;

describe("migration 202612070002 (fatos oficiais, SPEC 02D-3)", () => {
  test("base em 0010 com fatos sint-2: 0011 é aditiva, evidência byte a byte idêntica, sem drift, readiness 503->200", async () => {
    const url = await createDatabase(pg, "cbs_official_migration");
    deployLegacy(url, through0010Dir);
    await withClient(pg, url, seedSint2Facts);
    const before = { facts: await withClient(pg, url, factSnapshot), evidence: await evidenceJson(url) };
    assert.equal(await readiness(url), 503, "sem a 0011 a persistência deve ficar indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    const after = { facts: await withClient(pg, url, factSnapshot), evidence: await evidenceJson(url) };
    assert.deepEqual(after.facts, before.facts);
    assert.equal(after.evidence, before.evidence, "hash da evidência sint-2 inalterado");
    await withClient(pg, url, async (client) => {
      const nulls = await client.query(`SELECT count(*)::int AS n FROM "RfbFactVersion" WHERE "valueSource" IS NOT NULL
        OR "origem" IS NOT NULL OR "attributes" IS NOT NULL`);
      assert.equal(nulls.rows[0].n, 0, "nenhum backfill");
    });
  });

  test("rollback-0011 aborta sem alterar nada se houver fato oficial; sem fato oficial, volta e reaplica", async () => {
    const url = await createDatabase(pg, "cbs_official_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedSint2Facts);
    const evidence = await evidenceJson(url);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8"));
      assert.ok(!(await columns(client, "RfbFactVersion")).includes("valueSource"));
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [OFFICIAL_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    assert.equal(await evidenceJson(url), evidence);
    // Agora com um fato oficial: o rollback precisa abortar sem tocar no esquema.
    await withClient(pg, url, async (client) => {
      await client.query(`INSERT INTO "SourceBatchItem" ("id", "batchId", "ordinal", "itemKey", "amount")
        VALUES (gen_random_uuid(), $1, 3, 'of1:0:55:SINTETICA-NFE-0001', 70)`, [SINT2_BATCH]);
      await client.query(`INSERT INTO "RfbFactVersion" ("id", "environment", "baseCnpj", "feed", "itemKey", "pa", "metric",
          "amount", "originAt", "originSource", "knownAt", "contentHash", "versionSeq", "batchId", "ordinal", "origem",
          "documento", "documentKey", "sourcePointer", "valueSource", "attributes")
        VALUES (gen_random_uuid(), 'demo', 'SIMCICLO', 'DEBITOS', 'of1:0:55:SINTETICA-NFE-0001', '2026-06',
          'DEBITO_APURADO', 70, now(), 'ATUALIZADO_EM', now(), $1, 1, $2, 3, 0, 55, 'SINTETICA-NFE-0001',
          '/apuracao/0/debitos/0/cbs/apurado', 'INFORMADO', '{}')`, [sha("oficial"), SINT2_BATCH]);
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0011.sql"), "utf8")),
        /rollback-0011 abortado/);
      await client.query("ROLLBACK");
      assert.ok((await columns(client, "RfbFactVersion")).includes("valueSource"));
    });
    assert.equal(await readiness(url), 200);
  });
});

// SPEC 05I · procedência persistida do lote da Receita (aditiva, backfill explícito, rollback manual).
const batchSnapshot = async (client) => (await client.query(`SELECT "id", "requestId", "origin", "sha256", "version",
  "schemaVersion", "recordCount", "capturedAt", "generatedAt" FROM "SourceBatch" ORDER BY "id"`)).rows;

describe("migration 202612090001 (procedência do lote, SPEC 05I)", () => {
  test("base em 0011 com lotes: 0012 faz backfill RECEITA_FEDERAL, preserva lotes e fatos, sem drift, readiness 503->200", async () => {
    const url = await createDatabase(pg, "cbs_procedencia_migration");
    deployLegacy(url, through0011Dir);
    await withClient(pg, url, seedSint2Facts);
    const before = await withClient(pg, url, async (client) => ({
      batches: await batchSnapshot(client), facts: await factSnapshot(client),
    }));
    assert.ok(before.batches.length >= 2, "lotes pré-existentes para o backfill");
    assert.ok(!(await withClient(pg, url, (client) => columns(client, "SourceBatch"))).includes("procedencia"));
    assert.equal(await readiness(url), 503, "sem a 0012 a persistência deve ficar indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    const diff = drift(url);
    assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
    assert.equal(await readiness(url), 200);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await batchSnapshot(client), before.batches);
      assert.deepEqual(await factSnapshot(client), before.facts);
      const values = await client.query(`SELECT "procedencia", count(*)::int AS n FROM "SourceBatch" GROUP BY 1`);
      assert.deepEqual(values.rows, [{ procedencia: "RECEITA_FEDERAL", n: before.batches.length }]);
      const nullable = await client.query(`SELECT is_nullable, column_default FROM information_schema.columns
        WHERE table_name = 'SourceBatch' AND column_name = 'procedencia'`);
      assert.equal(nullable.rows[0].is_nullable, "NO");
      await assert.rejects(client.query(`UPDATE "SourceBatch" SET "procedencia" = 'SAP' WHERE "id" = $1`, [SINT2_BATCH]),
        /SourceBatch_procedencia_check/);
      await assert.rejects(client.query(`UPDATE "SourceBatch" SET "origin" = 'SAP_X' WHERE "id" = $1`, [SINT2_BATCH]),
        /SourceBatch_procedencia_check/);
    });
  });

  test("rollback-0012 remove coluna, CHECK e registro sem perder lotes; reaplica com backfill e sem drift", async () => {
    const url = await createDatabase(pg, "cbs_procedencia_rollback");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedSint2Facts);
    const before = await withClient(pg, url, batchSnapshot);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0012.sql"), "utf8"));
      assert.ok(!(await columns(client, "SourceBatch")).includes("procedencia"));
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [PROCEDENCIA_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      const constraint = await client.query(`SELECT count(*)::int AS n FROM pg_constraint
        WHERE conname = 'SourceBatch_procedencia_check'`);
      assert.equal(constraint.rows[0].n, 0);
      assert.deepEqual(await batchSnapshot(client), before);
    });
    assert.equal(await readiness(url), 503);
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await batchSnapshot(client), before);
      const values = await client.query(`SELECT DISTINCT "procedencia" FROM "SourceBatch"`);
      assert.deepEqual(values.rows, [{ procedencia: "RECEITA_FEDERAL" }]);
    });
  });

  test("0013 (SPEC 06D): readiness exige a tabela e a coluna; rollback aborta com RFB_TOKEN_TEST e reaplica sem drift", async () => {
    const url = await createDatabase(pg, "cbs_cofre_rollback");
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    await withClient(pg, url, seedSint2Facts);
    const before = await withClient(pg, url, batchSnapshot);
    const rollback = readFileSync(path.join(FIXTURES_DIR, "rollback-0013.sql"), "utf8");
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0014.sql"), "utf8"));
      await client.query(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash",
        "payload", "maxAttempts", "nextAttemptAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'RFB_TOKEN_TEST', 'producao', '99900001', 'teste-rollback', $1, '{}'::jsonb, 1,
          now(), now(), now())`, [sha("rollback-0013")]);
      await assert.rejects(client.query(rollback), /rollback-0013 abortado/);
      await client.query("ROLLBACK");
      assert.ok((await columns(client, "SyncRequest")).includes("downloadHost"), "nada mudou no aborto");
      await client.query(`DELETE FROM "Job" WHERE "kind" = 'RFB_TOKEN_TEST'`);
      await client.query(rollback);
      assert.ok(!(await columns(client, "SyncRequest")).includes("downloadHost"));
      const table = await client.query(`SELECT to_regclass('"RfbCredential"') IS NULL AS "gone"`);
      assert.equal(table.rows[0].gone, true);
      await assert.rejects(client.query(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey",
        "payloadHash", "payload", "nextAttemptAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'RFB_TOKEN_TEST', 'producao', '99900001', 'k', $1, '{}'::jsonb, now(), now(), now())`,
      [sha("x")]), /Job_kind_check/);
      assert.deepEqual(await batchSnapshot(client), before);
    });
    assert.equal(await readiness(url), 503);
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    await withClient(pg, url, async (client) => assert.deepEqual(await batchSnapshot(client), before));
  });
});

describe("upgrade de uma base 06E (até 202612110001) para a 06F-2", () => {
  test("credencial ATIVA de producao, job pendente e solicitação sem configVersion: 0014 e 0015 aplicam sem perda", async () => {
    const url = await createDatabase(pg, "cbs_upgrade_06e");
    const through0013 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION,
    ]);
    const ref = `rfb-${"d".repeat(32)}`;
    const request = "80000000-0000-4000-8000-000000000001";
    const job = "80000000-0000-4000-8000-0000000000a1";
    try {
      deployLegacy(url, through0013);
      await withClient(pg, url, async (client) => {
        const [{ id: user }] = (await client.query(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role",
          "updatedAt") VALUES (gen_random_uuid(), 'upgrade@sintetico.invalid', 'Admin sintético', $1, 'ADMIN', now())
          RETURNING "id"::text`, ["x".repeat(40)])).rows;
        const [{ id: company }] = (await client.query(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
          VALUES (gen_random_uuid(), '99900088000100', 'Empresa sintética 06E', now()) RETURNING "id"::text`)).rows;
        await client.query(`INSERT INTO "RfbCredential" ("id", "companyId", "environment", "credentialRef", "clientIdLast4",
          "state", "createdByUserId") VALUES (gen_random_uuid(), $1, 'producao', $2, 'DDDD', 'ATIVA', $3)`, [company, ref, user]);
        assert.ok(!(await columns(client, "SyncRequest")).includes("configVersion"), "base 06E sem configVersion");
        await client.query(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed",
          "idempotencyKey", "state", "updatedAt") VALUES ($1, 'producao', $2, '99900088', 'DEBITOS', 'idem-upgrade-06e',
          'SOLICITADA', now())`, [request, ref]);
        await client.query(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash",
          "payload", "maxAttempts", "syncRequestId", "nextAttemptAt", "updatedAt")
          VALUES ($1::uuid, 'SYNC_FEED', 'producao', '99900088', $1::varchar, $2, $3::jsonb, 64, $4::uuid,
            now() - interval '1 minute', now())`,
        [job, sha(job), JSON.stringify({ feed: "DEBITOS", credentialRef: ref }), request]);
      });
      assert.equal(await readiness(url), 503, "sem a 0014/0015 a persistência fica indisponível");

      const deployed = deployAll(url);
      assert.equal(deployed.status, 0, deployed.output);
      const diff = drift(url);
      assert.equal(diff.status, 0, `drift detectado:\n${diff.output}`);
      assert.equal(await readiness(url), 200);
      await withClient(pg, url, async (client) => {
        const config = (await client.query(`SELECT "version", "activeEnvironment", "change", "actorUserId",
          "homologacaoDownloadHosts", "producaoDownloadHosts" FROM "RfbConfigVersion"`)).rows;
        assert.deepEqual(config, [{ version: 1, activeEnvironment: "homologacao", change: "SEED", actorUserId: null,
          homologacaoDownloadHosts: [], producaoDownloadHosts: [] }]);
        const pending = (await client.query(`SELECT j."state", j."configVersion" AS "jobVersion", s."state" AS "syncState",
          s."configVersion" AS "syncVersion" FROM "Job" j JOIN "SyncRequest" s ON s."id" = j."syncRequestId"
          WHERE j."id" = $1`, [job])).rows;
        assert.deepEqual(pending, [{ state: "QUEUED", jobVersion: null, syncState: "SOLICITADA", syncVersion: null }],
          "linhas existentes ficam com configVersion nulo (= versão 1)");
        const creds = (await client.query(`SELECT "environment", "credentialRef", "clientIdLast4", "state"
          FROM "RfbCredential" ORDER BY "environment"`)).rows;
        assert.deepEqual(creds, [
          { environment: "homologacao", credentialRef: ref, clientIdLast4: "DDDD", state: "ATIVA" },
          { environment: "producao", credentialRef: ref, clientIdLast4: "DDDD", state: "ATIVA" },
        ]);
      });
      // O job pendente da 06E continua sendo reclamado em producao, com configVersion nulo (o worker usa a versão 1).
      const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      const app = server(prisma);
      try {
        const claimed = await app.inject({ method: "POST", url: "/internal/v1/jobs/claim", headers: AUTH,
          payload: { workerId: "worker-upgrade-06e", kinds: ["SYNC_FEED"], environment: "producao", baseCnpj: "99900088" } });
        assert.equal(claimed.statusCode, 200, claimed.body);
        assert.equal(claimed.json().id, job);
        assert.equal(claimed.json().configVersion, null);
      } finally {
        await app.close();
        await prisma.$disconnect();
      }
    } finally {
      rmSync(through0013, { recursive: true, force: true });
    }
  });
});

describe("migration 202612160001 (credencial por ambiente, SPEC 06F-2)", () => {
  test("copia cada ATIVA de producao para homologacao com o mesmo ref; rollback-0015 aborta com exclusiva e reaplica", async () => {
    const url = await createDatabase(pg, "cbs_credenv");
    const through0014 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION,
    ]);
    const ativa = `rfb-${"a".repeat(32)}`;
    const revogada = `rfb-${"b".repeat(32)}`;
    const exclusiva = `rfb-${"c".repeat(32)}`;
    try {
      deployLegacy(url, through0014);
      await withClient(pg, url, async (client) => {
        const [{ id: user }] = (await client.query(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role",
          "updatedAt") VALUES (gen_random_uuid(), 'mig@sintetico.invalid', 'Admin sintético', $1, 'ADMIN', now())
          RETURNING "id"::text`, ["x".repeat(40)])).rows;
        const [{ id: company }] = (await client.query(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
          VALUES (gen_random_uuid(), '99900099000100', 'Empresa sintética', now()) RETURNING "id"::text`)).rows;
        await client.query(`INSERT INTO "RfbCredential" ("id", "companyId", "environment", "credentialRef",
          "clientIdLast4", "state", "createdByUserId", "revokedAt") VALUES
          (gen_random_uuid(), $1, 'producao', $2, 'AAAA', 'ATIVA', $4, NULL),
          (gen_random_uuid(), $1, 'producao', $3, 'BBBB', 'REVOGADA', $4, now())`, [company, ativa, revogada, user]);
      });
      assert.equal(deployAll(url).status, 0);
      assert.equal(await readiness(url), 200);
      assert.equal(drift(url).status, 0);
      const rows = (client) => client.query(`SELECT "environment", "credentialRef", "clientIdLast4", "state"
        FROM "RfbCredential" ORDER BY "environment", "credentialRef"`).then((r) => r.rows);
      const expected = [
        { environment: "homologacao", credentialRef: ativa, clientIdLast4: "AAAA", state: "ATIVA" },
        { environment: "producao", credentialRef: ativa, clientIdLast4: "AAAA", state: "ATIVA" },
        { environment: "producao", credentialRef: revogada, clientIdLast4: "BBBB", state: "REVOGADA" },
      ];
      const rollback = readFileSync(path.join(FIXTURES_DIR, "rollback-0015.sql"), "utf8");
      await withClient(pg, url, async (client) => {
        assert.deepEqual(await rows(client), expected);
        // Credencial que só existe em homologacao: o rollback aborta sem alterar nada.
        await client.query(`INSERT INTO "RfbCredential" ("id", "companyId", "environment", "credentialRef",
          "clientIdLast4", "state", "createdByUserId")
          SELECT gen_random_uuid(), "companyId", 'homologacao', $1, 'CCCC', 'GRAVANDO', "createdByUserId"
          FROM "RfbCredential" LIMIT 1`, [exclusiva]);
        await assert.rejects(client.query(rollback), /rollback-0015 abortado/);
        await client.query("ROLLBACK");
        assert.equal((await rows(client)).length, 4, "nada mudou no aborto");
        await client.query(`DELETE FROM "RfbCredential" WHERE "credentialRef" = $1`, [exclusiva]);
        await client.query(rollback);
        assert.deepEqual(await rows(client), expected.filter((row) => row.environment === "producao"));
        await assert.rejects(client.query(`UPDATE "RfbCredential" SET "environment" = 'homologacao'`),
          /RfbCredential_environment_check/);
      });
      assert.equal(deployAll(url).status, 0);
      assert.equal(drift(url).status, 0);
      await withClient(pg, url, async (client) => assert.deepEqual(await rows(client), expected));
    } finally {
      rmSync(through0014, { recursive: true, force: true });
    }
  });
});

describe("migration 202612170001 (eventos da Receita, SPEC 06F-3)", () => {
  test("cria RfbEvent append-only sem drift; rollback-0016 remove só a tabela e a migration reaplica", async () => {
    const url = await createDatabase(pg, "cbs_rfbevent");
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    const insert = `INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "codigo", "resultado")
      VALUES ('corr-mig-1', 'api', 'CONFIG_ALTERADA', 'homologacao', 'AMBIENTE', 'SUCESSO') RETURNING "id"`;
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await columns(client, "RfbEvent"), [
        "ambiente", "atorId", "codigo", "correlationId", "duracaoMs", "empresaId", "httpStatus", "id", "jobId",
        "motivo", "ocorridoEm", "origem", "resultado", "tipo", "versaoConfig",
      ]);
      const [{ id }] = (await client.query(insert)).rows;
      assert.equal(id, 1);
      for (const sql of [`UPDATE "RfbEvent" SET "codigo" = 'X'`, `DELETE FROM "RfbEvent"`, `TRUNCATE "RfbEvent"`]) {
        await assert.rejects(client.query(sql), (error) => error.code === "55000", sql);
      }
      // Sem texto livre: tipo, origem, ambiente, resultado e código fora do contrato são recusados pelo CHECK.
      for (const [column, value] of [["tipo", "OUTRO"], ["origem", "web"], ["ambiente", "demo"], ["resultado", "OK"],
        ["codigo", "texto livre"], ["correlationId", "com espaço"]]) {
        const sql = insert.replace(`'${{ tipo: "CONFIG_ALTERADA", origem: "api", ambiente: "homologacao",
          resultado: "SUCESSO", codigo: "AMBIENTE", correlationId: "corr-mig-1" }[column]}'`, `'${value}'`);
        await assert.rejects(client.query(sql), (error) => error.code === "23514", `${column}=${value}`);
      }
      await assert.rejects(client.query(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente",
        "codigo", "resultado", "duracaoMs") VALUES ('c', 'api', 'CONFIG_ALTERADA', 'producao', 'A', 'FALHA', -1)`),
      (error) => error.code === "23514");
      await assert.rejects(client.query(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente",
        "codigo", "resultado", "versaoConfig") VALUES ('c', 'api', 'CONFIG_ALTERADA', 'producao', 'A', 'FALHA', 0)`),
      (error) => error.code === "23514");
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0016.sql"), "utf8"));
      assert.deepEqual(await columns(client, "RfbEvent"), []);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [EVENT_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "RfbConfigVersion"`)).rows[0].n, 1);
    });
    assert.equal(await readiness(url), 503, "sem RfbEvent a persistência da 06F-3 fica indisponível");
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

describe("migration 202612180001 (código HTTP e motivo, SPEC 06G)", () => {
  test("linhas antigas ficam nulas; CHECKs 100..599 e lista fechada; append-only; rollback-0017 e reaplicação", async () => {
    const url = await createDatabase(pg, "cbs_rfbhttp");
    // Base na 0016 com um evento antigo: a 0017 não faz backfill.
    const through0016 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION,
    ]);
    deployLegacy(url, through0016);
    await withClient(pg, url, async (client) => {
      await client.query(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "codigo", "resultado")
        VALUES ('corr-antigo-1', 'worker', 'CONSULTA_ESTADO', 'homologacao', 'OPENED', 'SUCESSO')`);
    });
    assert.equal(await readiness(url), 503, "sem as colunas da 06G a persistência fica indisponível");
    assert.equal(deployAll(url).status, 0);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      const [old] = (await client.query(`SELECT "httpStatus", "motivo" FROM "RfbEvent" WHERE "correlationId" = 'corr-antigo-1'`)).rows;
      assert.deepEqual(old, { httpStatus: null, motivo: null });
      const insert = (status, motivo) => client.query(`INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo",
        "ambiente", "codigo", "resultado", "httpStatus", "motivo")
        VALUES ('corr-http-1', 'worker', 'CONSULTA_ESTADO', 'producao', 'ABERTURA_INCERTA', 'FALHA', $1, $2)`, [status, motivo]);
      await insert(500, "HTTP_INESPERADO");
      await insert(100, null);
      await insert(599, "OBJETO_HTTP");
      for (const [status, motivo] of [[99, null], [600, null], [200, "OUTRO"], [200, "timeout"], [200, "texto livre"]]) {
        await assert.rejects(insert(status, motivo), (error) => error.code === "23514", `${status}/${motivo}`);
      }
      await assert.rejects(client.query(`UPDATE "RfbEvent" SET "httpStatus" = 200`), (error) => error.code === "55000");
      await assert.rejects(client.query(`DELETE FROM "RfbEvent"`), (error) => error.code === "55000");
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0017.sql"), "utf8"));
      const names = (await columns(client, "RfbEvent"));
      assert.ok(!names.includes("httpStatus") && !names.includes("motivo"));
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "RfbEvent"`)).rows[0].n, 4, "eventos preservados");
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [HTTP_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    rmSync(through0016, { recursive: true, force: true });
  });
});

// SPEC 02G · CHECKs de origem/documento com a união da tabela 5.1 (aditiva, sem tocar em linhas, rollback manual).
describe("migration 202612190001 (domínio 5.1 das páginas 1.5, SPEC 02G)", () => {
  test("base na 0017 com fato antigo: 0018 só amplia os CHECKs, preserva o fato, readiness 503->200, rollback e reaplicação", async () => {
    const url = await createDatabase(pg, "cbs_dominio15");
    const through0017 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION,
    ]);
    deployLegacy(url, through0017);
    await withClient(pg, url, seedSint2Facts);
    const fact = async (client, ordinal, origem, documento) => {
      const itemKey = `of1:${origem}:${documento}:SINTETICA-NFE-02G-${ordinal}`;
      await client.query(`INSERT INTO "SourceBatchItem" ("id", "batchId", "ordinal", "itemKey", "amount")
        VALUES (gen_random_uuid(), $1, $2, $3, 70)`, [SINT2_BATCH, ordinal, itemKey]);
      await client.query(`INSERT INTO "RfbFactVersion" ("id", "environment", "baseCnpj", "feed", "itemKey", "pa", "metric",
          "amount", "originAt", "originSource", "knownAt", "contentHash", "versionSeq", "batchId", "ordinal", "origem",
          "documento", "documentKey", "sourcePointer", "valueSource", "attributes")
        VALUES (gen_random_uuid(), 'demo', 'SIMCICLO', 'DEBITOS', $1, '2026-06', 'DEBITO_APURADO', 70, now(),
          'ATUALIZADO_EM', now(), $2, 1, $3, $4, $5, $6, $7, '/apuracao/0/debitos/0/cbs/apurado', 'INFORMADO', '{}')`,
      [itemKey, sha(`dominio-${ordinal}`), SINT2_BATCH, ordinal, origem, documento, `SINTETICA-NFE-02G-${ordinal}`]);
    };
    await withClient(pg, url, async (client) => {
      // Fato antigo com origem 21 e documento 64 (retirados na 1.5); código novo ainda recusado pelo CHECK antigo.
      await fact(client, 21, 21, 64);
      await assert.rejects(fact(client, 22, 56, 98), /RfbFactVersion_(origem|documento)_check/);
    });
    const before = await withClient(pg, url, factSnapshot);
    const evidence = await evidenceJson(url);
    assert.equal(await readiness(url), 503, "sem a 0018 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    assert.deepEqual(await withClient(pg, url, factSnapshot), before, "nenhuma linha alterada");
    assert.equal(await evidenceJson(url), evidence);
    await withClient(pg, url, async (client) => {
      await fact(client, 23, 56, 98);
      await assert.rejects(fact(client, 24, 35, 55), /dominio15_origem_check/);
      await assert.rejects(fact(client, 25, 0, 84), /dominio15_documento_check/);
      // Com fato de código novo o rollback aborta sem tocar no esquema.
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8")),
        /rollback-0018 abortado/);
      await client.query("ROLLBACK");
      const names = (await client.query(`SELECT conname FROM pg_constraint WHERE conname LIKE 'RfbFactVersion_dominio15_%'`))
        .rows.length;
      assert.equal(names, 2);
    });
    assert.equal(await readiness(url), 200);
    rmSync(through0017, { recursive: true, force: true });
  });

  test("rollback-0018 sem fato de código novo volta aos CHECKs antigos, preserva os fatos e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_dominio15_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedSint2Facts);
    const before = await withClient(pg, url, factSnapshot);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0018.sql"), "utf8"));
      const names = (await client.query(`SELECT conname FROM pg_constraint WHERE conname IN
        ('RfbFactVersion_origem_check', 'RfbFactVersion_documento_check')`)).rows.length;
      assert.equal(names, 2);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [DOMINIO_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    assert.deepEqual(await withClient(pg, url, factSnapshot), before);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

// SPEC 02H-S1 · histórico tipado: seis tabelas novas, nenhuma linha antiga tocada, rollback manual que nunca apaga histórico.
const HIST_TABLES = ["RfbArquivo", "RfbDebitoVersao", "RfbCreditoVersao", "RfbDarfVersao", "RfbDarfComposicao",
  "RfbSchemaDrift"];

const lotes02h = async (client) => (await client.query(`SELECT "id", "requestId", "sha256", "version",
  "schemaVersion", "capturedAt", "generatedAt", "recordCount", "procedencia" FROM "SourceBatch" ORDER BY "id"`)).rows;

/** Promove pela rota um débito oficial com histórico (escopo numérico sintético). */
async function promoteWithHistory(url) {
  const request = "00000000-0000-4000-8000-0000000d0a99";
  await withClient(pg, url, (client) => client.query(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef",
    "baseCnpj", "feed", "idempotencyKey", "state", "updatedAt", "ticket") VALUES ($1, 'demo', 'cred-02h', '99020001',
    'DEBITOS', 'idem-02h', 'DONE', now(), 'tq-02h-migracao')`, [request]));
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const app = server(prisma);
  const metrics = [["DEBITO_APURADO", "apurado", "5.00"], ["DEBITO_SALDO", "saldoDevedor", "5.00"],
    ["DEBITO_EXTINTO", "extinto", null], ["DEBITO_EXCEDENTE", "excedente", null], ["DEBITO_INEXIGIVEL", "inexigivel", null],
    ["DEBITO_SUSPENSO", "suspenso", null], ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado", null]];
  const at = "2026-08-13T21:19:16Z";
  try {
    const response = await app.inject({ method: "POST", url: "/internal/v1/source-batches", headers: AUTH, payload: {
      requestId: request, environment: "demo", baseCnpj: "99020001", origin: "RFB_DEBITOS", sha256: sha("02h-migracao"),
      schemaVersion: "rfb-1.0.0.29bcfeed8a68", generatedAt: "2026-08-27T14:48:05Z", recordCount: 1,
      coverage: { state: "INDETERMINADA", reasons: ["SEM_BASELINE"], rulesVersion: "cobertura-02c.1", baselineRef: null,
        reviewer: null, basedOnSeq: null },
      items: metrics.map(([metric, , value], index) => ({ ordinal: index + 1, key: "of1:0:55:SINT-02H-M", amount: value ?? "0.00",
        pa: "2026-06", metric, originAt: at, originSource: "ATUALIZADO_EM", origem: 0, documento: 55, documentKey: "SINT-02H-M",
        sourcePointer: "/apuracao/0/debitos/0/cbs/x", valueSource: value === null ? "OMITIDO_ZERO" : "INFORMADO",
        attributes: { emissao: at, registro: at } })),
      historico: { tiqueteSolicitacao: "tq-02h-migracao", ni: "99020001", niInformado: "99020001",
        niConsumidor: "01234567890", geradoEm: "2026-08-27T14:48:05Z", registros: [{ ordinal: 1, pa: "2026-06", origem: 0,
          documento: 55, chave: "SINT-02H-M", emissao: at, registro: at, atualizacao: at, sourcePointer: "/apuracao/0/debitos/0",
          valores: Object.fromEntries(metrics.map(([, key, value]) => [key, value])) }] },
    } });
    assert.equal(response.statusCode, 201, response.body);
  } finally {
    await app.close();
    await prisma.$disconnect();
  }
}

describe("migration 202612200001 (histórico tipado, SPEC 02H)", () => {
  test("base na 0018 com fatos: 0019 é aditiva, evidência byte a byte, readiness 503->200, sem drift; rollback aborta com histórico", async () => {
    const url = await createDatabase(pg, "cbs_historico");
    const through0018 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
    ]);
    deployLegacy(url, through0018);
    await withClient(pg, url, seedSint2Facts);
    const before = {
      facts: await withClient(pg, url, factSnapshot), batches: await withClient(pg, url, lotes02h),
      evidence: await evidenceJson(url),
    };
    assert.equal(await readiness(url), 503, "sem a 0019 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    assert.deepEqual(await withClient(pg, url, factSnapshot), before.facts, "nenhum fato alterado");
    assert.deepEqual(await withClient(pg, url, lotes02h), before.batches, "nenhum lote alterado");
    assert.equal(await evidenceJson(url), before.evidence, "evidência byte a byte");
    await withClient(pg, url, async (client) => {
      for (const table of HIST_TABLES) {
        assert.equal((await client.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n, 0, `${table} vazia`);
      }
    });
    // Lote anterior à 02H fica sem histórico (pendente de backfill); um lote novo grava o histórico.
    await promoteWithHistory(url);
    await withClient(pg, url, async (client) => {
      assert.deepEqual((await client.query(`SELECT "escritaPor", "registros" FROM "RfbArquivo"`)).rows,
        [{ escritaPor: "INGESTAO", registros: 1 }]);
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8")),
        /rollback-0019 abortado/);
      await client.query("ROLLBACK");
      assert.ok((await columns(client, "RfbArquivo")).includes("niInformado"), "esquema intacto");
    });
    assert.equal(await readiness(url), 200);
    rmSync(through0018, { recursive: true, force: true });
  });

  test("rollback-0019 sem histórico remove as tabelas, preserva os fatos e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_historico_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, seedSint2Facts);
    const before = await withClient(pg, url, factSnapshot);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0019.sql"), "utf8"));
      for (const table of HIST_TABLES) assert.deepEqual(await columns(client, table), [], table);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [HISTORICO_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    assert.deepEqual(await withClient(pg, url, factSnapshot), before);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    await promoteWithHistory(url);
  });
});

describe("migration 202612200002 (jobs do histórico, SPEC 02H-S3/S4)", () => {
  const insertJob = (client, kind, key) => client.query(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj",
    "idempotencyKey", "payloadHash", "payload", "updatedAt") VALUES (gen_random_uuid(), $1, 'demo', '99020002', $2, $3,
    '{}'::jsonb, now())`, [kind, key, sha(key)]);

  test("base na 0019: 0020 só amplia o CHECK, readiness 503->200, sem drift; rollback-0020 aborta com job novo", async () => {
    const url = await createDatabase(pg, "cbs_jobs_hist");
    const through0019 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION,
    ]);
    deployLegacy(url, through0019);
    await withClient(pg, url, async (client) => {
      await insertJob(client, "SYNC_FEED", "antes-0020");
      await assert.rejects(insertJob(client, "RFB_BACKFILL", "sem-0020"), /Job_kind_check/);
    });
    assert.equal(await readiness(url), 503, "sem a 0020 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Job" WHERE "idempotencyKey" = 'antes-0020'`)).rows[0].n, 1);
      await insertJob(client, "RFB_BACKFILL", "backfill:x:1");
      await insertJob(client, "RFB_REPROCESS", "reproc:x:y");
      await assert.rejects(insertJob(client, "RFB_OUTRO", "outro"), /Job_kind_check/);
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8")),
        /rollback-0020 abortado: 2 job/);
      await client.query("ROLLBACK");
    });
    assert.equal(await readiness(url), 200, "esquema intacto depois do aborto");
    rmSync(through0019, { recursive: true, force: true });
  });

  test("rollback-0020 sem job novo volta ao CHECK anterior e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_jobs_hist_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0020.sql"), "utf8"));
      await assert.rejects(insertJob(client, "RFB_BACKFILL", "depois-rb"), /Job_kind_check/);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [JOBS_HISTORICO_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

describe("migration 202612210001 (acesso por empresa, SPEC 06A)", () => {
  const user = (client, email, role) => client.query(`INSERT INTO "User" ("id", "email", "name", "passwordHash", "role",
    "updatedAt") VALUES (gen_random_uuid(), $1, 'Usuário sintético', 'scrypt$sintetico-0000000000', $2, now())
    RETURNING "id"::text`, [email, role]).then((result) => result.rows[0].id);
  const company = (client, cnpj) => client.query(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
    VALUES (gen_random_uuid(), $1, 'Empresa sintética', now())`, [cnpj]);
  const audit = (client, extra = {}) => {
    const row = { acao: "DETALHE", baseCnpj: "ACEA0001", resultado: "SUCESSO", correlationId: "corr-0021", ...extra };
    return client.query(`INSERT INTO "AccessAudit" ("userId", "acao", "environment", "baseCnpj", "recurso", "formato",
      "resultado", "correlationId", "alvoUserId", "papel") VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [row.acao, row.environment ?? null, row.baseCnpj, row.recurso ?? null, row.formato ?? null, row.resultado,
      row.correlationId, row.alvoUserId ?? null, row.papel ?? null]);
  };

  test("base na 0020: seed só ADMIN × raízes distintas, readiness 503->200, sem drift; CHECKs, PK e append-only", async () => {
    const url = await createDatabase(pg, "cbs_acesso");
    const through0020 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION,
    ]);
    deployLegacy(url, through0020);
    const ids = await withClient(pg, url, async (client) => {
      const admin = await user(client, "admin-0021@sintetico.invalid", "ADMIN");
      const outroAdmin = await user(client, "admin2-0021@sintetico.invalid", "ADMIN");
      const operador = await user(client, "op-0021@sintetico.invalid", "OPERADOR");
      await company(client, "ACEA0001000100");
      await company(client, "ACEA0001000200");
      await company(client, "ACEB0001000100");
      return { admin, outroAdmin, operador };
    });
    assert.equal(await readiness(url), 503, "sem a 0021 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      const seeded = (await client.query(`SELECT "userId"::text AS "userId", "baseCnpj", "papel"
        FROM "UserCompanyAccess" ORDER BY "userId", "baseCnpj"`)).rows;
      const expected = [ids.admin, ids.outroAdmin].sort().flatMap((userId) => [
        { userId, baseCnpj: "ACEA0001", papel: "OPERACAO" }, { userId, baseCnpj: "ACEB0001", papel: "OPERACAO" },
      ]);
      assert.deepEqual(seeded, expected, "só ADMIN, uma linha por raiz distinta");
      await client.query("BEGIN");
      await assert.rejects(client.query(`INSERT INTO "UserCompanyAccess" ("userId", "baseCnpj", "papel")
        VALUES ($1, 'ACEA0001', 'LEITURA')`, [ids.admin]), (error) => error.code === "23505");
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      for (const [root, role, constraint] of [["acea0001", "LEITURA", "UserCompanyAccess_base_cnpj_check"],
        ["ACEA000", "LEITURA", "UserCompanyAccess_base_cnpj_check"], ["ACEC0001", "ADMIN", "UserCompanyAccess_papel_check"]]) {
        const error = await sqlError(client, `INSERT INTO "UserCompanyAccess" ("userId", "baseCnpj", "papel")
          VALUES ($1, $2, $3)`, [ids.operador, root, role]);
        assert.equal(error?.constraint, constraint, `${root}/${role}`);
      }
      await client.query("ROLLBACK");
      await assert.rejects(client.query(`INSERT INTO "UserCompanyAccess" ("userId", "baseCnpj", "papel")
        VALUES (gen_random_uuid(), 'ACEA0001', 'LEITURA')`), (error) => error.code === "23503");
      for (const [extra, constraint] of [
        [{ acao: "OUTRA" }, "AccessAudit_acao_check"],
        [{ environment: "teste" }, "AccessAudit_environment_check"],
        [{ baseCnpj: "ACEA000100010" }, null],
        [{ recurso: "/api/v1/relatorios/documentos/0123?chave=1" }, "AccessAudit_recurso_check"],
        [{ formato: "pdf" }, "AccessAudit_formato_check"],
        [{ resultado: "TALVEZ" }, "AccessAudit_resultado_check"],
        [{ correlationId: "com espaço" }, "AccessAudit_correlation_check"],
        [{ acao: "CONCESSAO", papel: "OPERACAO" }, "AccessAudit_alvo_check"],
        [{ acao: "CONCESSAO", alvoUserId: ids.operador }, "AccessAudit_papel_acao_check"],
        [{ alvoUserId: ids.operador }, "AccessAudit_alvo_check"],
      ]) {
        await client.query("BEGIN");
        const error = await audit(client, extra).then(() => null, (failure) => failure);
        await client.query("ROLLBACK");
        assert.ok(error, JSON.stringify(extra));
        if (constraint) assert.equal(error.constraint, constraint, JSON.stringify(extra));
      }
      await audit(client, { recurso: "/api/v1/relatorios/documentos/{doc_id}", environment: "homologacao" });
      await assert.rejects(client.query(`UPDATE "AccessAudit" SET "resultado" = 'NEGADO'`), (error) => error.code === "55000");
      await assert.rejects(client.query(`DELETE FROM "AccessAudit"`), (error) => error.code === "55000");
      await assert.rejects(client.query(`TRUNCATE "AccessAudit"`), (error) => error.code === "55000");
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8")),
        /rollback-0021 abortado: 1 evento/);
      await client.query("ROLLBACK");
      assert.ok((await columns(client, "AccessAudit")).includes("alvoUserId"), "esquema intacto após o aborto");
    });
    assert.equal(await readiness(url), 200);
    rmSync(through0020, { recursive: true, force: true });
  });

  test("rollback-0021 sem auditoria remove as tabelas, preserva usuários e empresas e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_acesso_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      const admin = await user(client, "admin-rb@sintetico.invalid", "ADMIN");
      await company(client, "ACED0001000100");
      await client.query(`INSERT INTO "UserCompanyAccess" ("userId", "baseCnpj", "papel") VALUES ($1, 'ACED0001', 'LEITURA')`,
        [admin]);
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0021.sql"), "utf8"));
      assert.deepEqual(await columns(client, "UserCompanyAccess"), []);
      assert.deepEqual(await columns(client, "AccessAudit"), []);
      const functions = await client.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'cbs_access_audit_append_only'`);
      assert.equal(functions.rows[0].n, 0);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [ACCESS_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "User"`)).rows[0].n, 1);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Company"`)).rows[0].n, 1);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
    await withClient(pg, url, async (client) => {
      const seeded = await client.query(`SELECT "baseCnpj", "papel" FROM "UserCompanyAccess"`);
      assert.deepEqual(seeded.rows, [{ baseCnpj: "ACED0001", papel: "OPERACAO" }], "reaplicar refaz o seed do ADMIN");
    });
  });
});

describe("migration 202612240001 (código SAP por raiz, SPEC 03C F2)", () => {
  const code = (client, value, root) => sqlError(client,
    `INSERT INTO "SapCompanyCode" ("code", "baseCnpj", "updatedAt") VALUES ($1, $2, now())`, [value, root]);

  test("base na 0021: tabela nova vazia, Company intacta, readiness 503->200, sem drift; PK, UNIQUE e CHECKs", async () => {
    const url = await createDatabase(pg, "cbs_codigo_sap");
    const through0021 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION,
    ]);
    deployLegacy(url, through0021);
    const companies = (client) => client.query(`SELECT * FROM "Company" ORDER BY "id"`).then((result) => result.rows);
    const before = await withClient(pg, url, async (client) => {
      await client.query(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
        VALUES (gen_random_uuid(), 'SAPA0001000100', 'Empresa sintética', now())`);
      return companies(client);
    });
    assert.equal(await readiness(url), 503, "sem a 0022 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await companies(client), before);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "SapCompanyCode"`)).rows[0].n, 0);
      await client.query("BEGIN");
      assert.equal(await code(client, "0001", "SAPA0001"), null);
      for (const [value, root, constraint] of [
        ["0001", "SAPB0001", "SapCompanyCode_pkey"],
        ["0002", "SAPA0001", "SapCompanyCode_baseCnpj_key"],
        ["001", "SAPB0001", "SapCompanyCode_code_check"],
        ["00a1", "SAPB0001", "SapCompanyCode_code_check"],
        ["0002", "SAPB001", "SapCompanyCode_base_cnpj_check"],
      ]) assert.equal((await code(client, value, root))?.constraint, constraint, `${value}/${root}`);
      assert.equal((await code(client, "00001", "SAPB0001"))?.code, "22001");
      assert.equal((await code(client, "0002", null))?.code, "23502");
      await client.query("COMMIT");
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8")),
        /rollback-0022 abortado: 1 código/);
      await client.query("ROLLBACK");
      assert.deepEqual((await client.query(`SELECT "code", "baseCnpj" FROM "SapCompanyCode"`)).rows,
        [{ code: "0001", baseCnpj: "SAPA0001" }], "nada muda depois do aborto");
    });
    rmSync(through0021, { recursive: true, force: true });
  });

  test("rollback-0022 sem código remove a tabela, preserva empresas e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_codigo_sap_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await client.query(`INSERT INTO "Company" ("id", "cnpj", "legalName", "updatedAt")
        VALUES (gen_random_uuid(), 'SAPA0001000100', 'Empresa sintética', now())`);
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0022.sql"), "utf8"));
      assert.deepEqual(await columns(client, "SapCompanyCode"), []);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [SAP_CODE_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Company"`)).rows[0].n, 1);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

describe("migration 202612240002 (atributos da nota no staging SAP, SPEC 03C F3)", () => {
  const NOTA = ["empresaCodigo", "operacao", "cfop", "numeroNf", "valorTotal"];

  /** Rascunho com uma linha e uma inconsistência, por SQL (o esquema antigo não aceita o cliente Prisma atual). */
  async function seedDraft(client, layout, field) {
    await client.query("BEGIN");
    const { rows: [job] } = await client.query(`INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey",
        "payloadHash", "payload", "maxAttempts", "nextAttemptAt", "updatedAt")
      VALUES (gen_random_uuid(), 'SAP_IMPORT', 'demo', '00123456', $1, repeat('a', 64), '{}'::jsonb, 5, now(), now())
      RETURNING "id"`, [`seed-${layout}`]);
    const { rows: [draft] } = await client.query(`INSERT INTO "SapImportDraft" ("id", "environment", "baseCnpj", "layoutVersion",
        "rawSha256", "optionsSha256", "options", "format", "rawRef", "rawBytes", "jobId")
      VALUES (gen_random_uuid(), 'demo', '00123456', $1, repeat('b', 64), repeat('c', 64), '{}'::jsonb, 'XLSX',
        'sap/demo/00123456/' || repeat('b', 64) || '.xlsx', 10, $2) RETURNING "id"`, [layout, job.id]);
    await client.query(`INSERT INTO "SapImportRow" ("id", "draftId", "ordinal", "line", "status", "original", "cnpjBase", "pa",
        "documentKey", "amount", "metric")
      VALUES (gen_random_uuid(), $1, 1, 2, 'APTA', '{}'::jsonb, '00123456', '2027-01', repeat('1', 44), 1.5, 'DEBITO_APURADO')`,
    [draft.id]);
    await client.query(`INSERT INTO "SapImportIssue" ("id", "draftId", "ordinal", "code", "severity", "field")
      VALUES (gen_random_uuid(), $1, 1, 'X', 'BLOQUEANTE', $2)`, [draft.id, field]);
    await client.query("COMMIT");
  }

  const oldRows = (client) => client.query(`SELECT "id", "draftId", "ordinal", "sheet", "line", "status", "original", "cnpjBase",
    "pa", "documentKey", "amount", "metric" FROM "SapImportRow" ORDER BY "id"`).then((result) => result.rows);

  test("base na 0022 com staging: linha antiga intacta e nula, readiness 503->200, sem drift; rollback aborta com dado novo", async () => {
    const url = await createDatabase(pg, "cbs_sap_nfe");
    const through0022 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION, SAP_CODE_MIGRATION,
    ]);
    deployLegacy(url, through0022);
    const before = await withClient(pg, url, async (client) => {
      await seedDraft(client, "sap-sint-1", "valor");
      return oldRows(client);
    });
    assert.equal(await readiness(url), 503, "sem a 0023 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await oldRows(client), before);
      const [row] = (await client.query(`SELECT ${NOTA.map((name) => `"${name}"`).join(", ")} FROM "SapImportRow"`)).rows;
      assert.deepEqual(Object.values(row), [null, null, null, null, null]);
      await seedDraft(client, "sap-nfe-1", "cfop");
      await assert.rejects(client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8")),
        /rollback-0023 abortado: 1 rascunho/);
      await client.query("ROLLBACK");
      assert.ok((await columns(client, "SapImportRow")).includes("valorTotal"), "esquema intacto após o aborto");
    });
    rmSync(through0022, { recursive: true, force: true });
  });

  test("rollback-0023 sem rascunho novo preserva o staging antigo, volta o CHECK de campo e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_sap_nfe_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await seedDraft(client, "sap-sint-1", "valor");
      const before = await oldRows(client);
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0023.sql"), "utf8"));
      assert.deepEqual(await oldRows(client), before);
      const names = await columns(client, "SapImportRow");
      assert.ok(NOTA.every((name) => !names.includes(name)));
      const checks = await client.query(`SELECT "conname", pg_get_constraintdef("oid") AS def FROM pg_constraint
        WHERE "conname" IN ('SapImportIssue_field_check', 'SapImportRow_nota_completa_check')`);
      assert.deepEqual(checks.rows.map((row) => row.conname), ["SapImportIssue_field_check"]);
      assert.doesNotMatch(checks.rows[0].def, /cfop/);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

describe("migration 202612270001 (run de dados gravados, SPEC 04A-2b.1)", () => {
  /** Run sem resultados por SQL: findingCount 0 satisfaz o gatilho de completude. */
  const insertRun = (client, key, evidenceKind, coverageOrigin) => client.query(`INSERT INTO "ReconciliationRun" ("id",
      "environment", "baseCnpj", "pa", "corte", "layout", "regraVersao", "tolerancia", "agregacao", "manifestSha256",
      "inputSha256", "runKeySha256", "resultHash", "evidenceKind", "coverageOrigin", "rfbItems", "sapItems", "contagens",
      "ponte", "findingCount")
    VALUES (gen_random_uuid(), 'demo', '00123456', '2027-01', now(), 'sap-sint-1', 'regra-v1', 0, '{}', $1, $1, $1, $1,
      $2, $3, 0, 0, '{"grupos":0}', '{}', 0)`, [sha(key), evidenceKind, coverageOrigin]);
  const runs = (client) => client.query(`SELECT * FROM "ReconciliationRun" ORDER BY "id"`).then((result) => result.rows);
  const sql0024 = () => readFileSync(path.join(FIXTURES_DIR, "rollback-0024.sql"), "utf8");
  const PAIR = /ReconciliationRun_evidence_pair_check/;

  test("base na 0023: run antigo intacto, readiness 503->200, sem drift, só pares coerentes; rollback aborta com run novo", async () => {
    const url = await createDatabase(pg, "cbs_gravados");
    const through0023 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION, SAP_CODE_MIGRATION, SAP_NFE_MIGRATION,
    ]);
    deployLegacy(url, through0023);
    const before = await withClient(pg, url, async (client) => {
      await insertRun(client, "antes-0024", "SINTETICA_SOFTWARE", "INJETADA");
      await assert.rejects(insertRun(client, "sem-0024", "DADOS_GRAVADOS", "DERIVADA"), /_check/);
      return runs(client);
    });
    assert.equal(await readiness(url), 503, "sem a 0024 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await runs(client), before);
      await assert.rejects(insertRun(client, "par-1", "DADOS_GRAVADOS", "INJETADA"), PAIR);
      await assert.rejects(insertRun(client, "par-2", "SINTETICA_SOFTWARE", "DERIVADA"), PAIR);
      await insertRun(client, "gravado", "DADOS_GRAVADOS", "DERIVADA");
      await assert.rejects(client.query(sql0024()), /rollback-0024 abortado: 1 run/);
      await client.query("ROLLBACK");
      assert.equal((await runs(client)).length, 2);
    });
    assert.equal(await readiness(url), 200, "esquema intacto depois do aborto");
    rmSync(through0023, { recursive: true, force: true });
  });

  test("rollback-0024 sem run novo preserva o run sintético, volta os CHECKs e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_gravados_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await insertRun(client, "sintetico", "SINTETICA_SOFTWARE", "INJETADA");
      const before = await runs(client);
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8"));
      await client.query(sql0024());
      assert.deepEqual(await runs(client), before);
      await assert.rejects(insertRun(client, "depois", "DADOS_GRAVADOS", "DERIVADA"), /_check/);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [GRAVADOS_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

describe("migration 202612280001 (chave oficial de 1 a 100 caracteres, SPEC 04A-2b.5)", () => {
  const sql0025 = () => readFileSync(path.join(FIXTURES_DIR, "rollback-0025.sql"), "utf8");
  const OFICIAL = "1".repeat(44);

  /** Run com um resultado, por SQL e numa transação (os gatilhos exigem o run completo no commit). */
  async function insertRun(client, key, { chave = OFICIAL, status = "COBERTURA_PENDENTE", kind = "DADOS_GRAVADOS" } = {}) {
    await client.query("BEGIN");
    try {
      const { rows: [run] } = await client.query(`INSERT INTO "ReconciliationRun" ("id", "environment", "baseCnpj", "pa",
          "corte", "layout", "regraVersao", "tolerancia", "agregacao", "manifestSha256", "inputSha256", "runKeySha256",
          "resultHash", "evidenceKind", "coverageOrigin", "rfbItems", "sapItems", "contagens", "ponte", "findingCount")
        VALUES (gen_random_uuid(), 'demo', '00123456', '2027-01', now(), 'sap-sint-1', 'regra-v1', 0, '{}', $1, $1, $1, $1,
          $2, $3, 1, 0, '{"grupos":1}', '{}', 1) RETURNING "id"`,
      [sha(key), kind, kind === "DADOS_GRAVADOS" ? "DERIVADA" : "INJETADA"]);
      await client.query(`INSERT INTO "ReconciliationFinding" ("id", "runId", "ordinal", "pa", "natureza", "modelo", "origem",
          "chave", "metrica", "status", "rfb", "composicao")
        VALUES (gen_random_uuid(), $1, 1, '2027-01', 'DEBITO', '55', '0', $2, 'DEBITO_APURADO', $3, 7.00,
          '{"rfb":[],"sap":[]}')`, [run.id, chave, status]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }

  const rows = async (client) => ({
    runs: (await client.query(`SELECT * FROM "ReconciliationRun" ORDER BY "id"`)).rows,
    findings: (await client.query(`SELECT * FROM "ReconciliationFinding" ORDER BY "id"`)).rows,
  });
  /** Tamanho da coluna e CHECKs da identidade e da chave, como o banco os guarda. */
  const shape = async (client) => ({
    size: (await client.query(`SELECT character_maximum_length AS n FROM information_schema.columns
      WHERE table_name = 'ReconciliationFinding' AND column_name = 'chave'`)).rows[0].n,
    checks: Object.fromEntries((await client.query(`SELECT "conname", pg_get_constraintdef("oid") AS def FROM pg_constraint
      WHERE "conname" IN ('ReconciliationFinding_identity_check', 'ReconciliationFinding_key_format_check')`)).rows
      .map((row) => [row.conname, row.def])),
    triggers: (await client.query(`SELECT "tgname", "tgenabled" FROM pg_trigger
      WHERE "tgrelid" = '"ReconciliationFinding"'::regclass AND NOT "tgisinternal" ORDER BY "tgname"`)).rows,
  });

  test("base na 0024: linhas e gatilhos intactos, readiness 503->200, sem drift; rollback aborta com chave fora de 44", async () => {
    const url = await createDatabase(pg, "cbs_chave");
    const through0024 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION, SAP_CODE_MIGRATION, SAP_NFE_MIGRATION,
      GRAVADOS_MIGRATION,
    ]);
    deployLegacy(url, through0024);
    const [before, oldShape] = await withClient(pg, url, async (client) => {
      await insertRun(client, "sintetico", { kind: "SINTETICA_SOFTWARE" });
      await insertRun(client, "gravado");
      await assert.rejects(insertRun(client, "cedo", { chave: "CURTA", status: "NAO_COMPARAVEL" }), /identity_check/);
      return [await rows(client), await shape(client)];
    });
    assert.deepEqual([before.runs.length, before.findings.length], [2, 2]);
    assert.equal(await readiness(url), 503, "sem a 0025 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await rows(client), before);
      const current = await shape(client);
      assert.equal(current.size, 100);
      assert.deepEqual(current.triggers, oldShape.triggers);
      // Emoji: 100 caracteres (400 bytes) cabem; o limite é por caractere, como no contrato oficial.
      await insertRun(client, "curta", { chave: "\u{1f9fe}".repeat(100), status: "NAO_COMPARAVEL" });
      for (const [chave, status] of [["CURTA", "COBERTURA_PENDENTE"], [`${OFICIAL}\n`, "CONCILIADO"], ["", "NAO_COMPARAVEL"]]) {
        await assert.rejects(insertRun(client, `recusado-${status}`, { chave, status }), /key_format_check/);
      }
      const loaded = await rows(client);
      await assert.rejects(client.query(sql0025()), /rollback-0025 abortado: 1 resultado/);
      await client.query("ROLLBACK");
      assert.deepEqual([await rows(client), await shape(client)], [loaded, current], "nada muda depois do aborto");
    });
    assert.equal(await readiness(url), 200);
    rmSync(through0024, { recursive: true, force: true });
  });

  test("rollback-0025 sem chave fora de 44 volta coluna e CHECK, preserva as linhas e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_chave_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await insertRun(client, "gravado");
      const before = await rows(client);
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8"));
      await client.query(readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8"));
      await client.query(sql0025());
      assert.deepEqual(await rows(client), before);
      const current = await shape(client);
      assert.equal(current.size, 44);
      assert.deepEqual(Object.keys(current.checks), ["ReconciliationFinding_identity_check"]);
      assert.match(current.checks.ReconciliationFinding_identity_check, /chave.*\{44\}/);
      await assert.rejects(insertRun(client, "curta", { chave: "CURTA", status: "NAO_COMPARAVEL" }), /identity_check/);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [CHAVE_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});

describe("migrations 202612290001 a 202612290003 (tratativa, decisão e fechamento, SPEC 04D-1 a 04D-3)", () => {
  const sql0026 = () => readFileSync(path.join(FIXTURES_DIR, "rollback-0026.sql"), "utf8");
  const sql0027 = () => readFileSync(path.join(FIXTURES_DIR, "rollback-0027.sql"), "utf8");
  const sql0028 = () => readFileSync(path.join(FIXTURES_DIR, "rollback-0028.sql"), "utf8");
  const TABELAS = ["TratativaCaso", "TratativaEvento"];

  /** Run com um resultado, por SQL e numa transação (os gatilhos exigem o run completo no commit). Devolve o resultado. */
  async function inserirRun(client) {
    await client.query("BEGIN");
    const { rows: [run] } = await client.query(`INSERT INTO "ReconciliationRun" ("id", "environment", "baseCnpj", "pa",
        "corte", "layout", "regraVersao", "tolerancia", "agregacao", "manifestSha256", "inputSha256", "runKeySha256",
        "resultHash", "evidenceKind", "coverageOrigin", "rfbItems", "sapItems", "contagens", "ponte", "findingCount")
      VALUES (gen_random_uuid(), 'demo', '00123456', '2027-01', now(), 'sap-sint-1', 'regra-v1', 0, '{}', $1, $1, $1, $1,
        'SINTETICA_SOFTWARE', 'INJETADA', 1, 1, '{"grupos":1}', '{}', 1) RETURNING "id"`, [sha("tratativa")]);
    const { rows: [finding] } = await client.query(`INSERT INTO "ReconciliationFinding" ("id", "runId", "ordinal", "pa",
        "natureza", "modelo", "origem", "chave", "metrica", "status", "rfb", "sap", "delta", "composicao")
      VALUES (gen_random_uuid(), $1, 1, '2027-01', 'DEBITO', '55', '0', $2, 'DEBITO_APURADO', 'DIVERGENTE', 80.00, 80.10,
        0.10, '{"rfb":[],"sap":[]}') RETURNING "id"`, [run.id, "1".repeat(44)]);
    await client.query("COMMIT");
    return finding.id;
  }
  const foto = async (client) => ({
    runs: (await client.query(`SELECT * FROM "ReconciliationRun"`)).rows,
    findings: (await client.query(`SELECT * FROM "ReconciliationFinding"`)).rows,
  });
  const tabelas = async (client) => (await client.query(
    `SELECT "tablename" FROM pg_tables WHERE "tablename" LIKE 'Tratativa%' ORDER BY "tablename"`)).rows.map((row) => row.tablename);
  const funcoes = async (client) => (await client.query(
    `SELECT count(*)::int AS n FROM pg_proc WHERE "proname" LIKE 'cbs_tratativa%'`)).rows[0].n;

  test("base na 0025: runs intactos, tabelas novas vazias, readiness 503->200, sem drift; rollback aborta com registro", async () => {
    const url = await createDatabase(pg, "cbs_tratativa_mig");
    const through0025 = copyMigrations([
      ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
      SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
      COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
      HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION, SAP_CODE_MIGRATION, SAP_NFE_MIGRATION,
      GRAVADOS_MIGRATION, CHAVE_MIGRATION,
    ]);
    deployLegacy(url, through0025);
    const [finding, before] = await withClient(pg, url, async (client) => [await inserirRun(client), await foto(client)]);
    assert.equal(await readiness(url), 503, "sem a 0026 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await foto(client), before);
      assert.deepEqual(await tabelas(client), TABELAS);
      const { rows: [caso] } = await client.query(`INSERT INTO "TratativaCaso" ("id", "environment", "baseCnpj",
          "evidenceKind", "pa", "natureza", "modelo", "origem", "chave", "metrica")
        VALUES (gen_random_uuid(), 'demo', '00123456', 'SINTETICA_SOFTWARE', '2027-01', 'DEBITO', '55', '0', $1,
          'DEBITO_APURADO') RETURNING "id"`, ["1".repeat(44)]);
      await client.query(`INSERT INTO "TratativaEvento" ("id", "casoId", "revisao", "findingId", "tipo", "situacao",
          "motivo", "autorId", "autorNome", "correlationId")
        VALUES (gen_random_uuid(), $1, 1, $2, 'ANALISE', 'EM_ANALISE', 'sintético', gen_random_uuid(), 'Sintética', 'mig')`,
      [caso.id, finding]);
      await assert.rejects(client.query(sql0026()), /rollback-0026 abortado: 1 registro/);
      await client.query("ROLLBACK");
      assert.deepEqual(await tabelas(client), TABELAS, "nada muda depois do aborto");
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "TratativaEvento"`)).rows[0].n, 1);
    });
    assert.equal(await readiness(url), 200);
    rmSync(through0025, { recursive: true, force: true });
  });

  test("rollback-0026 sem registro remove tabelas e funções, preserva os runs e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_tratativa_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      await inserirRun(client);
      const before = await foto(client);
      await client.query(sql0028());
      await client.query(sql0027());
      await client.query(sql0026());
      assert.deepEqual(await foto(client), before);
      assert.deepEqual([await tabelas(client), await funcoes(client)], [[], 0]);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [TRATATIVA_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });

  /** Caso do resultado e uma função que acrescenta registros a ele. */
  async function abrirCaso(client, finding) {
    const { rows: [caso] } = await client.query(`INSERT INTO "TratativaCaso" ("id", "environment", "baseCnpj",
        "evidenceKind", "pa", "natureza", "modelo", "origem", "chave", "metrica")
      VALUES (gen_random_uuid(), 'demo', '00123456', 'SINTETICA_SOFTWARE', '2027-01', 'DEBITO', '55', '0', $1,
        'DEBITO_APURADO') RETURNING "id"`, ["1".repeat(44)]);
    return (revisao, tipo, situacao, evidencia = null) => client.query(`INSERT INTO "TratativaEvento" ("id", "casoId",
        "revisao", "findingId", "tipo", "situacao", "motivo", "evidencia", "autorId", "autorNome", "correlationId")
      VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'sintético', $6, gen_random_uuid(), 'Sintética', 'mig')`,
    [caso.id, revisao, finding, tipo, situacao, evidencia]);
  }
  const eventos = async (client) => (await client.query(`SELECT * FROM "TratativaEvento" ORDER BY "revisao"`)).rows;
  /** CHECKs, gatilhos e funções da tratativa, como o banco os guarda. */
  const forma = async (client) => ({
    checks: (await client.query(`SELECT "conname", pg_get_constraintdef("oid") AS def FROM pg_constraint
      WHERE "conrelid" = '"TratativaEvento"'::regclass ORDER BY "conname"`)).rows,
    gatilhos: (await client.query(`SELECT "tgname" FROM pg_trigger WHERE "tgrelid" = '"TratativaEvento"'::regclass
      AND NOT "tgisinternal" ORDER BY "tgname"`)).rows,
    funcoes: await funcoes(client),
  });
  const through0026 = () => copyMigrations([
    ...LEGACY_MIGRATIONS, NEW_MIGRATION, JOB_MIGRATION, QUOTA_MIGRATION, DOWNLOAD_MIGRATION, COVERAGE_MIGRATION,
    SAP_MIGRATION, PROMO_MIGRATION, RECON_MIGRATION, TOKEN_MIGRATION, OFFICIAL_MIGRATION, PROCEDENCIA_MIGRATION,
    COFRE_MIGRATION, CONFIG_MIGRATION, CRED_ENV_MIGRATION, EVENT_MIGRATION, HTTP_MIGRATION, DOMINIO_MIGRATION,
    HISTORICO_MIGRATION, JOBS_HISTORICO_MIGRATION, ACCESS_MIGRATION, SAP_CODE_MIGRATION, SAP_NFE_MIGRATION,
    GRAVADOS_MIGRATION, CHAVE_MIGRATION, TRATATIVA_MIGRATION,
  ]);

  test("base na 0026 com registros da C14: linhas intactas e com proposta aceita depois; rollback-0027 aborta com decisão", async () => {
    const url = await createDatabase(pg, "cbs_decisao_mig");
    const dir = through0026();
    deployLegacy(url, dir);
    const [finding, casos, calculo, antes] = await withClient(pg, url, async (client) => {
      const id = await inserirRun(client);
      const registrar = await abrirCaso(client, id);
      await registrar(1, "ANALISE", "EM_ANALISE");
      await registrar(2, "ANALISE", "AGUARDANDO", "Chamado 1");
      return [id, (await client.query(`SELECT * FROM "TratativaCaso"`)).rows, await foto(client), await eventos(client)];
    });
    assert.equal(await readiness(url), 503, "sem a 0027 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual(await eventos(client), antes);
      assert.deepEqual([(await client.query(`SELECT * FROM "TratativaCaso"`)).rows, await foto(client)], [casos, calculo]);
      await client.query(`INSERT INTO "TratativaEvento" ("id", "casoId", "revisao", "findingId", "tipo", "situacao", "motivo",
          "evidencia", "autorId", "autorNome", "correlationId")
        VALUES (gen_random_uuid(), $1, 3, $2, 'PROPOSTA', 'PROPOSTA', 'sintético', 'Chamado 2', gen_random_uuid(),
          'Sintética', 'mig')`, [casos[0].id, finding]);
      const [carregado, atual] = [await eventos(client), await forma(client)];
      await assert.rejects(client.query(sql0027()), /rollback-0027 abortado: 1 registro/);
      await client.query("ROLLBACK");
      assert.deepEqual([await eventos(client), await forma(client)], [carregado, atual], "nada muda depois do aborto");
    });
    assert.equal(await readiness(url), 200);
    rmSync(dir, { recursive: true, force: true });
  });

  test("rollback-0027 só com ANALISE preserva os registros, volta à forma da 0026 e permite reaplicar", async () => {
    const [url, referencia] = [await createDatabase(pg, "cbs_decisao_rb"), await createDatabase(pg, "cbs_decisao_ref")];
    const dir = through0026();
    deployLegacy(referencia, dir);
    rmSync(dir, { recursive: true, force: true });
    const forma0026 = await withClient(pg, referencia, forma);
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      const registrar = await abrirCaso(client, await inserirRun(client));
      await registrar(1, "ANALISE", "EM_ANALISE");
      const antes = await eventos(client);
      await client.query(sql0028());
      await client.query(sql0027());
      assert.deepEqual([await eventos(client), await forma(client)], [antes, forma0026]);
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [DECISAO_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });

  /** Tabelas e funções do fechamento, como o banco as guarda. */
  const fechamento = async (client) => ({
    tabelas: (await client.query(`SELECT "tablename" FROM pg_tables
      WHERE "tablename" IN ('ExecucaoCobertura', 'FechamentoExecucao') ORDER BY "tablename"`)).rows.map((row) => row.tablename),
    funcoes: (await client.query(`SELECT count(*)::int AS n FROM pg_proc WHERE "proname" LIKE 'cbs_fechamento%'`)).rows[0].n,
  });

  test("base na 0027: linhas intactas, tabelas do fechamento vazias, readiness 503->200, sem drift; rollback-0028 aborta com fechamento", async () => {
    const url = await createDatabase(pg, "cbs_fechamento_mig");
    const dir = through0026();
    cpSync(path.join(PERSISTENCE_DIR, "prisma", "migrations", DECISAO_MIGRATION), path.join(dir, DECISAO_MIGRATION), { recursive: true });
    deployLegacy(url, dir);
    const [antes, historico] = await withClient(pg, url, async (client) => {
      const registrar = await abrirCaso(client, await inserirRun(client));
      await registrar(1, "PROPOSTA", "PROPOSTA", "Chamado 1");
      return [await foto(client), await eventos(client)];
    });
    assert.equal(await readiness(url), 503, "sem a 0028 a persistência fica indisponível");
    const deployed = deployAll(url);
    assert.equal(deployed.status, 0, deployed.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0, drift(url).output);
    await withClient(pg, url, async (client) => {
      assert.deepEqual([await foto(client), await eventos(client)], [antes, historico]);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "ExecucaoCobertura"`)).rows[0].n, 0,
        "a cobertura de run anterior não é presumida");
      const run = antes.runs[0].id;
      await client.query(`INSERT INTO "ExecucaoCobertura" ("runId", "comprovada") VALUES ($1, true)`, [run]);
      await client.query(`INSERT INTO "FechamentoExecucao" ("id", "runId", "comprovada", "resultHash", "situacao", "ressalvas",
          "motivo", "autorId", "autorNome", "correlationId")
        VALUES (gen_random_uuid(), $1, true, $2, 'FECHADA', '[]', 'sintético', gen_random_uuid(), 'Sintética', 'mig')`,
      [run, sha("tratativa")]);
      const atual = await fechamento(client);
      await assert.rejects(client.query(sql0028()), /rollback-0028 abortado: 1 fechamento/);
      await client.query("ROLLBACK");
      assert.deepEqual(await fechamento(client), atual, "nada muda depois do aborto");
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM "FechamentoExecucao"`)).rows[0].n, 1);
    });
    assert.equal(await readiness(url), 200);
    rmSync(dir, { recursive: true, force: true });
  });

  test("rollback-0028 sem fechamento remove tabelas e função, preserva run e tratativa e permite reaplicar", async () => {
    const url = await createDatabase(pg, "cbs_fechamento_rb");
    assert.equal(deployAll(url).status, 0);
    await withClient(pg, url, async (client) => {
      const registrar = await abrirCaso(client, await inserirRun(client));
      await registrar(1, "PROPOSTA", "PROPOSTA", "Chamado 1");
      const antes = [await foto(client), await eventos(client)];
      await client.query(`INSERT INTO "ExecucaoCobertura" ("runId", "comprovada") VALUES ($1, true)`, [antes[0].runs[0].id]);
      await client.query(sql0028());
      assert.deepEqual([await foto(client), await eventos(client)], antes);
      assert.deepEqual(await fechamento(client), { tabelas: [], funcoes: 0 });
      const record = await client.query(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = $1`,
        [FECHAMENTO_MIGRATION]);
      assert.equal(record.rows[0].n, 0);
    });
    assert.equal(await readiness(url), 503);
    const again = deployAll(url);
    assert.equal(again.status, 0, again.output);
    assert.equal(await readiness(url), 200);
    assert.equal(drift(url).status, 0);
  });
});
