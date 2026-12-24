import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { canonicalJson, jobPayloadHash, sha256Hex } from "./canonical.js";
import { strictShape } from "./batches.js";
import { correlationOf, JobRejection, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { finishLeasedJob, leaseHolds, lockJobForPromotion, VERSION, WORKER_ID } from "./lease.js";

/**
 * Rascunho de importação SAP (SPEC 03A, ADR 009). A API Python é dona do upload, da detecção e das regras de leitura;
 * este serviço é dono da identidade do rascunho (escopo + layout + hash do bruto + hash canônico das opções), do job
 * SAP_IMPORT, do staging append-only com fencing por lease e da finalização atômica. Nada aqui promove SapImport.
 */
export const SAP_DRAFT_LOCK = 727006;
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const MAX_RAW_BYTES = 25 * 1024 * 1024;
const MAX_ROWS = 100_000;
const MAX_ISSUES = 10_001;
const MAX_BATCH = 500;
const STAGING_BODY_LIMIT = 2 * 1024 * 1024;
const SAP_MAX_ATTEMPTS = 5;
const FIELDS = ["cnpj_base", "competencia", "chave_documento", "valor"] as const;
// SPEC 03C F3 (ADR 021): layout por nota, sem mapeamento. Período, chave e CBS usam os campos e as colunas de sempre.
export const NFE_LAYOUT = "sap-nfe-1";
const NFE_FIELDS = ["empresa", "numero_nf", "operacao", "cfop", "valor_total"] as const;
const NFE_COLUMNS = ["empresaCodigo", "operacao", "cfop", "numeroNf", "valorTotal"] as const;
const NFE_METRIC: Record<string, string> = { SAIDA: "DEBITO_APURADO", ENTRADA: "CBS_ENTRADA_INFORMADA" };
const ALL_FIELDS = [...FIELDS, ...NFE_FIELDS] as const;

const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const correlationId = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const count = (maximum: number) => ({ type: "integer", minimum: 0, maximum }) as const;
const label = { type: "string", pattern: "^[^\\u0000-\\u001f\\u007f]{1,64}$" } as const;
const sheet = { type: ["string", "null"], pattern: "^[^\\u0000-\\u001f\\u007f\\\\/?*\\[\\]:]{1,31}$" } as const;
const nullableLine = { type: ["integer", "null"], minimum: 1, maximum: 2_147_483_647 } as const;

const optionsSchema = {
  type: "object", additionalProperties: false, required: ["formato", "localidade", "linhaCabecalho"],
  properties: {
    formato: { type: "string", enum: ["CSV", "XLSX"] },
    localidade: { type: "string", enum: ["pt-BR"] },
    mapeamento: {
      type: "object", additionalProperties: false, required: FIELDS,
      properties: Object.fromEntries(FIELDS.map((name) => [name, label])),
    },
    linhaCabecalho: { type: "integer", minimum: 1, maximum: 50 },
    separador: { type: "string", enum: [";", ",", "\t", "|"] },
    aba: { type: "string", pattern: "^[^\\u0000-\\u001f\\u007f\\\\/?*\\[\\]:]{1,31}$" },
    // Só sap-nfe-1: cópia do código SAP da raiz no envio. Qual dos dois (mapeamento ou código) vai é de coherentDraft.
    codigoEmpresa: { type: "string", pattern: "^[0-9A-Z]{4}$" },
  },
} as const;

const createBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "baseCnpj", "layoutVersion", "rawSha256", "format", "rawRef", "rawBytes", "options"],
  properties: {
    environment, baseCnpj,
    layoutVersion: { type: "string", pattern: "^[A-Za-z0-9._-]{1,32}$" },
    rawSha256: sha256,
    format: { type: "string", enum: ["CSV", "XLSX"] },
    rawRef: { type: "string", pattern: "^sap/[a-z]{4,11}/[0-9A-Z]{8}/[0-9a-f]{64}\\.(csv|xlsx)$" },
    rawBytes: { type: "integer", minimum: 1, maximum: MAX_RAW_BYTES },
    options: optionsSchema,
    correlationId,
  },
} as const;

