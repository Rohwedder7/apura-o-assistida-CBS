import type { FastifyInstance, FastifyReply } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import {
  coverageSchema, type CoverageIn, factItemProperties, type FactItemIn, factsOf, INSERT_CHUNK, prepareFactWrite,
  Rejection, SAP_IMPORT_LOCK, SOURCE_BATCH_LOCK, writeFactsAndCoverage,
} from "./coverage.js";
import {
  finishLeasedJob, finishPromotedJob, leaseHolds, type LockedJob, lockJobForPromotion, promotedBatchId,
  promotionLeaseSchema, type PromotionLease,
} from "./lease.js";
import { correlationOf } from "./jobs.js";
import {
  assertTicket, type Historico, type HistoricoFeed, type HistoricoIn, historicoOf, historicoSchema, writeHistorico,
} from "./historico.js";
import { httpStatusSchema, recordEvent } from "./rfbEvents.js";

// Locks transacionais por escopo (segundo argumento = hashtext do escopo). SOURCE_BATCH_LOCK e SAP_IMPORT_LOCK vêm
// de coverage.ts.
const BODY_LIMIT = 256 * 1024;
const MAX_ITEMS = 500;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
// SPEC 02D (D13): só POST /source-batches aceita lote oficial de até 20.000 fatos e transação de 30 s (o cliente
// Python espera 45 s). SPEC 02H: corpo de 12 para 16 MiB com o histórico tipado (20.000 fatos + registros medidos no
// teste de volume). As demais rotas mantêm os limites anteriores.
const SOURCE_BATCH_BODY_LIMIT = 16 * 1024 * 1024;
const SOURCE_BATCH_MAX_ITEMS = 20_000;
const SOURCE_BATCH_TX = { maxWait: 10_000, timeout: 30_000 } as const;
// SPEC 05I (ADR 015): procedência do lote, definida pelo servidor. O corpo não a aceita (additionalProperties: false
// + strictBody); o CHECK do banco só admite este valor.
export const PROCEDENCIA_RECEITA = "RECEITA_FEDERAL";

const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const origin = { type: "string", pattern: "^RFB_(DEBITOS|CREDITOS|PAGAMENTOS|RECOLHIMENTOS)$" } as const;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const layoutVersion = { type: "string", pattern: "^[A-Za-z0-9._-]{1,32}$" } as const;
// Referência interna ao bruto: caminho relativo, sem esquema, query, barra inicial ou segmento "..".
const rawRef = { type: "string", pattern: "^(?![./])(?!.*(?:^|/)\\.\\.(?:/|$))[A-Za-z0-9._/-]{1,128}$" } as const;
const rawBytes = { type: "integer", minimum: 0, maximum: 2_147_483_647 } as const;
const uuid = { type: "string", format: "uuid" } as const;
const amount = { type: ["string", "null"], pattern: "^-?\\d{1,16}\\.\\d{2}$" } as const;

const sourceBatchBody = {
  type: "object", additionalProperties: false,
  required: ["requestId", "environment", "baseCnpj", "origin", "sha256", "schemaVersion", "generatedAt", "recordCount"],
  properties: {
    requestId: uuid, environment, baseCnpj, origin, sha256,
    schemaVersion: { type: "string", minLength: 1, maxLength: 32 },
    generatedAt: { type: "string", format: "date-time" },
    recordCount: { type: "integer", minimum: 0, maximum: 2_147_483_647 },
    rawRef, rawBytes,
    // Opcional (SPEC 01B): promoção condicionada ao lease vigente do job SYNC_FEED desta solicitação.
    lease: promotionLeaseSchema,
    // SPEC 02C: declaração de cobertura calculada pela API; obrigatória quando os itens trazem fatos.
    coverage: coverageSchema,
    // SPEC 06G: status do GET do arquivo; só vai ao evento CONSULTA_INGERIDA (fora do sha256 e da identidade).
    httpStatus: httpStatusSchema,
    // SPEC 02H-S1: arquivo registro a registro; paridade com os itens conferida antes de gravar (historico.ts).
    historico: historicoSchema,
    items: {
      type: "array", maxItems: SOURCE_BATCH_MAX_ITEMS,
      items: {
        type: "object", additionalProperties: false, required: ["ordinal", "key", "amount"],
        properties: {
          ordinal: { type: "integer", minimum: 1, maximum: 2_147_483_647 },
          // SPEC 02D: identidade of1 até 128 (sint-2 continua cabendo em 64).
          key: { type: "string", minLength: 1, maxLength: 128 },
          amount,
          // SPEC 02C: campos de fato (todos ou nenhum; conferido em factsOf).
          ...factItemProperties,
        },
      },
    },
  },
} as const;

const sapImportBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "baseCnpj", "layoutVersion", "sha256"],
  properties: { environment, baseCnpj, layoutVersion, sha256, rawRef, rawBytes },
} as const;

const scopeQuery = { environment, baseCnpj };
const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;

type Environment = "demo" | "homologacao" | "producao";
interface Scope { environment: Environment; baseCnpj: string }
type ItemIn = FactItemIn;
interface SourceBatchIn extends Scope {
  requestId: string; origin: string; sha256: string; schemaVersion: string; generatedAt: string;
  recordCount: number; rawRef?: string; rawBytes?: number; items?: ItemIn[]; lease?: PromotionLease;
  coverage?: CoverageIn; httpStatus?: number; historico?: HistoricoIn;
}
interface SapImportIn extends Scope { layoutVersion: string; sha256: string; rawRef?: string; rawBytes?: number }

const batchSummary = {
  id: true, requestId: true, environment: true, baseCnpj: true, origin: true, sha256: true, version: true,
  schemaVersion: true, generatedAt: true, capturedAt: true, recordCount: true, rawRef: true, rawBytes: true,
  _count: { select: { items: true } },
} as const;
const sapSummary = {
  id: true, environment: true, baseCnpj: true, layoutVersion: true, sha256: true, version: true,
  rawRef: true, rawBytes: true, capturedAt: true,
} as const;

function uniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

function withItemCount<T extends { _count: { items: number } }>({ _count, ...batch }: T) {
  return { ...batch, itemCount: _count.items };
}

type JsonSchema = {
  type?: string | readonly string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  additionalProperties?: boolean;
};

/**
 * Confere os tipos JSON como chegaram, antes do ajv do Fastify (coerceTypes/removeAdditional).
 * Sem isso, 123456.78 viraria "123456.78" e propriedades extras seriam descartadas em silêncio.
 */
export function strictShape(schema: JsonSchema, value: unknown): boolean {
  if (schema.type !== undefined) {
    const types = typeof schema.type === "string" ? [schema.type] : schema.type;
    const matches = types.some((type) => {
      switch (type) {
        case "string": return typeof value === "string";
        case "integer": return Number.isInteger(value);
        case "number": return typeof value === "number";
        case "boolean": return typeof value === "boolean";
        case "null": return value === null;
        case "array": return Array.isArray(value);
        case "object": return typeof value === "object" && value !== null && !Array.isArray(value);
        default: return false;
      }
    });
    if (!matches) return false;
  }
  if (Array.isArray(value)) return schema.items === undefined || value.every((item) => strictShape(schema.items!, item));
  if (typeof value === "object" && value !== null) {
    const properties = schema.properties ?? {};
    for (const [key, item] of Object.entries(value)) {
      const property = properties[key];
      if (property === undefined) {
        if (schema.additionalProperties === false) return false;
        continue;
      }
      if (!strictShape(property, item)) return false;
    }
  }
  return true;
}

function strictBody(schema: JsonSchema) {
  return async (request: { body: unknown }, reply: FastifyReply) => {
    if (!strictShape(schema, request.body)) return reply.code(400).send({ code: "INVALID" });
  };
}

