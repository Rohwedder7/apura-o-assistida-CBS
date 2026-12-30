import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { correlationOf, JobRejection, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";

/**
 * Run persistido do motor de débitos (SPEC 04A-2a, ADR 012). A API Python é dona da regra: executa o motor, calcula
 * inputSha256, runKey e o hash do resultado e envia o run pronto. Este serviço confere a estrutura (JSON Schema
 * estrito) e a coerência mecânica (findingCount = resultados, ordinais 1..n, contagens.grupos = n, PA do run), sem
 * recalcular status nem hash, e grava run + resultados numa transação sob o lock 727007 (escopo + runKey) com
 * UNIQUE (environment, baseCnpj, runKeySha256): mesmo runKey e mesmo resultHash = 200 com o run existente; mesmo
 * runKey com outro resultHash = 409 RUN_CONFLICT. Leitura por keyset em ordinal, sem OFFSET.
 *
 * SPEC 04A-2b: cada resultado expõe o id (UUID do finding) e GET /internal/v1/reconciliation-findings/:id devolve uma
 * linha no escopo do run (JOIN com ReconciliationRun, uma query por PK), só leitura; id inexistente e outro escopo
 * recebem o mesmo 404 NOT_FOUND.
 *
 * SPEC 04A-2b.1: run DADOS_GRAVADOS (cobertura DERIVADA) tem itemId que é ponteiro: sap:{importId}:{ordinal} e
 * rfb:{factVersionId}. O detalhe desse run resolve o ponteiro na leitura, só no ambiente e na raiz do run e só para
 * fato do mesmo PA, métrica e chave do resultado; o que não resolve não volta. O run sintético não muda.
 *
 * SPEC 04A-2b.4: GET /internal/v1/reconciliation-runs lista os runs de ambiente + raiz + PA, do mais recente para o mais
 * antigo, só com campos de resumo. O cursor é o id do último run e é relido no mesmo escopo (404 CURSOR_NOT_FOUND).
 *
 * SPEC 05B-2: `status` na leitura dos resultados filtra a página e acrescenta `resumo`, com a quantidade e as somas daquele
 * status no run inteiro. Lado sem nenhum valor soma null. Quais somas podem ser mostradas é decisão da API Python.
 *
 * SPEC 04A-2b.5: a chave tem de 1 a 100 caracteres, gravada como veio; fora de 44 dígitos, só em run DADOS_GRAVADOS e só
 * com NAO_COMPARAVEL.
 */
export const RECONCILIATION_LOCK = 727007;
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const RUN_BODY_LIMIT = 16 * 1024 * 1024;
const MAX_ITEMS = 5_000;
const MAX_FINDINGS = 2 * MAX_ITEMS;
const MAX_PAGE = 500;
const MAX_RUN_PAGE = 50;
export const FINDING_STATUSES = [
  "CONCILIADO", "DIVERGENTE", "DENTRO_DA_TOLERANCIA", "SO_RECEITA", "SO_SAP", "AMBIGUO", "COBERTURA_PENDENTE",
  "NAO_COMPARAVEL",
] as const;
const AGGREGATION_RULE = "N1_ITENS_DISTINTOS";
const KEY_44 = /^[0-9]{44}$/;
const METRIC = /^[A-Z_]{1,64}$/;
const PERSISTED_KIND = "DADOS_GRAVADOS";
const UUID_TEXT = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const SAP_ITEM = new RegExp(`^sap:(${UUID_TEXT}):([1-9]\\d{0,9})$`);
const RFB_ITEM = new RegExp(`^rfb:(${UUID_TEXT})$`);
const MAX_INT4 = 2_147_483_647;

// Nesta fatia só há run de demonstração (ADR 012, D5); o CHECK da migration repete a restrição.
const environment = { type: "string", enum: ["demo"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const correlationId = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const pa = { type: "string", pattern: "^20[2-9][0-9]-(0[1-9]|1[0-2])$" } as const;
const label = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const MONEY = "^-?\\d{1,22}\\.\\d{2}$";
const money = { type: "string", pattern: MONEY } as const;
const optionalMoney = { type: ["string", "null"], pattern: MONEY } as const;
const count = (maximum: number) => ({ type: "integer", minimum: 0, maximum }) as const;
const status = { type: "string", enum: FINDING_STATUSES } as const;

const part = {
  type: "object", additionalProperties: false, required: ["itemId", "valor"],
  properties: { itemId: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$" }, valor: money },
} as const;
const parts = { type: "array", maxItems: MAX_ITEMS, items: part } as const;

const finding = {
  type: "object", additionalProperties: false,
  required: ["ordinal", "pa", "natureza", "modelo", "origem", "chave", "metrica", "status", "motivo", "ladoObservado",
    "rfb", "sap", "delta", "efeitoPonte", "composicao"],
  properties: {
    ordinal: { type: "integer", minimum: 1, maximum: MAX_FINDINGS },
    pa,
    natureza: { type: "string", enum: ["DEBITO", "CREDITO", "PAGAMENTO", "RECOLHIMENTO"] },
    modelo: { type: "string", pattern: "^[0-9A-Z_]{1,32}$" },
    origem: { type: "string", pattern: "^[0-9A-Z_]{1,32}$" },
    // Contrato oficial, em caracteres (o ajv conta como o char_length do banco). Formato conferido em coherentKey.
    chave: { type: "string", minLength: 1, maxLength: 100 },
    metrica: { type: "string", pattern: METRIC.source },
    status,
    motivo: { type: ["string", "null"], pattern: "^[A-Z0-9_]{1,64}$" },
    ladoObservado: { type: ["string", "null"], enum: ["RFB", "SAP", null] },
    rfb: optionalMoney, sap: optionalMoney, delta: optionalMoney, efeitoPonte: optionalMoney,
    composicao: {
      type: "object", additionalProperties: false, required: ["rfb", "sap"], properties: { rfb: parts, sap: parts },
    },
  },
} as const;

const countKeys = ["grupos", "pares", "conciliados", "divergentes", "dentroDaTolerancia", "unilaterais"] as const;
const contagens = {
  type: "object", additionalProperties: false, required: [...countKeys, "porStatus"],
  properties: {
    ...Object.fromEntries(countKeys.map((key) => [key, count(MAX_FINDINGS)])),
    porStatus: {
      type: "object", additionalProperties: false, required: FINDING_STATUSES,
      properties: Object.fromEntries(FINDING_STATUSES.map((key) => [key, count(MAX_FINDINGS)])),
    },
  },
} as const;

const bridgeKeys = ["totalSap", "totalRfb", "diferencaTotais", "somaDeltasPares", "somaSoSap", "somaSoReceita",
  "ponteCalculada"] as const;
const ponte = {
  type: "object", additionalProperties: false, required: [...bridgeKeys, "fecha", "naoElegiveis"],
  properties: {
    ...Object.fromEntries(bridgeKeys.map((key) => [key, money])),
    fecha: { type: "boolean" },
    naoElegiveis: {
      type: "array", maxItems: FINDING_STATUSES.length,
      items: {
        type: "object", additionalProperties: false,
        required: ["status", "grupos", "itensSap", "itensRfb", "somaItensSap", "somaItensRfb"],
        properties: {
          status, grupos: count(MAX_FINDINGS), itensSap: count(MAX_ITEMS), itensRfb: count(MAX_ITEMS),
          somaItensSap: money, somaItensRfb: money,
        },
      },
    },
  },
} as const;

export const runBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "baseCnpj", "pa", "corte", "layout", "regraVersao", "tolerancia", "agregacao",
    "manifestSha256", "inputSha256", "runKeySha256", "resultHash", "evidenceKind", "coverageOrigin", "itemCounts",
    "contagens", "ponte", "findingCount", "findings"],
  properties: {
    environment, baseCnpj, pa,
    // Instante já normalizado pela API (UTC, sufixo Z, até microssegundos).
    corte: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,6})?Z$" },
    layout: label, regraVersao: label,
    tolerancia: { type: "string", pattern: "^\\d{1,16}\\.\\d{2}$" },
    // Objeto livre aqui (o removeAdditional não o toca); chaves e valores conferidos em coherentRun.
    agregacao: { type: "object" },
    manifestSha256: sha256, inputSha256: sha256, runKeySha256: sha256, resultHash: sha256,
    evidenceKind: { type: "string", enum: ["SINTETICA_SOFTWARE", "DADOS_GRAVADOS"] },
    coverageOrigin: { type: "string", enum: ["INJETADA", "DERIVADA"] },
    itemCounts: {
      type: "object", additionalProperties: false, required: ["rfb", "sap"],
      properties: { rfb: count(MAX_ITEMS), sap: count(MAX_ITEMS) },
    },
    contagens, ponte,
    // SPEC 04D-3: opcional, porque a API anterior não a envia; sem ela, a execução fica sem cobertura registrada.
    coberturaComprovada: { type: "boolean" },
    findingCount: count(MAX_FINDINGS),
    findings: { type: "array", maxItems: MAX_FINDINGS, items: finding },
    correlationId,
  },
} as const;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"], properties: { environment, baseCnpj },
} as const;
const runsQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "pa"],
  properties: {
    environment, baseCnpj, pa, after: uuid,
    limit: { type: "integer", minimum: 1, maximum: MAX_RUN_PAGE, default: 10 },
  },
} as const;
const findingsQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"],
  properties: {
    environment, baseCnpj,
    afterOrdinal: { type: "integer", minimum: 0, maximum: MAX_FINDINGS, default: 0 },
    limit: { type: "integer", minimum: 1, maximum: MAX_PAGE, default: 100 },
    status,
  },
} as const;

