import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { pa } from "./coverage.js";

/**
 * SPEC 02E · leituras RFB somente sobre dados locais (sem escrita, sem Receita). Toda consulta e todo cursor aplicam
 * environment + baseCnpj; select explícito, nunca attributes, rawRef, credentialRef, ticket, idempotencyKey ou
 * contentHash. Keyset comparado no SQL contra a linha do cursor relida no mesmo escopo e filtro (timestamptz(6) não
 * passa por JS).
 * SPEC 04A-2b.1: /rfb-facts aceita `cutoff` opcional; só versões com knownAt <= cutoff entram na eleição, na página e
 * no cursor (a mesma visibilidade da evidência de cobertura).
 */
const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const feed = { type: "string", enum: ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"] } as const;
const scope = { environment, baseCnpj };

interface Scope { environment: string; baseCnpj: string }

interface SyncRow {
  jobId: string; feed: string; state: string; openedAt: Date; updatedAt: Date; concludedAt: Date | null;
  errorCode: string | null; remoteErrorCode: string | null; rejectionPath: string | null; rejectedSha256: string | null;
  jobState: string; jobErrorCode: string | null; nextAttemptAt: Date | null; resultBatchId: string | null;
  resultRecordCount: number | null;
  downloadHost: string | null; attempts: number;
}

interface FactRow {
  id: string; batchId: string; ordinal: number; feed: string; pa: string; metric: string; amount: Prisma.Decimal | string;
  valueSource: string | null; itemKey: string; origem: number | null; documento: number | null;
  documentKey: string | null; tipo: number | null; numeroDarf: string | null; sequencial: number | null;
  perspective: string | null; sourcePointer: string | null; versionSeq: number; originAt: Date; originSource: string;
  knownAt: Date;
}

const factSelect = {
  id: true, batchId: true, ordinal: true, feed: true, pa: true, metric: true, amount: true, valueSource: true,
  itemKey: true, origem: true, documento: true, documentKey: true, tipo: true, numeroDarf: true, sequencial: true,
  perspective: true, sourcePointer: true, versionSeq: true, originAt: true, originSource: true, knownAt: true,
} as const;

const FACT_COLUMNS = Prisma.sql`f."id"::text AS "id", f."batchId"::text AS "batchId", f."ordinal", f."feed"::text AS "feed",
  f."pa", f."metric", f."amount", f."valueSource", f."itemKey", f."origem", f."documento", f."documentKey", f."tipo",
  f."numeroDarf", f."sequencial", f."perspective", f."sourcePointer", f."versionSeq", f."originAt", f."originSource",
  f."knownAt"`;

/** Valor sempre string com 2 casas (Decimal, nunca float). */
function presentFact(row: FactRow) {
  return { ...row, amount: new Prisma.Decimal(row.amount.toString()).toFixed(2) };
}

export function registerRfbReadRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1";

  server.get<{ Querystring: Scope & { feed?: string; after?: string; limit: number } }>(`${base}/syncs`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj"],
        properties: { ...scope, feed, after: uuid, limit: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
      },
    },
  }, async (request, reply) => {
    const { environment: env, baseCnpj: root, feed: only, after, limit } = request.query;
    const feedFilter = only ? Prisma.sql`AND s."feed" = ${only}::"Feed"` : Prisma.empty;
    const scoped = Prisma.sql`j."kind" = 'SYNC_FEED' AND j."environment" = ${env} AND j."baseCnpj" = ${root}
      AND s."environment" = ${env} AND s."baseCnpj" = ${root} ${feedFilter}`;
    let keyset = Prisma.empty;
    if (after) {
      const cursor = await prisma.$queryRaw<{ id: string }[]>`
        SELECT s."id"::text AS "id" FROM "Job" AS j JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"
        WHERE j."id" = ${after}::uuid AND ${scoped}`;
      if (cursor.length === 0) return reply.code(404).send({ code: "CURSOR_NOT_FOUND" });
      keyset = Prisma.sql`AND (s."openedAt", s."id") < (
        SELECT c."openedAt", c."id" FROM "SyncRequest" AS c WHERE c."id" = ${cursor[0].id}::uuid)`;
    }
    const rows = await prisma.$queryRaw<SyncRow[]>`
      SELECT j."id"::text AS "jobId", s."feed"::text AS "feed", s."state", s."openedAt", s."updatedAt", s."concludedAt",
        s."errorCode", s."remoteErrorCode", s."rejectionPath", s."rejectedSha256", s."downloadHost", j."attempts",
        j."state" AS "jobState",
        j."errorCode" AS "jobErrorCode",
        -- RFB_TOKEN_COTA_ENCERRADA: horário em que o orçamento de tokens libera (para pedir de novo).
        CASE WHEN j."state" = 'QUEUED' THEN j."nextAttemptAt"
          WHEN s."errorCode" = 'RFB_TOKEN_COTA_ENCERRADA' THEN s."nextAttemptAt" END AS "nextAttemptAt",
        CASE WHEN j."state" = 'SUCCEEDED' AND jsonb_typeof(j."result" -> 'batchId') = 'string'
          THEN j."result" ->> 'batchId' END AS "resultBatchId",
        -- SPEC 06I: registros do lote apontado, no mesmo escopo e feed. id comparado como texto (malformado = nulo).
        CASE WHEN j."state" = 'SUCCEEDED' THEN (SELECT b."recordCount" FROM "SourceBatch" AS b
          WHERE b."environment" = ${env} AND b."baseCnpj" = ${root} AND b."origin" = 'RFB_' || s."feed"::text
            AND b."id"::text = j."result" ->> 'batchId') END AS "resultRecordCount",
        -- SPEC 02H-S4: solicitação recusada cujo bruto foi reprocessado depois (o job original continua FAILED).
        CASE WHEN j."state" = 'FAILED' THEN (SELECT b."id"::text FROM "SourceBatch" AS b WHERE b."requestId" = s."id")
          END AS "reprocessedBatchId"
      FROM "Job" AS j JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"
      WHERE ${scoped} ${keyset}
      ORDER BY s."openedAt" DESC, s."id" DESC
      LIMIT ${limit + 1}`;
    const items = rows.slice(0, limit);
    return { items, nextAfter: rows.length > limit ? items[items.length - 1].jobId : null };
  });

  server.get<{ Params: { id: string }; Querystring: Scope & { afterOrdinal: number; limit: number } }>(
    `${base}/source-batches/:id/facts`, {
      schema: {
        params: { type: "object", required: ["id"], properties: { id: uuid } },
        querystring: {
          type: "object", required: ["environment", "baseCnpj"],
          properties: {
            ...scope,
            afterOrdinal: { type: "integer", minimum: 0, maximum: 2_147_483_647, default: 0 },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
          },
        },
      },
    }, async (request, reply) => {
      const { environment: env, baseCnpj: root, afterOrdinal, limit } = request.query;
      const batch = await prisma.sourceBatch.findFirst({
        where: { id: request.params.id, environment: env, baseCnpj: root }, select: { id: true },
      });
      if (!batch) return reply.code(404).send({ code: "NOT_FOUND" });
      const rows = await prisma.rfbFactVersion.findMany({
        where: { batchId: batch.id, environment: env, baseCnpj: root, ordinal: { gt: afterOrdinal } },
        orderBy: { ordinal: "asc" }, take: limit + 1, select: factSelect,
      });
      const facts = rows.slice(0, limit).map(presentFact);
      return { facts, nextAfterOrdinal: rows.length > limit ? facts[facts.length - 1].ordinal : null };
    },
  );

  server.get<{
    Querystring: Scope & { feed: string; pa: string; after?: string; cutoff?: string; limit: number };
  }>(`${base}/rfb-facts`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "feed", "pa"],
        properties: {
          ...scope, feed, pa, after: uuid, cutoff: { type: "string", format: "date-time" },
          limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
        },
      },
    },
  }, async (request, reply) => {
    const { environment: env, baseCnpj: root, feed: only, pa: period, after, cutoff, limit } = request.query;
    const known = cutoff ? Prisma.sql`AND f."knownAt" <= ${cutoff}::timestamptz` : Prisma.empty;
    const scoped = Prisma.sql`f."environment" = ${env} AND f."baseCnpj" = ${root} AND f."feed" = ${only}::"Feed"
      AND f."pa" = ${period} ${known}`;
    let keyset = Prisma.empty;
    if (after) {
      const cursor = await prisma.$queryRaw<{ id: string }[]>`
        SELECT f."id"::text AS "id" FROM "RfbFactVersion" AS f WHERE f."id" = ${after}::uuid AND ${scoped}`;
      if (cursor.length === 0) return reply.code(404).send({ code: "CURSOR_NOT_FOUND" });
      // Todas as versões de uma chave compartilham (itemKey, metric): filtrar antes do DISTINCT ON é equivalente.
      keyset = Prisma.sql`AND (f."itemKey", f."metric") > (
        SELECT c."itemKey", c."metric" FROM "RfbFactVersion" AS c WHERE c."id" = ${cursor[0].id}::uuid)`;
    }
    const rows = await prisma.$queryRaw<(FactRow & { conflitoVersao: boolean })[]>`
      SELECT * FROM (
        SELECT DISTINCT ON (f."itemKey", f."metric") ${FACT_COLUMNS},
          -- SPEC 02H-S0: mesma janela do rfb-snapshot (02F); contentHash empatados divergentes = conflito.
          (min(f."contentHash") OVER empate <> max(f."contentHash") OVER empate) AS "conflitoVersao"
        FROM "RfbFactVersion" AS f
        WHERE ${scoped} ${keyset}
        WINDOW empate AS (PARTITION BY f."itemKey", f."metric", f."originAt")
        -- SPEC 02F (ADR 008): maior originAt vence; empate de originAt elege a menor versionSeq.
        ORDER BY f."itemKey", f."metric", f."originAt" DESC, f."versionSeq" ASC
      ) AS latest
      ORDER BY latest."itemKey", latest."metric"
      LIMIT ${limit + 1}`;
    const facts = rows.slice(0, limit).map((row) => ({ ...presentFact(row), conflitoVersao: row.conflitoVersao }));
    return { facts, nextAfter: rows.length > limit ? facts[facts.length - 1].id : null };
  });
}
