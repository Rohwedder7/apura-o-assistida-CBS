-- SPEC 04D-1 (ADR 022) · tratativa de um resultado da conciliação: TratativaCaso (identidade do documento) e
-- TratativaEvento (histórico). Aditiva: duas tabelas novas, nenhuma linha existente muda. As duas são append-only
-- (UPDATE, DELETE e TRUNCATE recusados) e a revisão de cada evento é a última do caso + 1. Não há coluna de situação
-- atual: ela é a do último evento. O valor calculado continua só em ReconciliationFinding, que nada aqui altera.
-- autorId é só referência (sem FK), como em AccessAudit; autorNome é o nome no momento do registro.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0026.sql (aborta se houver registro).

-- CreateTable
CREATE TABLE "TratativaCaso" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "evidenceKind" VARCHAR(32) NOT NULL,
    "pa" CHAR(7) NOT NULL,
    "natureza" VARCHAR(16) NOT NULL,
    "modelo" VARCHAR(32) NOT NULL,
    "origem" VARCHAR(32) NOT NULL,
    "chave" VARCHAR(100) NOT NULL,
    "metrica" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TratativaCaso_pkey" PRIMARY KEY ("id"),
    -- Mesmos domínios do run (só demonstração); os demais campos são copiados do resultado, que já os confere.
    CONSTRAINT "TratativaCaso_escopo_check" CHECK ("environment" = 'demo' AND "baseCnpj" ~ '^[0-9A-Z]{8}$'
        AND "evidenceKind" IN ('SINTETICA_SOFTWARE', 'DADOS_GRAVADOS')),
    CONSTRAINT "TratativaCaso_chave_check" CHECK (char_length("chave") BETWEEN 1 AND 100)
);

-- CreateTable
CREATE TABLE "TratativaEvento" (
    "id" UUID NOT NULL,
    "casoId" UUID NOT NULL,
    "revisao" INTEGER NOT NULL,
    "findingId" UUID NOT NULL,
    "tipo" VARCHAR(16) NOT NULL,
    "situacao" VARCHAR(16) NOT NULL,
    "motivo" VARCHAR(500) NOT NULL,
    "evidencia" VARCHAR(500),
    "autorId" UUID NOT NULL,
    "autorNome" VARCHAR(120) NOT NULL,
    "ocorridoEm" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlationId" VARCHAR(64) NOT NULL,

    CONSTRAINT "TratativaEvento_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TratativaEvento_revisao_check" CHECK ("revisao" >= 1),
    CONSTRAINT "TratativaEvento_tipo_check" CHECK ("tipo" = 'ANALISE'),
    CONSTRAINT "TratativaEvento_situacao_check" CHECK ("situacao" IN ('EM_ANALISE', 'AGUARDANDO')),
    -- Motivo obrigatório; evidência, quando existe, também tem conteúdo.
    CONSTRAINT "TratativaEvento_textos_check" CHECK (btrim("motivo", E' \t\n\r') <> ''
        AND ("evidencia" IS NULL OR btrim("evidencia", E' \t\n\r') <> '')),
    CONSTRAINT "TratativaEvento_correlation_check" CHECK ("correlationId" ~ '^[A-Za-z0-9._:-]{1,64}$')
);

-- CreateIndex
CREATE UNIQUE INDEX "TratativaCaso_identidade_key" ON "TratativaCaso"("environment", "baseCnpj", "evidenceKind", "pa", "natureza", "modelo", "origem", "chave", "metrica");

-- CreateIndex
CREATE UNIQUE INDEX "TratativaEvento_casoId_revisao_key" ON "TratativaEvento"("casoId", "revisao");

-- AddForeignKey
ALTER TABLE "TratativaEvento" ADD CONSTRAINT "TratativaEvento_casoId_fkey" FOREIGN KEY ("casoId") REFERENCES "TratativaCaso"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TratativaEvento" ADD CONSTRAINT "TratativaEvento_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "ReconciliationFinding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION cbs_tratativa_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% é append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "TratativaCaso_append_only" BEFORE UPDATE OR DELETE ON "TratativaCaso"
    FOR EACH ROW EXECUTE FUNCTION cbs_tratativa_append_only();
CREATE TRIGGER "TratativaCaso_no_truncate" BEFORE TRUNCATE ON "TratativaCaso"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_tratativa_append_only();
CREATE TRIGGER "TratativaEvento_append_only" BEFORE UPDATE OR DELETE ON "TratativaEvento"
    FOR EACH ROW EXECUTE FUNCTION cbs_tratativa_append_only();
CREATE TRIGGER "TratativaEvento_no_truncate" BEFORE TRUNCATE ON "TratativaEvento"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_tratativa_append_only();

-- Sem lacuna nem repetição, mesmo em gravação fora do serviço; a UNIQUE decide a corrida entre transações.
CREATE FUNCTION cbs_tratativa_revisao() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."revisao" <> (SELECT COALESCE(max("revisao"), 0) + 1 FROM "TratativaEvento" WHERE "casoId" = NEW."casoId") THEN
        RAISE EXCEPTION 'TratativaEvento com revisão fora da sequência do caso' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "TratativaEvento_revisao" BEFORE INSERT ON "TratativaEvento"
    FOR EACH ROW EXECUTE FUNCTION cbs_tratativa_revisao();
