-- SPEC 03A (ADR 009) · rascunho de importação SAP: leitura e pré-validação, sem promoção.
-- Aditiva: três tabelas novas, nenhuma coluna existente alterada; SapImport (lote promovido, 03B) não é tocado.
-- Rascunho gerado com `prisma migrate diff` (nomes do Prisma) e acrescido dos CHECKs e dos gatilhos de guarda
-- (identidade imutável do rascunho, transição única RECEBIDO -> final, linhas/inconsistências append-only e só
-- enquanto o rascunho está RECEBIDO). Rollback manual: apps/persistence/test/fixtures/rollback-0007.sql (ADR 009).

-- CreateTable
CREATE TABLE "SapImportDraft" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "layoutVersion" VARCHAR(32) NOT NULL,
    "rawSha256" CHAR(64) NOT NULL,
    "optionsSha256" CHAR(64) NOT NULL,
    "options" JSONB NOT NULL,
    "format" VARCHAR(8) NOT NULL,
    "rawRef" VARCHAR(128) NOT NULL,
    "rawBytes" INTEGER NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'RECEBIDO',
    "jobId" UUID NOT NULL,
    "rowCount" INTEGER,
    "acceptedCount" INTEGER,
    "reviewCount" INTEGER,
    "rejectedCount" INTEGER,
    "issueCount" INTEGER,
    "blockingCount" INTEGER,
    "ignored" JSONB,
    "totals" JSONB,
    "stagingSha256" CHAR(64),
    "correlationId" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "SapImportDraft_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SapImportDraft_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "SapImportDraft_base_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$'),
    CONSTRAINT "SapImportDraft_layout_check" CHECK ("layoutVersion" ~ '^[A-Za-z0-9._-]{1,32}$'),
    CONSTRAINT "SapImportDraft_hashes_check" CHECK (
        "rawSha256" ~ '^[0-9a-f]{64}$' AND "optionsSha256" ~ '^[0-9a-f]{64}$'
        AND ("stagingSha256" IS NULL OR "stagingSha256" ~ '^[0-9a-f]{64}$')),
    CONSTRAINT "SapImportDraft_options_check" CHECK (jsonb_typeof("options") = 'object'),
    CONSTRAINT "SapImportDraft_format_check" CHECK ("format" IN ('CSV', 'XLSX')),
    -- Referência privada content-addressed e coerente com escopo, hash e formato (sap/{amb}/{raiz}/{sha}.{ext}).
    CONSTRAINT "SapImportDraft_raw_ref_check" CHECK (
        "rawRef" = 'sap/' || "environment" || '/' || "baseCnpj" || '/' || "rawSha256" || '.' || lower("format")),
    CONSTRAINT "SapImportDraft_raw_bytes_check" CHECK ("rawBytes" BETWEEN 1 AND 26214400),
    CONSTRAINT "SapImportDraft_state_check" CHECK ("state" IN ('RECEBIDO', 'VALIDADO', 'BLOQUEADO')),
    CONSTRAINT "SapImportDraft_correlation_check" CHECK (
        "correlationId" IS NULL OR "correlationId" ~ '^[A-Za-z0-9._:-]{1,64}$'),
    -- RECEBIDO não tem resultado; estado final tem todos os totais, coerentes entre si.
    CONSTRAINT "SapImportDraft_open_check" CHECK ("state" <> 'RECEBIDO' OR (
        "rowCount" IS NULL AND "acceptedCount" IS NULL AND "reviewCount" IS NULL AND "rejectedCount" IS NULL
        AND "issueCount" IS NULL AND "blockingCount" IS NULL AND "ignored" IS NULL AND "totals" IS NULL
        AND "stagingSha256" IS NULL AND "finishedAt" IS NULL)),
    CONSTRAINT "SapImportDraft_final_check" CHECK ("state" = 'RECEBIDO' OR (
        "rowCount" BETWEEN 0 AND 100000 AND "acceptedCount" >= 0 AND "reviewCount" >= 0 AND "rejectedCount" >= 0
        AND "acceptedCount" + "reviewCount" + "rejectedCount" = "rowCount"
        AND "issueCount" BETWEEN 0 AND 10001 AND "blockingCount" BETWEEN 0 AND "issueCount"
        AND jsonb_typeof("ignored") = 'object' AND jsonb_typeof("totals") = 'array'
        AND "stagingSha256" IS NOT NULL AND "finishedAt" IS NOT NULL)),
    -- VALIDADO = ao menos uma linha e nenhuma inconsistência; qualquer inconsistência (inclusive revisão) bloqueia.
    CONSTRAINT "SapImportDraft_validated_check" CHECK ("state" <> 'VALIDADO' OR (
        "issueCount" = 0 AND "rowCount" >= 1 AND "acceptedCount" = "rowCount")),
    CONSTRAINT "SapImportDraft_blocked_check" CHECK ("state" <> 'BLOQUEADO' OR "issueCount" >= 1)
);

