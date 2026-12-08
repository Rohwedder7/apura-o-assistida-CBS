import { z } from "zod";
import { api, type ApiError } from "./api.ts";
import { CASO_AE, type ItemEvidencia } from "./fixtures/conciliacao-caso-ae.ts";
import { parseRunScope, type RunScope, scopeParams, type Situacao } from "./url-state.ts";

/**
 * Execução (run) sintética do motor de débitos (SPEC 04A-2a, ADR 012; tela da 05A). Lógica pura e testável:
 * corpo do POST, leitura paginada por cursor opaco, mapeamento para linha de tabela, erros e estado por execução.
 *
 * - A evidência é a fixture sintética A–E injetada, desacoplada do lote SAP enviado (elo lote -> execução pendente
 *   de decisão do Fiscal). Nada aqui deriva natureza, modelo, origem, sinal ou cobertura.
 * - Idempotência é por conteúdo (ADR 012 D3): o servidor não aceita Idempotency-Key nesta rota; mesma evidência =
 *   mesmo runKey = 200 com a execução existente. Repetir a intenção é reenviar o mesmo corpo.
 * - Dinheiro é string decimal do contrato; nunca Number, parseFloat ou toFixed. Chave e raiz são texto.
 */

/** Página pequena para exercitar o cursor com os cinco grupos do caso A–E (a API aceita 1..500). */
export const RESULTS_LIMIT = 3;

export type RunBody = {
  evidenciaTipo: "SINTETICA_SOFTWARE";
  manifesto: {
    escopo: { ambiente: string; baseCnpj: string; pa: string }; corte: string; layout: string; regraVersao: string;
    tolerancia: string; agregacao: Record<string, string>;
  };
  rfb: ItemEvidencia[];
  sap: ItemEvidencia[];
  cobertura: { rfb: { comprovada: boolean; grupos: never[] }; sap: { comprovada: boolean; grupos: never[] } };
};

/** Cópia profunda da fixture: cada intenção tem o próprio corpo, sem contaminar a próxima. */
export function buildRunBody(): RunBody {
  return structuredClone(CASO_AE) as unknown as RunBody;
}

const money = z.string().regex(/^-?\d+\.\d{2}$/);
const identidadeSchema = z.object({
  pa: z.string(), natureza: z.string(), modelo: z.string(), origem: z.string(), chave: z.string(), metrica: z.string(),
});
const parteSchema = z.object({ itemId: z.string(), valor: money });

// Os literais são a garantia: resposta sem NAO_APROVADA, SINTETICA_SOFTWARE e INJETADA é "Resposta inesperada".
const resumoSchema = z.object({
  runId: z.string().min(1),
  aprovacaoFiscal: z.literal("NAO_APROVADA"),
  evidencia: z.object({ tipo: z.literal("SINTETICA_SOFTWARE"), coberturaOrigem: z.literal("INJETADA"), rfb: z.number().int(), sap: z.number().int() }),
  manifesto: z.object({
    escopo: z.object({ ambiente: z.string(), baseCnpj: z.string(), pa: z.string() }), corte: z.string(), layout: z.string(),
    regraVersao: z.string(), tolerancia: money, agregacao: z.record(z.string(), z.string()),
  }),
  hashResultado: z.string(), chaveExecucao: z.string(), entradaSha256: z.string(),
  contagens: z.object({
    grupos: z.number().int(), pares: z.number().int(), conciliados: z.number().int(), divergentes: z.number().int(),
    dentroDaTolerancia: z.number().int(), unilaterais: z.number().int(), porStatus: z.record(z.string(), z.number().int()),
  }),
  ponte: z.object({
    totalSap: money, totalRfb: money, diferencaTotais: money, somaDeltasPares: money, somaSoSap: money, somaSoReceita: money,
    ponteCalculada: money, fecha: z.boolean(), naoElegiveis: z.array(z.unknown()),
  }),
  totalGrupos: z.number().int(),
  criadoEm: z.string(),
});

export const execucaoSchema = resumoSchema.extend({ created: z.boolean() });
export type ExecucaoCriada = z.infer<typeof execucaoSchema>;

export const resultadoItemSchema = z.object({
  id: z.string().min(1), ordinal: z.number().int(), identidade: identidadeSchema,
  // Texto livre: situação nova no servidor não quebra a tela (vira "não reconhecida", em texto).
  status: z.string(), motivo: z.string().nullable(), ladoObservado: z.string().nullable(),
  rfb: money.nullable(), sap: money.nullable(), delta: money.nullable(), efeitoPonte: money.nullable(),
  composicao: z.object({ rfb: z.array(parteSchema), sap: z.array(parteSchema) }),
});
export type ResultadoItem = z.infer<typeof resultadoItemSchema>;

