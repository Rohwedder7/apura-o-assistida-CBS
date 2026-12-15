-- Rollback manual da migration 202612110001_cofre_credencial_rfb (SPEC 06D, ADR 016). Rodar DEPOIS de um pg_dump.
-- Aborta sem alterar nada se existir job RFB_TOKEN_TEST (o CHECK anterior não o admitiria). Remove a tabela de
-- referências de credencial (o segredo fica no cofre, que não é tocado aqui) e a coluna downloadHost. Depois, volte a
-- imagem anterior da persistência (a readiness da 06D exige a tabela e a coluna).
BEGIN;
DO $$
DECLARE
  testes integer;
BEGIN
  SELECT count(*) INTO testes FROM "Job" WHERE "kind" = 'RFB_TOKEN_TEST';
  IF testes > 0 THEN
    RAISE EXCEPTION 'rollback-0013 abortado: % job(s) RFB_TOKEN_TEST', testes;
  END IF;
END $$;
ALTER TABLE "SyncRequest" DROP CONSTRAINT "SyncRequest_download_host_check";
ALTER TABLE "SyncRequest" DROP COLUMN "downloadHost";
ALTER TABLE "Job" DROP CONSTRAINT "Job_kind_check";
ALTER TABLE "Job" ADD CONSTRAINT "Job_kind_check" CHECK ("kind" IN ('SYNC_FEED', 'SAP_IMPORT', 'RECONCILIATION'));
DROP TABLE "RfbCredential";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612110001_cofre_credencial_rfb';
COMMIT;
