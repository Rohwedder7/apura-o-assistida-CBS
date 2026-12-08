-- SPEC 02D-3 · fatos no formato oficial da Receita (ADR 013, D8-D13).
-- Aditiva: alarga itemKey (64 -> 128, sem reescrita em PostgreSQL), acrescenta colunas anuláveis em RfbFactVersion e
-- SyncRequest e troca o CHECK de métrica por um superconjunto. Sem UPDATE, DELETE ou backfill: os fatos sint-2 já
-- promovidos ficam como estão (todas as colunas novas nulas, forma "legada"). O append-only de RfbFactVersion continua.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0011.sql (aborta se houver fato oficial).

-- AlterTable
ALTER TABLE "SourceBatchItem" ALTER COLUMN "itemKey" SET DATA TYPE VARCHAR(128);

-- AlterTable
ALTER TABLE "RfbFactVersion" ALTER COLUMN "itemKey" SET DATA TYPE VARCHAR(128),
ADD COLUMN     "attributes" JSONB,
ADD COLUMN     "documentKey" VARCHAR(100),
ADD COLUMN     "documento" INTEGER,
ADD COLUMN     "numeroDarf" VARCHAR(17),
ADD COLUMN     "origem" INTEGER,
ADD COLUMN     "perspective" VARCHAR(16),
ADD COLUMN     "sequencial" INTEGER,
ADD COLUMN     "sourcePointer" VARCHAR(160),
ADD COLUMN     "tipo" INTEGER,
ADD COLUMN     "valueSource" VARCHAR(16);

-- AlterTable
ALTER TABLE "SyncRequest" ADD COLUMN     "rejectedSha256" CHAR(64),
ADD COLUMN     "rejectionPath" VARCHAR(256);

