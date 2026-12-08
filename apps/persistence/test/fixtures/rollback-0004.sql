-- Rollback manual da migration 202612040004_cota_sync_estados (ADR 006). Rodar DEPOIS de um pg_dump.
-- Apaga as reservas de cota e as colunas novas de SyncRequest; estados novos precisam ser tratados antes
-- (o CHECK some, mas linhas em estados da 02A continuariam com valores que o código da 01B não conhece).
DROP TABLE IF EXISTS "QuotaReservation";
ALTER TABLE "SyncRequest"
  DROP CONSTRAINT IF EXISTS "SyncRequest_state_check",
  DROP CONSTRAINT IF EXISTS "SyncRequest_eta_check",
  DROP CONSTRAINT IF EXISTS "SyncRequest_error_code_check",
  DROP CONSTRAINT IF EXISTS "SyncRequest_ticket_state_check",
  DROP CONSTRAINT IF EXISTS "SyncRequest_remote_opened_check",
  DROP CONSTRAINT IF EXISTS "SyncRequest_error_state_check",
  DROP COLUMN IF EXISTS "etaSeconds",
  DROP COLUMN IF EXISTS "errorCode",
  DROP COLUMN IF EXISTS "remoteOpenedAt";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612040004_cota_sync_estados';
