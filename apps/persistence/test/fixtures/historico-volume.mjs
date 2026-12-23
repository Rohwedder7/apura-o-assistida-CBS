// SPEC 04E · gerador de volume SINTÉTICO do histórico tipado, direto por SQL (sem a rota de promoção, que limita o
// corpo a 16 MiB). Uso exclusivo de testes e de medição (EXPLAIN ANALYZE, SPEC 06H); nunca dado real.
// Cada versão é um lote próprio (SyncRequest + SourceBatch + RfbArquivo) com todos os documentos; a versão v tem
// atualizacao mais nova que a v-1, então a última vence. Valores determinísticos em centavos.
// SPEC 06H: créditos (`bulkCreditos`) e, com `eav: true`, os MESMOS documentos também como fatos EAV
// (`SourceBatchItem` + `RfbFactVersion`, forma oficial: 7 fatos por débito e 12 por crédito, omitido = 0,00
// OMITIDO_ZERO), derivados das linhas tipadas recém-gravadas para que as duas leituras vejam o mesmo conteúdo.
import { createHash, randomUUID } from "node:crypto";

const SCHEMA = "rfb-1.0.0.29bcfeed8a68";

// [métrica EAV, coluna tipada, caminho oficial] na ordem de DOCUMENT_METRICS (apps/api/cbs/rfb_oficial.py).
export const METRICAS = {
  DEBITOS: [
    ["DEBITO_APURADO", "apurado", "cbs/apurado"], ["DEBITO_SALDO", "saldoDevedor", "cbs/saldoDevedor"],
    ["DEBITO_EXTINTO", "extinto", "cbs/extinto"], ["DEBITO_EXCEDENTE", "excedente", "cbs/excedente"],
    ["DEBITO_INEXIGIVEL", "inexigivel", "cbs/inexigivel"], ["DEBITO_SUSPENSO", "suspenso", "cbs/suspenso"],
    ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado", "cbs/pgtoAntecipado"],
  ],
  CREDITOS: [
    ["CREDITO_APURADO", "apurado", "cbs/apurado"],
    ["CREDITO_A_APROPRIAR", "aApropriar", "cbs/apropriacao/aApropriar"],
    ["CREDITO_APROPRIADO", "apropriado", "cbs/apropriacao/apropriado"],
    ["CREDITO_UTILIZADO", "utilizado", "cbs/apropriacao/utilizacao/utilizado"],
    ["CREDITO_SALDO", "saldoCredor", "cbs/apropriacao/utilizacao/naoUtilizado/saldoCredor"],
    ["CREDITO_EXCEDENTE", "excedente", "cbs/excedente"],
    ["CREDITO_INAPROPRIAVEL", "inapropriavel", "cbs/apropriacao/inapropriavel"],
    ["CREDITO_SUSPENSO", "suspenso", "cbs/apropriacao/suspenso"],
    ["CREDITO_PRESCRITO", "prescrito", "cbs/apropriacao/prescrito"],
    ["CREDITO_INUTILIZAVEL", "inutilizavel", "cbs/apropriacao/utilizacao/inutilizavel"],
    ["CREDITO_RESTABELECIDO", "restabelecido", "cbs/apropriacao/utilizacao/restabelecido"],
    ["CREDITO_PEDIDO_RESSARCIMENTO", "pedidoRessarcimento",
      "cbs/apropriacao/utilizacao/naoUtilizado/pedidoRessarcimento"],
  ],
};

const TABELA = { DEBITOS: "RfbDebitoVersao", CREDITOS: "RfbCreditoVersao" };
const PREFIXO = { DEBITOS: "SINT-VOL-", CREDITOS: "SINT-VOLC-" };
const PONTEIRO = { DEBITOS: "debitos", CREDITOS: "creditos" };

