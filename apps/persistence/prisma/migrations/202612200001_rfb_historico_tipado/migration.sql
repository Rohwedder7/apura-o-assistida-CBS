-- SPEC 02H-S1 · histórico tipado dos arquivos oficiais da Receita.
-- Aditiva: seis tabelas novas; nenhuma linha antiga é tocada e o EAV ("SourceBatchItem" + "RfbFactVersion") continua
-- sendo a fonte de leitura (a troca fica na 04E). Uma linha por registro do arquivo, com todos os campos do schema:
-- dinheiro NUMERIC(18,2) sem CHECK de sinal (estorno sem regra), opcional omitido no arquivo = NULL (nunca zero),
-- instantes TIMESTAMPTZ(6). Append-only: UPDATE, DELETE e TRUNCATE recusados por gatilho. Chaves estrangeiras
-- ON DELETE RESTRICT. Gravado só por src/batches.ts (promoção com paridade) e src/syncs.ts (drift de ingestão).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0019.sql (antes do rollback-0018); aborta se houver
-- histórico gravado.

-- CreateTable
CREATE TABLE "RfbArquivo" (
    "batchId" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "tiqueteSolicitacao" VARCHAR(128) NOT NULL,
    "ni" CHAR(8) NOT NULL,
    "niInformado" VARCHAR(14) NOT NULL,
    "niConsumidor" VARCHAR(14) NOT NULL,
    "geradoEm" TIMESTAMPTZ(6) NOT NULL,
    "schemaVersion" VARCHAR(32) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "escritaPor" VARCHAR(16) NOT NULL,
    "knownAt" TIMESTAMPTZ(6) NOT NULL,
    "registros" INTEGER NOT NULL,

    CONSTRAINT "RfbArquivo_pkey" PRIMARY KEY ("batchId"),
    CONSTRAINT "RfbArquivo_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbArquivo_ni_check" CHECK ("ni" ~ '^[0-9]{8}$' AND "ni" = "baseCnpj"),
    CONSTRAINT "RfbArquivo_ni_informado_check" CHECK (
        "niInformado" ~ '^([0-9]{8}|[0-9]{14})$' AND left("niInformado", 8) = "ni"),
    CONSTRAINT "RfbArquivo_ni_consumidor_check" CHECK ("niConsumidor" ~ '^([0-9]{11}|[0-9]{14})$'),
    CONSTRAINT "RfbArquivo_tiquete_check" CHECK (length("tiqueteSolicitacao") >= 1),
    CONSTRAINT "RfbArquivo_schema_version_check" CHECK (length("schemaVersion") >= 1),
    CONSTRAINT "RfbArquivo_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "RfbArquivo_escrita_check" CHECK ("escritaPor" IN ('INGESTAO', 'REPROCESSAMENTO', 'BACKFILL')),
    CONSTRAINT "RfbArquivo_registros_check" CHECK ("registros" >= 0)
);

-- CreateTable
CREATE TABLE "RfbDebitoVersao" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "itemKey" VARCHAR(128) NOT NULL,
    "origem" INTEGER NOT NULL,
    "documento" INTEGER NOT NULL,
    "chave" VARCHAR(100) NOT NULL,
    "emissao" TIMESTAMPTZ(6) NOT NULL,
    "registro" TIMESTAMPTZ(6) NOT NULL,
    "atualizacao" TIMESTAMPTZ(6) NOT NULL,
    "sourcePointer" VARCHAR(160) NOT NULL,
    "knownAt" TIMESTAMPTZ(6) NOT NULL,
    "valorHash" CHAR(64) NOT NULL,
    "apurado" DECIMAL(18,2) NOT NULL,
    "saldoDevedor" DECIMAL(18,2) NOT NULL,
    "excedente" DECIMAL(18,2),
    "inexigivel" DECIMAL(18,2),
    "suspenso" DECIMAL(18,2),
    "pgtoAntecipado" DECIMAL(18,2),
    "extinto" DECIMAL(18,2),

    CONSTRAINT "RfbDebitoVersao_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbDebitoVersao_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbDebitoVersao_base_check" CHECK ("baseCnpj" ~ '^[0-9]{8}$'),
    CONSTRAINT "RfbDebitoVersao_ordinal_check" CHECK ("ordinal" >= 1),
    CONSTRAINT "RfbDebitoVersao_pa_check" CHECK ("pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "RfbDebitoVersao_origem_check" CHECK (
        "origem" IN (0, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 50, 51, 52, 53, 54, 55, 56)),
    CONSTRAINT "RfbDebitoVersao_documento_check" CHECK (
        "documento" IN (55, 57, 62, 63, 64, 65, 66, 67, 83, 91, 92, 93, 94, 97, 98)),
    CONSTRAINT "RfbDebitoVersao_chave_check" CHECK (length("chave") >= 1),
    CONSTRAINT "RfbDebitoVersao_item_key_check" CHECK (
        "itemKey" = 'of1:' || "origem" || ':' || "documento" || ':' || "chave"),
    CONSTRAINT "RfbDebitoVersao_pointer_check" CHECK ("sourcePointer" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$'),
    CONSTRAINT "RfbDebitoVersao_hash_check" CHECK ("valorHash" ~ '^[0-9a-f]{64}$')
);

