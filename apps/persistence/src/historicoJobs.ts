import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { canonicalJson, jobPayloadHash } from "./canonical.js";
import { pa, Rejection, SOURCE_BATCH_LOCK } from "./coverage.js";
import {
  assertTicket, DOCUMENT_COLUMNS, type HistoricoFeed, type HistoricoIn, historicoOf, historicoSchema, type ParityFact,
  writeHistorico,
} from "./historico.js";
import { correlationOf, JobRejection, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { leaseHolds, lockJobForPromotion, type LockedJob, promotedBatchId, promotionLeaseSchema, VERSION, WORKER_ID } from "./lease.js";
import { recordEvent } from "./rfbEvents.js";

/**
 * SPEC 02H-S3/S4/S5 · jobs e leituras do histórico tipado. Nada aqui chama a Receita.
 *
 * - Backfill (S3): um job RFB_BACKFILL por lote oficial (`schemaVersion` rfb-*) sem RfbArquivo, chave
 *   `backfill:{batchId}:{falhas anteriores + 1}`. O worker relê o bruto pelo rawRef, confere o hash, valida pelo schema
 *   DO LOTE e devolve o histórico; aqui a paridade é conferida contra os RfbFactVersion DAQUELE lote e a gravação usa
 *   knownAt = SourceBatch.capturedAt e escritaPor BACKFILL (mesma transação que conclui o job). RfbArquivo já gravado =
 *   só conclui. Divergência = drift BACKFILL PARIDADE_DIVERGENTE e job FAILED (terminal), nada gravado.
 * - Reprocessamento (S4): um job RFB_REPROCESS por (solicitação, schema vigente), chave `reproc:{requestId}:{schema}`,
 *   elegível se o SYNC_FEED terminou FAILED com ARQUIVO_SCHEMA_INCOMPATIVEL, rejectedSha256 e sem lote. A promoção vai
 *   pela rota do lote com o lease deste job (batches.ts). Ainda incompatível = drift REPROCESSAMENTO e job SUCCEEDED com
 *   {codigo, rejectionPath, schemaVersion}.
 * - Status (S3/S5): pendências, conclusões por escrita, drift e paridade EAV × tipado; só contagens e IDs.
 * - Leitura vigente (S5): registros de documento vigentes no corte de conhecimento, pela regra registrada na SPEC
 *   (maior atualizacao; empate = menor knownAt, depois menor versão do lote; valorHash divergente no empate = conflito).
 *   Os relatórios continuam no EAV (troca na 04E).
 * Nunca devolve NI, chave de acesso fora do registro de documento, rawRef em leitura pública ou corpo do arquivo.
 */

const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const correlationId = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const schemaVersion = { type: "string", pattern: "^[A-Za-z0-9._-]{1,32}$" } as const;
const code = { type: "string", pattern: "^[A-Z0-9_]{1,64}$" } as const;
const pointer = { type: "string", maxLength: 160, pattern: "^(/[A-Za-z0-9_-]{1,64}){1,16}$" } as const;
const HISTORY_LOCK = 727020;
const TX = { maxWait: 10_000, timeout: 15_000 } as const;
const WRITE_TX = { maxWait: 10_000, timeout: 30_000 } as const;
const BODY_LIMIT = 16 * 1024 * 1024;
const MAX_JOBS = 200;
const MAX_IDS = 100;
const CURRENT_MAX = 1000;
export const BACKFILL = "RFB_BACKFILL";
export const REPROCESS = "RFB_REPROCESS";
const SCHEMA_INCOMPATIVEL = "ARQUIVO_SCHEMA_INCOMPATIVEL";
const OFFICIAL = "rfb-%";

const backfillJobsBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"],
  properties: { environment, baseCnpj, correlationId, limit: { type: "integer", minimum: 1, maximum: MAX_JOBS } },
} as const;
const reprocessBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "jobId", "schemaVersions"],
  properties: {
    environment, baseCnpj, jobId: uuid, correlationId,
    schemaVersions: {
      type: "object", additionalProperties: false, required: ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"],
      properties: { DEBITOS: schemaVersion, CREDITOS: schemaVersion, PAGAMENTOS: schemaVersion, RECOLHIMENTOS: schemaVersion },
    },
  },
} as const;
const holderBody = {
  type: "object", additionalProperties: false, required: ["leaseOwner", "version"],
  properties: { leaseOwner: WORKER_ID, version: VERSION },
} as const;
const driftBody = {
  type: "object", additionalProperties: false, required: ["leaseOwner", "version", "codigo"],
  properties: { leaseOwner: WORKER_ID, version: VERSION, codigo: code, caminho: pointer },
} as const;
const backfillBody = {
  type: "object", additionalProperties: false, required: ["lease", "batchId", "historico"],
  properties: { lease: promotionLeaseSchema, batchId: uuid, historico: historicoSchema },
} as const;
const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = { type: "object", required: ["environment", "baseCnpj"], properties: { environment, baseCnpj } } as const;