// Colunas monetárias por feed: valor base X = ((g * 37 + v) % 100000) / 100 (centavos determinísticos).
const VALORES = {
  DEBITOS: {
    colunas: `"apurado", "saldoDevedor", "extinto"`,
    expr: `((g * 37 + $4::int) % 100000) / 100.0, ((g * 37 + $4::int) % 100000) / 100.0,
      CASE WHEN g % 3 = 0 THEN NULL ELSE (g % 500) / 100.0 END`,
  },
  CREDITOS: {
    colunas: `"apurado", "saldoCredor", "apropriado", "aApropriar", "utilizado"`,
    expr: `((g * 41 + $4::int) % 100000) / 100.0, ((g * 41 + $4::int) % 50000) / 100.0,
      CASE WHEN g % 4 = 0 THEN NULL ELSE ((g * 41 + $4::int) % 50000) / 100.0 END,
      CASE WHEN g % 5 = 0 THEN NULL ELSE (g % 700) / 100.0 END, CASE WHEN g % 2 = 0 THEN 0 ELSE NULL END`,
  },
};

async function lote(client, { feed, base, documentos, v }) {
  const requestId = randomUUID();
  const batchId = randomUUID();
  const sha256 = createHash("sha256").update(`cbs-volume-${feed}-${base}-${v}-${batchId}`).digest("hex");
  const ticket = feed === "DEBITOS" ? `tq-vol-${base}` : `tq-vol-${base}-${feed.toLowerCase()}`;
  await client.query(`INSERT INTO "SyncRequest" ("id", "environment", "credentialRef", "baseCnpj", "feed",
      "idempotencyKey", "state", "updatedAt", "ticket")
    VALUES ($1, 'demo', $2, $3, $6::"Feed", $4, 'DONE', now(), $5)`,
  [requestId, `cred-vol-${batchId}`, base, `vol-${batchId}`, ticket, feed]);
  await client.query(`INSERT INTO "SourceBatch" ("id", "requestId", "environment", "baseCnpj", "origin", "sha256",
      "version", "schemaVersion", "capturedAt", "generatedAt", "recordCount")
    VALUES ($1, $2, 'demo', $3::text, $7::text, $4, (SELECT COALESCE(max(s."version"), 0) + 1 FROM "SourceBatch" AS s
      WHERE s."environment" = 'demo' AND s."baseCnpj" = $3::text AND s."origin" = $7::text), $5, clock_timestamp(),
      '2026-08-27T00:00:00Z', $6)`,
  [batchId, requestId, base, sha256, SCHEMA, documentos, `RFB_${feed}`]);
  await client.query(`INSERT INTO "RfbArquivo" ("batchId", "environment", "baseCnpj", "feed", "tiqueteSolicitacao",
      "ni", "niInformado", "niConsumidor", "geradoEm", "schemaVersion", "sha256", "escritaPor", "knownAt", "registros")
    SELECT $1, 'demo', $2::text, $7::"Feed", $3, $2::text, $2::text, '01234567890', '2026-08-27T00:00:00Z', $4, $5,
      'INGESTAO', b."capturedAt", $6 FROM "SourceBatch" AS b WHERE b."id" = $1`,
  [batchId, base, ticket, SCHEMA, sha256, documentos, feed]);
  return batchId;
}

async function tipados(client, { feed, batchId, base, pa, documentos, v, marca }) {
  const { colunas, expr } = VALORES[feed];
  await client.query(`INSERT INTO "${TABELA[feed]}" ("id", "batchId", "ordinal", "environment", "baseCnpj", "pa",
      "itemKey", "origem", "documento", "chave", "emissao", "registro", "atualizacao", "sourcePointer", "knownAt",
      "valorHash", ${colunas})
    SELECT gen_random_uuid(), $1, g, 'demo', $2, $3, 'of1:0:55:' || c.chave, 0, 55, c.chave,
      timestamptz '2026-06-01T12:00:00Z' + (g % 28) * interval '1 day', timestamptz '2026-08-01T00:00:00Z',
      timestamptz '2026-08-01T00:00:00Z' + $4::int * interval '1 day' + (g % 1000) * interval '1 second',
      '/apuracao/0/${PONTEIRO[feed]}/' || (g - 1), b."capturedAt",
      md5(c.chave || $4::int::text) || md5($4::int::text || c.chave), ${expr}
    FROM generate_series(1, $5::int) AS g
    CROSS JOIN LATERAL (SELECT '${PREFIXO[feed]}${marca}' || lpad(g::text, 9, '0') AS chave) AS c
    JOIN "SourceBatch" AS b ON b."id" = $1`,
  [batchId, base, pa, v, documentos]);
}

