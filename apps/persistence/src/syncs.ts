import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { jobPayloadHash } from "./canonical.js";
import {
  JobRejection, MAX_FALHAS_SEGUIDAS, TENTATIVAS_ESGOTADAS, correlationOf, encerrarSolicitacao, falhasOf, jobErrorHandler,
  sendError, strictJobBody,
} from "./jobs.js";
import { VERSION, WORKER_ID, leaseHolds, lockJobForPromotion } from "./lease.js";
import { assertCurrentConfig } from "./rfbConfig.js";
import {
  type EventResult, eventChanged, httpStatusSchema, type Motivo, motivoSchema, recordEvent,
} from "./rfbEvents.js";

/**
 * Sincronização com a Receita (SPEC 02A, ADR 006). O serviço TypeScript é dono das tabelas, do relógio (now() do
 * banco), do bucket diário no fuso configurado, da reserva atômica de cota e da máquina de estados. O FastAPI decide o
 * caso de uso e fala com a Receita; aqui só entram códigos estáveis, nunca corpo da Receita.
 */
export interface QuotaOptions { timezone: string; dailyLimit: number }
export const DEFAULT_QUOTA: QuotaOptions = { timezone: "America/Sao_Paulo", dailyLimit: 2 };

const QUOTA_LOCK = 727004;
const KEY_LOCK = 727005;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const SYNC_MAX_ATTEMPTS = 64;
const MIN_DELAY = 30;
const MAX_DELAY = 300;
const DOWNLOAD_RETRY_MIN = 60;
const DOWNLOAD_RETRY_MAX = 900;
const BUCKET_GRACE_SECONDS = 60;
const TZ_SHAPE = /^[A-Za-z0-9_+/-]{1,64}$/;
/** Mesmo padrão do CHECK de "SyncRequest"."downloadHost" (migration 202612110001). */
export const DOWNLOAD_HOST = "^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$";

/** Valida o fuso (IANA, conhecido pelo runtime) e o limite diário (1..4, teto do CHECK). Lança no boot. */
export function validateQuota(options: QuotaOptions): QuotaOptions {
  const { timezone, dailyLimit } = options;
  let known = false;
  if (typeof timezone === "string" && TZ_SHAPE.test(timezone)) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      known = true;
    } catch {
      known = false;
    }
  }
  if (!known) throw new Error("CBS_QUOTA_TZ inválido: use um fuso IANA (ex.: America/Sao_Paulo)");
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 4) {
    throw new Error("CBS_QUOTA_DAILY_LIMIT deve ser inteiro entre 1 e 4");
  }
  return { timezone, dailyLimit };
}

const FEEDS = ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"] as const;
const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const feed = { type: "string", enum: FEEDS } as const;
const credentialRef = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const correlationId = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const errorCode = { type: "string", pattern: "^[A-Z0-9_]{1,64}$" } as const;

const createBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey"],
  properties: {
    environment, credentialRef, baseCnpj, feed, correlationId,
    idempotencyKey: { type: "string", pattern: "^[!-~]{1,128}$" },
    // SPEC 06F-1: versão vigente da configuração da Receita (igual a rfbConfig.ts); ausente = sem conferência.
    configVersion: { type: "integer", minimum: 1, maximum: 2_147_483_647 },
    // SPEC 06F-3: ADMIN que pediu (sempre do servidor); só vai ao evento, fora da identidade da solicitação.
    actorUserId: uuid,
  },
} as const;

const leaseBody = {
  type: "object", additionalProperties: false, required: ["leaseOwner", "version"],
  properties: { leaseOwner: WORKER_ID, version: VERSION },
} as const;

const OUTCOMES = [
  "OPENED", "ABERTURA_INCERTA", "OPEN_REJECTED", "RATE_LIMITED", "POLLED", "SITUACAO_CONCLUIDA", "SITUACAO_ERRO",
  "SITUACAO_EXPIRADA", "DEADLINE_EXCEEDED", "DOWNLOAD_RETRY", "DOWNLOAD_REJECTED", "DOWNLOAD_EXPIRED",
  "LOCAL_REJECTED",
] as const;
type Outcome = typeof OUTCOMES[number];
const OPTIONAL_FIELDS = [
  "ticket", "etaSeconds", "delaySeconds", "retryAfterSeconds", "situacao", "errorCode", "remoteErrorCode",
  "rejectionPath", "rejectedSha256", "downloadHost", "liberaEm", "schemaVersion",
] as const;
type OptionalField = typeof OPTIONAL_FIELDS[number];

const transitionBody = {
  type: "object", additionalProperties: false, required: ["leaseOwner", "version", "outcome"],
  properties: {
    leaseOwner: WORKER_ID, version: VERSION,
    outcome: { type: "string", enum: OUTCOMES },
    ticket: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$" },
    etaSeconds: { type: "integer", minimum: -1, maximum: 2_147_483_647 },
    delaySeconds: { type: "integer", minimum: 0, maximum: 86_400 },
    retryAfterSeconds: { type: "integer", minimum: 1, maximum: 86_400 },
    situacao: { type: "string", enum: ["PENDENTE", "EM_PROCESSAMENTO"] },
    errorCode,
    // SPEC 02D (D6): codigoErro da Receita já saneado pelo FastAPI; mensagemErro nunca chega aqui.
    remoteErrorCode: { type: "string", pattern: "^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$" },
    // SPEC 02D: caminho JSON seguro do erro e hash do bruto recusado (só DOWNLOAD_REJECTED).
    rejectionPath: { type: "string", maxLength: 256, pattern: "^(/[A-Za-z0-9_-]{1,64}){1,16}$" },
    rejectedSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    // SPEC 02H: versão do schema que recusou o bruto (só DOWNLOAD_REJECTED ARQUIVO_SCHEMA_INCOMPATIVEL); vai ao drift.
    schemaVersion: { type: "string", pattern: "^[A-Za-z0-9._-]{1,32}$" },
    // SPEC 06D: só o hostname validado do link (minúsculo, sem porta); a URL assinada nunca chega aqui.
    downloadHost: { type: "string", maxLength: 253, pattern: DOWNLOAD_HOST },
    // Só LOCAL_REJECTED RFB_TOKEN_COTA_ENCERRADA: instante em que o orçamento de tokens libera (vai a nextAttemptAt).
    liberaEm: { type: "string", format: "date-time" },
    // SPEC 06G: código HTTP da última resposta do passo e motivo fechado. Admitidos em qualquer outcome (fora de
    // OPTIONAL_FIELDS); só vão ao evento, nunca à solicitação. Fora da faixa ou da lista = 400 sem transição.
    httpStatus: httpStatusSchema,
    motivo: motivoSchema,
  },
} as const;

