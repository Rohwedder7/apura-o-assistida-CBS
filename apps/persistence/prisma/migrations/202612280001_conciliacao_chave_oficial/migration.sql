-- SPEC 04A-2b.5 (ADR 012, adendo) · chave oficial do documento, de 1 a 100 caracteres, no resultado da conciliação.
-- Aditiva: nenhuma linha muda. A coluna cresce de 44 para 100 e a regra de formato sai do CHECK de identidade para um
-- CHECK próprio: fora de 44 dígitos, só NAO_COMPARAVEL. char_length conta caracteres, como o contrato oficial, e `$`
-- casa só no fim do texto (44 dígitos seguidos de quebra de linha não passam por chave de 44).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0025.sql (aborta se houver chave fora de 44 dígitos).
ALTER TABLE "ReconciliationFinding"
  DROP CONSTRAINT "ReconciliationFinding_identity_check",
  ALTER COLUMN "chave" TYPE VARCHAR(100),
  ADD CONSTRAINT "ReconciliationFinding_identity_check" CHECK (
    "pa" ~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$'
    AND "natureza" IN ('DEBITO', 'CREDITO', 'PAGAMENTO', 'RECOLHIMENTO')
    AND "modelo" ~ '^[0-9A-Z_]{1,32}$' AND "origem" ~ '^[0-9A-Z_]{1,32}$' AND "metrica" ~ '^[A-Z_]{1,64}$'),
  ADD CONSTRAINT "ReconciliationFinding_key_format_check" CHECK (
    char_length("chave") BETWEEN 1 AND 100 AND ("chave" ~ '^[0-9]{44}$' OR "status" = 'NAO_COMPARAVEL'));
