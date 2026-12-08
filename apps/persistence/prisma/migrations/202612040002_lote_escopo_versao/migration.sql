-- SPEC 01A · escopo, hash e versão do lote oficial; itens com dinheiro NUMERIC; evidência SAP própria.
-- Aditiva: nenhuma coluna ou linha existente é removida. Rascunho gerado com `prisma migrate diff`
-- (nomes de índice do Prisma) e acrescido de backfill e guarda de duplicidade.
-- Atomicidade: o Prisma envia o arquivo como um único script; no PostgreSQL ele roda numa transação
-- implícita e qualquer falha (inclusive a guarda abaixo) desfaz tudo. Não use BEGIN/COMMIT aqui:
-- com transação explícita o Prisma perde a mensagem original (verificado no teste N9).
-- Rollback manual documentado em docs/decisions/004-identidade-lote-dinheiro-sap.md.

-- AlterTable: colunas novas anuláveis para permitir o backfill.
ALTER TABLE "SourceBatch" ADD COLUMN     "baseCnpj" VARCHAR(8),
ADD COLUMN     "environment" VARCHAR(16),
ADD COLUMN     "origin" VARCHAR(32),
ADD COLUMN     "rawBytes" INTEGER,
ADD COLUMN     "rawRef" VARCHAR(128),
ADD COLUMN     "version" INTEGER;

-- Backfill: escopo herdado da solicitação; hash normalizado para hex minúsculo.
UPDATE "SourceBatch" AS b
SET "environment" = r."environment",
    "baseCnpj" = r."baseCnpj",
    "origin" = 'RFB_' || r."feed"::text,
    "sha256" = lower(b."sha256")
FROM "SyncRequest" AS r
WHERE r."id" = b."requestId";

-- Guarda: duplicidade de (escopo, hash) nunca é apagada nem desduplicada aqui.
DO $$
DECLARE
  duplicated INTEGER;
BEGIN
  SELECT count(*) INTO duplicated FROM (
    SELECT 1 FROM "SourceBatch"
    GROUP BY "environment", "baseCnpj", "origin", "sha256"
    HAVING count(*) > 1
  ) AS groups;
  IF duplicated > 0 THEN
    RAISE EXCEPTION 'CBS 01A: % grupo(s) de SourceBatch com o mesmo escopo e sha256. Migration abortada sem alterações; resolva os lotes duplicados manualmente (ver ADR 004).', duplicated;
  END IF;
END
$$;

-- Versão por escopo e origem, na ordem de captura (id desempata).
UPDATE "SourceBatch" AS b
SET "version" = numbered."version"
FROM (
  SELECT "id", row_number() OVER (
    PARTITION BY "environment", "baseCnpj", "origin" ORDER BY "capturedAt", "id"
  )::INTEGER AS "version"
  FROM "SourceBatch"
) AS numbered
WHERE numbered."id" = b."id";

ALTER TABLE "SourceBatch" ALTER COLUMN "baseCnpj" SET NOT NULL,
ALTER COLUMN "environment" SET NOT NULL,
ALTER COLUMN "origin" SET NOT NULL,
ALTER COLUMN "version" SET NOT NULL;

-- CreateTable
CREATE TABLE "SourceBatchItem" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "itemKey" VARCHAR(64) NOT NULL,
    "amount" DECIMAL(18,2),

    CONSTRAINT "SourceBatchItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SapImport" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "layoutVersion" VARCHAR(32) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "version" INTEGER NOT NULL,
    "rawRef" VARCHAR(128),
    "rawBytes" INTEGER,
    "capturedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SapImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SourceBatchItem_batchId_ordinal_key" ON "SourceBatchItem"("batchId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "SapImport_environment_baseCnpj_layoutVersion_sha256_key" ON "SapImport"("environment", "baseCnpj", "layoutVersion", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "SapImport_environment_baseCnpj_layoutVersion_version_key" ON "SapImport"("environment", "baseCnpj", "layoutVersion", "version");

-- CreateIndex
CREATE UNIQUE INDEX "SourceBatch_environment_baseCnpj_origin_sha256_key" ON "SourceBatch"("environment", "baseCnpj", "origin", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "SourceBatch_environment_baseCnpj_origin_version_key" ON "SourceBatch"("environment", "baseCnpj", "origin", "version");

-- AddForeignKey
ALTER TABLE "SourceBatchItem" ADD CONSTRAINT "SourceBatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SourceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

