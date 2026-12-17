-- SPEC 02G · tabela de domínio 5.1 das páginas de débitos e créditos 1.5 (11/12/2026).
-- Aditiva: só amplia os CHECKs de "RfbFactVersion"."origem" e "documento" para a UNIÃO dos códigos anteriores com os
-- novos (origem 23–29, 33, 34, 56; documento 83, 98). Nenhuma linha é alterada, apagada ou reclassificada; os fatos
-- já gravados (inclusive com códigos retirados na 1.5) continuam válidos. Arquivos novos são filtrados antes, pelo
-- schema oficial vigente no FastAPI. Os nomes novos ("…_dominio15_…") permitem à readiness distinguir a base migrada.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0018.sql (antes do rollback-0017); aborta se houver fato
-- com código novo.

ALTER TABLE "RfbFactVersion" DROP CONSTRAINT "RfbFactVersion_origem_check";
ALTER TABLE "RfbFactVersion" DROP CONSTRAINT "RfbFactVersion_documento_check";

ALTER TABLE "RfbFactVersion"
  ADD CONSTRAINT "RfbFactVersion_dominio15_origem_check" CHECK (
    "origem" IS NULL OR "origem" IN (0, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 50, 51, 52, 53, 54,
      55, 56)),
  ADD CONSTRAINT "RfbFactVersion_dominio15_documento_check" CHECK (
    "documento" IS NULL OR "documento" IN (55, 57, 62, 63, 64, 65, 66, 67, 83, 91, 92, 93, 94, 97, 98));
