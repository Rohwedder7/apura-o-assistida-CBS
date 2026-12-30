-- Rollback manual da migration 202612290003_fechamento_execucao (SPEC 04D-3, ADR 023). Rodar DEPOIS de um pg_dump e ANTES do
-- rollback-0027. Aborta sem alterar nada se existir fechamento: ele é append-only e não se refaz. A cobertura registrada sai
-- com a tabela; ela volta quando a mesma evidência é executada de novo. Depois, volte as imagens anteriores da web, da API e
-- da persistência (a readiness da 04D-3 exige as duas tabelas).
BEGIN;
-- Trava antes de contar: um fechamento gravado entre a contagem e o DROP não escaparia da conferência.
LOCK TABLE "FechamentoExecucao" IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE registros integer;
BEGIN
  SELECT count(*) INTO registros FROM "FechamentoExecucao";
  IF registros > 0 THEN
    RAISE EXCEPTION 'rollback-0028 abortado: % fechamento(s) de execução', registros;
  END IF;
END $$;
DROP TABLE "FechamentoExecucao";
DROP TABLE "ExecucaoCobertura";
DROP FUNCTION cbs_fechamento_append_only();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612290003_fechamento_execucao';
COMMIT;
