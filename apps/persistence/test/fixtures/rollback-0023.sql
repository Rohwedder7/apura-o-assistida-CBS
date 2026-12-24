-- Rollback manual da migration 202612240002_sap_nfe_staging (SPEC 03C F3, ADR 021). Rodar DEPOIS de um pg_dump e ANTES
-- do rollback-0022. Aborta sem alterar nada se existir rascunho do layout sap-nfe-1: o staging é append-only e a versão
-- anterior não sabe ler esse layout. Depois, volte as imagens anteriores da API, do sap-worker e da persistência (a
-- readiness da 03C F3 exige as colunas).
BEGIN;
DO $$
DECLARE rascunhos integer;
BEGIN
  SELECT count(*) INTO rascunhos FROM "SapImportDraft" WHERE "layoutVersion" = 'sap-nfe-1';
  IF rascunhos > 0 THEN
    RAISE EXCEPTION 'rollback-0023 abortado: % rascunho(s) sap-nfe-1 em SapImportDraft', rascunhos;
  END IF;
END $$;
ALTER TABLE "SapImportRow"
  DROP CONSTRAINT "SapImportRow_operacao_metrica_check",
  DROP CONSTRAINT "SapImportRow_nota_completa_check",
  DROP CONSTRAINT "SapImportRow_valor_total_check",
  DROP CONSTRAINT "SapImportRow_numero_nf_check",
  DROP CONSTRAINT "SapImportRow_cfop_check",
  DROP CONSTRAINT "SapImportRow_operacao_check",
  DROP CONSTRAINT "SapImportRow_empresa_codigo_check",
  DROP COLUMN "valorTotal",
  DROP COLUMN "operacao",
  DROP COLUMN "numeroNf",
  DROP COLUMN "empresaCodigo",
  DROP COLUMN "cfop";
ALTER TABLE "SapImportIssue" DROP CONSTRAINT "SapImportIssue_field_check";
ALTER TABLE "SapImportIssue" ADD CONSTRAINT "SapImportIssue_field_check" CHECK (
  "field" IS NULL OR "field" IN ('cnpj_base', 'competencia', 'chave_documento', 'valor'));
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612240002_sap_nfe_staging';
COMMIT;
