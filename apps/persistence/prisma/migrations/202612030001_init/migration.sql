-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Feed" AS ENUM ('DEBITOS', 'CREDITOS', 'PAGAMENTOS', 'RECOLHIMENTOS');

-- CreateTable
CREATE TABLE "SyncRequest" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "credentialRef" VARCHAR(64) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "ticket" VARCHAR(128),
    "state" VARCHAR(32) NOT NULL,
    "openedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "nextAttemptAt" TIMESTAMPTZ(6),

    CONSTRAINT "SyncRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceBatch" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "schemaVersion" VARCHAR(32) NOT NULL,
    "capturedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generatedAt" TIMESTAMPTZ(6) NOT NULL,
    "recordCount" INTEGER NOT NULL,

    CONSTRAINT "SourceBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SyncRequest_state_nextAttemptAt_idx" ON "SyncRequest"("state", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncRequest_environment_credentialRef_baseCnpj_feed_idempot_key" ON "SyncRequest"("environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "SyncRequest_environment_credentialRef_ticket_key" ON "SyncRequest"("environment", "credentialRef", "ticket");

-- CreateIndex
CREATE UNIQUE INDEX "SourceBatch_requestId_key" ON "SourceBatch"("requestId");

-- AddForeignKey
ALTER TABLE "SourceBatch" ADD CONSTRAINT "SourceBatch_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "SyncRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

