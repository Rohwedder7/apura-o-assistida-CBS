-- SPEC 01B · fila durável de jobs com intenção idempotente, lease e fencing por versão.
-- Aditiva: só cria a tabela "Job"; nenhuma tabela, coluna ou linha existente muda (SyncRequest inalterada).
-- Rascunho gerado com `prisma migrate diff` (nomes de índice do Prisma) e acrescido dos CHECKs abaixo,
-- que o schema.prisma não representa. Atomicidade: transação implícita do Prisma (sem BEGIN/COMMIT, ver ADR 004).
-- Recuperação e rollback manual em docs/decisions/005-jobs-lease.md.

-- CreateTable
CREATE TABLE "Job" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "payloadHash" CHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'QUEUED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseOwner" VARCHAR(64),
    "leaseUntil" TIMESTAMPTZ(6),
    "step" VARCHAR(32),
    "checkpoint" JSONB,
    "stagingSha256" CHAR(64),
    "result" JSONB,
    "errorCode" VARCHAR(64),
    "retryable" BOOLEAN,
    "finishedAt" TIMESTAMPTZ(6),
    "correlationId" VARCHAR(64),
    "syncRequestId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Job_state_check" CHECK ("state" IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED')),
    CONSTRAINT "Job_kind_check" CHECK ("kind" IN ('SYNC_FEED', 'SAP_IMPORT', 'RECONCILIATION')),
    CONSTRAINT "Job_version_check" CHECK ("version" >= 0),
    CONSTRAINT "Job_attempts_check" CHECK ("maxAttempts" >= 1 AND "attempts" >= 0 AND "attempts" <= "maxAttempts"),
    -- Lease existe exatamente quando o job está RUNNING.
    CONSTRAINT "Job_lease_check" CHECK (("state" = 'RUNNING') = ("leaseOwner" IS NOT NULL AND "leaseUntil" IS NOT NULL)),
    CONSTRAINT "Job_lease_null_check" CHECK (("leaseOwner" IS NULL) = ("leaseUntil" IS NULL)),
    -- Estado terminal tem instante de término; FAILED sempre tem código.
    CONSTRAINT "Job_finished_check" CHECK (("state" IN ('SUCCEEDED', 'FAILED')) = ("finishedAt" IS NOT NULL)),
    CONSTRAINT "Job_failed_code_check" CHECK ("state" <> 'FAILED' OR "errorCode" IS NOT NULL),
    -- Somente código estável, nunca texto livre.
    CONSTRAINT "Job_error_code_check" CHECK ("errorCode" IS NULL OR "errorCode" ~ '^[A-Z0-9_]{1,64}$'),
    CONSTRAINT "Job_payload_hash_check" CHECK ("payloadHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "Job_staging_sha256_check" CHECK ("stagingSha256" IS NULL OR "stagingSha256" ~ '^[0-9a-f]{64}$')
);

-- CreateIndex
CREATE UNIQUE INDEX "Job_syncRequestId_key" ON "Job"("syncRequestId");

-- CreateIndex
CREATE INDEX "Job_state_nextAttemptAt_idx" ON "Job"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Job_state_leaseUntil_idx" ON "Job"("state", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "Job_environment_baseCnpj_kind_idempotencyKey_key" ON "Job"("environment", "baseCnpj", "kind", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_syncRequestId_fkey" FOREIGN KEY ("syncRequestId") REFERENCES "SyncRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
