-- Rollback manual da migration 202612070001_rfb_token_erros (ADR 013). Rodar DEPOIS de um pg_dump.
-- APAGA o histórico de reservas de token (o orçamento de 2/h volta a zero localmente: confirmar com a operação que
-- nenhum token foi emitido na última hora antes de reabilitar o modo real) e o codigoErro remoto das solicitações.
BEGIN;
DROP TABLE "RfbTokenReservation";
ALTER TABLE "SyncRequest"
  DROP CONSTRAINT "SyncRequest_remote_error_code_check",
  DROP COLUMN "remoteErrorCode";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612070001_rfb_token_erros';
COMMIT;
