-- Rollback manual da migration 202612270001_conciliacao_dados_gravados (SPEC 04A-2b.1, ADR 012 · adendo). Rodar DEPOIS de
-- um pg_dump e ANTES do rollback-0023. Aborta sem alterar nada se existir run DADOS_GRAVADOS: o run é append-only e a
-- versão anterior não sabe lê-lo. Depois, volte as imagens anteriores da API e da persistência (a readiness da
-- 04A-2b.1 exige o CHECK de par).
BEGIN;
DO $$
DECLARE runs integer;
BEGIN
  SELECT count(*) INTO runs FROM "ReconciliationRun" WHERE "evidenceKind" = 'DADOS_GRAVADOS';
  IF runs > 0 THEN
    RAISE EXCEPTION 'rollback-0024 abortado: % run(s) DADOS_GRAVADOS em ReconciliationRun', runs;
  END IF;
END $$;
ALTER TABLE "ReconciliationRun"
  DROP CONSTRAINT "ReconciliationRun_evidence_pair_check",
  DROP CONSTRAINT "ReconciliationRun_coverage_origin_check",
  DROP CONSTRAINT "ReconciliationRun_evidence_check",
  ADD CONSTRAINT "ReconciliationRun_evidence_check" CHECK ("evidenceKind" = 'SINTETICA_SOFTWARE'),
  ADD CONSTRAINT "ReconciliationRun_coverage_origin_check" CHECK ("coverageOrigin" = 'INJETADA');
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612270001_conciliacao_dados_gravados';
COMMIT;
