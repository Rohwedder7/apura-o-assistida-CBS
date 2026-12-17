import type { Prisma } from "./generated/client.js";
import { recordEvent } from "./rfbEvents.js";

/**
 * Fencing da promoção (SPEC 01B, ADR 005). Usado dentro da transação de POST /source-batches, depois do
 * advisory lock do escopo: a linha do job fica travada (FOR UPDATE) até o commit, então nenhum claim
 * concorrente consegue tomá-la (o claim usa SKIP LOCKED) nem um worker antigo consegue concluir.
 */
export interface PromotionLease { jobId: string; owner: string; version: number }

export interface LockedJob {
  id: string;
  kind: string;
  environment: string;
  baseCnpj: string;
  syncRequestId: string | null;
  state: string;
  leaseOwner: string | null;
  version: number;
  leaseValid: boolean;
  result: unknown;
  /** SPEC 02H-S4: o reprocessamento confere payload.requestId na promoção. */
  payload: unknown;
}

export const WORKER_ID = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
export const VERSION = { type: "integer", minimum: 0, maximum: 2_147_483_647 } as const;

export const promotionLeaseSchema = {
  type: "object", additionalProperties: false, required: ["jobId", "owner", "version"],
  properties: { jobId: { type: "string", format: "uuid" }, owner: WORKER_ID, version: VERSION },
} as const;

/** Trava a linha do job. clock_timestamp() (e não now(), fixo no início da transação) mede o lease após a espera. */
export async function lockJobForPromotion(tx: Prisma.TransactionClient, jobId: string): Promise<LockedJob | null> {
  const rows = await tx.$queryRaw<LockedJob[]>`
    SELECT "id", "kind", "environment", "baseCnpj", "syncRequestId"::text AS "syncRequestId", "state", "leaseOwner",
           "version", ("leaseUntil" IS NOT NULL AND "leaseUntil" > clock_timestamp()) AS "leaseValid", "result", "payload"
    FROM "Job" WHERE "id" = ${jobId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

export function leaseHolds(job: LockedJob, lease: PromotionLease): boolean {
  return job.state === "RUNNING" && job.leaseOwner === lease.owner && job.version === lease.version && job.leaseValid;
}

export function promotedBatchId(job: LockedJob): string | null {
  const result = job.result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const batchId = (result as Record<string, unknown>).batchId;
  return typeof batchId === "string" ? batchId : null;
}

/**
 * Conclui o job na mesma transação da gravação do lote. A linha já está travada e validada.
 * SPEC 06F-3: grava junto o evento CONSULTA_INGERIDA (job da Receita; demo é ignorado), nunca o id do lote.
 */
export async function finishPromotedJob(
  tx: Prisma.TransactionClient, lease: PromotionLease, batchId: string, correlationId: string,
  httpStatus: number | null = null,
): Promise<void> {
  await finishLeasedJob(tx, lease, { batchId });
  // SPEC 06G: status do GET do arquivo (fora do hash e da identidade do lote).
  await recordEvent(tx, {
    tipo: "CONSULTA_INGERIDA", origem: "worker", codigo: "PROMOVIDA", resultado: "SUCESSO", correlationId,
    job: { id: lease.jobId, desde: "remoteOpenedAt" }, httpStatus,
  });
}

/** Conclui o job travado com `result` (objeto simples) na transação do chamador; SPEC 01B e 03A. */
export async function finishLeasedJob(
  tx: Prisma.TransactionClient, lease: PromotionLease, result: Record<string, string>,
): Promise<void> {
  const updated = await tx.$executeRaw`
    UPDATE "Job" SET "state" = 'SUCCEEDED', "version" = "version" + 1, "leaseOwner" = NULL, "leaseUntil" = NULL,
      "finishedAt" = now(), "result" = ${JSON.stringify(result)}::jsonb, "errorCode" = NULL, "retryable" = NULL,
      "updatedAt" = now()
    WHERE "id" = ${lease.jobId}::uuid AND "state" = 'RUNNING' AND "leaseOwner" = ${lease.owner}
      AND "version" = ${lease.version}::int`;
  if (updated !== 1) throw new Error("Job travado mudou dentro da transação");
}
