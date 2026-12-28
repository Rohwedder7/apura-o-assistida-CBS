import { z } from "zod";
import { api, ApiError } from "./api.ts";
import { contagensSchema, contagensTexto } from "./conciliacoes.ts";
import { formatInstant } from "./coverage.ts";
import { type ErrosGravado, validarCampos } from "./execucao-gravada.ts";
import { type RunScope, runScopeKey } from "./url-state.ts";

/**
 * Lista das execuções registradas de uma raiz e PA (SPEC 04A-2b.4, ADR 012). Lógica pura e testável; o .tsx só dispõe.
 *
 * - A lista tem uma chave: escopo + versão. A versão muda quando uma execução é criada ou o mesmo escopo é reaplicado.
 *   Chave nova = primeira página, sem nada da anterior na tela.
 * - O cursor é opaco, vale só para o escopo em que foi emitido e fica na memória da tela, nunca na URL.
 */
export const LISTA_LIMIT = 10;

const execucaoListadaSchema = z.object({
  runId: z.string().min(1), evidenciaTipo: z.enum(["SINTETICA_SOFTWARE", "DADOS_GRAVADOS"]), corte: z.string(),
  criadoEm: z.string(), totalGrupos: z.number().int(), contagens: contagensSchema,
});
export type ExecucaoListada = z.infer<typeof execucaoListadaSchema>;

export const paginaExecucoesSchema = z.object({
  aprovacaoFiscal: z.literal("NAO_APROVADA"), itens: z.array(execucaoListadaSchema), proximoCursor: z.string().nullable(),
});
export type PaginaExecucoes = z.infer<typeof paginaExecucoesSchema>;

export function listaPath(scope: RunScope, cursor: string | undefined): string {
  const query = new URLSearchParams({ environment: scope.ambiente, baseCnpj: scope.raiz, pa: scope.pa, limit: String(LISTA_LIMIT) });
  if (cursor !== undefined) query.set("cursor", cursor);
  return `/v1/conciliacoes?${query}`;
}

export function fetchExecucoes(scope: RunScope, cursor: string | undefined, signal?: AbortSignal): Promise<PaginaExecucoes> {
  return api("GET", listaPath(scope, cursor), paginaExecucoesSchema, undefined, signal);
}

// ---- Textos ----

export type LinhaExecucao = {
  id: string; curto: string; tipo: string; registrada: string; corte?: string; contagens: string; acao: string;
};

/** O corte só aparece nos dados gravados; no caso A–E ele é um valor fixo da evidência sintética. */
export function linhaExecucao({ runId, evidenciaTipo, corte, criadoEm, contagens }: ExecucaoListada): LinhaExecucao {
  const curto = runId.slice(0, 8);
  const gravada = evidenciaTipo === "DADOS_GRAVADOS";
  const registrada = formatInstant(criadoEm);
  return {
    id: runId, curto, tipo: gravada ? "Dados gravados" : "Sintética, de software",
    registrada: `Registrada em ${registrada}`, corte: gravada ? `Corte ${formatInstant(corte)} (horário de Brasília)` : undefined,
    contagens: contagensTexto(contagens), acao: ` a execução ${curto}, registrada em ${registrada}`,
  };
}

export const quantidadeNaPagina = (n: number) => n === 1 ? "1 execução nesta página" : `${n} execuções nesta página`;

// ---- Escopo digitado ----

/** Raiz e PA com as mesmas regras e textos da criação do run gravado. */
export function validarEscopo(raiz: string, pa: string): { scope: RunScope } | { erros: ErrosGravado } {
  const lido = validarCampos({ raiz, pa, corte: "", corteIncompleto: false });
  return "erros" in lido ? lido : { scope: { ambiente: "demo", raiz: lido.pedido.raiz, pa: lido.pedido.pa } };
}

// ---- Erros da leitura ----

export type FalhaDaLista = { kind: "restrito" } | { kind: "cursor"; error: ApiError } | { kind: "erro"; error: ApiError };

export function classificarErro(error: ApiError): FalhaDaLista {
  const { status, code, correlationId } = error;
  if (status === 403 || status === 404) return { kind: "restrito" };
  if (status === 400 && code === "CURSOR_INVALID") {
    return { kind: "cursor", error: new ApiError(400, "O marcador de página não vale para esta lista. Volte à primeira página.", {},
      { code, correlationId }) };
  }
  return { kind: "erro", error };
}

// ---- Estado por chave ----

export const chaveLista = (scope: RunScope, versao: number) => `${runScopeKey(scope)}|${versao}`;

export type ListaState = { chave?: string; cursor?: string; page?: PaginaExecucoes; loading: boolean; error?: ApiError };
export const listaInicial: ListaState = { loading: true };

type Pedido = { chave: string; cursor: string | undefined };
export type ListaAction = Pedido & ({ type: "load" } | { type: "loaded"; page: PaginaExecucoes } | { type: "failed"; error: ApiError });

/** Resposta de outra chave ou de outro cursor (atrasada) é ignorada; na mesma chave, a página fica visível até a próxima. */
export function listaReducer(state: ListaState, action: ListaAction): ListaState {
  const { chave, cursor } = action;
  if (action.type === "load") {
    return chave === state.chave ? { ...state, cursor, loading: true, error: undefined } : { chave, cursor, loading: true };
  }
  if (chave !== state.chave || cursor !== state.cursor) return state;
  return action.type === "loaded" ? { chave, cursor, page: action.page, loading: false } : { ...state, loading: false, error: action.error };
}

/** O estado só vale para a própria chave: logo após a troca, antes do carregamento, a tela já aparece carregando. */
export const listaDe = (state: ListaState, chave: string): ListaState => state.chave === chave ? state : listaInicial;

export type Posicao = { chave: string; cursor: string | undefined; anteriores: (string | undefined)[] };

export const primeiraPagina = (chave: string): Posicao => ({ chave, cursor: undefined, anteriores: [] });
export const posicaoDe = (posicao: Posicao, chave: string): Posicao => posicao.chave === chave ? posicao : primeiraPagina(chave);
export const proximaPagina = ({ chave, cursor, anteriores }: Posicao, proximo: string): Posicao =>
  ({ chave, cursor: proximo, anteriores: [...anteriores, cursor] });
export const paginaAnterior = ({ chave, anteriores }: Posicao): Posicao =>
  ({ chave, cursor: anteriores[anteriores.length - 1], anteriores: anteriores.slice(0, -1) });