type Feed = HistoricoFeed;
interface Holder { leaseOwner: string; version: number }

/** Lê `payload.<name>` como texto (job reclamado pelo lease; payload gravado por esta mesma rota). */
function payloadText(job: { payload: unknown }, name: string): string | null {
  const payload = job.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>)[name];
  return typeof value === "string" ? value : null;
}

/** Job do histórico travado e com lease vigente (kind conferido). */
async function leasedHistoryJob(tx: Prisma.TransactionClient, id: string, holder: Holder): Promise<LockedJob> {
  const job = await lockJobForPromotion(tx, id);
  if (!job || (job.kind !== BACKFILL && job.kind !== REPROCESS)) throw new JobRejection(404, "NOT_FOUND");
  if (!leaseHolds(job, { jobId: id, owner: holder.leaseOwner, version: holder.version })) {
    throw new JobRejection(409, "LEASE_LOST");
  }
  return job;
}

interface BatchRow {
  id: string; requestId: string; environment: string; baseCnpj: string; origin: string; sha256: string;
  schemaVersion: string; recordCount: number; generatedAt: Date; rawRef: string | null;
}

async function batchOf(tx: Prisma.TransactionClient | PrismaClient, id: string): Promise<BatchRow | null> {
  return tx.sourceBatch.findUnique({
    where: { id },
    select: {
      id: true, requestId: true, environment: true, baseCnpj: true, origin: true, sha256: true, schemaVersion: true,
      recordCount: true, generatedAt: true, rawRef: true,
    },
  });
}

async function insertJob(
  tx: Prisma.TransactionClient, kind: string, scope: { environment: string; baseCnpj: string }, key: string,
  payload: Record<string, string>, correlation: string,
): Promise<{ id: string; created: boolean }> {
  const hash = jobPayloadHash(payload, null);
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO "Job" ("id", "kind", "environment", "baseCnpj", "idempotencyKey", "payloadHash", "payload", "maxAttempts",
      "correlationId", "nextAttemptAt", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), ${kind}, ${scope.environment}, ${scope.baseCnpj}, ${key}, ${hash},
      ${canonicalJson(payload)}::jsonb, 5, ${correlation}, now(), now(), now())
    ON CONFLICT DO NOTHING
    RETURNING "id"::text AS "id"`;
  if (inserted.length === 1) return { id: inserted[0].id, created: true };
  const [existing] = await tx.$queryRaw<{ id: string; payloadHash: string }[]>`
    SELECT "id"::text AS "id", "payloadHash" FROM "Job"
    WHERE "environment" = ${scope.environment} AND "baseCnpj" = ${scope.baseCnpj} AND "kind" = ${kind}
      AND "idempotencyKey" = ${key}`;
  if (!existing || existing.payloadHash !== hash) throw new JobRejection(409, "IDEMPOTENCY_CONFLICT");
  return { id: existing.id, created: false };
}

/** Drift do histórico (etapa BACKFILL ou REPROCESSAMENTO), uma vez por identidade. */
async function recordDrift(
  tx: Prisma.TransactionClient, etapa: "BACKFILL" | "REPROCESSAMENTO", requestId: string, batchId: string | null,
  codigo: string, caminho: string | null, version: string, sha256: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "RfbSchemaDrift" ("id", "environment", "baseCnpj", "feed", "etapa", "codigo", "caminho", "schemaVersion",
      "sha256", "requestId", "batchId")
    SELECT gen_random_uuid(), s."environment", s."baseCnpj", s."feed", ${etapa}, ${codigo}, ${caminho}, ${version},
      ${sha256}, s."id", ${batchId}::uuid
    FROM "SyncRequest" AS s WHERE s."id" = ${requestId}::uuid
    ON CONFLICT ("etapa", "requestId", "sha256", "schemaVersion", "codigo") DO NOTHING`;
}