function duplicatedOrdinal(items: ItemIn[]): boolean {
  return new Set(items.map((item) => item.ordinal)).size !== items.length;
}

export function registerBatchRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1";

  server.post<{ Body: SourceBatchIn }>(`${base}/source-batches`, {
    bodyLimit: SOURCE_BATCH_BODY_LIMIT,
    preValidation: strictBody(sourceBatchBody),
    schema: { body: sourceBatchBody },
  }, async (request, reply) => {
    const body = request.body;
    const items = body.items ?? [];
    if (duplicatedOrdinal(items)) return reply.code(409).send({ code: "DUPLICATE_ORDINAL" });
    let facts: ReturnType<typeof factsOf>;
    try {
      facts = factsOf(body.origin, items, body.coverage);
    } catch (error) {
      if (error instanceof Rejection) return reply.code(error.status).send({ code: error.code });
      throw error;
    }
    const coverage = body.coverage;
    const scope = { environment: body.environment, baseCnpj: body.baseCnpj, origin: body.origin };
    // SPEC 02H-S1: forma e paridade do histórico antes de abrir a transação (nada é gravado se divergir). Exige a
    // declaração de cobertura (lote oficial com fatos ou arquivo vazio).
    let historico: Historico | null = null;
    if (body.historico) {
      try {
        if (!coverage) throw new Rejection(400, "INVALID");
        historico = historicoOf(body.origin.replace(/^RFB_/, "") as HistoricoFeed, body.historico,
          { recordCount: body.recordCount, baseCnpj: body.baseCnpj, generatedAt: body.generatedAt }, facts);
      } catch (error) {
        if (error instanceof Rejection) return reply.code(error.status).send({ code: error.code });
        throw error;
      }
    }
    const identity = { environment_baseCnpj_origin_sha256: { ...scope, sha256: body.sha256 } };

    // SPEC 06F-3: correlationId do cabeçalho (o worker repassa o do job) só para o evento de ingestão.
    const correlation = correlationOf(request);
    const existing = async (tx: Prisma.TransactionClient) => {
      const found = await tx.sourceBatch.findUnique({ where: identity, select: batchSummary });
      return found ? withItemCount(found) : null;
    };

    try {
      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SOURCE_BATCH_LOCK}::int4, hashtext(${`${scope.environment}|${scope.baseCnpj}|${scope.origin}`}))`;
        const lease = body.lease;
        // SPEC 02H-S4: lease de RFB_REPROCESS promove o bruto recusado da solicitação do payload (sem Receita).
        let reprocess = false;
        if (lease) {
          // Fencing: linha do job travada até o commit; lease conferido depois do advisory lock (ADR 005).
          const job = await lockJobForPromotion(tx, lease.jobId);
          if (!job) throw new Rejection(409, "LEASE_LOST");
          reprocess = job.kind === REPROCESS;
          const owner = reprocess ? reprocessRequestId(job) : job.kind === "SYNC_FEED" ? job.syncRequestId : null;
          if (owner !== body.requestId || job.environment !== scope.environment || job.baseCnpj !== scope.baseCnpj) {
            throw new Rejection(409, "SCOPE_MISMATCH");
          }
          // Reprocessar nunca amplia a cobertura (a declaração da ingestão é sempre INDETERMINADA).
          if (reprocess && coverage?.state === "COMPLETA") throw new Rejection(400, "INVALID");
          if (job.state === "SUCCEEDED") {
            // Replay da promoção já concluída: mesmo lote = 200 sem gravar; outro conteúdo = lease perdido.
            const published = await existing(tx);
            if (published && published.id === promotedBatchId(job)) return { batch: published, created: false };
            throw new Rejection(409, "LEASE_LOST");
          }
          if (!leaseHolds(job, lease)) throw new Rejection(409, "LEASE_LOST");
        }
        const syncRequest = await tx.syncRequest.findUnique({
          where: { id: body.requestId },
          select: { environment: true, baseCnpj: true, feed: true, ticket: true, rejectedSha256: true },
        });
        if (!syncRequest) throw new Rejection(404, "REQUEST_NOT_FOUND");
        if (syncRequest.environment !== scope.environment || syncRequest.baseCnpj !== scope.baseCnpj
          || `RFB_${syncRequest.feed}` !== scope.origin || (reprocess && syncRequest.rejectedSha256 !== body.sha256)) {
          throw new Rejection(409, "SCOPE_MISMATCH");
        }
        if (historico) assertTicket(historico, syncRequest.ticket);
        if (!lease) {
          const feedJob = await tx.job.findUnique({
            where: { syncRequestId: body.requestId }, select: { kind: true },
          });
          if (feedJob?.kind === "SYNC_FEED") throw new Rejection(409, "LEASE_REQUIRED");
        }
        const repeated = await existing(tx);
        if (repeated) {
          if (lease) await finishPromotion(tx, lease, repeated.id, reprocess, body, correlation);
          return { batch: repeated, created: false };
        }
        const taken = await tx.sourceBatch.findUnique({ where: { requestId: body.requestId }, select: { id: true } });
        if (taken) throw new Rejection(409, "REQUEST_HAS_BATCH");

        // SPEC 02C: relógio do banco, regressão, origem futura e declaração vigente antes de qualquer escrita.
        const prepared = coverage ? await prepareFactWrite(tx, scope, facts, coverage) : null;
        const { _max } = await tx.sourceBatch.aggregate({ where: scope, _max: { version: true } });
        const created = await tx.sourceBatch.create({
          data: {
            ...scope,
            ...(prepared ? { capturedAt: prepared.knownAt } : {}),
            requestId: body.requestId, sha256: body.sha256, version: (_max.version ?? 0) + 1,
            procedencia: PROCEDENCIA_RECEITA,
            schemaVersion: body.schemaVersion, generatedAt: new Date(body.generatedAt), recordCount: body.recordCount,
            rawRef: body.rawRef ?? null, rawBytes: body.rawBytes ?? null,
          },
          select: { id: true },
        });
        for (let start = 0; start < items.length; start += INSERT_CHUNK) {
          await tx.sourceBatchItem.createMany({
            data: items.slice(start, start + INSERT_CHUNK).map((item) => ({
              batchId: created.id, ordinal: item.ordinal, itemKey: item.key,
              amount: item.amount === null ? null : new Prisma.Decimal(item.amount),
            })),
          });
        }
        if (coverage && prepared) await writeFactsAndCoverage(tx, scope, created.id, facts, coverage, prepared);
        if (historico && prepared) {
          await writeHistorico(tx, { environment: scope.environment, baseCnpj: scope.baseCnpj, feed: historico.feed }, {
            batchId: created.id, knownAt: prepared.knownAt, schemaVersion: body.schemaVersion, sha256: body.sha256,
            escritaPor: reprocess ? "REPROCESSAMENTO" : "INGESTAO",
          }, historico, body.recordCount);
        }
        if (lease) await finishPromotion(tx, lease, created.id, reprocess, body, correlation);
        const summary = await tx.sourceBatch.findUniqueOrThrow({ where: { id: created.id }, select: batchSummary });
        return { batch: withItemCount(summary), created: true };
      }, SOURCE_BATCH_TX);
      return reply.code(result.created ? 201 : 200).send(registration(result.batch, result.created));
    } catch (error) {
      if (error instanceof Rejection) return reply.code(error.status).send({ code: error.code });
      if (!uniqueViolation(error)) throw error;
      // Corrida residual: a outra transação venceu. Reler fora da transação desfeita.
      // Com lease, o job fica como estava (RUNNING); o worker relê o job antes de concluir (ADR 005).
      const winner = await existing(prisma);
      if (winner) return reply.code(200).send(registration(winner, false));
      const taken = await prisma.sourceBatch.findUnique({ where: { requestId: body.requestId }, select: { id: true } });
      if (taken) return reply.code(409).send({ code: "REQUEST_HAS_BATCH" });
      throw error;
    }
  });

  server.get<{ Querystring: Scope & { origin: string; limit: number; afterVersion: number } }>(`${base}/source-batches`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "origin"],
        properties: {
          ...scopeQuery, origin,
          limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          afterVersion: { type: "integer", minimum: 0, default: 0 },
        },
      },
    },
  }, async (request) => {
    const { environment, baseCnpj, origin, limit, afterVersion } = request.query;
    const rows = await prisma.sourceBatch.findMany({
      where: { environment, baseCnpj, origin, version: { gt: afterVersion } },
      orderBy: { version: "asc" }, take: limit + 1, select: batchSummary,
    });
    const page = rows.slice(0, limit).map(withItemCount);
    return { batches: page, nextAfterVersion: rows.length > limit ? page[page.length - 1].version : null };
  });

  const scopedQuery = { type: "object", required: ["environment", "baseCnpj"], properties: scopeQuery } as const;

  server.get<{ Params: { id: string }; Querystring: Scope }>(`${base}/source-batches/:id`, {
    schema: { params: idParams, querystring: scopedQuery },
  }, async (request, reply) => {
    const { environment, baseCnpj } = request.query;
    const batch = await prisma.sourceBatch.findFirst({
      where: { id: request.params.id, environment, baseCnpj }, select: batchSummary,
    });
    return batch ? withItemCount(batch) : reply.code(404).send({ code: "NOT_FOUND" });
  });

  server.get<{ Params: { id: string }; Querystring: Scope & { limit: number; afterOrdinal: number } }>(
    `${base}/source-batches/:id/items`, {
      schema: {
        params: idParams,
        querystring: {
          type: "object", required: ["environment", "baseCnpj"],
          properties: {
            ...scopeQuery,
            limit: { type: "integer", minimum: 1, maximum: MAX_ITEMS, default: 100 },
            afterOrdinal: { type: "integer", minimum: 0, default: 0 },
          },
        },
      },
    }, async (request, reply) => {
      const { environment, baseCnpj, limit, afterOrdinal } = request.query;
      const batch = await prisma.sourceBatch.findFirst({
        where: { id: request.params.id, environment, baseCnpj }, select: { id: true },
      });
      if (!batch) return reply.code(404).send({ code: "NOT_FOUND" });
      const rows = await prisma.sourceBatchItem.findMany({
        where: { batchId: batch.id, ordinal: { gt: afterOrdinal } },
        orderBy: { ordinal: "asc" }, take: limit + 1,
        select: { ordinal: true, itemKey: true, amount: true },
      });
      const page = rows.slice(0, limit).map((row) => ({
        ordinal: row.ordinal, key: row.itemKey, amount: row.amount === null ? null : row.amount.toFixed(2),
      }));
      return { items: page, nextAfterOrdinal: rows.length > limit ? page[page.length - 1].ordinal : null };
    },
  );

  server.post<{ Body: SapImportIn }>(`${base}/sap-imports`, {
    bodyLimit: BODY_LIMIT,
    preValidation: strictBody(sapImportBody),
    schema: { body: sapImportBody },
  }, async (request, reply) => {
    const body = request.body;
    const scope = { environment: body.environment, baseCnpj: body.baseCnpj, layoutVersion: body.layoutVersion };
    const identity = { environment_baseCnpj_layoutVersion_sha256: { ...scope, sha256: body.sha256 } };
    try {
      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAP_IMPORT_LOCK}::int4, hashtext(${`${scope.environment}|${scope.baseCnpj}|${scope.layoutVersion}`}))`;
        const repeated = await tx.sapImport.findUnique({ where: identity, select: sapSummary });
        if (repeated) return { sapImport: repeated, created: false };
        const { _max } = await tx.sapImport.aggregate({ where: scope, _max: { version: true } });
        const created = await tx.sapImport.create({
          data: {
            ...scope, sha256: body.sha256, version: (_max.version ?? 0) + 1,
            rawRef: body.rawRef ?? null, rawBytes: body.rawBytes ?? null,
          },
          select: sapSummary,
        });
        return { sapImport: created, created: true };
      }, TX_OPTIONS);
      return reply.code(result.created ? 201 : 200).send({ ...result.sapImport, created: result.created });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      const winner = await prisma.sapImport.findUnique({ where: identity, select: sapSummary });
      if (winner) return reply.code(200).send({ ...winner, created: false });
      throw error;
    }
  });

  server.get<{ Querystring: Scope & { layoutVersion: string; limit: number; afterVersion: number } }>(`${base}/sap-imports`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "layoutVersion"],
        properties: {
          ...scopeQuery, layoutVersion,
          limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          afterVersion: { type: "integer", minimum: 0, default: 0 },
        },
      },
    },
  }, async (request) => {
    const { environment, baseCnpj, layoutVersion: layout, limit, afterVersion } = request.query;
    const rows = await prisma.sapImport.findMany({
      where: { environment, baseCnpj, layoutVersion: layout, version: { gt: afterVersion } },
      orderBy: { version: "asc" }, take: limit + 1, select: sapSummary,
    });
    const page = rows.slice(0, limit);
    return { imports: page, nextAfterVersion: rows.length > limit ? page[page.length - 1].version : null };
  });

  server.get<{ Params: { id: string }; Querystring: Scope }>(`${base}/sap-imports/:id`, {
    schema: { params: idParams, querystring: scopedQuery },
  }, async (request, reply) => {
    const { environment, baseCnpj } = request.query;
    const found = await prisma.sapImport.findFirst({
      where: { id: request.params.id, environment, baseCnpj }, select: sapSummary,
    });
    return found ?? reply.code(404).send({ code: "NOT_FOUND" });
  });
}

