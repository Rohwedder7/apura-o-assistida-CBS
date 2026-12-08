-- SPEC 02C (ADR 008) · fatos RFB versionados e declaração de cobertura append-only.
-- Aditiva: duas tabelas novas, nenhuma coluna alterada; lotes sint-1 já promovidos ficam como estão (sem fatos e sem
-- declaração) e nunca são reclassificados. Rascunho gerado com `prisma migrate diff` (nomes do Prisma) e acrescido dos
-- CHECKs, do índice único parcial da declaração aberta e dos gatilhos append-only (o Prisma não os representa).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0006.sql (ADR 008).

-- CreateTable
CREATE TABLE "RfbFactVersion" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "itemKey" VARCHAR(64) NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "metric" VARCHAR(32) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "originAt" TIMESTAMPTZ(6) NOT NULL,
    "originSource" VARCHAR(16) NOT NULL,
    "knownAt" TIMESTAMPTZ(6) NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "versionSeq" INTEGER NOT NULL,
    "batchId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,

    CONSTRAINT "RfbFactVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbFactVersion_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbFactVersion_base_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$'),
    CONSTRAINT "RfbFactVersion_item_key_check" CHECK (length("itemKey") >= 1),
    CONSTRAINT "RfbFactVersion_pa_check" CHECK ("pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "RfbFactVersion_metric_check" CHECK (
        ("feed" = 'DEBITOS' AND "metric" IN ('DEBITO_APURADO', 'DEBITO_SALDO', 'DEBITO_EXTINTO'))
        OR ("feed" = 'CREDITOS' AND "metric" IN ('CREDITO_APURADO', 'CREDITO_A_APROPRIAR', 'CREDITO_APROPRIADO',
            'CREDITO_UTILIZADO', 'CREDITO_SALDO'))
        OR ("feed" = 'PAGAMENTOS' AND "metric" IN ('PAGAMENTO_PRINCIPAL', 'PAGAMENTO_MULTA', 'PAGAMENTO_JUROS',
            'PAGAMENTO_TOTAL'))
        OR ("feed" = 'RECOLHIMENTOS' AND "metric" IN ('RECOLHIMENTO_PRINCIPAL', 'RECOLHIMENTO_MULTA',
            'RECOLHIMENTO_JUROS', 'RECOLHIMENTO_TOTAL'))),
    CONSTRAINT "RfbFactVersion_origin_source_check" CHECK ("originSource" IN ('ATUALIZADO_EM', 'GERADO_EM')),
    CONSTRAINT "RfbFactVersion_content_hash_check" CHECK ("contentHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "RfbFactVersion_version_seq_check" CHECK ("versionSeq" >= 1),
    CONSTRAINT "RfbFactVersion_ordinal_check" CHECK ("ordinal" >= 1)
);

