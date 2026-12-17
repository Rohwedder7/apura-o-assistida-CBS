import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { canonicalJson, sha256Hex } from "./canonical.js";

/**
 * SPEC 02C (ADR 008) · fatos RFB versionados e declaração de cobertura append-only.
 *
 * - Fato = (ambiente, base, feed, chave, PA, métrica). Cada promoção grava uma versão nova por fato, com
 *   knownAt = relógio do banco (nunca do cliente) e originAt = atualizadoEm/geradoEm declarado no arquivo.
 * - A declaração de cobertura vigente é fechada (validTo) e substituída na mesma transação do lote.
 * - A seleção da versão visível (maior originAt entre knownAt <= corte) é do classificador Python; aqui só a evidência
 *   bruta, determinística por corte.
 * - SPEC 03B (ADR 010): a evidência inclui os lotes SAP promovidos que cobrem o PA no corte (promotedAt <= corte),
 *   com abrangência declarada e contagem/soma dos fatos do PA/métrica. Lote legado (01A, sem fatos) não entra.
 */

// Mesmo lock do lote (batches.ts): promoção e leitura de evidência do mesmo escopo se serializam.
export const SOURCE_BATCH_LOCK = 727002;
// Lote SAP (batches.ts: escopo + layout; sapLots.ts: também o escopo inteiro, lido em modo compartilhado aqui).
export const SAP_IMPORT_LOCK = 727003;
export const ORIGIN_TOLERANCE_MS = 300_000;
export const MAX_EVIDENCE = 2000;
export const INSERT_CHUNK = 1000;

// SPEC 02D (ADR 013): superconjunto oficial; os nomes da 02C continuam no início de cada lista.
export const METRICS = {
  DEBITOS: [
    "DEBITO_APURADO", "DEBITO_SALDO", "DEBITO_EXTINTO", "DEBITO_EXCEDENTE", "DEBITO_INEXIGIVEL", "DEBITO_SUSPENSO",
    "DEBITO_PGTO_ANTECIPADO",
  ],
  CREDITOS: [
    "CREDITO_APURADO", "CREDITO_A_APROPRIAR", "CREDITO_APROPRIADO", "CREDITO_UTILIZADO", "CREDITO_SALDO",
    "CREDITO_EXCEDENTE", "CREDITO_INAPROPRIAVEL", "CREDITO_SUSPENSO", "CREDITO_PRESCRITO", "CREDITO_INUTILIZAVEL",
    "CREDITO_RESTABELECIDO", "CREDITO_PEDIDO_RESSARCIMENTO",
  ],
  PAGAMENTOS: ["PAGAMENTO_PRINCIPAL", "PAGAMENTO_MULTA", "PAGAMENTO_JUROS", "PAGAMENTO_TOTAL"],
  RECOLHIMENTOS: ["RECOLHIMENTO_PRINCIPAL", "RECOLHIMENTO_MULTA", "RECOLHIMENTO_JUROS", "RECOLHIMENTO_TOTAL"],
} as const;
export type Feed = keyof typeof METRICS;
const FEEDS = Object.keys(METRICS) as Feed[];
const ALL_METRICS = FEEDS.flatMap((feed) => [...METRICS[feed]]);
const FEED_OF = new Map<string, Feed>(FEEDS.flatMap((feed) => METRICS[feed].map((metric) => [metric, feed] as const)));