ALTER TABLE "SyncRequest"
  ADD CONSTRAINT "SyncRequest_rejected_sha256_check" CHECK ("rejectedSha256" IS NULL OR "rejectedSha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "SyncRequest_rejection_path_check" CHECK (
    "rejectionPath" IS NULL OR "rejectionPath" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$');

-- Métricas: superconjunto (os nomes da 02C continuam válidos).
ALTER TABLE "RfbFactVersion" DROP CONSTRAINT "RfbFactVersion_metric_check";
ALTER TABLE "RfbFactVersion" ADD CONSTRAINT "RfbFactVersion_metric_check" CHECK (
    ("feed" = 'DEBITOS' AND "metric" IN ('DEBITO_APURADO', 'DEBITO_SALDO', 'DEBITO_EXTINTO', 'DEBITO_EXCEDENTE',
        'DEBITO_INEXIGIVEL', 'DEBITO_SUSPENSO', 'DEBITO_PGTO_ANTECIPADO'))
    OR ("feed" = 'CREDITOS' AND "metric" IN ('CREDITO_APURADO', 'CREDITO_A_APROPRIAR', 'CREDITO_APROPRIADO',
        'CREDITO_UTILIZADO', 'CREDITO_SALDO', 'CREDITO_EXCEDENTE', 'CREDITO_INAPROPRIAVEL', 'CREDITO_SUSPENSO',
        'CREDITO_PRESCRITO', 'CREDITO_INUTILIZAVEL', 'CREDITO_RESTABELECIDO', 'CREDITO_PEDIDO_RESSARCIMENTO'))
    OR ("feed" = 'PAGAMENTOS' AND "metric" IN ('PAGAMENTO_PRINCIPAL', 'PAGAMENTO_MULTA', 'PAGAMENTO_JUROS',
        'PAGAMENTO_TOTAL'))
    OR ("feed" = 'RECOLHIMENTOS' AND "metric" IN ('RECOLHIMENTO_PRINCIPAL', 'RECOLHIMENTO_MULTA',
        'RECOLHIMENTO_JUROS', 'RECOLHIMENTO_TOTAL')));

-- Forma do fato: legado (02C, tudo nulo), documento (débitos/créditos) ou financeiro (pagamentos/recolhimentos).
-- Tudo-ou-nada por forma, e o itemKey é exatamente a identidade of1 (D8).
ALTER TABLE "RfbFactVersion" ADD CONSTRAINT "RfbFactVersion_official_form_check" CHECK (
    (
      "origem" IS NULL AND "documento" IS NULL AND "documentKey" IS NULL AND "tipo" IS NULL AND "numeroDarf" IS NULL
      AND "sequencial" IS NULL AND "perspective" IS NULL AND "sourcePointer" IS NULL AND "valueSource" IS NULL
      AND "attributes" IS NULL AND length("itemKey") <= 64
    ) OR (
      "feed" IN ('DEBITOS', 'CREDITOS') AND "origem" IS NOT NULL AND "documento" IS NOT NULL
      AND "documentKey" IS NOT NULL AND "tipo" IS NULL AND "numeroDarf" IS NULL AND "sequencial" IS NULL
      AND "perspective" IS NULL AND "sourcePointer" IS NOT NULL AND "valueSource" IS NOT NULL
      AND "attributes" IS NOT NULL AND "originSource" = 'ATUALIZADO_EM'
      AND "itemKey" = 'of1:' || "origem" || ':' || "documento" || ':' || "documentKey"
    ) OR (
      "feed" IN ('PAGAMENTOS', 'RECOLHIMENTOS') AND "tipo" IS NOT NULL AND "numeroDarf" IS NOT NULL
      AND "sequencial" IS NOT NULL AND "perspective" IS NOT NULL AND "origem" IS NULL AND "documento" IS NULL
      AND "documentKey" IS NULL AND "sourcePointer" IS NOT NULL AND "valueSource" = 'INFORMADO'
      AND "attributes" IS NOT NULL AND "originSource" = 'GERADO_EM'
      AND "itemKey" = 'of1:' || "tipo" || ':' || "numeroDarf" || ':' || "sequencial"
      AND "perspective" = CASE "feed" WHEN 'PAGAMENTOS' THEN 'CONTRIBUINTE' ELSE 'ADQUIRENTE' END
      AND ("feed" = 'PAGAMENTOS' OR "tipo" = 1)
    )),
  ADD CONSTRAINT "RfbFactVersion_origem_check" CHECK (
    "origem" IS NULL OR "origem" IN (0, 20, 21, 22, 30, 31, 32, 50, 51, 52, 53, 54, 55)),
  ADD CONSTRAINT "RfbFactVersion_documento_check" CHECK (
    "documento" IS NULL OR "documento" IN (55, 57, 62, 63, 64, 65, 66, 67, 91, 92, 93, 94, 97)),
  ADD CONSTRAINT "RfbFactVersion_document_key_check" CHECK ("documentKey" IS NULL OR length("documentKey") >= 1),
  ADD CONSTRAINT "RfbFactVersion_tipo_check" CHECK ("tipo" IS NULL OR "tipo" IN (1, 2)),
  ADD CONSTRAINT "RfbFactVersion_numero_darf_check" CHECK ("numeroDarf" IS NULL OR "numeroDarf" ~ '^[0-9]{17}$'),
  ADD CONSTRAINT "RfbFactVersion_sequencial_check" CHECK ("sequencial" IS NULL OR "sequencial" BETWEEN 1 AND 99999999),
  ADD CONSTRAINT "RfbFactVersion_source_pointer_check" CHECK (
    "sourcePointer" IS NULL OR "sourcePointer" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$'),
  ADD CONSTRAINT "RfbFactVersion_value_source_check" CHECK (
    "valueSource" IS NULL OR "valueSource" = 'INFORMADO' OR ("valueSource" = 'OMITIDO_ZERO' AND "amount" = 0)),
  -- attributes fechado: objeto só com as chaves publicadas e valores texto.
  ADD CONSTRAINT "RfbFactVersion_attributes_check" CHECK (
    "attributes" IS NULL OR (jsonb_typeof("attributes") = 'object'
      AND ("attributes" - ARRAY['emissao', 'registro', 'dataArrecadacao', 'vencimento', 'chaveDFE', 'niAdquirente',
        'niContribuinte', 'niFornecedor']) = '{}'::jsonb
      AND NOT jsonb_path_exists("attributes", '$.* ? (@.type() != "string")')));