const REPROCESS = "RFB_REPROCESS";

function reprocessRequestId(job: LockedJob): string | null {
  const payload = job.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>).requestId;
  return typeof value === "string" ? value : null;
}

/**
 * Conclui o job do lease na transação do lote. SYNC_FEED: evento CONSULTA_INGERIDA e a solicitação perde o erro.
 * SPEC 02H-S4 (RFB_REPROCESS): a solicitação recusada e o job original ficam como estavam (a recusa é história); o
 * evento reusa CONSULTA_INGERIDA com o código REPROCESSADA, do job de reprocessamento (nunca do SYNC_FEED).
 */
async function finishPromotion(
  tx: Prisma.TransactionClient, lease: PromotionLease, batchId: string, reprocess: boolean, body: SourceBatchIn,
  correlation: string,
): Promise<void> {
  if (reprocess) {
    await finishLeasedJob(tx, lease, { batchId });
    await recordEvent(tx, {
      tipo: "CONSULTA_INGERIDA", origem: "worker", codigo: "REPROCESSADA", resultado: "SUCESSO", correlationId: correlation,
      job: { id: lease.jobId, desde: "createdAt" },
    });
    return;
  }
  await finishPromotedJob(tx, lease, batchId, correlation, body.httpStatus ?? null);
  await tx.syncRequest.update({ where: { id: body.requestId }, data: { errorCode: null, nextAttemptAt: null } });
}

function registration(batch: { id: string; environment: string; baseCnpj: string; origin: string; sha256: string;
  version: number; itemCount: number }, created: boolean) {
  const { id, environment, baseCnpj, origin, sha256, version, itemCount } = batch;
  return { id, environment, baseCnpj, origin, sha256, version, created, itemCount };
}
