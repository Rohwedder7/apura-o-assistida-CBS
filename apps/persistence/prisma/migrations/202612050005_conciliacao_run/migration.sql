-- SPEC 04A-2a (ADR 012) · run persistido do motor de débitos: ReconciliationRun e ReconciliationFinding. Aditiva:
-- duas tabelas novas, nenhum dado existente alterado. Rascunho gerado com `prisma migrate diff` (nomes do Prisma) e
-- acrescido dos CHECKs e gatilhos de guarda: as duas tabelas são append-only (UPDATE, DELETE e TRUNCATE recusados), o
-- run só existe com exatamente findingCount resultados gravados na mesma instrução (ordinais 1..n) e a completude é
-- conferida de novo no commit. Nada aqui recalcula status ou hash: isso é da FastAPI (cbs/motor_debitos.py).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0009.sql (ADR 012).

-- CreateTable
CREATE TABLE "ReconciliationRun" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "corte" TIMESTAMPTZ(6) NOT NULL,
    "layout" VARCHAR(64) NOT NULL,
    "regraVersao" VARCHAR(64) NOT NULL,
    "tolerancia" DECIMAL(18,2) NOT NULL,
    "agregacao" JSONB NOT NULL,
    "manifestSha256" CHAR(64) NOT NULL,
    "inputSha256" CHAR(64) NOT NULL,
    "runKeySha256" CHAR(64) NOT NULL,
    "resultHash" CHAR(64) NOT NULL,
    "evidenceKind" VARCHAR(32) NOT NULL,
    "coverageOrigin" VARCHAR(16) NOT NULL,
    "rfbItems" INTEGER NOT NULL,
    "sapItems" INTEGER NOT NULL,
    "contagens" JSONB NOT NULL,
    "ponte" JSONB NOT NULL,
    "findingCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconciliationRun_pkey" PRIMARY KEY ("id"),
    -- Nesta fatia só existe o run de demonstração com evidência sintética e cobertura injetada (ADR 012, D5).
    CONSTRAINT "ReconciliationRun_environment_check" CHECK ("environment" = 'demo'),
    CONSTRAINT "ReconciliationRun_evidence_check" CHECK ("evidenceKind" = 'SINTETICA_SOFTWARE'),
    CONSTRAINT "ReconciliationRun_coverage_origin_check" CHECK ("coverageOrigin" = 'INJETADA'),
    CONSTRAINT "ReconciliationRun_cnpj_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$'),
    CONSTRAINT "ReconciliationRun_pa_check" CHECK ("pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "ReconciliationRun_labels_check" CHECK (
        "layout" ~ '^[A-Za-z0-9._:-]{1,64}$' AND "regraVersao" ~ '^[A-Za-z0-9._:-]{1,64}$'),
    CONSTRAINT "ReconciliationRun_tolerance_check" CHECK ("tolerancia" >= 0),
    CONSTRAINT "ReconciliationRun_hashes_check" CHECK (
        "manifestSha256" ~ '^[0-9a-f]{64}$' AND "inputSha256" ~ '^[0-9a-f]{64}$'
        AND "runKeySha256" ~ '^[0-9a-f]{64}$' AND "resultHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "ReconciliationRun_json_check" CHECK (
        jsonb_typeof("agregacao") = 'object' AND jsonb_typeof("contagens") = 'object'
        AND jsonb_typeof("ponte") = 'object'),
    -- Cada grupo tem ao menos um item: findingCount <= itens dos dois lados; contagens.grupos = findingCount.
    CONSTRAINT "ReconciliationRun_counts_check" CHECK (
        "rfbItems" BETWEEN 0 AND 5000 AND "sapItems" BETWEEN 0 AND 5000
        AND "findingCount" BETWEEN 0 AND "rfbItems" + "sapItems"
        AND CASE WHEN jsonb_typeof("contagens" -> 'grupos') = 'number'
            THEN ("contagens" ->> 'grupos')::numeric = "findingCount" ELSE false END)
);

