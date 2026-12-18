import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { jobErrorHandler, sendError, strictJobBody } from "./jobs.js";

/**
 * SPEC 05K-S2 · vínculos chave de acesso -> fornecedor pelos recolhimentos (RfbDarfComposicao, feed RECOLHIMENTOS).
 * Somente leitura, sem Receita, sem migration.
 *
 * Fronteira: a persistência só devolve os NI de fornecedor vigentes por chaveDFE; a precedência (recolhimento -> SAP
 * -> chave), as divergências e o "Não identificado" são regra da FastAPI.
 *
 * Vigência: versões com knownAt <= corte; por (itemKey, pa) vence a maior originAt (= geradoEm do arquivo); empates
 * entram todos (o rank mantém as versões empatadas). A chaveDFE e o niFornecedor são lidos da versão vigente (uma
 * versão mais nova sem chaveDFE apaga o vínculo antigo). Agrupado por chaveDFE em todos os PAs; keyset pela chave em
 * ordem de bytes (COLLATE "C"). Nunca devolve valores, número do DARF, tíquete ou NI do contribuinte.
 */

const instant = { type: "string", format: "date-time", maxLength: 40 } as const;
export const LINKS_MAX_LIMIT = 1000;

export const supplierLinksBody = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"],
  properties: {
    environment: { type: "string", enum: ["demo", "homologacao", "producao"] },
    baseCnpj: { type: "string", pattern: "^[0-9A-Z]{8}$" },
    corteConhecimento: instant,
    cursor: { type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9_-]+$" },
    limit: { type: "integer", minimum: 1, maximum: LINKS_MAX_LIMIT },
  },
} as const;

export interface SupplierLinksIn {
  environment: string; baseCnpj: string; corteConhecimento?: string; cursor?: string; limit?: number;
}

class Invalid extends Error {
  constructor(readonly code = "INVALID") {
    super(code);
  }
}

const CHAVE = /^[\s\S]{1,100}$/;

function encodeCursor(chave: string): string {
  return Buffer.from(JSON.stringify([1, chave]), "utf8").toString("base64url");
}

/** Cursor opaco da própria rota (versão e chave); forma inválida = 400 CURSOR_INVALIDO. */
function decodeCursor(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    throw new Invalid("CURSOR_INVALIDO");
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== 1 || typeof parsed[1] !== "string"
    || !CHAVE.test(parsed[1])) {
    throw new Invalid("CURSOR_INVALIDO");
  }
  return parsed[1];
}

async function resolveCut(prisma: PrismaClient, corte: string | undefined): Promise<string | null> {
  const instantSql = corte === undefined ? Prisma.sql`now()` : Prisma.sql`${corte}::timestamptz`;
  const [row] = await prisma.$queryRaw<{ future: boolean; at: string }[]>`
    SELECT ${instantSql} > now() AS "future",
      to_char(${instantSql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`;
  return row.future ? null : row.at;
}

/** SQL da página de vínculos (exportado para o EXPLAIN ANALYZE do teste de volume). */
export function supplierLinksQuery(body: SupplierLinksIn, at: string, after: string | null): Prisma.Sql {
  const limit = body.limit ?? 500;
  const keyset = after === null ? Prisma.sql`true` : Prisma.sql`(v."chaveDfe" COLLATE "C") > (${after}::text COLLATE "C")`;
  return Prisma.sql`
    WITH vig AS (
      SELECT c."chaveDfe", c."niFornecedor",
        rank() OVER (PARTITION BY c."pa", c."itemKey" ORDER BY c."originAt" DESC) AS "r"
      FROM "RfbDarfComposicao" AS c
      WHERE c."environment" = ${body.environment} AND c."baseCnpj" = ${body.baseCnpj}
        AND c."feed" = 'RECOLHIMENTOS'::"Feed" AND c."knownAt" <= ${at}::timestamptz
    )
    SELECT v."chaveDfe" AS "chave", array_agg(DISTINCT v."niFornecedor"::text ORDER BY v."niFornecedor"::text) AS "fornecedores"
    FROM vig AS v
    WHERE v."r" = 1 AND v."chaveDfe" IS NOT NULL AND v."niFornecedor" IS NOT NULL AND ${keyset}
    GROUP BY v."chaveDfe"
    ORDER BY (v."chaveDfe" COLLATE "C") ASC
    LIMIT ${limit + 1}`;
}

/** Lotes oficiais RECOLHIMENTOS do escopo capturados até o corte e quantos ainda não têm histórico tipado. */
async function coverage(prisma: PrismaClient, body: SupplierLinksIn, at: string) {
  const [row] = await prisma.$queryRaw<{ lotesOficiais: number; semHistorico: number }[]>`
    SELECT count(*)::int AS "lotesOficiais",
      count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id"))::int AS "semHistorico"
    FROM "SourceBatch" AS b
    WHERE b."environment" = ${body.environment} AND b."baseCnpj" = ${body.baseCnpj}
      AND b."origin" = 'RFB_RECOLHIMENTOS' AND b."schemaVersion" LIKE 'rfb-%' AND b."capturedAt" <= ${at}::timestamptz`;
  return { lotesOficiais: row.lotesOficiais, semHistorico: row.semHistorico };
}

async function links(prisma: PrismaClient, body: SupplierLinksIn, at: string, after: string | null) {
  const limit = body.limit ?? 500;
  const rows = await prisma.$queryRaw<{ chave: string; fornecedores: string[] }[]>(supplierLinksQuery(body, at, after));
  const page = rows.slice(0, limit).map((row) => ({ chave: row.chave, fornecedores: row.fornecedores }));
  return { links: page, nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1].chave) : null };
}

export function registerRfbSupplierLinkRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.post<{ Body: SupplierLinksIn }>("/internal/v1/rfb-history/supplier-links", {
    errorHandler: jobErrorHandler, preValidation: strictJobBody(supplierLinksBody), schema: { body: supplierLinksBody },
  }, async (request, reply) => {
    const body = request.body;
    try {
      const after = body.cursor === undefined ? null : decodeCursor(body.cursor);
      const at = await resolveCut(prisma, body.corteConhecimento);
      if (at === null) return sendError(request, reply, 409, "CUTOFF_IN_FUTURE");
      return { corte: at, ...(await links(prisma, body, at, after)), cobertura: await coverage(prisma, body, at) };
    } catch (error) {
      if (error instanceof Invalid) return sendError(request, reply, 400, error.code);
      throw error;
    }
  });
}
