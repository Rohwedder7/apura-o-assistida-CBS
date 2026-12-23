import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { pa } from "./coverage.js";
import { DOCUMENT_COLUMNS, DOCUMENTOS, ORIGENS } from "./historico.js";
import { jobErrorHandler, sendError, strictJobBody } from "./jobs.js";

/**
 * SPEC 04E-S1/S2 · agregação e lista tipadas sobre RfbDebitoVersao/RfbCreditoVersao. Somente leitura, sem Receita.
 *
 * Fronteira: a FastAPI é dona das regras fiscais (fórmulas, omitido = 0,00, saldo líquido, cobertura fiscal). Aqui só
 * entram enums (medida, dimensão, filtro, ordenação, conflito) e valores tipados validados; o SQL é compilado por UM
 * construtor (`vigentes` + `predicado`) que as duas rotas compartilham. Medida -> coluna é um mapa fixo em código
 * (DOCUMENT_COLUMNS); nenhum texto recebido vira identificador SQL.
 *
 * Vigência (ADR 019 D7, igual a /rfb-history/current): entre as versões com knownAt <= corte, vence a maior
 * atualizacao; empate = menor knownAt, depois menor versão do lote. valorHash divergente entre as versões empatadas na
 * maior atualizacao = conflitoVersao (mesma janela do rfb-snapshot). Os filtros valem sobre a versão vigente.
 * `documentoEmConflito` = algum registro vigente da mesma chave de acesso (feed e PA) está em conflito.
 *
 * NULL nunca vira zero aqui: total null quando nenhum registro informa a medida; semValor conta os nulos.
 * Nunca devolve NI, tíquete, rawRef ou hash de valor.
 */

type DocumentFeed = "DEBITOS" | "CREDITOS";

const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const instant = { type: "string", format: "date-time", maxLength: 40 } as const;
const decimal = { type: "string", pattern: "^-?\\d{1,16}(\\.\\d{1,2})?$" } as const;
const MEASURES: Record<DocumentFeed, readonly string[]> = {
  DEBITOS: DOCUMENT_COLUMNS.DEBITOS.map(([metric]) => metric),
  CREDITOS: DOCUMENT_COLUMNS.CREDITOS.map(([metric]) => metric),
};
const ALL_MEASURES = [...MEASURES.DEBITOS, ...MEASURES.CREDITOS];
const COLUMN_OF: Record<DocumentFeed, ReadonlyMap<string, string>> = {
  DEBITOS: new Map(DOCUMENT_COLUMNS.DEBITOS.map(([metric, column]) => [metric, column])),
  CREDITOS: new Map(DOCUMENT_COLUMNS.CREDITOS.map(([metric, column]) => [metric, column])),
};
const TABLE: Record<DocumentFeed, string> = { DEBITOS: "RfbDebitoVersao", CREDITOS: "RfbCreditoVersao" };
const DIMENSIONS = ["origem", "documento"] as const;
const BASE_ORDERS = ["itemKey", "chave", "origem", "documento", "emissao", "atualizacao"] as const;
/** SPEC 06H · F3: cada página percorre o resto do escopo para achar as próximas chaves; páginas maiores = menos voltas. */
export const ROWS_MAX_LIMIT = 5000;
const MAX_IDS = 100;

const filtrosSchema = {
  type: "object", additionalProperties: false,
  properties: {
    origem: { type: "array", minItems: 1, maxItems: ORIGENS.length, uniqueItems: true, items: { type: "integer", enum: ORIGENS } },
    documento: {
      type: "array", minItems: 1, maxItems: DOCUMENTOS.length, uniqueItems: true, items: { type: "integer", enum: DOCUMENTOS },
    },
    chave: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,100}$" },
    emissaoDe: instant, emissaoAntesDe: instant, atualizacaoDe: instant, atualizacaoAntesDe: instant,
    valor: {
      type: "object", additionalProperties: false, required: ["medida"],
      properties: { medida: { type: "string", enum: ALL_MEASURES }, min: decimal, max: decimal },
    },
  },
} as const;

