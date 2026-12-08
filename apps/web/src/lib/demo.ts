/**
 * Adaptador de GET /api/demo/dashboard (fixture sintético). Somas em centavos bigint; nenhuma regra fiscal nova:
 * as situações vêm do FastAPI. A única defesa local é nunca exibir ausência como divergência sem cobertura completa.
 */
import { z } from "zod";
import { type CoverageSituacao, SITUACAO_LABEL } from "./coverage.ts";
import { formatCents, formatMoney, formatSignedCents, formatSignedMoney, parseCents } from "./money.ts";
import { SITUACOES, type Situacao } from "./url-state.ts";

const decimal = z.string().regex(/^-?\d+\.\d{2}$/);
const status = z.enum(SITUACOES);
const rowSchema = z.object({
  chave: z.string().min(1).max(64), receita: decimal.nullable(), sap: decimal.nullable(), delta: decimal.nullable(), status,
});
export const dashboardSchema = z.object({
  ambiente: z.literal("demo"), cnpjBase: z.string().regex(/^[0-9A-Z]{8}$/), competencia: z.string().regex(/^20[2-9]\d-(0[1-9]|1[0-2])$/),
  metrica: z.string(), coberturaCompleta: z.boolean(),
  totalReceita: decimal, totalSap: decimal, contagem: z.record(status, z.number().int().nonnegative()),
  linhas: z.array(rowSchema),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
export type DemoRow = z.infer<typeof rowSchema>;

export const STATUS_LABEL: Record<Situacao, string> = {
  conciliado: "Conciliado",
  divergente: "Divergente",
  so_receita: "Só Receita",
  so_sap: "Só SAP",
  cobertura_pendente: "Cobertura pendente",
};
export const STATUS_HINT: Record<Situacao, string> = {
  conciliado: "Mesmo valor nas duas fontes",
  divergente: "Valores diferentes",
  so_receita: "Sem lançamento no SAP",
  so_sap: "Sem lançamento na Receita",
  cobertura_pendente: "Cobertura incompleta; não afirma divergência",
};

const METRIC_LABEL: Record<string, string> = { debito_apurado: "Débito apurado" };
const METRIC_V1: Record<string, "DEBITO_APURADO"> = { debito_apurado: "DEBITO_APURADO" };

export function metricToV1(metrica: string): "DEBITO_APURADO" | undefined {
  return Object.hasOwn(METRIC_V1, metrica) ? METRIC_V1[metrica] : undefined;
}

export function formatPa(pa: string): string {
  const [year, month] = pa.split("-");
  return `${month}/${year}`;
}

export function effectiveStatus(row: DemoRow, coberturaCompleta: boolean): Situacao {
  const absence = row.status === "so_receita" || row.status === "so_sap";
  return absence && !coberturaCompleta ? "cobertura_pendente" : row.status;
}

export type ViewRow = DemoRow;
export type Bridge = {
  receita: bigint; ajusteValor: bigint; soReceita: bigint; soSap: bigint; pendente: bigint; sap: bigint; fecha: boolean;
};
export type DemoView = {
  context: {
    raiz: string; pa: string; paLabel: string; metrica: string; metricaLabel: string;
    metricaV1: "DEBITO_APURADO" | undefined; coberturaSimuladaCompleta: boolean;
  };
  rows: ViewRow[];
  counts: Record<Situacao, number>;
  totals: { receita: bigint; sap: bigint; diff: bigint };
  bridge: Bridge;
};

const cents = (value: string | null) => (value === null ? 0n : parseCents(value));

export function sumRows(rows: readonly ViewRow[]): { receita: bigint; sap: bigint } {
  return rows.reduce((acc, row) => ({ receita: acc.receita + cents(row.receita), sap: acc.sap + cents(row.sap) }), { receita: 0n, sap: 0n });
}

export function buildView(data: Dashboard): DemoView {
  const rows = data.linhas.map((row) => ({ ...row, status: effectiveStatus(row, data.coberturaCompleta) }));
  const counts = Object.fromEntries(SITUACOES.map((item) => [item, 0])) as Record<Situacao, number>;
  for (const row of rows) counts[row.status] += 1;
  const receita = parseCents(data.totalReceita);
  const sap = parseCents(data.totalSap);
  // Ponte: cada linha contribui com (SAP − Receita), agrupada pela situação exibida.
  const step = (filter: (row: ViewRow) => boolean) =>
    rows.filter(filter).reduce((total, row) => total + cents(row.sap) - cents(row.receita), 0n);
  const ajusteValor = step((row) => row.status === "conciliado" || row.status === "divergente");
  const soReceita = step((row) => row.status === "so_receita");
  const soSap = step((row) => row.status === "so_sap");
  const pendente = step((row) => row.status === "cobertura_pendente");
  const sums = sumRows(rows);
  const fecha = sums.receita === receita && sums.sap === sap && receita + ajusteValor + soReceita + soSap + pendente === sap;
  return {
    context: {
      raiz: data.cnpjBase, pa: data.competencia, paLabel: formatPa(data.competencia), metrica: data.metrica,
      metricaLabel: METRIC_LABEL[data.metrica] ?? data.metrica, metricaV1: metricToV1(data.metrica),
      coberturaSimuladaCompleta: data.coberturaCompleta,
    },
    rows, counts,
    totals: { receita, sap, diff: sap - receita },
    bridge: { receita, ajusteValor, soReceita, soSap, pendente, sap, fecha },
  };
}

export function filterRows(rows: readonly ViewRow[], filters: { situacao?: Situacao; q?: string }): ViewRow[] {
  const needle = (filters.q ?? "").toUpperCase();
  return rows.filter((row) => (!filters.situacao || row.status === filters.situacao) && (!needle || row.chave.toUpperCase().includes(needle)));
}

export function explain(row: ViewRow): string {
  const r = formatMoney(row.receita);
  const s = formatMoney(row.sap);
  switch (row.status) {
    case "conciliado": return `Receita e SAP registram o mesmo valor (${r}).`;
    case "divergente": return `O SAP registra ${s} e a Receita ${r}. A diferença é de ${formatSignedMoney(row.delta)} (SAP − Receita).`;
    case "so_receita": return `A Receita registra ${r}, mas não há lançamento correspondente no SAP.`;
    case "so_sap": return `O SAP registra ${s}, mas a Receita não tem lançamento para esta chave.`;
    case "cobertura_pendente": return "A cobertura da Receita ainda está incompleta; a ausência em uma das fontes não é tratada como divergência.";
  }
}

/**
 * Rótulo de cobertura da barra de contexto. O flag `coberturaCompleta` da fixture nunca é entrada: sem situação real
 * lida de /api/v1/cobertura, a barra só diz "Não verificada" (ADR 008, SPEC 05C).
 */
export function contextCoverageLabel(real?: CoverageSituacao): string {
  return real ? SITUACAO_LABEL[real] : "Não verificada";
}

/**
 * Contagem "Sem par" do resumo (05G). Com cobertura simulada incompleta ou documento em cobertura pendente, a ausência
 * em uma fonte ainda não foi verificada: nunca mostra o número (nem 0), e sim "Não verificado".
 */
export function unpairedValue(view: Pick<DemoView, "context" | "counts">, count: number): number | "Não verificado" {
  if (!view.context.coberturaSimuladaCompleta || view.counts.cobertura_pendente > 0) return "Não verificado";
  return count;
}

export type EmptyKind = "sem-documentos" | "filtro" | "nenhum";
/** Distingue demonstração sem documentos de filtro sem resultado; só afirma filtro quando há filtro ativo. */
export function emptyKind(total: number, filtered: number, filters: { situacao?: Situacao; q?: string }): EmptyKind {
  if (total === 0) return "sem-documentos";
  if (filtered === 0 && (filters.situacao || filters.q)) return "filtro";
  return "nenhum";
}

export function describeFilters(filters: { situacao?: Situacao; q?: string }): string[] {
  const parts: string[] = [];
  if (filters.situacao) parts.push(`Situação: ${STATUS_LABEL[filters.situacao]}`);
  if (filters.q) parts.push(`Chave contém “${filters.q}”`);
  return parts;
}

/** Abrevia no meio, mantendo o fim (onde a fixture distingue os documentos). Só texto; a chave nunca vira número. */
export function abbreviateKey(chave: string, head = 6, tail = 16): string {
  return chave.length <= head + tail + 1 ? chave : `${chave.slice(0, head)}…${chave.slice(-tail)}`;
}

/** Duas metades para quebra balanceada no cartão móvel (<wbr>); `join("")` devolve a chave original. */
export function splitKey(chave: string): string[] {
  if (chave.length <= 24) return [chave];
  const middle = Math.ceil(chave.length / 2);
  return [chave.slice(0, middle), chave.slice(middle)];
}

/** Documentos com valor em cada fonte (painel de análise, 05G). Conta presença, não soma dinheiro. */
export function sideCounts(rows: readonly ViewRow[]): { receita: number; sap: number } {
  return {
    receita: rows.filter((row) => row.receita !== null).length,
    sap: rows.filter((row) => row.sap !== null).length,
  };
}

export type BridgeBar = { key: string; label: string; offset: number; size: number; value: string; total: boolean };

const SCALE = 10000n;
const MIN_STEP = 100;

/**
 * Geometria da ponte em cascata (05G). Toda a conta é em centavos `bigint`, reduzida a inteiros 0..10000 antes de virar
 * `number`; os rótulos vêm de `formatCents`, nunca da geometria. Ajuste diferente de zero tem tamanho mínimo de 100
 * para continuar visível. Acumulado negativo não tem desenho honesto: devolve [] e a tela mostra só a lista.
 */
export function bridgeBars(bridge: Bridge, incluiPendente: boolean): BridgeBar[] {
  const steps: { key: string; label: string; delta: bigint }[] = [
    { key: "ajuste", label: "Ajuste de valor", delta: bridge.ajusteValor },
    { key: "so_receita", label: "Só Receita", delta: bridge.soReceita },
    { key: "so_sap", label: "Só SAP", delta: bridge.soSap },
    ...(incluiPendente ? [{ key: "pendente", label: "Pendente", delta: bridge.pendente }] : []),
  ];
  const levels = [bridge.receita];
  for (const step of steps) levels.push(levels[levels.length - 1] + step.delta);
  levels.push(bridge.sap);
  if (levels.some((level) => level < 0n)) return [];
  const max = levels.reduce((a, b) => (b > a ? b : a), 0n);
  // Inteiro 0..10000 calculado em bigint; só então vira number (nunca o valor monetário).
  const scale = (cents: bigint) => (max === 0n ? 0 : Number((cents * SCALE) / max));
  const bars: BridgeBar[] = [
    { key: "receita", label: "Receita", offset: 0, size: scale(bridge.receita), value: formatCents(bridge.receita), total: true },
  ];
  steps.forEach((step, index) => {
    const start = levels[index];
    const end = levels[index + 1];
    const magnitude = step.delta < 0n ? -step.delta : step.delta;
    const size = magnitude === 0n || max === 0n ? 0 : Math.max(MIN_STEP, scale(magnitude));
    bars.push({ key: step.key, label: step.label, offset: scale(start < end ? start : end), size, value: formatSignedCents(step.delta), total: false });
  });
  bars.push({ key: "sap", label: "SAP", offset: 0, size: scale(bridge.sap), value: formatCents(bridge.sap), total: true });
  return bars;
}
