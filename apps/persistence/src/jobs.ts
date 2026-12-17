import { randomUUID } from "node:crypto";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { CanonicalError, canonicalJson, jobPayloadHash } from "./canonical.js";
import { strictShape } from "./batches.js";
import { VERSION, WORKER_ID } from "./lease.js";
import { logEvent } from "./log.js";
import { assertCurrentConfig } from "./rfbConfig.js";
import { eventChanged, httpOf, httpStatusSchema, type Motivo, motivoSchema, recordEvent } from "./rfbEvents.js";

/**
 * Fila durável de jobs (SPEC 01B, ADR 005). O serviço TypeScript é dono da tabela, do SQL de claim, do relógio
 * (now() do banco) e do hash canônico. Erros saem como {code, correlationId}; o banco guarda só errorCode.
 */
const MAX_JSON_BYTES = 64 * 1024;
const JSON_ROUTE_BODY_LIMIT = 96 * 1024;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const CORRELATION = /^[A-Za-z0-9._:-]{1,64}$/;
const CAUSE = /^[A-Z0-9_]{1,32}$/;
const EVENT_CODE = /^[A-Z0-9_]{1,64}$/;

// SPEC 06D/06E: RFB_TOKEN_TEST é o teste de conexão (um pedido de token), só em ambiente real e com uma única tentativa.
// SPEC 02H-S3/S4: RFB_BACKFILL e RFB_REPROCESS só nascem pelas rotas /internal/v1/rfb-history (historicoJobs.ts); o
// POST genérico recusa (400 INVALID). O claim aceita todos.
const KINDS = ["SYNC_FEED", "SAP_IMPORT", "RECONCILIATION", "RFB_TOKEN_TEST", "RFB_BACKFILL", "RFB_REPROCESS"] as const;
const ENQUEUE_KINDS = ["SYNC_FEED", "SAP_IMPORT", "RECONCILIATION", "RFB_TOKEN_TEST"] as const;
const SINGLE_ATTEMPT_KINDS: ReadonlySet<string> = new Set(["RFB_TOKEN_TEST"]);
// SPEC 06F-3: só os jobs da Receita geram evento (JOB_ADIADO/JOB_FALHOU); SAP e conciliação não.
const RFB_KINDS: ReadonlySet<string> = new Set(["SYNC_FEED", "RFB_TOKEN_TEST"]);
const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const kind = { type: "string", enum: KINDS } as const;
const enqueueKind = { type: "string", enum: ENQUEUE_KINDS } as const;
const jsonObject = { type: "object" } as const;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const leaseSeconds = { type: "integer", minimum: 1, maximum: 900 } as const;
const correlationId = { type: "string", pattern: CORRELATION.source } as const;
const errorCode = { type: "string", pattern: "^[A-Z0-9_]{1,64}$" } as const;
const step = { type: "string", pattern: "^[A-Z0-9_]{1,32}$" } as const;
/** SPEC 06F: versão de RfbConfigVersion (int4 positivo). Igual a rfbConfig.ts (sem import no topo: ciclo de módulos). */
const configVersion = { type: "integer", minimum: 1, maximum: 2_147_483_647 } as const;

const enqueueBody = {
  type: "object", additionalProperties: false,
  required: ["kind", "environment", "baseCnpj", "idempotencyKey", "payload"],
  properties: {
    kind: enqueueKind, environment, baseCnpj,
    // ASCII visível, sem espaço: a chave pode aparecer em diagnóstico sem risco de quebra de linha.
    idempotencyKey: { type: "string", pattern: "^[!-~]{1,128}$" },
    // Objeto livre: sem additionalProperties:false o removeAdditional do Fastify não toca o conteúdo.
    payload: jsonObject,
    syncRequestId: uuid, correlationId,
    // SPEC 06F-1: versão vigente da configuração da Receita; fora do payloadHash. Ausente = sem conferência (nulo = 1).
    configVersion,
    // SPEC 06F-3: ADMIN que pediu (sempre do servidor, nunca do navegador); só vai ao evento, fora do payloadHash.
    actorUserId: uuid,
  },
} as const;

