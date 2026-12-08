-- SPEC 03B (ADR 010) · confirmação do rascunho SAP VALIDADO: lote SapImport promovido, fatos SapFact e abrangência
-- SapCoverage. Aditiva: colunas novas anuláveis em SapImport (o lote legado da 01A fica com todas nulas e continua
-- válido), duas tabelas novas e nenhum dado existente alterado. Rascunho gerado com `prisma migrate diff` (nomes do
-- Prisma) e acrescido dos CHECKs e dos gatilhos de guarda: SapImport, SapFact e SapCoverage são append-only; o lote
-- promovido nasce de rascunho VALIDADO coerente, ligado à versão anterior do escopo, e só é gravado com abrangência e
-- todos os fatos na mesma transação. Rollback manual: apps/persistence/test/fixtures/rollback-0008.sql (ADR 010).

-- AlterTable
ALTER TABLE "SapImport" ADD COLUMN     "controls" JSONB,
ADD COLUMN     "draftId" UUID,
ADD COLUMN     "factCount" INTEGER,
ADD COLUMN     "keySha256" CHAR(64),
ADD COLUMN     "mode" VARCHAR(16),
ADD COLUMN     "optionsSha256" CHAR(64),
ADD COLUMN     "previousId" UUID,
ADD COLUMN     "promotedAt" TIMESTAMPTZ(6),
ADD COLUMN     "repeatedKeys" INTEGER,
ADD COLUMN     "requestSha256" CHAR(64),
ADD COLUMN     "stagingSha256" CHAR(64);

-- Lote legado (01A): todos os campos de promoção nulos. Lote promovido (03B): todos presentes (previousId só é nulo
-- na versão 1, conferido no gatilho), hashes hexadecimais, modo conhecido e contagens coerentes.
ALTER TABLE "SapImport" ADD CONSTRAINT "SapImport_promotion_check" CHECK (
    ("draftId" IS NULL AND "previousId" IS NULL AND "optionsSha256" IS NULL AND "stagingSha256" IS NULL
        AND "keySha256" IS NULL AND "requestSha256" IS NULL AND "mode" IS NULL AND "promotedAt" IS NULL
        AND "factCount" IS NULL AND "repeatedKeys" IS NULL AND "controls" IS NULL)
    OR ("draftId" IS NOT NULL AND "optionsSha256" ~ '^[0-9a-f]{64}$' AND "stagingSha256" ~ '^[0-9a-f]{64}$'
        AND "keySha256" ~ '^[0-9a-f]{64}$' AND "requestSha256" ~ '^[0-9a-f]{64}$'
        AND "mode" IN ('SUBSTITUI', 'COMPLEMENTA') AND "promotedAt" IS NOT NULL
        AND "factCount" BETWEEN 1 AND 100000 AND "repeatedKeys" BETWEEN 0 AND "factCount"
        AND jsonb_typeof("controls") = 'object' AND "rawRef" IS NOT NULL AND "rawBytes" IS NOT NULL));

-- CreateTable
CREATE TABLE "SapFact" (
    "id" UUID NOT NULL,
    "importId" UUID NOT NULL,
    "rowId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "sheet" VARCHAR(31),
    "line" INTEGER NOT NULL,
    "cnpjBase" VARCHAR(8) NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "documentKey" VARCHAR(44) NOT NULL,
    "metric" VARCHAR(32) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "SapFact_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SapFact_ordinal_check" CHECK ("ordinal" BETWEEN 1 AND 100000),
    CONSTRAINT "SapFact_line_check" CHECK ("line" >= 1),
    CONSTRAINT "SapFact_cnpj_check" CHECK ("cnpjBase" ~ '^[0-9]{8}$'),
    CONSTRAINT "SapFact_pa_check" CHECK ("pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "SapFact_key_check" CHECK ("documentKey" ~ '^[0-9]{44}$'),
    CONSTRAINT "SapFact_metric_check" CHECK ("metric" ~ '^[A-Z_]{1,32}$'),
    CONSTRAINT "SapFact_sign_check" CHECK ("amount" >= 0)
);

-- CreateTable
CREATE TABLE "SapCoverage" (
    "importId" UUID NOT NULL,
    "competencias" CHAR(7)[],
    "branches" VARCHAR(16) NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SapCoverage_pkey" PRIMARY KEY ("importId"),
    -- 1 a 24 competências AAAA-MM, sem nulo; filiais declaradas pelo operador; nunca verificada nesta fase.
    CONSTRAINT "SapCoverage_competencias_check" CHECK (
        "competencias" IS NOT NULL AND cardinality("competencias") BETWEEN 1 AND 24
        AND array_position("competencias", NULL) IS NULL
        AND array_to_string("competencias", ',') ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])(,20[2-9][0-9]-(0[1-9]|1[0-2]))*$'),
    CONSTRAINT "SapCoverage_branches_check" CHECK ("branches" IN ('TODAS', 'PARCIAIS')),
    CONSTRAINT "SapCoverage_unverified_check" CHECK (NOT "verified")
);

