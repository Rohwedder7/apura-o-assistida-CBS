import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { jobErrorHandler, sendError } from "./jobs.js";

/**
 * SPEC 05L-F2b · estado atual dos quatro feeds da Receita num escopo (ambiente, raiz). Somente leitura, sem corte.
 *
 * Separa as três etapas: CONSULTA (última solicitação SyncRequest: estado, instante e código de erro estável), INGESTÃO
 * (último lote gravado: versão, geradoEm, captura e registros) e HISTÓRICO (lotes sem RfbArquivo e desvios de schema).
 * A cobertura é a declaração vigente (validTo nulo). Sempre os quatro feeds, mesmo sem nada (null e zeros).
 * Nunca devolve tíquete, NI, sha256, rawRef, host ou URL.
 */

const FEEDS = ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"] as const;
const scopeQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"],
  properties: {
    environment: { type: "string", enum: ["demo", "homologacao", "producao"] },
    baseCnpj: { type: "string", pattern: "^[0-9A-Z]{8}$" },
  },
} as const;

/** Query sem chave desconhecida (o removeAdditional do ajv a descartaria em silêncio). */
async function strictQuery(request: FastifyRequest, reply: FastifyReply) {
  const keys = Object.keys((request.query ?? {}) as Record<string, unknown>);
  if (!keys.every((key) => Object.hasOwn(scopeQuery.properties, key))) return sendError(request, reply, 400, "INVALID");
}

const utc = (expr: string) => Prisma.raw(`to_char(${expr} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);

export function registerRfbFeedStatusRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.get<{ Querystring: { environment: string; baseCnpj: string } }>("/internal/v1/rfb-history/feeds", {
    errorHandler: jobErrorHandler, preValidation: strictQuery, schema: { querystring: scopeQuery },
  }, async (request) => {
    const { environment: env, baseCnpj: root } = request.query;
    const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT f."feed",
        cov."state" AS "covState", cov."reasons" AS "covReasons",
        req."state" AS "reqState", ${utc(`req."updatedAt"`)} AS "reqAt", req."errorCode" AS "reqError",
        lot."version" AS "lotVersion", ${utc(`lot."generatedAt"`)} AS "lotGenerated", ${utc(`lot."capturedAt"`)} AS "lotCaptured",
        lot."recordCount" AS "lotRecords",
        (SELECT count(*)::int FROM "SourceBatch" AS b WHERE b."environment" = ${env} AND b."baseCnpj" = ${root}
          AND b."origin" = 'RFB_' || f."feed") AS "lotes",
        (SELECT count(*)::int FROM "SourceBatch" AS b WHERE b."environment" = ${env} AND b."baseCnpj" = ${root}
          AND b."origin" = 'RFB_' || f."feed" AND b."schemaVersion" LIKE 'rfb-%'
          AND NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id")) AS "semHistorico",
        (SELECT count(*)::int FROM "RfbSchemaDrift" AS d WHERE d."environment" = ${env} AND d."baseCnpj" = ${root}
          AND d."feed"::text = f."feed") AS "desvios"
      FROM unnest(${[...FEEDS]}::text[]) AS f("feed")
      LEFT JOIN LATERAL (
        SELECT c."state", c."reasons" FROM "FeedCoverage" AS c
        WHERE c."environment" = ${env} AND c."baseCnpj" = ${root} AND c."side" = 'RFB' AND c."feed"::text = f."feed"
          AND c."validTo" IS NULL
        ORDER BY c."seq" DESC LIMIT 1
      ) AS cov ON true
      LEFT JOIN LATERAL (
        SELECT s."state", s."updatedAt", s."errorCode" FROM "SyncRequest" AS s
        WHERE s."environment" = ${env} AND s."baseCnpj" = ${root} AND s."feed"::text = f."feed"
        ORDER BY s."openedAt" DESC, s."id" DESC LIMIT 1
      ) AS req ON true
      LEFT JOIN LATERAL (
        SELECT b."version", b."generatedAt", b."capturedAt", b."recordCount" FROM "SourceBatch" AS b
        WHERE b."environment" = ${env} AND b."baseCnpj" = ${root} AND b."origin" = 'RFB_' || f."feed"
        ORDER BY b."version" DESC LIMIT 1
      ) AS lot ON true`;
    const byFeed = new Map(rows.map((row) => [row.feed as string, row]));
    return {
      feeds: FEEDS.map((feed) => {
        const row = byFeed.get(feed)!;
        return {
          feed,
          cobertura: row.covState === null ? null : { state: row.covState, reasons: row.covReasons },
          consulta: row.reqState === null ? null : { state: row.reqState, updatedAt: row.reqAt, errorCode: row.reqError ?? null },
          ingestao: row.lotVersion === null ? null : {
            version: row.lotVersion, generatedAt: row.lotGenerated, capturedAt: row.lotCaptured, recordCount: row.lotRecords,
          },
          lotes: row.lotes, semHistorico: row.semHistorico, desvios: row.desvios,
        };
      }),
    };
  });
}
