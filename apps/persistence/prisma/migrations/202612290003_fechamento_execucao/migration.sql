-- SPEC 04D-3 (ADR 023) · fechamento de uma execução: ExecucaoCobertura (a cobertura que o run usou estava comprovada?) e
-- FechamentoExecucao (registro único, com a lista de aceites congelada). Aditiva: duas tabelas novas, nenhuma linha
-- existente muda. As duas são append-only (UPDATE, DELETE e TRUNCATE recusados). Run anterior fica sem cobertura até a mesma
-- evidência ser executada de novo. A FK composta com o CHECK só deixa fechar run com cobertura gravada como comprovada. Quem
-- decide as demais regras é a API (cbs.fechamentos). autorId é só referência (sem FK), como em TratativaEvento.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0028.sql (aborta se houver fechamento).

-- CreateTable
CREATE TABLE "ExecucaoCobertura" (
    "runId" UUID NOT NULL,
    "comprovada" BOOLEAN NOT NULL,

    CONSTRAINT "ExecucaoCobertura_pkey" PRIMARY KEY ("runId")
);

-- CreateTable
CREATE TABLE "FechamentoExecucao" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "comprovada" BOOLEAN NOT NULL,
    "resultHash" CHAR(64) NOT NULL,
    "situacao" VARCHAR(24) NOT NULL,
    "ressalvas" JSONB NOT NULL,
    "motivo" VARCHAR(500) NOT NULL,
    "autorId" UUID NOT NULL,
    "autorNome" VARCHAR(120) NOT NULL,
    "fechadoEm" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlationId" VARCHAR(64) NOT NULL,

    CONSTRAINT "FechamentoExecucao_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FechamentoExecucao_comprovada_check" CHECK ("comprovada"),
    CONSTRAINT "FechamentoExecucao_hash_check" CHECK ("resultHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "FechamentoExecucao_situacao_check" CHECK ("situacao" IN ('FECHADA', 'FECHADA_COM_RESSALVAS')),
    -- [{findingId, casoId, revisao}]: vazia só em FECHADA, e até 200.
    CONSTRAINT "FechamentoExecucao_ressalvas_check" CHECK (CASE WHEN jsonb_typeof("ressalvas") = 'array'
        THEN jsonb_array_length("ressalvas") <= 200 AND ("situacao" = 'FECHADA') = (jsonb_array_length("ressalvas") = 0)
        ELSE false END),
    CONSTRAINT "FechamentoExecucao_motivo_check" CHECK (btrim("motivo", E' \t\n\r') <> ''),
    CONSTRAINT "FechamentoExecucao_correlation_check" CHECK ("correlationId" ~ '^[A-Za-z0-9._:-]{1,64}$')
);

-- CreateIndex
CREATE UNIQUE INDEX "ExecucaoCobertura_runId_comprovada_key" ON "ExecucaoCobertura"("runId", "comprovada");

-- CreateIndex
CREATE UNIQUE INDEX "FechamentoExecucao_runId_key" ON "FechamentoExecucao"("runId");

-- AddForeignKey
ALTER TABLE "ExecucaoCobertura" ADD CONSTRAINT "ExecucaoCobertura_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ReconciliationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FechamentoExecucao" ADD CONSTRAINT "FechamentoExecucao_cobertura_fkey" FOREIGN KEY ("runId", "comprovada") REFERENCES "ExecucaoCobertura"("runId", "comprovada") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION cbs_fechamento_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% é append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ExecucaoCobertura_append_only" BEFORE UPDATE OR DELETE ON "ExecucaoCobertura"
    FOR EACH ROW EXECUTE FUNCTION cbs_fechamento_append_only();
CREATE TRIGGER "ExecucaoCobertura_no_truncate" BEFORE TRUNCATE ON "ExecucaoCobertura"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_fechamento_append_only();
CREATE TRIGGER "FechamentoExecucao_append_only" BEFORE UPDATE OR DELETE ON "FechamentoExecucao"
    FOR EACH ROW EXECUTE FUNCTION cbs_fechamento_append_only();
CREATE TRIGGER "FechamentoExecucao_no_truncate" BEFORE TRUNCATE ON "FechamentoExecucao"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_fechamento_append_only();
