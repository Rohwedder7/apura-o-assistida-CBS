import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { resolveCut } from "./rfbAggregate.js";

/**
 * SPEC 05L-F1 · linhas de caixa: composições de DARF vigentes dos feeds PAGAMENTOS e RECOLHIMENTOS (histórico tipado
 * da 02H). Somente leitura, sem Receita, sem migration.
 *
 * Fronteira: aqui só vigência, filtro, soma, contagem e paginação. Rótulo, contraparte, "fecha" por linha e a regra de
 * nunca somar perspectivas são da FastAPI (uma chamada por feed; o feed é obrigatório e único).
 *
 * Vigência (ADR 019 D7 aplicada à composição): versões com knownAt <= corte; por (pa, itemKey) vence a maior originAt,
 * depois a menor knownAt e a menor versão do lote, UMA linha só (DISTINCT ON; o rank() dos vínculos manteria os empates e
 * duplicaria a soma). valorHash divergente entre as versões empatadas na maior originAt = conflito: a linha sai da lista
 * e dos totais e conta em `conflitos`. Os filtros valem sobre a versão vigente. Totais e página saem do MESMO comando
 * (um snapshot): Σ páginas = totais.
 *
 * Nunca devolve valorHash, tíquete, lote, NI do contribuinte ou niConsumidor.
 */

const instant = { type: "string", format: "date-time", maxLength: 40 } as const;
const PA = /^20[2-9][0-9]-(0[1-9]|1[0-2])$/;
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
export const LINES_MAX_PAGE = 100;
const SORTS = ["arrecadacao", "vencimento", "pa", "numeroDarf", "principal", "total"] as const;

export const darfLinesBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "feed", "base", "de", "ate"],
  properties: {
    environment: { type: "string", enum: ["demo", "homologacao", "producao"] },
    baseCnpj: { type: "string", pattern: "^[0-9A-Z]{8}$" },
    feed: { type: "string", enum: ["PAGAMENTOS", "RECOLHIMENTOS"] },
    corteConhecimento: instant,
    base: { type: "string", enum: ["pa", "arrecadacao", "vencimento"] },
    de: { type: "string", minLength: 7, maxLength: 10, pattern: "^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$" },
    ate: { type: "string", minLength: 7, maxLength: 10, pattern: "^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$" },
    tipo: { type: "integer", enum: [1, 2] },
    numeroDarf: { type: "string", pattern: "^[0-9]{17}$" },
    chave: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,100}$" },
    ordenar: { type: "string", enum: SORTS },
    direcao: { type: "string", enum: ["asc", "desc"] },
    pagina: { type: "integer", minimum: 1, maximum: 100_000 },
    tamanho: { type: "integer", minimum: 1, maximum: LINES_MAX_PAGE },
  },
} as const;

export interface DarfLinesIn {
  environment: string; baseCnpj: string; feed: "PAGAMENTOS" | "RECOLHIMENTOS"; corteConhecimento?: string;
  base: "pa" | "arrecadacao" | "vencimento"; de: string; ate: string; tipo?: 1 | 2; numeroDarf?: string; chave?: string;
  ordenar?: (typeof SORTS)[number]; direcao?: "asc" | "desc"; pagina?: number; tamanho?: number;
}

class Invalid extends Error {
  constructor(readonly code = "INVALID") {
    super(code);
  }
}

function validDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1
    && date.getUTCDate() === Number(match[3]);
}

/** Formato do intervalo pela base (PA ou data) e de <= ate; incoerência = 400 sem consultar o banco. */
function checkRange(body: DarfLinesIn): void {
  const ok = body.base === "pa" ? (text: string) => PA.test(text) : validDate;
  if (!ok(body.de) || !ok(body.ate) || body.de > body.ate) throw new Invalid();
}

/** Dia de vencimento: date (PCONT e recolhimento) ou o dia civil de Brasília do date-time (RAD). */
const VENCIMENTO_DIA = Prisma.sql`coalesce(v."vencimentoData", (v."vencimentoEm" AT TIME ZONE 'America/Sao_Paulo')::date)`;

