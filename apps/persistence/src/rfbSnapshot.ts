import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { pa } from "./coverage.js";

/**
 * SPEC 05I (ADR 015) · leitura da Receita persistida para os relatórios. Somente leitura, sem Receita.
 *
 * - `rfb-snapshot`: fatos de documento (forma oficial, débitos ou créditos) vigentes no corte de conhecimento.
 *   SPEC 02F (ADR 008, a mesma regra de `cbs.coverage.select_visible`): entre as versões de (itemKey, metric) no
 *   escopo, feed e PA com knownAt <= corte (padrão: relógio do banco), vence a de maior originAt; empate de originAt
 *   elege a menor versionSeq, e se os contentHash empatados divergem o fato sai com `conflitoVersao = true` (o
 *   consumidor não pode usar o valor). Arquivo antigo que chega tarde nunca vence. A tabela é append-only, então o
 *   resultado reproduz "o que se sabia". Cada fato traz a procedência e o lote (join com SourceBatch) e só
 *   `emissao`/`registro` de `attributes`.
 * - `rfb-snapshot/head`: por feed, o lote-cabeça (maior versão capturada até o corte), a declaração de cobertura
 *   vigente no corte e se há fato do PA. Feed sem lote fica ausente. Devolve o corte usado (microssegundos), que o
 *   cliente repassa ao snapshot para ler tudo no mesmo instante.
 * - `rfb-scopes`: (raiz, PA) com fato de documento oficial, por ambiente.
 *
 * Toda consulta aplica environment + baseCnpj; colunas explícitas; nunca attributes crus, rawRef, contentHash ou NIs.
 * Instantes são comparados no SQL (timestamptz(6) não passa por Date do JS).
 */
const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const documentFeed = { type: "string", enum: ["DEBITOS", "CREDITOS"] } as const;
const cutoff = { type: "string", format: "date-time" } as const;
export const SNAPSHOT_MAX_LIMIT = 1000;
const MAX_SCOPES = 2000;

interface SnapshotQuery {
  environment: string; baseCnpj: string; pa: string; feed: string; after?: string; limit: number;
  corteConhecimento?: string;
}
interface HeadQuery { environment: string; baseCnpj: string; pa: string; corteConhecimento?: string }

interface SnapshotRow {
  id: string; feed: string; pa: string; metric: string; amount: Prisma.Decimal | string; valueSource: string;
  itemKey: string; origem: number; documento: number; documentKey: string; ordinal: number; sourcePointer: string;
  versionSeq: number;
  originAt: Date; originSource: string; knownAt: Date; emissao: string | null; registro: string | null;
  loteId: string; loteSha256: string; loteVersao: number; schemaVersion: string; loteCapturedAt: Date;
  loteGeneratedAt: Date; procedencia: string; conflitoVersao: boolean;
}

interface HeadRow {
  feed: string; loteId: string; sha256: string; versao: number; schemaVersion: string; capturedAt: Date;
  generatedAt: Date; procedencia: string; temFatosNoPa: boolean; coverageSeq: number | null; coverageState: string | null;
  coverageReasons: string[] | null; coverageValidFrom: Date | null;
}

/** Corte de conhecimento: o informado (nunca no futuro do relógio do banco) ou o próprio relógio do banco. */
async function cut(prisma: PrismaClient, corte: string | undefined): Promise<{ sql: Prisma.Sql } | null> {
  if (corte === undefined) return { sql: Prisma.sql`now()` };
  const [row] = await prisma.$queryRaw<{ future: boolean }[]>`SELECT ${corte}::timestamptz > now() AS "future"`;
  return row.future ? null : { sql: Prisma.sql`${corte}::timestamptz` };
}

