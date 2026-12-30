import { z } from "zod";
import { api, ApiError } from "./api.ts";
import type { PendingId } from "./capabilities.ts";
import { formatInstant } from "./coverage.ts";
import { CASO_AE, type ItemEvidencia } from "./fixtures/conciliacao-caso-ae.ts";
import { formatMoney } from "./money.ts";
import { parseRunScope, type RunScope, scopeParams, type Situacao } from "./url-state.ts";

/**
 * Execução (run) do motor de débitos (SPEC 04A, ADR 012; tela da 05A). Lógica pura e testável: corpo do POST, leitura
 * paginada por cursor opaco, mapeamento para linha de tabela, textos por tipo de run, erros e estado por execução.
 *
 * - A tela cria os dois runs, cada um com o próprio corpo e a própria resposta: o sintético (a fixture A–E injetada,
 *   desacoplada do lote SAP enviado) e o de dados gravados (04A-2b.3; campos, estados e recusas em execucao-gravada.ts).
 *   Nada aqui deriva natureza, modelo, origem, sinal ou cobertura. A lista das execuções fica em execucoes-lista.ts.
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

/** Situações do motor, na ordem dele (cbs/motor_debitos.py). Na URL da tela vão em minúsculas, como em /conciliacoes. */
export const STATUS_RUN = [
  "CONCILIADO", "DIVERGENTE", "DENTRO_DA_TOLERANCIA", "SO_RECEITA", "SO_SAP", "AMBIGUO", "COBERTURA_PENDENTE", "NAO_COMPARAVEL",
] as const;
export type StatusRun = (typeof STATUS_RUN)[number];

const money = z.string().regex(/^-?\d+\.\d{2}$/);
const identidadeSchema = z.object({
  pa: z.string(), natureza: z.string(), modelo: z.string(), origem: z.string(), chave: z.string(), metrica: z.string(),
});
const parteSchema = z.object({ itemId: z.string(), valor: money });

// Os literais são a garantia: tipo e cobertura só valem nos dois pares do contrato; o resto é "Resposta inesperada".
const itensPorLado = { rfb: z.number().int(), sap: z.number().int() };
const evidenciaSinteticaSchema = z.object({ tipo: z.literal("SINTETICA_SOFTWARE"), coberturaOrigem: z.literal("INJETADA"), ...itensPorLado });
const evidenciaGravadaSchema = z.object({ tipo: z.literal("DADOS_GRAVADOS"), coberturaOrigem: z.literal("DERIVADA"), ...itensPorLado });

export const contagensSchema = z.object({
  grupos: z.number().int(), pares: z.number().int(), conciliados: z.number().int(), divergentes: z.number().int(),
  dentroDaTolerancia: z.number().int(), unilaterais: z.number().int(), porStatus: z.record(z.string(), z.number().int()),
});

const resumoSchema = z.object({
  runId: z.string().min(1),
  aprovacaoFiscal: z.literal("NAO_APROVADA"),
  manifesto: z.object({
    escopo: z.object({ ambiente: z.string(), baseCnpj: z.string(), pa: z.string() }), corte: z.string(), layout: z.string(),
    regraVersao: z.string(), tolerancia: money, agregacao: z.record(z.string(), z.string()),
  }),
  hashResultado: z.string(), chaveExecucao: z.string(), entradaSha256: z.string(),
  contagens: contagensSchema,
  ponte: z.object({
    totalSap: money, totalRfb: money, diferencaTotais: money, somaDeltasPares: money, somaSoSap: money, somaSoReceita: money,
    ponteCalculada: money, fecha: z.boolean(), naoElegiveis: z.array(z.unknown()),
  }),
  totalGrupos: z.number().int(),
  criadoEm: z.string(),
});

/** Resposta de cada POST: a criação de um tipo de run recusa a resposta do outro. */
export const execucaoSchema = resumoSchema.extend({ evidencia: evidenciaSinteticaSchema, created: z.boolean() });
export type ExecucaoCriada = z.infer<typeof execucaoSchema>;
export const execucaoGravadaSchema = resumoSchema.extend({ evidencia: evidenciaGravadaSchema, created: z.boolean() });
export type ExecucaoGravadaCriada = z.infer<typeof execucaoGravadaSchema>;

