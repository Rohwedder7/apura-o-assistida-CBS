-- SPEC 06F-1 (ADR 018) · ambiente ativo e caminhos da Receita no banco, em versões imutáveis.
-- Aditiva: uma tabela append-only com seed v1, duas colunas anuláveis ("Job"."configVersion" e
-- "SyncRequest"."configVersion"; nulo = 1) e a troca do índice da cota de tokens para (credentialRef, reservedAt),
-- que passa a somar os ambientes (ADR 018 D5).
-- O banco guarda só CAMINHOS: o host api.receitafederal.gov.br é constante no código. Os padrões abaixo são os de
-- apps/api/cbs/rfb_config.py e apps/persistence/src/rfbConfig.ts (validação em quatro camadas).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0014.sql.

-- Hosts de download: hostname DNS minúsculo com ponto, sem IP, porta, curinga, sufixo interno nem o host da API;
-- até 16, sem repetição e sem nulo. IMMUTABLE para poder ser usada em CHECK.
CREATE FUNCTION cbs_rfb_download_hosts_ok(hosts text[]) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT cardinality(hosts) <= 16
    AND (cardinality(hosts) = 0 OR array_ndims(hosts) = 1)
    AND array_position(hosts, NULL) IS NULL
    AND cardinality(hosts) = (SELECT count(DISTINCT h) FROM unnest(hosts) AS h)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(hosts) AS h
      WHERE NOT (
        char_length(h) <= 253
        AND h ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
        AND h !~ '\.(invalid|local|internal|localhost)$'
        AND h !~ '^[0-9.]+$'
        AND h <> 'api.receitafederal.gov.br'))
$$;

-- CreateTable
CREATE TABLE "RfbConfigVersion" (
    "version" INTEGER NOT NULL,
    "activeEnvironment" VARCHAR(16) NOT NULL,
    "homologacaoApiPath" VARCHAR(64) NOT NULL,
    "homologacaoTokenPath" VARCHAR(128) NOT NULL,
    "producaoApiPath" VARCHAR(64) NOT NULL,
    "producaoTokenPath" VARCHAR(128) NOT NULL,
    "homologacaoDownloadHosts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "producaoDownloadHosts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "change" VARCHAR(16) NOT NULL,
    "actorUserId" UUID,
    "subjectEnvironment" VARCHAR(16),
    "subjectHost" VARCHAR(253),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RfbConfigVersion_pkey" PRIMARY KEY ("version"),
    CONSTRAINT "RfbConfigVersion_version_check" CHECK ("version" >= 1),
    CONSTRAINT "RfbConfigVersion_active_check" CHECK ("activeEnvironment" IN ('homologacao', 'producao')),
    CONSTRAINT "RfbConfigVersion_homologacao_api_check" CHECK (
        "homologacaoApiPath" ~ '^/prr-apuracao-cbs/v[1-9][0-9]?$'),
    CONSTRAINT "RfbConfigVersion_producao_api_check" CHECK ("producaoApiPath" ~ '^/apuracao-cbs/v[1-9][0-9]?$'),
    CONSTRAINT "RfbConfigVersion_homologacao_token_check" CHECK (
        "homologacaoTokenPath" ~ '^(/[a-z0-9-]{1,32}){0,3}/token$'),
    CONSTRAINT "RfbConfigVersion_producao_token_check" CHECK ("producaoTokenPath" ~ '^(/[a-z0-9-]{1,32}){0,3}/token$'),
    CONSTRAINT "RfbConfigVersion_homologacao_hosts_check" CHECK (cbs_rfb_download_hosts_ok("homologacaoDownloadHosts")),
    CONSTRAINT "RfbConfigVersion_producao_hosts_check" CHECK (cbs_rfb_download_hosts_ok("producaoDownloadHosts")),
    CONSTRAINT "RfbConfigVersion_change_check" CHECK (
        "change" IN ('SEED', 'AMBIENTE', 'ENDERECOS', 'HOST_AUTORIZADO', 'HOST_REVOGADO')),
    -- Só o seed (versão 1) não tem ator; toda versão posterior identifica o ADMIN que a criou.
    CONSTRAINT "RfbConfigVersion_seed_check" CHECK (("change" = 'SEED') = ("version" = 1)),
    CONSTRAINT "RfbConfigVersion_actor_check" CHECK (("actorUserId" IS NULL) = ("change" = 'SEED')),
    CONSTRAINT "RfbConfigVersion_subject_environment_check" CHECK (
        "subjectEnvironment" IS NULL OR "subjectEnvironment" IN ('homologacao', 'producao')),
    CONSTRAINT "RfbConfigVersion_subject_host_check" CHECK (
        "subjectHost" IS NULL OR cbs_rfb_download_hosts_ok(ARRAY["subjectHost"]::TEXT[]))
);

-- AddForeignKey
ALTER TABLE "RfbConfigVersion" ADD CONSTRAINT "RfbConfigVersion_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only: UPDATE, DELETE e TRUNCATE recusados (mesmo modelo de RfbFactVersion, migration 202612050002).
CREATE FUNCTION cbs_rfb_config_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'RfbConfigVersion é append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER "RfbConfigVersion_append_only" BEFORE UPDATE OR DELETE ON "RfbConfigVersion"
    FOR EACH ROW EXECUTE FUNCTION cbs_rfb_config_append_only();
CREATE TRIGGER "RfbConfigVersion_no_truncate" BEFORE TRUNCATE ON "RfbConfigVersion"
    FOR EACH STATEMENT EXECUTE FUNCTION cbs_rfb_config_append_only();

-- Seed v1: Produção Restrita (QAS) ativa, caminhos padrão da SPEC 06E e nenhum host de download autorizado.
INSERT INTO "RfbConfigVersion" ("version", "activeEnvironment", "homologacaoApiPath", "homologacaoTokenPath",
    "producaoApiPath", "producaoTokenPath", "change")
VALUES (1, 'homologacao', '/prr-apuracao-cbs/v2', '/token', '/apuracao-cbs/v2', '/token', 'SEED');

-- Versão da configuração em que o job e a solicitação nasceram (nulo = 1, inclusive para as linhas existentes).
ALTER TABLE "Job" ADD COLUMN "configVersion" INTEGER;
ALTER TABLE "SyncRequest" ADD COLUMN "configVersion" INTEGER;
-- Sem chave estrangeira de propósito: um FK faria o TRUNCATE de "RfbConfigVersion" falhar por referência (0A000)
-- antes do gatilho append-only (55000). A existência da versão é conferida sob o lock 727011 na criação.
ALTER TABLE "Job" ADD CONSTRAINT "Job_config_version_check" CHECK ("configVersion" IS NULL OR "configVersion" >= 1);
ALTER TABLE "SyncRequest" ADD CONSTRAINT "SyncRequest_config_version_check" CHECK (
    "configVersion" IS NULL OR "configVersion" >= 1);

-- Cota de 2 tokens/h por credentialRef somando os ambientes (ADR 018 D5).
DROP INDEX "RfbTokenReservation_environment_credentialRef_reservedAt_idx";
CREATE INDEX "RfbTokenReservation_credentialRef_reservedAt_idx" ON "RfbTokenReservation"("credentialRef", "reservedAt");