export const paginaSchema = resumoSchema.extend({ itens: z.array(resultadoItemSchema), proximoCursor: z.string().nullable() });
export type PaginaResultados = z.infer<typeof paginaSchema>;

/** Sem Idempotency-Key: a rota é idempotente por conteúdo (ADR 012 D3). */
export function createRun(body: RunBody, signal?: AbortSignal): Promise<ExecucaoCriada> {
  return api("POST", "/v1/conciliacoes", execucaoSchema, body, signal);
}

/**
 * O escopo é obrigatório em toda leitura (sem padrão implícito): raiz e ambiente vêm da URL, como texto. O PA não é
 * parâmetro do contrato; ele é conferido contra o manifesto da execução (runScopeMismatch).
 * O cursor é opaco e vai intacto; o servidor recusa qualquer alteração com 400 CURSOR_INVALID.
 */
export function resultsPath(runId: string, scope: RunScope, cursor: string | undefined, limit = RESULTS_LIMIT): string {
  const query = new URLSearchParams({ environment: scope.ambiente, baseCnpj: scope.raiz, limit: String(limit) });
  if (cursor !== undefined) query.set("cursor", cursor);
  return `/v1/conciliacoes/${encodeURIComponent(runId)}/resultados?${query}`;
}

export function fetchResults(runId: string, scope: RunScope, cursor: string | undefined, signal?: AbortSignal): Promise<PaginaResultados> {
  return api("GET", resultsPath(runId, scope, cursor), paginaSchema, undefined, signal);
}

/** Escopo de uma execução recém-criada (manifesto devolvido pelo servidor), validado como o da URL. */
export function scopeOfRun(escopo: { baseCnpj: string; pa: string }): RunScope {
  return parseRunScope(`?${new URLSearchParams({ raiz: escopo.baseCnpj, pa: escopo.pa })}`);
}

export type ScopeMismatch = { kind: "pa"; runPa: string } | { kind: "raiz"; runRaiz: string };

/** A execução pertence a outro PA (ou, por defesa, a outra raiz) que o selecionado: vazio honesto, sem totais. */
export function runScopeMismatch(escopo: { baseCnpj: string; pa: string }, scope: RunScope): ScopeMismatch | undefined {
  if (escopo.baseCnpj !== scope.raiz) return { kind: "raiz", runRaiz: escopo.baseCnpj };
  if (escopo.pa !== scope.pa) return { kind: "pa", runPa: escopo.pa };
  return undefined;
}

// ---- Linha da tabela ----

export type RunRow = {
  id: string; ordinal: number; chave: string; status: string;
  rfb: string | null; sap: string | null; delta: string | null; itensRfb: number; itensSap: number;
};

export function toRow(item: ResultadoItem): RunRow {
  return {
    id: item.id, ordinal: item.ordinal, chave: item.identidade.chave, status: item.status,
    rfb: item.rfb, sap: item.sap, delta: item.delta,
    itensRfb: item.composicao.rfb.length, itensSap: item.composicao.sap.length,
  };
}

const SITUACAO: Record<string, Situacao> = {
  CONCILIADO: "conciliado", DIVERGENTE: "divergente", SO_RECEITA: "so_receita", SO_SAP: "so_sap",
  COBERTURA_PENDENTE: "cobertura_pendente",
};
const LABEL: Record<string, string> = {
  CONCILIADO: "Conciliado", DIVERGENTE: "Divergente", SO_RECEITA: "Só Receita", SO_SAP: "Só SAP",
  COBERTURA_PENDENTE: "Cobertura pendente", DENTRO_DA_TOLERANCIA: "Dentro da tolerância", AMBIGUO: "Ambíguo",
  NAO_COMPARAVEL: "Não comparável",
};

/** `situacao` presente = selo de conciliação existente (StatusBadge); ausente = selo neutro com a palavra. */
export function statusView(status: string): { situacao?: Situacao; label: string } {
  const situacao = SITUACAO[status];
  const label = LABEL[status] ?? "Situação não reconhecida";
  return situacao ? { situacao, label } : { label };
}

// ---- Erros da leitura ----

export type ResultsFailure =
  | { kind: "notFound" }
  | { kind: "cursor"; message: string; error: ApiError }
  | { kind: "restricted" }
  | { kind: "error"; error: ApiError };

export function classifyResultsError(error: ApiError): ResultsFailure {
  if (error.status === 404) return { kind: "notFound" };
  if (error.status === 403) return { kind: "restricted" };
  if (error.status === 400 && error.code === "CURSOR_INVALID") {
    return { kind: "cursor", error, message: "O marcador de página não vale para esta execução. Volte à primeira página." };
  }
  return { kind: "error", error };
}

// ---- Estado por execução ----