export const resultadoItemSchema = z.object({
  id: z.string().min(1), ordinal: z.number().int(), identidade: identidadeSchema,
  // Texto livre: situação nova no servidor não quebra a tela (vira "não reconhecida", em texto).
  status: z.string(), motivo: z.string().nullable(), ladoObservado: z.string().nullable(),
  rfb: money.nullable(), sap: money.nullable(), delta: money.nullable(), efeitoPonte: money.nullable(),
  composicao: z.object({ rfb: z.array(parteSchema), sap: z.array(parteSchema) }),
});
export type ResultadoItem = z.infer<typeof resultadoItemSchema>;

/** Situação filtrada, com a quantidade e as somas dela na execução inteira. Somas nulas = sem valor ou fora da ponte. */
const filtroSchema = z.object({
  situacao: z.enum(STATUS_RUN), grupos: z.number().int(),
  somas: z.object({ receita: money.nullable(), sap: money.nullable(), efeitoPonte: money.nullable() }),
});

export const paginaSchema = resumoSchema.extend({
  evidencia: z.discriminatedUnion("tipo", [evidenciaSinteticaSchema, evidenciaGravadaSchema]),
  itens: z.array(resultadoItemSchema), proximoCursor: z.string().nullable(),
  filtro: filtroSchema.nullish(),
});
export type PaginaResultados = z.infer<typeof paginaSchema>;

/** Sem Idempotency-Key: a rota é idempotente por conteúdo (ADR 012 D3). */
export function createRun(body: RunBody, signal?: AbortSignal): Promise<ExecucaoCriada> {
  return api("POST", "/v1/conciliacoes", execucaoSchema, body, signal);
}

/** Concilia o que já está gravado até o corte. O corte é obrigatório: sem ele, repetir criaria outra execução. */
export type CorpoGravado = { environment: "demo"; baseCnpj: string; pa: string; corte: string };

export function createRunGravado(body: CorpoGravado, signal?: AbortSignal): Promise<ExecucaoGravadaCriada> {
  return api("POST", "/v1/conciliacoes/dados-gravados", execucaoGravadaSchema, body, signal);
}

/**
 * O escopo é obrigatório em toda leitura (sem padrão implícito): raiz e ambiente vêm da URL, como texto. O PA não é
 * parâmetro do contrato; ele é conferido contra o manifesto da execução (runScopeMismatch).
 * O cursor é opaco e vai intacto; o servidor recusa qualquer alteração com 400 CURSOR_INVALID.
 */
export function resultsPath(runId: string, scope: RunScope, cursor: string | undefined, limit = RESULTS_LIMIT,
  situacao?: StatusRun): string {
  const query = new URLSearchParams({ environment: scope.ambiente, baseCnpj: scope.raiz, limit: String(limit) });
  if (situacao) query.set("situacao", situacao);
  if (cursor !== undefined) query.set("cursor", cursor);
  return `/v1/conciliacoes/${encodeURIComponent(runId)}/resultados?${query}`;
}

