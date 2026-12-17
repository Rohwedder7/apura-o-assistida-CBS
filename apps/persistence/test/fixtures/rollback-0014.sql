-- Rollback manual da migration 202612150001_config_receita (SPEC 06F-1, ADR 018). Rodar DEPOIS de um pg_dump.
-- Remove a configuração da Receita (todas as versões), as colunas "configVersion" de "Job" e "SyncRequest" e volta o
-- índice da cota de tokens por (environment, credentialRef, reservedAt). Com a 06F-2 aplicada, rode antes o
-- rollback-0015.sql. ATENÇÃO: a partir da 06F-2 os caminhos de API/token são editáveis e os hosts de download
-- autorizados vivem só nas versões; este rollback APAGA todas as versões, então jobs pendentes voltam aos caminhos
-- padrão da 06E e a lista de hosts autorizados se perde (registre-a antes, a partir do pg_dump ou do histórico da
-- tela). Depois, volte a imagem anterior da persistência (a readiness da 06F-1 exige a tabela e as colunas).
BEGIN;
DROP INDEX "RfbTokenReservation_credentialRef_reservedAt_idx";
CREATE INDEX "RfbTokenReservation_environment_credentialRef_reservedAt_idx"
  ON "RfbTokenReservation"("environment", "credentialRef", "reservedAt");
ALTER TABLE "SyncRequest" DROP CONSTRAINT "SyncRequest_config_version_check";
ALTER TABLE "SyncRequest" DROP COLUMN "configVersion";
ALTER TABLE "Job" DROP CONSTRAINT "Job_config_version_check";
ALTER TABLE "Job" DROP COLUMN "configVersion";
DROP TABLE "RfbConfigVersion";
DROP FUNCTION cbs_rfb_config_append_only();
DROP FUNCTION cbs_rfb_download_hosts_ok(text[]);
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612150001_config_receita';
COMMIT;