/** Campos exigidos (required) e admitidos (optional) por outcome; qualquer outro campo = 400 INVALID. */
const OUTCOME_FIELDS: Record<Outcome, { required: OptionalField[]; optional?: OptionalField[] }> = {
  OPENED: { required: ["ticket", "etaSeconds", "delaySeconds"] },
  ABERTURA_INCERTA: { required: [], optional: ["remoteErrorCode"] },
  OPEN_REJECTED: { required: ["errorCode"], optional: ["remoteErrorCode"] },
  RATE_LIMITED: { required: ["retryAfterSeconds"] },
  POLLED: { required: ["situacao", "delaySeconds"], optional: ["etaSeconds"] },
  SITUACAO_CONCLUIDA: { required: [] },
  SITUACAO_ERRO: { required: ["errorCode"], optional: ["remoteErrorCode"] },
  // SPEC 02G: a situação 1.4 envia codigoErro também em EXPIRADA (saneado pelo FastAPI, opcional).
  SITUACAO_EXPIRADA: { required: [], optional: ["remoteErrorCode"] },
  DEADLINE_EXCEEDED: { required: [] },
  DOWNLOAD_RETRY: { required: ["errorCode", "delaySeconds"], optional: ["downloadHost"] },
  DOWNLOAD_REJECTED: { required: ["errorCode"], optional: ["rejectionPath", "rejectedSha256", "schemaVersion"] },
  DOWNLOAD_EXPIRED: { required: ["errorCode"] },
  LOCAL_REJECTED: { required: ["errorCode"], optional: ["liberaEm"] },
};

const OPENING = ["ABRINDO"];
const TOKEN_COTA_ENCERRADA = "RFB_TOKEN_COTA_ENCERRADA";
/** SPEC 06D: recusas locais terminais antes de qualquer HTTP de abertura (não reservam nem prendem cota). */
const LOCAL_REJECTIONS: ReadonlySet<string> = new Set([
  "RAIZ_NAO_SUPORTADA_RFB", "RFB_TOKEN_RECUSADO", "RFB_CREDENCIAL_INDISPONIVEL", "CONFIRMACAO_EXPIRADA",
  // Orçamento de 2 tokens/h só libera depois do prazo de 15 min da confirmação: encerrada sem nenhuma requisição.
  TOKEN_COTA_ENCERRADA,
]);
/** Espera de host não autorizado (ação humana, janela de 48 h): não conta como falha seguida. */
const HOST_NOT_CONFIRMED = "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO";
const RATE_LIMIT_CAUSE = "RFB_LIMITE_REQUISICOES";
const SCHEMA_INCOMPATIVEL = "ARQUIVO_SCHEMA_INCOMPATIVEL";
const POLLING = ["PENDENTE", "EM_PROCESSAMENTO"];

const idParams = { type: "object", required: ["jobId"], properties: { jobId: uuid } } as const;
const scopeQuery = {
  type: "object", required: ["environment", "baseCnpj"], properties: { environment, baseCnpj },
} as const;
const quotaQuery = {
  type: "object", required: ["environment", "credentialRef", "feed"], properties: { environment, credentialRef, feed },
} as const;

type Feed = typeof FEEDS[number];
interface CreateIn {
  environment: string; credentialRef: string; baseCnpj: string; feed: Feed; idempotencyKey: string; correlationId?: string;
  configVersion?: number; actorUserId?: string;
}
interface LeaseIn { leaseOwner: string; version: number }
interface TransitionIn extends LeaseIn {
  outcome: Outcome; ticket?: string; etaSeconds?: number; delaySeconds?: number; retryAfterSeconds?: number;
  situacao?: "PENDENTE" | "EM_PROCESSAMENTO"; errorCode?: string; remoteErrorCode?: string;
  rejectionPath?: string; rejectedSha256?: string; downloadHost?: string; schemaVersion?: string;
  httpStatus?: number; motivo?: Motivo; liberaEm?: string;
}
interface Bucket { environment: string; credentialRef: string; feed: string }
interface BucketStats {
  bucketDate: string; used: number; maxSlot: number; pending: number; reserved: number; accepted: number;
  uncertain: number; rejected: number; suspendedUntil: Date | null; nextBucketAt: Date;
}
interface ViewRow {
  requestId: string; jobId: string; environment: string; baseCnpj: string; feed: string; state: string;
  ticket: string | null; etaSeconds: number | null; errorCode: string | null; remoteErrorCode: string | null;
  rejectionPath: string | null; rejectedSha256: string | null; downloadHost: string | null;
  remoteOpenedAt: Date | null;
  concludedAt: Date | null; elapsedSeconds: number | null; downloadElapsedSeconds: number | null;
  nextAttemptAt: Date | null; updatedAt: Date; jobState: string; attempts: number;
  maxAttempts: number; version: number; step: string | null; jobErrorCode: string | null; retryable: boolean | null;
  correlationId: string | null;
}

/** Rejeição com nextEligibleAt (QUOTA_EXHAUSTED); o resto usa JobRejection. */
class QuotaRejection {
  constructor(readonly status: number, readonly nextEligibleAt: Date) {}
}

