import { Prisma } from "./generated/client.js";
import { canonicalJson, sha256Hex } from "./canonical.js";
import { pa, Rejection } from "./coverage.js";

/**
 * SPEC 02H-S1 · histórico tipado do arquivo oficial, gravado na transação da promoção (batches.ts).
 *
 * - `historico` repete o arquivo registro a registro (débito, crédito, DARF e composição), com todos os campos do
 *   schema. Opcional omitido = null; dinheiro string com 2 casas; instantes no texto do arquivo (o SQL converte para
 *   timestamptz(6), sem passar por Date do JS).
 * - Paridade com os itens/fatos do mesmo POST: mesmo conjunto (itemKey, pa, métrica), mesmo valor, null se e somente
 *   se OMITIDO_ZERO, contagem = recordCount, ni = raiz, geradoEm = generatedAt e (na transação) tíquete da
 *   solicitação. Divergência = Rejection(400, HISTORICO_DIVERGENTE) antes de qualquer escrita.
 * - Nunca loga nem devolve NIs (niConsumidor pode ser CPF).
 */

export type HistoricoFeed = "DEBITOS" | "CREDITOS" | "PAGAMENTOS" | "RECOLHIMENTOS";

// Métrica EAV -> coluna tipada (mesma ordem do parser, que fixa o ordinal dos fatos).
export const DOCUMENT_COLUMNS: Record<"DEBITOS" | "CREDITOS", readonly (readonly [string, string, boolean])[]> = {
  DEBITOS: [
    ["DEBITO_APURADO", "apurado", true], ["DEBITO_SALDO", "saldoDevedor", true], ["DEBITO_EXTINTO", "extinto", false],
    ["DEBITO_EXCEDENTE", "excedente", false], ["DEBITO_INEXIGIVEL", "inexigivel", false],
    ["DEBITO_SUSPENSO", "suspenso", false], ["DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado", false],
  ],
  CREDITOS: [
    ["CREDITO_APURADO", "apurado", true], ["CREDITO_A_APROPRIAR", "aApropriar", false],
    ["CREDITO_APROPRIADO", "apropriado", false], ["CREDITO_UTILIZADO", "utilizado", false],
    ["CREDITO_SALDO", "saldoCredor", true], ["CREDITO_EXCEDENTE", "excedente", false],
    ["CREDITO_INAPROPRIAVEL", "inapropriavel", false], ["CREDITO_SUSPENSO", "suspenso", false],
    ["CREDITO_PRESCRITO", "prescrito", false], ["CREDITO_INUTILIZAVEL", "inutilizavel", false],
    ["CREDITO_RESTABELECIDO", "restabelecido", false], ["CREDITO_PEDIDO_RESSARCIMENTO", "pedidoRessarcimento", false],
  ],
};
const FINANCIAL_COLUMNS = ["principal", "multa", "juros", "total"] as const;
const FINANCIAL_PREFIX: Record<"PAGAMENTOS" | "RECOLHIMENTOS", string> = {
  PAGAMENTOS: "PAGAMENTO", RECOLHIMENTOS: "RECOLHIMENTO",
};
export const ORIGENS = [0, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 50, 51, 52, 53, 54, 55, 56];
export const DOCUMENTOS = [55, 57, 62, 63, 64, 65, 66, 67, 83, 91, 92, 93, 94, 97, 98];
const ALL_VALUE_KEYS = [...new Set([...DOCUMENT_COLUMNS.DEBITOS, ...DOCUMENT_COLUMNS.CREDITOS].map(([, key]) => key))];

const amount = { type: ["string", "null"], pattern: "^-?\\d{1,16}\\.\\d{2}$" } as const;
const pointer = { type: "string", maxLength: 160, pattern: "^(/[A-Za-z0-9_-]{1,64}){1,16}$" } as const;
const ordinal = { type: "integer", minimum: 1, maximum: 2_147_483_647 } as const;
const instant = { type: "string", format: "date-time", maxLength: 40 } as const;
const ni14 = { type: ["string", "null"], pattern: "^[0-9]{14}$" } as const;
const MAX_REGISTROS = 20_000;

const composicaoSchema = {
  type: "object", additionalProperties: false,
  properties: {
    ordinal, pa,
    sequencial: { type: "integer", minimum: 1, maximum: 99_999_999 },
    vencimento: { type: "string", minLength: 10, maxLength: 40 },
    niContribuinte: ni14, niFornecedor: ni14,
    chaveDfe: { type: ["string", "null"], minLength: 1, maxLength: 100 },
    principal: amount, multa: amount, juros: amount, total: amount,
    sourcePointer: pointer,
  },
} as const;