/** Encerra o job do histórico travado: FAILED terminal (backfill) ou SUCCEEDED com result (reprocessamento). */
async function closeJob(
  tx: Prisma.TransactionClient, job: LockedJob, outcome: { failed: string } | { result: Record<string, unknown> },
): Promise<void> {
  const holding = Prisma.sql`"id" = ${job.id}::uuid AND "state" = 'RUNNING' AND "leaseOwner" = ${job.leaseOwner}
    AND "version" = ${job.version}::int`;
  const updated = "failed" in outcome
    ? await tx.$executeRaw`
        UPDATE "Job" SET "state" = 'FAILED', "errorCode" = ${outcome.failed}, "retryable" = false, "finishedAt" = now(),
          "version" = "version" + 1, "leaseOwner" = NULL, "leaseUntil" = NULL, "updatedAt" = now()
        WHERE ${holding}`
    : await tx.$executeRaw`
        UPDATE "Job" SET "state" = 'SUCCEEDED', "result" = ${canonicalJson(outcome.result)}::jsonb, "errorCode" = NULL,
          "retryable" = NULL, "finishedAt" = now(), "version" = "version" + 1, "leaseOwner" = NULL, "leaseUntil" = NULL,
          "updatedAt" = now()
        WHERE ${holding}`;
  if (updated !== 1) throw new Error("Job travado mudou dentro da transação");
}

const COUNT_STATES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED"] as const;
const typedTable = (feed: "DEBITOS" | "CREDITOS") => (feed === "DEBITOS" ? "RfbDebitoVersao" : "RfbCreditoVersao");
const quoted = (name: string) => `"${name}"`;

/** Linhas (métrica, valor) de cada registro tipado: texto constante do código (Prisma.raw nunca recebe entrada). */
function unpivot(feed: "DEBITOS" | "CREDITOS"): Prisma.Sql {
  return Prisma.raw(DOCUMENT_COLUMNS[feed].map(([metric, column]) => `('${metric}', t.${quoted(column)})`).join(", "));
}

