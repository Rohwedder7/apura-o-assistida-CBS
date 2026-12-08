BEGIN;
DROP TRIGGER "ReconciliationFinding_complete_check" ON "ReconciliationFinding";
DROP TRIGGER "ReconciliationFinding_no_truncate" ON "ReconciliationFinding";
DROP TRIGGER "ReconciliationFinding_append_only" ON "ReconciliationFinding";
DROP TRIGGER "ReconciliationRun_complete" ON "ReconciliationRun";
DROP TRIGGER "ReconciliationRun_no_truncate" ON "ReconciliationRun";
DROP TRIGGER "ReconciliationRun_append_only" ON "ReconciliationRun";
DROP FUNCTION cbs_recon_finding_check();
DROP FUNCTION cbs_recon_run_complete();
DROP FUNCTION cbs_recon_append_only();
-- APAGA os runs e resultados (ADR 012). Reenviar a mesma entrada recria o run com o mesmo runKey e o mesmo hash.
DROP TABLE "ReconciliationFinding";
DROP TABLE "ReconciliationRun";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612050005_conciliacao_run';
COMMIT;