const claimBody = {
  type: "object", additionalProperties: false, required: ["workerId", "kinds"],
  properties: {
    workerId: WORKER_ID,
    kinds: { type: "array", minItems: 1, maxItems: KINDS.length, uniqueItems: true, items: kind },
    leaseSeconds, environment, baseCnpj,
  },
} as const;

const leaseFields = { leaseOwner: WORKER_ID, version: VERSION };
const leaseRequired = ["leaseOwner", "version"] as const;
const heartbeatBody = {
  type: "object", additionalProperties: false, required: leaseRequired, properties: { ...leaseFields, leaseSeconds },
} as const;
const checkpointBody = {
  type: "object", additionalProperties: false, required: [...leaseRequired, "step"],
  properties: { ...leaseFields, step, checkpoint: jsonObject, stagingSha256: sha256 },
} as const;
const completeBody = {
  type: "object", additionalProperties: false, required: leaseRequired, properties: { ...leaseFields, result: jsonObject },
} as const;
const failBody = {
  type: "object", additionalProperties: false, required: [...leaseRequired, "errorCode", "retryable"],
  // SPEC 06G: código HTTP da última resposta e motivo; só vão ao evento (JOB_ADIADO/JOB_FALHOU), nunca ao job.
  // adiarAte: só SYNC_FEED retentável (espera do orçamento de token); não conta falha nem tentativa.
  properties: {
    ...leaseFields, errorCode, retryable: { type: "boolean" }, httpStatus: httpStatusSchema, motivo: motivoSchema,
    adiarAte: { type: "string", format: "date-time" },
  },
} as const;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = { type: "object", required: ["environment", "baseCnpj"], properties: { environment, baseCnpj } } as const;

type Kind = typeof KINDS[number];
type JsonRecord = Record<string, unknown>;
interface EnqueueIn {
  kind: Kind; environment: string; baseCnpj: string; idempotencyKey: string; payload: JsonRecord;
  syncRequestId?: string; correlationId?: string; configVersion?: number; actorUserId?: string;
}
interface ClaimIn { workerId: string; kinds: Kind[]; leaseSeconds?: number; environment?: string; baseCnpj?: string }
interface LeaseIn { leaseOwner: string; version: number }
interface HeartbeatIn extends LeaseIn { leaseSeconds?: number }
interface CheckpointIn extends LeaseIn { step: string; checkpoint?: JsonRecord; stagingSha256?: string }
interface CompleteIn extends LeaseIn { result?: JsonRecord }
interface FailIn extends LeaseIn {
  errorCode: string; retryable: boolean; httpStatus?: number; motivo?: Motivo; adiarAte?: string;
}

interface JobRow {
  id: string; kind: string; environment: string; baseCnpj: string; idempotencyKey: string; payloadHash: string;
  state: string; version: number; attempts: number; maxAttempts: number; nextAttemptAt: Date;
  leaseOwner: string | null; leaseUntil: Date | null; step: string | null; stagingSha256: string | null;
  result: unknown; errorCode: string | null; retryable: boolean | null; finishedAt: Date | null;
  correlationId: string | null; syncRequestId: string | null; createdAt: Date; updatedAt: Date;
}
interface ClaimedRow extends JobRow { payload: unknown; checkpoint: unknown; configVersion: number | null }

// Lista fixa de colunas públicas (nunca payload/checkpoint). Prisma.raw só recebe texto constante.
const COLUMNS = Prisma.raw([
  "id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "state", "version", "attempts", "maxAttempts",
  "nextAttemptAt", "leaseOwner", "leaseUntil", "step", "stagingSha256", "result", "errorCode", "retryable", "finishedAt",
  "correlationId", "createdAt", "updatedAt",
].map((column) => `j."${column}"`).concat(`j."syncRequestId"::text AS "syncRequestId"`).join(", "));

export class JobRejection {
  constructor(readonly status: number, readonly code: string) {}
}

/**
 * Limite de falhas seguidas de uma consulta à Receita (SYNC_FEED), autorizado pelo usuário: na 4ª o job termina FAILED
 * e a solicitação é encerrada, sem retomada automática. O contador fica em Job.checkpoint.falhas (sem migration; job
 * sem a chave começa em 0). maxAttempts (64) continua como teto de segurança e não muda.
 */
