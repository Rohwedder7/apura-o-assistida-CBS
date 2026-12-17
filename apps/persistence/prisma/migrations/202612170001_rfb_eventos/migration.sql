-- SPEC 06F-3 (ADR 018 D6) · eventos da integração com a Receita, append-only.
-- Aditiva: uma tabela nova, sem chave estrangeira (jobId, empresaId e atorId são só referências: apagar o job, a
-- empresa ou o usuário não pode depender do evento nem o evento pode impedir o TRUNCATE de outra tabela). Sem texto
-- livre nem JSON: cada coluna é um código fechado, um identificador ou um número. Nunca payload, token, raiz, CNPJ,
-- ticket, host ou URL. O id (SERIAL) é o cursor da leitura (ordem de gravação).
-- O evento é gravado pela persistência na MESMA transação do fato, sob SAVEPOINT (src/rfbEvents.ts): fato revertido
-- não deixa evento; evento que falha não desfaz o fato (o evento pode faltar; a trilha de configuração continua nas
-- versões de "RfbConfigVersion").
-- Rollback manual: apps/persistence/test/fixtures/rollback-0016.sql.

-- CreateTable
CREATE TABLE "RfbEvent" (
    "id" SERIAL NOT NULL,
    "ocorridoEm" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlationId" VARCHAR(64) NOT NULL,
    "origem" VARCHAR(16) NOT NULL,
    "tipo" VARCHAR(32) NOT NULL,
    "ambiente" VARCHAR(16) NOT NULL,
    "versaoConfig" INTEGER,
    "jobId" UUID,
    "empresaId" UUID,
    "atorId" UUID,
    "codigo" VARCHAR(64) NOT NULL,
    "resultado" VARCHAR(16) NOT NULL,
    "duracaoMs" INTEGER,

    CONSTRAINT "RfbEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RfbEvent_correlation_check" CHECK ("correlationId" ~ '^[A-Za-z0-9._:-]{1,64}$'),
    CONSTRAINT "RfbEvent_origem_check" CHECK ("origem" IN ('api', 'worker', 'persistence')),
    CONSTRAINT "RfbEvent_tipo_check" CHECK ("tipo" IN ('CONFIG_ALTERADA', 'CREDENCIAL_ALTERADA', 'TOKEN_DESFECHO',
        'TESTE_SOLICITADO', 'TESTE_CONCLUIDO', 'CONSULTA_SOLICITADA', 'CONSULTA_ESTADO', 'CONSULTA_INGERIDA',
        'JOB_ADIADO', 'JOB_FALHOU')),
    CONSTRAINT "RfbEvent_ambiente_check" CHECK ("ambiente" IN ('homologacao', 'producao')),
    CONSTRAINT "RfbEvent_versao_check" CHECK ("versaoConfig" IS NULL OR "versaoConfig" >= 1),
    CONSTRAINT "RfbEvent_codigo_check" CHECK ("codigo" ~ '^[A-Z0-9_]{1,64}$'),
    CONSTRAINT "RfbEvent_resultado_check" CHECK ("resultado" IN ('SUCESSO', 'FALHA', 'PENDENTE')),
    CONSTRAINT "RfbEvent_duracao_check" CHECK ("duracaoMs" IS NULL OR "duracaoMs" >= 0)
);

-- CreateIndex
CREATE INDEX "RfbEvent_ambiente_id_idx" ON "RfbEvent"("ambiente", "id");
CREATE INDEX "RfbEvent_tipo_id_idx" ON "RfbEvent"("tipo", "id");
CREATE INDEX "RfbEvent_jobId_idx" ON "RfbEvent"("jobId");
CREATE INDEX "RfbEvent_correlationId_idx" ON "RfbEvent"("correlationId");

-- Append-only: UPDATE, DELETE e TRUNCATE recusados (mesmo modelo de RfbConfigVersion, migration 202612150001).
CREATE FUNCTION cbs_rfb_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'RfbEvent é append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER "RfbEvent_append_only" BEFORE UPDATE OR DELETE ON "RfbEvent"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_event_append_only();
CREATE TRIGGER "RfbEvent_no_truncate" BEFORE TRUNCATE ON "RfbEvent"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_event_append_only();