export function registerRfbSnapshotRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1";

  server.get<{ Querystring: SnapshotQuery }>(`${base}/rfb-snapshot`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "pa", "feed"],
        properties: {
          environment, baseCnpj, pa, feed: documentFeed, after: uuid, corteConhecimento: cutoff,
          limit: { type: "integer", minimum: 1, maximum: SNAPSHOT_MAX_LIMIT, default: 500 },
        },
      },
    },
  }, async (request, reply) => {
    const { environment: env, baseCnpj: root, pa: period, feed, after, limit, corteConhecimento } = request.query;
    const corte = await cut(prisma, corteConhecimento);
    if (!corte) return reply.code(409).send({ code: "CUTOFF_IN_FUTURE" });
    const scoped = Prisma.sql`f."environment" = ${env} AND f."baseCnpj" = ${root} AND f."feed" = ${feed}::"Feed"
      AND f."pa" = ${period} AND f."documentKey" IS NOT NULL`;
    let keyset = Prisma.empty;
    if (after) {
      const cursor = await prisma.$queryRaw<{ id: string }[]>`
        SELECT f."id"::text AS "id" FROM "RfbFactVersion" AS f WHERE f."id" = ${after}::uuid AND ${scoped}`;
      if (cursor.length === 0) return reply.code(404).send({ code: "CURSOR_NOT_FOUND" });
      // Todas as versões de uma chave compartilham (itemKey, metric): filtrar antes do DISTINCT ON é equivalente.
      keyset = Prisma.sql`AND (f."itemKey", f."metric") > (
        SELECT c."itemKey", c."metric" FROM "RfbFactVersion" AS c WHERE c."id" = ${cursor[0].id}::uuid)`;
    }
    const rows = await prisma.$queryRaw<SnapshotRow[]>`
      SELECT v."id"::text AS "id", v."feed"::text AS "feed", v."pa", v."metric", v."amount", v."valueSource", v."itemKey",
        v."origem", v."documento", v."documentKey", v."ordinal", v."sourcePointer", v."versionSeq", v."originAt", v."originSource",
        v."knownAt", v."emissao", v."registro", b."id"::text AS "loteId", b."sha256" AS "loteSha256",
        b."version" AS "loteVersao", b."schemaVersion", b."capturedAt" AS "loteCapturedAt",
        b."generatedAt" AS "loteGeneratedAt", b."procedencia", v."conflitoVersao"
      FROM (
        SELECT DISTINCT ON (f."itemKey", f."metric") f."id", f."feed", f."pa", f."metric", f."amount", f."valueSource",
          f."itemKey", f."origem", f."documento", f."documentKey", f."ordinal", f."sourcePointer", f."versionSeq", f."originAt",
          f."originSource", f."knownAt", f."batchId", f."attributes" ->> 'emissao' AS "emissao",
          f."attributes" ->> 'registro' AS "registro",
          (min(f."contentHash") OVER empate <> max(f."contentHash") OVER empate) AS "conflitoVersao"
        FROM "RfbFactVersion" AS f
        WHERE ${scoped} AND f."knownAt" <= ${corte.sql} ${keyset}
        WINDOW empate AS (PARTITION BY f."itemKey", f."metric", f."originAt")
        ORDER BY f."itemKey", f."metric", f."originAt" DESC, f."versionSeq" ASC
      ) AS v
      JOIN "SourceBatch" AS b ON b."id" = v."batchId" AND b."environment" = ${env} AND b."baseCnpj" = ${root}
      ORDER BY v."itemKey", v."metric"
      LIMIT ${limit + 1}`;
    const facts = rows.slice(0, limit).map((row) => ({
      ...row, amount: new Prisma.Decimal(row.amount.toString()).toFixed(2),
    }));
    return { facts, nextAfter: rows.length > limit ? facts[facts.length - 1].id : null };
  });

  server.get<{ Querystring: HeadQuery }>(`${base}/rfb-snapshot/head`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "pa"],
        properties: { environment, baseCnpj, pa, corteConhecimento: cutoff },
      },
    },
  }, async (request, reply) => {
    const { environment: env, baseCnpj: root, pa: period, corteConhecimento } = request.query;
    const corte = await cut(prisma, corteConhecimento);
    if (!corte) return reply.code(409).send({ code: "CUTOFF_IN_FUTURE" });
    // Instante fixado uma vez, com microssegundos, e devolvido: o snapshot do mesmo relatório lê no mesmo corte.
    const [{ at }] = await prisma.$queryRaw<{ at: string }[]>`
      SELECT to_char(${corte.sql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"`;
    const rows = await prisma.$queryRaw<HeadRow[]>`
      WITH c AS (SELECT ${at}::timestamptz AS "at")
      SELECT feeds."feed", h."id"::text AS "loteId", h."sha256", h."version" AS "versao", h."schemaVersion",
        h."capturedAt", h."generatedAt", h."procedencia",
        -- EXISTS com a ordem do índice (metric): em volume, sem ela, o planejador varria a tabela até achar a primeira
        -- linha do escopo, em toda requisição de relatório (SPEC 06H).
        (SELECT f."metric" FROM "RfbFactVersion" AS f WHERE f."environment" = ${env} AND f."baseCnpj" = ${root}
          AND f."feed" = feeds."feed"::"Feed" AND f."pa" = ${period} AND f."documentKey" IS NOT NULL
          AND f."knownAt" <= c."at" ORDER BY f."metric" LIMIT 1) IS NOT NULL AS "temFatosNoPa",
        d."seq" AS "coverageSeq", d."state" AS "coverageState", d."reasons" AS "coverageReasons",
        d."validFrom" AS "coverageValidFrom"
      FROM (VALUES ('DEBITOS'), ('CREDITOS')) AS feeds("feed")
      CROSS JOIN c
      JOIN LATERAL (
        SELECT b."id", b."sha256", b."version", b."schemaVersion", b."capturedAt", b."generatedAt", b."procedencia"
        FROM "SourceBatch" AS b
        WHERE b."environment" = ${env} AND b."baseCnpj" = ${root} AND b."origin" = 'RFB_' || feeds."feed"
          AND b."capturedAt" <= c."at"
        ORDER BY b."version" DESC LIMIT 1
      ) AS h ON true
      LEFT JOIN LATERAL (
        SELECT fc."seq", fc."state", fc."reasons", fc."validFrom"
        FROM "FeedCoverage" AS fc
        WHERE fc."environment" = ${env} AND fc."baseCnpj" = ${root} AND fc."side" = 'RFB'
          AND fc."feed" = feeds."feed"::"Feed" AND fc."validFrom" <= c."at"
          AND (fc."validTo" IS NULL OR fc."validTo" > c."at")
        ORDER BY fc."seq" DESC LIMIT 1
      ) AS d ON true
      ORDER BY feeds."feed"`;
    const feeds: Record<string, unknown> = {};
    for (const row of rows) {
      feeds[row.feed] = {
        loteId: row.loteId, sha256: row.sha256, versao: row.versao, schemaVersion: row.schemaVersion,
        capturedAt: row.capturedAt, generatedAt: row.generatedAt, procedencia: row.procedencia,
        temFatosNoPa: row.temFatosNoPa,
        cobertura: row.coverageSeq === null ? null : {
          seq: row.coverageSeq, state: row.coverageState, reasons: row.coverageReasons, validFrom: row.coverageValidFrom,
        },
      };
    }
    return { corteConhecimento: at, feeds };
  });

  server.get<{ Querystring: { environment: string } }>(`${base}/rfb-scopes`, {
    schema: {
      querystring: { type: "object", required: ["environment"], properties: { environment } },
    },
  }, async (request) => {
    // SPEC 06H: salta de escopo em escopo pelo índice (environment, baseCnpj, feed, pa, ...). O DISTINCT direto lia todos
    // os fatos do ambiente (~1 s com 5,9 milhões) no começo de cada dashboard.
    const documentos = Prisma.sql`f."environment" = ${request.query.environment}
      AND f."feed" IN ('DEBITOS', 'CREDITOS') AND f."documentKey" IS NOT NULL`;
    const rows = await prisma.$queryRaw<{ baseCnpj: string; pa: string }[]>`
      WITH RECURSIVE escopo AS (
        (SELECT f."baseCnpj", f."feed", f."pa" FROM "RfbFactVersion" AS f WHERE ${documentos}
          ORDER BY f."baseCnpj", f."feed", f."pa" LIMIT 1)
        UNION ALL
        SELECT p."baseCnpj", p."feed", p."pa" FROM escopo AS e CROSS JOIN LATERAL (
          SELECT f."baseCnpj", f."feed", f."pa" FROM "RfbFactVersion" AS f
          WHERE ${documentos} AND (f."baseCnpj", f."feed", f."pa") > (e."baseCnpj", e."feed", e."pa")
          ORDER BY f."baseCnpj", f."feed", f."pa" LIMIT 1) AS p
      )
      SELECT DISTINCT e."baseCnpj", e."pa" FROM escopo AS e
      ORDER BY e."baseCnpj", e."pa"
      LIMIT ${MAX_SCOPES + 1}`;
    if (rows.length > MAX_SCOPES) return { scopes: [], truncated: true };
    const scopes: { baseCnpj: string; pas: string[] }[] = [];
    for (const row of rows) {
      const last = scopes[scopes.length - 1];
      if (last && last.baseCnpj === row.baseCnpj) last.pas.push(row.pa);
      else scopes.push({ baseCnpj: row.baseCnpj, pas: [row.pa] });
    }
    return { scopes, truncated: false };
  });
}
