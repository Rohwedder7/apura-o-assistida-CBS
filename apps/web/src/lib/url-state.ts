/** Estado de filtros e detalhe na URL. Valor inválido é descartado e a URL canônica omite os padrões. */
export const SITUACOES = ["conciliado", "divergente", "so_receita", "so_sap", "cobertura_pendente"] as const;
export type Situacao = (typeof SITUACOES)[number];
export type ReconFilters = { situacao?: Situacao; q: string; pagina: number; doc?: string };

export const MAX_QUERY = 64;
const PAGE = /^[1-9]\d{0,3}$/;
const DOC = /^[0-9A-Za-z]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isSituacao(value: string | null): value is Situacao {
  return value !== null && (SITUACOES as readonly string[]).includes(value);
}

/** Remove caracteres de controle e limita o tamanho; o texto só é exibido por React (escapado). */
export function cleanQuery(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_QUERY);
}

export function buildReconSearch(state: ReconFilters): string {
  const params = new URLSearchParams();
  if (state.situacao) params.set("situacao", state.situacao);
  if (state.q) params.set("q", state.q);
  if (state.pagina > 1) params.set("pagina", String(state.pagina));
  if (state.doc) params.set("doc", state.doc);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function parseReconSearch(search: string): { state: ReconFilters; canonical: string } {
  const params = new URLSearchParams(search);
  const situacao = params.get("situacao");
  const pagina = params.get("pagina");
  const doc = params.get("doc");
  const state: ReconFilters = {
    situacao: isSituacao(situacao) ? situacao : undefined,
    q: cleanQuery(params.get("q") ?? ""),
    pagina: pagina !== null && PAGE.test(pagina) ? Number.parseInt(pagina, 10) : 1,
    doc: doc !== null && DOC.test(doc) ? doc : undefined,
  };
  return { state, canonical: buildReconSearch(state) };
}

export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

export function clampPage(page: number, total: number, size: number): number {
  return Math.min(Math.max(1, page), pageCount(total, size));
}

// ---- Escopo de /execucoes (ambiente, raiz do CNPJ, PA) ----

/**
 * Escopo da execução sintética. O servidor só aceita o ambiente demo (422 nos demais) e a raiz no formato
 * `^[0-9A-Z]{8}$`; o PA segue o padrão do motor. O padrão é o escopo da fixture A–E (teste de derivação em
 * test/conciliacoes-escopo.test.ts); fica aqui, sem importar a fixture, para a barra de contexto não carregá-la.
 */
export type RunScope = { ambiente: "demo"; raiz: string; pa: string };
export const DEFAULT_RUN_SCOPE: RunScope = { ambiente: "demo", raiz: "00123456", pa: "2027-01" };
const RAIZ = /^[0-9A-Z]{8}$/;
const PA = /^20[2-9][0-9]-(0[1-9]|1[0-2])$/;

export const isRaiz = (value: string | null): value is string => value !== null && RAIZ.test(value);
export const isPa = (value: string | null): value is string => value !== null && PA.test(value);

/** Valor fora do formato cai no padrão, sem lançar. Ambiente diferente de demo nunca chega à requisição. */
export function parseRunScope(search: string): RunScope {
  const params = new URLSearchParams(search);
  const raiz = params.get("raiz");
  const pa = params.get("pa");
  return { ambiente: "demo", raiz: isRaiz(raiz) ? raiz : DEFAULT_RUN_SCOPE.raiz, pa: isPa(pa) ? pa : DEFAULT_RUN_SCOPE.pa };
}

/** Parâmetros do escopo fora do padrão (a URL canônica omite os padrões). Ambiente só tem um valor e nunca vai. */
export function scopeParams(scope: RunScope): [string, string][] {
  const params: [string, string][] = [];
  if (scope.raiz !== DEFAULT_RUN_SCOPE.raiz) params.push(["raiz", scope.raiz]);
  if (scope.pa !== DEFAULT_RUN_SCOPE.pa) params.push(["pa", scope.pa]);
  return params;
}

/** Identidade do escopo para descartar respostas de outro escopo. */
export const runScopeKey = (scope: RunScope) => `${scope.ambiente}|${scope.raiz}|${scope.pa}`;

/** Raiz (8 primeiros caracteres) de um CNPJ cadastrado; texto, nunca número. */
export function raizFromCnpj(cnpj: string): string | undefined {
  const value = cnpj.replace(/[.\-/\s]/g, "").toUpperCase();
  return value.length === 14 && isRaiz(value.slice(0, 8)) ? value.slice(0, 8) : undefined;
}

/** Opções do seletor: só valores que existem (fixture, cadastro, URL), na ordem em que aparecem, sem repetir. */
export function mergeScopeOptions(...lists: (readonly (string | undefined)[])[]): string[] {
  return [...new Set(lists.flat().filter((value): value is string => value !== undefined))];
}

export function parseCompanyParam(search: string): string | undefined {
  const value = new URLSearchParams(search).get("empresa");
  return value !== null && UUID.test(value) ? value : undefined;
}