type Money = string | null;
interface Part { itemId: string; valor: string }
interface FindingIn {
  ordinal: number; pa: string; natureza: string; modelo: string; origem: string; chave: string; metrica: string;
  status: string; motivo: string | null; ladoObservado: string | null; rfb: Money; sap: Money; delta: Money;
  efeitoPonte: Money; composicao: { rfb: Part[]; sap: Part[] };
}
interface Scope { environment: string; baseCnpj: string }
export interface RunIn extends Scope {
  pa: string; corte: string; layout: string; regraVersao: string; tolerancia: string; agregacao: Record<string, unknown>;
  manifestSha256: string; inputSha256: string; runKeySha256: string; resultHash: string; evidenceKind: string;
  coverageOrigin: string; itemCounts: { rfb: number; sap: number };
  contagens: { grupos: number; porStatus: Record<string, number> } & Record<string, unknown>;
  ponte: Record<string, unknown>; findingCount: number; findings: FindingIn[]; correlationId?: string;
  coberturaComprovada?: boolean;
}
interface RunsQuery extends Scope { pa: string; after?: string; limit: number }
interface FindingsQuery extends Scope { afterOrdinal: number; limit: number; status?: string }
interface StatusSummary { grupos: number; rfb: Money; sap: Money; efeitoPonte: Money }
interface FindingRow extends FindingIn { id: string }
interface FindingDetailRow extends FindingRow {
  runId: string; resultHash: string; evidenceKind: string; coverageOrigin: string; rfbItems: number; sapItems: number;
  runCreatedAt: string;
}
interface RfbPointer { itemId: string; batchId: string; ordinal: number; sourcePointer: string | null }
interface SapPointer { itemId: string; importId: string; ordinal: number; sheet: string | null; line: number }

