import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { canonicalJson, sha256Hex } from "./canonical.js";
import { SAP_IMPORT_LOCK } from "./coverage.js";
import { correlationOf, JobRejection, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { NFE_LAYOUT, SAP_DRAFT_LOCK } from "./sapDrafts.js";

/**
 * Promoção do rascunho SAP (SPEC 03B, ADR 010). A API Python é dona da política de confirmação (modo, controles,
 * abrangência, mensagens); este serviço é dono da transação: locks (727006 identidade do rascunho, depois 727003
 * escopo + layout e escopo inteiro), idempotência por sha256 da Idempotency-Key, versão nova do SapImport ligada à
 * anterior, abrangência e cópia das linhas APTA em SapFact, tudo atômico. Nada aqui altera rascunho, linha ou lote
 * existente; o lote legado (sem rascunho) nunca aparece nestas rotas. Toda recusa de negócio é 409 com código
 * próprio; a API Python traduz o código para o status e a mensagem públicos.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const MAX_ROWS = 100_000;
const MAX_PAGE = 500;
const MAX_TOTALS = 2_400;
const MAX_COMPETENCIAS = 24;
export const PROMOTION_MODES = ["SUBSTITUI", "COMPLEMENTA"] as const;
export const BRANCHES = ["TODAS", "PARCIAIS"] as const;

const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const correlationId = { type: "string", pattern: "^[A-Za-z0-9._:-]{1,64}$" } as const;
const layoutVersion = { type: "string", pattern: "^[A-Za-z0-9._-]{1,32}$" } as const;
const pa = { type: "string", pattern: "^20[2-9][0-9]-(0[1-9]|1[0-2])$" } as const;
const metric = { type: "string", pattern: "^[A-Z_]{1,32}$" } as const;

const totalItem = {
  type: "object", additionalProperties: false, required: ["pa", "metric", "amount", "rows"],
  properties: {
    pa, metric,
    amount: { type: "string", pattern: "^\\d{1,16}\\.\\d{2}$" },
    rows: { type: "integer", minimum: 1, maximum: MAX_ROWS },
  },
} as const;

export const promoteBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "baseCnpj", "idempotencyKey", "stagingSha256", "baseVersion", "mode", "controls", "coverage"],
  properties: {
    environment, baseCnpj,
    // A chave chega só para virar hash: nunca é gravada, devolvida ou registrada em log.
    idempotencyKey: { type: "string", pattern: "^[!-~]{1,128}$" },
    stagingSha256: sha256,
    baseVersion: { type: ["integer", "null"], minimum: 1, maximum: 2_147_483_647 },
    mode: { type: "string", enum: PROMOTION_MODES },
    controls: {
      type: "object", additionalProperties: false, required: ["rows", "totals"],
      properties: {
        rows: { type: "integer", minimum: 1, maximum: MAX_ROWS },
        totals: { type: "array", minItems: 1, maxItems: MAX_TOTALS, items: totalItem },
      },
    },
    coverage: {
      type: "object", additionalProperties: false, required: ["competencias", "branches"],
      properties: {
        competencias: { type: "array", minItems: 1, maxItems: MAX_COMPETENCIAS, uniqueItems: true, items: pa },
        branches: { type: "string", enum: BRANCHES },
      },
    },
    correlationId,
  },
} as const;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"], properties: { environment, baseCnpj },
} as const;
const listQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj", "layoutVersion"],
  properties: {
    environment, baseCnpj, layoutVersion, pa,
    afterVersion: { type: "integer", minimum: 0, maximum: 2_147_483_647, default: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
  },
} as const;
const factsQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"],
  properties: {
    environment, baseCnpj,
    afterOrdinal: { type: "integer", minimum: 0, maximum: MAX_ROWS, default: 0 },
    limit: { type: "integer", minimum: 1, maximum: MAX_PAGE, default: 100 },
  },
} as const;

interface Scope { environment: string; baseCnpj: string }
interface TotalIn { pa: string; metric: string; amount: string; rows: number }
export interface PromoteIn extends Scope {
  idempotencyKey: string; stagingSha256: string; baseVersion: number | null; mode: (typeof PROMOTION_MODES)[number];
  controls: { rows: number; totals: TotalIn[] };
  coverage: { competencias: string[]; branches: (typeof BRANCHES)[number] };
  correlationId?: string;
}
interface ListQuery extends Scope { layoutVersion: string; pa?: string; afterVersion: number; limit: number }
interface FactsQuery extends Scope { afterOrdinal: number; limit: number }

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const totalKey = (total: { pa: string; metric: string }) => `${total.pa}|${total.metric}`;
const sortTotals = (totals: TotalIn[]) => [...totals].sort((a, b) => byText(totalKey(a), totalKey(b)));

/** Coerência que o JSON Schema não expressa: um total por competência/métrica. Violação = 400 INVALID. */
export function coherentPromotion(body: PromoteIn): boolean {
  const keys = body.controls.totals.map(totalKey);
  return new Set(keys).size === keys.length;
}

/** Pedido canônico: mesmo rascunho, staging, base, modo, controles e abrangência = mesmo hash (ordem irrelevante). */
export function promotionRequestHash(draftId: string, body: PromoteIn): string {
  return sha256Hex(canonicalJson({
    draftId, stagingSha256: body.stagingSha256, baseVersion: body.baseVersion, mode: body.mode,
    controls: { rows: body.controls.rows, totals: sortTotals(body.controls.totals) },
    coverage: { competencias: [...body.coverage.competencias].sort(byText), branches: body.coverage.branches },
  }));
}

/** Controles declarados = linhas aptas e totais do rascunho (conjunto exato, valor com duas casas). */
export function controlsMatch(
  controls: PromoteIn["controls"], acceptedCount: number | null, draftTotals: unknown,
): boolean {
  if (acceptedCount === null || controls.rows !== acceptedCount || !Array.isArray(draftTotals)) return false;
  const stored = new Map<string, { amount: string; rows: number }>();
  for (const total of draftTotals as TotalIn[]) {
    stored.set(totalKey(total), { amount: new Prisma.Decimal(total.amount).toFixed(2), rows: total.rows });
  }
  if (stored.size !== controls.totals.length) return false;
  return controls.totals.every((total) => {
    const match = stored.get(totalKey(total));
    return match !== undefined && match.rows === total.rows
      && match.amount === new Prisma.Decimal(total.amount).toFixed(2);
  });
}

async function coherent(request: FastifyRequest, reply: FastifyReply) {
  if (!coherentPromotion(request.body as PromoteIn)) return sendError(request, reply, 400, "INVALID");
}

const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
  async (request: R, reply: FastifyReply) => {
    try {
      return await work(request, reply);
    } catch (error) {
      if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
      throw error;
    }
  };

// Saída sem rawRef, opções, hash da chave ou do pedido: só o que identifica e audita o lote.
const lotSelect = {
  id: true, environment: true, baseCnpj: true, layoutVersion: true, version: true, sha256: true, rawBytes: true,
  draftId: true, previousId: true, optionsSha256: true, stagingSha256: true, mode: true, promotedAt: true,
  factCount: true, repeatedKeys: true, controls: true,
  coverage: { select: { competencias: true, branches: true, verified: true } },
} as const;
type LotRow = Prisma.SapImportGetPayload<{ select: typeof lotSelect }>;

function presentLot(lot: LotRow) {
  const { coverage, promotedAt, ...rest } = lot;
  return {
    ...rest,
    promotedAt: promotedAt === null ? null : promotedAt.toISOString(),
    coverage: coverage === null ? null : {
      competencias: [...coverage.competencias].sort(byText), branches: coverage.branches, verified: coverage.verified,
    },
  };
}

const factSelect = {
  ordinal: true, sheet: true, line: true, cnpjBase: true, pa: true, documentKey: true, metric: true, amount: true,
  // SPEC 03C F4: atributos da nota ficam só na linha de origem (append-only); nulos fora do sap-nfe-1.
  row: { select: { empresaCodigo: true, operacao: true, cfop: true, numeroNf: true, valorTotal: true } },
} as const;

interface ChainLot { id: string; version: number; mode: string; competencias: string[] }

/** Cadeia efetiva de uma competência: lotes que a cobrem, do mais novo ao primeiro SUBSTITUI (inclusive). */
export function effectiveChain(lots: ChainLot[], period: string): ChainLot[] {
  const chain: ChainLot[] = [];
  for (const lot of [...lots].sort((a, b) => b.version - a.version)) {
    if (!lot.competencias.includes(period)) continue;
    chain.push(lot);
    if (lot.mode === "SUBSTITUI") break;
  }
  return chain;
}

export function registerSapLotRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const draftsBase = "/internal/v1/sap-drafts";
  const base = "/internal/v1/sap-lots";

  const findLot = async (id: string, scope: Scope) => {
    const lot = await prisma.sapImport.findFirst({
      where: { id, environment: scope.environment, baseCnpj: scope.baseCnpj, draftId: { not: null } }, select: lotSelect,
    });
    if (lot === null) throw new JobRejection(404, "NOT_FOUND");
    return lot;
  };

  // ---- Confirmação: rascunho VALIDADO -> nova versão do SapImport com abrangência e fatos, atômica. ----
  server.post<{ Params: { id: string }; Body: PromoteIn }>(`${draftsBase}/:id/promote`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(promoteBody),
    preHandler: coherent,
    schema: { params: idParams, body: promoteBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    correlationOf(request);
    const draft = await prisma.sapImportDraft.findFirst({
      where: { id: request.params.id, environment: body.environment, baseCnpj: body.baseCnpj },
      select: { id: true, layoutVersion: true, rawSha256: true, optionsSha256: true },
    });
    if (draft === null) throw new JobRejection(404, "NOT_FOUND");
    const keySha256 = sha256Hex(body.idempotencyKey);
    const requestSha256 = promotionRequestHash(draft.id, body);
    const scope = { environment: body.environment, baseCnpj: body.baseCnpj, layoutVersion: draft.layoutVersion };

    const outcome = await prisma.$transaction(async (tx) => {
      // Mesma ordem em toda promoção: identidade do rascunho (727006), escopo + layout (727003, o mesmo do lote
      // legado) e escopo inteiro (727003, lido em modo compartilhado pela evidência de cobertura).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAP_DRAFT_LOCK}::int, hashtext(${[
        body.environment, body.baseCnpj, draft.layoutVersion, draft.rawSha256, draft.optionsSha256].join("|")}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAP_IMPORT_LOCK}::int4, hashtext(${
        `${body.environment}|${body.baseCnpj}|${draft.layoutVersion}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAP_IMPORT_LOCK}::int4, hashtext(${
        `${body.environment}|${body.baseCnpj}`}))`;

      const byKey = await tx.sapImport.findFirst({
        where: { environment: body.environment, baseCnpj: body.baseCnpj, keySha256 }, select: { id: true, requestSha256: true },
      });
      if (byKey !== null) {
        if (byKey.requestSha256 !== requestSha256) throw new JobRejection(409, "IDEMPOTENCY_CONFLICT");
        return { id: byKey.id, created: false };
      }
      const byDraft = await tx.sapImport.findFirst({
        where: { draftId: draft.id }, select: { id: true, requestSha256: true },
      });
      if (byDraft !== null) {
        if (byDraft.requestSha256 !== requestSha256) throw new JobRejection(409, "DRAFT_ALREADY_PROMOTED");
        return { id: byDraft.id, created: false };
      }

      const current = await tx.sapImportDraft.findUniqueOrThrow({
        where: { id: draft.id },
        select: {
          state: true, stagingSha256: true, acceptedCount: true, totals: true, rawRef: true, rawBytes: true, options: true,
        },
      });
      if (current.state !== "VALIDADO") throw new JobRejection(409, "DRAFT_NOT_VALIDATED");
      if (current.stagingSha256 !== body.stagingSha256) throw new JobRejection(409, "PREVIEW_STALE");
      if (!controlsMatch(body.controls, current.acceptedCount, current.totals)) {
        throw new JobRejection(409, "CONTROLS_MISMATCH");
      }
      if (draft.layoutVersion === NFE_LAYOUT) {
        // SPEC 03C F4: o código copiado no envio ainda precisa ser o da raiz. FOR SHARE segura uma troca simultânea até
        // o commit (ou espera a que já começou), então o lote nunca nasce com código que já não valia.
        const [registered] = await tx.$queryRaw<{ code: string }[]>`
          SELECT "code" FROM "SapCompanyCode" WHERE "baseCnpj" = ${body.baseCnpj} FOR SHARE`;
        const { codigoEmpresa } = current.options as { codigoEmpresa?: string };
        if (registered === undefined || registered.code !== codigoEmpresa) throw new JobRejection(409, "COMPANY_CODE_CHANGED");
      }
      const declared = new Set(body.coverage.competencias);
      if (!body.controls.totals.every((total) => declared.has(total.pa))) throw new JobRejection(409, "COVERAGE_MISMATCH");

      // Mesmo bruto já registrado no escopo + layout (outro mapeamento ou lote legado): conservador, não promove.
      const sameRaw = await tx.sapImport.findFirst({ where: { ...scope, sha256: draft.rawSha256 }, select: { id: true } });
      if (sameRaw !== null) throw new JobRejection(409, "RAW_ALREADY_PROMOTED");

      const latest = await tx.sapImport.findFirst({
        where: scope, orderBy: { version: "desc" }, select: { id: true, version: true },
      });
      if ((latest?.version ?? null) !== body.baseVersion) throw new JobRejection(409, "BASE_STALE");

      if (body.mode === "COMPLEMENTA") {
        const lots = await tx.sapImport.findMany({
          where: { ...scope, draftId: { not: null }, coverage: { competencias: { hasSome: body.coverage.competencias } } },
          select: { id: true, version: true, mode: true, coverage: { select: { competencias: true } } },
        });
        const chainLots = lots.map((lot) => ({
          id: lot.id, version: lot.version, mode: lot.mode!, competencias: lot.coverage!.competencias,
        }));
        const pairs = body.coverage.competencias.map((period) => ({ period, chain: effectiveChain(chainLots, period) }));
        if (pairs.some((pair) => pair.chain.length === 0)) throw new JobRejection(409, "COMPLEMENT_WITHOUT_BASE");
        const ids = pairs.flatMap((pair) => pair.chain.map((lot) => lot.id));
        const periods = pairs.flatMap((pair) => pair.chain.map(() => pair.period));
        const [{ overlap }] = await tx.$queryRaw<{ overlap: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM "SapImportRow" r
            JOIN unnest(${ids}::uuid[], ${periods}::text[]) AS c("importId", "pa") ON r."pa" = c."pa"::char(7)
            JOIN "SapFact" f ON f."importId" = c."importId" AND f."pa" = r."pa" AND f."metric" = r."metric"
              AND f."documentKey" = r."documentKey"
            WHERE r."draftId" = ${draft.id}::uuid AND r."status" = 'APTA'
          ) AS "overlap"`;
        if (overlap) throw new JobRejection(409, "COMPLEMENT_OVERLAP");
      }

      const [{ repeated }] = await tx.$queryRaw<{ repeated: number }[]>`
        SELECT count(*)::int AS "repeated" FROM (
          SELECT 1 FROM "SapImportRow" WHERE "draftId" = ${draft.id}::uuid AND "status" = 'APTA'
          GROUP BY "documentKey", "pa", "metric" HAVING count(*) > 1) AS k`;
      const id = randomUUID();
      const controls = { rows: body.controls.rows, totals: sortTotals(body.controls.totals) };
      // promotedAt: relógio do banco, 1 ms à frente do corte de qualquer evidência já servida (lock compartilhado).
      await tx.$executeRaw`
        INSERT INTO "SapImport" ("id", "environment", "baseCnpj", "layoutVersion", "sha256", "version", "rawRef",
          "rawBytes", "capturedAt", "draftId", "previousId", "optionsSha256", "stagingSha256", "keySha256",
          "requestSha256", "mode", "promotedAt", "factCount", "repeatedKeys", "controls")
        VALUES (${id}::uuid, ${body.environment}, ${body.baseCnpj}, ${draft.layoutVersion}, ${draft.rawSha256},
          ${(latest?.version ?? 0) + 1}::int, ${current.rawRef}, ${current.rawBytes}::int, now(), ${draft.id}::uuid,
          ${latest?.id ?? null}::uuid, ${draft.optionsSha256}, ${current.stagingSha256}, ${keySha256}, ${requestSha256},
          ${body.mode}, date_trunc('milliseconds', clock_timestamp()) + interval '1 millisecond',
          ${current.acceptedCount}::int, ${repeated}::int, ${JSON.stringify(controls)}::jsonb)`;
      await tx.$executeRaw`
        INSERT INTO "SapCoverage" ("importId", "competencias", "branches")
        VALUES (${id}::uuid, ${[...body.coverage.competencias].sort(byText)}::char(7)[], ${body.coverage.branches})`;
      await tx.$executeRaw`
        INSERT INTO "SapFact" ("id", "importId", "rowId", "ordinal", "sheet", "line", "cnpjBase", "pa", "documentKey",
          "metric", "amount")
        SELECT gen_random_uuid(), ${id}::uuid, r."id", r."ordinal", r."sheet", r."line", r."cnpjBase", r."pa",
          r."documentKey", r."metric", r."amount"
        FROM "SapImportRow" r WHERE r."draftId" = ${draft.id}::uuid AND r."status" = 'APTA' ORDER BY r."ordinal"`;
      return { id, created: true };
    }, TX_OPTIONS);
    const lot = await findLot(outcome.id, body);
    return reply.code(outcome.created ? 201 : 200).send({ ...presentLot(lot), created: outcome.created });
  }));

  // ---- Leitura: só lotes promovidos (draftId); o legado da 01A continua em /sap-imports. ----
  server.get<{ Querystring: ListQuery }>(base, {
    errorHandler: jobErrorHandler,
    schema: { querystring: listQuery },
  }, guarded(async (request) => {
    const { environment: env, baseCnpj: cnpj, layoutVersion: layout, pa: period, afterVersion, limit } = request.query;
    const scope = { environment: env, baseCnpj: cnpj, layoutVersion: layout };
    const rows = await prisma.sapImport.findMany({
      where: {
        ...scope, draftId: { not: null }, version: { gt: afterVersion },
        ...(period === undefined ? {} : { coverage: { competencias: { has: period } } }),
      },
      orderBy: { version: "asc" }, take: limit + 1, select: lotSelect,
    });
    // Versão atual do escopo + layout (inclui lote legado): é a baseVersion esperada na próxima confirmação.
    const latest = await prisma.sapImport.findFirst({ where: scope, orderBy: { version: "desc" }, select: { version: true } });
    const page = rows.slice(0, limit);
    return {
      items: page.map(presentLot), currentVersion: latest?.version ?? null,
      nextAfterVersion: rows.length > limit ? page[page.length - 1].version : null,
    };
  }));

  server.get<{ Params: { id: string }; Querystring: Scope }>(`${base}/:id`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request) => presentLot(await findLot(request.params.id, request.query))));

  server.get<{ Params: { id: string }; Querystring: FactsQuery }>(`${base}/:id/facts`, {
    errorHandler: jobErrorHandler,
    schema: { params: idParams, querystring: factsQuery },
  }, guarded(async (request) => {
    const { afterOrdinal, limit } = request.query;
    const lot = await findLot(request.params.id, request.query);
    const facts = await prisma.sapFact.findMany({
      where: { importId: lot.id, ordinal: { gt: afterOrdinal } }, select: factSelect, orderBy: { ordinal: "asc" },
      take: limit + 1,
    });
    const page = facts.slice(0, limit);
    return {
      items: page.map(({ row, ...fact }) => ({
        ...fact, amount: fact.amount.toFixed(2), ...row, valorTotal: row.valorTotal?.toFixed(2) ?? null,
      })),
      nextAfter: facts.length > limit ? page[page.length - 1].ordinal : null,
    };
  }));
}
