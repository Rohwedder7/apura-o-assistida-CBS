-- Rollback manual da migration 202612210001_acesso_por_empresa (SPEC 06A, ADR 020). Rodar DEPOIS de um pg_dump e ANTES
-- do rollback-0020. Aborta sem alterar nada se existir qualquer linha em "AccessAudit" (a trilha de acesso é evidência e
-- é append-only). Os vínculos são descartados. Depois, volte a imagem anterior da API e da persistência (a readiness da
-- 06A exige as duas tabelas).
BEGIN;
DO $$
DECLARE eventos integer;
BEGIN
  SELECT count(*) INTO eventos FROM "AccessAudit";
  IF eventos > 0 THEN
    RAISE EXCEPTION 'rollback-0021 abortado: % evento(s) em AccessAudit', eventos;
  END IF;
END $$;
DROP TABLE "AccessAudit";
DROP FUNCTION cbs_access_audit_append_only();
DROP TABLE "UserCompanyAccess";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612210001_acesso_por_empresa';
COMMIT;
