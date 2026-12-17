-- Rollback manual da migration 202612190001_rfb_dominio_15 (SPEC 02G). Rodar DEPOIS de um pg_dump e ANTES do
-- rollback-0017. Volta os CHECKs de origem/documento à tabela anterior. Aborta sem alterar nada se existir fato com
-- código só da tabela 1.5 (origem 23–29, 33, 34, 56; documento 83, 98): esses fatos não cabem no CHECK antigo e nunca são
-- apagados por este script. Depois, volte a imagem anterior da API e da persistência (a readiness da 02G exige os
-- CHECKs novos).
BEGIN;
DO $$
DECLARE novos integer;
BEGIN
  SELECT count(*) INTO novos FROM "RfbFactVersion"
    WHERE "origem" IN (23, 24, 25, 26, 27, 28, 29, 33, 34, 56) OR "documento" IN (83, 98);
  IF novos > 0 THEN
    RAISE EXCEPTION 'rollback-0018 abortado: % fato(s) com origem/documento da tabela 1.5', novos;
  END IF;
END $$;
ALTER TABLE "RfbFactVersion" DROP CONSTRAINT "RfbFactVersion_dominio15_origem_check";
ALTER TABLE "RfbFactVersion" DROP CONSTRAINT "RfbFactVersion_dominio15_documento_check";
ALTER TABLE "RfbFactVersion"
  ADD CONSTRAINT "RfbFactVersion_origem_check" CHECK (
    "origem" IS NULL OR "origem" IN (0, 20, 21, 22, 30, 31, 32, 50, 51, 52, 53, 54, 55)),
  ADD CONSTRAINT "RfbFactVersion_documento_check" CHECK (
    "documento" IS NULL OR "documento" IN (55, 57, 62, 63, 64, 65, 66, 67, 91, 92, 93, 94, 97));
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612190001_rfb_dominio_15';
COMMIT;