/** Registro de documento (débito/crédito) ou de DARF; a forma exata por feed é conferida em historicoOf. */
const registroSchema = {
  type: "object", additionalProperties: false,
  properties: {
    ordinal, pa, sourcePointer: pointer,
    origem: { type: "integer", enum: ORIGENS },
    documento: { type: "integer", enum: DOCUMENTOS },
    chave: { type: "string", minLength: 1, maxLength: 100 },
    emissao: instant, registro: instant, atualizacao: instant,
    valores: {
      type: "object", additionalProperties: false,
      properties: Object.fromEntries(ALL_VALUE_KEYS.map((key) => [key, amount])),
    },
    dataArrecadacao: { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
    numeroDarf: { type: "string", pattern: "^[0-9]{17}$" },
    tipo: { type: "integer", enum: [1, 2] },
    niAdquirente: ni14, niContribuinte: ni14,
    composicao: { type: "array", minItems: 1, maxItems: MAX_REGISTROS, items: composicaoSchema },
  },
} as const;

export const historicoSchema = {
  type: "object", additionalProperties: false,
  required: ["tiqueteSolicitacao", "ni", "niInformado", "niConsumidor", "geradoEm", "registros"],
  properties: {
    tiqueteSolicitacao: { type: "string", minLength: 1, maxLength: 128 },
    ni: { type: "string", pattern: "^[0-9]{8}$" },
    niInformado: { type: "string", pattern: "^([0-9]{8}|[0-9]{14})$" },
    niConsumidor: { type: "string", pattern: "^([0-9]{11}|[0-9]{14})$" },
    geradoEm: instant,
    registros: { type: "array", maxItems: MAX_REGISTROS, items: registroSchema },
  },
} as const;

type Amount = string | null;
interface DocumentoIn {
  ordinal: number; pa: string; origem: number; documento: number; chave: string; emissao: string; registro: string;
  atualizacao: string; sourcePointer: string; valores: Record<string, Amount>;
}
interface ComposicaoIn {
  ordinal: number; sequencial: number; pa: string; vencimento: string; niContribuinte: string | null;
  niFornecedor: string | null; chaveDfe: string | null; principal: Amount; multa: Amount; juros: Amount; total: Amount;
  sourcePointer: string;
}
interface DarfIn {
  ordinal: number; dataArrecadacao: string; numeroDarf: string; tipo: number; niAdquirente: string | null;
  niContribuinte: string | null; sourcePointer: string; composicao: ComposicaoIn[];
}
export interface HistoricoIn {
  tiqueteSolicitacao: string; ni: string; niInformado: string; niConsumidor: string; geradoEm: string;
  registros: Record<string, unknown>[];
}

/** Fato EAV já conferido por factsOf (só o que a paridade usa). */
export interface ParityFact {
  itemKey: string; pa: string; metric: string; amount: string; valueSource: string | null; originAt: Date;
}

interface Header { recordCount: number; baseCnpj: string; generatedAt: string }

export type Historico =
  | { kind: "documento"; feed: "DEBITOS" | "CREDITOS"; arquivo: HistoricoIn; documentos: DocumentoIn[] }
  | { kind: "darf"; feed: "PAGAMENTOS" | "RECOLHIMENTOS"; arquivo: HistoricoIn; darfs: DarfIn[] };

const DOCUMENT_KEYS = ["ordinal", "pa", "origem", "documento", "chave", "emissao", "registro", "atualizacao",
  "sourcePointer", "valores"];
const DARF_KEYS = ["ordinal", "dataArrecadacao", "numeroDarf", "tipo", "niAdquirente", "niContribuinte",
  "sourcePointer", "composicao"];
const COMPOSICAO_KEYS = ["ordinal", "sequencial", "pa", "vencimento", "niContribuinte", "niFornecedor", "chaveDfe",
  ...FINANCIAL_COLUMNS, "sourcePointer"];
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const DATE_TIME = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/i;

const invalid = () => new Rejection(400, "INVALID");
const divergent = () => new Rejection(400, "HISTORICO_DIVERGENTE");

function sameKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => key in value);
}

function validDay(year: string, month: string, day: string): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1
    && date.getUTCDate() === Number(day);
}

function isDate(text: string): boolean {
  const match = DATE.exec(text);
  return match !== null && validDay(match[1], match[2], match[3]);
}

function isDateTime(text: string): boolean {
  const match = DATE_TIME.exec(text);
  return match !== null && validDay(match[1], match[2], match[3]) && !Number.isNaN(Date.parse(text));
}

function money(value: string): string {
  const fixed = new Prisma.Decimal(value).toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
}

