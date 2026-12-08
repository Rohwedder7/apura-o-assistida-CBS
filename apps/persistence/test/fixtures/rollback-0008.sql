BEGIN;
DROP TRIGGER "SapFact_promotion_check" ON "SapFact";
DROP TRIGGER "SapFact_no_truncate" ON "SapFact";
DROP TRIGGER "SapFact_append_only" ON "SapFact";
DROP TRIGGER "SapCoverage_no_truncate" ON "SapCoverage";
DROP TRIGGER "SapCoverage_guard" ON "SapCoverage";
DROP TRIGGER "SapImport_promotion_complete" ON "SapImport";
DROP TRIGGER "SapImport_no_truncate" ON "SapImport";
DROP TRIGGER "SapImport_guard" ON "SapImport";
DROP FUNCTION cbs_sap_promo_fact_check();
DROP FUNCTION cbs_sap_promo_fact_append_only();
DROP FUNCTION cbs_sap_promo_coverage_guard();
DROP FUNCTION cbs_sap_promo_complete();
DROP FUNCTION cbs_sap_promo_import_guard();
DROP TABLE "SapFact";
DROP TABLE "SapCoverage";
ALTER TABLE "SapImport" DROP CONSTRAINT "SapImport_promotion_check";
ALTER TABLE "SapImport" DROP CONSTRAINT "SapImport_previousId_fkey";
ALTER TABLE "SapImport" DROP CONSTRAINT "SapImport_draftId_fkey";
-- Lotes promovidos (03B) saem antes das colunas: sem eles o SapImport volta ao formato legado da 01A.
DELETE FROM "SapImport" WHERE "draftId" IS NOT NULL;
DROP INDEX "SapImport_environment_baseCnpj_keySha256_key";
DROP INDEX "SapImport_draftId_key";
ALTER TABLE "SapImport" DROP COLUMN "controls", DROP COLUMN "draftId", DROP COLUMN "factCount", DROP COLUMN "keySha256",
    DROP COLUMN "mode", DROP COLUMN "optionsSha256", DROP COLUMN "previousId", DROP COLUMN "promotedAt",
    DROP COLUMN "repeatedKeys", DROP COLUMN "requestSha256", DROP COLUMN "stagingSha256";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612050004_sap_promocao';
COMMIT;
