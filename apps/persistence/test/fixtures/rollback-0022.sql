-- Rollback manual da migration 202612240001_codigo_sap_empresa (SPEC 03C F2, ADR 021 D3). Rodar DEPOIS de um pg_dump e
-- ANTES do rollback-0021. Aborta sem alterar nada se existir código cadastrado (foi digitado por um administrador e não
-- pode ser refeito a partir de outra tabela). Depois, volte a imagem anterior da API e da persistência (a readiness da
-- 03C F2 exige a tabela).
BEGIN;
DO $$
DECLARE codigos integer;
BEGIN
  SELECT count(*) INTO codigos FROM "SapCompanyCode";
  IF codigos > 0 THEN
    RAISE EXCEPTION 'rollback-0022 abortado: % código(s) em SapCompanyCode', codigos;
  END IF;
END $$;
DROP TABLE "SapCompanyCode";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612240001_codigo_sap_empresa';
COMMIT;