const leaseScope = {
  environment, baseCnpj, leaseOwner: WORKER_ID, version: VERSION,
};
const leaseRequired = ["environment", "baseCnpj", "leaseOwner", "version"] as const;

const originalText = { type: "string", maxLength: 256 } as const;
const rowItem = {
  type: "object", additionalProperties: false,
  required: ["ordinal", "sheet", "line", "status", "original", "cnpjBase", "pa", "documentKey", "amount", "metric"],
  properties: {
    ordinal: { type: "integer", minimum: 1, maximum: MAX_ROWS },
    sheet,
    line: { type: "integer", minimum: 1, maximum: 2_147_483_647 },
    status: { type: "string", enum: ["APTA", "REVISAO", "REJEITADA"] },
    original: {
      type: "object", additionalProperties: false,
      properties: Object.fromEntries(ALL_FIELDS.map((name) => [name, originalText])),
    },
    cnpjBase: { type: ["string", "null"], pattern: "^[0-9]{8}$" },
    pa: { type: ["string", "null"], pattern: "^20[2-9][0-9]-(0[1-9]|1[0-2])$" },
    documentKey: { type: ["string", "null"], pattern: "^[0-9]{44}$" },
    amount: { type: ["string", "null"], pattern: "^-?\\d{1,16}\\.\\d{2}$" },
    metric: { type: "string", pattern: "^[A-Z_]{1,32}$" },
    empresaCodigo: { type: "string", pattern: "^[0-9A-Z]{4}$" },
    operacao: { type: "string", enum: ["SAIDA", "ENTRADA"] },
    cfop: { type: "string", pattern: "^[123567][0-9]{3}$" },
    numeroNf: { type: "string", pattern: "^[0-9]{1,9}$" },
    valorTotal: { type: "string", pattern: "^\\d{1,16}\\.\\d{2}$" },
  },
} as const;

const issueItem = {
  type: "object", additionalProperties: false, required: ["ordinal", "code", "severity", "sheet", "line", "column", "field"],
  properties: {
    ordinal: { type: "integer", minimum: 1, maximum: MAX_ISSUES },
    code: { type: "string", pattern: "^[A-Z0-9_]{1,64}$" },
    severity: { type: "string", enum: ["BLOQUEANTE", "REVISAO"] },
    sheet,
    line: nullableLine,
    column: { type: ["string", "null"], pattern: "^([A-Z]{1,3}|[0-9]{1,5})$" },
    field: { type: ["string", "null"], enum: [...ALL_FIELDS, null] },
  },
} as const;

const batchBody = (item: object) => ({
  type: "object", additionalProperties: false, required: [...leaseRequired, "items"],
  properties: { ...leaseScope, items: { type: "array", minItems: 1, maxItems: MAX_BATCH, items: item } },
}) as const;
const rowsBody = batchBody(rowItem);
const issuesBody = batchBody(issueItem);

const finalizeBody = {
  type: "object", additionalProperties: false,
  required: [...leaseRequired, "rowCount", "issueCount", "ignored", "stagingSha256"],
  properties: {
    ...leaseScope,
    rowCount: count(MAX_ROWS),
    issueCount: count(MAX_ISSUES),
    // Motivo da linha ignorada (código) -> quantidade. Nunca conteúdo da linha.
    ignored: {
      type: "object", maxProperties: 8, additionalProperties: false,
      patternProperties: { "^[A-Z_]{1,32}$": count(2_147_483_647) },
    },
    stagingSha256: sha256,
  },
} as const;