function sendQuota(request: FastifyRequest, reply: FastifyReply, status: number, nextEligibleAt: Date) {
  return reply.code(status).send({
    code: "QUOTA_EXHAUSTED", correlationId: correlationOf(request), nextEligibleAt: nextEligibleAt.toISOString(),
  });
}

/** preValidation extra da transição: campos por outcome (sem tocar o banco). */
async function outcomeFields(request: FastifyRequest, reply: FastifyReply) {
  const body = request.body as Record<string, unknown> | null;
  if (typeof body !== "object" || body === null) return;
  const rule = OUTCOME_FIELDS[body.outcome as Outcome];
  if (!rule) return;
  const admitted = new Set<string>([...rule.required, ...(rule.optional ?? [])]);
  const ok = rule.required.every((field) => body[field] !== undefined)
    && OPTIONAL_FIELDS.every((field) => body[field] === undefined || admitted.has(field));
  if (!ok) return sendError(request, reply, 400, "INVALID");
}

const clampDelay = (seconds: number) => Math.min(Math.max(seconds, MIN_DELAY), MAX_DELAY);

const bucketText = (bucket: Bucket, tz: string) => Prisma.sql`${bucket.environment} || '|' || ${bucket.credentialRef}
  || '|' || ${bucket.feed} || '|' || to_char((now() AT TIME ZONE ${tz})::date, 'YYYY-MM-DD')`;

async function lockBucket(tx: Prisma.TransactionClient, bucket: Bucket, tz: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}::int, hashtext(${bucketText(bucket, tz)}))`;
}

async function bucketStats(db: Prisma.TransactionClient | PrismaClient, bucket: Bucket, tz: string): Promise<BucketStats> {
  const same = Prisma.sql`"environment" = ${bucket.environment} AND "credentialRef" = ${bucket.credentialRef}
    AND "feed" = ${bucket.feed}::"Feed"`;
  const today = Prisma.sql`(now() AT TIME ZONE ${tz})::date`;
  const rows = await db.$queryRaw<BucketStats[]>`
    SELECT to_char(${today}, 'YYYY-MM-DD') AS "bucketDate",
      count(r."id")::int AS "used",
      COALESCE(max(r."slot"), 0)::int AS "maxSlot",
      count(r."id") FILTER (WHERE r."outcome" = 'RESERVED')::int AS "reserved",
      count(r."id") FILTER (WHERE r."outcome" = 'ACCEPTED')::int AS "accepted",
      count(r."id") FILTER (WHERE r."outcome" = 'UNCERTAIN')::int AS "uncertain",
      count(r."id") FILTER (WHERE r."outcome" = 'REJECTED')::int AS "rejected",
      (SELECT max("suspendedUntil") FROM "QuotaReservation" WHERE ${same} AND "suspendedUntil" > now()) AS "suspendedUntil",
      (SELECT count(*)::int FROM "SyncRequest" WHERE ${same} AND "state" = 'SOLICITADA') AS "pending",
      ((date_trunc('day', now() AT TIME ZONE ${tz}) + interval '1 day') AT TIME ZONE ${tz}) AS "nextBucketAt"
    FROM (SELECT * FROM "QuotaReservation" WHERE ${same} AND "bucketDate" = ${today}) AS r`;
  return rows[0];
}

/** Próximo instante elegível: fim da suspensão e/ou início do próximo bucket; null = há espaço agora. */
function nextEligible(stats: BucketStats, used: number, limit: number): Date | null {
  const full = used >= limit;
  const suspended = stats.suspendedUntil;
  if (full && suspended) return new Date(Math.max(stats.nextBucketAt.getTime(), suspended.getTime()));
  if (full) return stats.nextBucketAt;
  return suspended ?? null;
}

const VIEW = Prisma.sql`
  SELECT s."id"::text AS "requestId", j."id"::text AS "jobId", s."environment", s."baseCnpj", s."feed"::text AS "feed",
    s."state", s."ticket", s."etaSeconds", s."errorCode", s."remoteErrorCode", s."rejectionPath",
    s."rejectedSha256", s."downloadHost", s."remoteOpenedAt", s."concludedAt",
    CASE WHEN s."remoteOpenedAt" IS NULL THEN NULL
      ELSE floor(extract(epoch from (now() - s."remoteOpenedAt")))::int END AS "elapsedSeconds",
    CASE WHEN s."concludedAt" IS NULL THEN NULL
      ELSE floor(extract(epoch from (now() - s."concludedAt")))::int END AS "downloadElapsedSeconds",
    CASE WHEN j."state" = 'QUEUED' THEN j."nextAttemptAt"
      WHEN s."errorCode" = 'RFB_TOKEN_COTA_ENCERRADA' THEN s."nextAttemptAt" END AS "nextAttemptAt",
    s."updatedAt", j."state" AS "jobState", j."attempts", j."maxAttempts", j."version", j."step",
    j."errorCode" AS "jobErrorCode", j."retryable", j."correlationId"
  FROM "Job" AS j JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"`;

function present(row: ViewRow) {
  const { jobState, attempts, maxAttempts, version, step, jobErrorCode, retryable, correlationId: correlation, ...sync } = row;
  return {
    ...sync,
    job: { state: jobState, attempts, maxAttempts, version, step, errorCode: jobErrorCode, retryable, correlationId: correlation },
  };
}

function uniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2002" || code === "23505") return true;
  return code === "P2010" && /23505|UniqueConstraintViolation/.test(JSON.stringify((error as { meta?: unknown }).meta ?? {}));
}