export function registerHistoricoJobRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/rfb-history";

  /** JobRejection/Rejection viram {code, correlationId}; o resto vai ao errorHandler da rota. */
  const handle = async (request: FastifyRequest, reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof JobRejection || error instanceof Rejection) return sendError(request, reply, error.status, error.code);
      throw error;
    }
  };

  // ---- S3 · cria os jobs de backfill do escopo ----
  server.post<{ Body: { environment: string; baseCnpj: string; correlationId?: string; limit?: number } }>(
    `${base}/backfill-jobs`, {
      errorHandler: jobErrorHandler, preValidation: strictJobBody(backfillJobsBody), schema: { body: backfillJobsBody },
    }, (request, reply) => handle(request, reply, async () => {
      const { environment: env, baseCnpj: root, limit = MAX_JOBS } = request.body;
      const correlation = correlationOf(request);
      const outcome = await prisma.$transaction(async (tx) => {
        // Serializa pedidos do mesmo escopo: a contagem de falhas e a chave não correm entre duas transações.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${HISTORY_LOCK}::int4, hashtext(${`${env}|${root}`}))`;
        const pending = await tx.$queryRaw<{ id: string; falhas: number }[]>`
          SELECT b."id"::text AS "id",
            (SELECT count(*) FROM "Job" AS j WHERE j."kind" = ${BACKFILL} AND j."environment" = ${env}
              AND j."baseCnpj" = ${root} AND j."state" = 'FAILED' AND j."payload" ->> 'batchId' = b."id"::text)::int AS "falhas"
          FROM "SourceBatch" AS b
          WHERE b."environment" = ${env} AND b."baseCnpj" = ${root} AND b."schemaVersion" LIKE ${OFFICIAL}
            AND NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id")
          ORDER BY b."origin", b."version"
          LIMIT ${limit + 1}`;
        const jobs = [];
        for (const batch of pending.slice(0, limit)) {
          const job = await insertJob(tx, BACKFILL, { environment: env, baseCnpj: root },
            `backfill:${batch.id}:${batch.falhas + 1}`, { batchId: batch.id }, correlation);
          jobs.push({ jobId: job.id, batchId: batch.id, created: job.created });
        }
        return { jobs, restantes: pending.length > limit };
      }, TX);
      return reply.code(outcome.jobs.some((job) => job.created) ? 202 : 200).send(outcome);
    }));

  // ---- S4 · pede o reprocessamento de uma solicitação recusada por schema ----
  server.post<{ Body: { environment: string; baseCnpj: string; jobId: string; schemaVersions: Record<Feed, string>;
    correlationId?: string } }>(`${base}/reprocess-jobs`, {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(reprocessBody), schema: { body: reprocessBody },
  }, (request, reply) => handle(request, reply, async () => {
    const { environment: env, baseCnpj: root, jobId, schemaVersions } = request.body;
    const correlation = correlationOf(request);
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${HISTORY_LOCK}::int4, hashtext(${`${env}|${root}`}))`;
      const [row] = await tx.$queryRaw<{ requestId: string; feed: Feed; jobState: string; errorCode: string | null;
        rejectedSha256: string | null; hasBatch: boolean }[]>`
        SELECT s."id"::text AS "requestId", s."feed"::text AS "feed", j."state" AS "jobState", s."errorCode",
          s."rejectedSha256", EXISTS (SELECT 1 FROM "SourceBatch" AS b WHERE b."requestId" = s."id") AS "hasBatch"
        FROM "Job" AS j JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"
        WHERE j."id" = ${jobId}::uuid AND j."kind" = 'SYNC_FEED' AND j."environment" = ${env} AND j."baseCnpj" = ${root}
          AND s."environment" = ${env} AND s."baseCnpj" = ${root}`;
      if (!row) throw new JobRejection(404, "NOT_FOUND");
      const version = schemaVersions[row.feed];
      const key = `reproc:${row.requestId}:${version}`;
      // Repetir o pedido no mesmo schema devolve o mesmo job (inclusive já concluído), antes da elegibilidade.
      const [existing] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS "id" FROM "Job" WHERE "environment" = ${env} AND "baseCnpj" = ${root}
          AND "kind" = ${REPROCESS} AND "idempotencyKey" = ${key}`;
      if (existing) return { jobId: existing.id, requestId: row.requestId, schemaVersion: version, created: false };
      const eligible = row.jobState === "FAILED" && row.errorCode === SCHEMA_INCOMPATIVEL && row.rejectedSha256 !== null
        && !row.hasBatch;
      if (!eligible) throw new JobRejection(409, "NAO_ELEGIVEL");
      const job = await insertJob(tx, REPROCESS, { environment: env, baseCnpj: root }, key,
        { requestId: row.requestId, schemaVersion: version }, correlation);
      return { jobId: job.id, requestId: row.requestId, schemaVersion: version, created: job.created };
    }, TX);
    return reply.code(outcome.created ? 202 : 200).send(outcome);
  }));

  // ---- S3/S4 · contexto do job reclamado (só com o lease vigente) ----
  server.post<{ Params: { id: string }; Body: Holder }>(`${base}/jobs/:id/context`, {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(holderBody), schema: { params: idParams, body: holderBody },
  }, (request, reply) => handle(request, reply, async () => {
    const context = await prisma.$transaction(async (tx) => {
      const job = await leasedHistoryJob(tx, request.params.id, request.body);
      if (job.kind === BACKFILL) {
        const batch = await batchOf(tx, payloadText(job, "batchId") ?? "00000000-0000-0000-0000-000000000000");
        if (!batch || batch.environment !== job.environment || batch.baseCnpj !== job.baseCnpj) {
          throw new JobRejection(409, "SCOPE_MISMATCH");
        }
        const sync = await tx.syncRequest.findUnique({ where: { id: batch.requestId }, select: { ticket: true } });
        return {
          kind: BACKFILL, batchId: batch.id, requestId: batch.requestId, feed: batch.origin.replace(/^RFB_/, ""),
          rawRef: batch.rawRef, sha256: batch.sha256, schemaVersion: batch.schemaVersion, ticket: sync?.ticket ?? null,
        };
      }
      const requestId = payloadText(job, "requestId");
      const sync = requestId === null ? null : await tx.syncRequest.findUnique({
        where: { id: requestId },
        select: { id: true, environment: true, baseCnpj: true, feed: true, rejectedSha256: true, rejectionPath: true, ticket: true },
      });
      if (!sync || sync.environment !== job.environment || sync.baseCnpj !== job.baseCnpj) {
        throw new JobRejection(409, "SCOPE_MISMATCH");
      }
      return {
        kind: REPROCESS, requestId: sync.id, feed: sync.feed, rejectedSha256: sync.rejectedSha256,
        rejectionPath: sync.rejectionPath, schemaVersion: payloadText(job, "schemaVersion"), ticket: sync.ticket,
      };
    }, TX);
    return reply.send(context);
  }));

  // ---- S3/S4 · desfecho terminal sem gravação (bruto ausente, hash, schema, arquivo ainda incompatível) ----
  server.post<{ Params: { id: string }; Body: Holder & { codigo: string; caminho?: string } }>(`${base}/jobs/:id/drift`, {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(driftBody), schema: { params: idParams, body: driftBody },
  }, (request, reply) => handle(request, reply, async () => {
    const { codigo, caminho = null } = request.body;
    const correlation = correlationOf(request);
    const etapa = await prisma.$transaction(async (tx) => {
      const job = await leasedHistoryJob(tx, request.params.id, request.body);
      if (job.kind === BACKFILL) {
        const batch = await batchOf(tx, payloadText(job, "batchId") ?? "00000000-0000-0000-0000-000000000000");
        if (!batch || batch.environment !== job.environment || batch.baseCnpj !== job.baseCnpj) {
          throw new JobRejection(409, "SCOPE_MISMATCH");
        }
        await recordDrift(tx, "BACKFILL", batch.requestId, batch.id, codigo, caminho, batch.schemaVersion, batch.sha256);
        await closeJob(tx, job, { failed: codigo });
        return "BACKFILL";
      }
      const requestId = payloadText(job, "requestId");
      const version = payloadText(job, "schemaVersion");
      const sync = requestId === null ? null : await tx.syncRequest.findUnique({
        where: { id: requestId }, select: { environment: true, baseCnpj: true, rejectedSha256: true },
      });
      if (!sync || version === null || sync.rejectedSha256 === null || sync.environment !== job.environment
        || sync.baseCnpj !== job.baseCnpj) {
        throw new JobRejection(409, "SCOPE_MISMATCH");
      }
      await recordDrift(tx, "REPROCESSAMENTO", requestId!, null, codigo, caminho, version, sync.rejectedSha256);
      await closeJob(tx, job, { result: { codigo, rejectionPath: caminho, schemaVersion: version } });
      // SPEC 02H-S4: trilha do reprocessamento com tipo existente e código novo (ambiente real; demo é ignorado).
      await recordEvent(tx, {
        tipo: "CONSULTA_ESTADO", origem: "worker", codigo: "REPROCESSAMENTO_INCOMPATIVEL", resultado: "FALHA",
        correlationId: correlation, job: { id: job.id, desde: "createdAt" },
      });
      return "REPROCESSAMENTO";
    }, TX);
    return reply.send({ etapa, codigo });
  }));

  // ---- S3 · grava o histórico de um lote já promovido ----
  server.post<{ Body: { lease: { jobId: string; owner: string; version: number }; batchId: string; historico: HistoricoIn } }>(
    `${base}/backfill`, {
      bodyLimit: BODY_LIMIT, errorHandler: jobErrorHandler, preValidation: strictJobBody(backfillBody),
      schema: { body: backfillBody },
    }, (request, reply) => handle(request, reply, async () => {
      const { lease, batchId, historico } = request.body;
      const found = await batchOf(prisma, batchId);
      if (!found) throw new JobRejection(404, "NOT_FOUND");
      const feed = found.origin.replace(/^RFB_/, "") as Feed;
      const result = await prisma.$transaction(async (tx) => {
        // Mesmo lock da promoção do escopo (batches.ts): o histórico nunca corre com outra escrita de fatos do feed.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SOURCE_BATCH_LOCK}::int4, hashtext(${`${found.environment}|${found.baseCnpj}|${found.origin}`}))`;
        const job = await lockJobForPromotion(tx, lease.jobId);
        if (!job) throw new JobRejection(409, "LEASE_LOST");
        if (job.kind !== BACKFILL || payloadText(job, "batchId") !== batchId || job.environment !== found.environment
          || job.baseCnpj !== found.baseCnpj || !found.schemaVersion.startsWith("rfb-")) {
          throw new JobRejection(409, "SCOPE_MISMATCH");
        }
        const exists = await tx.rfbArquivo.findUnique({ where: { batchId }, select: { batchId: true } });
        if (job.state === "SUCCEEDED") {
          if (exists && promotedBatchId(job) === batchId) return { status: 200, body: { batchId, resultado: "EXISTENTE" } };
          throw new JobRejection(409, "LEASE_LOST");
        }
        if (!leaseHolds(job, lease)) throw new JobRejection(409, "LEASE_LOST");
        if (exists) {
          await closeJob(tx, job, { result: { batchId } });
          return { status: 200, body: { batchId, resultado: "EXISTENTE" } };
        }
        const facts = await tx.rfbFactVersion.findMany({
          where: { batchId }, select: { itemKey: true, pa: true, metric: true, amount: true, valueSource: true, originAt: true },
        });
        const parity: ParityFact[] = facts.map((fact) => ({ ...fact, amount: fact.amount.toFixed(2) }));
        const sync = await tx.syncRequest.findUnique({ where: { id: found.requestId }, select: { ticket: true } });
        let checked;
        try {
          checked = historicoOf(feed, historico, {
            recordCount: found.recordCount, baseCnpj: found.baseCnpj, generatedAt: found.generatedAt.toISOString(),
          }, parity);
          assertTicket(checked, sync?.ticket ?? null);
        } catch (error) {
          if (!(error instanceof Rejection) || error.code !== "HISTORICO_DIVERGENTE") throw error;
          await recordDrift(tx, "BACKFILL", found.requestId, batchId, "PARIDADE_DIVERGENTE", null, found.schemaVersion,
            found.sha256);
          await closeJob(tx, job, { failed: "PARIDADE_DIVERGENTE" });
          return { status: 200, body: { batchId, resultado: "DRIFT", codigo: "PARIDADE_DIVERGENTE" } };
        }
        await writeHistorico(tx, { environment: found.environment, baseCnpj: found.baseCnpj, feed }, {
          batchId, knownAt: Prisma.sql`(SELECT "capturedAt" FROM "SourceBatch" WHERE "id" = ${batchId}::uuid)`,
          schemaVersion: found.schemaVersion, sha256: found.sha256, escritaPor: "BACKFILL",
        }, checked, found.recordCount);
        await closeJob(tx, job, { result: { batchId } });
        return { status: 201, body: { batchId, resultado: "GRAVADO" } };
      }, WRITE_TX);
      return reply.code(result.status).send(result.body);
    }));

  // ---- S3/S5 · pendências, conclusões, drift e paridade EAV × tipado (só contagens e IDs) ----
  server.get<{ Querystring: { environment: string; baseCnpj: string } }>(`${base}/status`, {
    errorHandler: jobErrorHandler, schema: { querystring: scopeQuery },
  }, async (request) => {
    const { environment: env, baseCnpj: root } = request.query;
    return prisma.$transaction(async (tx) => {
      const pendingWhere = Prisma.sql`b."environment" = ${env} AND b."baseCnpj" = ${root}
        AND b."schemaVersion" LIKE ${OFFICIAL} AND NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id")`;
      const [{ total }] = await tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS "total" FROM "SourceBatch" AS b WHERE ${pendingWhere}`;
      const ids = await tx.$queryRaw<{ id: string }[]>`
        SELECT b."id"::text AS "id" FROM "SourceBatch" AS b WHERE ${pendingWhere}
        ORDER BY b."origin", b."version" LIMIT ${MAX_IDS}`;
      const written = await tx.$queryRaw<{ escritaPor: string; n: number }[]>`
        SELECT "escritaPor", count(*)::int AS "n" FROM "RfbArquivo" WHERE "environment" = ${env} AND "baseCnpj" = ${root}
        GROUP BY "escritaPor"`;
      const jobs = await tx.$queryRaw<{ kind: string; state: string; n: number }[]>`
        SELECT "kind", "state", count(*)::int AS "n" FROM "Job"
        WHERE "environment" = ${env} AND "baseCnpj" = ${root} AND "kind" IN (${BACKFILL}, ${REPROCESS})
        GROUP BY "kind", "state"`;
      const drift = await tx.$queryRaw<{ etapa: string; codigo: string; total: number }[]>`
        SELECT "etapa", "codigo", count(*)::int AS "total" FROM "RfbSchemaDrift"
        WHERE "environment" = ${env} AND "baseCnpj" = ${root}
        GROUP BY "etapa", "codigo" ORDER BY "etapa", "codigo"`;
      // Paridade por lote com histórico: (métrica, quantidade, soma) do EAV contra o vetor tipado desdobrado.
      const typed = Prisma.sql`
        SELECT t."batchId", v."metric", count(*)::int AS "n", sum(COALESCE(v."amount", 0)) AS "total"
        FROM "RfbDebitoVersao" AS t CROSS JOIN LATERAL (VALUES ${unpivot("DEBITOS")}) AS v("metric", "amount")
        WHERE t."environment" = ${env} AND t."baseCnpj" = ${root} GROUP BY 1, 2
        UNION ALL
        SELECT t."batchId", v."metric", count(*)::int, sum(COALESCE(v."amount", 0))
        FROM "RfbCreditoVersao" AS t CROSS JOIN LATERAL (VALUES ${unpivot("CREDITOS")}) AS v("metric", "amount")
        WHERE t."environment" = ${env} AND t."baseCnpj" = ${root} GROUP BY 1, 2
        UNION ALL
        SELECT t."batchId", CASE WHEN t."feed" = 'PAGAMENTOS' THEN 'PAGAMENTO_' ELSE 'RECOLHIMENTO_' END || v."suffix",
          count(*)::int, sum(v."amount")
        FROM "RfbDarfComposicao" AS t CROSS JOIN LATERAL (VALUES ('PRINCIPAL', t."principal"), ('MULTA', t."multa"),
          ('JUROS', t."juros"), ('TOTAL', t."total")) AS v("suffix", "amount")
        WHERE t."environment" = ${env} AND t."baseCnpj" = ${root} GROUP BY 1, 2`;
      const facts = Prisma.sql`
        SELECT f."batchId", f."metric", count(*)::int AS "n", sum(f."amount") AS "total"
        FROM "RfbFactVersion" AS f JOIN "RfbArquivo" AS a ON a."batchId" = f."batchId"
        WHERE a."environment" = ${env} AND a."baseCnpj" = ${root} GROUP BY 1, 2`;
      const [{ conferidos }] = await tx.$queryRaw<{ conferidos: number }[]>`
        SELECT count(*)::int AS "conferidos" FROM "RfbArquivo" WHERE "environment" = ${env} AND "baseCnpj" = ${root}`;
      const divergent = await tx.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT COALESCE(e."batchId", t."batchId")::text AS "id"
        FROM (${facts}) AS e FULL OUTER JOIN (${typed}) AS t ON t."batchId" = e."batchId" AND t."metric" = e."metric"
        WHERE e."n" IS DISTINCT FROM t."n" OR e."total" IS DISTINCT FROM t."total"
        ORDER BY 1`;
      const byKind = (kind: string) => Object.fromEntries(COUNT_STATES.map((state) => [state,
        jobs.find((row) => row.kind === kind && row.state === state)?.n ?? 0]));
      const writtenBy = (escrita: string) => written.find((row) => row.escritaPor === escrita)?.n ?? 0;
      return {
        pendentes: { total, loteIds: ids.map((row) => row.id) },
        concluidos: { INGESTAO: writtenBy("INGESTAO"), BACKFILL: writtenBy("BACKFILL"), REPROCESSAMENTO: writtenBy("REPROCESSAMENTO") },
        jobs: { [BACKFILL]: byKind(BACKFILL), [REPROCESS]: byKind(REPROCESS) },
        drift,
        paridade: { conferidos, divergentes: divergent.length, loteIds: divergent.slice(0, MAX_IDS).map((row) => row.id) },
      };
    }, { maxWait: 10_000, timeout: 15_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  });

  // ---- S5 · registros de documento vigentes no corte de conhecimento (tabelas tipadas) ----
  server.get<{ Querystring: { environment: string; baseCnpj: string; feed: "DEBITOS" | "CREDITOS"; pa: string;
    corteConhecimento?: string; after?: string; limit: number } }>(`${base}/current`, {
    errorHandler: jobErrorHandler,
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "feed", "pa"],
        properties: {
          environment, baseCnpj, pa, feed: { type: "string", enum: ["DEBITOS", "CREDITOS"] },
          corteConhecimento: { type: "string", format: "date-time" },
          after: { type: "string", minLength: 1, maxLength: 128 },
          limit: { type: "integer", minimum: 1, maximum: CURRENT_MAX, default: 500 },
        },
      },
    },
  }, async (request, reply) => {
    const { environment: env, baseCnpj: root, feed, pa: period, corteConhecimento, after, limit } = request.query;
    let corte = Prisma.sql`now()`;
    if (corteConhecimento !== undefined) {
      const [row] = await prisma.$queryRaw<{ future: boolean }[]>`SELECT ${corteConhecimento}::timestamptz > now() AS "future"`;
      if (row.future) return sendError(request, reply, 409, "CUTOFF_IN_FUTURE");
      corte = Prisma.sql`${corteConhecimento}::timestamptz`;
    }
    const columns = DOCUMENT_COLUMNS[feed].map(([, column]) => column);
    const table = Prisma.raw(quoted(typedTable(feed)));
    const values = Prisma.raw(columns.map((column) => `t.${quoted(column)}::text AS ${quoted(column)}`).join(", "));
    const keyset = after === undefined ? Prisma.empty : Prisma.sql`AND t."itemKey" > ${after}`;
    const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM (
        SELECT DISTINCT ON (t."itemKey") t."itemKey", t."pa", t."origem", t."documento", t."chave",
          to_char(t."atualizacao" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "atualizacao",
          to_char(t."knownAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "knownAt",
          t."batchId"::text AS "loteId", b."version" AS "loteVersao", a."escritaPor", ${values},
          (min(t."valorHash") OVER empate <> max(t."valorHash") OVER empate) AS "conflitoVersao"
        FROM ${table} AS t
        JOIN "SourceBatch" AS b ON b."id" = t."batchId" AND b."environment" = ${env} AND b."baseCnpj" = ${root}
        JOIN "RfbArquivo" AS a ON a."batchId" = t."batchId"
        WHERE t."environment" = ${env} AND t."baseCnpj" = ${root} AND t."pa" = ${period} AND t."knownAt" <= ${corte} ${keyset}
        WINDOW empate AS (PARTITION BY t."itemKey", t."atualizacao")
        ORDER BY t."itemKey", t."atualizacao" DESC, t."knownAt" ASC, b."version" ASC
      ) AS v
      ORDER BY v."itemKey"
      LIMIT ${limit + 1}`;
    const registros = rows.slice(0, limit).map((row) => {
      const valores = Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));
      const { itemKey, pa: rowPa, origem, documento, chave, atualizacao, knownAt, loteId, loteVersao, escritaPor,
        conflitoVersao } = row;
      return { itemKey, pa: rowPa, origem, documento, chave, atualizacao, knownAt, loteId, loteVersao, escritaPor, valores,
        conflitoVersao };
    });
    return { registros, nextAfter: rows.length > limit ? registros[registros.length - 1].itemKey : null };
  });
}
