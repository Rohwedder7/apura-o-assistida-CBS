-- SPEC 03C F3 (ADR 021) · atributos da nota no staging SAP, usados só pelo layout sap-nfe-1.
-- Aditiva: colunas anuláveis em "SapImportRow" (as linhas já gravadas ficam com todas nulas; "SapFact" não muda) e
-- ampliação do CHECK de campo de "SapImportIssue" com os nomes das colunas novas. Período, chave, raiz e CBS continuam
-- nas colunas existentes.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0023.sql (aborta se houver rascunho sap-nfe-1).

-- AlterTable
ALTER TABLE "SapImportRow" ADD COLUMN     "cfop" VARCHAR(4),
ADD COLUMN     "empresaCodigo" VARCHAR(4),
ADD COLUMN     "numeroNf" VARCHAR(9),
ADD COLUMN     "operacao" VARCHAR(8),
ADD COLUMN     "valorTotal" DECIMAL(18,2);

ALTER TABLE "SapImportRow"
    ADD CONSTRAINT "SapImportRow_empresa_codigo_check" CHECK ("empresaCodigo" IS NULL OR "empresaCodigo" ~ '^[0-9A-Z]{4}$'),
    ADD CONSTRAINT "SapImportRow_operacao_check" CHECK ("operacao" IS NULL OR "operacao" IN ('SAIDA', 'ENTRADA')),
    ADD CONSTRAINT "SapImportRow_cfop_check" CHECK ("cfop" IS NULL OR "cfop" ~ '^[123567][0-9]{3}$'),
    ADD CONSTRAINT "SapImportRow_numero_nf_check" CHECK ("numeroNf" IS NULL OR "numeroNf" ~ '^[0-9]{1,9}$'),
    ADD CONSTRAINT "SapImportRow_valor_total_check" CHECK (
        "status" <> 'APTA' OR "valorTotal" IS NULL OR "valorTotal" >= 0),
    -- Linha não rejeitada tem os cinco atributos (sap-nfe-1) ou nenhum (sap-sint-1).
    ADD CONSTRAINT "SapImportRow_nota_completa_check" CHECK (
        "status" = 'REJEITADA'
        OR num_nonnulls("empresaCodigo", "operacao", "cfop", "numeroNf", "valorTotal") IN (0, 5)),
    -- Entrada nunca é débito e a métrica de Entrada só existe com a operação. CASE evita o CHECK passar por NULL.
    ADD CONSTRAINT "SapImportRow_operacao_metrica_check" CHECK (
        CASE "operacao"
            WHEN 'SAIDA' THEN "metric" = 'DEBITO_APURADO'
            WHEN 'ENTRADA' THEN "metric" = 'CBS_ENTRADA_INFORMADA'
            ELSE "metric" <> 'CBS_ENTRADA_INFORMADA'
        END);

ALTER TABLE "SapImportIssue" DROP CONSTRAINT "SapImportIssue_field_check";
ALTER TABLE "SapImportIssue" ADD CONSTRAINT "SapImportIssue_field_check" CHECK (
    "field" IS NULL OR "field" IN ('cnpj_base', 'competencia', 'chave_documento', 'valor',
        'empresa', 'numero_nf', 'operacao', 'cfop', 'valor_total'));
