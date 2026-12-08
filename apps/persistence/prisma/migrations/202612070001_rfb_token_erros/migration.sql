-- SPEC 02D-1 · orçamento de tokens da Receita e codigoErro remoto saneado (ADR 013, D5 e D6).
-- Aditiva: uma tabela nova e uma coluna anulável em SyncRequest. Nenhuma linha existente é reescrita.
-- A tabela nunca guarda token, segredo nem client_id: só ambiente, credencial lógica, portador e desfecho.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0010.sql.

-- AlterTable
ALTER TABLE "SyncRequest" ADD COLUMN     "remoteErrorCode" VARCHAR(64);

ALTER TABLE "SyncRequest"
  ADD CONSTRAINT "SyncRequest_remote_error_code_check" CHECK (
    "remoteErrorCode" IS NULL OR "remoteErrorCode" ~ '^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$');

-- CreateTable
CREATE TABLE "RfbTokenReservation" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "credentialRef" VARCHAR(64) NOT NULL,
    "holder" VARCHAR(64) NOT NULL,
    "outcome" VARCHAR(16) NOT NULL DEFAULT 'RESERVED',
    "reservedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RfbTokenReservation_pkey" PRIMARY KEY ("id"),
    -- D1: só ambientes reais pedem token; a demonstração usa o simulador.
    CONSTRAINT "RfbTokenReservation_environment_check" CHECK ("environment" IN ('homologacao', 'producao')),
    CONSTRAINT "RfbTokenReservation_credential_check" CHECK ("credentialRef" ~ '^[A-Za-z0-9._:-]{1,64}$'),
    CONSTRAINT "RfbTokenReservation_holder_check" CHECK ("holder" ~ '^[A-Za-z0-9._:-]{1,64}$'),
    CONSTRAINT "RfbTokenReservation_outcome_check" CHECK ("outcome" IN ('RESERVED', 'ISSUED', 'FAILED')),
    -- Reserva aberta exatamente enquanto não há desfecho.
    CONSTRAINT "RfbTokenReservation_resolved_check" CHECK (("outcome" = 'RESERVED') = ("resolvedAt" IS NULL))
);

-- CreateIndex
CREATE INDEX "RfbTokenReservation_environment_credentialRef_reservedAt_idx" ON "RfbTokenReservation"("environment", "credentialRef", "reservedAt");
