-- SPEC 02A · cota de abertura na Receita e estados da sincronização (ADR 006).
-- Aditiva: 3 colunas anuláveis em SyncRequest, CHECKs de estado/coerência e a tabela QuotaReservation.
-- Nenhuma linha existente é reescrita; estados legados DONE e PENDING (anteriores à 02A) continuam admitidos.
-- Rascunho gerado com `prisma migrate diff` (nomes do Prisma) e acrescido da guarda, dos CHECKs e do índice único
-- parcial, que o schema.prisma não representa. Atomicidade: transação implícita do Prisma (sem BEGIN/COMMIT, ADR 004).
-- Recuperação: `prisma migrate resolve --rolled-back 202612040004_cota_sync_estados`; rollback manual no ADR 006.

-- Guarda: aborta (só com a contagem, sem valores) se houver estado fora do conjunto permitido.
DO $$
DECLARE
  invalid integer;
BEGIN
  SELECT count(*) INTO invalid FROM "SyncRequest"
  WHERE "state" NOT IN ('SOLICITADA', 'ABRINDO', 'COTA_ESGOTADA', 'ABERTURA_INCERTA', 'PENDENTE', 'EM_PROCESSAMENTO',
                        'CONCLUIDA', 'ERRO', 'EXPIRADA', 'DONE', 'PENDING');
  IF invalid > 0 THEN
    RAISE EXCEPTION 'CBS 02A: % SyncRequest(s) com estado fora do conjunto permitido; corrija os dados e use prisma migrate resolve --rolled-back', invalid;
  END IF;
END $$;

-- AlterTable
ALTER TABLE "SyncRequest" ADD COLUMN     "errorCode" VARCHAR(64),
ADD COLUMN     "etaSeconds" INTEGER,
ADD COLUMN     "remoteOpenedAt" TIMESTAMPTZ(6);

ALTER TABLE "SyncRequest"
  ADD CONSTRAINT "SyncRequest_state_check" CHECK ("state" IN ('SOLICITADA', 'ABRINDO', 'COTA_ESGOTADA', 'ABERTURA_INCERTA',
    'PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA', 'ERRO', 'EXPIRADA', 'DONE', 'PENDING')),
  ADD CONSTRAINT "SyncRequest_eta_check" CHECK ("etaSeconds" IS NULL OR "etaSeconds" >= 0),
  ADD CONSTRAINT "SyncRequest_error_code_check" CHECK ("errorCode" IS NULL OR "errorCode" ~ '^[A-Z0-9_]{1,64}$'),
  -- Tíquete obrigatório depois da abertura aceita; proibido na abertura incerta (a Receita não lista tíquetes).
  ADD CONSTRAINT "SyncRequest_ticket_state_check" CHECK (
    ("state" NOT IN ('PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA') OR "ticket" IS NOT NULL)
    AND ("state" <> 'ABERTURA_INCERTA' OR "ticket" IS NULL)),
  ADD CONSTRAINT "SyncRequest_remote_opened_check" CHECK (
    "state" NOT IN ('PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA') OR "remoteOpenedAt" IS NOT NULL),
  ADD CONSTRAINT "SyncRequest_error_state_check" CHECK ("state" <> 'ERRO' OR "errorCode" IS NOT NULL);

-- CreateTable
CREATE TABLE "QuotaReservation" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "credentialRef" VARCHAR(64) NOT NULL,
    "feed" "Feed" NOT NULL,
    "bucketDate" DATE NOT NULL,
    "quotaTz" VARCHAR(64) NOT NULL,
    "slot" INTEGER NOT NULL,
    "outcome" VARCHAR(16) NOT NULL DEFAULT 'RESERVED',
    "suspendedUntil" TIMESTAMPTZ(6),
    "reservedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(6),

    CONSTRAINT "QuotaReservation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "QuotaReservation_slot_check" CHECK ("slot" BETWEEN 1 AND 4),
    CONSTRAINT "QuotaReservation_outcome_check" CHECK ("outcome" IN ('RESERVED', 'ACCEPTED', 'UNCERTAIN', 'REJECTED')),
    -- Reserva aberta exatamente enquanto não há desfecho.
    CONSTRAINT "QuotaReservation_resolved_check" CHECK (("outcome" = 'RESERVED') = ("resolvedAt" IS NULL)),
    -- Suspensão do bucket só nasce de 429 remoto.
    CONSTRAINT "QuotaReservation_suspended_check" CHECK ("suspendedUntil" IS NULL OR "outcome" = 'REJECTED'),
    CONSTRAINT "QuotaReservation_quota_tz_check" CHECK ("quotaTz" ~ '^[A-Za-z0-9_+/-]{1,64}$')
);

-- CreateIndex
CREATE INDEX "QuotaReservation_requestId_idx" ON "QuotaReservation"("requestId");

-- CreateIndex
CREATE INDEX "QuotaReservation_environment_credentialRef_feed_suspendedUn_idx" ON "QuotaReservation"("environment", "credentialRef", "feed", "suspendedUntil");

-- CreateIndex
CREATE UNIQUE INDEX "QuotaReservation_environment_credentialRef_feed_bucketDate__key" ON "QuotaReservation"("environment", "credentialRef", "feed", "bucketDate", "slot");

-- No máximo uma reserva não rejeitada por solicitação (após 429 a solicitação pode reservar de novo noutro bucket).
CREATE UNIQUE INDEX "QuotaReservation_requestId_live_key" ON "QuotaReservation"("requestId") WHERE "outcome" <> 'REJECTED';

-- AddForeignKey
ALTER TABLE "QuotaReservation" ADD CONSTRAINT "QuotaReservation_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "SyncRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