const common = {
  environment, baseCnpj, pa, feed: { type: "string", enum: ["DEBITOS", "CREDITOS"] }, corteConhecimento: instant,
  filtros: filtrosSchema,
} as const;

export const aggregateBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "feed", "pa", "conflito", "medidas"],
  properties: {
    ...common,
    conflito: { type: "string", enum: ["EXCLUIR_DOCUMENTO"] },
    medidas: { type: "array", minItems: 1, maxItems: 12, uniqueItems: true, items: { type: "string", enum: ALL_MEASURES } },
    dimensao: { type: "string", enum: DIMENSIONS },
  },
} as const;

export const rowsBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "feed", "pa", "conflito"],
  properties: {
    ...common,
    conflito: { type: "string", enum: ["EXCLUIR_DOCUMENTO", "MARCAR"] },
    ordenar: { type: "string", enum: [...BASE_ORDERS, ...ALL_MEASURES] },
    direcao: { type: "string", enum: ["asc", "desc"] },
    cursor: { type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9_-]+$" },
    limit: { type: "integer", minimum: 1, maximum: ROWS_MAX_LIMIT },
  },
} as const;

interface Filtros {
  origem?: number[]; documento?: number[]; chave?: string; emissaoDe?: string; emissaoAntesDe?: string;
  atualizacaoDe?: string; atualizacaoAntesDe?: string; valor?: { medida: string; min?: string; max?: string };
}
interface Scope {
  environment: string; baseCnpj: string; feed: DocumentFeed; pa: string; corteConhecimento?: string; filtros?: Filtros;
}
export interface AggregateIn extends Scope { conflito: "EXCLUIR_DOCUMENTO"; medidas: string[]; dimensao?: "origem" | "documento" }
export interface RowsIn extends Scope {
  conflito: "EXCLUIR_DOCUMENTO" | "MARCAR"; ordenar?: string; direcao?: "asc" | "desc"; cursor?: string; limit?: number;
}

class Invalid extends Error {
  constructor(readonly code = "INVALID") {
    super(code);
  }
}

const quoted = (name: string) => Prisma.raw(`"${name}"`);

/** Coluna tipada da medida no feed (mapa fixo); medida de outro feed = 400. */
function columnOf(feed: DocumentFeed, measure: string): string {
  const column = COLUMN_OF[feed].get(measure);
  if (column === undefined) throw new Invalid();
  return column;
}

function money(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const fixed = new Prisma.Decimal(String(value)).toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
}

/** Corte informado (nunca no futuro do relógio do banco) ou o relógio do banco, fixado em texto com microssegundos. */
export async function resolveCut(prisma: PrismaClient, corte: string | undefined): Promise<string | null> {
  const instantSql = corte === undefined ? Prisma.sql`now()` : Prisma.sql`${corte}::timestamptz`;
  const [row] = await prisma.$queryRaw<{ future: boolean; at: string }[]>`
    SELECT ${instantSql} > now() AS "future",
      to_char(${instantSql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`;
  return row.future ? null : row.at;
}

/** Corte da página por chave (SPEC 06H · F3): só para `ordenar = chave`, `MARCAR` e sem filtros. */
interface PageCut { direcao: "asc" | "desc"; cursor: Cursor | null; limit: number }

/**
 * SPEC 06H · F3 · as `limit + 1` identidades (chave, itemKey) seguintes ao cursor, antes de calcular a vigência. Vale
 * porque a chave é parte do itemKey (CHECK "Rfb*Versao_item_key_check"): toda versão de um itemKey tem a mesma chave,
 * então o par lido de qualquer versão é o da versão vigente. A vigência é calculada só para as chaves da página, com
 * TODOS os registros delas (o conflito de um registro marca o documento inteiro). O recorte é pela faixa de chaves da
 * página (contígua nessa ordem), não por junção: sem estatísticas de um lote recém-gravado, a junção virava laço
 * aninhado sobre o escopo inteiro.
 */