/** sha256 do vetor monetário canônico do registro (NULL = "0.00"); só valores, nenhum NI, chave ou data. */
export function valorHash(values: Record<string, Amount>, keys: readonly string[]): string {
  return sha256Hex(canonicalJson(Object.fromEntries(keys.map((key) => [key, values[key] === null ? "0.00" : money(values[key]!)]))));
}

/**
 * Forma exata por feed (400 INVALID) e paridade com os fatos (400 HISTORICO_DIVERGENTE). Puro: sem banco.
 * O tíquete da solicitação é conferido na transação (assertTicket).
 */
export function historicoOf(feed: HistoricoFeed, input: HistoricoIn, header: Header, facts: ParityFact[]): Historico {
  if (!isDateTime(input.geradoEm)) throw invalid();
  if (input.niInformado.slice(0, 8) !== input.ni) throw invalid();
  let historico: Historico;
  if (feed === "DEBITOS" || feed === "CREDITOS") {
    const columns = DOCUMENT_COLUMNS[feed];
    const documentos = input.registros.map((raw) => {
      if (!sameKeys(raw, DOCUMENT_KEYS)) throw invalid();
      const registro = raw as unknown as DocumentoIn;
      if (!sameKeys(registro.valores, columns.map(([, key]) => key))) throw invalid();
      if (columns.some(([, key, required]) => required && registro.valores[key] === null)) throw invalid();
      if (![registro.emissao, registro.registro, registro.atualizacao].every(isDateTime)) throw invalid();
      return registro;
    });
    historico = { kind: "documento", feed, arquivo: input, documentos };
  } else {
    const darfs = input.registros.map((raw) => {
      if (!sameKeys(raw, DARF_KEYS)) throw invalid();
      const darf = raw as unknown as DarfIn;
      if (!isDate(darf.dataArrecadacao)) throw invalid();
      const rad = feed === "PAGAMENTOS" && darf.tipo === 1;
      const pcont = feed === "PAGAMENTOS" && darf.tipo === 2;
      const formOk = rad ? darf.niAdquirente !== null && darf.niContribuinte === null
        : pcont ? darf.niContribuinte !== null && darf.niAdquirente === null
          : darf.tipo === 1 && darf.niAdquirente === null && darf.niContribuinte === null;
      if (!formOk) throw invalid();
      for (const item of darf.composicao) {
        if (!sameKeys(item as unknown as Record<string, unknown>, COMPOSICAO_KEYS)) throw invalid();
        if (FINANCIAL_COLUMNS.some((key) => item[key] === null)) throw invalid();
        if (rad ? !isDateTime(item.vencimento) : !isDate(item.vencimento)) throw invalid();
        if ((feed === "RECOLHIMENTOS") !== (item.niFornecedor !== null)) throw invalid();
        if (item.niContribuinte !== null && !rad) throw invalid();
        if (item.chaveDfe !== null && pcont) throw invalid();
      }
      return darf;
    });
    historico = { kind: "darf", feed, arquivo: input, darfs };
  }
  checkParity(historico, header, facts);
  return historico;
}

const identity = (itemKey: string, period: string, metric: string) => `${itemKey}\u0000${period}\u0000${metric}`;

function checkParity(historico: Historico, header: Header, facts: ParityFact[]): void {
  const { arquivo } = historico;
  if (arquivo.ni !== header.baseCnpj) throw divergent();
  if (Date.parse(arquivo.geradoEm) !== Date.parse(header.generatedAt)) throw divergent();
  const expected = new Map<string, { value: Amount; originAt: number }>();
  let records = 0;
  const ordinals = new Set<number>();
  const add = (key: string, value: Amount, originAt: number) => {
    if (expected.has(key)) throw divergent();
    expected.set(key, { value, originAt });
  };
  if (historico.kind === "documento") {
    for (const registro of historico.documentos) {
      records += 1;
      ordinals.add(registro.ordinal);
      const itemKey = `of1:${registro.origem}:${registro.documento}:${registro.chave}`;
      const originAt = Date.parse(registro.atualizacao);
      for (const [metric, column] of DOCUMENT_COLUMNS[historico.feed]) {
        add(identity(itemKey, registro.pa, metric), registro.valores[column], originAt);
      }
    }
  } else {
    const darfOrdinals = new Set<number>();
    const generatedAt = Date.parse(arquivo.geradoEm);
    for (const darf of historico.darfs) {
      darfOrdinals.add(darf.ordinal);
      for (const item of darf.composicao) {
        records += 1;
        ordinals.add(item.ordinal);
        const itemKey = `of1:${darf.tipo}:${darf.numeroDarf}:${item.sequencial}`;
        for (const column of FINANCIAL_COLUMNS) {
          add(identity(itemKey, item.pa, `${FINANCIAL_PREFIX[historico.feed]}_${column.toUpperCase()}`), item[column],
            generatedAt);
        }
      }
    }
    if (darfOrdinals.size !== historico.darfs.length) throw divergent();
  }
  if (ordinals.size !== records || records !== header.recordCount) throw divergent();
  if (expected.size !== facts.length) throw divergent();
  for (const fact of facts) {
    const entry = expected.get(identity(fact.itemKey, fact.pa, fact.metric));
    if (!entry || fact.valueSource === null || entry.originAt !== fact.originAt.getTime()) throw divergent();
    if ((entry.value === null) !== (fact.valueSource === "OMITIDO_ZERO")) throw divergent();
    if (entry.value !== null && money(entry.value) !== money(fact.amount)) throw divergent();
  }
}

