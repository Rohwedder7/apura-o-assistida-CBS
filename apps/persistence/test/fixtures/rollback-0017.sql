-- Rollback manual da migration 202612180001_rfb_http (SPEC 06G). Rodar DEPOIS de um pg_dump e ANTES do rollback-0016.
-- Remove só as colunas "httpStatus" e "motivo" de "RfbEvent" (os eventos continuam, sem o código HTTP). Depois, volte
-- a imagem anterior da API e da persistência (a readiness da 06G exige as colunas).
BEGIN;
ALTER TABLE "RfbEvent" DROP CONSTRAINT "RfbEvent_motivo_check";
ALTER TABLE "RfbEvent" DROP CONSTRAINT "RfbEvent_http_status_check";
ALTER TABLE "RfbEvent" DROP COLUMN "motivo", DROP COLUMN "httpStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612180001_rfb_http';
COMMIT;
