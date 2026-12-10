-- Rollback manual da migration 202612090001_procedencia_lote (SPEC 05I, ADR 015). Rodar DEPOIS de um pg_dump.
-- Só remove a coluna derivada (todo lote RFB_* é da Receita Federal por construção); nenhum lote, item ou fato é
-- apagado. Depois, volte a imagem anterior da persistência (a readiness da 05I exige a coluna).
BEGIN;
ALTER TABLE "SourceBatch" DROP CONSTRAINT "SourceBatch_procedencia_check";
ALTER TABLE "SourceBatch" DROP COLUMN "procedencia";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612090001_procedencia_lote';
COMMIT;