/** A página diz de qual filtro ela é. Se não for o pedido, é recusada: as linhas e as somas seriam de outra situação. */
export async function fetchResults(runId: string, scope: RunScope, cursor: string | undefined, signal?: AbortSignal,
  situacao?: StatusRun): Promise<PaginaResultados> {
  const page = await api("GET", resultsPath(runId, scope, cursor, RESULTS_LIMIT, situacao), paginaSchema, undefined, signal);
  if (page.filtro?.situacao !== situacao) throw new ApiError(0, "Resposta inesperada do servidor.");
  return page;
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

// ---- Filtro por situação (SPEC 05B-2) ----

export type Indicador = { status: StatusRun; quantidade: number };

/** Contagens gravadas na execução, só das situações que ela tem. */
export function indicadores({ porStatus }: PaginaResultados["contagens"]): Indicador[] {
  return STATUS_RUN.map((status) => ({ status, quantidade: porStatus[status] ?? 0 })).filter(({ quantidade }) => quantidade > 0);
}

/** `somas` nula = não somado (situação fora da ponte). `fora` = grupos que as somas de Todas não incluem. */
export type ResumoFiltro = {
  grupos: number; somas: { receita: string | null; sap: string | null; efeito: string | null } | null; fora: number;
};
const FORA_DA_PONTE = ["AMBIGUO", "COBERTURA_PENDENTE", "NAO_COMPARAVEL"];

/** Tudo vem do servidor: a ponte, sem filtro, ou o filtro da página. Undefined = a página em memória é de outro filtro. */
export function resumoDoFiltro({ filtro, ponte, totalGrupos, contagens }: PaginaResultados, situacao: StatusRun | undefined): ResumoFiltro | undefined {
  if (filtro?.situacao !== situacao) return undefined;
  if (!filtro) {
    const fora = FORA_DA_PONTE.reduce((soma, status) => soma + (contagens.porStatus[status] ?? 0), 0);
    return { grupos: totalGrupos, somas: { receita: ponte.totalRfb, sap: ponte.totalSap, efeito: ponte.diferencaTotais }, fora };
  }
  const { receita, sap, efeitoPonte } = filtro.somas;
  return { grupos: filtro.grupos, somas: efeitoPonte === null ? null : { receita, sap, efeito: efeitoPonte }, fora: 0 };
}

// ---- Textos por tipo de run ----

export type RunHeader = { titulo: string; selo?: string; descricao?: string; aviso?: { destaque: string; texto: string } };

const HEADER_SEM_RUN: RunHeader = {
  titulo: "Execuções de conciliação",
  descricao: "Crie uma execução sobre os dados gravados, execute o caso de demonstração A–E ou abra uma execução registrada. Abrir uma execução não recalcula nada nem consulta a Receita Federal.",
};
const HEADER_SINTETICO: RunHeader = {
  titulo: "Execução sintética",
  selo: "Evidência de software, não aprovação fiscal",
  descricao: "Executa o motor de conciliação sobre a evidência sintética fixa do caso de demonstração A–E e lista os resultados gravados. Nenhum dado real é usado e nenhuma consulta é feita à Receita Federal.",
  aviso: {
    destaque: "Esta evidência não vem do lote SAP enviado.",
    texto: "Ela é injetada a partir de um conjunto sintético fixo. O vínculo entre o lote SAP e a execução está pendente de decisão do Fiscal.",
  },
};
const HEADER_NEUTRO: RunHeader = { titulo: "Execução de conciliação" };

/** Única versão de regra cujas premissas a tela descreve (REGRA_VERSAO em apps/api/cbs/conciliacao_fontes.py). */
const REGRA_DESCRITA = "debito-apurado-gravado-v1";

function premissas({ regraVersao, tolerancia }: PaginaResultados["manifesto"]): string {
  if (regraVersao !== REGRA_DESCRITA) return `Esta execução usa a regra ${regraVersao}, e esta tela não descreve as premissas dela.`;
  return "Só o débito apurado é comparado. O modelo do SAP vem das posições 21 e 22 da chave, e a origem do SAP é considerada 0. "
    + `Duas ou mais linhas do SAP para o mesmo documento não são somadas: o grupo fica Ambíguo. Tolerância de ${formatMoney(tolerancia)}. `
    + "A cobertura do SAP nunca é considerada completa; por isso, documento presente em um só lado fica em Cobertura pendente. "
    + "Documento com chave fora do formato de 44 dígitos não é comparado: fica Não comparável, fora dos totais da comparação, com o valor registrado no grupo.";
}

/**
 * Cabeçalho pelo tipo do run da URL. A página em memória só vale se for desse run; carregando, em erro ou logo após
 * trocar de run, o texto é neutro, para não descrever um run com o texto de outro.
 */
export function runHeader(run: string | undefined, state: ResultsState): RunHeader {
  if (run === undefined) return HEADER_SEM_RUN;
  const page = state.runId === run ? state.page : undefined;
  if (!page) return HEADER_NEUTRO;
  if (page.evidencia.tipo === "SINTETICA_SOFTWARE") return HEADER_SINTETICO;
  return {
    titulo: "Execução sobre dados gravados",
    selo: "Premissas provisórias, sem aprovação fiscal",
    descricao: "Conciliação dos dados da Receita e do SAP já gravados no ambiente Demonstração, até o corte registrado. Abrir esta tela não recalcula a execução nem consulta a Receita Federal.",
    aviso: { destaque: "Premissas provisórias, não aprovadas.", texto: premissas(page.manifesto) },
  };
}

/** Evidência do resumo em palavras. O corte só aparece no run gravado; no sintético ele é um valor fixo da fixture. */
export function evidenciaView(page: PaginaResultados): { tipo: string; cobertura: string; corte?: string } {
  if (page.evidencia.tipo === "SINTETICA_SOFTWARE") {
    return { tipo: "Sintética, de software", cobertura: "Injetada junto com a evidência sintética" };
  }
  return { tipo: "Dados gravados", cobertura: "Derivada dos dados gravados", corte: `${formatInstant(page.manifesto.corte)} (horário de Brasília)` };
}

/**
 * Contagens em uma frase cujas parcelas somam o total de grupos. Todas saem de `porStatus` (o `unilaterais` do servidor
 * já é SO_RECEITA + SO_SAP); situação que a tela não conhece entra em "em outra situação".
 */
export function contagensTexto({ grupos, porStatus }: PaginaResultados["contagens"]): string {
  const de = (status: string) => porStatus[status] ?? 0;
  const unilaterais = de("SO_RECEITA") + de("SO_SAP");
  const pendentes = de("COBERTURA_PENDENTE");
  const ambiguos = de("AMBIGUO");
  const naoComparaveis = de("NAO_COMPARAVEL");
  const fixas: [number, string][] = [
    [de("CONCILIADO"), de("CONCILIADO") === 1 ? "conciliado" : "conciliados"],
    [de("DIVERGENTE"), de("DIVERGENTE") === 1 ? "divergente" : "divergentes"], [de("DENTRO_DA_TOLERANCIA"), "dentro da tolerância"],
    [unilaterais, unilaterais === 1 ? "presente em um só lado" : "presentes em um só lado"],
  ];
  const eventuais: [number, string][] = [
    [pendentes, "com cobertura pendente"], [ambiguos, ambiguos === 1 ? "ambíguo" : "ambíguos"],
    [naoComparaveis, naoComparaveis === 1 ? "não comparável" : "não comparáveis"],
  ];
  const conhecidos = [...fixas, ...eventuais].reduce((soma, [quantidade]) => soma + quantidade, 0);
  eventuais.push([grupos - conhecidos, "em outra situação"]);
  const partes = [...fixas, ...eventuais.filter(([quantidade]) => quantidade > 0)].map(([quantidade, nome]) => `${quantidade} ${nome}`);
  return `${grupos} ${grupos === 1 ? "grupo" : "grupos"}: ${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}.`;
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
  runId?: string; scope?: string; cursor?: string; situacao?: StatusRun; page?: PaginaResultados; loading: boolean; error?: ApiError;
};
export const initialResults: ResultsState = { loading: false };

type ResultsRequest = { runId: string; scope: string; cursor: string | undefined; situacao?: StatusRun };
export type ResultsAction =
  | { type: "load" } & ResultsRequest
  | { type: "loaded"; page: PaginaResultados } & ResultsRequest
  | { type: "failed"; error: ApiError } & ResultsRequest
  | { type: "clear" };

const sameRequest = (state: ResultsState, action: ResultsRequest) => action.runId === state.runId && action.scope === state.scope
  && action.cursor === state.cursor && action.situacao === state.situacao;

/**
 * Trocar de execução ou de escopo (raiz, PA) descarta página e totais anteriores antes do refetch. Resposta que chega
 * para outra execução, outro escopo, outro cursor ou outro filtro (atrasada) é ignorada. Na mesma execução e escopo, o
 * resumo fica visível enquanto a próxima página carrega; trocar o filtro também, e aí quem mostra as linhas confere de qual
 * filtro é a página (resumoDoFiltro).
 */
export function resultsReducer(state: ResultsState, action: ResultsAction): ResultsState {
  switch (action.type) {
    case "clear": return initialResults;
    case "load":
      return action.runId === state.runId && action.scope === state.scope
        ? { ...state, cursor: action.cursor, situacao: action.situacao, loading: true, error: undefined }
        : { runId: action.runId, scope: action.scope, cursor: action.cursor, situacao: action.situacao, loading: true };
    case "loaded":
      if (!sameRequest(state, action)) return state;
      return { ...state, page: action.page, loading: false };
    case "failed":
      if (!sameRequest(state, action)) return state;
      return { ...state, loading: false, error: action.error };
  }
}

// ---- URL ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
export type RunSearch = { run?: string; cursor?: string; situacao?: StatusRun };
/** Estado completo da URL: escopo, a lista (execução e cursor) e o detalhe aberto. Sem escopo = escopo padrão. */
export type RunDetailSearch = RunSearch & { resultado?: string; scope?: RunScope };

/** Undefined = sem filtro; null = valor que não é uma situação. */
function readSituacao(params: URLSearchParams): StatusRun | null | undefined {
  const value = params.get("situacao");
  return value === null ? undefined : STATUS_RUN.find((status) => status.toLowerCase() === value) ?? null;
}

/** `?situacao=` com valor desconhecido junto de uma execução: a tela remove e avisa. */
export function situacaoInvalida(search: string): boolean {
  return parseRunSearch(search).run !== undefined && readSituacao(new URLSearchParams(search)) === null;
}

/**
 * Execução, filtro e cursor na URL para sobreviver a reload. Valor fora do formato é descartado; filtro e cursor só com
 * execução. O cursor só vale no filtro em que foi emitido, então sai junto com um filtro inválido.
 */
export function parseRunSearch(search: string): RunSearch {
  const params = new URLSearchParams(search);
  const run = params.get("run");
  const cursor = params.get("cursor");
  if (run === null || !UUID.test(run)) return { run: undefined, cursor: undefined };
  const situacao = readSituacao(params);
  return {
    run, cursor: cursor !== null && situacao !== null && CURSOR.test(cursor) ? cursor : undefined, ...(situacao && { situacao }),
  };
}

export function buildRunSearch({ run, cursor, resultado, situacao, scope }: RunDetailSearch): string {
  const params = new URLSearchParams(scope ? scopeParams(scope) : []);
  if (run) {
    params.set("run", run);
    if (situacao) params.set("situacao", situacao.toLowerCase());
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

/** Abrir o detalhe mantém escopo, execução, filtro e cursor: a lista continua na mesma página. */
export function openDetailSearch(search: string, resultado: string): string {
  return buildRunSearch({ ...parseRunSearch(search), scope: parseRunScope(search), resultado });
}

/** Fechar (inclusive por resultado inválido) volta à mesma página: escopo, execução, filtro e cursor intactos. */
export function closeDetailSearch(search: string): string {
  return buildRunSearch({ ...parseRunSearch(search), scope: parseRunScope(search) });
}

/** Cursores das páginas percorridas, até a última aberta pelos botões, com a lista (execução, escopo e filtro) delas. */
export type PaginasAnteriores = { run?: string; scope?: string; situacao?: StatusRun; stack: (string | undefined)[] };

/**
 * Páginas anteriores à exibida. Sai do cursor da URL porque Voltar e Avançar do navegador não passam pelos botões. Página
 * fora do percurso ou de outra lista não tem anterior conhecida. Abrir e fechar o detalhe não muda nada aqui.
 */
export function pilhaDaLista(back: PaginasAnteriores, run: string | undefined, scope: string, situacao: StatusRun | undefined,
  cursor: string | undefined): (string | undefined)[] {
  const mesmaLista = back.run === run && back.scope === scope && back.situacao === situacao;
  return mesmaLista ? back.stack.slice(0, Math.max(0, back.stack.indexOf(cursor))) : [];
}

/** Trocar o escopo mantém a execução selecionada e remove filtro, cursor e resultado (o detalhe fecha). */
export function changeScopeSearch(search: string, scope: RunScope): string {
  return buildRunSearch({ run: parseRunSearch(search).run, scope });
}

// ---- Detalhe do resultado (GET /api/v1/resultados/{id}, ADR 012) ----

// Origem de cada linha do run gravado: as chaves são obrigatórias e vêm todas resolvidas ou todas nulas (não encontrada
// no escopo). Resolvida, só a aba (arquivo CSV) e o ponteiro da Receita podem ser nulos.
const linhaRfbSchema = z.union([
  parteSchema.extend({ batchId: z.string().min(1), ordinal: z.number().int(), sourcePointer: z.string().nullable() }),
  parteSchema.extend({ batchId: z.null(), ordinal: z.null(), sourcePointer: z.null() }),
]);
const linhaSapSchema = z.union([
  parteSchema.extend({ importId: z.string().min(1), ordinal: z.number().int(), sheet: z.string().nullable(), line: z.number().int() }),
  parteSchema.extend({ importId: z.null(), ordinal: z.null(), sheet: z.null(), line: z.null() }),
]);

const detalheBase = z.object({
  id: z.string().min(1), runId: z.string().min(1),
  aprovacaoFiscal: z.literal("NAO_APROVADA"),
  hashResultado: z.string(), criadoEm: z.string(), ordinal: z.number().int(), identidade: identidadeSchema,
  status: z.string(), motivo: z.string().nullable(), ladoObservado: z.string().nullable(),
  rfb: money.nullable(), sap: money.nullable(), delta: money.nullable(), efeitoPonte: money.nullable(),
});
// A rastreabilidade amarra evidência e formato das linhas; combinação cruzada é "Resposta inesperada".
export const detalheSchema = z.discriminatedUnion("rastreabilidade", [
  detalheBase.extend({
    rastreabilidade: z.literal("ITEM_ID_INJETADO"), evidencia: evidenciaSinteticaSchema,
    linhasRfb: z.array(parteSchema), linhasSap: z.array(parteSchema),
  }),
  detalheBase.extend({
    rastreabilidade: z.literal("PONTEIRO_PERSISTIDO"), evidencia: evidenciaGravadaSchema,
    linhasRfb: z.array(linhaRfbSchema), linhasSap: z.array(linhaSapSchema),
  }),
]);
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
  CHAVE_FORA_DO_FORMATO_44: "Chave da Receita fora do formato de 44 dígitos",
};
const LADO: Record<string, string> = { RFB: "Receita", SAP: "SAP" };
export const RASTREABILIDADE_TEXTO: Record<ResultadoDetalhe["rastreabilidade"], string> = {
  ITEM_ID_INJETADO: "Cada linha mostra o identificador do item declarado na evidência sintética. Não há ponteiro para a linha do SAP nem para o arquivo da Receita.",
  PONTEIRO_PERSISTIDO: "Cada linha mostra a origem gravada, quando encontrada: lote, aba e linha do arquivo SAP; lote e ponteiro do arquivo da Receita.",
};
export const ORIGEM_NAO_ENCONTRADA = "Origem não encontrada neste escopo. O valor gravado na execução continua exibido.";

type Linha = z.infer<typeof parteSchema>;
/** `identificador` marca lote e ponteiro, que a tela mostra em mono; aba, linha e ausência são texto comum. */
export type CampoOrigem = { rotulo: string; texto: string; identificador: boolean };
/** `origem` nula = não encontrada neste escopo (ORIGEM_NAO_ENCONTRADA). */
export type LinhaGravada = Linha & { origem: CampoOrigem[] | null };

type DetailBase = {
  id: string; runId: string; ordinal: number; chave: string; identidade: ResultadoDetalhe["identidade"];
  status: ReturnType<typeof statusView>; motivo?: string; ladoObservado?: string;
  rfb: string | null; sap: string | null; delta: string | null; efeitoPonte: string | null;
  rastreabilidade: string; pendencias: PendingId[];
};
export type DetailView = DetailBase & (
  | { fonte: "sintetica"; linhasRfb: Linha[]; linhasSap: Linha[] }
  | { fonte: "gravada"; linhasRfb: LinhaGravada[]; linhasSap: LinhaGravada[] }
);

function origemRfb({ itemId, valor, ...linha }: z.infer<typeof linhaRfbSchema>): LinhaGravada {
  return { itemId, valor, origem: linha.batchId === null ? null : [
    { rotulo: "Lote da Receita", texto: linha.batchId, identificador: true },
    { rotulo: "Ponteiro no arquivo", texto: linha.sourcePointer ?? "Não informado", identificador: linha.sourcePointer !== null },
  ] };
}

function origemSap({ itemId, valor, ...linha }: z.infer<typeof linhaSapSchema>): LinhaGravada {
  return { itemId, valor, origem: linha.importId === null ? null : [
    { rotulo: "Lote SAP", texto: linha.importId, identificador: true },
    { rotulo: "Aba", texto: linha.sheet ?? "Sem aba registrada", identificador: false },
    { rotulo: "Linha do arquivo", texto: String(linha.line), identificador: false },
  ] };
}

/** Dinheiro segue como a string do contrato; motivo e lado viram palavras, nunca o código cru. */
export function toDetailView(detail: ResultadoDetalhe): DetailView {
  const base = {
    id: detail.id, runId: detail.runId, ordinal: detail.ordinal, chave: detail.identidade.chave, identidade: detail.identidade,
    status: statusView(detail.status),
    motivo: detail.motivo === null ? undefined : MOTIVO[detail.motivo] ?? "Motivo não reconhecido",
    ladoObservado: detail.ladoObservado === null ? undefined : LADO[detail.ladoObservado] ?? "Lado não reconhecido",
    rfb: detail.rfb, sap: detail.sap, delta: detail.delta, efeitoPonte: detail.efeitoPonte,
    rastreabilidade: RASTREABILIDADE_TEXTO[detail.rastreabilidade],
  };
  if (detail.rastreabilidade === "ITEM_ID_INJETADO") {
    return { ...base, fonte: "sintetica", linhasRfb: detail.linhasRfb, linhasSap: detail.linhasSap, pendencias: ["origem"] };
  }
  return {
    ...base, fonte: "gravada", linhasRfb: detail.linhasRfb.map(origemRfb), linhasSap: detail.linhasSap.map(origemSap),
    pendencias: [],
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
