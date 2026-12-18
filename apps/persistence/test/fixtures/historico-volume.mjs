// SPEC 04E · gerador de volume SINTÉTICO do histórico tipado de débitos, direto por SQL (sem a rota de promoção,
// que limita o corpo a 16 MiB). Uso exclusivo de testes e da medição de EXPLAIN ANALYZE; nunca dado real.
// Cada versão é um lote próprio (SyncRequest + SourceBatch + RfbArquivo) com todos os documentos; a versão v tem
// atualizacao mais nova que a v-1, então a última vence. Valores determinísticos em centavos; extinto nulo em 1/3.
import { createHash, randomUUID } from "node:crypto";

const SCHEMA = "rfb-1.0.0.29bcfeed8a68";

export async function bulkDebitos(client, { base, documentos, versoes = 1, pa = "2026-06" }) {
  const lotes = [];
  for (let v = 1; v <= versoes; v += 1) {
    const requestId = randomUUID();
    const batchId = randomUUID();
    const sha256 = createHash("sha256").update(`cbs-volume-${base}-${v}-${batchId}`).digest("hex");
    await client.query(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed",
        "idempotencyKey", "state", "updatedAt", "ticket")
      VALUES ($1, 'demo', $2, $3, 'DEBITOS', $4, 'DONE', now(), $5)`,
    [requestId, `cred-vol-${batchId}`, base, `vol-${batchId}`, `tq-vol-${base}`]);
    await client.query(`INSERT INTO "SourceBatch" ("id", "requestId", "environment", "baseCnpj", "origin", "sha256",
        "version", "schemaVersion", "capturedAt", "generatedAt", "recordCount")
      VALUES ($1, $2, 'demo', $3, 'RFB_DEBITOS', $4, $5, $6, clock_timestamp(), '2026-08-27T00:00:00Z', $7)`,
    [batchId, requestId, base, sha256, v, SCHEMA, documentos]);
    await client.query(`INSERT INTO "RfbArquivo" ("batchId", "environment", "baseCnpj", "feed", "tiqueteSolicitacao",
        "ni", "niInformado", "niConsumidor", "geradoEm", "schemaVersion", "sha256", "escritaPor", "knownAt", "registros")
      SELECT $1, 'demo', $2::text, 'DEBITOS', $3, $2::text, $2::text, '01234567890', '2026-08-27T00:00:00Z', $4, $5, 'INGESTAO',
        b."capturedAt", $6 FROM "SourceBatch" AS b WHERE b."id" = $1`,
    [batchId, base, `tq-vol-${base}`, SCHEMA, sha256, documentos]);
    await client.query(`INSERT INTO "RfbDebitoVersao" ("id", "batchId", "ordinal", "environment", "baseCnpj", "pa",
        "itemKey", "origem", "documento", "chave", "emissao", "registro", "atualizacao", "sourcePointer", "knownAt",
        "valorHash", "apurado", "saldoDevedor", "extinto")
      SELECT gen_random_uuid(), $1, g, 'demo', $2, $3, 'of1:0:55:' || c.chave, 0, 55, c.chave,
        timestamptz '2026-06-01T12:00:00Z' + (g % 28) * interval '1 day', timestamptz '2026-08-01T00:00:00Z',
        timestamptz '2026-08-01T00:00:00Z' + $4::int * interval '1 day' + (g % 1000) * interval '1 second',
        '/apuracao/0/debitos/' || (g - 1), b."capturedAt", md5(c.chave || $4::int::text) || md5($4::int::text || c.chave),
        ((g * 37 + $4::int) % 100000) / 100.0, ((g * 37 + $4::int) % 100000) / 100.0,
        CASE WHEN g % 3 = 0 THEN NULL ELSE (g % 500) / 100.0 END
      FROM generate_series(1, $5::int) AS g
      CROSS JOIN LATERAL (SELECT 'SINT-VOL-' || lpad(g::text, 9, '0') AS chave) AS c
      JOIN "SourceBatch" AS b ON b."id" = $1`,
    [batchId, base, pa, v, documentos]);
    lotes.push(batchId);
  }
  return lotes;
}
