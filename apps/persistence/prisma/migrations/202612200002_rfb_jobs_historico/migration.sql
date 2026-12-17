-- SPEC 02H-S3/S4: jobs do histórico tipado. RFB_BACKFILL relê o bruto de um lote oficial já promovido e grava o
-- histórico tipado (escritaPor BACKFILL); RFB_REPROCESS relê o bruto recusado por schema e o promove pelo schema
-- vigente (escritaPor REPROCESSAMENTO). Nenhum dos dois chama a Receita. Só as rotas /internal/v1/rfb-history os
-- criam (POST /internal/v1/jobs recusa). Aditiva: nenhuma linha muda; o CHECK só ganha os dois tipos.
ALTER TABLE "Job" DROP CONSTRAINT "Job_kind_check";
ALTER TABLE "Job" ADD CONSTRAINT "Job_kind_check" CHECK ("kind" IN (
    'SYNC_FEED', 'SAP_IMPORT', 'RECONCILIATION', 'RFB_TOKEN_TEST', 'RFB_BACKFILL', 'RFB_REPROCESS'));