-- CreateTable
CREATE TABLE "FeedCoverage" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "side" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "seq" INTEGER NOT NULL,
    "state" VARCHAR(16) NOT NULL,
    "reasons" VARCHAR(64)[],
    "batchId" UUID NOT NULL,
    "baselineRef" VARCHAR(128),
    "reviewer" VARCHAR(128),
    "validFrom" TIMESTAMPTZ(6) NOT NULL,
    "validTo" TIMESTAMPTZ(6),
    "rulesVersion" VARCHAR(32) NOT NULL,

    CONSTRAINT "FeedCoverage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FeedCoverage_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "FeedCoverage_base_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$'),
    -- O lado SAP (03B) ainda não grava declaração: hoje só RFB.
    CONSTRAINT "FeedCoverage_side_check" CHECK ("side" = 'RFB'),
    CONSTRAINT "FeedCoverage_seq_check" CHECK ("seq" >= 1),
    CONSTRAINT "FeedCoverage_state_check" CHECK ("state" IN ('COMPLETA', 'PARCIAL', 'INDETERMINADA')),
    CONSTRAINT "FeedCoverage_reasons_check" CHECK (
        "reasons" IS NOT NULL AND cardinality("reasons") BETWEEN 1 AND 8 AND array_position("reasons", NULL) IS NULL
        AND array_to_string("reasons", ',') ~ '^[A-Z0-9_]{1,64}(,[A-Z0-9_]{1,64})*$'),
    -- COMPLETA só com baseline revisado identificado (referência + revisor).
    CONSTRAINT "FeedCoverage_complete_check" CHECK (
        "state" <> 'COMPLETA' OR ("baselineRef" IS NOT NULL AND "reviewer" IS NOT NULL)),
    CONSTRAINT "FeedCoverage_baseline_check" CHECK (
        "baselineRef" IS NULL OR "baselineRef" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
    CONSTRAINT "FeedCoverage_reviewer_check" CHECK (
        "reviewer" IS NULL OR "reviewer" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
    CONSTRAINT "FeedCoverage_rules_version_check" CHECK ("rulesVersion" ~ '^[A-Za-z0-9._-]{1,32}$'),
    CONSTRAINT "FeedCoverage_validity_check" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom")
);

-- CreateIndex
CREATE INDEX "RfbFactVersion_environment_baseCnpj_feed_pa_metric_knownAt_idx" ON "RfbFactVersion"("environment", "baseCnpj", "feed", "pa", "metric", "knownAt");

-- CreateIndex
CREATE UNIQUE INDEX "RfbFactVersion_environment_baseCnpj_feed_itemKey_pa_metric__key" ON "RfbFactVersion"("environment", "baseCnpj", "feed", "itemKey", "pa", "metric", "versionSeq");

-- CreateIndex
CREATE UNIQUE INDEX "RfbFactVersion_batchId_itemKey_pa_metric_key" ON "RfbFactVersion"("batchId", "itemKey", "pa", "metric");

-- CreateIndex
CREATE UNIQUE INDEX "RfbFactVersion_batchId_ordinal_key" ON "RfbFactVersion"("batchId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "FeedCoverage_batchId_key" ON "FeedCoverage"("batchId");

-- CreateIndex
CREATE INDEX "FeedCoverage_environment_baseCnpj_side_feed_validFrom_idx" ON "FeedCoverage"("environment", "baseCnpj", "side", "feed", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "FeedCoverage_environment_baseCnpj_side_feed_seq_key" ON "FeedCoverage"("environment", "baseCnpj", "side", "feed", "seq");

-- No máximo uma declaração aberta por escopo e lado (fora do schema.prisma: o Prisma não representa índice parcial).
CREATE UNIQUE INDEX "FeedCoverage_open_key" ON "FeedCoverage"("environment", "baseCnpj", "side", "feed")
    WHERE "validTo" IS NULL;

-- AddForeignKey
ALTER TABLE "RfbFactVersion" ADD CONSTRAINT "RfbFactVersion_batchId_ordinal_fkey" FOREIGN KEY ("batchId", "ordinal") REFERENCES "SourceBatchItem"("batchId", "ordinal") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbFactVersion" ADD CONSTRAINT "RfbFactVersion_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SourceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedCoverage" ADD CONSTRAINT "FeedCoverage_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SourceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only no banco: versão de fato nunca muda nem some.
CREATE FUNCTION cbs_fact_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'RfbFactVersion é append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "RfbFactVersion_append_only" BEFORE UPDATE OR DELETE ON "RfbFactVersion"
    FOR EACH ROW EXECUTE FUNCTION cbs_fact_append_only();
CREATE TRIGGER "RfbFactVersion_no_truncate" BEFORE TRUNCATE ON "RfbFactVersion"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_fact_append_only();

-- Declaração: única mudança admitida é fechar a vigência (validTo nulo -> instante), sem tocar nas demais colunas.
CREATE FUNCTION cbs_coverage_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD."validTo" IS NULL AND NEW."validTo" IS NOT NULL
        AND (to_jsonb(NEW) - 'validTo') = (to_jsonb(OLD) - 'validTo') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'FeedCoverage é append-only (só validTo pode ser preenchido, uma vez)' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "FeedCoverage_append_only" BEFORE UPDATE OR DELETE ON "FeedCoverage"
    FOR EACH ROW EXECUTE FUNCTION cbs_coverage_append_only();
CREATE TRIGGER "FeedCoverage_no_truncate" BEFORE TRUNCATE ON "FeedCoverage"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_coverage_append_only();