-- CreateTable
CREATE TABLE "RfbCreditoVersao" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "itemKey" VARCHAR(128) NOT NULL,
    "origem" INTEGER NOT NULL,
    "documento" INTEGER NOT NULL,
    "chave" VARCHAR(100) NOT NULL,
    "emissao" TIMESTAMPTZ(6) NOT NULL,
    "registro" TIMESTAMPTZ(6) NOT NULL,
    "atualizacao" TIMESTAMPTZ(6) NOT NULL,
    "sourcePointer" VARCHAR(160) NOT NULL,
    "knownAt" TIMESTAMPTZ(6) NOT NULL,
    "valorHash" CHAR(64) NOT NULL,
    "apurado" DECIMAL(18,2) NOT NULL,
    "saldoCredor" DECIMAL(18,2) NOT NULL,
    "excedente" DECIMAL(18,2),
    "inapropriavel" DECIMAL(18,2),
    "suspenso" DECIMAL(18,2),
    "prescrito" DECIMAL(18,2),
    "aApropriar" DECIMAL(18,2),
    "apropriado" DECIMAL(18,2),
    "inutilizavel" DECIMAL(18,2),
    "utilizado" DECIMAL(18,2),
    "restabelecido" DECIMAL(18,2),
    "pedidoRessarcimento" DECIMAL(18,2),

    CONSTRAINT "RfbCreditoVersao_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbCreditoVersao_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbCreditoVersao_base_check" CHECK ("baseCnpj" ~ '^[0-9]{8}$'),
    CONSTRAINT "RfbCreditoVersao_ordinal_check" CHECK ("ordinal" >= 1),
    CONSTRAINT "RfbCreditoVersao_pa_check" CHECK ("pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "RfbCreditoVersao_origem_check" CHECK (
        "origem" IN (0, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 50, 51, 52, 53, 54, 55, 56)),
    CONSTRAINT "RfbCreditoVersao_documento_check" CHECK (
        "documento" IN (55, 57, 62, 63, 64, 65, 66, 67, 83, 91, 92, 93, 94, 97, 98)),
    CONSTRAINT "RfbCreditoVersao_chave_check" CHECK (length("chave") >= 1),
    CONSTRAINT "RfbCreditoVersao_item_key_check" CHECK (
        "itemKey" = 'of1:' || "origem" || ':' || "documento" || ':' || "chave"),
    CONSTRAINT "RfbCreditoVersao_pointer_check" CHECK ("sourcePointer" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$'),
    CONSTRAINT "RfbCreditoVersao_hash_check" CHECK ("valorHash" ~ '^[0-9a-f]{64}$')
);