function sapItem(itemId: string): { importId: string; ordinal: number } | null {
  const match = SAP_ITEM.exec(itemId);
  const ordinal = Number(match?.[2]);
  return match && ordinal <= MAX_INT4 ? { importId: match[1], ordinal } : null;
}

const rfbItem = (itemId: string): string | null => RFB_ITEM.exec(itemId)?.[1] ?? null;

/** Só dois pares existem (o CHECK da migration 202612270001 repete); em dados gravados todo itemId é um ponteiro. */
function coherentEvidence(body: RunIn): boolean {
  const persisted = body.evidenceKind === PERSISTED_KIND;
  if (persisted !== (body.coverageOrigin === "DERIVADA")) return false;
  return !persisted || body.findings.every(({ composicao }) => composicao.rfb.every((p) => rfbItem(p.itemId) !== null)
    && composicao.sap.every((p) => sapItem(p.itemId) !== null));
}

/** Chave fora de 44 dígitos: o CHECK da migration 202612280001 repete a situação; o tipo do run, só aqui. */
const coherentKey = (body: RunIn, item: FindingIn): boolean => KEY_44.test(item.chave)
  || (body.evidenceKind === PERSISTED_KIND && item.status === "NAO_COMPARAVEL");

/**
 * Coerência mecânica que o JSON Schema não expressa (violação = 400 INVALID). Não recalcula status, delta, ponte
 * nem hash: só confere que o run é internamente consistente e completo.
 */
