-- Rollback manual da migration 202612200001_rfb_historico_tipado (SPEC 02H). Rodar DEPOIS de um pg_dump e ANTES do
-- rollback-0018. Remove as seis tabelas do histórico tipado e suas funções. Aborta sem alterar nada se existir qualquer
-- linha de histórico ou de drift: o histórico tipado nunca é apagado por este script (o EAV continua íntegro, mas a
-- linha tipada é evidência própria). Depois, volte a imagem anterior da API, do worker e da persistência (a readiness
-- da 02H exige as tabelas) ou ligue CBS_RFB_HISTORICO_TIPADO=off antes de qualquer nova promoção.
BEGIN;
DO $$
DECLARE linhas bigint;
BEGIN
  SELECT (SELECT count(*) FROM "RfbArquivo") + (SELECT count(*) FROM "RfbDebitoVersao")
    + (SELECT count(*) FROM "RfbCreditoVersao") + (SELECT count(*) FROM "RfbDarfVersao")
    + (SELECT count(*) FROM "RfbDarfComposicao") + (SELECT count(*) FROM "RfbSchemaDrift") INTO linhas;
  IF linhas > 0 THEN
    RAISE EXCEPTION 'rollback-0019 abortado: % linha(s) de histórico tipado ou drift', linhas;
  END IF;
END $$;
DROP TABLE "RfbDarfComposicao";
DROP TABLE "RfbDarfVersao";
DROP TABLE "RfbDebitoVersao";
DROP TABLE "RfbCreditoVersao";
DROP TABLE "RfbArquivo";
DROP TABLE "RfbSchemaDrift";
DROP FUNCTION cbs_rfb_historico_append_only();
DROP FUNCTION cbs_rfb_arquivo_coerente();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612200001_rfb_historico_tipado';
COMMIT;