-- CreateIndex
CREATE UNIQUE INDEX "SapFact_rowId_key" ON "SapFact"("rowId");

-- CreateIndex
CREATE INDEX "SapFact_importId_pa_metric_documentKey_idx" ON "SapFact"("importId", "pa", "metric", "documentKey");

-- CreateIndex
CREATE UNIQUE INDEX "SapFact_importId_ordinal_key" ON "SapFact"("importId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "SapImport_draftId_key" ON "SapImport"("draftId");

-- CreateIndex
CREATE UNIQUE INDEX "SapImport_environment_baseCnpj_keySha256_key" ON "SapImport"("environment", "baseCnpj", "keySha256");

-- AddForeignKey
ALTER TABLE "SapImport" ADD CONSTRAINT "SapImport_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "SapImportDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapImport" ADD CONSTRAINT "SapImport_previousId_fkey" FOREIGN KEY ("previousId") REFERENCES "SapImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapFact" ADD CONSTRAINT "SapFact_importId_fkey" FOREIGN KEY ("importId") REFERENCES "SapImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapFact" ADD CONSTRAINT "SapFact_rowId_fkey" FOREIGN KEY ("rowId") REFERENCES "SapImportRow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapCoverage" ADD CONSTRAINT "SapCoverage_importId_fkey" FOREIGN KEY ("importId") REFERENCES "SapImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- SapImport é append-only (legado e promovido). O lote promovido nasce de rascunho VALIDADO com o mesmo escopo,
-- layout, bruto, opções e staging; factCount = linhas aptas; previousId = versão imediatamente anterior do escopo.
CREATE FUNCTION cbs_sap_promo_import_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    draft "SapImportDraft"%ROWTYPE;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'SapImport é append-only' USING ERRCODE = '55000';
    END IF;
    IF NEW."draftId" IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT * INTO draft FROM "SapImportDraft" WHERE "id" = NEW."draftId";
    IF NOT FOUND OR draft."state" <> 'VALIDADO' OR draft."environment" <> NEW."environment"
        OR draft."baseCnpj" <> NEW."baseCnpj" OR draft."layoutVersion" <> NEW."layoutVersion"
        OR draft."rawSha256" <> NEW."sha256" OR draft."optionsSha256" <> NEW."optionsSha256"
        OR draft."stagingSha256" <> NEW."stagingSha256" OR draft."rawRef" <> NEW."rawRef"
        OR draft."rawBytes" <> NEW."rawBytes" OR draft."acceptedCount" <> NEW."factCount" THEN
        RAISE EXCEPTION 'SapImport promovido exige rascunho VALIDADO coerente' USING ERRCODE = '55000';
    END IF;
    IF (NEW."version" = 1 AND NEW."previousId" IS NOT NULL) OR (NEW."version" > 1 AND NOT EXISTS (
        SELECT 1 FROM "SapImport" WHERE "id" = NEW."previousId" AND "environment" = NEW."environment"
            AND "baseCnpj" = NEW."baseCnpj" AND "layoutVersion" = NEW."layoutVersion"
            AND "version" = NEW."version" - 1)) THEN
        RAISE EXCEPTION 'SapImport promovido liga-se à versão anterior do escopo' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "SapImport_guard" BEFORE INSERT OR UPDATE OR DELETE ON "SapImport"
    FOR EACH ROW EXECUTE FUNCTION cbs_sap_promo_import_guard();
CREATE TRIGGER "SapImport_no_truncate" BEFORE TRUNCATE ON "SapImport"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_promo_import_guard();

-- No commit: lote promovido tem abrangência e exatamente factCount fatos (promoção atômica, nunca parcial).
CREATE FUNCTION cbs_sap_promo_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."draftId" IS NOT NULL AND (
        NOT EXISTS (SELECT 1 FROM "SapCoverage" WHERE "importId" = NEW."id")
        OR (SELECT count(*) FROM "SapFact" WHERE "importId" = NEW."id") <> NEW."factCount") THEN
        RAISE EXCEPTION 'SapImport promovido sem abrangência ou com fatos incompletos' USING ERRCODE = '55000';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "SapImport_promotion_complete" AFTER INSERT ON "SapImport"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cbs_sap_promo_complete();

-- Abrangência: append-only; só para lote promovido e antes dos fatos (mesma transação da promoção).
CREATE FUNCTION cbs_sap_promo_coverage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF EXISTS (SELECT 1 FROM "SapImport" WHERE "id" = NEW."importId" AND "draftId" IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM "SapFact" WHERE "importId" = NEW."importId") THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'SapCoverage só acompanha lote promovido, antes dos fatos' USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION 'SapCoverage é append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "SapCoverage_guard" BEFORE INSERT OR UPDATE OR DELETE ON "SapCoverage"
    FOR EACH ROW EXECUTE FUNCTION cbs_sap_promo_coverage_guard();
CREATE TRIGGER "SapCoverage_no_truncate" BEFORE TRUNCATE ON "SapCoverage"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_promo_coverage_guard();

-- Fatos: append-only.
CREATE FUNCTION cbs_sap_promo_fact_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'SapFact é append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "SapFact_append_only" BEFORE UPDATE OR DELETE ON "SapFact"
    FOR EACH ROW EXECUTE FUNCTION cbs_sap_promo_fact_append_only();
CREATE TRIGGER "SapFact_no_truncate" BEFORE TRUNCATE ON "SapFact"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_promo_fact_append_only();

-- Ao fim de cada inclusão: todo fato é cópia exata de uma linha APTA do rascunho do próprio lote, dentro da
-- abrangência declarada, e o lote fica com exatamente factCount fatos (inclusão parcial ou posterior é recusada).
CREATE FUNCTION cbs_sap_promo_fact_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM new_facts n
        JOIN "SapImport" i ON i."id" = n."importId"
        LEFT JOIN "SapCoverage" c ON c."importId" = i."id"
        LEFT JOIN "SapImportRow" r ON r."id" = n."rowId"
        WHERE i."draftId" IS NULL OR c."importId" IS NULL OR NOT (n."pa" = ANY (c."competencias"))
            OR r."id" IS NULL OR r."draftId" <> i."draftId" OR r."status" <> 'APTA' OR r."ordinal" <> n."ordinal"
            OR r."sheet" IS DISTINCT FROM n."sheet" OR r."line" <> n."line" OR r."cnpjBase" <> n."cnpjBase"
            OR r."pa" <> n."pa" OR r."documentKey" <> n."documentKey" OR r."metric" <> n."metric"
            OR r."amount" <> n."amount") THEN
        RAISE EXCEPTION 'SapFact precisa copiar linha APTA do rascunho do lote, na abrangência' USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
        SELECT 1 FROM (SELECT DISTINCT "importId" FROM new_facts) t
        JOIN "SapImport" i ON i."id" = t."importId"
        WHERE (SELECT count(*) FROM "SapFact" f WHERE f."importId" = i."id") <> i."factCount") THEN
        RAISE EXCEPTION 'SapFact: lote precisa receber todos os fatos de uma vez' USING ERRCODE = '55000';
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER "SapFact_promotion_check" AFTER INSERT ON "SapFact"
    REFERENCING NEW TABLE AS new_facts FOR EACH STATEMENT EXECUTE FUNCTION cbs_sap_promo_fact_check();
