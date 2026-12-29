-- Rollback manual da migration 202612290001_tratativa (SPEC 04D-1, ADR 022). Rodar DEPOIS de um pg_dump e ANTES do
-- rollback-0025. Aborta sem alterar nada se existir registro de tratativa: foi escrito por uma pessoa, é append-only e
-- não pode ser refeito a partir de outra tabela. Depois, volte as imagens anteriores da web, da API e da persistência
-- (a readiness da 04D-1 exige as duas tabelas).
BEGIN;
-- Trava antes de contar: um registro gravado entre a contagem e o DROP não escaparia da conferência.
LOCK TABLE "TratativaCaso", "TratativaEvento" IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE registros integer;
BEGIN
  SELECT count(*) INTO registros FROM "TratativaEvento";
  IF registros > 0 THEN
    RAISE EXCEPTION 'rollback-0026 abortado: % registro(s) em TratativaEvento', registros;
  END IF;
END $$;
DROP TABLE "TratativaEvento";
DROP TABLE "TratativaCaso";
DROP FUNCTION cbs_tratativa_revisao();
DROP FUNCTION cbs_tratativa_append_only();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612290001_tratativa';
COMMIT;
