-- SPEC 02B · instante de conclusão e recuperação imediata do download.
ALTER TABLE "SyncRequest"
  ADD COLUMN "concludedAt" TIMESTAMPTZ(6);

UPDATE "SyncRequest"
SET "concludedAt" = "updatedAt", "nextAttemptAt" = now()
WHERE "state" = 'CONCLUIDA';

UPDATE "Job" AS j
SET "nextAttemptAt" = now(), "updatedAt" = now()
FROM "SyncRequest" AS s
WHERE j."syncRequestId" = s."id"
  AND j."state" = 'QUEUED'
  AND j."step" = 'AGUARDA_DOWNLOAD'
  AND s."state" = 'CONCLUIDA';

ALTER TABLE "SyncRequest"
  ADD CONSTRAINT "SyncRequest_concluded_check"
  CHECK ("state" <> 'CONCLUIDA' OR "concludedAt" IS NOT NULL);
