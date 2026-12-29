-- Rollback manual da migration 202612290002_tratativa_decisao (SPEC 04D-2, ADR 022). Rodar DEPOIS de um pg_dump e ANTES do
-- rollback-0026. Aborta sem alterar nada se existir proposta, aceite ou reabertura: a versão anterior não lê esses
-- registros, e eles são append-only. Nesse caso, corrija para frente. Os registros de ANALISE ficam. Depois, volte as
-- imagens anteriores da web, da API e da persistência (a readiness da 04D-2 exige o CHECK novo).
BEGIN;
-- Trava antes de contar: uma proposta gravada entre a contagem e a troca dos CHECKs não escaparia da conferência.
LOCK TABLE "TratativaEvento" IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE registros integer;
BEGIN
  SELECT count(*) INTO registros FROM "TratativaEvento" WHERE "tipo" <> 'ANALISE';
  IF registros > 0 THEN
    RAISE EXCEPTION 'rollback-0027 abortado: % registro(s) de proposta, aceite ou reabertura', registros;
  END IF;
END $$;
DROP TRIGGER "TratativaEvento_transicao" ON "TratativaEvento";
DROP FUNCTION cbs_tratativa_transicao();
ALTER TABLE "TratativaEvento"
  DROP CONSTRAINT "TratativaEvento_tipo_situacao_check",
  ADD CONSTRAINT "TratativaEvento_tipo_check" CHECK ("tipo" = 'ANALISE'),
  ADD CONSTRAINT "TratativaEvento_situacao_check" CHECK ("situacao" IN ('EM_ANALISE', 'AGUARDANDO'));
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612290002_tratativa_decisao';
COMMIT;
