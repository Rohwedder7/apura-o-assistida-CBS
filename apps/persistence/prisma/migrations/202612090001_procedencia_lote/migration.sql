-- SPEC 05I (ADR 015) · procedência persistida do lote da Receita.
-- Aditiva: coluna nova em "SourceBatch", backfill explícito dos lotes RFB_* existentes, NOT NULL e CHECK. Nenhum lote,
-- item ou fato é alterado além da coluna nova. "SourceBatch" só guarda lotes da Receita (o SAP vive em "SapImport"),
-- então o único valor admitido é RECEITA_FEDERAL; um valor novo exige migration futura.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0012.sql.

DO $$
DECLARE
  alheios integer;
BEGIN
  SELECT count(*) INTO alheios FROM "SourceBatch" WHERE "origin" NOT LIKE 'RFB\_%';
  IF alheios > 0 THEN
    RAISE EXCEPTION 'CBS 05I: % lote(s) com origem fora de RFB_*; migration 202612090001 abortada sem alterações', alheios;
  END IF;
END $$;

-- AlterTable
ALTER TABLE "SourceBatch" ADD COLUMN "procedencia" VARCHAR(24);

UPDATE "SourceBatch" SET "procedencia" = 'RECEITA_FEDERAL' WHERE "origin" LIKE 'RFB\_%';

ALTER TABLE "SourceBatch"
  ALTER COLUMN "procedencia" SET DEFAULT 'RECEITA_FEDERAL',
  ALTER COLUMN "procedencia" SET NOT NULL;

ALTER TABLE "SourceBatch" ADD CONSTRAINT "SourceBatch_procedencia_check"
  CHECK ("procedencia" = 'RECEITA_FEDERAL' AND "origin" LIKE 'RFB\_%');
