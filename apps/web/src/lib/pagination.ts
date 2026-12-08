/** Posição da paginação numerada: número de página ou reticência ("gap") onde há páginas omitidas. */
export type PageItem = number | "gap";

const MAX_ITEMS = 7;

/** Inteiro em [min, max]; NaN ou não numérico vira `min`, infinito é limitado. Nunca lança. */
function clampInt(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * Até 7 posições, sempre com a primeira, a última e a atual, em ordem crescente e sem duas reticências seguidas.
 * Ex.: (10, 20) → [1, "gap", 9, 10, 11, "gap", 20]. Entradas inválidas são limitadas (total mínimo 1).
 */
export function pageItems(current: number, total: number): PageItem[] {
  const last = clampInt(total, 1, Number.MAX_SAFE_INTEGER);
  const page = clampInt(current, 1, last);
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
  if (last <= MAX_ITEMS) return range(1, last);
  if (page <= 4) return [...range(1, 5), "gap", last];
  if (page >= last - 3) return [1, "gap", ...range(last - 4, last)];
  return [1, "gap", page - 1, page, page + 1, "gap", last];
}