function pagina(scope: Scope, at: string, { direcao, cursor, limit }: PageCut): Prisma.Sql {
  const chave = Prisma.sql`(t."chave" COLLATE "C")`;
  const depois = cursor === null ? Prisma.empty : direcao === "asc"
    ? Prisma.sql`AND ${chave} >= ${cursor.value}::text
        AND (${chave} > ${cursor.value}::text OR t."itemKey" > ${cursor.itemKey}::text)`
    : Prisma.sql`AND ${chave} <= ${cursor.value}::text
        AND (${chave} < ${cursor.value}::text OR t."itemKey" > ${cursor.itemKey}::text)`;
  return Prisma.sql`pagina AS MATERIALIZED (
      SELECT DISTINCT ${chave} AS "chave", t."itemKey"
      FROM ${quoted(TABLE[scope.feed])} AS t
      JOIN "SourceBatch" AS b ON b."id" = t."batchId" AND b."environment" = ${scope.environment}
        AND b."baseCnpj" = ${scope.baseCnpj}
      JOIN "RfbArquivo" AS a ON a."batchId" = t."batchId"
      WHERE t."environment" = ${scope.environment} AND t."baseCnpj" = ${scope.baseCnpj} AND t."pa" = ${scope.pa}
        AND t."knownAt" <= ${at}::timestamptz ${depois}
      ORDER BY 1 ${direcao === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`}, 2 ASC
      LIMIT ${limit + 1}
    ),`;
}

/** Colunas que só a lista mostra; a agregação não as carrega (SPEC 06H · F3). */
const LISTA = Prisma.raw(`t."pa", t."registro", t."knownAt", t."sourcePointer", b."sha256" AS "loteSha256",
        b."capturedAt" AS "loteCapturedAt",`);

/**
 * CTE única de vigência: `vig` (versão vigente por itemKey, com conflitoVersao) e `doc` (+ documentoEmConflito).
 * Todas as colunas de valor do feed seguem junto; o chamador escolhe o que agregar ou listar.
 *
 * SPEC 06H · F3: uma passada só pelas versões, na ordem do índice. Juntar a maior atualizacao por itemKey (GROUP BY) com
 * a própria tabela mediu menos com estatísticas em dia, mas sem elas (lote recém-gravado) virou laço aninhado sem fim.
 */
function vigentes(scope: Scope, at: string, { page, lista = true }: { page?: PageCut; lista?: boolean } = {}): Prisma.Sql {
  const columns = DOCUMENT_COLUMNS[scope.feed].map(([, column]) => column);
  const values = Prisma.raw(columns.map((column) => `t."${column}"`).join(", "));
  const candidatas = page === undefined ? Prisma.empty : pagina(scope, at, page);
  const recorte = page === undefined ? Prisma.empty
    : Prisma.sql`AND (t."chave" COLLATE "C") >= (SELECT min(p."chave" COLLATE "C") FROM pagina AS p)
        AND (t."chave" COLLATE "C") <= (SELECT max(p."chave" COLLATE "C") FROM pagina AS p)`;
  return Prisma.sql`
    WITH ${candidatas} vig AS (
      SELECT DISTINCT ON (t."itemKey") t."itemKey", t."origem", t."documento", t."chave", t."emissao",
        t."atualizacao", ${lista ? LISTA : Prisma.empty} t."batchId", b."version" AS "loteVersao", a."escritaPor", ${values},
        (min(t."valorHash") OVER empate <> max(t."valorHash") OVER empate) AS "conflitoVersao"
      FROM ${quoted(TABLE[scope.feed])} AS t
      JOIN "SourceBatch" AS b ON b."id" = t."batchId" AND b."environment" = ${scope.environment}
        AND b."baseCnpj" = ${scope.baseCnpj}
      JOIN "RfbArquivo" AS a ON a."batchId" = t."batchId"
      WHERE t."environment" = ${scope.environment} AND t."baseCnpj" = ${scope.baseCnpj} AND t."pa" = ${scope.pa}
        AND t."knownAt" <= ${at}::timestamptz ${recorte}
      -- Empate = pares na mesma atualizacao (RANGE do grupo de pares): mesma janela do rfb-snapshot, numa ordem que é
      -- prefixo da ordem do DISTINCT ON (o índice já entrega itemKey, atualizacao DESC, knownAt).
      WINDOW empate AS (PARTITION BY t."itemKey" ORDER BY t."atualizacao" DESC
        RANGE BETWEEN CURRENT ROW AND CURRENT ROW)
      ORDER BY t."itemKey", t."atualizacao" DESC, t."knownAt" ASC, b."version" ASC
    ), conflito AS (
      SELECT DISTINCT v."chave" FROM vig AS v WHERE v."conflitoVersao"
    ), doc AS (
      SELECT v.*, (c."chave" IS NOT NULL) AS "documentoEmConflito"
      FROM vig AS v LEFT JOIN conflito AS c ON c."chave" = v."chave"
    )`;
}

/** Predicado dos filtros sobre a versão vigente (`d`). Valores sempre como parâmetros; colunas do mapa fixo. */
function predicado(scope: Scope): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`true`];
  const f = scope.filtros ?? {};
  if (f.origem) parts.push(Prisma.sql`d."origem" IN (${Prisma.join(f.origem)})`);
  if (f.documento) parts.push(Prisma.sql`d."documento" IN (${Prisma.join(f.documento)})`);
  if (f.chave !== undefined) parts.push(Prisma.sql`strpos(lower(d."chave"), lower(${f.chave})) > 0`);
  if (f.emissaoDe !== undefined) parts.push(Prisma.sql`d."emissao" >= ${f.emissaoDe}::timestamptz`);
  if (f.emissaoAntesDe !== undefined) parts.push(Prisma.sql`d."emissao" < ${f.emissaoAntesDe}::timestamptz`);
  if (f.atualizacaoDe !== undefined) parts.push(Prisma.sql`d."atualizacao" >= ${f.atualizacaoDe}::timestamptz`);
  if (f.atualizacaoAntesDe !== undefined) parts.push(Prisma.sql`d."atualizacao" < ${f.atualizacaoAntesDe}::timestamptz`);
  if (f.valor) {
    const column = quoted(columnOf(scope.feed, f.valor.medida));
    if (f.valor.min === undefined && f.valor.max === undefined) throw new Invalid();
    if (f.valor.min !== undefined && f.valor.max !== undefined
      && new Prisma.Decimal(f.valor.min).greaterThan(new Prisma.Decimal(f.valor.max))) throw new Invalid();
    parts.push(Prisma.sql`d.${column} IS NOT NULL`);
    if (f.valor.min !== undefined) parts.push(Prisma.sql`d.${column} >= ${f.valor.min}::numeric`);
    if (f.valor.max !== undefined) parts.push(Prisma.sql`d.${column} <= ${f.valor.max}::numeric`);
  }
  for (const [de, ate] of [[f.emissaoDe, f.emissaoAntesDe], [f.atualizacaoDe, f.atualizacaoAntesDe]]) {
    if (de !== undefined && ate !== undefined && Date.parse(de) >= Date.parse(ate)) throw new Invalid();
  }
  return Prisma.join(parts, " AND ");
}

// ---- S1 · agregação ----

interface AggregateRow { gl: number; gd: number; [key: string]: unknown }

/**
 * SQL da agregação (exportado para o EXPLAIN ANALYZE do teste de volume). Uma linha de total (gl = 1, gd = 1), uma por
 * lote (gl = 0) e, com dimensão, uma por valor da dimensão (gd = 0). Contagens distintas por agregação hash (sem
 * ordenar o conjunto inteiro).
 */
export function aggregateQuery(body: AggregateIn, at: string): Prisma.Sql {
  const columns = body.medidas.map((measure) => columnOf(body.feed, measure));
  const where = predicado(body);
  const ok = `FILTER (WHERE NOT f."documentoEmConflito")`;
  const sums = Prisma.raw(columns.map((column, i) =>
    `sum(f."${column}") ${ok}::text AS "t${i}", count(f."${column}") ${ok}::int AS "i${i}"`).join(", "));
  // Σ por lote numa passada só; o total é a soma dos lotes (SPEC 06H · F3).
  const por = (render: (column: string, i: number) => string) => Prisma.raw(columns.map(render).join(", "));
  const parciais = por((column, i) => `sum(f."${column}") ${ok} AS "t${i}", count(f."${column}") ${ok} AS "i${i}"`);
  const totais = por((_column, i) => `sum(l."t${i}")::text AS "t${i}", coalesce(sum(l."i${i}"), 0)::int AS "i${i}"`);
  const lotes = por((_column, i) => `l."t${i}"::text, l."i${i}"::int`);
  const distinct = (group: Prisma.Sql, conflict: boolean) => Prisma.sql`
    SELECT x."g", count(*)::int AS "n" FROM (
      SELECT DISTINCT ${group} AS "g", f."chave" FROM f WHERE ${conflict ? Prisma.empty : Prisma.sql`NOT`} f."documentoEmConflito"
    ) AS x GROUP BY x."g"`;
  const dimension = body.dimensao === undefined ? null : quoted(body.dimensao);
  const byDimension = dimension === null ? Prisma.empty : Prisma.sql`
    UNION ALL
    SELECT 1, 0, NULL, NULL, NULL, f.${dimension}, count(*) ${Prisma.raw(ok)}::int,
      max(dd."n"), 0, 0, ${sums}
    FROM f LEFT JOIN (${distinct(Prisma.sql`f.${dimension}`, false)}) AS dd ON dd."g" = f.${dimension}
    GROUP BY f.${dimension}`;
  return Prisma.sql`
    ${vigentes(body, at, { lista: false })}, f AS MATERIALIZED (SELECT * FROM doc AS d WHERE ${where}), por_lote AS MATERIALIZED (
      SELECT f."batchId", f."loteVersao", f."escritaPor", count(*) ${Prisma.raw(ok)} AS "registros",
        count(*) FILTER (WHERE f."documentoEmConflito") AS "conflitoRegistros", ${parciais}
      FROM f GROUP BY f."batchId", f."loteVersao", f."escritaPor")
    SELECT 1 AS "gl", 1 AS "gd", NULL::text AS "loteId", NULL::int AS "loteVersao", NULL::text AS "escritaPor",
      NULL::int AS "dim", coalesce(sum(l."registros"), 0)::int AS "registros",
      (SELECT coalesce(sum(x."n"), 0)::int FROM (${distinct(Prisma.sql`0`, false)}) AS x) AS "documentos",
      coalesce(sum(l."conflitoRegistros"), 0)::int AS "conflitoRegistros",
      (SELECT coalesce(sum(x."n"), 0)::int FROM (${distinct(Prisma.sql`0`, true)}) AS x) AS "conflitoDocumentos",
      ${totais}
    FROM por_lote AS l
    UNION ALL
    SELECT 0, 1, l."batchId"::text, l."loteVersao", l."escritaPor", NULL, l."registros"::int, 0, 0, 0, ${lotes}
    FROM por_lote AS l
    ${byDimension}`;
}

async function aggregate(prisma: PrismaClient, body: AggregateIn, at: string) {
  const dimension = body.dimensao ?? null;
  const rows = await prisma.$queryRaw<AggregateRow[]>(aggregateQuery(body, at));
  const measures = (row: AggregateRow) => ({
    total: Object.fromEntries(body.medidas.map((measure, i) => [measure, money(row[`t${i}`])])),
    informados: Object.fromEntries(body.medidas.map((measure, i) => [measure, row[`i${i}`] as number])),
    semValor: Object.fromEntries(body.medidas.map((measure, i) => [measure,
      (row.registros as number) - (row[`i${i}`] as number)])),
  });
  const totalRow = rows.find((row) => row.gl === 1 && row.gd === 1) ?? {
    gl: 1, gd: 1, registros: 0, documentos: 0, conflitoRegistros: 0, conflitoDocumentos: 0,
    ...Object.fromEntries(body.medidas.flatMap((_measure, i) => [[`t${i}`, null], [`i${i}`, 0]])),
  };
  const lotes = rows.filter((row) => row.gl === 0 && (row.registros as number) > 0)
    .map((row) => ({ loteId: row.loteId, versao: row.loteVersao, escritaPor: row.escritaPor, registros: row.registros }))
    .sort((a, b) => (a.versao as number) - (b.versao as number));
  const grupos = dimension === null ? undefined : rows.filter((row) => row.gd === 0 && (row.registros as number) > 0)
    .map((row) => ({ chave: row.dim, ...measures(row), registros: row.registros, documentos: row.documentos }))
    .sort((a, b) => (a.chave as number) - (b.chave as number));
  return {
    ...measures(totalRow), registros: totalRow.registros, documentos: totalRow.documentos,
    conflitos: { registros: totalRow.conflitoRegistros, documentos: totalRow.conflitoDocumentos },
    lotes, ...(grupos === undefined ? {} : { grupos }),
  };
}

/** Lotes oficiais do feed com fato no PA, capturados até o corte, sem histórico tipado (pendentes de backfill). */
export async function historyCoverage(
  prisma: PrismaClient, scope: Pick<Scope, "environment" | "baseCnpj" | "feed" | "pa">, at: string,
) {
  const rows = await prisma.$queryRaw<{ id: string; semHistorico: boolean }[]>`
    SELECT b."id"::text AS "id", NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id") AS "semHistorico"
    FROM "SourceBatch" AS b
    WHERE b."environment" = ${scope.environment} AND b."baseCnpj" = ${scope.baseCnpj}
      AND b."origin" = ${`RFB_${scope.feed}`} AND b."schemaVersion" LIKE 'rfb-%' AND b."capturedAt" <= ${at}::timestamptz
      AND EXISTS (SELECT 1 FROM "RfbFactVersion" AS f WHERE f."batchId" = b."id" AND f."pa" = ${scope.pa})
    ORDER BY b."version"`;
  const pending = rows.filter((row) => row.semHistorico).map((row) => row.id);
  return { lotesOficiais: rows.length, semHistorico: pending.length, loteIdsSemHistorico: pending.slice(0, MAX_IDS) };
}

// ---- S2 · lista com keyset ----

type SortKind = "text" | "int" | "instant" | "numeric";
interface Sort { expr: Prisma.Sql; kind: SortKind }

function sortOf(feed: DocumentFeed, ordenar: string): Sort {
  switch (ordenar) {
    case "itemKey": return { expr: Prisma.sql`d."itemKey"`, kind: "text" };
    // SPEC 04E-S6: ordem de bytes (independe da collation do banco) = ordem do Python na exportação contínua.
    case "chave": return { expr: Prisma.sql`(d."chave" COLLATE "C")`, kind: "text" };
    case "origem": return { expr: Prisma.sql`d."origem"`, kind: "int" };
    case "documento": return { expr: Prisma.sql`d."documento"`, kind: "int" };
    case "emissao": return { expr: Prisma.sql`d."emissao"`, kind: "instant" };
    case "atualizacao": return { expr: Prisma.sql`d."atualizacao"`, kind: "instant" };
    default: return { expr: Prisma.sql`d.${quoted(columnOf(feed, ordenar))}`, kind: "numeric" };
  }
}

const SORT_TEXT: Record<SortKind, (expr: Prisma.Sql) => Prisma.Sql> = {
  text: (expr) => Prisma.sql`${expr}::text`,
  int: (expr) => Prisma.sql`${expr}::text`,
  numeric: (expr) => Prisma.sql`${expr}::text`,
  instant: (expr) => Prisma.sql`to_char(${expr} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
};
const SORT_CAST: Record<SortKind, (value: string) => Prisma.Sql> = {
  text: (value) => Prisma.sql`${value}::text`,
  int: (value) => Prisma.sql`${value}::int`,
  numeric: (value) => Prisma.sql`${value}::numeric`,
  instant: (value) => Prisma.sql`${value}::timestamptz`,
};
const SORT_VALUE: Record<SortKind, RegExp> = {
  text: /^[\s\S]{1,128}$/,
  int: /^-?[0-9]{1,10}$/,
  numeric: /^-?[0-9]{1,16}\.[0-9]{2}$/,
  instant: /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$/,
};

