// SPEC 04E-S1 · medição (fora do `npm test`/`test:db`): EXPLAIN (ANALYZE, BUFFERS) das consultas EXATAS da agregação e
// da lista sobre volume SINTÉTICO (200 mil e 1 milhão de versões de débito; 2 versões por documento). Banco novo no
// PostgreSQL descartável de CBS_TEST_DATABASE_URL (cbs-test). Imprime só tempos, planos resumidos e contagens.
//   CBS_TEST_DATABASE_URL=... node test/rfbAggregate.perf.mjs [200000,1000000]
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { aggregateQuery, rowsQuery } from "../dist/rfbAggregate.js";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, createDatabase, prismaCli, withClient } from "./helpers.mjs";
import { bulkDebitos } from "./fixtures/historico-volume.mjs";

const sizes = (process.argv[2] ?? "200000,1000000").split(",").map(Number);
const MEASURES = ["DEBITO_APURADO", "DEBITO_SALDO", "DEBITO_EXTINTO", "DEBITO_EXCEDENTE", "DEBITO_INEXIGIVEL",
  "DEBITO_SUSPENSO", "DEBITO_PGTO_ANTECIPADO"];

function summarize(plan) {
  const nodes = [];
  const walk = (node, depth) => {
    if (depth <= Number(process.env.PLAN_DEPTH ?? 3)) nodes.push(`${"  ".repeat(depth)}${node["Node Type"]}${node["Index Name"] ? ` (${node["Index Name"]})` : ""}`
      + `${node["Sort Key"] ? ` key=${node["Sort Key"].join(",")}` : ""}${node["Presorted Key"] ? ` presorted=${node["Presorted Key"].join(",")}` : ""}${node["Sort Method"] ? ` ${node["Sort Method"]} ${node["Sort Space Used"]}kB ${node["Sort Space Type"]}` : ""} rows=${node["Actual Rows"]} ms=${Number(node["Actual Total Time"]).toFixed(1)}`);
    for (const child of node.Plans ?? []) walk(child, depth + 1);
  };
  walk(plan.Plan, 0);
  return nodes.join("\n");
}

async function explain(client, label, sql) {
  const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql.text}`, sql.values);
  const [plan] = rows[0]["QUERY PLAN"];
  console.log(`\n## ${label}: execução ${plan["Execution Time"].toFixed(1)} ms; planejamento ${plan["Planning Time"].toFixed(1)} ms`);
  console.log(summarize(plan));
  return plan["Execution Time"];
}

async function main() {
  if (!ADMIN_URL) throw new Error("Defina CBS_TEST_DATABASE_URL");
  const url = await createDatabase(pg, "cbs_perf_04e");
  const deployed = prismaCli(["migrate", "deploy"], url);
  if (deployed.status !== 0) throw new Error("migrate deploy falhou");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const results = [];
  try {
    for (const [index, size] of sizes.entries()) {
      const base = `95${String(index + 1).padStart(6, "0")}`;
      await withClient(pg, url, async (client) => {
        // SPEC 06H · F3: a rota usa o padrão do banco (4 MB); CBS_PERF_WORK_MEM só para comparar.
        await client.query("SELECT set_config('work_mem', $1, false)", [process.env.CBS_PERF_WORK_MEM ?? "4MB"]);
        const started = Date.now();
        await bulkDebitos(client, { base, documentos: size / 2, versoes: 2 });
        await client.query(`ANALYZE "RfbDebitoVersao"; ANALYZE "SourceBatch"; ANALYZE "RfbArquivo"`);
        console.log(`\n# volume ${size} versões (${size / 2} documentos × 2): carga ${Date.now() - started} ms`);
        const [{ at }] = (await client.query(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`)).rows;
        const scope = { environment: "demo", baseCnpj: base, feed: "DEBITOS", pa: "2026-06" };
        const agg = await explain(client, "agregação (7 medidas)", aggregateQuery({ ...scope, conflito: "EXCLUIR_DOCUMENTO", medidas: MEASURES }, at));
        const first = await explain(client, "lista 1ª página (itemKey, 1000)", rowsQuery({ ...scope, conflito: "EXCLUIR_DOCUMENTO", limit: 1000 }, at));
        const page = (await prisma.$queryRaw(rowsQuery({ ...scope, conflito: "EXCLUIR_DOCUMENTO", limit: 1000 }, at))).length;
        const ordered = await explain(client, "lista 1ª página (apurado desc, 1000)",
          rowsQuery({ ...scope, conflito: "EXCLUIR_DOCUMENTO", limit: 1000, ordenar: "DEBITO_APURADO", direcao: "desc" }, at));
        // SPEC 04E-S6: página exata da exportação contínua (chave em ordem de bytes, documento em conflito marcado).
        const byKey = await explain(client, "lista 1ª página (chave COLLATE C, MARCAR, 1000)",
          rowsQuery({ ...scope, conflito: "MARCAR", limit: 1000, ordenar: "chave" }, at));
        // SPEC 06H (hipótese 3): página do MEIO do cursor por chave; se custar o mesmo que a 1ª, a vigência é
        // recalculada no escopo inteiro a cada página.
        const meio = `SINT-VOL-${String(Math.floor(size / 4)).padStart(9, "0")}`;
        const cursor = Buffer.from(JSON.stringify([1, "chave", "asc", false, meio, `of1:0:55:${meio}`]), "utf8").toString("base64url");
        const byKeyMid = await explain(client, "lista página do meio (chave COLLATE C, MARCAR, 1000)",
          rowsQuery({ ...scope, conflito: "MARCAR", limit: 1000, ordenar: "chave", cursor }, at));
        const filtered = await explain(client, "agregação com filtro de emissão e valor", aggregateQuery({
          ...scope, conflito: "EXCLUIR_DOCUMENTO", medidas: ["DEBITO_APURADO"],
          filtros: { emissaoDe: "2026-06-10T03:00:00Z", emissaoAntesDe: "2026-06-20T03:00:00Z",
            valor: { medida: "DEBITO_APURADO", min: "100.00" } },
        }, at));
        results.push({ size, agg, first, ordered, byKey, byKeyMid, filtered, page });
      });
    }
  } finally {
    await prisma.$disconnect();
  }
  console.log("\n# resumo (ms de execução no PostgreSQL)");
  for (const r of results) {
    console.log(`${r.size} versões: agregação ${r.agg.toFixed(0)}; lista 1ª página ${r.first.toFixed(0)} (${r.page - 1} linhas + 1);`
      + ` lista por valor ${r.ordered.toFixed(0)}; lista por chave (exportação) ${r.byKey.toFixed(0)};`
      + ` página do meio por chave ${r.byKeyMid.toFixed(0)};`
      + ` agregação filtrada ${r.filtered.toFixed(0)}`);
  }
}

await main();
