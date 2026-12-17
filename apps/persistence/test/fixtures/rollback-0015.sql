-- Rollback manual da migration 202612160001_rfb_credencial_ambiente (SPEC 06F-2, ADR 018). Rodar DEPOIS de um
-- pg_dump e ANTES do rollback-0014. Aborta sem alterar nada se alguma credencial de homologacao (ATIVA ou GRAVANDO)
-- não tiver a mesma referência ATIVA em producao na mesma empresa: ela se perderia (o escopo volta a ser só producao).
-- Sem essa situação, apaga as linhas de homologacao (inclusive o histórico REVOGADA, que o CHECK anterior não admite)
-- e volta o CHECK. Nenhum segredo do cofre é destruído aqui. Depois, volte a imagem anterior da API e da persistência.
BEGIN;
DO $$
DECLARE
  exclusivas integer;
BEGIN
  SELECT count(*) INTO exclusivas FROM "RfbCredential" h
  WHERE h."environment" = 'homologacao' AND h."state" IN ('ATIVA', 'GRAVANDO')
    AND NOT EXISTS (
      SELECT 1 FROM "RfbCredential" p
      WHERE p."environment" = 'producao' AND p."state" = 'ATIVA' AND p."companyId" = h."companyId"
        AND p."credentialRef" = h."credentialRef");
  IF exclusivas > 0 THEN
    RAISE EXCEPTION 'rollback-0015 abortado: % credencial(is) só de homologacao; revogue-as antes', exclusivas;
  END IF;
END $$;
DELETE FROM "RfbCredential" WHERE "environment" = 'homologacao';
ALTER TABLE "RfbCredential" DROP CONSTRAINT "RfbCredential_environment_check";
ALTER TABLE "RfbCredential" ADD CONSTRAINT "RfbCredential_environment_check" CHECK ("environment" = 'producao');
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612160001_rfb_credencial_ambiente';
COMMIT;
