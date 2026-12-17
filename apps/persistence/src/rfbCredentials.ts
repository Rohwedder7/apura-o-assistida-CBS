import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { JobRejection, correlationOf, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { recordEvent } from "./rfbEvents.js";

/**
 * SPEC 06D (ADR 016) · referência da credencial da Receita. O segredo e o client_id completo ficam no cofre (OpenBao)
 * e nunca passam por aqui: só a referência derivada (rfb- + 32 hex), os quatro últimos caracteres do client_id e o
 * estado. Gravação em três passos coordenados pelo FastAPI: reservar (GRAVANDO) → escrever no cofre → ativar.
 * Ativar revoga a ATIVA anterior da mesma empresa e ambiente na mesma transação (índice único parcial).
 * A resposta de ativar e revogar diz quais referências ficaram órfãs (nenhuma linha ATIVA ou GRAVANDO as usa, em
 * nenhum ambiente): só essas podem ser destruídas no cofre.
 *
 * SPEC 06F-2 (ADR 018): uma credencial por empresa e ambiente real (homologacao = QAS, producao = PRD). A mesma
 * referência pode estar ATIVA nos dois; revogar um lado não a torna órfã. `GET /usable` diz ao worker se a referência
 * do job ainda está ATIVA no ambiente do job (consultado antes de qualquer uso de token, mesmo em cache).
 */
export const CREDENTIAL_LOCK = 727010;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const uuid = { type: "string", format: "uuid" } as const;
const environment = { type: "string", enum: ["homologacao", "producao"] } as const;
const credentialRef = { type: "string", pattern: "^rfb-[0-9a-f]{32}$" } as const;

const reserveBody = {
  type: "object", additionalProperties: false,
  required: ["companyId", "environment", "credentialRef", "clientIdLast4", "createdByUserId"],
  properties: {
    companyId: uuid, environment, credentialRef, createdByUserId: uuid,
    clientIdLast4: { type: "string", minLength: 1, maxLength: 4, pattern: "^[!-~]{1,4}$" },
  },
} as const;
const scopeBody = {
  type: "object", additionalProperties: false, required: ["companyId", "environment"],
  // SPEC 06F-3: actorUserId (ADMIN, do servidor) só vai ao evento.
  properties: { companyId: uuid, environment, actorUserId: uuid },
} as const;
const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const activeQuery = {
  type: "object", required: ["companyId", "environment"], properties: { companyId: uuid, environment },
} as const;
const usableQuery = {
  type: "object", required: ["environment", "credentialRef"], properties: { environment, credentialRef },
} as const;

interface ReserveIn {
  companyId: string; environment: string; credentialRef: string; clientIdLast4: string; createdByUserId: string;
}
interface ScopeIn { companyId: string; environment: string; actorUserId?: string }
interface CredentialRow {
  id: string; companyId: string; environment: string; credentialRef: string; clientIdLast4: string; state: string;
  createdAt: Date; revokedAt: Date | null;
}

/** SPEC 06F-3: evento CREDENCIAL_ALTERADA na transação da mudança (nunca a referência nem o client_id). */
function credentialEvent(tx: Tx, correlationId: string, row: { companyId: string; environment: string },
  codigo: "ATIVADA" | "GRAVACAO_DESCARTADA" | "REVOGADA", atorId: string | null) {
  return recordEvent(tx, {
    tipo: "CREDENCIAL_ALTERADA", origem: "api", codigo, resultado: codigo === "GRAVACAO_DESCARTADA" ? "FALHA" : "SUCESSO",
    correlationId, ambiente: row.environment, empresaId: row.companyId, atorId,
  });
}

// Lista fixa de colunas; Prisma.raw só recebe texto constante.
const COLUMNS = Prisma.raw(`"id"::text AS "id", "companyId"::text AS "companyId", "environment", "credentialRef",
  "clientIdLast4", "state", "createdAt", "revokedAt"`);

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function lockCompany(tx: Tx, companyId: string, env: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CREDENTIAL_LOCK}::int, hashtext(${companyId} || '|' || ${env}))`;
}

/** Referências (entre as informadas) que nenhuma linha ATIVA ou GRAVANDO usa mais. */
async function orphans(tx: Tx, refs: string[]): Promise<string[]> {
  if (refs.length === 0) return [];
  const used = await tx.$queryRaw<{ credentialRef: string }[]>`
    SELECT DISTINCT "credentialRef" FROM "RfbCredential"
    WHERE "credentialRef" = ANY(string_to_array(${refs.join(",")}, ',')) AND "state" IN ('ATIVA', 'GRAVANDO')`;
  const live = new Set(used.map((row) => row.credentialRef));
  return [...new Set(refs)].filter((ref) => !live.has(ref)).sort();
}

export function registerRfbCredentialRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/rfb-credentials";

  const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
    async (request: R, reply: FastifyReply) => {
      try {
        return await work(request, reply);
      } catch (error) {
        if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
        throw error;
      }
    };

  // ---- Reservar: linha GRAVANDO antes de escrever no cofre. ----
  server.post<{ Body: ReserveIn }>(`${base}/reservations`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(reserveBody),
    schema: { body: reserveBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    const rows = await prisma.$transaction(async (tx) => {
      const company = await tx.company.findUnique({ where: { id: body.companyId }, select: { id: true } });
      if (!company) throw new JobRejection(404, "COMPANY_NOT_FOUND");
      const user = await tx.user.findUnique({ where: { id: body.createdByUserId }, select: { id: true } });
      if (!user) throw new JobRejection(404, "USER_NOT_FOUND");
      return tx.$queryRaw<CredentialRow[]>`
        INSERT INTO "RfbCredential" ("id", "companyId", "environment", "credentialRef", "clientIdLast4", "state",
          "createdByUserId", "createdAt")
        VALUES (gen_random_uuid(), ${body.companyId}::uuid, ${body.environment}, ${body.credentialRef},
          ${body.clientIdLast4}, 'GRAVANDO', ${body.createdByUserId}::uuid, now())
        RETURNING ${COLUMNS}`;
    }, TX_OPTIONS);
    return reply.code(201).send(rows[0]);
  }));

  // ---- Ativar: GRAVANDO → ATIVA, revogando a ATIVA anterior da empresa na mesma transação. ----
  server.post<{ Params: { id: string } }>(`${base}/:id/activate`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams },
  }, guarded(async (request, reply) => {
    const result = await prisma.$transaction(async (tx) => {
      const [target] = await tx.$queryRaw<CredentialRow[]>`
        SELECT ${COLUMNS} FROM "RfbCredential" WHERE "id" = ${request.params.id}::uuid`;
      if (!target) throw new JobRejection(404, "NOT_FOUND");
      await lockCompany(tx, target.companyId, target.environment);
      const [current] = await tx.$queryRaw<CredentialRow[]>`
        SELECT ${COLUMNS} FROM "RfbCredential" WHERE "id" = ${request.params.id}::uuid FOR UPDATE`;
      if (current.state !== "GRAVANDO") throw new JobRejection(409, "CREDENTIAL_NOT_PENDING");
      const revoked = await tx.$queryRaw<{ credentialRef: string }[]>`
        UPDATE "RfbCredential" SET "state" = 'REVOGADA', "revokedAt" = now()
        WHERE "companyId" = ${current.companyId}::uuid AND "environment" = ${current.environment} AND "state" = 'ATIVA'
        RETURNING "credentialRef"`;
      const [active] = await tx.$queryRaw<(CredentialRow & { createdByUserId: string })[]>`
        UPDATE "RfbCredential" SET "state" = 'ATIVA' WHERE "id" = ${current.id}::uuid
        RETURNING ${COLUMNS}, "createdByUserId"::text AS "createdByUserId"`;
      const { createdByUserId, ...credential } = active;
      await credentialEvent(tx, correlationOf(request), credential, "ATIVADA", createdByUserId);
      return { credential, orphanRefs: await orphans(tx, revoked.map((row) => row.credentialRef)) };
    }, TX_OPTIONS);
    return reply.send(result);
  }));

  // ---- Descartar: a escrita no cofre falhou; GRAVANDO → REVOGADA. ----
  server.post<{ Params: { id: string } }>(`${base}/:id/discard`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams },
  }, guarded(async (request, reply) => {
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ credentialRef: string; companyId: string; environment: string;
        createdByUserId: string }[]>`
        UPDATE "RfbCredential" SET "state" = 'REVOGADA', "revokedAt" = now()
        WHERE "id" = ${request.params.id}::uuid AND "state" = 'GRAVANDO'
        RETURNING "credentialRef", "companyId"::text AS "companyId", "environment",
          "createdByUserId"::text AS "createdByUserId"`;
      if (rows.length === 0) throw new JobRejection(409, "CREDENTIAL_NOT_PENDING");
      await credentialEvent(tx, correlationOf(request), rows[0], "GRAVACAO_DESCARTADA", rows[0].createdByUserId);
      return { orphanRefs: await orphans(tx, rows.map((row) => row.credentialRef)) };
    }, TX_OPTIONS);
    return reply.send(result);
  }));

  // ---- Consultar a ATIVA da empresa (null quando não há). ----
  server.get<{ Querystring: ScopeIn }>(`${base}/active`, {
    errorHandler: jobErrorHandler,
    schema: { querystring: activeQuery },
  }, guarded(async (request, reply) => {
    const { companyId, environment: env } = request.query;
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } });
    if (!company) throw new JobRejection(404, "COMPANY_NOT_FOUND");
    const rows = await prisma.$queryRaw<CredentialRow[]>`
      SELECT ${COLUMNS} FROM "RfbCredential"
      WHERE "companyId" = ${companyId}::uuid AND "environment" = ${env} AND "state" = 'ATIVA'`;
    return reply.send({ credential: rows[0] ?? null });
  }));

  // ---- SPEC 06F-2: a referência está ATIVA neste ambiente (de qualquer empresa)? O worker pergunta antes do token. ----
  server.get<{ Querystring: { environment: string; credentialRef: string } }>(`${base}/usable`, {
    errorHandler: jobErrorHandler,
    schema: { querystring: usableQuery },
  }, guarded(async (request, reply) => {
    const { environment: env, credentialRef: ref } = request.query;
    const rows = await prisma.$queryRaw<{ usable: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM "RfbCredential"
        WHERE "environment" = ${env} AND "credentialRef" = ${ref} AND "state" = 'ATIVA') AS "usable"`;
    return reply.send({ usable: rows[0]?.usable === true });
  }));

  // ---- Revogar a ATIVA da empresa. ----
  server.post<{ Body: ScopeIn }>(`${base}/revoke`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(scopeBody),
    schema: { body: scopeBody },
  }, guarded(async (request, reply) => {
    const { companyId, environment: env } = request.body;
    const result = await prisma.$transaction(async (tx) => {
      await lockCompany(tx, companyId, env);
      const rows = await tx.$queryRaw<{ credentialRef: string }[]>`
        UPDATE "RfbCredential" SET "state" = 'REVOGADA', "revokedAt" = now()
        WHERE "companyId" = ${companyId}::uuid AND "environment" = ${env} AND "state" = 'ATIVA'
        RETURNING "credentialRef"`;
      if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
      await credentialEvent(tx, correlationOf(request), { companyId, environment: env }, "REVOGADA",
        request.body.actorUserId ?? null);
      return { orphanRefs: await orphans(tx, rows.map((row) => row.credentialRef)) };
    }, TX_OPTIONS);
    return reply.send(result);
  }));
}
