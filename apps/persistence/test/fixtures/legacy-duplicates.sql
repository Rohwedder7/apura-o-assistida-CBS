-- Base legada SINTÉTICA com o mesmo bruto registrado duas vezes no mesmo escopo
-- (hash em maiúsculas e minúsculas). A migration 202612040002 deve abortar sem alterar nada.
INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed", "idempotencyKey", "ticket", "state", "openedAt", "updatedAt") VALUES
  ('30000000-0000-4000-8000-000000000001', 'demo', 'cred-demo', '00123456', 'DEBITOS', 'dup-1', 'tk-d1', 'DONE', '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z'),
  ('30000000-0000-4000-8000-000000000002', 'demo', 'cred-demo', '00123456', 'DEBITOS', 'dup-2', 'tk-d2', 'DONE', '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z');

INSERT INTO "SourceBatch" ("id", "requestId", "sha256", "schemaVersion", "capturedAt", "generatedAt", "recordCount") VALUES
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', repeat('C3', 32), '1', '2026-11-01T10:05:00Z', '2026-11-01T09:00:00Z', 1),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', repeat('c3', 32), '1', '2026-11-02T10:05:00Z', '2026-11-02T09:00:00Z', 1);
