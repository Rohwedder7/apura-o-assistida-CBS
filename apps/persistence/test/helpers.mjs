// Utilidades dos testes do serviço de persistência. Somente dados sintéticos.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Prisma } from "../dist/generated/client.js";
import { buildServer } from "../dist/server.js";

export const TOKEN = "local-demo-test-token-0000000000";
export const AUTH = { authorization: `Bearer ${TOKEN}` };
export const PERSISTENCE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES_DIR = path.join(PERSISTENCE_DIR, "test", "fixtures");

/** Hash sintético determinístico, hex minúsculo de 64 caracteres. */
export function sha(seed) {
  return createHash("sha256").update(`cbs-sintetico-${seed}`).digest("hex");
}

/** Prisma que reprova o teste se qualquer membro for acessado. */
export function untouchablePrisma() {
  const state = { touched: [] };
  const prisma = new Proxy({}, {
    get(_target, property) {
      if (property === "then") return undefined;
      state.touched.push(String(property));
      throw new Error("Prisma não deveria ser acessado neste teste");
    },
  });
  return { prisma, state };
}

/**
 * Prisma falso só com $queryRaw: devolve as respostas na ordem e registra {sql, values} de cada consulta. Consulta além
 * das previstas falha; qualquer outro membro também.
 */
export function queuedPrisma(...responses) {
  const issued = [];
  const queue = [...responses];
  const prisma = new Proxy({}, {
    get(_target, property) {
      if (property === "then") return undefined;
      if (property !== "$queryRaw") throw new Error(`Prisma falso não tem ${String(property)}`);
      return async (strings, ...values) => {
        const query = Prisma.sql(strings, ...values);
        issued.push({ sql: query.sql, values: query.values });
        if (queue.length === 0) throw new Error("consulta não prevista");
        return queue.shift();
      };
    },
  });
  return { prisma, issued };
}

/** opts.quota = {timezone, dailyLimit} (SPEC 02A); ausente = padrão do serviço (America/Sao_Paulo, 2). */
export function server(prisma, opts = {}) {
  return buildServer({ prisma, serviceToken: TOKEN, secretKey: randomBytes(32), ...opts });
}

export function batchBody(overrides = {}) {
  return {
    requestId: "00000000-0000-4000-8000-000000000001",
    environment: "demo",
    baseCnpj: "00123456",
    origin: "RFB_DEBITOS",
    sha256: sha("padrao"),
    schemaVersion: "1",
    generatedAt: "2026-11-30T12:00:00.000Z",
    recordCount: 2,
    items: [
      { ordinal: 1, key: "0000123", amount: "1234.56" },
      { ordinal: 2, key: "A-02", amount: null },
    ],
    ...overrides,
  };
}

export function sapBody(overrides = {}) {
  return {
    environment: "demo",
    baseCnpj: "00123456",
    layoutVersion: "saidas-v1",
    sha256: sha("sap"),
    rawRef: "sap/demo/saidas.csv",
    rawBytes: 512,
    ...overrides,
  };
}

/** Intenção de job sintética (SPEC 01B). */
export function jobBody(overrides = {}) {
  return {
    kind: "SYNC_FEED",
    environment: "demo",
    baseCnpj: "00123456",
    idempotencyKey: "job-sintetico-1",
    payload: { feed: "DEBITOS", window: { start: "2026-11-01", end: "2026-11-30" } },
    ...overrides,
  };
}

/** Lease sintético para operações de job. */
export function leaseBody(overrides = {}) {
  return { leaseOwner: "worker-sintetico-1", version: 1, ...overrides };
}

export async function enqueue(app, body) {
  return app.inject({ method: "POST", url: "/internal/v1/jobs", headers: AUTH, payload: body });
}

export async function claim(app, body) {
  return app.inject({ method: "POST", url: "/internal/v1/jobs/claim", headers: AUTH, payload: body });
}

export async function jobOp(app, id, operation, body) {
  return app.inject({ method: "POST", url: `/internal/v1/jobs/${id}/${operation}`, headers: AUTH, payload: body });
}

/** Expira o lease no próprio banco (sem sleep): leaseUntil passa a ficar 1 s no passado. */
export async function expireLease(pg, url, jobId) {
  await withClient(pg, url, (client) => client.query(
    `UPDATE "Job" SET "leaseUntil" = now() - interval '1 second' WHERE "id" = $1 AND "state" = 'RUNNING'`, [jobId],
  ));
}

/** Antecipa a próxima tentativa no banco (sem sleep). */
export async function makeDue(pg, url, jobId) {
  await withClient(pg, url, (client) => client.query(
    `UPDATE "Job" SET "nextAttemptAt" = now() - interval '1 second' WHERE "id" = $1`, [jobId],
  ));
}

