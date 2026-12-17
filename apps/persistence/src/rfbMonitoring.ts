import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { jobErrorHandler, sendError } from "./jobs.js";
import { TOKENS_PER_HOUR } from "./rfbToken.js";
import type { QuotaOptions } from "./syncs.js";

/**
 * SPEC 06F-4 · monitoramento da integração com a Receita para o FastAPI (que exige ADMIN).
 *
 * Somente leitura, numa única transação RepeatableRead (um retrato coerente, `now()` fixo), sem lock advisory e sem
 * evento. Só `homologacao` e `producao` (demo nunca). Agregados apenas: nunca credentialRef, raiz, CNPJ, empresaId,
 * jobId, atorId, ticket ou host.
 * - jobs: kind SYNC_FEED | RFB_TOKEN_TEST; QUEUED/RUNNING atuais; SUCCEEDED/FAILED por finishedAt nas últimas 24 h.
 * - tokens (global, ADR 018 D5): reservas na última hora; credencial no limite = tem a TOKENS_PER_HOUR-ésima reserva
 *   mais recente na janela; liberação = menor reservedAt dessas + 1 h (mesma regra do rfbToken.ts).
 * - aberturas por bucket (environment, credentialRef, feed), mesma regra de syncs.ts (bucketStats/nextEligible):
 *   usadas = reservas de bucketDate hoje no fuso da cota; suspensão = maior suspendedUntil futuro de qualquer data;
 *   bloqueado = usadas >= limite ou suspenso; liberação = GREATEST(próximo dia, suspensão) se cheio, senão a
 *   suspensão; o menor entre os bloqueados do ambiente.
 * - último sucesso / falha: maior id por ambiente entre os tipos do contrato (CONFIG_ALTERADA e
 *   CREDENCIAL_ALTERADA não contam).
 */
const ENVIRONMENTS = ["homologacao", "producao"] as const;
type Environment = typeof ENVIRONMENTS[number];
const JOB_KINDS = ["SYNC_FEED", "RFB_TOKEN_TEST"];
const HISTORY_KINDS = ["RFB_BACKFILL", "RFB_REPROCESS"];
const SUCCESS_TYPES = ["TOKEN_DESFECHO", "TESTE_CONCLUIDO", "CONSULTA_INGERIDA"];
const FAILURE_TYPES = [...SUCCESS_TYPES, "CONSULTA_ESTADO", "JOB_FALHOU"];
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

interface JobRow { environment: string; naFila: number; emExecucao: number; concluidos24h: number; falhas24h: number }
interface OpeningRow { environment: string; usadasHoje: number; cotasBloqueadas: number; proximaLiberacaoEm: Date | null }
interface EventRow { ambiente: string; ocorridoEm: Date; tipo: string; codigo: string; correlationId: string }
interface Occurrence { ocorridoEm: Date; tipo: string; codigo: string; correlationId: string }

/** Sem parâmetros: qualquer chave na query é recusada antes da validação (o ajv apenas removeria). */
async function noQuery(request: FastifyRequest, reply: FastifyReply) {
  const query = request.query;
  if (typeof query === "object" && query !== null && Object.keys(query).length > 0) {
    return sendError(request, reply, 400, "INVALID");
  }
}

function lastByEnvironment(rows: EventRow[]): Record<Environment, Occurrence | null> {
  const result: Record<Environment, Occurrence | null> = { homologacao: null, producao: null };
  for (const row of rows) {
    if (row.ambiente === "homologacao" || row.ambiente === "producao") {
      result[row.ambiente] = { ocorridoEm: row.ocorridoEm, tipo: row.tipo, codigo: row.codigo, correlationId: row.correlationId };
    }
  }
  return result;
}

const lastEvent = (resultado: "SUCESSO" | "FALHA", types: string[]) => Prisma.sql`
  SELECT e."ambiente", e."ocorridoEm", e."tipo", e."codigo", e."correlationId"
  FROM (VALUES ('homologacao'), ('producao')) AS a("ambiente")
  CROSS JOIN LATERAL (
    SELECT ev."ambiente", ev."ocorridoEm", ev."tipo", ev."codigo", ev."correlationId" FROM "RfbEvent" AS ev
    WHERE ev."ambiente" = a."ambiente" AND ev."resultado" = ${resultado} AND ev."tipo" IN (${Prisma.join(types)})
      -- SPEC 02H-S4: evento de job de backfill/reprocessamento não é consulta nem teste.
      AND NOT EXISTS (SELECT 1 FROM "Job" AS j WHERE j."id" = ev."jobId"
        AND j."kind" IN (${Prisma.join(HISTORY_KINDS)}))
    ORDER BY ev."id" DESC LIMIT 1
  ) AS e`;