/** `scope` é a chave do escopo (runScopeKey): ambiente, raiz e PA. */
export type ResultsState = {
  runId?: string; scope?: string; cursor?: string; page?: PaginaResultados; loading: boolean; error?: ApiError;
};
export const initialResults: ResultsState = { loading: false };

export type ResultsAction =
  | { type: "load"; runId: string; scope: string; cursor: string | undefined }
  | { type: "loaded"; runId: string; scope: string; cursor: string | undefined; page: PaginaResultados }
  | { type: "failed"; runId: string; scope: string; cursor: string | undefined; error: ApiError }
  | { type: "clear" };

const sameRequest = (state: ResultsState, action: { runId: string; scope: string; cursor: string | undefined }) =>
  action.runId === state.runId && action.scope === state.scope && action.cursor === state.cursor;

/**
 * Trocar de execução ou de escopo (raiz, PA) descarta página e totais anteriores antes do refetch. Resposta que chega
 * para outra execução, outro escopo ou outro cursor (atrasada) é ignorada. Na mesma execução e escopo, o resumo fica
 * visível enquanto a próxima página carrega.
 */
export function resultsReducer(state: ResultsState, action: ResultsAction): ResultsState {
  switch (action.type) {
    case "clear": return initialResults;
    case "load":
      return action.runId === state.runId && action.scope === state.scope
        ? { ...state, cursor: action.cursor, loading: true, error: undefined }
        : { runId: action.runId, scope: action.scope, cursor: action.cursor, loading: true };
    case "loaded":
      if (!sameRequest(state, action)) return state;
      return { runId: action.runId, scope: action.scope, cursor: action.cursor, page: action.page, loading: false };
    case "failed":
      if (!sameRequest(state, action)) return state;
      return { ...state, loading: false, error: action.error };
  }
}

// ---- URL ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
export type RunSearch = { run?: string; cursor?: string };
/** Estado completo da URL: escopo, a lista (execução e cursor) e o detalhe aberto. Sem escopo = escopo padrão. */
export type RunDetailSearch = RunSearch & { resultado?: string; scope?: RunScope };

/** Execução e cursor na URL para sobreviver a reload. Valor fora do formato é descartado; cursor só com execução. */
export function parseRunSearch(search: string): RunSearch {
  const params = new URLSearchParams(search);
  const run = params.get("run");
  const cursor = params.get("cursor");
  if (run === null || !UUID.test(run)) return { run: undefined, cursor: undefined };
  return { run, cursor: cursor !== null && CURSOR.test(cursor) ? cursor : undefined };
}

