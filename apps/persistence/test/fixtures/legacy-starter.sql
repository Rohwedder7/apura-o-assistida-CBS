-- Base legada SINTÉTICA no esquema anterior à 01A (migrations 202612030001 e 202612040001).
-- Raízes fictícias, sem CNPJ completo nem chave fiscal. Hashes gerados com repeat().
-- Expectativa após 202612040002 (versão por escopo e origem, ordem capturedAt,id):
--   b2 (demo/00123456/RFB_DEBITOS, capturado antes) = 1; b1 (mesmo escopo) = 2;
--   b3 (RFB_CREDITOS) = 1; b4 (homologacao) = 1; b5 (raiz 00654321) = 1; sha256 sempre minúsculo.
INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "ticket", "state", "openedAt", "updatedAt") VALUES
  ('10000000-0000-4000-8000-000000000001', 'demo', 'cred-demo', '00123456', 'DEBITOS', 'idem-1', 'tk-1', 'DONE', '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z'),
  ('10000000-0000-4000-8000-000000000002', 'demo', 'cred-demo', '00123456', 'DEBITOS', 'idem-2', 'tk-2', 'DONE', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z'),
  ('10000000-0000-4000-8000-000000000003', 'demo', 'cred-demo', '00123456', 'CREDITOS', 'idem-3', 'tk-3', 'DONE', '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z'),
  ('10000000-0000-4000-8000-000000000004', 'homologacao', 'cred-hom', '00123456', 'DEBITOS', 'idem-4', 'tk-4', 'DONE', '2026-11-03T10:00:00Z', '2026-11-03T10:00:00Z'),
  ('10000000-0000-4000-8000-000000000005', 'demo', 'cred-demo', '00654321', 'DEBITOS', 'idem-5', 'tk-5', 'DONE', '2026-11-04T10:00:00Z', '2026-11-04T10:00:00Z'),
  ('10000000-0000-4000-8000-000000000006', 'demo', 'cred-demo', '00123456', 'PAGAMENTOS', 'idem-6', NULL, 'PENDING', '2026-11-05T10:00:00Z', '2026-11-05T10:00:00Z'),
  ('10000000-0000-4000-8000-000000000007', 'demo', 'cred-demo', '00123456', 'DEBITOS', 'idem-7', NULL, 'PENDING', '2026-11-06T10:00:00Z', '2026-11-06T10:00:00Z');

INSERT INTO "SourceBatch" ("id", "requestId", "sha256", "schemaVersion", "capturedAt", "generatedAt", "recordCount") VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', repeat('A1', 32), '1', '2026-11-01T10:05:00Z', '2026-11-01T09:00:00Z', 3),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', repeat('b2', 32), '1', '2026-10-01T10:05:00Z', '2026-10-01T09:00:00Z', 0),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', repeat('A1', 32), '1', '2026-11-02T10:05:00Z', '2026-11-02T09:00:00Z', 1),
  ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', repeat('a1', 32), '1', '2026-11-03T10:05:00Z', '2026-11-03T09:00:00Z', 2),
  ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', repeat('a1', 32), '2', '2026-11-04T10:05:00Z', '2026-11-04T09:00:00Z', 5);