export function coherentRun(body: RunIn): boolean {
  const n = body.findings.length;
  if (body.findingCount !== n || body.contagens.grupos !== n) return false;
  if (n > body.itemCounts.rfb + body.itemCounts.sap) return false;
  if (!coherentEvidence(body)) return false;
  const byStatus = Object.values(body.contagens.porStatus).reduce((sum, value) => sum + value, 0);
  if (byStatus !== n) return false;
  const rules = Object.entries(body.agregacao);
  if (rules.length > 64 || !rules.every(([metric, rule]) => METRIC.test(metric) && rule === AGGREGATION_RULE)) {
    return false;
  }
  return body.findings.every((item, index) => item.ordinal === index + 1 && item.pa === body.pa && coherentKey(body, item)
    && (item.delta === null || (item.rfb !== null && item.sap !== null)));
}

async function coherent(request: FastifyRequest, reply: FastifyReply) {
  if (!coherentRun(request.body as RunIn)) return sendError(request, reply, 400, "INVALID");
}

/** Query sem chave desconhecida (o removeAdditional do ajv a descartaria em silêncio, p.ex. um `offset`). */
const strictQuery = (schema: { properties: Record<string, unknown> }) =>
  async (request: FastifyRequest, reply: FastifyReply) => {
    const keys = Object.keys((request.query ?? {}) as Record<string, unknown>);
    if (!keys.every((key) => Object.hasOwn(schema.properties, key))) return sendError(request, reply, 400, "INVALID");
  };

const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
  async (request: R, reply: FastifyReply) => {
    try {
      return await work(request, reply);
    } catch (error) {
      if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
      throw error;
    }
  };

interface RunRow {
  id: string; environment: string; baseCnpj: string; pa: string; corte: string; layout: string; regraVersao: string;
  tolerancia: string; agregacao: unknown; manifestSha256: string; inputSha256: string; runKeySha256: string;
  resultHash: string; evidenceKind: string; coverageOrigin: string; rfbItems: number; sapItems: number;
  contagens: unknown; ponte: unknown; findingCount: number; createdAt: string;
}

interface RunSummaryRow {
  id: string; evidenceKind: string; corte: string; createdAt: string; findingCount: number; contagens: unknown;
}

/**
 * SPEC 04D-3 (ADR 023): cobertura que o run usou, gravada uma vez. O reenvio também passa aqui, então executar de novo a mesma
 * evidência registra a de um run anterior; a já gravada nunca muda (a mesma chave tem a mesma cobertura).
 */
async function registrarCobertura(tx: Prisma.TransactionClient, runId: string, comprovada: boolean | undefined) {
  if (comprovada === undefined) return;
  await tx.$executeRaw`INSERT INTO "ExecucaoCobertura" ("runId", "comprovada") VALUES (${runId}::uuid, ${comprovada})
    ON CONFLICT DO NOTHING`;
}

