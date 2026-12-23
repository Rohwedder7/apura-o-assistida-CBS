// SPEC 06H · carga de volume SINTÉTICO para a medição ponta a ponta (harness/perf_relatorios.py). Roda DENTRO do
// container da persistência de um projeto Docker descartável (DATABASE_URL do próprio container; nada é impresso dele).
//   node apps/persistence/test/fixtures/carga-volume.mjs <raiz 96xxxxxx|97xxxxxx> <pa> <documentos> [eav] [marca]
// Grava débitos e créditos (mesmo número de documentos) no histórico tipado e, com "eav", também como fatos EAV.
// Recusa raiz fora das faixas sintéticas 96/97 e banco que já tenha lote fora delas (proteção contra banco real).
// Imprime só contagens e tempos.
import pg from "pg";
import { bulkCreditos, bulkDebitos } from "./historico-volume.mjs";

const [base, pa, quantidade, modo = "", marca = ""] = process.argv.slice(2);
const documentos = Number(quantidade);
if (!/^9[67][0-9]{6}$/.test(base ?? "") || !/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(pa ?? "")
  || !Number.isInteger(documentos) || documentos < 1 || documentos > 500_000 || !["", "eav", "tipado"].includes(modo)) {
  console.error("uso: carga-volume.mjs <raiz 96xxxxxx|97xxxxxx> <pa AAAA-MM> <documentos 1..500000> [eav|tipado] [marca]");
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL ausente");
  process.exit(2);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  // Só um banco descartável de medição: nenhum lote de raiz fora das faixas sintéticas e do cenário demo.
  const { rows } = await client.query(`SELECT count(*)::int AS "n" FROM "SourceBatch"
    WHERE "environment" <> 'demo' OR ("baseCnpj" !~ '^9[67]' AND "baseCnpj" NOT IN ('00123456', '00999999'))`);
  if (rows[0].n !== 0) {
    console.error("banco com lotes fora do volume sintético: recusado");
    process.exit(3);
  }
  const eav = modo === "eav";
  const inicio = Date.now();
  await client.query("BEGIN");
  await bulkDebitos(client, { base, pa, documentos, eav, marca });
  await bulkCreditos(client, { base, pa, documentos, eav, marca });
  await client.query("COMMIT");
  await client.query(`ANALYZE "RfbDebitoVersao"; ANALYZE "RfbCreditoVersao"; ANALYZE "SourceBatch"; ANALYZE "RfbArquivo";
    ANALYZE "RfbFactVersion"; ANALYZE "SourceBatchItem"`);
  console.log(`carga ${documentos} documentos por feed (${eav ? "tipado + eav" : "tipado"}) em ${Date.now() - inicio} ms`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`carga falhou: ${error.code ?? "erro"} ${String(error.message ?? "").slice(0, 160)}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
