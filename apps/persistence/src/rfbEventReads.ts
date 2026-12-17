import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { JobRejection, jobErrorHandler, sendError } from "./jobs.js";
import { CORRELATION, EVENT_ENVIRONMENTS, EVENT_RESULTS, EVENT_TYPES, MAX_INT } from "./rfbEvents.js";

/**
 * SPEC 06F-3 · leitura dos eventos da Receita para o FastAPI (que exige ADMIN). Decrescente por id; `before` é
 * exclusivo; `next` = id do último item quando há mais. Nunca escreve (e por isso nunca gera evento).
 * SPEC 06G: as colunas `httpStatus` e `motivo` saem nas duas leituras; `GET /internal/v1/rfb-audit/:jobId` devolve a
 * trilha de UMA consulta (job SYNC_FEED real da raiz informada), em ordem crescente de id, até AUDIT_LIMIT eventos.
 */
const AUDIT_LIMIT = 200;
// Texto fixo (Prisma.raw só recebe constante).
const EVENT_COLUMNS = Prisma.raw(`"id", "ocorridoEm", "correlationId", "origem", "tipo", "ambiente", "versaoConfig",
  "jobId"::text AS "jobId", "empresaId"::text AS "empresaId", "atorId"::text AS "atorId", "codigo", "resultado",
  "duracaoMs", "httpStatus"::int AS "httpStatus", "motivo"`);

const eventsQuery = {
  type: "object", additionalProperties: false,
  properties: {
    environment: { type: "string", enum: EVENT_ENVIRONMENTS },
    tipo: { type: "string", enum: EVENT_TYPES },
    resultado: { type: "string", enum: EVENT_RESULTS },
    jobId: { type: "string", format: "uuid" },
    correlationId: { type: "string", pattern: CORRELATION.source },
    empresaId: { type: "string", format: "uuid" },
    before: { type: "integer", minimum: 1, maximum: MAX_INT },
    limit: { type: "integer", minimum: 1, maximum: 50 },
  },
} as const;

const auditParams = {
  type: "object", required: ["jobId"], properties: { jobId: { type: "string", format: "uuid" } },
} as const;
const auditQuery = {
  type: "object", additionalProperties: false, required: ["baseCnpj"],
  properties: { baseCnpj: { type: "string", pattern: "^[0-9A-Z]{8}$" } },
} as const;

interface EventsQuery {
  environment?: string; tipo?: string; resultado?: string; jobId?: string; correlationId?: string; empresaId?: string;
  before?: number; limit?: number;
}
interface AuditHead {
  jobId: string; environment: string; feed: string; state: string; attempts: number; correlationId: string | null;
  openedAt: Date | null;
}

export function registerRfbEventRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.get<{ Querystring: EventsQuery }>("/internal/v1/rfb-events", {
    errorHandler: jobErrorHandler,
    schema: { querystring: eventsQuery },
  }, async (request, reply) => {
    const q = request.query;
    const limit = q.limit ?? 20;
    const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT "id", "ocorridoEm", "correlationId", "origem", "tipo", "ambiente", "versaoConfig",
        "jobId"::text AS "jobId", "empresaId"::text AS "empresaId", "atorId"::text AS "atorId", "codigo", "resultado",
        "duracaoMs", "httpStatus"::int AS "httpStatus", "motivo"
      FROM "RfbEvent"
      WHERE (${q.environment ?? null}::text IS NULL OR "ambiente" = ${q.environment ?? null}::text)
        AND (${q.tipo ?? null}::text IS NULL OR "tipo" = ${q.tipo ?? null}::text)
        AND (${q.resultado ?? null}::text IS NULL OR "resultado" = ${q.resultado ?? null}::text)
        AND (${q.jobId ?? null}::uuid IS NULL OR "jobId" = ${q.jobId ?? null}::uuid)
        AND (${q.correlationId ?? null}::text IS NULL OR "correlationId" = ${q.correlationId ?? null}::text)
        AND (${q.empresaId ?? null}::uuid IS NULL OR "empresaId" = ${q.empresaId ?? null}::uuid)
        AND (${q.before ?? null}::int IS NULL OR "id" < ${q.before ?? null}::int)
      ORDER BY "id" DESC LIMIT ${limit + 1}::int`;
    const items = rows.slice(0, limit);
    return reply.send({ items, next: rows.length > limit ? items[items.length - 1].id : null });
  });

  // SPEC 06G · trilha de auditoria de uma consulta. Só leitura. Escopo: job SYNC_FEED de ambiente real cuja raiz é a
  // informada (a API passa a raiz da empresa); qualquer outro caso = 404 NOT_FOUND (sem dizer se o job existe).
  // Eventos do job (associacao CONSULTA) e, para TOKEN_DESFECHO legado sem jobId, os de mesmo correlationId e ambiente
  // quando exatamente um job tem esse correlationId nesse ambiente (associacao PROTOCOLO).
  server.get<{ Params: { jobId: string }; Querystring: { baseCnpj: string } }>("/internal/v1/rfb-audit/:jobId", {
    errorHandler: jobErrorHandler,
    schema: { params: auditParams, querystring: auditQuery },
  }, async (request, reply) => {
    try {
      const { jobId } = request.params;
      const heads = await prisma.$queryRaw<AuditHead[]>`
        SELECT j."id"::text AS "jobId", j."environment", s."feed"::text AS "feed", s."state", j."attempts",
          j."correlationId", s."openedAt"
        FROM "Job" AS j JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"
        WHERE j."id" = ${jobId}::uuid AND j."kind" = 'SYNC_FEED' AND j."environment" IN ('homologacao', 'producao')
          AND j."baseCnpj" = ${request.query.baseCnpj}`;
      if (heads.length !== 1) throw new JobRejection(404, "NOT_FOUND");
      const [head] = heads;
      const correlation = head.correlationId;
      const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT ${EVENT_COLUMNS}, 'CONSULTA' AS "associacao" FROM "RfbEvent" WHERE "jobId" = ${jobId}::uuid
        UNION ALL
        SELECT ${EVENT_COLUMNS}, 'PROTOCOLO' AS "associacao" FROM "RfbEvent" AS e
        WHERE e."jobId" IS NULL AND e."tipo" = 'TOKEN_DESFECHO' AND e."correlationId" = ${correlation}::text
          AND e."ambiente" = ${head.environment}::text
          AND (SELECT count(*) FROM "Job" AS other
            WHERE other."correlationId" = ${correlation}::text AND other."environment" = ${head.environment}::text) = 1
        ORDER BY "id" ASC LIMIT ${AUDIT_LIMIT + 1}::int`;
      return reply.send({
        job: {
          id: head.jobId, environment: head.environment, feed: head.feed, state: head.state, attempts: head.attempts,
          correlationId: head.correlationId, openedAt: head.openedAt,
        },
        items: rows.slice(0, AUDIT_LIMIT), truncated: rows.length > AUDIT_LIMIT,
      });
    } catch (error) {
      if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
      throw error;
    }
  });
}