// Forma bruta para strictShape (não conhece patternProperties): ignoradas conferidas em ignoredValid.
const finalizeShape = { ...finalizeBody, properties: { ...finalizeBody.properties, ignored: { type: "object" } } } as const;
const IGNORED_REASON = /^[A-Z_]{1,32}$/;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"], properties: { environment, baseCnpj },
} as const;
const pageQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"],
  properties: {
    environment, baseCnpj,
    afterOrdinal: { type: "integer", minimum: 0, maximum: MAX_ISSUES, default: 0 },
    limit: { type: "integer", minimum: 1, maximum: MAX_BATCH, default: 100 },
  },
} as const;

type Field = typeof ALL_FIELDS[number];
type NfeColumn = typeof NFE_COLUMNS[number];
interface Scope { environment: string; baseCnpj: string }
interface Options {
  formato: "CSV" | "XLSX"; localidade: string; mapeamento?: Record<string, string>; linhaCabecalho: number;
  separador?: string; aba?: string; codigoEmpresa?: string;
}
interface CreateIn extends Scope {
  layoutVersion: string; rawSha256: string; format: "CSV" | "XLSX"; rawRef: string; rawBytes: number; options: Options;
  correlationId?: string;
}
interface LeaseIn extends Scope { leaseOwner: string; version: number }
interface RowIn extends Partial<Record<NfeColumn, string>> {
  ordinal: number; sheet: string | null; line: number; status: string; original: Partial<Record<Field, string>>;
  cnpjBase: string | null; pa: string | null; documentKey: string | null; amount: string | null; metric: string;
}
interface IssueIn {
  ordinal: number; code: string; severity: string; sheet: string | null; line: number | null; column: string | null;
  field: string | null;
}
interface BatchIn<T> extends LeaseIn { items: T[] }
interface FinalizeIn extends LeaseIn {
  rowCount: number; issueCount: number; ignored: Record<string, number>; stagingSha256: string;
}
interface PageQuery extends Scope { afterOrdinal: number; limit: number }

/** Coerência que o JSON Schema não expressa; violação = 400 INVALID (mesma resposta do schema). */
function coherentDraft(body: CreateIn): boolean {
  const { options } = body;
  if (options.formato !== body.format) return false;
  if (body.layoutVersion === NFE_LAYOUT) {
    if (body.format !== "XLSX" || options.aba !== "NFe" || options.linhaCabecalho !== 1) return false;
    if (options.codigoEmpresa === undefined || options.mapeamento !== undefined) return false;
  } else if (options.mapeamento === undefined || options.codigoEmpresa !== undefined) return false;
  if (body.format === "CSV" && (options.separador === undefined || options.aba !== undefined)) return false;
  if (body.format === "XLSX" && (options.aba === undefined || options.separador !== undefined)) return false;
  return body.rawRef === `sap/${body.environment}/${body.baseCnpj}/${body.rawSha256}.${body.format.toLowerCase()}`;
}

/** Mesmas regras dos CHECKs da migration 202612240002: os cinco atributos ou nenhum, e operação igual à métrica. */
function coherentNota(item: RowIn): boolean {
  const filled = NFE_COLUMNS.filter((name) => item[name] !== undefined).length;
  if (item.status !== "REJEITADA" && filled !== 0 && filled !== NFE_COLUMNS.length) return false;
  return item.operacao === undefined ? item.metric !== NFE_METRIC.ENTRADA : item.metric === NFE_METRIC[item.operacao];
}

function coherentRows(items: RowIn[]): boolean {
  if (new Set(items.map((item) => item.ordinal)).size !== items.length || !items.every(coherentNota)) return false;
  return items.every((item) => item.status === "REJEITADA" || (
    item.cnpjBase !== null && item.pa !== null && item.documentKey !== null && item.amount !== null
    && (item.status !== "APTA" || !item.amount.startsWith("-"))));
}

function coherentIssues(items: IssueIn[]): boolean {
  return new Set(items.map((item) => item.ordinal)).size === items.length;
}

