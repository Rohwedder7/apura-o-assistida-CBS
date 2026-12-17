-- Rollback manual da migration 202612170001_rfb_eventos (SPEC 06F-3, ADR 018 D6). Rodar DEPOIS de um pg_dump e ANTES
-- do rollback-0015. Apaga a tabela "RfbEvent" com todos os eventos (a trilha de configuração continua nas versões de
-- "RfbConfigVersion"). Nada mais é tocado. Depois, volte a imagem anterior da API e da persistência (a readiness da
-- 06F-3 exige a tabela).
BEGIN;
DROP TABLE "RfbEvent";
DROP FUNCTION cbs_rfb_event_append_only();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612170001_rfb_eventos';
COMMIT;
