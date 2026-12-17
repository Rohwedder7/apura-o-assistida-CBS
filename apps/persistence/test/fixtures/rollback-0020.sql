-- Rollback manual da migration 202612200002_rfb_jobs_historico (SPEC 02H-S3/S4). Rodar DEPOIS de um pg_dump e ANTES do
-- rollback-0019. Aborta sem alterar nada se existir job RFB_BACKFILL ou RFB_REPROCESS (o CHECK anterior não os
-- admitiria e o histórico desses jobs é evidência). Depois, volte a imagem anterior da API, do worker e da persistência
-- (a readiness da 02H-S3 exige o CHECK com os dois tipos).
BEGIN;
DO $$
DECLARE jobs integer;
BEGIN
  SELECT count(*) INTO jobs FROM "Job" WHERE "kind" IN ('RFB_BACKFILL', 'RFB_REPROCESS');
  IF jobs > 0 THEN
    RAISE EXCEPTION 'rollback-0020 abortado: % job(s) RFB_BACKFILL/RFB_REPROCESS', jobs;
  END IF;
END $$;
ALTER TABLE "Job" DROP CONSTRAINT "Job_kind_check";
ALTER TABLE "Job" ADD CONSTRAINT "Job_kind_check" CHECK ("kind" IN ('SYNC_FEED', 'SAP_IMPORT', 'RECONCILIATION', 'RFB_TOKEN_TEST'));
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612200002_rfb_jobs_historico';
COMMIT;
