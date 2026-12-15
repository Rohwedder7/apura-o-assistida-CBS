import { randomUUID } from "node:crypto";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { CanonicalError, canonicalJson, jobPayloadHash } from "./canonical.js";
import { strictShape } from "./batches.js";
import { VERSION, WORKER_ID } from "./lease.js";

/**
 * Fila durável de jobs (SPEC 01B, ADR 005). O serviço TypeScript é dono da tabela, do SQL de claim, do relógio
 * (now() do banco) e do hash canônico. Erros saem como {code, correlationId}; o banco guarda só errorCode.
 */
const MAX_JSON_BYTES = 64 * 1024;
const JSON_ROUTE_BODY_LIMIT = 96 * 1024;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const CORRELATION = /^[A-Za-z0-9._:-]{1,64}$/;
const CAUSE = /^[A-Z0-9_]{1,32}$/;

// SPEC 06D/06E: RFB_TOKEN_TEST é o teste de conexão (um pedido de token), só em ambiente real e com uma única tentativa.
const KINDS = ["SYNC_FEED", "SAP_IMPORT", "RECONCILIATION", "RFB_TOKEN_TEST"] as const;
const SINGLE_ATTEMPT_KINDS: ReadonlySet<string> = new Set(["RFB_TOKEN_TEST"]);
const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const kind = { type: "string", enum: KINDS } as const;
const jsonObject = { type: "object" } as const;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const leaseSeconds = { type: "integer", minimum: 1, maximum: 900 } as const;
const correlationId = { type: "string", pattern: CORRELATION.source } as const;
const errorCode = { type: "string", pattern: "^[A-Z0-9_]{1,64}$" } as const;
const step = { type: "string", pattern: "^[A-Z0-9_]{1,32}$" } as const;

