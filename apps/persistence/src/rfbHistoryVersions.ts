import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { pa } from "./coverage.js";
import { DOCUMENT_COLUMNS } from "./historico.js";
import { jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { historyCoverage, resolveCut } from "./rfbAggregate.js";

/**
 * SPEC 05L-F2c · versões de um documento (chave de acesso) no histórico tipado de débitos ou créditos. Somente leitura.
 *
 * Devolve TODAS as versões com knownAt <= corte dos registros (itemKey) da chave no PA, na ordem da vigência D7 (por
 * itemKey: maior atualizacao, menor knownAt, menor versão do lote; id desempata), com `vigente` (a primeira da ordem) e
 * `conflito` (versões empatadas na maior atualizacao com valorHash diferente). Os valores vão inteiros, null preservado:
 * agrupar reentregas e calcular alterações é da FastAPI. Keyset nessa ordem. Nunca devolve valorHash, sha, tíquete ou NI.
 */

const instant = { type: "string", format: "date-time", maxLength: 40 } as const;
export const VERSIONS_MAX_LIMIT = 200;
const TABLE = { DEBITOS: "RfbDebitoVersao", CREDITOS: "RfbCreditoVersao" } as const;

export const versionsBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "feed", "pa", "chave"],
  properties: {
    environment: { type: "string", enum: ["demo", "homologacao", "producao"] },
    baseCnpj: { type: "string", pattern: "^[0-9A-Z]{8}$" },
    feed: { type: "string", enum: ["DEBITOS", "CREDITOS"] },
    pa,
    chave: { type: "string", minLength: 1, maxLength: 100 },
    corteConhecimento: instant,
    cursor: { type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9_-]+$" },
    limit: { type: "integer", minimum: 1, maximum: VERSIONS_MAX_LIMIT },
  },
} as const;

export interface VersionsIn {
  environment: string; baseCnpj: string; feed: "DEBITOS" | "CREDITOS"; pa: string; chave: string;
  corteConhecimento?: string; cursor?: string; limit?: number;
}

class Invalid extends Error {
  constructor(readonly code = "INVALID") {
    super(code);
  }
}

interface Cursor { itemKey: string; atualizacao: string; knownAt: string; versao: number; id: string }
const INSTANT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([1, cursor.itemKey, cursor.atualizacao, cursor.knownAt, cursor.versao, cursor.id]), "utf8")
    .toString("base64url");
}

function decodeCursor(text: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    throw new Invalid("CURSOR_INVALIDO");
  }
  if (!Array.isArray(parsed) || parsed.length !== 6 || parsed[0] !== 1) throw new Invalid("CURSOR_INVALIDO");
  const [, itemKey, atualizacao, knownAt, versao, id] = parsed as unknown[];
  if (typeof itemKey !== "string" || itemKey.length < 1 || itemKey.length > 128 || typeof atualizacao !== "string"
    || !INSTANT.test(atualizacao) || typeof knownAt !== "string" || !INSTANT.test(knownAt) || !Number.isInteger(versao)
    || (versao as number) < 1 || typeof id !== "string" || !UUID.test(id)) {
    throw new Invalid("CURSOR_INVALIDO");
  }
  return { itemKey, atualizacao, knownAt, versao: versao as number, id };
}

/** Keyset na ordem (itemKey ASC, atualizacao DESC, knownAt ASC, versão ASC, id ASC). */
function after(cursor: Cursor | null): Prisma.Sql {
  if (cursor === null) return Prisma.sql`true`;
  return Prisma.sql`(v."itemKey" > ${cursor.itemKey}::text OR (v."itemKey" = ${cursor.itemKey}::text AND (
    v."atualizacao" < ${cursor.atualizacao}::timestamptz OR (v."atualizacao" = ${cursor.atualizacao}::timestamptz AND (
      v."knownAt" > ${cursor.knownAt}::timestamptz OR (v."knownAt" = ${cursor.knownAt}::timestamptz AND (
        v."loteVersao" > ${cursor.versao} OR (v."loteVersao" = ${cursor.versao} AND v."id" > ${cursor.id}::uuid))))))))`;
}

