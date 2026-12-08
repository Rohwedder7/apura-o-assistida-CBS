-- Rollback manual da migration 202612070002_fatos_oficiais (ADR 013). Rodar DEPOIS de um pg_dump.
-- Aborta (sem alterar nada) se já existir fato no formato oficial ou itemKey acima de 64 caracteres: nesse caso o
-- rollback exigiria apagar fatos append-only, o que não é feito aqui. Restaure o dump ou mantenha a 0011.
BEGIN;
DO $$
DECLARE
  official integer;
BEGIN
  SELECT count(*) INTO official FROM "RfbFactVersion" WHERE "valueSource" IS NOT NULL OR length("itemKey") > 64;
  IF official = 0 THEN
    SELECT count(*) INTO official FROM "SourceBatchItem" WHERE length("itemKey") > 64;
  END IF;
  IF official > 0 THEN
    RAISE EXCEPTION 'CBS 02D: % fato(s) oficial(is) presente(s); rollback-0011 abortado sem alterações', official;
  END IF;
END $$;
ALTER TABLE "RfbFactVersion"
  DROP CONSTRAINT "RfbFactVersion_official_form_check",
  DROP CONSTRAINT "RfbFactVersion_origem_check",
  DROP CONSTRAINT "RfbFactVersion_documento_check",
  DROP CONSTRAINT "RfbFactVersion_document_key_check",
  DROP CONSTRAINT "RfbFactVersion_tipo_check",
  DROP CONSTRAINT "RfbFactVersion_numero_darf_check",
  DROP CONSTRAINT "RfbFactVersion_sequencial_check",
  DROP CONSTRAINT "RfbFactVersion_source_pointer_check",
  DROP CONSTRAINT "RfbFactVersion_value_source_check",
  DROP CONSTRAINT "RfbFactVersion_attributes_check",
  DROP CONSTRAINT "RfbFactVersion_metric_check",
  DROP COLUMN "attributes", DROP COLUMN "documentKey", DROP COLUMN "documento", DROP COLUMN "numeroDarf",
  DROP COLUMN "origem", DROP COLUMN "perspective", DROP COLUMN "sequencial", DROP COLUMN "sourcePointer",
  DROP COLUMN "tipo", DROP COLUMN "valueSource",
  ALTER COLUMN "itemKey" SET DATA TYPE VARCHAR(64);
ALTER TABLE "RfbFactVersion" ADD CONSTRAINT "RfbFactVersion_metric_check" CHECK (
    ("feed" = 'DEBITOS' AND "metric" IN ('DEBITO_APURADO', 'DEBITO_SALDO', 'DEBITO_EXTINTO'))
    OR ("feed" = 'CREDITOS' AND "metric" IN ('CREDITO_APURADO', 'CREDITO_A_APROPRIAR', 'CREDITO_APROPRIADO',
        'CREDITO_UTILIZADO', 'CREDITO_SALDO'))
    OR ("feed" = 'PAGAMENTOS' AND "metric" IN ('PAGAMENTO_PRINCIPAL', 'PAGAMENTO_MULTA', 'PAGAMENTO_JUROS',
        'PAGAMENTO_TOTAL'))
    OR ("feed" = 'RECOLHIMENTOS' AND "metric" IN ('RECOLHIMENTO_PRINCIPAL', 'RECOLHIMENTO_MULTA',
        'RECOLHIMENTO_JUROS', 'RECOLHIMENTO_TOTAL')));
ALTER TABLE "SourceBatchItem" ALTER COLUMN "itemKey" SET DATA TYPE VARCHAR(64);
ALTER TABLE "SyncRequest"
  DROP CONSTRAINT "SyncRequest_rejected_sha256_check",
  DROP CONSTRAINT "SyncRequest_rejection_path_check",
  DROP COLUMN "rejectedSha256",
  DROP COLUMN "rejectionPath";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612070002_fatos_oficiais';
COMMIT;