/** Antes do ajv (que removeria chaves fora do padrão e converteria "1" em 1): motivo em código e contagem inteira. */
function ignoredValid(body: unknown): boolean {
  const ignored = (body as { ignored?: unknown } | null)?.ignored;
  if (typeof ignored !== "object" || ignored === null || Array.isArray(ignored)) return true; // o schema reprova
  return Object.entries(ignored).every(([reason, total]) => IGNORED_REASON.test(reason) && Number.isSafeInteger(total)
    && (total as number) >= 0);
}

async function strictFinalize(request: FastifyRequest, reply: FastifyReply) {
  if (!strictShape(finalizeShape, request.body) || !ignoredValid(request.body)) {
    return sendError(request, reply, 400, "INVALID");
  }
}

/** Depois do ajv (corpo já completo e tipado): coerência entre campos. */
function coherent<T>(check: (body: T) => boolean) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!check(request.body as T)) return sendError(request, reply, 400, "INVALID");
  };
}

const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
  async (request: R, reply: FastifyReply) => {
    try {
      return await work(request, reply);
    } catch (error) {
      if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
      throw error;
    }
  };

const amountText = (value: Prisma.Decimal | null) => (value === null ? null : value.toFixed(2));

const draftSelect = {
  id: true, environment: true, baseCnpj: true, layoutVersion: true, rawSha256: true, optionsSha256: true, options: true,
  format: true, rawRef: true, rawBytes: true, state: true, jobId: true, rowCount: true, acceptedCount: true,
  reviewCount: true, rejectedCount: true, issueCount: true, blockingCount: true, ignored: true, totals: true,
  stagingSha256: true, correlationId: true, createdAt: true, finishedAt: true,
  job: {
    select: {
      id: true, state: true, attempts: true, maxAttempts: true, step: true, errorCode: true, retryable: true,
      nextAttemptAt: true, finishedAt: true,
    },
  },
  promoted: { select: { id: true } },
} as const;

const rowSelect = {
  ordinal: true, sheet: true, line: true, status: true, original: true, cnpjBase: true, pa: true, documentKey: true,
  amount: true, metric: true, empresaCodigo: true, operacao: true, cfop: true, numeroNf: true, valorTotal: true,
} as const;
const issueSelect = { ordinal: true, code: true, severity: true, sheet: true, line: true, column: true, field: true } as const;

type RowOut = Prisma.SapImportRowGetPayload<{ select: typeof rowSelect }>;

function presentRow(row: RowOut) {
  return { ...row, amount: amountText(row.amount), valorTotal: amountText(row.valorTotal) };
}

/** O que já está gravado para um ordinal precisa ser idêntico ao reenviado (retentativa do mesmo parse). */
function sameRow(stored: RowOut, item: RowIn): boolean {
  return stored.sheet === item.sheet && stored.line === item.line && stored.status === item.status
    && canonicalJson(stored.original) === canonicalJson(item.original) && stored.cnpjBase === item.cnpjBase
    && stored.pa === item.pa && stored.documentKey === item.documentKey && amountText(stored.amount) === item.amount
    && stored.metric === item.metric && amountText(stored.valorTotal) === (item.valorTotal ?? null)
    && (["empresaCodigo", "operacao", "cfop", "numeroNf"] as const).every((name) => stored[name] === (item[name] ?? null));
}

function sameIssue(stored: IssueIn, item: IssueIn): boolean {
  return (["code", "severity", "sheet", "line", "column", "field"] as const).every((key) => stored[key] === item[key]);
}

