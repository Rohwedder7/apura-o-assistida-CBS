/**
 * Colunas configuráveis da tabela de relatórios (SPEC 05J). Só preferência visual: a escolha fica no navegador
 * (`localStorage`, chave `cbs.relatorios.colunas.v1`), guarda apenas ids por visão, é validada com zod e descartada se
 * inválida. Situação e Documento são fixas e nunca se ocultam. Nenhum dado fiscal é salvo.
 */
import { z } from "zod";
import { VISOES, type Visao } from "./relatorios.ts";

export const STORAGE_KEY = "cbs.relatorios.colunas.v1";
export const FIXED_COLUMNS = ["situacao", "documento"] as const;

/** Colunas opcionais por visão, na ordem padrão. */
export const OPTIONAL_COLUMNS: Record<Visao, readonly string[]> = {
  creditos: ["parceiro", "operacao", "emissao", "atualizacao", "apurado", "apropriado", "a_apropriar", "saldo_credor", "classificacao"],
  debitos: ["parceiro", "operacao", "emissao", "atualizacao", "apurado", "extinto", "suspenso", "saldo_devedor"],
  saldo: ["parceiro", "operacao", "emissao", "atualizacao", "saldo_devedor", "saldo_credor"],
  conciliacao: ["parceiro", "operacao", "emissao", "atualizacao", "receita", "sap", "delta", "apropriacao"],
};
/** Padrão: cabe em ~1120 px na largura de 1280 (medido no navegador). */
export const DEFAULT_COLUMNS: Record<Visao, readonly string[]> = {
  creditos: ["parceiro", "emissao", "apurado", "apropriado", "a_apropriar", "saldo_credor"],
  debitos: ["parceiro", "emissao", "apurado", "extinto", "suspenso", "saldo_devedor"],
  saldo: ["parceiro", "operacao", "emissao", "saldo_devedor", "saldo_credor"],
  conciliacao: ["operacao", "receita", "sap", "delta", "apropriacao"],
};

const ids = z.array(z.string().regex(/^[a-z_]{1,30}$/)).max(30);
const prefsSchema = z.strictObject(Object.fromEntries(VISOES.map((visao) => [visao, ids.optional()])) as Record<Visao, z.ZodOptional<typeof ids>>);
export type ColumnPrefs = Partial<Record<Visao, string[]>>;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Único acesso ao armazenamento local da aplicação (SPEC 05J); indisponível = sem preferência. */
export function browserStorage(): StorageLike | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** Lê as preferências; qualquer erro (indisponível, JSON inválido, formato fora do schema) = sem preferência. */
export function loadPrefs(storage: StorageLike | undefined): ColumnPrefs {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = prefsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function savePrefs(storage: StorageLike | undefined, prefs: ColumnPrefs): void {
  try {
    if (Object.keys(prefs).length === 0) storage?.removeItem(STORAGE_KEY);
    else storage?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Armazenamento indisponível (modo privado, cota): a escolha vale só nesta sessão.
  }
}

/** Colunas visíveis e em ordem: ids desconhecidos ou repetidos são descartados; sem preferência válida = padrão. */
export function visibleColumns(visao: Visao, prefs: ColumnPrefs): string[] {
  const allowed = OPTIONAL_COLUMNS[visao];
  const chosen = prefs[visao];
  if (!chosen) return [...DEFAULT_COLUMNS[visao]];
  return [...new Set(chosen.filter((id) => allowed.includes(id)))];
}

/** Ordem completa para o diálogo: as visíveis primeiro (na ordem escolhida), depois as ocultas na ordem padrão. */
export function columnOrder(visao: Visao, visible: readonly string[]): string[] {
  return [...visible, ...OPTIONAL_COLUMNS[visao].filter((id) => !visible.includes(id))];
}

export function toggleColumn(visible: readonly string[], order: readonly string[], id: string): string[] {
  if (visible.includes(id)) return visible.filter((item) => item !== id);
  return order.filter((item) => item === id || visible.includes(item));
}

/** Move na ordem completa (o diálogo lista todas); devolve a nova ordem. */
export function moveColumn(order: readonly string[], id: string, delta: -1 | 1): string[] {
  const index = order.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= order.length) return [...order];
  const next = [...order];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export const withPrefs = (prefs: ColumnPrefs, visao: Visao, visible: readonly string[] | undefined): ColumnPrefs => {
  const next = { ...prefs };
  if (visible === undefined) delete next[visao];
  else next[visao] = [...visible];
  return next;
};
