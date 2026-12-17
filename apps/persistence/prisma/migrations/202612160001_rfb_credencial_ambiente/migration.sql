-- SPEC 06F-2 (ADR 018) · credencial da Receita por ambiente (QAS = homologacao, PRD = producao).
-- Abre o CHECK de "RfbCredential"."environment" para os dois ambientes reais e copia cada credencial ATIVA de producao
-- para homologacao com a MESMA referência (rfb- + 32 hex): o segredo no cofre não é tocado nem duplicado, e a
-- referência só fica órfã quando nenhum ambiente a usa (rfbCredentials.orphans). Linhas REVOGADA e GRAVANDO não são
-- copiadas. Até a 06F-1 a credencial era uma só para os dois ambientes, então a cópia preserva o comportamento.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0015.sql (aborta se houver credencial só de homologacao).

ALTER TABLE "RfbCredential" DROP CONSTRAINT "RfbCredential_environment_check";
ALTER TABLE "RfbCredential" ADD CONSTRAINT "RfbCredential_environment_check"
    CHECK ("environment" IN ('homologacao', 'producao'));

INSERT INTO "RfbCredential" ("id", "companyId", "environment", "credentialRef", "clientIdLast4", "state",
    "createdByUserId", "createdAt", "revokedAt")
SELECT gen_random_uuid(), "companyId", 'homologacao', "credentialRef", "clientIdLast4", 'ATIVA', "createdByUserId",
    "createdAt", NULL
FROM "RfbCredential"
WHERE "environment" = 'producao' AND "state" = 'ATIVA';
