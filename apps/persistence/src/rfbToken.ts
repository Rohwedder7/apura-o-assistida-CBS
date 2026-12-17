import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "./generated/client.js";
import { JobRejection, correlationOf, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { httpStatusSchema, type Motivo, motivoSchema, recordEvent } from "./rfbEvents.js";

/**
 * SPEC 02D-1 (ADR 013, D5) · orçamento de tokens OAuth da Receita.
 *
 * O worker Python pede uma reserva antes de cada POST /token. Sob advisory lock por credencial lógica (SPEC 06F-1,
 * ADR 018 D5: a janela soma os ambientes, porque a mesma credencial serve à Produção Restrita e à Produção):
 * - reserva RESERVED com menos de 60 s (relógio do banco) = renovação em voo → 409 TOKEN_RENEWAL_IN_PROGRESS;
 * - 2 ou mais reservas (qualquer desfecho, falha conta) na última hora deslizante → 409 TOKEN_BUDGET_EXHAUSTED com
 *   nextEligibleAt = segunda mais recente + 1 h;
 * - senão grava RESERVED e devolve 201 {reservationId}.
 * O desfecho (ISSUED | FAILED) fecha a reserva. Nada aqui recebe ou guarda token, client_id ou segredo.
 */
export const TOKEN_LOCK = 727008;
export const TOKENS_PER_HOUR = 2;
const IN_FLIGHT_SECONDS = 60;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

const holder = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const reserveBody = {
  type: "object", additionalProperties: false, required: ["environment", "credentialRef", "holder"],
  properties: {
    environment: { type: "string", enum: ["homologacao", "producao"] },
    credentialRef: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" },
    holder,
  },
} as const;
const outcomeBody = {
  type: "object", additionalProperties: false, required: ["outcome", "holder"],
  properties: {
    outcome: { type: "string", enum: ["ISSUED", "FAILED"] }, holder,
    // SPEC 06G: código HTTP do POST /token, motivo e o job do pedido (o evento passa a ser do job).
    httpStatus: httpStatusSchema, motivo: motivoSchema, jobId: { type: "string", format: "uuid" },
  },
} as const;
const idParams = { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } as const;

interface ReserveIn { environment: string; credentialRef: string; holder: string }
interface OutcomeIn { outcome: "ISSUED" | "FAILED"; holder: string; httpStatus?: number; motivo?: Motivo; jobId?: string }

class BudgetRejection {
  constructor(readonly nextEligibleAt: Date) {}
}

export function registerRfbTokenRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/rfb-token/reservations";

  server.post<{ Body: ReserveIn }>(base, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(reserveBody),
    schema: { body: reserveBody },
  }, async (request: FastifyRequest<{ Body: ReserveIn }>, reply: FastifyReply) => {
    const body = request.body;
    try {
      const reservationId = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TOKEN_LOCK}::int, hashtext(${body.credentialRef}))`;
        const window = await tx.$queryRaw<{ outcome: string; reservedAt: Date; inFlight: boolean }[]>`
          SELECT "outcome", "reservedAt",
            ("outcome" = 'RESERVED' AND "reservedAt" > now() - make_interval(secs => ${IN_FLIGHT_SECONDS}::int))
              AS "inFlight"
          FROM "RfbTokenReservation"
          WHERE "credentialRef" = ${body.credentialRef} AND "reservedAt" > now() - interval '1 hour'
          ORDER BY "reservedAt" DESC`;
        if (window.some((row) => row.inFlight)) throw new JobRejection(409, "TOKEN_RENEWAL_IN_PROGRESS");
        if (window.length >= TOKENS_PER_HOUR) {
          // Fica elegível quando só a mais recente continuar dentro da janela.
          const pivot = window[TOKENS_PER_HOUR - 1].reservedAt;
          throw new BudgetRejection(new Date(pivot.getTime() + 3_600_000));
        }
        const rows = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO "RfbTokenReservation" ("id", "environment", "credentialRef", "holder", "outcome", "reservedAt")
          VALUES (gen_random_uuid(), ${body.environment}, ${body.credentialRef}, ${body.holder}, 'RESERVED', now())
          RETURNING "id"::text AS "id"`;
        return rows[0].id;
      }, TX_OPTIONS);
      return reply.code(201).send({ reservationId });
    } catch (error) {
      if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
      if (error instanceof BudgetRejection) {
        return reply.code(409).send({
          code: "TOKEN_BUDGET_EXHAUSTED", correlationId: correlationOf(request),
          nextEligibleAt: error.nextEligibleAt.toISOString(),
        });
      }
      throw error;
    }
  });

  server.post<{ Params: { id: string }; Body: OutcomeIn }>(`${base}/:id/outcome`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(outcomeBody),
    schema: { params: idParams, body: outcomeBody },
  }, async (request, reply) => {
    const correlation = correlationOf(request);
    const updated = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; outcome: string; environment: string; durationMs: number }[]>`
        UPDATE "RfbTokenReservation" SET "outcome" = ${request.body.outcome}, "resolvedAt" = now()
        WHERE "id" = ${request.params.id}::uuid AND "outcome" = 'RESERVED' AND "holder" = ${request.body.holder}
        RETURNING "id"::text AS "id", "outcome", "environment",
          LEAST(GREATEST(floor(extract(epoch from (now() - "reservedAt")) * 1000), 0), 2147483647)::int AS "durationMs"`;
      const [row] = rows;
      // SPEC 06F-3: desfecho do pedido de token (nunca o token, a referência ou o client_id).
      if (row) {
        const body = request.body;
        const common = {
          tipo: "TOKEN_DESFECHO", origem: "worker", codigo: row.outcome,
          resultado: row.outcome === "ISSUED" ? "SUCESSO" : "FALHA", correlationId: correlation,
          httpStatus: body.httpStatus ?? null, motivo: body.motivo ?? null,
        } as const;
        // SPEC 06G: com jobId de um job do mesmo ambiente, o evento é DO JOB (ambiente, versão, empresa e correlationId
        // lidos do job; duração da reserva). Sem jobId (worker antigo) ou job de outro ambiente: evento avulso.
        const owner = body.jobId === undefined ? [] : await tx.$queryRaw<{ id: string }[]>`
          SELECT "id"::text AS "id" FROM "Job" WHERE "id" = ${body.jobId}::uuid AND "environment" = ${row.environment}`;
        if (owner.length === 1) {
          await recordEvent(tx, { ...common, job: { id: owner[0].id, duracaoMs: row.durationMs } });
        } else {
          await recordEvent(tx, { ...common, ambiente: row.environment, duracaoMs: row.durationMs });
        }
      }
      return rows;
    }, TX_OPTIONS);
    if (updated.length === 1) return reply.send({ id: updated[0].id, outcome: updated[0].outcome });
    const exists = await prisma.rfbTokenReservation.findUnique({ where: { id: request.params.id }, select: { id: true } });
    return sendError(request, reply, exists ? 409 : 404, exists ? "RESERVATION_CLOSED" : "NOT_FOUND");
  });
}