export function registerReconciliationRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/reconciliation-runs";

  // Instantes em texto UTC com microssegundos (o Date do JS perderia precisão do corte); dinheiro como texto.
  const findRun = async (id: string, scope: Scope): Promise<RunRow> => {
    const rows = await prisma.$queryRaw<RunRow[]>`
      SELECT "id"::text AS "id", "environment", "baseCnpj", "pa",
        to_char("corte" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "corte", "layout", "regraVersao",
        "tolerancia"::text AS "tolerancia", "agregacao", "manifestSha256", "inputSha256", "runKeySha256", "resultHash",
        "evidenceKind", "coverageOrigin", "rfbItems", "sapItems", "contagens", "ponte", "findingCount",
        to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
      FROM "ReconciliationRun"
      WHERE "id" = ${id}::uuid AND "environment" = ${scope.environment} AND "baseCnpj" = ${scope.baseCnpj}`;
    if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
    return rows[0];
  };

  // Ponteiros de um resultado de dados gravados. O itemId é só uma referência: ambiente, raiz, PA, métrica e chave são
  // conferidos na consulta, então um ponteiro para outro escopo ou outro documento não resolve.
  const pointers = async (item: FindingRow, scope: Scope): Promise<{ rfb: RfbPointer[]; sap: SapPointer[] }> => {
    const facts = item.composicao.rfb.map((p) => rfbItem(p.itemId)).filter((id) => id !== null);
    const lines = item.composicao.sap.map((p) => sapItem(p.itemId)).filter((ref) => ref !== null);
    const rfb = facts.length === 0 ? [] : await prisma.$queryRaw<RfbPointer[]>`
      SELECT 'rfb:' || f."id"::text AS "itemId", f."batchId"::text AS "batchId", f."ordinal", f."sourcePointer"
      FROM "RfbFactVersion" f
      WHERE f."id" = ANY(${facts}::uuid[]) AND f."environment" = ${scope.environment}
        AND f."baseCnpj" = ${scope.baseCnpj} AND f."pa" = ${item.pa} AND f."metric" = ${item.metrica}
        AND f."documentKey" = ${item.chave}
      ORDER BY f."id"`;
    const sap = lines.length === 0 ? [] : await prisma.$queryRaw<SapPointer[]>`
      SELECT 'sap:' || f."importId"::text || ':' || f."ordinal" AS "itemId", f."importId"::text AS "importId",
        f."ordinal", f."sheet", f."line"
      FROM unnest(${lines.map((ref) => ref.importId)}::uuid[], ${lines.map((ref) => ref.ordinal)}::int[])
        AS p("importId", "ordinal")
      JOIN "SapFact" f ON f."importId" = p."importId" AND f."ordinal" = p."ordinal"
      JOIN "SapImport" i ON i."id" = f."importId"
      WHERE i."environment" = ${scope.environment} AND i."baseCnpj" = ${scope.baseCnpj} AND f."pa" = ${item.pa}
        AND f."metric" = ${item.metrica} AND f."documentKey" = ${item.chave}
      ORDER BY f."importId", f."ordinal"`;
    return { rfb, sap };
  };

  server.post<{ Body: RunIn }>(base, {
    bodyLimit: RUN_BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(runBody),
    preHandler: coherent,
    schema: { body: runBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    correlationOf(request);
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RECONCILIATION_LOCK}::int4, hashtext(${
        `${body.environment}|${body.baseCnpj}|${body.runKeySha256}`}))`;
      const existing = await tx.reconciliationRun.findFirst({
        where: { environment: body.environment, baseCnpj: body.baseCnpj, runKeySha256: body.runKeySha256 },
        select: { id: true, resultHash: true },
      });
      if (existing !== null) {
        if (existing.resultHash !== body.resultHash) throw new JobRejection(409, "RUN_CONFLICT");
        await registrarCobertura(tx, existing.id, body.coberturaComprovada);
        return { id: existing.id, created: false };
      }
      const id = randomUUID();
      await tx.$executeRaw`
        INSERT INTO "ReconciliationRun" ("id", "environment", "baseCnpj", "pa", "corte", "layout", "regraVersao",
          "tolerancia", "agregacao", "manifestSha256", "inputSha256", "runKeySha256", "resultHash", "evidenceKind",
          "coverageOrigin", "rfbItems", "sapItems", "contagens", "ponte", "findingCount")
        VALUES (${id}::uuid, ${body.environment}, ${body.baseCnpj}, ${body.pa}, ${body.corte}::timestamptz,
          ${body.layout}, ${body.regraVersao}, ${body.tolerancia}::numeric, ${JSON.stringify(body.agregacao)}::jsonb,
          ${body.manifestSha256}, ${body.inputSha256}, ${body.runKeySha256}, ${body.resultHash}, ${body.evidenceKind},
          ${body.coverageOrigin}, ${body.itemCounts.rfb}::int, ${body.itemCounts.sap}::int,
          ${JSON.stringify(body.contagens)}::jsonb, ${JSON.stringify(body.ponte)}::jsonb, ${body.findingCount}::int)`;
      if (body.findings.length > 0) {
        // Uma única instrução: o gatilho por instrução exige todos os resultados do run de uma vez.
        await tx.$executeRaw`
          INSERT INTO "ReconciliationFinding" ("id", "runId", "ordinal", "pa", "natureza", "modelo", "origem", "chave",
            "metrica", "status", "motivo", "ladoObservado", "rfb", "sap", "delta", "efeitoPonte", "composicao")
          SELECT gen_random_uuid(), ${id}::uuid, f."ordinal", f."pa", f."natureza", f."modelo", f."origem", f."chave",
            f."metrica", f."status", f."motivo", f."ladoObservado", f."rfb"::numeric, f."sap"::numeric,
            f."delta"::numeric, f."efeitoPonte"::numeric, f."composicao"
          FROM jsonb_to_recordset(${JSON.stringify(body.findings)}::jsonb) AS f("ordinal" int, "pa" text,
            "natureza" text, "modelo" text, "origem" text, "chave" text, "metrica" text, "status" text, "motivo" text,
            "ladoObservado" text, "rfb" text, "sap" text, "delta" text, "efeitoPonte" text, "composicao" jsonb)
          ORDER BY f."ordinal"`;
      }
      await registrarCobertura(tx, id, body.coberturaComprovada);
      return { id, created: true };
    }, TX_OPTIONS);
    const run = await findRun(outcome.id, body);
    return reply.code(outcome.created ? 201 : 200).send({ ...run, created: outcome.created });
  }));

  server.get<{ Querystring: RunsQuery }>(base, {
    errorHandler: jobErrorHandler,
    preValidation: strictQuery(runsQuery),
    schema: { querystring: runsQuery },
  }, guarded(async (request) => {
    const { environment, baseCnpj, pa, after, limit } = request.query;
    if (after !== undefined) {
      const cursor = await prisma.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS "id" FROM "ReconciliationRun"
        WHERE "id" = ${after}::uuid AND "environment" = ${environment} AND "baseCnpj" = ${baseCnpj} AND "pa" = ${pa}`;
      if (cursor.length === 0) throw new JobRejection(404, "CURSOR_NOT_FOUND");
    }
    // Keyset por (createdAt, id), comparado no banco para não perder os microssegundos; nunca OFFSET. O prefixo `r.` no
    // ORDER BY é necessário: sem ele, a ordem seria a do alias de saída (texto).
    const next = after === undefined ? Prisma.empty : Prisma.sql`AND (r."createdAt", r."id") < (
        SELECT c."createdAt", c."id" FROM "ReconciliationRun" c WHERE c."id" = ${after}::uuid)`;
    const rows = await prisma.$queryRaw<RunSummaryRow[]>`
      SELECT r."id"::text AS "id", r."evidenceKind",
        to_char(r."corte" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "corte",
        to_char(r."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
        r."findingCount", r."contagens"
      FROM "ReconciliationRun" r
      WHERE r."environment" = ${environment} AND r."baseCnpj" = ${baseCnpj} AND r."pa" = ${pa} ${next}
      ORDER BY r."createdAt" DESC, r."id" DESC LIMIT ${limit + 1}::int`;
    const items = rows.slice(0, limit);
    return { items, nextAfterId: rows.length > limit ? items[items.length - 1].id : null };
  }));

  server.get<{ Params: { id: string }; Querystring: Scope }>(`${base}/:id`, {
    errorHandler: jobErrorHandler,
    preValidation: strictQuery(scopeQuery),
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request) => findRun(request.params.id, request.query)));

  server.get<{ Params: { id: string }; Querystring: FindingsQuery }>(`${base}/:id/findings`, {
    errorHandler: jobErrorHandler,
    preValidation: strictQuery(findingsQuery),
    schema: { params: idParams, querystring: findingsQuery },
  }, guarded(async (request) => {
    const { afterOrdinal, limit, status } = request.query;
    const run = await findRun(request.params.id, request.query);
    const onlyStatus = status === undefined ? Prisma.empty : Prisma.sql`AND "status" = ${status}`;
    // Keyset por (runId, ordinal), coberto pelo índice único; nunca OFFSET.
    const rows = await prisma.$queryRaw<FindingRow[]>`
      SELECT "id"::text AS "id", "ordinal", "pa", "natureza", "modelo", "origem", "chave", "metrica", "status", "motivo", "ladoObservado",
        "rfb"::text AS "rfb", "sap"::text AS "sap", "delta"::text AS "delta", "efeitoPonte"::text AS "efeitoPonte",
        "composicao"
      FROM "ReconciliationFinding"
      WHERE "runId" = ${run.id}::uuid AND "ordinal" > ${afterOrdinal}::int ${onlyStatus}
      ORDER BY "ordinal" LIMIT ${limit + 1}::int`;
    const page = rows.slice(0, limit);
    const result = { items: page, nextAfterOrdinal: rows.length > limit ? page[page.length - 1].ordinal : null };
    if (status === undefined) return result;
    // Segunda consulta sem transação: os resultados de um run são gravados de uma vez e não mudam.
    const [summary] = await prisma.$queryRaw<StatusSummary[]>`
      SELECT count(*)::int AS "grupos", sum("rfb")::text AS "rfb", sum("sap")::text AS "sap",
        sum("efeitoPonte")::text AS "efeitoPonte"
      FROM "ReconciliationFinding" WHERE "runId" = ${run.id}::uuid ${onlyStatus}`;
    return { ...result, resumo: { status, ...summary } };
  }));

  // Detalhe por id público: uma query por PK com JOIN no run para filtrar o escopo; devolve só o resumo mínimo do run
  // (sem manifestSha256, inputSha256 nem runKeySha256). Run de dados gravados traz também os ponteiros resolvidos.
  server.get<{ Params: { id: string }; Querystring: Scope }>("/internal/v1/reconciliation-findings/:id", {
    errorHandler: jobErrorHandler,
    preValidation: strictQuery(scopeQuery),
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request) => {
    const { environment, baseCnpj } = request.query;
    const rows = await prisma.$queryRaw<FindingDetailRow[]>`
      SELECT f."id"::text AS "id", f."ordinal", f."pa", f."natureza", f."modelo", f."origem", f."chave", f."metrica",
        f."status", f."motivo", f."ladoObservado", f."rfb"::text AS "rfb", f."sap"::text AS "sap",
        f."delta"::text AS "delta", f."efeitoPonte"::text AS "efeitoPonte", f."composicao",
        r."id"::text AS "runId", r."resultHash", r."evidenceKind", r."coverageOrigin", r."rfbItems", r."sapItems",
        to_char(r."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "runCreatedAt"
      FROM "ReconciliationFinding" f
      JOIN "ReconciliationRun" r ON r."id" = f."runId"
      WHERE f."id" = ${request.params.id}::uuid AND r."environment" = ${environment} AND r."baseCnpj" = ${baseCnpj}`;
    if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
    const { runId, resultHash, evidenceKind, coverageOrigin, rfbItems, sapItems, runCreatedAt, ...finding } = rows[0];
    return {
      ...finding, runId,
      run: { resultHash, evidenceKind, coverageOrigin, rfbItems, sapItems, createdAt: runCreatedAt },
      ...(evidenceKind === PERSISTED_KIND ? { ponteiros: await pointers(finding, request.query) } : {}),
    };
  }));
}