export const MAX_FALHAS_SEGUIDAS = 4;
export const TENTATIVAS_ESGOTADAS = "RFB_TENTATIVAS_ESGOTADAS";
/** Valor atual do contador como inteiro >= 0 (ausente ou fora do formato = 0). Texto constante para Prisma.raw. */
export const falhasOf = (column: string) => Prisma.raw(`(CASE WHEN jsonb_typeof(${column} -> 'falhas') = 'number'
  THEN GREATEST(floor((${column} ->> 'falhas')::numeric), 0)::int ELSE 0 END)`);

const OPEN_SYNC_STATES = ["SOLICITADA", "COTA_ESGOTADA", "PENDENTE", "EM_PROCESSAMENTO"];

/**
 * Encerra a solicitação do job SYNC_FEED que terminou FAILED, na transação do chamador (linha do job já travada; ordem
 * de lock Job → SyncRequest, igual às demais rotas). SOLICITADA/COTA_ESGOTADA/PENDENTE/EM_PROCESSAMENTO → ERRO com
 * `code`; CONCLUIDA fica CONCLUIDA com `code`; ABRINDO → ABERTURA_INCERTA e reserva RESERVED → UNCERTAIN (o POST pode ter
 * sido aceito: nunca repetir). Terminais ficam como estão. Sempre sem próxima tentativa. Devolve o estado anterior.
 */
export async function encerrarSolicitacao(tx: Prisma.TransactionClient, jobId: string, code: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string; state: string }[]>`
    SELECT s."id"::text AS "id", s."state" FROM "SyncRequest" AS s JOIN "Job" AS j ON j."syncRequestId" = s."id"
    WHERE j."id" = ${jobId}::uuid FOR UPDATE OF s`;
  if (rows.length === 0) return null;
  const [{ id, state }] = rows;
  if (state === "ABRINDO") {
    await tx.$executeRaw`
      UPDATE "SyncRequest" SET "state" = 'ABERTURA_INCERTA', "errorCode" = 'ABERTURA_INCERTA', "nextAttemptAt" = NULL,
        "updatedAt" = now()
      WHERE "id" = ${id}::uuid`;
    await tx.$executeRaw`
      UPDATE "QuotaReservation" SET "outcome" = 'UNCERTAIN', "resolvedAt" = now()
      WHERE "requestId" = ${id}::uuid AND "outcome" = 'RESERVED'`;
  } else if (OPEN_SYNC_STATES.includes(state)) {
    await tx.$executeRaw`
      UPDATE "SyncRequest" SET "state" = 'ERRO', "errorCode" = ${code}, "nextAttemptAt" = NULL, "updatedAt" = now()
      WHERE "id" = ${id}::uuid`;
  } else if (state === "CONCLUIDA") {
    await tx.$executeRaw`
      UPDATE "SyncRequest" SET "errorCode" = ${code}, "nextAttemptAt" = NULL, "updatedAt" = now()
      WHERE "id" = ${id}::uuid`;
  }
  return state;
}

const correlations = new WeakMap<FastifyRequest, string>();

/** correlationId do corpo (enqueue), do cabeçalho X-Correlation-Id ou gerado; nunca ecoa valor fora do formato. */
export function correlationOf(request: FastifyRequest): string {
  const cached = correlations.get(request);
  if (cached) return cached;
  const body = request.body as { correlationId?: unknown } | undefined;
  const header = request.headers["x-correlation-id"];
  const candidate = [typeof body === "object" && body !== null ? body.correlationId : undefined, header]
    .find((value): value is string => typeof value === "string" && CORRELATION.test(value));
  const value = candidate ?? randomUUID();
  correlations.set(request, value);
  return value;
}

export function sendError(request: FastifyRequest, reply: FastifyReply, status: number, code: string) {
  return reply.code(status).send({ code, correlationId: correlationOf(request) });
}

/** Log técnico saneado: só código, causa (código do driver/Prisma), correlationId e rota. Nunca mensagem ou corpo.
 * SPEC 06F-3: passa por logEvent (lista permitida), mantendo o formato {event, code, cause, correlationId, route}. */
export function logJobError(entry: { code: string; cause: string; correlationId: string; route: string }): void {
  logEvent("job_route_error", entry);
}