const enqueueBody = {
  type: "object", additionalProperties: false,
  required: ["kind", "environment", "baseCnpj", "idempotencyKey", "payload"],
  properties: {
    kind, environment, baseCnpj,
    // ASCII visível, sem espaço: a chave pode aparecer em diagnóstico sem risco de quebra de linha.
    idempotencyKey: { type: "string", pattern: "^[!-~]{1,128}$" },
    // Objeto livre: sem additionalProperties:false o removeAdditional do Fastify não toca o conteúdo.
    payload: jsonObject,
    syncRequestId: uuid, correlationId,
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
  properties: { ...leaseFields, errorCode, retryable: { type: "boolean" } },
} as const;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = { type: "object", required: ["environment", "baseCnpj"], properties: { environment, baseCnpj } } as const;

type Kind = typeof KINDS[number];
type JsonRecord = Record<string, unknown>;
interface EnqueueIn {
  kind: Kind; environment: string; baseCnpj: string; idempotencyKey: string; payload: JsonRecord;
  syncRequestId?: string; correlationId?: string;
}
interface ClaimIn { workerId: string; kinds: Kind[]; leaseSeconds?: number; environment?: string; baseCnpj?: string }
interface LeaseIn { leaseOwner: string; version: number }
interface HeartbeatIn extends LeaseIn { leaseSeconds?: number }
interface CheckpointIn extends LeaseIn { step: string; checkpoint?: JsonRecord; stagingSha256?: string }
interface CompleteIn extends LeaseIn { result?: JsonRecord }
interface FailIn extends LeaseIn { errorCode: string; retryable: boolean }

interface JobRow {
  id: string; kind: string; environment: string; baseCnpj: string; idempotencyKey: string; payloadHash: string;
  state: string; version: number; attempts: number; maxAttempts: number; nextAttemptAt: Date;
  leaseOwner: string | null; leaseUntil: Date | null; step: string | null; stagingSha256: string | null;
  result: unknown; errorCode: string | null; retryable: boolean | null; finishedAt: Date | null;
  correlationId: string | null; syncRequestId: string | null; createdAt: Date; updatedAt: Date;
}
interface ClaimedRow extends JobRow { payload: unknown; checkpoint: unknown }

// Lista fixa de colunas públicas (nunca payload/checkpoint). Prisma.raw só recebe texto constante.
const COLUMNS = Prisma.raw([
  "id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "state", "version", "attempts", "maxAttempts",
  "nextAttemptAt", "leaseOwner", "leaseUntil", "step", "stagingSha256", "result", "errorCode", "retryable", "finishedAt",
  "correlationId", "createdAt", "updatedAt",
].map((column) => `j."${column}"`).concat(`j."syncRequestId"::text AS "syncRequestId"`).join(", "));

export class JobRejection {
  constructor(readonly status: number, readonly code: string) {}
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

/** Log técnico saneado: só código, causa (código do driver/Prisma), correlationId e rota. Nunca mensagem ou corpo. */
export function logJobError(entry: { code: string; cause: string; correlationId: string; route: string }): void {
  process.stderr.write(`${JSON.stringify({ event: "job_route_error", ...entry })}\n`);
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
      // ON CONFLICT DO NOTHING espera a transação concorrente; a releitura seguinte (novo snapshot) enxerga o vencedor.
      const inserted = await tx.$queryRaw<JobRow[]>`
        INSERT INTO "Job" AS j ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload",
          "maxAttempts", "correlationId", "syncRequestId", "nextAttemptAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), ${body.kind}, ${body.environment}, ${body.baseCnpj}, ${body.idempotencyKey},
          ${payloadHash}, ${payloadText}::jsonb, ${maxAttempts}::int, ${correlation}, ${body.syncRequestId ?? null}::uuid,
          now(), now(), now())
        ON CONFLICT DO NOTHING
        RETURNING ${COLUMNS}`;
      if (inserted.length === 1) return { job: inserted[0], created: true };
      const existing = await tx.$queryRaw<JobRow[]>`
        SELECT ${COLUMNS} FROM "Job" AS j
        WHERE j."environment" = ${body.environment} AND j."baseCnpj" = ${body.baseCnpj} AND j."kind" = ${body.kind}
          AND j."idempotencyKey" = ${body.idempotencyKey}`;
      if (existing.length === 0) throw new JobRejection(409, "REQUEST_HAS_JOB");
      if (existing[0].payloadHash !== payloadHash) throw new JobRejection(409, "IDEMPOTENCY_CONFLICT");
      return { job: existing[0], created: false };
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

    // Lease vencido sem tentativas restantes vira FAILED/JOB_ABANDONED (terminal, sobe a versão).
    await prisma.$executeRaw`
      UPDATE "Job" SET "state" = 'FAILED', "errorCode" = 'JOB_ABANDONED', "retryable" = false, "leaseOwner" = NULL,
        "leaseUntil" = NULL, "finishedAt" = now(), "version" = "version" + 1, "updatedAt" = now()
      WHERE "id" IN (
        SELECT "id" FROM "Job"
        WHERE "state" = 'RUNNING' AND "leaseUntil" < now() AND "attempts" >= "maxAttempts" AND ${eligibleScope}
        FOR UPDATE SKIP LOCKED)`;

    const rows = await prisma.$queryRaw<ClaimedRow[]>`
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
        "attempts" = j."attempts" + 1, "version" = j."version" + 1, "updatedAt" = now()
      FROM candidate WHERE j."id" = candidate."id"
      RETURNING ${COLUMNS}, j."payload", j."checkpoint"`;
    if (rows.length === 0) return reply.code(204).send();
    const [row] = rows;
    return reply.send({ ...summary(row), payload: row.payload, checkpoint: row.checkpoint });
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
    // SPEC 03A: job de rascunho SAP só conclui pela finalização do rascunho (gatilho Job_sap_draft_guard no banco).
    const openDraft = await prisma.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "SapImportDraft" WHERE "jobId" = ${request.params.id}::uuid AND "state" = 'RECEBIDO'`;
    if (openDraft.length > 0) throw new JobRejection(409, "SAP_DRAFT_OPEN");
    return leased(await prisma.$queryRaw<JobRow[]>`
      UPDATE "Job" AS j SET "state" = 'SUCCEEDED', "version" = j."version" + 1, "leaseOwner" = NULL, "leaseUntil" = NULL,
        "finishedAt" = now(), "result" = ${result}::jsonb, "errorCode" = NULL, "retryable" = NULL, "updatedAt" = now()
      WHERE ${holding(request.params.id, body)}
      RETURNING ${COLUMNS}`);
  }));

  server.post<{ Params: { id: string }; Body: FailIn }>(`${base}/:id/fail`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(failBody),
    schema: { params: idParams, body: failBody },
  }, guarded(async (request) => {
    const body = request.body;
    // Reenfileira só se retryable e ainda houver tentativa; backoff = LEAST(30 s * 2^(attempts-1), 15 min).
    const requeue = Prisma.sql`(${body.retryable}::boolean AND j."attempts" < j."maxAttempts")`;
    return leased(await prisma.$queryRaw<JobRow[]>`
      UPDATE "Job" AS j SET
        "state" = CASE WHEN ${requeue} THEN 'QUEUED' ELSE 'FAILED' END,
        "nextAttemptAt" = CASE WHEN ${requeue}
          THEN now() + make_interval(secs => LEAST(30 * power(2, j."attempts" - 1), 900)) ELSE j."nextAttemptAt" END,
        "finishedAt" = CASE WHEN ${requeue} THEN NULL ELSE now() END,
        "version" = CASE WHEN ${requeue} THEN j."version" ELSE j."version" + 1 END,
        "leaseOwner" = NULL, "leaseUntil" = NULL, "errorCode" = ${body.errorCode}, "retryable" = ${body.retryable}::boolean,
        "updatedAt" = now()
      WHERE ${holding(request.params.id, body)}
      RETURNING ${COLUMNS}`);
  }));
}