interface Cursor { isNull: boolean; value: string | null; itemKey: string }

function encodeCursor(ordenar: string, direcao: string, cursor: Cursor): string {
  return Buffer.from(JSON.stringify([1, ordenar, direcao, cursor.isNull, cursor.value, cursor.itemKey]), "utf8")
    .toString("base64url");
}

/** Cursor opaco da própria rota: outra ordenação, outra direção ou forma inválida = 400 CURSOR_INVALIDO. */
function decodeCursor(text: string, ordenar: string, direcao: string, kind: SortKind): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    throw new Invalid("CURSOR_INVALIDO");
  }
  if (!Array.isArray(parsed) || parsed.length !== 6 || parsed[0] !== 1 || parsed[1] !== ordenar || parsed[2] !== direcao
    || typeof parsed[3] !== "boolean" || typeof parsed[5] !== "string" || !SORT_VALUE.text.test(parsed[5])) {
    throw new Invalid("CURSOR_INVALIDO");
  }
  const [, , , isNull, value, itemKey] = parsed as [number, string, string, boolean, unknown, string];
  if (isNull ? value !== null : typeof value !== "string" || !SORT_VALUE[kind].test(value)) {
    throw new Invalid("CURSOR_INVALIDO");
  }
  return { isNull, value: value as string | null, itemKey };
}