export function jobErrorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validation) return sendError(request, reply, 400, "INVALID");
  if (error.statusCode === 413) return sendError(request, reply, 413, "TOO_LARGE");
  if (error.statusCode === 400 || error.statusCode === 415) return sendError(request, reply, 400, "INVALID");
  const cause = typeof error.code === "string" && CAUSE.test(error.code) ? error.code : "UNKNOWN";
  logJobError({ code: "INTERNAL", cause, correlationId: correlationOf(request), route: request.routeOptions.url ?? "" });
  return sendError(request, reply, 500, "INTERNAL");
}

/** preValidation estrita (tipos como chegaram) antes do ajv com coerceTypes/removeAdditional. */
export function strictJobBody(schema: Parameters<typeof strictShape>[0]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!strictShape(schema, request.body)) return sendError(request, reply, 400, "INVALID");
  };
}

/** Valida o JSON canônico (sem fracionário, inteiro inseguro etc.) e o tamanho; devolve o texto ou rejeita. */
function canonicalOrReject(value: unknown): string {
  let text: string;
  try {
    text = canonicalJson(value);
  } catch (error) {
    if (error instanceof CanonicalError) throw new JobRejection(400, "INVALID");
    throw error;
  }
  if (Buffer.byteLength(text, "utf8") > MAX_JSON_BYTES) throw new JobRejection(413, "TOO_LARGE");
  return text;
}

function summary(row: JobRow) {
  const {
    id, kind: jobKind, environment: env, baseCnpj: root, idempotencyKey, payloadHash, state, version, attempts, maxAttempts,
    nextAttemptAt, leaseOwner, leaseUntil, step: jobStep, stagingSha256, result, errorCode: code, retryable, finishedAt,
    correlationId: correlation, syncRequestId, createdAt, updatedAt,
  } = row;
  return {
    id, kind: jobKind, environment: env, baseCnpj: root, idempotencyKey, payloadHash, state, version, attempts, maxAttempts,
    nextAttemptAt, leaseOwner, leaseUntil, step: jobStep, stagingSha256, result, errorCode: code, retryable, finishedAt,
    correlationId: correlation, syncRequestId, createdAt, updatedAt,
  };
}