// Fatos EAV a partir das linhas tipadas do lote: um SourceBatchItem e um RfbFactVersion por (documento, métrica).
async function fatosEav(client, { feed, batchId, v }) {
  const metricas = METRICAS[feed];
  const n = metricas.length;
  const valor = `CASE m.i ${metricas.map(([, coluna], i) => `WHEN ${i + 1} THEN t."${coluna}"`).join(" ")} END`;
  const lista = `(VALUES ${metricas.map(([metrica, , caminho], i) => `(${i + 1}, '${metrica}', '${caminho}')`).join(", ")})`;
  const fonte = `FROM "${TABELA[feed]}" AS t CROSS JOIN ${lista} AS m("i", "metric", "caminho") WHERE t."batchId" = $1`;
  await client.query(`INSERT INTO "SourceBatchItem" ("id", "batchId", "ordinal", "itemKey", "amount")
    SELECT gen_random_uuid(), t."batchId", (t."ordinal" - 1) * ${n} + m.i, t."itemKey", COALESCE(${valor}, 0) ${fonte}`,
  [batchId]);
  await client.query(`INSERT INTO "RfbFactVersion" ("id", "environment", "baseCnpj", "feed", "itemKey", "pa", "metric",
      "amount", "originAt", "originSource", "knownAt", "contentHash", "versionSeq", "batchId", "ordinal", "origem",
      "documento", "documentKey", "sourcePointer", "valueSource", "attributes")
    SELECT gen_random_uuid(), t."environment", t."baseCnpj", $2::"Feed", t."itemKey", t."pa", m."metric",
      COALESCE(${valor}, 0), t."atualizacao", 'ATUALIZADO_EM', t."knownAt",
      md5(t."itemKey" || m."metric" || COALESCE(${valor}, 0)::text) || md5(m."metric" || t."itemKey"), $3::int,
      t."batchId", (t."ordinal" - 1) * ${n} + m.i, t."origem", t."documento", t."chave",
      t."sourcePointer" || '/' || m."caminho", CASE WHEN ${valor} IS NULL THEN 'OMITIDO_ZERO' ELSE 'INFORMADO' END,
      jsonb_build_object(
        'emissao', to_char(t."emissao" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'registro', to_char(t."registro" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
    ${fonte}`,
  [batchId, feed, v]);
}

/**
 * Lotes de um feed documental (DEBITOS | CREDITOS); devolve os ids dos lotes, do mais antigo ao mais novo. A versão do
 * lote é a próxima do escopo (vários PAs na mesma raiz); `marca` (opcional, [0-9A-Z-]) diferencia as chaves por PA.
 */
export async function bulkDocumentos(client, { feed, base, documentos, versoes = 1, pa = "2026-06", eav = false, marca = "" }) {
  if (!TABELA[feed]) throw new Error("feed documental inválido");
  if (!/^[0-9A-Z-]{0,8}$/.test(marca)) throw new Error("marca inválida");
  const lotes = [];
  for (let v = 1; v <= versoes; v += 1) {
    const batchId = await lote(client, { feed, base, documentos, v });
    await tipados(client, { feed, batchId, base, pa, documentos, v, marca });
    if (eav) await fatosEav(client, { feed, batchId, v });
    lotes.push(batchId);
  }
  return lotes;
}

export function bulkDebitos(client, options) {
  return bulkDocumentos(client, { ...options, feed: "DEBITOS" });
}

export function bulkCreditos(client, options) {
  return bulkDocumentos(client, { ...options, feed: "CREDITOS" });
}
