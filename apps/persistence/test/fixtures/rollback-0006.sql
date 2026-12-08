BEGIN;
DROP TABLE "RfbFactVersion";
DROP TABLE "FeedCoverage";
DROP FUNCTION cbs_fact_append_only();
DROP FUNCTION cbs_coverage_append_only();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612050002_cobertura_fatos';
COMMIT;