export function registerJobRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/jobs";

  /** Executa o handler convertendo JobRejection em {code, correlationId}; o resto vai ao errorHandler da rota. */
  const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
    async (request: R, reply: FastifyReply) => {
      try {
        return await work(request, reply);
      } catch (error) {
        if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
        throw error;
      }
    };

  server.post<{ Body: EnqueueIn }>(base, {
    bodyLimit: JSON_ROUTE_BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(enqueueBody),
    schema: { body: enqueueBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    const payloadText = canonicalOrReject(body.payload);
    const payloadHash = jobPayloadHash(body.payload, body.syncRequestId);
    if (body.syncRequestId !== undefined && body.kind !== "SYNC_FEED") throw new JobRejection(409, "SCOPE_MISMATCH");
    // SPEC 06E: teste de conexão só em ambiente real (Produção Restrita ou Produção), nunca demo.
    if (body.kind === "RFB_TOKEN_TEST" && body.environment === "demo") throw new JobRejection(409, "SCOPE_MISMATCH");
    const maxAttempts = SINGLE_ATTEMPT_KINDS.has(body.kind) ? 1 : 5;
    const correlation = correlationOf(request);

    const outcome = await prisma.$transaction(async (tx) => {
      if (body.syncRequestId !== undefined) {
        const request = await tx.syncRequest.findUnique({
          where: { id: body.syncRequestId }, select: { environment: true, baseCnpj: true },
        });
        if (!request) throw new JobRejection(404, "REQUEST_NOT_FOUND");
        if (request.environment !== body.environment || request.baseCnpj !== body.baseCnpj) {
          throw new JobRejection(409, "SCOPE_MISMATCH");
        }
      }
      const repeated = async () => {
        const existing = await tx.$queryRaw<JobRow[]>`
          SELECT ${COLUMNS} FROM "Job" AS j
          WHERE j."environment" = ${body.environment} AND j."baseCnpj" = ${body.baseCnpj} AND j."kind" = ${body.kind}
            AND j."idempotencyKey" = ${body.idempotencyKey}`;
        if (existing.length === 0) return null;
        if (existing[0].payloadHash !== payloadHash) throw new JobRejection(409, "IDEMPOTENCY_CONFLICT");
        return { job: existing[0], created: false };
      };
      // SPEC 06F-1: a repetição idempotente vem antes da conferência da configuração (repetir continua 200).
      const before = await repeated();
      if (before) return before;
      if (body.configVersion !== undefined) await assertCurrentConfig(tx, body.configVersion, body.environment);
      // ON CONFLICT DO NOTHING espera a transação concorrente; a releitura seguinte (novo snapshot) enxerga o vencedor.
      const inserted = await tx.$queryRaw<JobRow[]>`
        INSERT INTO "Job" AS j ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload",
          "maxAttempts", "correlationId", "syncRequestId", "configVersion", "nextAttemptAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), ${body.kind}, ${body.environment}, ${body.baseCnpj}, ${body.idempotencyKey},
          ${payloadHash}, ${payloadText}::jsonb, ${maxAttempts}::int, ${correlation}, ${body.syncRequestId ?? null}::uuid,
          ${body.configVersion ?? null}::int, now(), now(), now())
        ON CONFLICT DO NOTHING
        RETURNING ${COLUMNS}`;
      if (inserted.length === 1) {
        // SPEC 06F-3: teste de conexão pedido (só na criação; a repetição idempotente não gera evento).
        if (body.kind === "RFB_TOKEN_TEST") {
          await recordEvent(tx, {
            tipo: "TESTE_SOLICITADO", origem: "api", codigo: "SOLICITADO", resultado: "PENDENTE",
            correlationId: correlation, atorId: body.actorUserId ?? null, job: { id: inserted[0].id },
          });
        }
        return { job: inserted[0], created: true };
      }
      const after = await repeated();
      if (!after) throw new JobRejection(409, "REQUEST_HAS_JOB");
      return after;
    }, TX_OPTIONS);
    return reply.code(outcome.created ? 201 : 200).send({ ...summary(outcome.job), created: outcome.created });
  }));

  server.get<{ Params: { id: string }; Querystring: { environment: string; baseCnpj: string } }>(`${base}/:id`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request, reply) => {
    const { environment: env, baseCnpj: root } = request.query;
    const rows = await prisma.$queryRaw<JobRow[]>`
      SELECT ${COLUMNS} FROM "Job" AS j
      WHERE j."id" = ${request.params.id}::uuid AND j."environment" = ${env} AND j."baseCnpj" = ${root}`;
    if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
    return reply.send(summary(rows[0]));
  }));

  // Claim cross-scope: exceção explícita ao ADR 004, restrita ao token de serviço (ver ADR 005).
  server.post<{ Body: ClaimIn }>(`${base}/claim`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(claimBody),
    schema: { body: claimBody },
  }, guarded(async (request, reply) => {
    const { workerId, kinds, leaseSeconds: seconds = 60 } = request.body;
    const env = request.body.environment ?? null;
    const root = request.body.baseCnpj ?? null;
    const kindList = kinds.join(",");
    const eligibleScope = Prisma.sql`"kind" = ANY(string_to_array(${kindList}, ','))
      AND (${env}::text IS NULL OR "environment" = ${env}::text)
      AND (${root}::text IS NULL OR "baseCnpj" = ${root}::text)`;

    const correlation = correlationOf(request);
    const rows = await prisma.$transaction(async (tx) => {
      // Lease vencido sem tentativas restantes vira FAILED/JOB_ABANDONED (terminal, sobe a versão). SYNC_FEED: o lease
      // vencido conta como falha seguida; com 3 já contadas, este é o 4º e o job é abandonado (RFB_TENTATIVAS_ESGOTADAS).
      const falhas = falhasOf(`"checkpoint"`);
      const esgotada = Prisma.sql`("kind" = 'SYNC_FEED' AND ${falhas} >= ${MAX_FALHAS_SEGUIDAS - 1}::int)`;
      const abandoned = await tx.$queryRaw<{ id: string; kind: string; esgotou: boolean }[]>`
        UPDATE "Job" SET "state" = 'FAILED', "errorCode" = 'JOB_ABANDONED', "retryable" = false, "leaseOwner" = NULL,
          "leaseUntil" = NULL, "finishedAt" = now(), "version" = "version" + 1, "updatedAt" = now(),
          "checkpoint" = CASE WHEN "kind" = 'SYNC_FEED'
            THEN jsonb_set(COALESCE("checkpoint", '{}'::jsonb), '{falhas}', to_jsonb(${falhas} + 1), true)
            ELSE "checkpoint" END
        WHERE "id" IN (
          SELECT "id" FROM "Job"
          WHERE "state" = 'RUNNING' AND "leaseUntil" < now() AND ("attempts" >= "maxAttempts" OR ${esgotada})
            AND ${eligibleScope}
          FOR UPDATE SKIP LOCKED)
        RETURNING "id"::text AS "id", "kind", (${falhas} >= ${MAX_FALHAS_SEGUIDAS}::int) AS "esgotou"`;
      // SPEC 06F-3: o abandono é decidido pela persistência (origem persistence), não pelo worker.
      for (const job of abandoned) {
        if (!RFB_KINDS.has(job.kind)) continue;
        await recordEvent(tx, {
          tipo: "JOB_FALHOU", origem: "persistence", codigo: "JOB_ABANDONED", resultado: "FALHA",
          correlationId: correlation, job: { id: job.id, desde: "createdAt" },
        });
        if (job.kind !== "SYNC_FEED") continue;
        await encerrarSolicitacao(tx, job.id, job.esgotou ? TENTATIVAS_ESGOTADAS : "JOB_ABANDONED");
        if (job.esgotou) {
          await recordEvent(tx, {
            tipo: "CONSULTA_ESTADO", origem: "persistence", codigo: TENTATIVAS_ESGOTADAS, resultado: "FALHA",
            correlationId: correlation, job: { id: job.id, desde: "remoteOpenedAt" },
          });
        }
      }

      return tx.$queryRaw<ClaimedRow[]>`
      WITH candidate AS (
        SELECT "id" FROM "Job"
        WHERE ${eligibleScope}
          AND (("state" = 'QUEUED' AND "nextAttemptAt" <= now())
            OR ("state" = 'RUNNING' AND "leaseUntil" < now() AND "attempts" < "maxAttempts"))
        ORDER BY "nextAttemptAt", "createdAt", "id"
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
      UPDATE "Job" AS j SET "state" = 'RUNNING', "leaseOwner" = ${workerId},
        "leaseUntil" = now() + ${seconds}::int * interval '1 second',
        "attempts" = j."attempts" + 1, "version" = j."version" + 1, "updatedAt" = now(),
        "checkpoint" = CASE WHEN j."state" = 'RUNNING' AND j."kind" = 'SYNC_FEED'
          THEN jsonb_set(COALESCE(j."checkpoint", '{}'::jsonb), '{falhas}', to_jsonb(${falhasOf(`j."checkpoint"`)} + 1), true)
          ELSE j."checkpoint" END
      FROM candidate WHERE j."id" = candidate."id"
      RETURNING ${COLUMNS}, j."payload", j."checkpoint", j."configVersion"`;
    }, TX_OPTIONS);
    if (rows.length === 0) return reply.code(204).send();
    const [row] = rows;
    // SPEC 06F: o worker usa os caminhos da versão em que o job nasceu (nulo = 1).
    return reply.send({ ...summary(row), payload: row.payload, checkpoint: row.checkpoint, configVersion: row.configVersion });
  }));

  /** UPDATE condicional ao lease vigente; zero linhas = LEASE_LOST (expirado, versão antiga, owner errado ou terminal). */
  const holding = (id: string, lease: LeaseIn) => Prisma.sql`j."id" = ${id}::uuid AND j."state" = 'RUNNING'
    AND j."leaseOwner" = ${lease.leaseOwner} AND j."version" = ${lease.version}::int AND j."leaseUntil" > now()`;

  const leased = (rows: JobRow[]) => {
    if (rows.length === 0) throw new JobRejection(409, "LEASE_LOST");
    return summary(rows[0]);
  };

  server.post<{ Params: { id: string }; Body: HeartbeatIn }>(`${base}/:id/heartbeat`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(heartbeatBody),
    schema: { params: idParams, body: heartbeatBody },
  }, guarded(async (request) => {
    const seconds = request.body.leaseSeconds ?? 60;
    return leased(await prisma.$queryRaw<JobRow[]>`
      UPDATE "Job" AS j SET "leaseUntil" = now() + ${seconds}::int * interval '1 second', "updatedAt" = now()
      WHERE ${holding(request.params.id, request.body)}
      RETURNING ${COLUMNS}`);
  }));

  server.post<{ Params: { id: string }; Body: CheckpointIn }>(`${base}/:id/checkpoint`, {
    bodyLimit: JSON_ROUTE_BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(checkpointBody),
    schema: { params: idParams, body: checkpointBody },
  }, guarded(async (request) => {
    const body = request.body;
    const checkpoint = body.checkpoint === undefined ? null : canonicalOrReject(body.checkpoint);
    return leased(await prisma.$queryRaw<JobRow[]>`
      UPDATE "Job" AS j SET "step" = ${body.step},
        "checkpoint" = COALESCE(${checkpoint}::jsonb, j."checkpoint"),
        "stagingSha256" = COALESCE(${body.stagingSha256 ?? null}::text, j."stagingSha256"),
        "updatedAt" = now()
      WHERE ${holding(request.params.id, body)}
      RETURNING ${COLUMNS}`);
  }));

  server.post<{ Params: { id: string }; Body: CompleteIn }>(`${base}/:id/complete`, {
    bodyLimit: JSON_ROUTE_BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(completeBody),
    schema: { params: idParams, body: completeBody },
  }, guarded(async (request) => {
    const body = request.body;
    const result = body.result === undefined ? null : canonicalOrReject(body.result);
    const correlation = correlationOf(request);
    return prisma.$transaction(async (tx) => {
      // SPEC 03A: job de rascunho SAP só conclui pela finalização do rascunho (gatilho Job_sap_draft_guard no banco).
      const openDraft = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS "id" FROM "SapImportDraft"
        WHERE "jobId" = ${request.params.id}::uuid AND "state" = 'RECEBIDO'`;
      if (openDraft.length > 0) throw new JobRejection(409, "SAP_DRAFT_OPEN");
      const job = leased(await tx.$queryRaw<JobRow[]>`
        UPDATE "Job" AS j SET "state" = 'SUCCEEDED', "version" = j."version" + 1, "leaseOwner" = NULL,
          "leaseUntil" = NULL, "finishedAt" = now(), "result" = ${result}::jsonb, "errorCode" = NULL, "retryable" = NULL,
          "updatedAt" = now()
        WHERE ${holding(request.params.id, body)}
        RETURNING ${COLUMNS}`);
      if (job.kind === "RFB_TOKEN_TEST") {
        // SPEC 06F-3: desfecho do teste de conexão; código fora do padrão vira INTERNAL (nunca texto livre).
        const raw = body.result?.codigo;
        const codigo = typeof raw === "string" && EVENT_CODE.test(raw) ? raw : "INTERNAL";
        // SPEC 06G: httpStatus/motivo do result, validados (fora da faixa ou da lista = nulo, nunca texto livre).
        await recordEvent(tx, {
          tipo: "TESTE_CONCLUIDO", origem: "worker", codigo, resultado: codigo === "OK" ? "SUCESSO" : "FALHA",
          correlationId: correlation, job: { id: job.id, desde: "createdAt" }, ...httpOf(body.result),
        });
      }
      return job;
    }, TX_OPTIONS);
  }));

  server.post<{ Params: { id: string }; Body: FailIn }>(`${base}/:id/fail`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(failBody),
    schema: { params: idParams, body: failBody },
  }, guarded(async (request) => {
    const body = request.body;
    const correlation = correlationOf(request);
    return prisma.$transaction(async (tx) => {
      // SPEC 06F-3: o código anterior decide se o adiamento é notícia (só quando muda); a linha fica travada.
      const [previous] = await tx.$queryRaw<{ errorCode: string | null; kind: string; falhas: number }[]>`
        SELECT "errorCode", "kind", ${falhasOf(`"checkpoint"`)} AS "falhas"
        FROM "Job" WHERE "id" = ${request.params.id}::uuid FOR UPDATE`;
      const sync = previous?.kind === "SYNC_FEED";
      // adiarAte só existe para SYNC_FEED retentável (espera do orçamento de token, ação nenhuma do usuário).
      if (previous && body.adiarAte !== undefined && (!sync || !body.retryable)) throw new JobRejection(400, "INVALID");
      const adiar = sync && body.adiarAte !== undefined;
      // SYNC_FEED retentável sem adiarAte conta uma falha seguida; a 4ª encerra sem reenfileirar.
      const conta = sync && body.retryable && !adiar;
      const falhas = (previous?.falhas ?? 0) + (conta ? 1 : 0);
      const esgotou = conta && falhas >= MAX_FALHAS_SEGUIDAS;
      // Reenfileira só se retryable e ainda houver tentativa; backoff = LEAST(30 s * 2^(attempts-1), 15 min). adiarAte:
      // GREATEST(adiarAte, now()+30 s), limitado a 1 dia, devolvendo a tentativa (attempts - 1).
      const requeue = Prisma.sql`(${adiar}::boolean OR (${body.retryable}::boolean AND NOT ${esgotou}::boolean
        AND j."attempts" < j."maxAttempts"))`;
      const adiarAte = adiar ? body.adiarAte! : null;
      const job = leased(await tx.$queryRaw<JobRow[]>`
        UPDATE "Job" AS j SET
          "state" = CASE WHEN ${requeue} THEN 'QUEUED' ELSE 'FAILED' END,
          "nextAttemptAt" = CASE
            WHEN ${adiar}::boolean THEN LEAST(GREATEST(${adiarAte}::timestamptz, now() + interval '30 seconds'),
              now() + interval '1 day')
            WHEN ${requeue}
            THEN now() + make_interval(secs => LEAST(30 * power(2, j."attempts" - 1), 900)) ELSE j."nextAttemptAt" END,
          "attempts" = CASE WHEN ${adiar}::boolean THEN GREATEST(j."attempts" - 1, 0) ELSE j."attempts" END,
          "checkpoint" = CASE WHEN ${conta}::boolean
            THEN jsonb_set(COALESCE(j."checkpoint", '{}'::jsonb), '{falhas}', to_jsonb(${falhas}::int), true)
            ELSE j."checkpoint" END,
          "finishedAt" = CASE WHEN ${requeue} THEN NULL ELSE now() END,
          "version" = CASE WHEN ${requeue} THEN j."version" ELSE j."version" + 1 END,
          "leaseOwner" = NULL, "leaseUntil" = NULL, "errorCode" = ${body.errorCode}, "retryable" = ${body.retryable}::boolean,
          "updatedAt" = now()
        WHERE ${holding(request.params.id, body)}
        RETURNING ${COLUMNS}`);
      // Todo SYNC_FEED que termina FAILED encerra a solicitação (Job.errorCode mantém a causa).
      if (sync && job.state === "FAILED") {
        await encerrarSolicitacao(tx, job.id, esgotou ? TENTATIVAS_ESGOTADAS : body.errorCode);
      }
      if (RFB_KINDS.has(job.kind)) {
        const http = { httpStatus: body.httpStatus ?? null, motivo: body.motivo ?? null };
        if (job.state === "FAILED") {
          await recordEvent(tx, {
            tipo: "JOB_FALHOU", origem: "worker", codigo: body.errorCode, resultado: "FALHA",
            correlationId: correlation, job: { id: job.id, desde: "createdAt" }, ...http,
          });
          if (esgotou) {
            await recordEvent(tx, {
              tipo: "CONSULTA_ESTADO", origem: "persistence", codigo: TENTATIVAS_ESGOTADAS, resultado: "FALHA",
              correlationId: correlation, job: { id: job.id, desde: "remoteOpenedAt" }, ...http,
            });
          }
        } else if (previous?.errorCode !== body.errorCode
          // SPEC 06G: mesmo código com outro HTTP ou motivo (ex.: 500 → 503) também é notícia.
          || await eventChanged(tx, job.id, "JOB_ADIADO", { codigo: body.errorCode, ...http })) {
          await recordEvent(tx, {
            tipo: "JOB_ADIADO", origem: "worker", codigo: body.errorCode, resultado: "PENDENTE",
            correlationId: correlation, job: { id: job.id }, ...http,
          });
        }
      }
      return job;
    }, TX_OPTIONS);
  }));
}