-- CreateTable
CREATE TABLE "RfbDarfVersao" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "dataArrecadacao" DATE NOT NULL,
    "numeroDarf" CHAR(17) NOT NULL,
    "tipo" INTEGER NOT NULL,
    "niAdquirente" CHAR(14),
    "niContribuinte" CHAR(14),
    "sourcePointer" VARCHAR(160) NOT NULL,

    CONSTRAINT "RfbDarfVersao_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbDarfVersao_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbDarfVersao_base_check" CHECK ("baseCnpj" ~ '^[0-9]{8}$'),
    CONSTRAINT "RfbDarfVersao_ordinal_check" CHECK ("ordinal" >= 1),
    CONSTRAINT "RfbDarfVersao_numero_check" CHECK ("numeroDarf" ~ '^[0-9]{17}$'),
    CONSTRAINT "RfbDarfVersao_ni_check" CHECK (
        ("niAdquirente" IS NULL OR "niAdquirente" ~ '^[0-9]{14}$')
        AND ("niContribuinte" IS NULL OR "niContribuinte" ~ '^[0-9]{14}$')),
    -- RAD (pagamento tipo 1): adquirente; PCONT (pagamento tipo 2): contribuinte; recolhimento tipo 1: nenhum.
    CONSTRAINT "RfbDarfVersao_forma_check" CHECK (
        ("feed" = 'PAGAMENTOS' AND "tipo" = 1 AND "niAdquirente" IS NOT NULL AND "niContribuinte" IS NULL)
        OR ("feed" = 'PAGAMENTOS' AND "tipo" = 2 AND "niContribuinte" IS NOT NULL AND "niAdquirente" IS NULL)
        OR ("feed" = 'RECOLHIMENTOS' AND "tipo" = 1 AND "niAdquirente" IS NULL AND "niContribuinte" IS NULL)),
    CONSTRAINT "RfbDarfVersao_pointer_check" CHECK ("sourcePointer" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$')
);