/** Tíquete gravado na solicitação (quando houver) = tíquete do arquivo. */
export function assertTicket(historico: Historico, ticket: string | null): void {
  if (ticket !== null && ticket !== historico.arquivo.tiqueteSolicitacao) throw divergent();
}

interface WriteScope { environment: string; baseCnpj: string; feed: HistoricoFeed }
interface WriteMeta {
  /** Instante do banco (promoção) ou expressão SQL (backfill: SourceBatch.capturedAt, sem passar por Date). */
  batchId: string; knownAt: Date | Prisma.Sql; schemaVersion: string; sha256: string; escritaPor: "INGESTAO" | "REPROCESSAMENTO" | "BACKFILL";
}

const CHUNK = 5000;

/** Colunas fixas (constantes do código, nunca da entrada) com o tipo SQL de cada campo do recordset. */
type Column = readonly [name: string, type: string];

async function insertRecordset(
  tx: Prisma.TransactionClient, table: string, fixed: Prisma.Sql, fixedColumns: readonly string[],
  columns: readonly Column[], rows: Record<string, unknown>[],
  join: { columns: readonly string[]; sql: Prisma.Sql } = { columns: [], sql: Prisma.empty },
): Promise<void> {
  const quoted = (name: string) => `"${name}"`;
  const target = Prisma.raw([...fixedColumns, ...columns.map(([name]) => name)].map(quoted).join(", "));
  const select = Prisma.raw(columns.map(([name, type]) => `r.${quoted(name)}::${type}`).join(", "));
  const recordset = Prisma.raw([...columns.map(([name]) => name), ...join.columns]
    .map((name) => `${quoted(name)} text`).join(", "));
  const extraFrom = join.sql;
  for (let start = 0; start < rows.length; start += CHUNK) {
    const json = JSON.stringify(rows.slice(start, start + CHUNK));
    await tx.$executeRaw`INSERT INTO ${Prisma.raw(quoted(table))} (${target})
      SELECT ${fixed}, ${select} FROM jsonb_to_recordset(${json}::jsonb) AS r(${recordset}) ${extraFrom}`;
  }
}

const DOCUMENT_BASE: readonly Column[] = [
  ["ordinal", "int"], ["pa", "char(7)"], ["itemKey", "varchar(128)"], ["origem", "int"], ["documento", "int"],
  ["chave", "varchar(100)"], ["emissao", "timestamptz"], ["registro", "timestamptz"], ["atualizacao", "timestamptz"],
  ["sourcePointer", "varchar(160)"], ["valorHash", "char(64)"],
];