const environment = { type: "string", enum: ["demo", "homologacao", "producao"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
export const pa = { type: "string", pattern: "^20[2-9][0-9]-(0[1-9]|1[0-2])$" } as const;
export const metric = { type: "string", enum: ALL_METRICS } as const;
const ATTRIBUTE_KEYS = [
  "emissao", "registro", "dataArrecadacao", "vencimento", "chaveDFE", "niAdquirente", "niContribuinte", "niFornecedor",
] as const;
// SPEC 02G: união da tabela 5.1 anterior com a das páginas 1.5 (11/12/2026), igual ao CHECK da migration
// 202612190001 e a cbs/batches.py. O arquivo novo é validado só pelo schema vigente no FastAPI; a união preserva o histórico.
const ORIGENS = [0, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 50, 51, 52, 53, 54, 55, 56];
const DOCUMENTOS = [55, 57, 62, 63, 64, 65, 66, 67, 83, 91, 92, 93, 94, 97, 98];
const attributeValue = { type: "string", minLength: 1, maxLength: 100 } as const;
export const factItemProperties = {
  pa, metric,
  originAt: { type: "string", format: "date-time" },
  originSource: { type: "string", enum: ["ATUALIZADO_EM", "GERADO_EM"] },
  // SPEC 02D (ADR 013): forma oficial, opcional (lote antigo continua aceito sem estes campos).
  origem: { type: "integer", enum: ORIGENS },
  documento: { type: "integer", enum: DOCUMENTOS },
  documentKey: { type: "string", minLength: 1, maxLength: 100 },
  tipo: { type: "integer", enum: [1, 2] },
  numeroDarf: { type: "string", pattern: "^[0-9]{17}$" },
  sequencial: { type: "integer", minimum: 1, maximum: 99_999_999 },
  perspective: { type: "string", enum: ["CONTRIBUINTE", "ADQUIRENTE"] },
  sourcePointer: { type: "string", maxLength: 160, pattern: "^(/[A-Za-z0-9_-]{1,64}){1,16}$" },
  valueSource: { type: "string", enum: ["INFORMADO", "OMITIDO_ZERO"] },
  attributes: {
    type: "object", additionalProperties: false,
    properties: Object.fromEntries(ATTRIBUTE_KEYS.map((key) => [key, attributeValue])),
  },
} as const;

export const STATES = ["COMPLETA", "PARCIAL", "INDETERMINADA"] as const;
export const coverageSchema = {
  type: "object", additionalProperties: false,
  required: ["state", "reasons", "rulesVersion", "baselineRef", "reviewer", "basedOnSeq"],
  properties: {
    state: { type: "string", enum: STATES },
    reasons: {
      type: "array", minItems: 1, maxItems: 8, uniqueItems: true,
      items: { type: "string", pattern: "^[A-Z0-9_]{1,64}$" },
    },
    rulesVersion: { type: "string", pattern: "^[A-Za-z0-9._-]{1,32}$" },
    baselineRef: { type: ["string", "null"], pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$" },
    reviewer: { type: ["string", "null"], pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" },
    basedOnSeq: { type: ["integer", "null"], minimum: 1, maximum: 2_147_483_647 },
  },
} as const;

export interface CoverageIn {
  state: (typeof STATES)[number]; reasons: string[]; rulesVersion: string;
  baselineRef: string | null; reviewer: string | null; basedOnSeq: number | null;
}
interface OfficialIn {
  origem?: number; documento?: number; documentKey?: string; tipo?: number; numeroDarf?: string; sequencial?: number;
  perspective?: string; sourcePointer?: string; valueSource?: string; attributes?: Record<string, string>;
}
export interface FactItemIn extends OfficialIn {
  ordinal: number; key: string; amount: string | null;
  pa?: string; metric?: string; originAt?: string; originSource?: string;
}
interface Official {
  origem: number | null; documento: number | null; documentKey: string | null; tipo: number | null;
  numeroDarf: string | null; sequencial: number | null; perspective: string | null; sourcePointer: string | null;
  valueSource: string | null; attributes: Record<string, string> | null;
}
interface Fact extends Official {
  ordinal: number; itemKey: string; amount: string; pa: string; metric: string; originAt: Date; originSource: string;
}
interface Prepared { knownAt: Date; openId: string | null; nextSeq: number }

export class Rejection {
  constructor(readonly status: number, readonly code: string) {}
}

const FACT_FIELDS = ["pa", "metric", "originAt", "originSource"] as const;
const DOCUMENT_FIELDS = ["origem", "documento", "documentKey"] as const;
const FINANCIAL_FIELDS = ["tipo", "numeroDarf", "sequencial", "perspective"] as const;
const OFFICIAL_COMMON = ["sourcePointer", "valueSource", "attributes"] as const;
const OFFICIAL_FIELDS = [...DOCUMENT_FIELDS, ...FINANCIAL_FIELDS, ...OFFICIAL_COMMON] as const;
const PERSPECTIVE: Record<string, string> = { PAGAMENTOS: "CONTRIBUINTE", RECOLHIMENTOS: "ADQUIRENTE" };

/**
 * SPEC 02D (D8): forma oficial tudo-ou-nada e itemKey igual ao composto of1. Nada presente = fato sint-2 (nulos).
 * Lança Rejection(400, INVALID) para forma mista, incompleta ou incoerente com o feed.
 */
function officialOf(feed: string, item: FactItemIn): Official {
  const has = (field: keyof OfficialIn) => item[field] !== undefined;
  const none: Official = {
    origem: null, documento: null, documentKey: null, tipo: null, numeroDarf: null, sequencial: null,
    perspective: null, sourcePointer: null, valueSource: null, attributes: null,
  };
  if (!OFFICIAL_FIELDS.some(has)) return none;
  const invalid = () => new Rejection(400, "INVALID");
  if (!OFFICIAL_COMMON.every(has)) throw invalid();
  const common = { sourcePointer: item.sourcePointer!, valueSource: item.valueSource!, attributes: item.attributes! };
  if (DOCUMENT_FIELDS.every(has) && !FINANCIAL_FIELDS.some(has)) {
    if (feed !== "DEBITOS" && feed !== "CREDITOS") throw invalid();
    if (item.originSource !== "ATUALIZADO_EM") throw invalid();
    if (item.key !== `of1:${item.origem}:${item.documento}:${item.documentKey}`) throw invalid();
    if (item.valueSource === "OMITIDO_ZERO" && Number(item.amount) !== 0) throw invalid();
    return { ...none, ...common, origem: item.origem!, documento: item.documento!, documentKey: item.documentKey! };
  }
  if (FINANCIAL_FIELDS.every(has) && !DOCUMENT_FIELDS.some(has)) {
    if (PERSPECTIVE[feed] !== item.perspective || (feed === "RECOLHIMENTOS" && item.tipo !== 1)) throw invalid();
    if (item.valueSource !== "INFORMADO" || item.originSource !== "GERADO_EM") throw invalid();
    if (item.key !== `of1:${item.tipo}:${item.numeroDarf}:${item.sequencial}`) throw invalid();
    return {
      ...none, ...common, tipo: item.tipo!, numeroDarf: item.numeroDarf!, sequencial: item.sequencial!,
      perspective: item.perspective!,
    };
  }
  throw invalid();
}

const identityOf = (fact: { itemKey: string; pa: string; metric: string }) => `${fact.itemKey}\u0000${fact.pa}\u0000${fact.metric}`;

/**
 * Regras do lote que o JSON Schema não expressa, conferidas antes de abrir transação.
 * Devolve os fatos (vazio para lote legado ou arquivo vazio) ou lança Rejection.
 */
export function factsOf(origin: string, items: FactItemIn[], coverage: CoverageIn | undefined): Fact[] {
  const kinds = items.map((item) => FACT_FIELDS.filter((field) => item[field] !== undefined).length);
  // Campos oficiais só acompanham fatos.
  if (items.some((item, index) => kinds[index] === 0 && OFFICIAL_FIELDS.some((field) => item[field] !== undefined))) {
    throw new Rejection(400, "INVALID");
  }
  // Campos de fato: todos ou nenhum por item; lote homogêneo.
  if (kinds.some((count) => count !== 0 && count !== FACT_FIELDS.length)) throw new Rejection(400, "INVALID");
  const facts = kinds.filter((count) => count > 0).length;
  if (facts !== 0 && facts !== items.length) throw new Rejection(400, "INVALID");
  if (facts > 0 && !coverage) throw new Rejection(400, "INVALID");
  // Declaração só acompanha fatos (ou arquivo vazio): lote legado com itens nunca recebe cobertura.
  if (coverage && items.length > 0 && facts === 0) throw new Rejection(400, "INVALID");
  if (coverage?.state === "COMPLETA" && (coverage.baselineRef === null || coverage.reviewer === null)) {
    throw new Rejection(400, "INVALID");
  }
  if (facts === 0) return [];
  const feed = origin.replace(/^RFB_/, "");
  const seen = new Set<string>();
  let duplicated = false;
  const result = items.map((item) => {
    const { ordinal, key, amount, pa: period, metric: name, originAt, originSource } = item;
    if (amount === null || FEED_OF.get(name!) !== feed) throw new Rejection(400, "INVALID");
    const fact: Fact = {
      ordinal, itemKey: key, amount, pa: period!, metric: name!, originAt: new Date(originAt!), originSource: originSource!,
      ...officialOf(feed, item),
    };
    if (seen.has(identityOf(fact))) duplicated = true;
    seen.add(identityOf(fact));
    return fact;
  });
  if (duplicated) throw new Rejection(409, "DUPLICATE_FACT_KEY");
  return result;
}

function normalizedAmount(amount: string): string {
  const fixed = new Prisma.Decimal(amount).toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
}

/** sha256 do JSON canônico {amount, feed, itemKey, metric, pa}: mesmo conteúdo material = mesmo hash. */
export function contentHash(feed: string, fact: { itemKey: string; amount: string; pa: string; metric: string }): string {
  return sha256Hex(canonicalJson({
    amount: normalizedAmount(fact.amount), feed, itemKey: fact.itemKey, metric: fact.metric, pa: fact.pa,
  }));
}

interface CoverageScope { environment: string; baseCnpj: string; origin: string }

const feedOf = (scope: CoverageScope) => scope.origin.replace(/^RFB_/, "") as Feed;

/** Relógio do banco (ms) e pré-condições da escrita de fatos; chamado sob o advisory lock do escopo. */
export async function prepareFactWrite(
  tx: Prisma.TransactionClient, scope: CoverageScope, facts: Fact[], coverage: CoverageIn,
): Promise<Prepared> {
  const feed = feedOf(scope);
  const [{ knownAt }] = await tx.$queryRaw<{ knownAt: Date }[]>`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS "knownAt"`;
  const [{ last }] = await tx.$queryRaw<{ last: Date | null }[]>`
    SELECT GREATEST(
      (SELECT max("knownAt") FROM "RfbFactVersion" WHERE "environment" = ${scope.environment}
         AND "baseCnpj" = ${scope.baseCnpj} AND "feed" = ${feed}::"Feed"),
      (SELECT max(GREATEST("validFrom", COALESCE("validTo", "validFrom"))) FROM "FeedCoverage"
         WHERE "environment" = ${scope.environment} AND "baseCnpj" = ${scope.baseCnpj} AND "side" = 'RFB'
         AND "feed" = ${feed}::"Feed"),
      (SELECT max("capturedAt") FROM "SourceBatch" WHERE "environment" = ${scope.environment}
         AND "baseCnpj" = ${scope.baseCnpj} AND "origin" = ${scope.origin})) AS "last"`;
  // Relógio que volta tornaria o corte ambíguo (versão nova "antes" da anterior): falha sem gravar.
  if (last !== null && last.getTime() > knownAt.getTime()) throw new Rejection(409, "CLOCK_REGRESSION");
  if (facts.some((fact) => fact.originAt.getTime() > knownAt.getTime() + ORIGIN_TOLERANCE_MS)) {
    throw new Rejection(409, "ORIGIN_IN_FUTURE");
  }
  const open = await tx.feedCoverage.findFirst({
    where: { environment: scope.environment, baseCnpj: scope.baseCnpj, side: "RFB", feed, validTo: null },
    select: { id: true, seq: true },
  });
  // Concorrência otimista: a declaração foi calculada sobre a vigente que o cliente leu.
  if ((open?.seq ?? null) !== coverage.basedOnSeq) throw new Rejection(409, "COVERAGE_STALE");
  const { _max } = await tx.feedCoverage.aggregate({
    where: { environment: scope.environment, baseCnpj: scope.baseCnpj, side: "RFB", feed }, _max: { seq: true },
  });
  return { knownAt, openId: open?.id ?? null, nextSeq: (_max.seq ?? 0) + 1 };
}

/** Versões de fato e troca da declaração vigente, depois de criado o lote (mesma transação). */
export async function writeFactsAndCoverage(
  tx: Prisma.TransactionClient, scope: CoverageScope, batchId: string, facts: Fact[], coverage: CoverageIn,
  prepared: Prepared,
): Promise<void> {
  const feed = feedOf(scope);
  const { knownAt } = prepared;
  if (facts.length > 0) {
    const previous = await tx.rfbFactVersion.groupBy({
      by: ["itemKey", "pa", "metric"],
      where: {
        environment: scope.environment, baseCnpj: scope.baseCnpj, feed,
        itemKey: { in: [...new Set(facts.map((fact) => fact.itemKey))] },
      },
      _max: { versionSeq: true },
    });
    const latest = new Map(previous.map((row) => [identityOf(row), row._max.versionSeq ?? 0]));
    const rows = facts.map((fact) => ({
      environment: scope.environment, baseCnpj: scope.baseCnpj, feed, itemKey: fact.itemKey, pa: fact.pa,
      metric: fact.metric, amount: new Prisma.Decimal(fact.amount), originAt: fact.originAt,
      originSource: fact.originSource, knownAt, contentHash: contentHash(feed, fact),
      versionSeq: (latest.get(identityOf(fact)) ?? 0) + 1, batchId, ordinal: fact.ordinal,
      // SPEC 02D: forma oficial (nulos no fato sint-2; o contentHash não muda de fórmula).
      origem: fact.origem, documento: fact.documento, documentKey: fact.documentKey, tipo: fact.tipo,
      numeroDarf: fact.numeroDarf, sequencial: fact.sequencial, perspective: fact.perspective,
      sourcePointer: fact.sourcePointer, valueSource: fact.valueSource,
      attributes: fact.attributes ?? Prisma.DbNull,
    }));
    // Em blocos: 20.000 fatos × colunas passariam do limite de parâmetros do PostgreSQL numa só instrução.
    for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
      await tx.rfbFactVersion.createMany({ data: rows.slice(start, start + INSERT_CHUNK) });
    }
  }
  if (prepared.openId) {
    await tx.feedCoverage.update({ where: { id: prepared.openId }, data: { validTo: knownAt } });
  }
  await tx.feedCoverage.create({
    data: {
      environment: scope.environment, baseCnpj: scope.baseCnpj, side: "RFB", feed, seq: prepared.nextSeq,
      state: coverage.state, reasons: coverage.reasons, batchId, baselineRef: coverage.baselineRef,
      reviewer: coverage.reviewer, validFrom: knownAt, validTo: null, rulesVersion: coverage.rulesVersion,
    },
  });
}

const declarationSelect = {
  seq: true, state: true, reasons: true, batchId: true, baselineRef: true, reviewer: true, validFrom: true,
  validTo: true, rulesVersion: true,
} as const;

type DeclarationRow = Prisma.FeedCoverageGetPayload<{ select: typeof declarationSelect }>;

function declarationOut(row: DeclarationRow | null) {
  if (!row) return null;
  return { ...row, validFrom: row.validFrom.toISOString(), validTo: row.validTo?.toISOString() ?? null };
}

const GAP_STATES = ["EXPIRADA", "ABERTURA_INCERTA", "ERRO"];

interface EvidenceQuery { environment: string; baseCnpj: string; pa: string; metric: string; cutoff?: string; limit: number }

export function registerCoverageRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/coverage";

  server.get<{ Querystring: { environment: string; baseCnpj: string; feed: Feed } }>(`${base}/current`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "feed"],
        properties: { environment, baseCnpj, feed: { type: "string", enum: FEEDS } },
      },
    },
  }, async (request) => {
    const { environment: env, baseCnpj: cnpj, feed } = request.query;
    const row = await prisma.feedCoverage.findFirst({
      where: { environment: env, baseCnpj: cnpj, side: "RFB", feed, validTo: null }, select: declarationSelect,
    });
    return { declaration: declarationOut(row) };
  });

  server.get<{ Querystring: EvidenceQuery }>(`${base}/evidence`, {
    schema: {
      querystring: {
        type: "object", required: ["environment", "baseCnpj", "pa", "metric"],
        properties: {
          environment, baseCnpj, pa, metric,
          cutoff: { type: "string", format: "date-time" },
          limit: { type: "integer", minimum: 1, maximum: MAX_EVIDENCE, default: MAX_EVIDENCE },
        },
      },
    },
  }, async (request, reply) => {
    const { environment: env, baseCnpj: cnpj, pa: period, metric: name, cutoff, limit } = request.query;
    const feed = FEED_OF.get(name)!;
    const origin = `RFB_${feed}`;
    try {
      return await prisma.$transaction(async (tx) => {
        // Compartilhado: várias leituras simultâneas, mas nunca no meio de uma promoção do mesmo escopo.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${SOURCE_BATCH_LOCK}::int4, hashtext(${`${env}|${cnpj}|${origin}`}))`;
        // Idem para a promoção SAP do escopo (sapLots.ts): o corte nunca cai no meio de uma confirmação.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${SAP_IMPORT_LOCK}::int4, hashtext(${`${env}|${cnpj}`}))`;
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS "now"`;
        const known = await tx.syncRequest.findFirst({ where: { environment: env, baseCnpj: cnpj, feed }, select: { id: true } });
        if (!known) throw new Rejection(404, "SCOPE_NOT_FOUND");
        const cut = cutoff === undefined ? now : new Date(cutoff);
        if (cut.getTime() > now.getTime()) throw new Rejection(409, "CUTOFF_IN_FUTURE");

        const batches = await tx.sourceBatch.findMany({
          where: { environment: env, baseCnpj: cnpj, origin, capturedAt: { lte: cut } },
          orderBy: { version: "asc" }, take: limit + 1,
          select: {
            id: true, version: true, sha256: true, capturedAt: true, generatedAt: true, recordCount: true,
            coverage: { select: { validFrom: true } },
          },
        });
        const declaration = await tx.feedCoverage.findFirst({
          where: {
            environment: env, baseCnpj: cnpj, side: "RFB", feed, validFrom: { lte: cut },
            OR: [{ validTo: null }, { validTo: { gt: cut } }],
          },
          orderBy: { seq: "desc" }, select: declarationSelect,
        });
        // SPEC 02H-S4: lote reprocessado depois do corte não apaga a lacuna do passado (append-only por corte).
        const gaps = await tx.syncRequest.findMany({
          where: {
            environment: env, baseCnpj: cnpj, feed, updatedAt: { lte: cut },
            AND: [
              { OR: [{ batch: null }, { batch: { capturedAt: { gt: cut } } }] },
              { OR: [{ state: { in: GAP_STATES } }, { state: "CONCLUIDA", job: { state: "FAILED" } }] },
            ],
          },
          orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
          select: { id: true, state: true, errorCode: true, updatedAt: true },
        });
        const versions = await tx.rfbFactVersion.findMany({
          where: { environment: env, baseCnpj: cnpj, feed, pa: period, metric: name, knownAt: { lte: cut } },
          orderBy: [{ itemKey: "asc" }, { versionSeq: "asc" }], take: limit + 1,
          select: {
            itemKey: true, pa: true, metric: true, amount: true, originAt: true, originSource: true, knownAt: true,
            contentHash: true, versionSeq: true, batchId: true,
          },
        });
        const sapWhere = { environment: env, baseCnpj: cnpj, draftId: { not: null }, promotedAt: { lte: cut } };
        const sapPromoted = await tx.sapImport.count({ where: sapWhere });
        const sapLots = await tx.sapImport.findMany({
          where: { ...sapWhere, coverage: { competencias: { has: period } } },
          orderBy: [{ layoutVersion: "asc" }, { version: "desc" }], take: limit + 1,
          select: {
            id: true, version: true, layoutVersion: true, mode: true, promotedAt: true,
            coverage: { select: { competencias: true, branches: true, verified: true } },
          },
        });
        const sapPage = sapLots.slice(0, limit);
        const sapFacts = sapPage.length === 0 ? [] : await tx.sapFact.groupBy({
          by: ["importId"], where: { importId: { in: sapPage.map((lot) => lot.id) }, pa: period, metric: name },
          _count: { _all: true }, _sum: { amount: true },
        });
        const factsOfLot = new Map(sapFacts.map((group) => [group.importId, group]));
        const instant = cut.toISOString();
        return {
          environment: env, baseCnpj: cnpj, feed, pa: period, metric: name,
          // asOf = corte efetivo: a resposta não depende do instante da consulta (mesmo corte = mesmo JSON).
          cutoff: instant, asOf: instant,
          batches: batches.slice(0, limit).map(({ coverage, capturedAt, generatedAt, ...batch }) => ({
            ...batch, capturedAt: capturedAt.toISOString(), generatedAt: generatedAt.toISOString(),
            // A declaração do lote só conta se já valia no corte (validFrom = capturedAt na promoção 02C).
            hasDeclaration: coverage !== null && coverage.validFrom.getTime() <= cut.getTime(),
          })),
          declaration: declarationOut(declaration),
          gaps: gaps.slice(0, limit).map((gap) => ({
            requestId: gap.id, state: gap.state, errorCode: gap.errorCode, at: gap.updatedAt.toISOString(),
          })),
          versions: versions.slice(0, limit).map((version) => ({
            ...version, amount: version.amount.toFixed(2), originAt: version.originAt.toISOString(),
            knownAt: version.knownAt.toISOString(),
          })),
          truncated: batches.length > limit || gaps.length > limit || versions.length > limit,
          sap: {
            promoted: sapPromoted,
            lots: sapPage.map((lot) => {
              const group = factsOfLot.get(lot.id);
              return {
                id: lot.id, version: lot.version, layoutVersion: lot.layoutVersion, mode: lot.mode!,
                promotedAt: lot.promotedAt!.toISOString(),
                competencias: [...lot.coverage!.competencias].sort(), branches: lot.coverage!.branches,
                verified: lot.coverage!.verified,
                facts: group?._count._all ?? 0, amount: (group?._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
              };
            }),
            truncated: sapLots.length > limit,
          },
        };
      }, { maxWait: 10_000, timeout: 15_000 });
    } catch (error) {
      if (error instanceof Rejection) return reply.code(error.status).send({ code: error.code });
      throw error;
    }
  });
}