export function versionsQuery(body: VersionsIn, at: string, cursor: Cursor | null): Prisma.Sql {
  const limit = body.limit ?? 100;
  const columns = DOCUMENT_COLUMNS[body.feed].map(([, column]) => column);
  const values = Prisma.raw(columns.map((column) => `t."${column}"`).join(", "));
  const out = Prisma.raw(columns.map((column) => `v."${column}"::text AS "${column}"`).join(", "));
  const utc = (column: string) => Prisma.raw(`to_char(v."${column}" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  return Prisma.sql`
    WITH v AS (
      SELECT t."id", t."itemKey", t."origem", t."documento", t."atualizacao", t."knownAt", t."batchId",
        b."version" AS "loteVersao", a."escritaPor", ${values},
        row_number() OVER (PARTITION BY t."itemKey" ORDER BY t."atualizacao" DESC, t."knownAt" ASC, b."version" ASC, t."id" ASC)
          AS "ordem",
        (t."atualizacao" = max(t."atualizacao") OVER (PARTITION BY t."itemKey")) AS "topo",
        (min(t."valorHash") OVER (PARTITION BY t."itemKey", t."atualizacao")
          <> max(t."valorHash") OVER (PARTITION BY t."itemKey", t."atualizacao")) AS "divergente"
      FROM ${Prisma.raw(`"${TABLE[body.feed]}"`)} AS t
      JOIN "SourceBatch" AS b ON b."id" = t."batchId"
      JOIN "RfbArquivo" AS a ON a."batchId" = t."batchId"
      WHERE t."environment" = ${body.environment} AND t."baseCnpj" = ${body.baseCnpj} AND t."pa" = ${body.pa}
        AND t."chave" = ${body.chave} AND t."knownAt" <= ${at}::timestamptz
    )
    SELECT v."id"::text AS "id", v."itemKey", v."origem", v."documento", ${utc("atualizacao")} AS "atualizacao",
      ${utc("knownAt")} AS "knownAt", v."batchId"::text AS "loteId", v."loteVersao", v."escritaPor",
      (v."ordem" = 1) AS "vigente", (v."topo" AND v."divergente") AS "conflito", ${out}
    FROM v WHERE ${after(cursor)}
    ORDER BY v."itemKey" ASC, v."atualizacao" DESC, v."knownAt" ASC, v."loteVersao" ASC, v."id" ASC
    LIMIT ${limit + 1}`;
}

function money(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const fixed = new Prisma.Decimal(String(value)).toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
}

async function versions(prisma: PrismaClient, body: VersionsIn, at: string, cursor: Cursor | null) {
  const limit = body.limit ?? 100;
  const columns = DOCUMENT_COLUMNS[body.feed].map(([, column]) => column);
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(versionsQuery(body, at, cursor));
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    versoes: page.map((row) => ({
      itemKey: row.itemKey, origem: row.origem, documento: row.documento, atualizacao: row.atualizacao, knownAt: row.knownAt,
      loteId: row.loteId, loteVersao: row.loteVersao, escritaPor: row.escritaPor, vigente: row.vigente, conflito: row.conflito,
      valores: Object.fromEntries(columns.map((column) => [column, money(row[column])])),
    })),
    nextCursor: rows.length > limit ? encodeCursor({
      itemKey: last.itemKey as string, atualizacao: last.atualizacao as string, knownAt: last.knownAt as string,
      versao: last.loteVersao as number, id: last.id as string,
    }) : null,
  };
}

export function registerRfbHistoryVersionRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.post<{ Body: VersionsIn }>("/internal/v1/rfb-history/versions", {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(versionsBody), schema: { body: versionsBody },
  }, async (request, reply) => {
    const body = request.body;
    try {
      const cursor = body.cursor === undefined ? null : decodeCursor(body.cursor);
      const at = await resolveCut(prisma, body.corteConhecimento);
      if (at === null) return sendError(request, reply, 409, "CUTOFF_IN_FUTURE");
      const { lotesOficiais, semHistorico } = await historyCoverage(prisma, body, at);
      return { corte: at, cobertura: { lotesOficiais, semHistorico }, ...(await versions(prisma, body, at, cursor)) };
    } catch (error) {
      if (error instanceof Invalid) return sendError(request, reply, 400, error.code);
      throw error;
    }
  });
}
