-- Rollback manual da migration 202612280001_conciliacao_chave_oficial (SPEC 04A-2b.5, ADR 012 · adendo). Rodar DEPOIS de
-- um pg_dump e ANTES do rollback-0024. Aborta sem alterar nada se existir resultado com chave fora de 44 dígitos: o
-- resultado é append-only e não cabe no esquema anterior. Depois, volte as imagens anteriores da web, da API e da
-- persistência (a readiness da 04A-2b.5 exige o CHECK do formato da chave).
BEGIN;
-- Trava antes de contar: um resultado gravado entre a contagem e o ALTER não escaparia da conferência.
LOCK TABLE "ReconciliationFinding" IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE findings integer;
BEGIN
  SELECT count(*) INTO findings FROM "ReconciliationFinding" WHERE "chave" !~ '^[0-9]{44}$';
  IF findings > 0 THEN
    RAISE EXCEPTION 'rollback-0025 abortado: % resultado(s) com chave fora de 44 dígitos em ReconciliationFinding', findings;
  END IF;
END $$;
ALTER TABLE "ReconciliationFinding"
  DROP CONSTRAINT "ReconciliationFinding_key_format_check",
  DROP CONSTRAINT "ReconciliationFinding_identity_check",
  ALTER COLUMN "chave" TYPE VARCHAR(44),
  ADD CONSTRAINT "ReconciliationFinding_identity_check" CHECK (
    "pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'
    AND "natureza" IN ('DEBITO', 'CREDITO', 'PAGAMENTO', 'RECOLHIMENTO')
    AND "modelo" ~ '^[0-9A-Z_]{1,32}$' AND "origem" ~ '^[0-9A-Z_]{1,32}$'
    AND "chave" ~ '^[0-9]{44}$' AND "metrica" ~ '^[A-Z_]{1,64}$');
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612280001_conciliacao_chave_oficial';
COMMIT;
