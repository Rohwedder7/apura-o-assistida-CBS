import { PAGES } from "./routes.ts";
import { buildReconSearch, parseReconSearch } from "./url-state.ts";

/**
 * Destino de retorno após o login, guardado só em memória do módulo (sem `?next=`, sem storage).
 * Aceita apenas rotas internas conhecidas; qualquer coisa fora disso vira `null`.
 */
const MAX_LENGTH = 256;
const KNOWN_PATHS = new Set(PAGES.map((page) => page.path));
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f\\]/;

export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (FORBIDDEN.test(raw)) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  const hashAt = raw.indexOf("#");
  const withoutHash = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const queryAt = withoutHash.indexOf("?");
  let path = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const query = queryAt === -1 ? "" : withoutHash.slice(queryAt);
  if (path.includes("%")) return null;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (!KNOWN_PATHS.has(path)) return null;
  if (path !== "/conciliacoes") return path;
  const { state } = parseReconSearch(query);
  return `${path}${buildReconSearch({ ...state, q: "", doc: undefined })}`;
}

let pending: string | null = null;

/** Guarda o destino saneado; valor inválido não apaga um destino válido já guardado. */
export function rememberReturnPath(raw: unknown): void {
  const safe = safeReturnPath(raw);
  if (safe !== null) pending = safe;
}

/** Devolve o destino uma única vez. */
export function takeReturnPath(): string | null {
  const value = pending;
  pending = null;
  return value;
}

export function forgetReturnPath(): void {
  pending = null;
}