// ---- PostgreSQL real (somente quando CBS_TEST_DATABASE_URL estiver definido) ----

export const ADMIN_URL = process.env.CBS_TEST_DATABASE_URL;

export function databaseUrl(name) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

export async function createDatabase(pg, prefix) {
  const name = `${prefix}_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  return databaseUrl(name);
}

/** Executa o CLI Prisma local; devolve {status, output} sem lançar. */
export function prismaCli(args, url, extraEnv = {}) {
  try {
    const output = execFileSync(
      path.join(PERSISTENCE_DIR, "..", "..", "node_modules", ".bin", "prisma"), args,
      { cwd: PERSISTENCE_DIR, env: { ...process.env, ...extraEnv, DATABASE_URL: url }, encoding: "utf8", stdio: "pipe" },
    );
    return { status: 0, output };
  } catch (error) {
    return { status: error.status ?? 1, output: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

export async function withClient(pg, url, work) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// ---- Sincronização com a Receita (SPEC 02A) ----

/** Solicitação sintética de sincronização para POST /internal/v1/syncs. */
export function syncBody(overrides = {}) {
  return {
    environment: "demo",
    credentialRef: "cred-sintetica-01",
    baseCnpj: "SIMCICLO",
    feed: "DEBITOS",
    idempotencyKey: "sync-sintetico-1",
    ...overrides,
  };
}

export async function createSync(app, body) {
  return app.inject({ method: "POST", url: "/internal/v1/syncs", headers: AUTH, payload: body });
}

export async function syncOp(app, jobId, operation, body) {
  return app.inject({ method: "POST", url: `/internal/v1/syncs/${jobId}/${operation}`, headers: AUTH, payload: body });
}

// ---- Rascunho de importação SAP (SPEC 03A); layout sintético sap-sint-1, nunca dado real ----

export const SAP_KEY = "0".repeat(10) + "1".repeat(34);

export function sapOptions(overrides = {}) {
  return {
    formato: "CSV", localidade: "pt-BR", linhaCabecalho: 1, separador: ";",
    mapeamento: { cnpj_base: "cnpj_base", competencia: "competencia", chave_documento: "chave", valor: "cbs_valor" },
    ...overrides,
  };
}

/** Corpo de POST /internal/v1/sap-drafts; rawRef coerente com escopo, hash e formato. */
export function sapDraftBody(overrides = {}) {
  const body = {
    environment: "demo", baseCnpj: "00123456", layoutVersion: "sap-sint-1", rawSha256: sha("sap-bruto"), format: "CSV",
    rawBytes: 512, options: sapOptions(), ...overrides,
  };
  if (!("rawRef" in overrides)) {
    body.rawRef = `sap/${body.environment}/${body.baseCnpj}/${body.rawSha256}.${body.format.toLowerCase()}`;
  }
  return body;
}

export function sapRow(ordinal, overrides = {}) {
  return {
    ordinal, sheet: null, line: ordinal + 1, status: "APTA",
    original: { cnpj_base: "00123456", competencia: "2027-01", chave_documento: SAP_KEY, valor: `${ordinal},50` },
    cnpjBase: "00123456", pa: "2027-01", documentKey: SAP_KEY, amount: `${ordinal}.50`, metric: "DEBITO_APURADO",
    ...overrides,
  };
}

export function sapIssue(ordinal, overrides = {}) {
  return { ordinal, code: "SINAL_NEGATIVO", severity: "REVISAO", sheet: null, line: ordinal + 1, column: "4", field: "valor",
    ...overrides };
}

export async function sapDraftOp(app, method, path, payload) {
  return app.inject({ method, url: `/internal/v1/sap-drafts${path}`, headers: AUTH, payload });
}

// ---- Layout sap-nfe-1 (SPEC 03C F3): uma linha por nota, sem mapeamento, com o código SAP da raiz nas opções ----

export const sapNfeOptions = (overrides = {}) => ({
  formato: "XLSX", localidade: "pt-BR", aba: "NFe", linhaCabecalho: 1, codigoEmpresa: "0001", ...overrides,
});

export const sapNfeDraftBody = (overrides = {}) => sapDraftBody({
  layoutVersion: "sap-nfe-1", format: "XLSX", options: sapNfeOptions(), ...overrides,
});

export function sapNfeRow(ordinal, overrides = {}) {
  return {
    ...sapRow(ordinal), sheet: "NFe",
    original: { empresa: "0001", competencia: "01/2027", numero_nf: `${ordinal}`, chave_documento: SAP_KEY,
      operacao: "Saída", cfop: "5102", valor_total: "100,00", valor: `${ordinal},50` },
    empresaCodigo: "0001", operacao: "SAIDA", cfop: "5102", numeroNf: `${ordinal}`, valorTotal: "100.00", ...overrides,
  };
}