export function registerSyncRoutes(server: FastifyInstance, prisma: PrismaClient, quota: QuotaOptions): void {
  const { timezone: tz, dailyLimit } = validateQuota(quota);
  const base = "/internal/v1/syncs";

  const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
    async (request: R, reply: FastifyReply) => {
      try {
        return await work(request, reply);
      } catch (error) {
        if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
        if (error instanceof QuotaRejection) return sendQuota(request, reply, error.status, error.nextEligibleAt);
        throw error;
      }
    };

  const readView = async (jobId: string, env: string, root: string) => {
    const rows = await prisma.$queryRaw<ViewRow[]>`${VIEW}
      WHERE j."id" = ${jobId}::uuid AND j."kind" = 'SYNC_FEED' AND j."environment" = ${env} AND j."baseCnpj" = ${root}`;
    if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
    return present(rows[0]);
  };

  // ---- Criação: SyncRequest + Job numa transação; repetição reaproveita sem checar cota. ----
  server.post<{ Body: CreateIn }>(base, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(createBody),
    schema: { body: createBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    const correlation = correlationOf(request);
    const bucket = { environment: body.environment, credentialRef: body.credentialRef, feed: body.feed };
    const outcome = await prisma.$transaction(async (tx) => {
      // Ordem fixa: chave e depois bucket (open-intent só usa o bucket), sem ciclo de espera.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${KEY_LOCK}::int,
        hashtext(${body.environment} || '|' || ${body.credentialRef} || '|' || ${body.idempotencyKey}))`;
      await lockBucket(tx, bucket, tz);
      const existing = await tx.$queryRaw<{ requestId: string; jobId: string | null; state: string; baseCnpj: string; feed: string }[]>`
        SELECT s."id"::text AS "requestId", j."id"::text AS "jobId", s."state", s."baseCnpj", s."feed"::text AS "feed"
        FROM "SyncRequest" AS s LEFT JOIN "Job" AS j ON j."syncRequestId" = s."id"
        WHERE s."environment" = ${body.environment} AND s."credentialRef" = ${body.credentialRef}
          AND s."idempotencyKey" = ${body.idempotencyKey}`;
      if (existing.length > 0) {
        const [found] = existing;
        if (existing.length > 1 || found.baseCnpj !== body.baseCnpj || found.feed !== body.feed || found.jobId === null) {
          throw new JobRejection(409, "IDEMPOTENCY_CONFLICT");
        }
        return { requestId: found.requestId, jobId: found.jobId, state: found.state, created: false };
      }
      // SPEC 06F-1: depois da repetição idempotente e antes da cota (versão velha não consome nem informa cota).
      if (body.configVersion !== undefined) await assertCurrentConfig(tx, body.configVersion, body.environment);
      const stats = await bucketStats(tx, bucket, tz);
      const blockedUntil = nextEligible(stats, stats.used + stats.pending, dailyLimit);
      if (blockedUntil) throw new QuotaRejection(429, blockedUntil);

      const requestId = randomUUID();
      const payload = { feed: body.feed, credentialRef: body.credentialRef };
      await tx.$executeRaw`
        INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "state",
          "configVersion", "openedAt", "updatedAt", "nextAttemptAt")
        VALUES (${requestId}::uuid, ${body.environment}, ${body.credentialRef}, ${body.baseCnpj}, ${body.feed}::"Feed",
          ${body.idempotencyKey}, 'SOLICITADA', ${body.configVersion ?? null}::int, now(), now(), now())`;
      const jobs = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload",
          "maxAttempts", "correlationId", "syncRequestId", "configVersion", "nextAttemptAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'SYNC_FEED', ${body.environment}, ${body.baseCnpj}, ${`sync-${requestId}`},
          ${jobPayloadHash(payload, requestId)}, ${JSON.stringify(payload)}::jsonb, ${SYNC_MAX_ATTEMPTS}::int,
          ${correlation}, ${requestId}::uuid, ${body.configVersion ?? null}::int, now(), now(), now())
        RETURNING "id"::text AS "id"`;
      // SPEC 06F-3: consulta pedida (só na criação; demo é ignorado pelo recordEvent).
      await recordEvent(tx, {
        tipo: "CONSULTA_SOLICITADA", origem: "api", codigo: body.feed, resultado: "PENDENTE", correlationId: correlation,
        atorId: body.actorUserId ?? null, job: { id: jobs[0].id },
      });
      return { requestId, jobId: jobs[0].id, state: "SOLICITADA", created: true };
    }, TX_OPTIONS);
    return reply.code(outcome.created ? 201 : 200).send(outcome);
  }));

  // ---- Leitura composta (sem payload, checkpoint nem credencial). Nunca escreve. ----
  server.get<{ Params: { jobId: string }; Querystring: { environment: string; baseCnpj: string } }>(`${base}/:jobId`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request, reply) => reply.send(
    await readView(request.params.jobId, request.query.environment, request.query.baseCnpj),
  )));

  server.get<{ Querystring: { environment: string; credentialRef: string; feed: Feed } }>("/internal/v1/quota", {
    errorHandler: jobErrorHandler,
    schema: { querystring: quotaQuery },
  }, guarded(async (request, reply) => {
    const stats = await bucketStats(prisma, request.query, tz);
    return reply.send({
      bucketDate: stats.bucketDate, tz, limit: dailyLimit, used: stats.used,
      byOutcome: { RESERVED: stats.reserved, ACCEPTED: stats.accepted, UNCERTAIN: stats.uncertain, REJECTED: stats.rejected },
      suspendedUntil: stats.suspendedUntil, nextEligibleAt: nextEligible(stats, stats.used, dailyLimit),
    });
  }));

  // ---- Intenção de abertura: reserva atômica do slot ANTES do POST à Receita. ----
  server.post<{ Params: { jobId: string }; Body: LeaseIn }>(`${base}/:jobId/open-intent`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(leaseBody),
    schema: { params: idParams, body: leaseBody },
  }, guarded(async (request, reply) => {
    const { jobId } = request.params;
    const lease = { jobId, owner: request.body.leaseOwner, version: request.body.version };
    const result = await prisma.$transaction(async (tx) => {
      const targets = await tx.$queryRaw<(Bucket & { requestId: string })[]>`
        SELECT s."id"::text AS "requestId", s."environment", s."credentialRef", s."feed"::text AS "feed"
        FROM "Job" AS j JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"
        WHERE j."id" = ${jobId}::uuid AND j."kind" = 'SYNC_FEED'`;
      if (targets.length === 0) throw new JobRejection(404, "NOT_FOUND");
      const [target] = targets;
      await lockBucket(tx, target, tz);
      const job = await lockJobForPromotion(tx, jobId);
      if (!job || !leaseHolds(job, lease)) throw new JobRejection(409, "LEASE_LOST");
      const [sync] = await tx.$queryRaw<{ state: string }[]>`
        SELECT "state" FROM "SyncRequest" WHERE "id" = ${target.requestId}::uuid FOR UPDATE`;
      if (sync.state !== "SOLICITADA" && sync.state !== "COTA_ESGOTADA") throw new JobRejection(409, "OPEN_NOT_ALLOWED");

      const stats = await bucketStats(tx, target, tz);
      const blockedUntil = nextEligible(stats, stats.used, dailyLimit);
      if (blockedUntil) {
        // Mesmo commit: COTA_ESGOTADA, job devolvido à fila para depois do bloqueio e lease solto. Nenhum POST.
        const retryAt = new Date(blockedUntil.getTime() + BUCKET_GRACE_SECONDS * 1000);
        await tx.$executeRaw`
          UPDATE "SyncRequest" SET "state" = 'COTA_ESGOTADA', "nextAttemptAt" = ${retryAt}, "updatedAt" = now()
          WHERE "id" = ${target.requestId}::uuid`;
        await tx.$executeRaw`
          UPDATE "Job" SET "state" = 'QUEUED', "leaseOwner" = NULL, "leaseUntil" = NULL, "nextAttemptAt" = ${retryAt},
            "attempts" = GREATEST("attempts" - 1, 0), "step" = 'AGUARDA_COTA', "updatedAt" = now()
          WHERE "id" = ${jobId}::uuid`;
        // SPEC 06F-3: bloqueio local da cota (nenhum POST à Receita); a consulta continua pendente.
        await recordEvent(tx, {
          tipo: "CONSULTA_ESTADO", origem: "worker", codigo: "COTA_ESGOTADA", resultado: "PENDENTE",
          correlationId: correlationOf(request), job: { id: jobId },
        });
        return { blocked: true as const, blockedUntil };
      }
      const slot = stats.maxSlot + 1;
      await tx.$executeRaw`
        INSERT INTO "QuotaReservation" ("id", "requestId", "environment", "credentialRef", "feed", "bucketDate", "quotaTz",
          "slot", "outcome", "reservedAt")
        VALUES (gen_random_uuid(), ${target.requestId}::uuid, ${target.environment}, ${target.credentialRef},
          ${target.feed}::"Feed", ${stats.bucketDate}::date, ${tz}, ${slot}::int, 'RESERVED', now())`;
      await tx.$executeRaw`
        UPDATE "SyncRequest" SET "state" = 'ABRINDO', "nextAttemptAt" = NULL, "errorCode" = NULL,
          "remoteErrorCode" = NULL, "updatedAt" = now()
        WHERE "id" = ${target.requestId}::uuid`;
      await tx.$executeRaw`UPDATE "Job" SET "step" = 'ABRINDO', "updatedAt" = now() WHERE "id" = ${jobId}::uuid`;
      return { blocked: false as const, slot, bucketDate: stats.bucketDate };
    }, TX_OPTIONS);
    if (result.blocked) return sendQuota(request, reply, 409, result.blockedUntil);
    return reply.send({ slot: result.slot, bucketDate: result.bucketDate });
  }));

  // ---- Transições: tabela única estado × outcome, aplicada por UPDATE condicional sob o lease. ----
  server.post<{ Params: { jobId: string }; Body: TransitionIn }>(`${base}/:jobId/transition`, {
    errorHandler: jobErrorHandler,
    preValidation: [strictJobBody(transitionBody), outcomeFields],
    schema: { params: idParams, body: transitionBody },
  }, guarded(async (request, reply) => {
    const { jobId } = request.params;
    const body = request.body;
    const lease = { jobId, owner: body.leaseOwner, version: body.version };
    const plan = planTransition(body);
    const scope = await prisma.$transaction(async (tx) => {
      const job = await lockJobForPromotion(tx, jobId);
      if (!job || job.kind !== "SYNC_FEED" || job.syncRequestId === null) throw new JobRejection(404, "NOT_FOUND");
      if (!leaseHolds(job, lease)) throw new JobRejection(409, "LEASE_LOST");
      const requestId = job.syncRequestId;
      const [previous] = await tx.$queryRaw<{ errorCode: string | null }[]>`
        SELECT "errorCode" FROM "SyncRequest" WHERE "id" = ${requestId}::uuid`;
      // Falhas seguidas (linha do job já travada): a 4ª que conta encerra o job com a causa e a solicitação.
      const [counter] = await tx.$queryRaw<{ falhas: number }[]>`
        SELECT ${falhasOf(`"checkpoint"`)} AS "falhas" FROM "Job" WHERE "id" = ${jobId}::uuid`;
      const falhas = plan.falhas.mode === "count" ? counter.falhas + 1 : plan.falhas.mode === "zero" ? 0 : counter.falhas;
      const esgotou = plan.falhas.mode === "count" && falhas >= MAX_FALHAS_SEGUIDAS;
      const jobPlan: Plan["job"] = esgotou && plan.falhas.mode === "count"
        ? { kind: "fail", code: plan.falhas.cause } : plan.job;
      let changed: { id: string }[];
      try {
        changed = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "SyncRequest" SET "state" = ${plan.state},
            "ticket" = COALESCE(${plan.ticket}::text, "ticket"),
            "etaSeconds" = CASE WHEN ${plan.setEta}::boolean THEN ${plan.eta}::int ELSE "etaSeconds" END,
            "remoteOpenedAt" = CASE WHEN ${plan.opened}::boolean THEN now() ELSE "remoteOpenedAt" END,
            "concludedAt" = CASE WHEN ${plan.concluded}::boolean THEN now() ELSE "concludedAt" END,
            "errorCode" = ${plan.errorCode}::text,
            "remoteErrorCode" = COALESCE(${body.remoteErrorCode ?? null}::text, "remoteErrorCode"),
            "rejectionPath" = COALESCE(${body.rejectionPath ?? null}::text, "rejectionPath"),
            "rejectedSha256" = COALESCE(${body.rejectedSha256 ?? null}::text, "rejectedSha256"),
            "downloadHost" = COALESCE(${body.downloadHost ?? null}::text, "downloadHost"),
            "nextAttemptAt" = CASE WHEN ${plan.nextAt}::timestamptz IS NOT NULL THEN ${plan.nextAt}::timestamptz
              WHEN ${plan.nextSeconds}::int IS NULL THEN NULL
              ELSE now() + make_interval(secs => ${plan.nextSeconds}::int) END,
            "updatedAt" = now()
          WHERE "id" = ${requestId}::uuid AND "state" = ANY(string_to_array(${plan.from.join(",")}, ','))
            AND (NOT ${plan.deadline}::boolean OR "remoteOpenedAt" < now() - interval '240 minutes')
            AND (NOT ${plan.localExpiry}::boolean OR "concludedAt" < now() - interval '48 hours')
            AND (NOT ${plan.downloadWindow}::boolean OR "concludedAt" >= now() - interval '48 hours')
          RETURNING "id"::text AS "id"`;
      } catch (error) {
        if (uniqueViolation(error)) throw new JobRejection(409, "TICKET_CONFLICT");
        throw error;
      }
      if (changed.length === 0) throw new JobRejection(409, "TRANSITION_NOT_ALLOWED");

      if (plan.reservation) {
        await tx.$executeRaw`
          UPDATE "QuotaReservation" SET "outcome" = ${plan.reservation}, "resolvedAt" = now(),
            "suspendedUntil" = CASE WHEN ${plan.suspendSeconds}::int IS NULL THEN NULL
              ELSE now() + make_interval(secs => ${plan.suspendSeconds}::int) END
          WHERE "requestId" = ${requestId}::uuid AND "outcome" = 'RESERVED'`;
      }
      const holding = Prisma.sql`"id" = ${jobId}::uuid AND "state" = 'RUNNING' AND "leaseOwner" = ${lease.owner}
        AND "version" = ${lease.version}::int`;
      const counted = Prisma.sql`jsonb_set(COALESCE("checkpoint", '{}'::jsonb), '{falhas}', to_jsonb(${falhas}::int), true)`;
      let updated: number;
      if (jobPlan.kind === "fail") {
        updated = await tx.$executeRaw`
            UPDATE "Job" SET "state" = 'FAILED', "errorCode" = ${jobPlan.code}, "retryable" = false, "finishedAt" = now(),
              "version" = "version" + 1, "leaseOwner" = NULL, "leaseUntil" = NULL, "updatedAt" = now(),
              "checkpoint" = CASE WHEN ${esgotou}::boolean THEN ${counted} ELSE "checkpoint" END
            WHERE ${holding}`;
      } else {
        const base = Prisma.sql`CASE ${jobPlan.checkpoint}
                WHEN 'reset' THEN '{"polls":0}'::jsonb
                WHEN 'poll' THEN jsonb_set(COALESCE("checkpoint", '{}'::jsonb), '{polls}',
                  to_jsonb(COALESCE(("checkpoint"->>'polls')::int, 0) + 1), true)
                WHEN 'download' THEN jsonb_set(COALESCE("checkpoint", '{}'::jsonb), '{downloadTries}',
                  to_jsonb(COALESCE(("checkpoint"->>'downloadTries')::int, 0) + 1), true)
                ELSE "checkpoint" END`;
        // Contagem aplicada sobre o checkpoint do passo: zera (remove a chave), grava o novo valor ou mantém.
        updated = await tx.$executeRaw`
            UPDATE "Job" SET "state" = 'QUEUED', "leaseOwner" = NULL, "leaseUntil" = NULL,
              "nextAttemptAt" = now() + make_interval(secs => ${jobPlan.seconds}::int),
              "attempts" = GREATEST("attempts" - 1, 0), "step" = ${jobPlan.step},
              "checkpoint" = CASE ${plan.falhas.mode}
                WHEN 'zero' THEN (${base}) - 'falhas'
                WHEN 'count' THEN jsonb_set(COALESCE(${base}, '{}'::jsonb), '{falhas}', to_jsonb(${falhas}::int), true)
                ELSE ${base} END,
              "errorCode" = ${jobPlan.errorCode}, "retryable" = ${jobPlan.retryable}, "updatedAt" = now()
            WHERE ${holding}`;
      }
      if (updated !== 1) throw new Error("Job travado mudou dentro da transação");
      // SPEC 02H: recusa de schema com hash e versão = drift de ingestão (uma vez por etapa, solicitação, bruto,
      // versão e código), no mesmo commit da transição. Sem schemaVersion (worker anterior), nada muda.
      if (plan.drift && body.rejectedSha256 !== undefined) {
        await tx.$executeRaw`
          INSERT INTO "RfbSchemaDrift" ("id", "environment", "baseCnpj", "feed", "etapa", "codigo", "caminho",
            "schemaVersion", "sha256", "requestId")
          SELECT gen_random_uuid(), s."environment", s."baseCnpj", s."feed", 'INGESTAO', ${body.errorCode!},
            ${body.rejectionPath ?? null}, ${body.schemaVersion!}, ${body.rejectedSha256}, s."id"
          FROM "SyncRequest" AS s WHERE s."id" = ${requestId}::uuid
          ON CONFLICT ("etapa", "requestId", "sha256", "schemaVersion", "codigo") DO NOTHING`;
      }
      const http = { httpStatus: body.httpStatus ?? null, motivo: body.motivo ?? null };
      if (esgotou) {
        // 4ª falha seguida: solicitação encerrada (RATE_LIMITED já passou a COTA_ESGOTADA e a reserva a REJECTED).
        await encerrarSolicitacao(tx, jobId, TENTATIVAS_ESGOTADAS);
        await recordEvent(tx, {
          tipo: "CONSULTA_ESTADO", origem: "persistence", codigo: TENTATIVAS_ESGOTADAS, resultado: "FALHA",
          correlationId: correlationOf(request), job: { id: jobId, desde: "remoteOpenedAt" }, ...http,
        });
        await recordEvent(tx, {
          tipo: "JOB_FALHOU", origem: "persistence", codigo: jobPlan.kind === "fail" ? jobPlan.code : TENTATIVAS_ESGOTADAS,
          resultado: "FALHA", correlationId: correlationOf(request), job: { id: jobId, desde: "createdAt" }, ...http,
        });
        return { environment: job.environment, baseCnpj: job.baseCnpj };
      }
      const event = transitionEvent(body, plan);
      // SPEC 06G (sem inundar): POLLED só quando a tripla (código, HTTP, motivo) muda; DOWNLOAD_RETRY quando o código
      // da solicitação ou a tripla do último CONSULTA_ESTADO deste job mudam.
      const news = event !== null && (
        event.dedupe === "none"
        || (event.dedupe === "code" && previous?.errorCode !== plan.errorCode)
        || await eventChanged(tx, jobId, "CONSULTA_ESTADO", { codigo: event.codigo, ...http }));
      if (event && news) {
        await recordEvent(tx, {
          tipo: "CONSULTA_ESTADO", origem: "worker", codigo: event.codigo, resultado: event.resultado,
          correlationId: correlationOf(request), job: { id: jobId, desde: event.timed ? "remoteOpenedAt" : null },
          ...http,
        });
      }
      return { environment: job.environment, baseCnpj: job.baseCnpj };
    }, TX_OPTIONS);
    return reply.send(await readView(jobId, scope.environment, scope.baseCnpj));
  }));
}

interface Plan {
  from: string[]; state: string; ticket: string | null; setEta: boolean; eta: number | null; opened: boolean;
  concluded: boolean; errorCode: string | null; nextSeconds: number | null; deadline: boolean; localExpiry: boolean;
  downloadWindow: boolean;
  reservation: "ACCEPTED" | "UNCERTAIN" | "REJECTED" | null; suspendSeconds: number | null;
  /** Instante explícito de nextAttemptAt (só RFB_TOKEN_COTA_ENCERRADA); vence nextSeconds. */
  nextAt: string | null;
  /** SPEC 02H: grava RfbSchemaDrift (DOWNLOAD_REJECTED de schema com schemaVersion). */
  drift?: boolean;
  /** Falhas seguidas (Job.checkpoint.falhas): conta, zera ou mantém. `cause` = Job.errorCode se a 4ª encerrar. */
  falhas: { mode: "count"; cause: string } | { mode: "zero" | "keep" };
  job: { kind: "fail"; code: string } | {
    kind: "requeue"; seconds: number; step: string; checkpoint: "reset" | "poll" | "download" | "keep";
    errorCode: string | null; retryable: boolean | null;
  };
}

/**
 * SPEC 06F-3: evento de uma transição. OPENED e SITUACAO_CONCLUIDA = SUCESSO; RATE_LIMITED, DOWNLOAD_RETRY e POLLED
 * = PENDENTE; o resto (terminal) = FALHA. Terminal e conclusão medem a duração desde a abertura na Receita.
 * SPEC 06G: POLLED sem HTTP nem motivo continua sem evento; com eles, código = situação e só se a tripla mudar
 * (`dedupe: "triple"`). DOWNLOAD_RETRY: código da solicitação mudou ou tripla mudou (`"code"`, com a tripla em seguida).
 */
function transitionEvent(body: TransitionIn, plan: Plan):
  { codigo: string; resultado: EventResult; timed: boolean; dedupe: "none" | "code" | "triple" } | null {
  const outcome = body.outcome;
  if (outcome === "POLLED") {
    if (body.httpStatus === undefined && body.motivo === undefined) return null;
    return { codigo: body.situacao!, resultado: "PENDENTE", timed: false, dedupe: "triple" };
  }
  const codigo = plan.errorCode ?? outcome;
  if (outcome === "DOWNLOAD_RETRY") return { codigo, resultado: "PENDENTE", timed: false, dedupe: "code" };
  if (outcome === "OPENED") return { codigo, resultado: "SUCESSO", timed: false, dedupe: "none" };
  if (outcome === "SITUACAO_CONCLUIDA") return { codigo, resultado: "SUCESSO", timed: true, dedupe: "none" };
  if (outcome === "RATE_LIMITED") return { codigo, resultado: "PENDENTE", timed: false, dedupe: "none" };
  return { codigo, resultado: "FALHA", timed: plan.job.kind === "fail", dedupe: "none" };
}

/** Tabela única estado × outcome (ADR 006). O UPDATE condicional por `from` é a validação no banco. */
function planTransition(body: TransitionIn): Plan {
  const none = {
    ticket: null, setEta: false, eta: null, opened: false, concluded: false, errorCode: null, nextSeconds: null,
    deadline: false, localExpiry: false, downloadWindow: false,
    reservation: null, suspendSeconds: null, nextAt: null, falhas: { mode: "keep" },
  } as const;
  const eta = body.etaSeconds === undefined || body.etaSeconds < 0 ? null : body.etaSeconds;
  const fail = (code: string) => ({ kind: "fail", code }) as const;
  switch (body.outcome) {
    case "OPENED": {
      const seconds = clampDelay(body.delaySeconds!);
      return {
        ...none, from: OPENING, state: "PENDENTE", ticket: body.ticket!, setEta: true, eta, opened: true,
        nextSeconds: seconds, reservation: "ACCEPTED", falhas: { mode: "zero" },
        job: {
          kind: "requeue", seconds, step: "AGUARDA_SITUACAO", checkpoint: "reset", errorCode: null, retryable: null,
        },
      };
    }
    case "ABERTURA_INCERTA":
      return {
        ...none, from: OPENING, state: "ABERTURA_INCERTA", errorCode: "ABERTURA_INCERTA", reservation: "UNCERTAIN",
        job: fail("ABERTURA_INCERTA"),
      };
    case "OPEN_REJECTED":
      return { ...none, from: OPENING, state: "ERRO", errorCode: body.errorCode!, reservation: "REJECTED", job: fail(body.errorCode!) };
    case "RATE_LIMITED": {
      const seconds = body.retryAfterSeconds!;
      return {
        ...none, from: OPENING, state: "COTA_ESGOTADA", nextSeconds: seconds, reservation: "REJECTED", suspendSeconds: seconds,
        falhas: { mode: "count", cause: RATE_LIMIT_CAUSE },
        job: {
          kind: "requeue", seconds, step: "AGUARDA_COTA", checkpoint: "keep", errorCode: null, retryable: null,
        },
      };
    }
    case "POLLED": {
      const seconds = clampDelay(body.delaySeconds!);
      return {
        ...none, from: POLLING, state: body.situacao!, setEta: true, eta, nextSeconds: seconds,
        // 429 na consulta da situação conta; qualquer outra resposta é progresso e zera.
        falhas: body.httpStatus === 429 ? { mode: "count", cause: RATE_LIMIT_CAUSE } : { mode: "zero" },
        job: {
          kind: "requeue", seconds, step: "AGUARDA_SITUACAO", checkpoint: "poll", errorCode: null, retryable: null,
        },
      };
    }
    case "SITUACAO_CONCLUIDA":
      return {
        ...none, from: POLLING, state: "CONCLUIDA", setEta: true, eta: null, concluded: true, nextSeconds: 0,
        falhas: { mode: "zero" },
        job: {
          kind: "requeue", seconds: 0, step: "AGUARDA_DOWNLOAD", checkpoint: "keep", errorCode: null, retryable: null,
        },
      };
    case "SITUACAO_ERRO":
      return { ...none, from: POLLING, state: "ERRO", setEta: true, errorCode: body.errorCode!, job: fail(body.errorCode!) };
    case "SITUACAO_EXPIRADA":
      return {
        ...none, from: POLLING, state: "EXPIRADA", setEta: true, errorCode: "RFB_SITUACAO_EXPIRADA",
        job: fail("RFB_SITUACAO_EXPIRADA"),
      };
    case "DEADLINE_EXCEEDED":
      return {
        ...none, from: POLLING, state: "ERRO", setEta: true, errorCode: "RFB_PROCESSAMENTO_EXCEDIDO", deadline: true,
        job: fail("RFB_PROCESSAMENTO_EXCEDIDO"),
      };
    case "DOWNLOAD_RETRY": {
      const seconds = Math.min(Math.max(body.delaySeconds!, DOWNLOAD_RETRY_MIN), DOWNLOAD_RETRY_MAX);
      return {
        ...none, from: ["CONCLUIDA"], state: "CONCLUIDA", errorCode: body.errorCode!, nextSeconds: seconds,
        downloadWindow: true,
        falhas: body.errorCode === HOST_NOT_CONFIRMED ? { mode: "keep" } : { mode: "count", cause: body.errorCode! },
        job: {
          kind: "requeue", seconds, step: "AGUARDA_DOWNLOAD", checkpoint: "download",
          errorCode: body.errorCode!, retryable: true,
        },
      };
    }
    case "DOWNLOAD_REJECTED":
      // SPEC 02H: schemaVersion só acompanha a recusa de schema (drift); em outro código = 400.
      if (body.schemaVersion !== undefined && body.errorCode !== SCHEMA_INCOMPATIVEL) throw new JobRejection(400, "INVALID");
      return {
        ...none, from: ["CONCLUIDA"], state: "CONCLUIDA", errorCode: body.errorCode!,
        drift: body.schemaVersion !== undefined,
        job: fail(body.errorCode!),
      };
    case "LOCAL_REJECTED":
      // SPEC 02D (D11) e 06D: recusa local antes de qualquer HTTP de abertura (raiz não numérica, credencial recusada
      // ou indisponível, confirmação vencida). Sem reserva de cota envolvida; tira a solicitação de SOLICITADA.
      if (!LOCAL_REJECTIONS.has(body.errorCode!)) throw new JobRejection(400, "INVALID");
      // liberaEm só acompanha RFB_TOKEN_COTA_ENCERRADA (horário para pedir de novo); em outro código = 400.
      if (body.liberaEm !== undefined && body.errorCode !== TOKEN_COTA_ENCERRADA) throw new JobRejection(400, "INVALID");
      return {
        ...none, from: ["SOLICITADA", "COTA_ESGOTADA"], state: "ERRO", errorCode: body.errorCode!,
        nextAt: body.liberaEm ?? null,
        job: fail(body.errorCode!),
      };
    case "DOWNLOAD_EXPIRED": {
      const localExpiry = body.errorCode === "RFB_DOWNLOAD_PRAZO_EXCEDIDO";
      if (body.errorCode !== "RFB_DOWNLOAD_PRAZO_EXCEDIDO" && body.errorCode !== "RFB_SITUACAO_EXPIRADA") {
        throw new JobRejection(400, "INVALID");
      }
      return {
        ...none, from: ["CONCLUIDA"], state: "EXPIRADA", errorCode: body.errorCode!, localExpiry,
        job: fail(body.errorCode!),
      };
    }
  }
}