-- CreateTable
CREATE TABLE "SapImportRow" (
    "id" UUID NOT NULL,
    "draftId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "sheet" VARCHAR(31),
    "line" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "original" JSONB NOT NULL,
    "cnpjBase" VARCHAR(8),
    "pa" CHAR(7),
    "documentKey" VARCHAR(44),
    "amount" DECIMAL(18,2),
    "metric" VARCHAR(32) NOT NULL,

    CONSTRAINT "SapImportRow_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SapImportRow_ordinal_check" CHECK ("ordinal" BETWEEN 1 AND 100000),
    CONSTRAINT "SapImportRow_line_check" CHECK ("line" >= 1),
    CONSTRAINT "SapImportRow_status_check" CHECK ("status" IN ('APTA', 'REVISAO', 'REJEITADA')),
    CONSTRAINT "SapImportRow_original_check" CHECK (jsonb_typeof("original") = 'object'),
    CONSTRAINT "SapImportRow_cnpj_check" CHECK ("cnpjBase" IS NULL OR "cnpjBase" ~ '^[0-9]{8}$'),
    CONSTRAINT "SapImportRow_pa_check" CHECK ("pa" IS NULL OR "pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "SapImportRow_key_check" CHECK ("documentKey" IS NULL OR "documentKey" ~ '^[0-9]{44}$'),
    CONSTRAINT "SapImportRow_metric_check" CHECK ("metric" ~ '^[A-Z_]{1,32}$'),
    -- Linha apta ou em revisão tem todos os campos normalizados; apta nunca é negativa (sinal só sob regra aprovada).
    CONSTRAINT "SapImportRow_normalized_check" CHECK ("status" = 'REJEITADA' OR (
        "cnpjBase" IS NOT NULL AND "pa" IS NOT NULL AND "documentKey" IS NOT NULL AND "amount" IS NOT NULL)),
    CONSTRAINT "SapImportRow_sign_check" CHECK ("status" <> 'APTA' OR "amount" >= 0)
);

-- CreateTable
CREATE TABLE "SapImportIssue" (
    "id" UUID NOT NULL,
    "draftId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "severity" VARCHAR(16) NOT NULL,
    "sheet" VARCHAR(31),
    "line" INTEGER,
    "column" VARCHAR(8),
    "field" VARCHAR(32),

    CONSTRAINT "SapImportIssue_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SapImportIssue_ordinal_check" CHECK ("ordinal" BETWEEN 1 AND 10001),
    CONSTRAINT "SapImportIssue_code_check" CHECK ("code" ~ '^[A-Z0-9_]{1,64}$'),
    CONSTRAINT "SapImportIssue_severity_check" CHECK ("severity" IN ('BLOQUEANTE', 'REVISAO')),
    CONSTRAINT "SapImportIssue_line_check" CHECK ("line" IS NULL OR "line" >= 1),
    CONSTRAINT "SapImportIssue_column_check" CHECK ("column" IS NULL OR "column" ~ '^([A-Z]{1,3}|[0-9]{1,5})$'),
    CONSTRAINT "SapImportIssue_field_check" CHECK (
        "field" IS NULL OR "field" IN ('cnpj_base', 'competencia', 'chave_documento', 'valor'))
);

-- CreateIndex
CREATE UNIQUE INDEX "SapImportDraft_jobId_key" ON "SapImportDraft"("jobId");

-- CreateIndex
CREATE INDEX "SapImportDraft_environment_baseCnpj_createdAt_idx" ON "SapImportDraft"("environment", "baseCnpj", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SapImportDraft_identity_key" ON "SapImportDraft"("environment", "baseCnpj", "layoutVersion", "rawSha256", "optionsSha256");

-- CreateIndex
CREATE UNIQUE INDEX "SapImportRow_draftId_ordinal_key" ON "SapImportRow"("draftId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "SapImportIssue_draftId_ordinal_key" ON "SapImportIssue"("draftId", "ordinal");

-- AddForeignKey
ALTER TABLE "SapImportDraft" ADD CONSTRAINT "SapImportDraft_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapImportRow" ADD CONSTRAINT "SapImportRow_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "SapImportDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapImportIssue" ADD CONSTRAINT "SapImportIssue_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "SapImportDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Rascunho: nasce RECEBIDO ligado a um job SAP_IMPORT do mesmo escopo; a única mudança admitida é a transição
-- única para VALIDADO/BLOQUEADO preenchendo os totais. Identidade, bruto e opções nunca mudam; nada é apagado.
CREATE FUNCTION cbs_sap_draft_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    result_columns CONSTANT text[] := ARRAY['state', 'rowCount', 'acceptedCount', 'reviewCount', 'rejectedCount',
        'issueCount', 'blockingCount', 'ignored', 'totals', 'stagingSha256', 'finishedAt'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state" <> 'RECEBIDO' OR NOT EXISTS (
            SELECT 1 FROM "Job" WHERE "id" = NEW."jobId" AND "kind" = 'SAP_IMPORT'
                AND "environment" = NEW."environment" AND "baseCnpj" = NEW."baseCnpj") THEN
            RAISE EXCEPTION 'SapImportDraft nasce RECEBIDO com job SAP_IMPORT do mesmo escopo' USING ERRCODE = '55000';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD."state" = 'RECEBIDO' AND NEW."state" IN ('VALIDADO', 'BLOQUEADO')
        AND (to_jsonb(NEW) - result_columns) = (to_jsonb(OLD) - result_columns) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'SapImportDraft só admite a transição única RECEBIDO -> VALIDADO/BLOQUEADO' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "SapImportDraft_guard" BEFORE INSERT OR UPDATE OR DELETE ON "SapImportDraft"
    FOR EACH ROW EXECUTE FUNCTION cbs_sap_draft_guard();
CREATE TRIGGER "SapImportDraft_no_truncate" BEFORE TRUNCATE ON "SapImportDraft"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_draft_guard();

-- Linhas e inconsistências: append-only, e só entram enquanto o rascunho está RECEBIDO (staging aberto).
CREATE FUNCTION cbs_sap_staging_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF EXISTS (SELECT 1 FROM "SapImportDraft" WHERE "id" = NEW."draftId" AND "state" = 'RECEBIDO') THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION '% só aceita inclusão em rascunho RECEBIDO', TG_TABLE_NAME USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION '% é append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "SapImportRow_append_only" BEFORE INSERT OR UPDATE OR DELETE ON "SapImportRow"
    FOR EACH ROW EXECUTE FUNCTION cbs_sap_staging_append_only();
CREATE TRIGGER "SapImportRow_no_truncate" BEFORE TRUNCATE ON "SapImportRow"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_staging_append_only();
CREATE TRIGGER "SapImportIssue_append_only" BEFORE INSERT OR UPDATE OR DELETE ON "SapImportIssue"
    FOR EACH ROW EXECUTE FUNCTION cbs_sap_staging_append_only();
CREATE TRIGGER "SapImportIssue_no_truncate" BEFORE TRUNCATE ON "SapImportIssue"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_staging_append_only();

-- Job SAP_IMPORT ligado a rascunho só conclui depois da finalização do rascunho (mesma transação de
-- POST /sap-drafts/:id/finalize); o /jobs/:id/complete genérico não fecha um rascunho aberto.
CREATE FUNCTION cbs_sap_job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."state" = 'SUCCEEDED' AND OLD."state" <> 'SUCCEEDED' AND EXISTS (
        SELECT 1 FROM "SapImportDraft" WHERE "jobId" = NEW."id" AND "state" = 'RECEBIDO') THEN
        RAISE EXCEPTION 'Job de rascunho SAP só conclui com o rascunho finalizado' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Job_sap_draft_guard" BEFORE UPDATE OF "state" ON "Job"
    FOR EACH ROW WHEN (NEW."kind" = 'SAP_IMPORT') EXECUTE FUNCTION cbs_sap_job_guard();
