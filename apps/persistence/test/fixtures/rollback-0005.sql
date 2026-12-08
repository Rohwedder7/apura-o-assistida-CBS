BEGIN;
ALTER TABLE "SyncRequest" DROP CONSTRAINT "SyncRequest_concluded_check";
ALTER TABLE "SyncRequest" DROP COLUMN "concludedAt";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612050001_download_rfb';
COMMIT;
