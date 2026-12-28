-- SPEC 04A-2b.1 (ADR 012, adendo) · run montado a partir dos dados gravados. Aditiva: nenhuma linha muda. Os CHECKs de
-- evidência e de cobertura passam a aceitar o segundo valor, e um CHECK novo só admite os pares coerentes:
-- (SINTETICA_SOFTWARE, INJETADA) ou (DADOS_GRAVADOS, DERIVADA). O ambiente continua restrito a 'demo'.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0024.sql (aborta se houver run DADOS_GRAVADOS).
ALTER TABLE "ReconciliationRun"
  DROP CONSTRAINT "ReconciliationRun_evidence_check",
  DROP CONSTRAINT "ReconciliationRun_coverage_origin_check",
  ADD CONSTRAINT "ReconciliationRun_evidence_check" CHECK (
    "evidenceKind" IN ('SINTETICA_SOFTWARE', 'DADOS_GRAVADOS')),
  ADD CONSTRAINT "ReconciliationRun_coverage_origin_check" CHECK ("coverageOrigin" IN ('INJETADA', 'DERIVADA')),
  ADD CONSTRAINT "ReconciliationRun_evidence_pair_check" CHECK (
    ("evidenceKind" = 'SINTETICA_SOFTWARE') = ("coverageOrigin" = 'INJETADA'));