-- CreateTable
CREATE TABLE "ReconciliationFinding" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "natureza" VARCHAR(16) NOT NULL,
    "modelo" VARCHAR(32) NOT NULL,
    "origem" VARCHAR(32) NOT NULL,
    "chave" VARCHAR(44) NOT NULL,
    "metrica" VARCHAR(64) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "motivo" VARCHAR(64),
    "ladoObservado" VARCHAR(3),
    "rfb" DECIMAL(24,2),
    "sap" DECIMAL(24,2),
    "delta" DECIMAL(24,2),
    "efeitoPonte" DECIMAL(24,2),
    "composicao" JSONB NOT NULL,

    CONSTRAINT "ReconciliationFinding_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReconciliationFinding_ordinal_check" CHECK ("ordinal" BETWEEN 1 AND 10000),
    CONSTRAINT "ReconciliationFinding_identity_check" CHECK (
        "pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'
        AND "natureza" IN ('DEBITO', 'CREDITO', 'PAGAMENTO', 'RECOLHIMENTO')
        AND "modelo" ~ '^[0-9A-Z_]{1,32}$' AND "origem" ~ '^[0-9A-Z_]{1,32}$'
        AND "chave" ~ '^[0-9]{44}$' AND "metrica" ~ '^[A-Z_]{1,64}$'),
    CONSTRAINT "ReconciliationFinding_status_check" CHECK ("status" IN ('CONCILIADO', 'DIVERGENTE',
        'DENTRO_DA_TOLERANCIA', 'SO_RECEITA', 'SO_SAP', 'AMBIGUO', 'COBERTURA_PENDENTE', 'NAO_COMPARAVEL')),
    CONSTRAINT "ReconciliationFinding_reason_check" CHECK ("motivo" IS NULL OR "motivo" ~ '^[A-Z0-9_]{1,64}$'),
    CONSTRAINT "ReconciliationFinding_side_check" CHECK ("ladoObservado" IS NULL OR "ladoObservado" IN ('RFB', 'SAP')),
    -- Ausência nunca vira zero: delta só existe com os dois lados e é SAP - RFB (ADR 011). Sem CHECK de sinal.
    CONSTRAINT "ReconciliationFinding_delta_check" CHECK (
        "delta" IS NULL OR ("rfb" IS NOT NULL AND "sap" IS NOT NULL AND "delta" = "sap" - "rfb")),
    CONSTRAINT "ReconciliationFinding_composition_check" CHECK (
        jsonb_typeof("composicao") = 'object' AND jsonb_typeof("composicao" -> 'rfb') = 'array'
        AND jsonb_typeof("composicao" -> 'sap') = 'array')
);

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationRun_environment_baseCnpj_runKeySha256_key" ON "ReconciliationRun"("environment", "baseCnpj", "runKeySha256");

-- CreateIndex
CREATE INDEX "ReconciliationFinding_runId_status_idx" ON "ReconciliationFinding"("runId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationFinding_runId_ordinal_key" ON "ReconciliationFinding"("runId", "ordinal");

-- AddForeignKey
ALTER TABLE "ReconciliationFinding" ADD CONSTRAINT "ReconciliationFinding_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ReconciliationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Run e resultados são append-only: um run publicado nunca muda nem some (reprocessar = novo run).
CREATE FUNCTION cbs_recon_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% é append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ReconciliationRun_append_only" BEFORE UPDATE OR DELETE ON "ReconciliationRun"
    FOR EACH ROW EXECUTE FUNCTION cbs_recon_append_only();
CREATE TRIGGER "ReconciliationRun_no_truncate" BEFORE TRUNCATE ON "ReconciliationRun"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_recon_append_only();
CREATE TRIGGER "ReconciliationFinding_append_only" BEFORE UPDATE OR DELETE ON "ReconciliationFinding"
    FOR EACH ROW EXECUTE FUNCTION cbs_recon_append_only();
CREATE TRIGGER "ReconciliationFinding_no_truncate" BEFORE TRUNCATE ON "ReconciliationFinding"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_recon_append_only();

-- No commit: o run tem exatamente findingCount resultados (publicação atômica, nunca parcial nem vazia por engano).
CREATE FUNCTION cbs_recon_run_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM "ReconciliationFinding" WHERE "runId" = NEW."id") <> NEW."findingCount" THEN
        RAISE EXCEPTION 'ReconciliationRun sem todos os resultados' USING ERRCODE = '55000';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "ReconciliationRun_complete" AFTER INSERT ON "ReconciliationRun"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cbs_recon_run_complete();

-- Ao fim de cada inclusão: resultados no PA do run, ordinal <= findingCount e o run com exatamente findingCount
-- resultados. Com UNIQUE (runId, ordinal), isso fixa os ordinais em 1..n; inclusão parcial ou posterior é recusada.
CREATE FUNCTION cbs_recon_finding_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM new_findings n JOIN "ReconciliationRun" r ON r."id" = n."runId"
        WHERE n."pa" <> r."pa" OR n."ordinal" > r."findingCount") THEN
        RAISE EXCEPTION 'ReconciliationFinding fora do PA ou da numeração do run' USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
        SELECT 1 FROM (SELECT DISTINCT "runId" FROM new_findings) t
        JOIN "ReconciliationRun" r ON r."id" = t."runId"
        WHERE (SELECT count(*) FROM "ReconciliationFinding" f WHERE f."runId" = r."id") <> r."findingCount") THEN
        RAISE EXCEPTION 'ReconciliationFinding: run precisa receber todos os resultados de uma vez' USING ERRCODE = '55000';
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER "ReconciliationFinding_complete_check" AFTER INSERT ON "ReconciliationFinding"
    REFERENCING NEW TABLE AS new_findings FOR EACH STATEMENT EXECUTE FUNCTION cbs_recon_finding_check();
