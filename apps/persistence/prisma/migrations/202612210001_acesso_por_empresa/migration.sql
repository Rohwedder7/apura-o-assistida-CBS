-- SPEC 06A (ADR 020) · acesso por empresa: vínculo por raiz e trilha de acesso append-only.
-- Aditiva: duas tabelas novas; nenhuma linha existente muda. Seed: só os ADMINs atuais recebem OPERACAO nas raízes
-- distintas das empresas já cadastradas (OPERADOR fica sem vínculo até um administrador conceder).
-- AccessAudit sem chave estrangeira (userId e alvoUserId são só referências) e sem texto livre: recurso é o modelo da
-- rota (nunca chave, CNPJ completo ou filtro).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0021.sql (aborta se houver auditoria).

-- CreateTable
CREATE TABLE "UserCompanyAccess" (
    "userId" UUID NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "papel" VARCHAR(16) NOT NULL,
    "grantedByUserId" UUID,
    "grantedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserCompanyAccess_pkey" PRIMARY KEY ("userId","baseCnpj"),
    CONSTRAINT "UserCompanyAccess_base_cnpj_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$'),
    CONSTRAINT "UserCompanyAccess_papel_check" CHECK ("papel" IN ('OPERACAO', 'LEITURA'))
);

-- CreateTable
CREATE TABLE "AccessAudit" (
    "id" SERIAL NOT NULL,
    "ocorridoEm" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,
    "acao" VARCHAR(24) NOT NULL,
    "environment" VARCHAR(16),
    "baseCnpj" VARCHAR(8) NOT NULL,
    "recurso" VARCHAR(160),
    "formato" VARCHAR(8),
    "resultado" VARCHAR(16) NOT NULL,
    "correlationId" VARCHAR(64) NOT NULL,
    "alvoUserId" UUID,
    "papel" VARCHAR(16),

    CONSTRAINT "AccessAudit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AccessAudit_acao_check" CHECK ("acao" IN ('DETALHE', 'HISTORICO', 'EXPORTACAO', 'CONCESSAO',
        'REVOGACAO', 'NEGACAO_ESCOPO')),
    CONSTRAINT "AccessAudit_environment_check" CHECK ("environment" IS NULL
        OR "environment" IN ('demo', 'homologacao', 'producao')),
    CONSTRAINT "AccessAudit_base_cnpj_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$'),
    CONSTRAINT "AccessAudit_recurso_check" CHECK ("recurso" IS NULL OR "recurso" ~ '^/api/[A-Za-z0-9/_{}-]{1,155}$'),
    CONSTRAINT "AccessAudit_formato_check" CHECK ("formato" IS NULL OR "formato" IN ('csv', 'xlsx')),
    CONSTRAINT "AccessAudit_resultado_check" CHECK ("resultado" IN ('SUCESSO', 'NEGADO')),
    CONSTRAINT "AccessAudit_correlation_check" CHECK ("correlationId" ~ '^[A-Za-z0-9._:-]{1,64}$'),
    CONSTRAINT "AccessAudit_papel_check" CHECK ("papel" IS NULL OR "papel" IN ('OPERACAO', 'LEITURA')),
    -- Concessão e revogação sempre citam o usuário alvo; as demais ações nunca. Concessão sempre cita o papel.
    CONSTRAINT "AccessAudit_alvo_check" CHECK (("acao" IN ('CONCESSAO', 'REVOGACAO')) = ("alvoUserId" IS NOT NULL)),
    CONSTRAINT "AccessAudit_papel_acao_check" CHECK ("acao" <> 'CONCESSAO' OR "papel" IS NOT NULL)
);

-- CreateIndex
CREATE INDEX "UserCompanyAccess_baseCnpj_idx" ON "UserCompanyAccess"("baseCnpj");

-- CreateIndex
CREATE INDEX "AccessAudit_baseCnpj_id_idx" ON "AccessAudit"("baseCnpj", "id");

-- CreateIndex
CREATE INDEX "AccessAudit_userId_id_idx" ON "AccessAudit"("userId", "id");

-- AddForeignKey
ALTER TABLE "UserCompanyAccess" ADD CONSTRAINT "UserCompanyAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only: UPDATE, DELETE e TRUNCATE recusados (mesmo modelo de RfbEvent, migration 202612170001).
CREATE FUNCTION cbs_access_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'AccessAudit é append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER "AccessAudit_append_only" BEFORE UPDATE OR DELETE ON "AccessAudit"
    FOR EACH ROW EXECUTE FUNCTION cbs_access_audit_append_only();
CREATE TRIGGER "AccessAudit_no_truncate" BEFORE TRUNCATE ON "AccessAudit"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_access_audit_append_only();

-- Seed: ADMINs atuais × raízes distintas das empresas cadastradas, como OPERACAO.
INSERT INTO "UserCompanyAccess" ("userId", "baseCnpj", "papel", "grantedAt")
SELECT u."id", r."baseCnpj", 'OPERACAO', CURRENT_TIMESTAMP
FROM "User" u
CROSS JOIN (SELECT DISTINCT left("cnpj", 8) AS "baseCnpj" FROM "Company") r
WHERE u."role" = 'ADMIN';