export function registerSapDraftRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/sap-drafts";

  const findDraft = async (id: string, scope: Scope) => {
    const draft = await prisma.sapImportDraft.findFirst({
      where: { id, environment: scope.environment, baseCnpj: scope.baseCnpj }, select: draftSelect,
    });
    if (draft === null) throw new JobRejection(404, "NOT_FOUND");
    // SPEC 03C F4: lote que este rascunho gerou (no máximo um), para a prévia mostrar que já foi confirmado.
    const { promoted, ...rest } = draft;
    return { ...rest, lotId: promoted?.id ?? null };
  };

  /** Dentro da transação: rascunho do escopo, job travado (FOR UPDATE) e lease vigente do job deste rascunho. */
  const holdLease = async (tx: Prisma.TransactionClient, id: string, body: LeaseIn) => {
    const draft = await tx.sapImportDraft.findFirst({
      where: { id, environment: body.environment, baseCnpj: body.baseCnpj }, select: { id: true, jobId: true },
    });
    if (draft === null) throw new JobRejection(404, "NOT_FOUND");
    const job = await lockJobForPromotion(tx, draft.jobId);
    if (job === null || job.kind !== "SAP_IMPORT"
      || !leaseHolds(job, { jobId: draft.jobId, owner: body.leaseOwner, version: body.version })) {
      throw new JobRejection(409, "LEASE_LOST");
    }
    // Com o job travado, o estado do rascunho não muda por baixo (só a finalização deste lease o fecha).
    const [state] = await tx.$queryRaw<{ state: string }[]>`
      SELECT "state" FROM "SapImportDraft" WHERE "id" = ${id}::uuid FOR UPDATE`;
    if (state.state !== "RECEBIDO") throw new JobRejection(409, "DRAFT_CLOSED");
    return { draftId: draft.id, jobId: draft.jobId };
  };

  // ---- Criação: rascunho + job SAP_IMPORT numa transação; mesma identidade devolve o mesmo rascunho. ----
  server.post<{ Body: CreateIn }>(base, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(createBody),
    preHandler: coherent(coherentDraft),
    schema: { body: createBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    const correlation = correlationOf(request);
    const optionsSha256 = sha256Hex(canonicalJson(body.options));
    const identity = { environment: body.environment, baseCnpj: body.baseCnpj, layoutVersion: body.layoutVersion,
      rawSha256: body.rawSha256, optionsSha256 };
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAP_DRAFT_LOCK}::int, hashtext(${[
        body.environment, body.baseCnpj, body.layoutVersion, body.rawSha256, optionsSha256].join("|")}))`;
      const existing = await tx.sapImportDraft.findFirst({
        where: identity, select: { id: true, jobId: true, state: true, format: true, rawRef: true, rawBytes: true },
      });
      if (existing !== null) {
        if (existing.format !== body.format || existing.rawRef !== body.rawRef || existing.rawBytes !== body.rawBytes) {
          throw new JobRejection(409, "IDEMPOTENCY_CONFLICT");
        }
        return { draftId: existing.id, jobId: existing.jobId, state: existing.state, optionsSha256, created: false };
      }
      const draftId = randomUUID();
      const payload = { draftId };
      const jobs = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload",
          "maxAttempts", "correlationId", "nextAttemptAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'SAP_IMPORT', ${body.environment}, ${body.baseCnpj}, ${`sap-draft-${draftId}`},
          ${jobPayloadHash(payload, null)}, ${JSON.stringify(payload)}::jsonb, ${SAP_MAX_ATTEMPTS}::int, ${correlation},
          now(), now(), now())
        RETURNING "id"::text AS "id"`;
      await tx.sapImportDraft.create({
        data: { id: draftId, ...identity, options: body.options as unknown as Prisma.InputJsonObject, format: body.format,
          rawRef: body.rawRef, rawBytes: body.rawBytes, jobId: jobs[0].id, correlationId: correlation },
      });
      return { draftId, jobId: jobs[0].id, state: "RECEBIDO", optionsSha256, created: true };
    }, TX_OPTIONS);
    return reply.code(outcome.created ? 201 : 200).send(outcome);
  }));

  // ---- Leitura interna (inclui opções e rawRef para o worker; a API pública filtra). ----
  server.get<{ Params: { id: string }; Querystring: Scope }>(`${base}/:id`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request) => findDraft(request.params.id, request.query)));

  server.get<{ Params: { id: string }; Querystring: PageQuery }>(`${base}/:id/rows`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: pageQuery },
  }, guarded(async (request) => {
    const { afterOrdinal, limit } = request.query;
    const draft = await findDraft(request.params.id, request.query);
    const rows = await prisma.sapImportRow.findMany({
      where: { draftId: draft.id, ordinal: { gt: afterOrdinal } }, select: rowSelect, orderBy: { ordinal: "asc" },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return { items: page.map(presentRow), nextAfter: rows.length > limit ? page[page.length - 1].ordinal : null };
  }));

  server.get<{ Params: { id: string }; Querystring: PageQuery }>(`${base}/:id/issues`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: pageQuery },
  }, guarded(async (request) => {
    const { afterOrdinal, limit } = request.query;
    const draft = await findDraft(request.params.id, request.query);
    const issues = await prisma.sapImportIssue.findMany({
      where: { draftId: draft.id, ordinal: { gt: afterOrdinal } }, select: issueSelect, orderBy: { ordinal: "asc" },
      take: limit + 1,
    });
    const page = issues.slice(0, limit);
    return { items: page, nextAfter: issues.length > limit ? page[page.length - 1].ordinal : null };
  }));

  // ---- Staging: inclusão idempotente por ordinal; reenvio divergente é STAGING_CONFLICT. ----
  server.post<{ Params: { id: string }; Body: BatchIn<RowIn> }>(`${base}/:id/rows`, {
    bodyLimit: STAGING_BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(rowsBody),
    preHandler: coherent((body: BatchIn<RowIn>) => coherentRows(body.items)),
    schema: { params: idParams, body: rowsBody },
  }, guarded(async (request) => {
    const { items } = request.body;
    return prisma.$transaction(async (tx) => {
      const { draftId } = await holdLease(tx, request.params.id, request.body);
      const inserted = await tx.sapImportRow.createMany({
        data: items.map((item) => ({ ...item, draftId, original: item.original as Prisma.InputJsonObject })),
        skipDuplicates: true,
      });
      const stored = await tx.sapImportRow.findMany({
        where: { draftId, ordinal: { in: items.map((item) => item.ordinal) } }, select: rowSelect,
      });
      const byOrdinal = new Map(stored.map((row) => [row.ordinal, row]));
      if (!items.every((item) => byOrdinal.has(item.ordinal) && sameRow(byOrdinal.get(item.ordinal)!, item))) {
        throw new JobRejection(409, "STAGING_CONFLICT");
      }
      return { inserted: inserted.count, stored: await tx.sapImportRow.count({ where: { draftId } }) };
    }, TX_OPTIONS);
  }));

  server.post<{ Params: { id: string }; Body: BatchIn<IssueIn> }>(`${base}/:id/issues`, {
    bodyLimit: STAGING_BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(issuesBody),
    preHandler: coherent((body: BatchIn<IssueIn>) => coherentIssues(body.items)),
    schema: { params: idParams, body: issuesBody },
  }, guarded(async (request) => {
    const { items } = request.body;
    return prisma.$transaction(async (tx) => {
      const { draftId } = await holdLease(tx, request.params.id, request.body);
      const inserted = await tx.sapImportIssue.createMany({
        data: items.map((item) => ({ ...item, draftId })), skipDuplicates: true,
      });
      const stored = await tx.sapImportIssue.findMany({
        where: { draftId, ordinal: { in: items.map((item) => item.ordinal) } }, select: issueSelect,
      });
      const byOrdinal = new Map(stored.map((issue) => [issue.ordinal, issue]));
      if (!items.every((item) => byOrdinal.has(item.ordinal) && sameIssue(byOrdinal.get(item.ordinal)!, item))) {
        throw new JobRejection(409, "STAGING_CONFLICT");
      }
      return { inserted: inserted.count, stored: await tx.sapImportIssue.count({ where: { draftId } }) };
    }, TX_OPTIONS);
  }));

  // ---- Finalização: confere staging completo, calcula contagens/totais/estado e conclui o job, tudo atômico. ----
  server.post<{ Params: { id: string }; Body: FinalizeIn }>(`${base}/:id/finalize`, {
    errorHandler: jobErrorHandler,
    preValidation: strictFinalize,
    schema: { params: idParams, body: finalizeBody },
  }, guarded(async (request) => {
    const body = request.body;
    await prisma.$transaction(async (tx) => {
      const { draftId, jobId } = await holdLease(tx, request.params.id, body);
      const [stats] = await tx.$queryRaw<{
        rows: number; maxRow: number; accepted: number; review: number; rejected: number;
        issues: number; maxIssue: number; blocking: number;
      }[]>`
        SELECT
          (SELECT count(*)::int FROM "SapImportRow" WHERE "draftId" = ${draftId}::uuid) AS "rows",
          (SELECT COALESCE(max("ordinal"), 0)::int FROM "SapImportRow" WHERE "draftId" = ${draftId}::uuid) AS "maxRow",
          (SELECT count(*)::int FROM "SapImportRow" WHERE "draftId" = ${draftId}::uuid AND "status" = 'APTA') AS "accepted",
          (SELECT count(*)::int FROM "SapImportRow" WHERE "draftId" = ${draftId}::uuid AND "status" = 'REVISAO') AS "review",
          (SELECT count(*)::int FROM "SapImportRow" WHERE "draftId" = ${draftId}::uuid AND "status" = 'REJEITADA') AS "rejected",
          (SELECT count(*)::int FROM "SapImportIssue" WHERE "draftId" = ${draftId}::uuid) AS "issues",
          (SELECT COALESCE(max("ordinal"), 0)::int FROM "SapImportIssue" WHERE "draftId" = ${draftId}::uuid) AS "maxIssue",
          (SELECT count(*)::int FROM "SapImportIssue" WHERE "draftId" = ${draftId}::uuid AND "severity" = 'BLOQUEANTE')
            AS "blocking"`;
      // Ordinais 1..N sem lacuna (únicos por rascunho): contagem e máximo iguais ao declarado.
      if (stats.rows !== body.rowCount || stats.maxRow !== body.rowCount || stats.issues !== body.issueCount
        || stats.maxIssue !== body.issueCount) {
        throw new JobRejection(409, "STAGING_INCOMPLETE");
      }
      // O estado sai do banco, não do worker: qualquer inconsistência bloqueia; sem inconsistência, toda linha é apta.
      if (stats.issues === 0 && (stats.rows === 0 || stats.accepted !== stats.rows)) {
        throw new JobRejection(409, "STAGING_CONFLICT");
      }
      const state = stats.issues === 0 ? "VALIDADO" : "BLOQUEADO";
      const totals = await tx.$queryRaw<{ pa: string; metric: string; amount: string; rows: number }[]>`
        SELECT "pa", "metric", sum("amount")::text AS "amount", count(*)::int AS "rows"
        FROM "SapImportRow" WHERE "draftId" = ${draftId}::uuid AND "status" = 'APTA'
        GROUP BY "pa", "metric" ORDER BY "pa", "metric"`;
      const ignored = Object.fromEntries(Object.entries(body.ignored).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      await tx.$executeRaw`
        UPDATE "SapImportDraft" SET "state" = ${state}, "rowCount" = ${stats.rows}::int,
          "acceptedCount" = ${stats.accepted}::int, "reviewCount" = ${stats.review}::int,
          "rejectedCount" = ${stats.rejected}::int, "issueCount" = ${stats.issues}::int,
          "blockingCount" = ${stats.blocking}::int, "ignored" = ${JSON.stringify(ignored)}::jsonb,
          "totals" = ${JSON.stringify(totals)}::jsonb,
          "stagingSha256" = ${body.stagingSha256}, "finishedAt" = now()
        WHERE "id" = ${draftId}::uuid AND "state" = 'RECEBIDO'`;
      await finishLeasedJob(tx, { jobId, owner: body.leaseOwner, version: body.version }, { draftId, state });
    }, TX_OPTIONS);
    return findDraft(request.params.id, body);
  }));
}
