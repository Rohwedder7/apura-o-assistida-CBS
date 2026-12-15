-- SPEC 06D (ADR 016) · referência da credencial da Receita no cofre, teste de conexão e host de download.
-- Aditiva: uma tabela nova, uma coluna anulável em "SyncRequest" e um valor novo admitido em "Job"."kind".
-- "RfbCredential" nunca guarda client_id completo, client_secret ou token: só a referência derivada (rfb- + 32 hex),
-- os quatro últimos caracteres do client_id e o estado. "CompanyApiKey" fica intacta.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0013.sql.

-- CreateTable
CREATE TABLE "RfbCredential" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "credentialRef" VARCHAR(64) NOT NULL,
    "clientIdLast4" VARCHAR(4) NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'GRAVANDO',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RfbCredential_pkey" PRIMARY KEY ("id"),
    -- Único ambiente documentado pela Receita; homologação exige migration nova.
    CONSTRAINT "RfbCredential_environment_check" CHECK ("environment" = 'producao'),
    CONSTRAINT "RfbCredential_ref_check" CHECK ("credentialRef" ~ '^rfb-[0-9a-f]{32}$'),
    CONSTRAINT "RfbCredential_last4_check" CHECK (char_length("clientIdLast4") BETWEEN 1 AND 4),
    CONSTRAINT "RfbCredential_state_check" CHECK ("state" IN ('GRAVANDO', 'ATIVA', 'REVOGADA')),
    CONSTRAINT "RfbCredential_revoked_check" CHECK (("state" = 'REVOGADA') = ("revokedAt" IS NOT NULL))
);

-- Uma credencial ATIVA por empresa e ambiente.
CREATE UNIQUE INDEX "RfbCredential_one_active_key" ON "RfbCredential"("companyId", "environment") WHERE "state" = 'ATIVA';
CREATE INDEX "RfbCredential_credentialRef_state_idx" ON "RfbCredential"("credentialRef", "state");

-- AddForeignKey
ALTER TABLE "RfbCredential" ADD CONSTRAINT "RfbCredential_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RfbCredential" ADD CONSTRAINT "RfbCredential_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Teste de conexão (pedido de token) como job de uma tentativa.
ALTER TABLE "Job" DROP CONSTRAINT "Job_kind_check";
ALTER TABLE "Job" ADD CONSTRAINT "Job_kind_check" CHECK ("kind" IN ('SYNC_FEED', 'SAP_IMPORT', 'RECONCILIATION', 'RFB_TOKEN_TEST'));

-- Só o hostname validado do link de download (nunca a URL assinada).
ALTER TABLE "SyncRequest" ADD COLUMN "downloadHost" VARCHAR(253);
ALTER TABLE "SyncRequest" ADD CONSTRAINT "SyncRequest_download_host_check" CHECK (
    "downloadHost" IS NULL OR "downloadHost" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$');