export function buildRunSearch({ run, cursor, resultado, scope }: RunDetailSearch): string {
  const params = new URLSearchParams(scope ? scopeParams(scope) : []);
  if (run) {
    params.set("run", run);
    if (cursor) params.set("cursor", cursor);
    if (resultado) params.set("resultado", resultado);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export type ResultadoParam = { kind: "none" } | { kind: "ok"; id: string } | { kind: "invalid"; value: string };

/** `?resultado=` só vale como UUID e junto de uma execução válida; o resto é inválido e a tela fecha com aviso. */
export function parseResultadoParam(search: string): ResultadoParam {
  const value = new URLSearchParams(search).get("resultado");
  if (value === null) return { kind: "none" };
  return parseRunSearch(search).run && UUID.test(value) ? { kind: "ok", id: value } : { kind: "invalid", value };
}

/** Abrir o detalhe mantém escopo, execução e cursor: a lista continua na mesma página. */
export function openDetailSearch(search: string, resultado: string): string {
  return buildRunSearch({ ...parseRunSearch(search), scope: parseRunScope(search), resultado });
}

/** Fechar (inclusive por resultado inválido) volta à mesma página: escopo, execução e cursor intactos. */
export function closeDetailSearch(search: string): string {
  return buildRunSearch({ ...parseRunSearch(search), scope: parseRunScope(search) });
}

/** Trocar o escopo mantém a execução selecionada e remove cursor e resultado (o detalhe fecha). */
export function changeScopeSearch(search: string, scope: RunScope): string {
  return buildRunSearch({ run: parseRunSearch(search).run, scope });
}

// ---- Detalhe do resultado (GET /api/v1/resultados/{id}, ADR 012) ----

// Os literais são a garantia: sem NAO_APROVADA, evidência sintética, cobertura injetada e ITEM_ID_INJETADO a resposta
// é "Resposta inesperada". Não há ponteiro de linha SAP nem pista de competência no contrato; a UI não os inventa.
export const detalheSchema = z.object({
  id: z.string().min(1), runId: z.string().min(1),
  aprovacaoFiscal: z.literal("NAO_APROVADA"),
  evidencia: z.object({ tipo: z.literal("SINTETICA_SOFTWARE"), coberturaOrigem: z.literal("INJETADA"), rfb: z.number().int(), sap: z.number().int() }),
  hashResultado: z.string(), criadoEm: z.string(), ordinal: z.number().int(), identidade: identidadeSchema,
  status: z.string(), motivo: z.string().nullable(), ladoObservado: z.string().nullable(),
  rfb: money.nullable(), sap: money.nullable(), delta: money.nullable(), efeitoPonte: money.nullable(),
  linhasRfb: z.array(parteSchema), linhasSap: z.array(parteSchema),
  rastreabilidade: z.literal("ITEM_ID_INJETADO"),
});
export type ResultadoDetalhe = z.infer<typeof detalheSchema>;

export function detailPath(id: string, scope: RunScope): string {
  const query = new URLSearchParams({ environment: scope.ambiente, baseCnpj: scope.raiz });
  return `/v1/resultados/${encodeURIComponent(id)}?${query}`;
}

export function fetchDetail(id: string, scope: RunScope, signal?: AbortSignal): Promise<ResultadoDetalhe> {
  return api("GET", detailPath(id, scope), detalheSchema, undefined, signal);
}

const MOTIVO: Record<string, string> = {
  COBERTURA_NAO_COMPROVADA: "Cobertura não comprovada", ITEM_REPETIDO: "Item repetido na evidência",
  MULTIPLOS_FATOS_RFB: "Mais de um registro da Receita para o mesmo documento",
  MULTIPLOS_ITENS_SEM_REGRA_N1: "Mais de um item do SAP sem regra de agregação",
  METRICA_SEM_EQUIVALENCIA: "Métrica sem equivalência", NATUREZA_SEM_EQUIVALENCIA: "Natureza sem equivalência",
};
const LADO: Record<string, string> = { RFB: "Receita", SAP: "SAP" };
export const RASTREABILIDADE_TEXTO: Record<ResultadoDetalhe["rastreabilidade"], string> = {
  ITEM_ID_INJETADO: "Cada linha mostra o identificador do item declarado na evidência sintética. Não há ponteiro para a linha do SAP nem para o arquivo da Receita.",
};

export type DetailView = {
  id: string; runId: string; ordinal: number; chave: string; identidade: ResultadoDetalhe["identidade"];
  status: ReturnType<typeof statusView>; motivo?: string; ladoObservado?: string;
  rfb: string | null; sap: string | null; delta: string | null; efeitoPonte: string | null;
  linhasRfb: { itemId: string; valor: string }[]; linhasSap: { itemId: string; valor: string }[]; rastreabilidade: string;
};

/** Dinheiro segue como a string do contrato; motivo e lado viram palavras, nunca o código cru. */
export function toDetailView(detail: ResultadoDetalhe): DetailView {
  return {
    id: detail.id, runId: detail.runId, ordinal: detail.ordinal, chave: detail.identidade.chave, identidade: detail.identidade,
    status: statusView(detail.status),
    motivo: detail.motivo === null ? undefined : MOTIVO[detail.motivo] ?? "Motivo não reconhecido",
    ladoObservado: detail.ladoObservado === null ? undefined : LADO[detail.ladoObservado] ?? "Lado não reconhecido",
    rfb: detail.rfb, sap: detail.sap, delta: detail.delta, efeitoPonte: detail.efeitoPonte,
    linhasRfb: detail.linhasRfb, linhasSap: detail.linhasSap, rastreabilidade: RASTREABILIDADE_TEXTO[detail.rastreabilidade],
  };
}

export type DetailFailure = { kind: "notFound" } | { kind: "restricted" } | { kind: "error"; error: ApiError };

export function classifyDetailError(error: ApiError): DetailFailure {
  if (error.status === 404) return { kind: "notFound" };
  if (error.status === 403) return { kind: "restricted" };
  return { kind: "error", error };
}

export type FocusPlan = { kind: "none" } | { kind: "heading" } | { kind: "trigger"; id: string } | { kind: "results" };

/**
 * Foco do detalhe a partir do resultado anterior e do atual na URL. Abrir (ou trocar de resultado) leva ao título do
 * detalhe; trocar o escopo leva ao título dos resultados (a lista é outra); fechar devolve ao botão Detalhe da mesma
 * linha ou, se a linha não está na página, ao título dos resultados.
 */
export function detailFocusPlan(before: string | undefined, current: string | undefined, triggerPresent: boolean,
  scopeChanged = false): FocusPlan {
  if (current && current !== before) return { kind: "heading" };
  if (scopeChanged) return { kind: "results" };
  if (!current && before) return triggerPresent ? { kind: "trigger", id: before } : { kind: "results" };
  return { kind: "none" };
}