/** Ordem (nulos no fim nas duas direções, desempate por itemKey ASC) e predicado de keyset correspondente. */
function keyset(sort: Sort, direcao: "asc" | "desc", cursor: Cursor | null): Prisma.Sql {
  if (cursor === null) return Prisma.sql`true`;
  const key = Prisma.sql`d."itemKey" > ${cursor.itemKey}::text`;
  if (cursor.isNull) return Prisma.sql`(${sort.expr} IS NULL AND ${key})`;
  const value = SORT_CAST[sort.kind](cursor.value!);
  const after = direcao === "asc" ? Prisma.sql`${sort.expr} > ${value}` : Prisma.sql`${sort.expr} < ${value}`;
  return Prisma.sql`((${sort.expr} IS NOT NULL AND (${after} OR (${sort.expr} = ${value} AND ${key})))
    OR ${sort.expr} IS NULL)`;
}

function cursorOf(body: RowsIn): Cursor | null {
  const ordenar = body.ordenar ?? "itemKey";
  const direcao = body.direcao ?? "asc";
  return body.cursor === undefined ? null : decodeCursor(body.cursor, ordenar, direcao, sortOf(body.feed, ordenar).kind);
}

/** SQL da lista (exportado para o EXPLAIN ANALYZE do teste de volume). */
export function rowsQuery(body: RowsIn, at: string): Prisma.Sql {
  const ordenar = body.ordenar ?? "itemKey";
  const direcao = body.direcao ?? "asc";
  const limit = body.limit ?? 500;
  const sort = sortOf(body.feed, ordenar);
  const cursor = cursorOf(body);
  const where = predicado(body);
  const conflict = body.conflito === "EXCLUIR_DOCUMENTO" ? Prisma.sql`NOT d."documentoEmConflito"` : Prisma.sql`true`;
  const columns = DOCUMENT_COLUMNS[body.feed].map(([, column]) => column);
  const values = Prisma.raw(columns.map((column) => `d."${column}"::text AS "${column}"`).join(", "));
  const order = direcao === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const utc = (column: string) => Prisma.raw(`to_char(d."${column}" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  // Página empurrada para dentro da vigência só quando nada depende da versão vigente (ver `pagina`).
  const empurrar = ordenar === "chave" && body.conflito === "MARCAR" && Object.keys(body.filtros ?? {}).length === 0;
  return Prisma.sql`
    ${vigentes(body, at, { page: empurrar ? { direcao, cursor, limit } : undefined })}
    SELECT d."itemKey", d."pa", d."origem", d."documento", d."chave", ${utc("emissao")} AS "emissao",
      ${utc("registro")} AS "registro", ${utc("atualizacao")} AS "atualizacao", ${utc("knownAt")} AS "knownAt",
      d."sourcePointer", d."batchId"::text AS "loteId", d."loteSha256", d."loteVersao",
      ${utc("loteCapturedAt")} AS "loteCapturedAt", d."escritaPor", d."conflitoVersao", d."documentoEmConflito",
      ${values}, ${SORT_TEXT[sort.kind](sort.expr)} AS "_ord"
    FROM doc AS d
    WHERE ${conflict} AND ${where} AND ${keyset(sort, direcao, cursor)}
    ORDER BY (${sort.expr} IS NULL) ASC, ${sort.expr} ${order}, d."itemKey" ASC
    LIMIT ${limit + 1}`;
}

async function rowsOf(prisma: PrismaClient, body: RowsIn, at: string) {
  const ordenar = body.ordenar ?? "itemKey";
  const direcao = body.direcao ?? "asc";
  const limit = body.limit ?? 500;
  const columns = DOCUMENT_COLUMNS[body.feed].map(([, column]) => column);
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(rowsQuery(body, at));
  const registros = rows.slice(0, limit).map((row) => ({
    itemKey: row.itemKey, pa: row.pa, origem: row.origem, documento: row.documento, chave: row.chave,
    emissao: row.emissao, registro: row.registro, atualizacao: row.atualizacao, knownAt: row.knownAt,
    sourcePointer: row.sourcePointer, loteId: row.loteId, loteSha256: row.loteSha256, loteVersao: row.loteVersao,
    loteCapturedAt: row.loteCapturedAt, escritaPor: row.escritaPor,
    valores: Object.fromEntries(columns.map((column) => [column, money(row[column])])),
    conflitoVersao: row.conflitoVersao, documentoEmConflito: row.documentoEmConflito,
  }));
  let nextCursor: string | null = null;
  if (rows.length > limit) {
    const last = rows[limit - 1];
    nextCursor = encodeCursor(ordenar, direcao, {
      isNull: last._ord === null, value: (last._ord as string | null) ?? null, itemKey: last.itemKey as string,
    });
  }
  return { registros, nextCursor };
}

/** Validação semântica (medida do feed, filtros coerentes, ordenação) antes de qualquer consulta; depois o corte. */
async function run(
  prisma: PrismaClient, request: FastifyRequest, reply: FastifyReply, body: Scope, check: () => void,
  work: (at: string) => Promise<object>,
) {
  try {
    predicado(body);
    check();
    const at = await resolveCut(prisma, body.corteConhecimento);
    if (at === null) return sendError(request, reply, 409, "CUTOFF_IN_FUTURE");
    return { corte: at, ...(await work(at)) };
  } catch (error) {
    if (error instanceof Invalid) return sendError(request, reply, 400, error.code);
    throw error;
  }
}

export function registerRfbAggregateRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/rfb-history";
  server.post<{ Body: AggregateIn }>(`${base}/aggregate`, {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(aggregateBody), schema: { body: aggregateBody },
  }, (request, reply) => {
    const body = request.body;
    return run(prisma, request, reply, body, () => body.medidas.forEach((measure) => columnOf(body.feed, measure)),
      async (at) => ({ cobertura: await historyCoverage(prisma, body, at), ...(await aggregate(prisma, body, at)) }));
  });
  server.post<{ Body: RowsIn }>(`${base}/rows`, {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(rowsBody), schema: { body: rowsBody },
  }, (request, reply) => {
    const body = request.body;
    return run(prisma, request, reply, body, () => {
      sortOf(body.feed, body.ordenar ?? "itemKey");
      cursorOf(body);
    }, (at) => rowsOf(prisma, body, at));
  });
}