function sortExpr(ordenar: (typeof SORTS)[number]): Prisma.Sql {
  switch (ordenar) {
    case "arrecadacao": return Prisma.sql`f."dataArrecadacao"`;
    case "vencimento": return Prisma.sql`f."vencimentoDia"`;
    case "pa": return Prisma.sql`f."pa"`;
    case "numeroDarf": return Prisma.sql`f."numeroDarf"`;
    case "principal": return Prisma.sql`f."principal"`;
    case "total": return Prisma.sql`f."total"`;
  }
}

/** SQL das linhas (exportado para o EXPLAIN ANALYZE do teste de volume): totais + página num só comando. */
export function darfLinesQuery(body: DarfLinesIn, at: string): Prisma.Sql {
  const tamanho = body.tamanho ?? 25;
  const offset = ((body.pagina ?? 1) - 1) * tamanho;
  const direcao = body.direcao === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  // PA é parte da partição de vigência: pode filtrar antes da eleição (usa o índice da 02H).
  const paInside = body.base === "pa" ? Prisma.sql`AND c."pa" BETWEEN ${body.de} AND ${body.ate}` : Prisma.empty;
  const parts: Prisma.Sql[] = [Prisma.sql`true`];
  if (body.base === "arrecadacao") parts.push(Prisma.sql`v."dataArrecadacao" BETWEEN ${body.de}::date AND ${body.ate}::date`);
  if (body.base === "vencimento") parts.push(Prisma.sql`${VENCIMENTO_DIA} BETWEEN ${body.de}::date AND ${body.ate}::date`);
  if (body.tipo !== undefined) parts.push(Prisma.sql`v."tipo" = ${body.tipo}`);
  if (body.numeroDarf !== undefined) parts.push(Prisma.sql`v."numeroDarf" = ${body.numeroDarf}`);
  if (body.chave !== undefined) parts.push(Prisma.sql`strpos(lower(v."chaveDfe"), lower(${body.chave})) > 0`);
  const sort = sortExpr(body.ordenar ?? "arrecadacao");
  const utc = (column: string) => Prisma.raw(`to_char(f."${column}" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  return Prisma.sql`
    WITH vig AS (
      SELECT DISTINCT ON (c."pa", c."itemKey") c."pa", c."itemKey", c."numeroDarf", c."tipo", c."sequencial",
        d."dataArrecadacao", c."vencimentoData", c."vencimentoEm", d."niAdquirente", c."niFornecedor", c."chaveDfe",
        c."principal", c."multa", c."juros", c."total",
        (min(c."valorHash") OVER empate <> max(c."valorHash") OVER empate) AS "conflito"
      FROM "RfbDarfComposicao" AS c
      JOIN "RfbDarfVersao" AS d ON d."id" = c."darfId"
      JOIN "SourceBatch" AS b ON b."id" = c."batchId"
      WHERE c."environment" = ${body.environment} AND c."baseCnpj" = ${body.baseCnpj}
        AND c."feed" = ${body.feed}::"Feed" AND c."knownAt" <= ${at}::timestamptz ${paInside}
      WINDOW empate AS (PARTITION BY c."pa", c."itemKey" ORDER BY c."originAt" DESC
        RANGE BETWEEN CURRENT ROW AND CURRENT ROW)
      ORDER BY c."pa", c."itemKey", c."originAt" DESC, c."knownAt" ASC, b."version" ASC
    ), f AS MATERIALIZED (
      SELECT v.*, ${VENCIMENTO_DIA} AS "vencimentoDia" FROM vig AS v WHERE ${Prisma.join(parts, " AND ")}
    ), t AS (
      SELECT count(*) FILTER (WHERE NOT f."conflito")::int AS "total",
        sum(f."principal") FILTER (WHERE NOT f."conflito")::text AS "sPrincipal",
        sum(f."multa") FILTER (WHERE NOT f."conflito")::text AS "sMulta",
        sum(f."juros") FILTER (WHERE NOT f."conflito")::text AS "sJuros",
        sum(f."total") FILTER (WHERE NOT f."conflito")::text AS "sTotal",
        count(*) FILTER (WHERE NOT f."conflito" AND f."total" <> f."principal" + f."multa" + f."juros")::int AS "naoFecham",
        count(*) FILTER (WHERE f."conflito")::int AS "conflitos"
      FROM f
    )
    SELECT t.*, p.* FROM t LEFT JOIN LATERAL (
      SELECT f."numeroDarf", f."tipo", f."sequencial", f."pa", to_char(f."dataArrecadacao", 'YYYY-MM-DD') AS "dataArrecadacao",
        to_char(f."vencimentoData", 'YYYY-MM-DD') AS "vencimentoData", ${utc("vencimentoEm")} AS "vencimentoEm",
        f."niAdquirente", f."niFornecedor", f."chaveDfe", f."principal"::text AS "principal", f."multa"::text AS "multa",
        f."juros"::text AS "juros", f."total"::text AS "valorTotal"
      FROM f WHERE NOT f."conflito"
      ORDER BY ${sort} ${direcao} NULLS LAST, f."numeroDarf" ASC, f."sequencial" ASC, f."pa" ASC, f."itemKey" ASC
      LIMIT ${tamanho} OFFSET ${offset}
    ) AS p ON true`;
}

function money(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const fixed = new Prisma.Decimal(String(value)).toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
}

/** Lotes oficiais do feed no escopo capturados até o corte e quantos ainda não têm histórico tipado. */
async function coverage(prisma: PrismaClient, body: DarfLinesIn, at: string) {
  const [row] = await prisma.$queryRaw<{ lotesOficiais: number; semHistorico: number }[]>`
    SELECT count(*)::int AS "lotesOficiais",
      count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id"))::int AS "semHistorico"
    FROM "SourceBatch" AS b
    WHERE b."environment" = ${body.environment} AND b."baseCnpj" = ${body.baseCnpj}
      AND b."origin" = ${`RFB_${body.feed}`} AND b."schemaVersion" LIKE 'rfb-%' AND b."capturedAt" <= ${at}::timestamptz`;
  return row;
}

async function lines(prisma: PrismaClient, body: DarfLinesIn, at: string) {
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(darfLinesQuery(body, at));
  const head = rows[0];
  const total = head.total as number;
  return {
    total, pagina: body.pagina ?? 1, tamanho: body.tamanho ?? 25,
    totais: total === 0 ? null : {
      principal: money(head.sPrincipal), multa: money(head.sMulta), juros: money(head.sJuros), total: money(head.sTotal),
    },
    naoFecham: head.naoFecham, conflitos: head.conflitos,
    linhas: rows.filter((row) => row.numeroDarf !== null).map((row) => ({
      numeroDarf: row.numeroDarf, tipo: row.tipo, sequencial: row.sequencial, pa: row.pa,
      dataArrecadacao: row.dataArrecadacao, vencimentoData: row.vencimentoData ?? null, vencimentoEm: row.vencimentoEm ?? null,
      niAdquirente: row.niAdquirente ?? null, niFornecedor: row.niFornecedor ?? null, chaveDfe: row.chaveDfe ?? null,
      principal: money(row.principal), multa: money(row.multa), juros: money(row.juros), total: money(row.valorTotal),
    })),
  };
}

export function registerRfbDarfLineRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.post<{ Body: DarfLinesIn }>("/internal/v1/rfb-history/darf-lines", {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(darfLinesBody), schema: { body: darfLinesBody },
  }, async (request, reply) => {
    const body = request.body;
    try {
      checkRange(body);
      const at = await resolveCut(prisma, body.corteConhecimento);
      if (at === null) return sendError(request, reply, 409, "CUTOFF_IN_FUTURE");
      return { corte: at, cobertura: await coverage(prisma, body, at), ...(await lines(prisma, body, at)) };
    } catch (error) {
      if (error instanceof Invalid) return sendError(request, reply, 400, error.code);
      throw error;
    }
  });
}