-- CreateTable
CREATE TABLE "RfbDarfComposicao" (
    "id" UUID NOT NULL,
    "darfId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "numeroDarf" CHAR(17) NOT NULL,
    "tipo" INTEGER NOT NULL,
    "sequencial" INTEGER NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "itemKey" VARCHAR(128) NOT NULL,
    "vencimentoTexto" VARCHAR(40) NOT NULL,
    "vencimentoData" DATE,
    "vencimentoEm" TIMESTAMPTZ(6),
    "niContribuinte" CHAR(14),
    "niFornecedor" CHAR(14),
    "chaveDfe" VARCHAR(100),
    "principal" DECIMAL(18,2) NOT NULL,
    "multa" DECIMAL(18,2) NOT NULL,
    "juros" DECIMAL(18,2) NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "originAt" TIMESTAMPTZ(6) NOT NULL,
    "knownAt" TIMESTAMPTZ(6) NOT NULL,
    "valorHash" CHAR(64) NOT NULL,
    "sourcePointer" VARCHAR(160) NOT NULL,

    CONSTRAINT "RfbDarfComposicao_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbDarfComposicao_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbDarfComposicao_base_check" CHECK ("baseCnpj" ~ '^[0-9]{8}$'),
    CONSTRAINT "RfbDarfComposicao_ordinal_check" CHECK ("ordinal" >= 1),
    CONSTRAINT "RfbDarfComposicao_numero_check" CHECK ("numeroDarf" ~ '^[0-9]{17}$'),
    CONSTRAINT "RfbDarfComposicao_tipo_check" CHECK (
        ("feed" = 'PAGAMENTOS' AND "tipo" IN (1, 2)) OR ("feed" = 'RECOLHIMENTOS' AND "tipo" = 1)),
    CONSTRAINT "RfbDarfComposicao_sequencial_check" CHECK ("sequencial" BETWEEN 1 AND 99999999),
    CONSTRAINT "RfbDarfComposicao_pa_check" CHECK ("pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'),
    CONSTRAINT "RfbDarfComposicao_item_key_check" CHECK (
        "itemKey" = 'of1:' || "tipo" || ':' || "numeroDarf" || ':' || "sequencial"),
    -- RAD: vencimento date-time; PCONT e recolhimento: date. Sempre exatamente um dos dois.
    CONSTRAINT "RfbDarfComposicao_vencimento_check" CHECK (
        length("vencimentoTexto") >= 1 AND (
          ("feed" = 'PAGAMENTOS' AND "tipo" = 1 AND "vencimentoEm" IS NOT NULL AND "vencimentoData" IS NULL)
          OR (NOT ("feed" = 'PAGAMENTOS' AND "tipo" = 1) AND "vencimentoData" IS NOT NULL AND "vencimentoEm" IS NULL))),
    CONSTRAINT "RfbDarfComposicao_ni_check" CHECK (
        ("niContribuinte" IS NULL OR "niContribuinte" ~ '^[0-9]{14}$')
        AND ("niFornecedor" IS NULL OR "niFornecedor" ~ '^[0-9]{14}$')),
    -- niFornecedor obrigatório só (e somente) em recolhimento; niContribuinte só em RAD; chaveDFE nunca em PCONT.
    CONSTRAINT "RfbDarfComposicao_fornecedor_check" CHECK (("feed" = 'RECOLHIMENTOS') = ("niFornecedor" IS NOT NULL)),
    CONSTRAINT "RfbDarfComposicao_contribuinte_check" CHECK (
        "niContribuinte" IS NULL OR ("feed" = 'PAGAMENTOS' AND "tipo" = 1)),
    CONSTRAINT "RfbDarfComposicao_chave_check" CHECK (
        "chaveDfe" IS NULL OR (length("chaveDfe") >= 1 AND NOT ("feed" = 'PAGAMENTOS' AND "tipo" = 2))),
    CONSTRAINT "RfbDarfComposicao_pointer_check" CHECK ("sourcePointer" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$'),
    CONSTRAINT "RfbDarfComposicao_hash_check" CHECK ("valorHash" ~ '^[0-9a-f]{64}$')
);

-- CreateTable
CREATE TABLE "RfbSchemaDrift" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "feed" "Feed" NOT NULL,
    "etapa" VARCHAR(16) NOT NULL,
    "codigo" VARCHAR(64) NOT NULL,
    "caminho" VARCHAR(256),
    "schemaVersion" VARCHAR(32) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "batchId" UUID,
    "ocorridoEm" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RfbSchemaDrift_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbSchemaDrift_environment_check" CHECK ("environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "RfbSchemaDrift_etapa_check" CHECK ("etapa" IN ('INGESTAO', 'REPROCESSAMENTO', 'BACKFILL')),
    CONSTRAINT "RfbSchemaDrift_codigo_check" CHECK ("codigo" ~ '^[A-Z0-9_]{1,64}$'),
    CONSTRAINT "RfbSchemaDrift_caminho_check" CHECK (
        "caminho" IS NULL OR "caminho" ~ '^(/[A-Za-z0-9_-]{1,64}){1,16}$'),
    CONSTRAINT "RfbSchemaDrift_schema_version_check" CHECK ("schemaVersion" ~ '^[A-Za-z0-9._-]{1,32}$'),
    CONSTRAINT "RfbSchemaDrift_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$')
);

-- CreateIndex
CREATE INDEX "RfbDebitoVersao_environment_baseCnpj_pa_itemKey_atualizacao_idx" ON "RfbDebitoVersao"("environment", "baseCnpj", "pa", "itemKey", "atualizacao" DESC, "knownAt");

-- CreateIndex
CREATE UNIQUE INDEX "RfbDebitoVersao_batchId_ordinal_key" ON "RfbDebitoVersao"("batchId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "RfbDebitoVersao_batchId_pa_itemKey_key" ON "RfbDebitoVersao"("batchId", "pa", "itemKey");

-- CreateIndex
CREATE INDEX "RfbCreditoVersao_environment_baseCnpj_pa_itemKey_atualizaca_idx" ON "RfbCreditoVersao"("environment", "baseCnpj", "pa", "itemKey", "atualizacao" DESC, "knownAt");

-- CreateIndex
CREATE UNIQUE INDEX "RfbCreditoVersao_batchId_ordinal_key" ON "RfbCreditoVersao"("batchId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "RfbCreditoVersao_batchId_pa_itemKey_key" ON "RfbCreditoVersao"("batchId", "pa", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "RfbDarfVersao_batchId_ordinal_key" ON "RfbDarfVersao"("batchId", "ordinal");

-- CreateIndex
CREATE INDEX "RfbDarfComposicao_environment_baseCnpj_feed_pa_itemKey_orig_idx" ON "RfbDarfComposicao"("environment", "baseCnpj", "feed", "pa", "itemKey", "originAt" DESC, "knownAt");

-- CreateIndex
CREATE UNIQUE INDEX "RfbDarfComposicao_batchId_ordinal_key" ON "RfbDarfComposicao"("batchId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "RfbDarfComposicao_batchId_pa_itemKey_key" ON "RfbDarfComposicao"("batchId", "pa", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "RfbSchemaDrift_etapa_requestId_sha256_schemaVersion_codigo_key" ON "RfbSchemaDrift"("etapa", "requestId", "sha256", "schemaVersion", "codigo");

-- AddForeignKey
ALTER TABLE "RfbArquivo" ADD CONSTRAINT "RfbArquivo_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SourceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbDebitoVersao" ADD CONSTRAINT "RfbDebitoVersao_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "RfbArquivo"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbCreditoVersao" ADD CONSTRAINT "RfbCreditoVersao_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "RfbArquivo"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbDarfVersao" ADD CONSTRAINT "RfbDarfVersao_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "RfbArquivo"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbDarfComposicao" ADD CONSTRAINT "RfbDarfComposicao_darfId_fkey" FOREIGN KEY ("darfId") REFERENCES "RfbDarfVersao"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbDarfComposicao" ADD CONSTRAINT "RfbDarfComposicao_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "RfbArquivo"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbSchemaDrift" ADD CONSTRAINT "RfbSchemaDrift_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "SyncRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfbSchemaDrift" ADD CONSTRAINT "RfbSchemaDrift_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SourceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- O arquivo repete o escopo, o feed, o sha256 e a versão do schema do lote: divergência = recusa na inserção.
CREATE FUNCTION cbs_rfb_arquivo_coerente() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "SourceBatch" AS b WHERE b."id" = NEW."batchId"
        AND b."environment" = NEW."environment" AND b."baseCnpj" = NEW."baseCnpj"
        AND b."origin" = 'RFB_' || NEW."feed"::text AND b."sha256" = NEW."sha256"
        AND b."schemaVersion" = NEW."schemaVersion") THEN
        RAISE EXCEPTION 'RfbArquivo incoerente com o lote' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "RfbArquivo_coerente" BEFORE INSERT ON "RfbArquivo"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_arquivo_coerente();

-- Append-only: UPDATE, DELETE e TRUNCATE recusados nas seis tabelas (mesmo modelo de "RfbFactVersion").
CREATE FUNCTION cbs_rfb_historico_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% é append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER "RfbArquivo_append_only" BEFORE UPDATE OR DELETE ON "RfbArquivo"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbArquivo_no_truncate" BEFORE TRUNCATE ON "RfbArquivo"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbDebitoVersao_append_only" BEFORE UPDATE OR DELETE ON "RfbDebitoVersao"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbDebitoVersao_no_truncate" BEFORE TRUNCATE ON "RfbDebitoVersao"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbCreditoVersao_append_only" BEFORE UPDATE OR DELETE ON "RfbCreditoVersao"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbCreditoVersao_no_truncate" BEFORE TRUNCATE ON "RfbCreditoVersao"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbDarfVersao_append_only" BEFORE UPDATE OR DELETE ON "RfbDarfVersao"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbDarfVersao_no_truncate" BEFORE TRUNCATE ON "RfbDarfVersao"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbDarfComposicao_append_only" BEFORE UPDATE OR DELETE ON "RfbDarfComposicao"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbDarfComposicao_no_truncate" BEFORE TRUNCATE ON "RfbDarfComposicao"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbSchemaDrift_append_only" BEFORE UPDATE OR DELETE ON "RfbSchemaDrift"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_historico_append_only();
CREATE TRIGGER "RfbSchemaDrift_no_truncate" BEFORE TRUNCATE ON "RfbSchemaDrift"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_historico_append_only();