export function registerRfbMonitoringRoutes(server: FastifyInstance, prisma: PrismaClient, quota: QuotaOptions): void {
  const { timezone: tz, dailyLimit } = quota;
  const environments = Prisma.join([...ENVIRONMENTS]);

  server.get("/internal/v1/rfb-monitoring", { errorHandler: jobErrorHandler, preValidation: noQuery }, async (_request, reply) => {
    const snapshot = await prisma.$transaction(async (tx) => {
      const [{ geradoEm }] = await tx.$queryRaw<{ geradoEm: Date }[]>`SELECT now() AS "geradoEm"`;
      const jobs = await tx.$queryRaw<JobRow[]>`
        SELECT "environment",
          count(*) FILTER (WHERE "state" = 'QUEUED')::int AS "naFila",
          count(*) FILTER (WHERE "state" = 'RUNNING')::int AS "emExecucao",
          count(*) FILTER (WHERE "state" = 'SUCCEEDED' AND "finishedAt" > now() - interval '24 hours')::int AS "concluidos24h",
          count(*) FILTER (WHERE "state" = 'FAILED' AND "finishedAt" > now() - interval '24 hours')::int AS "falhas24h"
        FROM "Job"
        WHERE "kind" IN (${Prisma.join(JOB_KINDS)}) AND "environment" IN (${environments})
        GROUP BY "environment"`;
      const [tokens] = await tx.$queryRaw<{ reservasUltimaHora: number; credenciaisNoLimite: number; proximaLiberacaoEm: Date | null }[]>`
        WITH w AS (
          SELECT "reservedAt", row_number() OVER (PARTITION BY "credentialRef" ORDER BY "reservedAt" DESC) AS rn
          FROM "RfbTokenReservation" WHERE "reservedAt" > now() - interval '1 hour'
        )
        SELECT (SELECT count(*) FROM w)::int AS "reservasUltimaHora",
          count(*)::int AS "credenciaisNoLimite",
          min("reservedAt") + interval '1 hour' AS "proximaLiberacaoEm"
        FROM w WHERE rn = ${TOKENS_PER_HOUR}::int`;
      const openings = await tx.$queryRaw<OpeningRow[]>`
        WITH b AS (
          SELECT "environment",
            count(*) FILTER (WHERE "bucketDate" = (now() AT TIME ZONE ${tz})::date) AS used,
            max("suspendedUntil") FILTER (WHERE "suspendedUntil" > now()) AS suspended
          FROM "QuotaReservation"
          WHERE "environment" IN (${environments})
            AND ("bucketDate" = (now() AT TIME ZONE ${tz})::date OR "suspendedUntil" > now())
          GROUP BY "environment", "credentialRef", "feed"
        ), d AS (
          SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) + interval '1 day') AT TIME ZONE ${tz}) AS "nextDay"
        )
        SELECT b."environment",
          COALESCE(sum(b.used), 0)::int AS "usadasHoje",
          count(*) FILTER (WHERE b.used >= ${dailyLimit}::int OR b.suspended IS NOT NULL)::int AS "cotasBloqueadas",
          min(CASE WHEN b.used >= ${dailyLimit}::int THEN GREATEST(d."nextDay", b.suspended) ELSE b.suspended END)
            AS "proximaLiberacaoEm"
        FROM b CROSS JOIN d
        GROUP BY b."environment"`;
      const successes = await tx.$queryRaw<EventRow[]>(lastEvent("SUCESSO", SUCCESS_TYPES));
      const failures = await tx.$queryRaw<EventRow[]>(lastEvent("FALHA", FAILURE_TYPES));
      return { geradoEm, jobs, tokens, openings, successes, failures };
    }, TX_OPTIONS);

    const success = lastByEnvironment(snapshot.successes);
    const failure = lastByEnvironment(snapshot.failures);
    const ambientes = Object.fromEntries(ENVIRONMENTS.map((environment) => {
      const job = snapshot.jobs.find((row) => row.environment === environment);
      const opening = snapshot.openings.find((row) => row.environment === environment);
      return [environment, {
        jobs: {
          naFila: job?.naFila ?? 0, emExecucao: job?.emExecucao ?? 0,
          concluidos24h: job?.concluidos24h ?? 0, falhas24h: job?.falhas24h ?? 0,
        },
        aberturas: {
          limiteDiario: dailyLimit, usadasHoje: opening?.usadasHoje ?? 0,
          cotasBloqueadas: opening?.cotasBloqueadas ?? 0, proximaLiberacaoEm: opening?.proximaLiberacaoEm ?? null,
        },
        ultimoSucesso: success[environment],
        ultimaFalha: failure[environment],
      }];
    }));
    return reply.send({
      geradoEm: snapshot.geradoEm,
      ambientes,
      tokens: {
        limitePorHora: TOKENS_PER_HOUR,
        reservasUltimaHora: snapshot.tokens.reservasUltimaHora,
        credenciaisNoLimite: snapshot.tokens.credenciaisNoLimite,
        proximaLiberacaoEm: snapshot.tokens.proximaLiberacaoEm,
      },
    });
  });
}