/** Grava RfbArquivo e as linhas tipadas (mesma transação da promoção, depois do lote e dos fatos). */
export async function writeHistorico(
  tx: Prisma.TransactionClient, scope: WriteScope, meta: WriteMeta, historico: Historico, registros: number,
): Promise<void> {
  const { arquivo } = historico;
  await tx.$executeRaw`
    INSERT INTO "RfbArquivo" ("batchId", "environment", "baseCnpj", "feed", "tiqueteSolicitacao", "ni", "niInformado",
      "niConsumidor", "geradoEm", "schemaVersion", "sha256", "escritaPor", "knownAt", "registros")
    VALUES (${meta.batchId}::uuid, ${scope.environment}, ${scope.baseCnpj}, ${scope.feed}::"Feed",
      ${arquivo.tiqueteSolicitacao}, ${arquivo.ni}, ${arquivo.niInformado}, ${arquivo.niConsumidor},
      ${arquivo.geradoEm}::timestamptz, ${meta.schemaVersion}, ${meta.sha256}, ${meta.escritaPor}, ${meta.knownAt},
      ${registros}::int)`;
  const common = Prisma.sql`gen_random_uuid(), ${meta.batchId}::uuid, ${scope.environment}, ${scope.baseCnpj},
    ${meta.knownAt}::timestamptz`;
  const commonColumns = ["id", "batchId", "environment", "baseCnpj", "knownAt"];
  if (historico.kind === "documento") {
    const values = DOCUMENT_COLUMNS[historico.feed].map(([, key]) => key);
    const rows = historico.documentos.map((registro) => ({
      ordinal: registro.ordinal, pa: registro.pa,
      itemKey: `of1:${registro.origem}:${registro.documento}:${registro.chave}`, origem: registro.origem,
      documento: registro.documento, chave: registro.chave, emissao: registro.emissao, registro: registro.registro,
      atualizacao: registro.atualizacao, sourcePointer: registro.sourcePointer,
      valorHash: valorHash(registro.valores, values), ...registro.valores,
    }));
    const table = historico.feed === "DEBITOS" ? "RfbDebitoVersao" : "RfbCreditoVersao";
    await insertRecordset(tx, table, common, commonColumns,
      [...DOCUMENT_BASE, ...values.map((key) => [key, "numeric(18,2)"] as const)], rows);
    return;
  }
  const darfRows = historico.darfs.map((darf) => ({
    ordinal: darf.ordinal, dataArrecadacao: darf.dataArrecadacao, numeroDarf: darf.numeroDarf, tipo: darf.tipo,
    niAdquirente: darf.niAdquirente, niContribuinte: darf.niContribuinte, sourcePointer: darf.sourcePointer,
  }));
  await insertRecordset(tx, "RfbDarfVersao",
    Prisma.sql`gen_random_uuid(), ${meta.batchId}::uuid, ${scope.environment}, ${scope.baseCnpj}, ${scope.feed}::"Feed"`,
    ["id", "batchId", "environment", "baseCnpj", "feed"],
    [["ordinal", "int"], ["dataArrecadacao", "date"], ["numeroDarf", "char(17)"], ["tipo", "int"],
      ["niAdquirente", "char(14)"], ["niContribuinte", "char(14)"], ["sourcePointer", "varchar(160)"]], darfRows);
  const rad = (tipo: number) => scope.feed === "PAGAMENTOS" && tipo === 1;
  const items = historico.darfs.flatMap((darf) => darf.composicao.map((item) => ({
    darfOrdinal: darf.ordinal, ordinal: item.ordinal, numeroDarf: darf.numeroDarf, tipo: darf.tipo,
    sequencial: item.sequencial, pa: item.pa, itemKey: `of1:${darf.tipo}:${darf.numeroDarf}:${item.sequencial}`,
    vencimentoTexto: item.vencimento,
    vencimentoData: rad(darf.tipo) ? null : item.vencimento, vencimentoEm: rad(darf.tipo) ? item.vencimento : null,
    niContribuinte: item.niContribuinte, niFornecedor: item.niFornecedor, chaveDfe: item.chaveDfe,
    principal: item.principal, multa: item.multa, juros: item.juros, total: item.total,
    valorHash: valorHash({ principal: item.principal, multa: item.multa, juros: item.juros, total: item.total },
      FINANCIAL_COLUMNS), sourcePointer: item.sourcePointer,
  })));
  await insertRecordset(tx, "RfbDarfComposicao",
    Prisma.sql`d."id", ${meta.batchId}::uuid, ${scope.environment}, ${scope.baseCnpj}, ${meta.knownAt}::timestamptz,
      ${scope.feed}::"Feed", ${arquivo.geradoEm}::timestamptz, gen_random_uuid()`,
    ["darfId", "batchId", "environment", "baseCnpj", "knownAt", "feed", "originAt", "id"],
    [["ordinal", "int"], ["numeroDarf", "char(17)"], ["tipo", "int"], ["sequencial", "int"], ["pa", "char(7)"],
      ["itemKey", "varchar(128)"], ["vencimentoTexto", "varchar(40)"], ["vencimentoData", "date"],
      ["vencimentoEm", "timestamptz"], ["niContribuinte", "char(14)"], ["niFornecedor", "char(14)"],
      ["chaveDfe", "varchar(100)"], ["principal", "numeric(18,2)"], ["multa", "numeric(18,2)"],
      ["juros", "numeric(18,2)"], ["total", "numeric(18,2)"], ["valorHash", "char(64)"], ["sourcePointer", "varchar(160)"]],
    items,
    {
      columns: ["darfOrdinal"],
      sql: Prisma.sql`JOIN "RfbDarfVersao" AS d ON d."batchId" = ${meta.batchId}::uuid AND d."ordinal" = (r."darfOrdinal")::int`,
    });
}
