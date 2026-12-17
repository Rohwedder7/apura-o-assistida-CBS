/**
 * Relatórios e conciliação de CBS por documento (SPEC 05H, ADR 014). Lógica pura e testável: estado na URL,
 * consultas a /api/v1/relatorios, schemas zod, rótulos e textos de valor. Nenhuma regra fiscal: situações, totais e
 * composição vêm do FastAPI. Dinheiro é string decimal; a conferência indicador x composição é em centavos (bigint).
 * Chave e CNPJ são texto. Com dados reais, chave e parceiro na URL precisam de revisão (aparecem em logs).
 */
import { z } from "zod";
import { api } from "./api.ts";
import { formatMoney, isDecimal, parseCents } from "./money.ts";

export const VISOES = ["creditos", "debitos", "saldo", "conciliacao"] as const;
export type Visao = (typeof VISOES)[number];
export type Operacao = "entrada" | "saida";
export const SITUACOES_APURACAO = ["conciliado", "divergente", "so_receita", "so_sap", "cobertura_pendente", "ambiguo", "nao_comparavel"] as const;
export const SITUACOES_APROPRIACAO = ["apropriacao_conciliada", "apropriacao_divergente", "apropriacao_nao_informada"] as const;
const SITUACOES: readonly string[] = [...SITUACOES_APURACAO, ...SITUACOES_APROPRIACAO];

export const VISAO_LABEL: Record<Visao, string> = {
  creditos: "Créditos", debitos: "Débitos", saldo: "Saldo da apuração", conciliacao: "Conciliação Receita × SAP",
};
const OPERACAO_FORCADA: Partial<Record<Visao, Operacao>> = { creditos: "entrada", debitos: "saida" };

/** Indicadores por visão (espelho do servidor, só para normalizar a URL); a operação de cada um. */
const CREDITOS = ["credito_apurado", "credito_excedente", "credito_apropriado", "credito_a_apropriar", "credito_suspenso",
  "credito_inapropriavel", "credito_prescrito", "credito_utilizado", "credito_inutilizavel", "credito_restabelecido",
  "credito_saldo", "credito_pedido_ressarcimento"];
const DEBITOS = ["debito_apurado", "debito_extinto", "debito_suspenso", "debito_saldo", "debito_excedente", "debito_inexigivel",
  "debito_pgto_antecipado"];
export const VISAO_INDICADORES: Record<Visao, readonly string[]> = {
  creditos: CREDITOS, debitos: DEBITOS, saldo: ["debito_saldo", "credito_saldo"],
  conciliacao: ["credito_apurado", "entrada_sap_cbs", "entrada_delta", "credito_apropriado", "apropriacao_sap", "apropriacao_delta",
    "debito_apurado", "saida_sap_cbs", "saida_delta"],
};
const operacaoDoIndicador = (id: string): Operacao =>
  id.startsWith("credito_") || id.startsWith("entrada_") || id.startsWith("apropriacao_") ? "entrada" : "saida";

export function isIndicatorOf(visao: Visao, id: string): boolean {
  return VISAO_INDICADORES[visao].includes(id);
}

// ---- estado na URL ----

/** SPEC 06E: demo (simulador) ou ambiente real com lotes gravados (escolhido no seletor, sempre lido do banco). */
export const AMBIENTES_REL = ["demo", "homologacao", "producao"] as const;
export type AmbienteRel = (typeof AMBIENTES_REL)[number];
export const AMBIENTE_REL_LABEL: Record<AmbienteRel, string> = {
  demo: "Demonstração", homologacao: "Produção Restrita (QAS)", producao: "Produção",
};

export type RelState = {
  ambiente: AmbienteRel; visao: Visao; raiz: string; pa: string; operacao?: Operacao; parceiro?: string; chave?: string; nota?: string;
  situacao?: string; indicador?: string; pagina: number; doc?: string;
};
export type RelFilters = Pick<RelState, "operacao" | "parceiro" | "chave" | "nota" | "situacao">;
export const DEFAULT_REL: RelState = { ambiente: "demo", visao: "creditos", raiz: "00123456", pa: "2026-08", pagina: 1 };

const RAIZ = /^[0-9A-Z]{8}$/;
const PA = /^20[2-9]\d-(0[1-9]|1[0-2])$/;
const PARCEIRO = /^[0-9A-Z]{1,14}$/;
const CHAVE = /^[A-Za-z0-9._:-]{1,100}$/;
const NOTA = /^[0-9]{1,9}$/;
const INDICADOR = /^[a-z_]{1,40}$/;
const PAGINA = /^[1-9]\d{0,4}$/;
const DOC = /^[0-9a-f]{32}$/;
const ok = (value: string | null | undefined, pattern: RegExp) => (value != null && pattern.test(value) ? value : undefined);

/** Remove o que a visão não admite (operação forçada, apropriação em débito, indicador de outra visão ou operação). */
function normalize(state: RelState): RelState {
  const forcada = OPERACAO_FORCADA[state.visao];
  const operacao = forcada ? undefined : state.operacao;
  const efetiva = forcada ?? operacao;
  let { situacao, indicador } = state;
  if (situacao && (!SITUACOES.includes(situacao) || ((SITUACOES_APROPRIACAO as readonly string[]).includes(situacao) && efetiva === "saida"))) situacao = undefined;
  if (indicador && (!isIndicatorOf(state.visao, indicador) || (efetiva && operacaoDoIndicador(indicador) !== efetiva))) indicador = undefined;
  const next: RelState = { ...state, operacao, situacao, indicador };
  for (const key of Object.keys(next) as (keyof RelState)[]) if (next[key] === undefined) delete next[key];
  return next;
}

export function parseRelSearch(search: string): { state: RelState; canonical: string } {
  const params = new URLSearchParams(search);
  const visao = params.get("visao");
  const operacao = params.get("operacao");
  const pagina = params.get("pagina");
  const ambiente = params.get("ambiente");
  const state = normalize({
    ambiente: (AMBIENTES_REL as readonly string[]).includes(ambiente ?? "") ? (ambiente as AmbienteRel) : DEFAULT_REL.ambiente,
    visao: (VISOES as readonly string[]).includes(visao ?? "") ? (visao as Visao) : DEFAULT_REL.visao,
    raiz: ok(params.get("raiz"), RAIZ) ?? DEFAULT_REL.raiz,
    pa: ok(params.get("pa"), PA) ?? DEFAULT_REL.pa,
    operacao: operacao === "entrada" || operacao === "saida" ? operacao : undefined,
    parceiro: ok(params.get("parceiro"), PARCEIRO),
    chave: ok(params.get("chave"), CHAVE),
    nota: ok(params.get("nota"), NOTA),
    situacao: params.get("situacao") ?? undefined,
    indicador: ok(params.get("indicador"), INDICADOR),
    pagina: pagina !== null && PAGINA.test(pagina) ? Number.parseInt(pagina, 10) : 1,
    doc: ok(params.get("doc"), DOC),
  });
  return { state, canonical: buildRelSearch(state) };
}

export function buildRelSearch(state: RelState): string {
  const params = new URLSearchParams();
  if (state.visao !== DEFAULT_REL.visao) params.set("visao", state.visao);
  if (state.raiz !== DEFAULT_REL.raiz) params.set("raiz", state.raiz);
  if (state.pa !== DEFAULT_REL.pa) params.set("pa", state.pa);
  for (const key of ["operacao", "parceiro", "chave", "nota", "situacao", "indicador"] as const) {
    const value = state[key];
    if (value) params.set(key, value);
  }
  if (state.pagina > 1) params.set("pagina", String(state.pagina));
  if (state.doc) params.set("doc", state.doc);
  if (state.ambiente !== DEFAULT_REL.ambiente) params.set("ambiente", state.ambiente);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const selectIndicatorState = (state: RelState, indicador: string): RelState =>
  normalize({ ...state, indicador, pagina: 1, doc: undefined });
export const applyFiltersState = (state: RelState, filters: RelFilters & { raiz?: string; pa?: string }): RelState =>
  normalize({ ...state, raiz: filters.raiz ?? state.raiz, pa: filters.pa ?? state.pa, operacao: filters.operacao,
    parceiro: filters.parceiro, chave: filters.chave, nota: filters.nota, situacao: filters.situacao, pagina: 1, doc: undefined });
export const changeVisaoState = (state: RelState, visao: Visao): RelState =>
  normalize({ ...state, visao, indicador: undefined, pagina: 1, doc: undefined });
export const clearFiltersState = (state: RelState): RelState =>
  ({ ambiente: state.ambiente, visao: state.visao, raiz: state.raiz, pa: state.pa, indicador: state.indicador, pagina: 1 });
/** Trocar de ambiente zera filtros, indicador, página e detalhe (os documentos de um ambiente não existem no outro). */
export const changeAmbienteState = (state: RelState, ambiente: AmbienteRel): RelState =>
  ({ ambiente, visao: state.visao, raiz: state.raiz, pa: state.pa, pagina: 1 });
export const openDocState = (state: RelState, doc: string): RelState => ({ ...state, doc });
export const closeDocState = (state: RelState): RelState => ({ ...state, doc: undefined });

// SPEC 05I · P2: os botões com aria-pressed alternam; pressionar de novo desfaz a seleção.
export const toggleIndicatorState = (state: RelState, indicador: string): RelState =>
  state.indicador === indicador ? { ...state, indicador: undefined, pagina: 1, doc: undefined } : selectIndicatorState(state, indicador);
export const toggleSituacaoState = (state: RelState, situacao: string): RelState =>
  applyFiltersState(state, { ...state, situacao: state.situacao === situacao ? undefined : situacao });
export const toggleDocState = (state: RelState, doc: string): RelState =>
  state.doc === doc ? closeDocState(state) : openDocState(state, doc);
/** Identidade do formulário de filtros: visão, escopo e filtros; abrir detalhe, paginar ou escolher indicador não o recria. */
export const filtersFormKey = (state: RelState) =>
  `${state.visao}|${buildRelSearch({ ...state, doc: undefined, pagina: 1, indicador: undefined })}`;
const FIELD_ORDER = ["parceiro", "chave", "nota"] as const;
/** Primeiro campo inválido na ordem visual do formulário (recebe o foco ao aplicar). */
export const firstInvalidField = (errors: Record<string, string>) => FIELD_ORDER.find((name) => errors[name]);
export const pageState = (state: RelState, pagina: number): RelState => ({ ...state, pagina, doc: undefined });

export const hasFilters = (state: RelState) => Boolean(state.operacao || state.parceiro || state.chave || state.nota || state.situacao);

// ---- consultas ----

function scopeParams(state: RelState): URLSearchParams {
  return new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, pa: state.pa });
}

function filterParams(state: RelState): URLSearchParams {
  const params = scopeParams(state);
  params.set("visao", state.visao);
  for (const key of ["operacao", "parceiro", "chave", "nota", "situacao"] as const) {
    const value = state[key];
    if (value) params.set(key, value);
  }
  return params;
}

export const resumoPath = (state: RelState) => `/v1/relatorios/resumo?${filterParams(state)}`;
export function documentosPath(state: RelState, tamanho: number): string {
  const params = filterParams(state);
  if (state.indicador) params.set("indicador", state.indicador);
  params.set("pagina", String(state.pagina));
  params.set("tamanho", String(tamanho));
  return `/v1/relatorios/documentos?${params}`;
}
export const detalhePath = (state: RelState, doc: string) => `/v1/relatorios/documentos/${encodeURIComponent(doc)}?${scopeParams(state)}`;
export const escoposPath = (ambiente: AmbienteRel) => `/v1/relatorios/escopos?environment=${ambiente}`;
export const ambientesPath = () => "/v1/relatorios/ambientes";
/** Identidade da lista: tudo menos o detalhe aberto (abrir/fechar o detalhe não recarrega a lista). */
export const listKey = (state: RelState) => documentosPath({ ...state, doc: undefined }, 0);
export const summaryKey = (state: RelState) => resumoPath(state);

// ---- schemas ----

const money = z.string().refine(isDecimal, "decimal");
const code = z.string().regex(/^[A-Z0-9_]{1,64}$/);
const lado = z.strictObject({
  situacao: z.enum(["COMPLETA", "INCOMPLETA", "NAO_IMPORTADA"]), motivos: z.array(code),
  origem: z.enum(["PERSISTIDA_NO_BANCO", "DECLARADA_PELO_CENARIO_SINTETICO", "SEM_FONTE_SAP"]),
});
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const loteId = z.string().regex(/^[0-9a-f-]{36}$/);
const loteFeedSchema = z.strictObject({
  loteId, sha256, versao: z.number().int().positive(), schemaVersion: z.string(), capturedAt: z.string(), generatedAt: z.string(),
});
/**
 * SPEC 06E: rótulo, código e ambiente da procedência andam juntos; demonstração é sempre "Simulador" (nunca "Receita
 * Federal") e o ambiente da procedência tem de ser o do contexto. Qualquer outra combinação é recusada pela tela.
 */
const procedenciaReceitaSchema = z.union([
  z.strictObject({ rotulo: z.literal("Simulador (demonstração)"), codigo: z.literal("SIMULADOR"), ambiente: z.literal("demo") }),
  z.strictObject({ rotulo: z.literal("Receita Federal · Produção Restrita (QAS)"), codigo: z.literal("RECEITA_FEDERAL"),
    ambiente: z.literal("homologacao") }),
  z.strictObject({ rotulo: z.literal("Receita Federal · Produção"), codigo: z.literal("RECEITA_FEDERAL"), ambiente: z.literal("producao") }),
]);
const feedsSchema = z.strictObject({ DEBITOS: loteFeedSchema.nullable(), CREDITOS: loteFeedSchema.nullable() });
const procedenciaSchema = z.strictObject({
  receita: z.strictObject({
    rotulo: z.string(), codigo: z.enum(["SIMULADOR", "RECEITA_FEDERAL"]), ambiente: z.enum(AMBIENTES_REL), feeds: feedsSchema,
  }).refine(({ feeds: _feeds, ...rest }) => procedenciaReceitaSchema.safeParse(rest).success, "procedência incoerente"),
  sap: z.union([
    z.strictObject({ rotulo: z.literal("SAP (cenário sintético)"), codigo: z.literal("SINTETICA_SOFTWARE") }),
    z.strictObject({ rotulo: z.literal("SAP não disponível"), codigo: z.literal("NAO_DISPONIVEL") }),
  ]),
});
const ladoPorOperacao = z.strictObject({ entrada: lado, saida: lado });
export const contextoSchema = z.strictObject({
  environment: z.enum(AMBIENTES_REL), baseCnpj: z.string().regex(RAIZ), pa: z.string().regex(PA), corte: z.string(),
  evidencia: z.enum(["SINTETICA_SOFTWARE", "RECEITA_SEM_SAP"]), aprovacaoFiscal: z.literal("NAO_APROVADA"),
  regras: z.strictObject({ agregacao: z.string(), aprovacaoAgregacao: z.literal("NAO_APROVADA"), tolerancia: money }),
  cobertura: z.strictObject({ receita: ladoPorOperacao, sap: ladoPorOperacao, origem: z.literal("POR_FONTE") }),
  procedencia: procedenciaSchema,
}).refine((ctx) => ctx.procedencia.receita.ambiente === ctx.environment
  && (ctx.environment === "demo") === (ctx.evidencia === "SINTETICA_SOFTWARE")
  && (ctx.environment === "demo") === (ctx.procedencia.sap.codigo === "SINTETICA_SOFTWARE"), "ambiente incoerente");
export type Contexto = z.infer<typeof contextoSchema>;

const indicadorSchema = z.strictObject({
  id: z.string().regex(INDICADOR), rotulo: z.string(), grupo: z.string(), operacao: z.enum(["entrada", "saida"]),
  fonte: z.enum(["RECEITA", "SAP", "APLICACAO"]), valor: money.nullable(), documentos: z.number().int().nonnegative(),
  semValor: z.number().int().nonnegative(), omitidosZero: z.number().int().nonnegative(), parcial: z.boolean(),
  origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"), campo: z.string(), formula: z.string(), ressalvas: z.array(code),
});
export type IndicadorResumo = z.infer<typeof indicadorSchema>;
const semAtributoSchema = z.strictObject({ parceiro: z.number().int(), nota: z.number().int() });

export const resumoSchema = z.strictObject({
  contexto: contextoSchema, visao: z.enum(VISOES), recorte: z.enum(["PERIODO_COMPLETO", "RECORTE_FILTRADO"]),
  indicadores: z.array(indicadorSchema),
  contagens: z.strictObject({ apuracao: z.record(z.string(), z.number().int()), apropriacao: z.record(z.string(), z.number().int()) }),
  semAtributo: semAtributoSchema,
});
export type Resumo = z.infer<typeof resumoSchema>;

const situacaoSchema = z.strictObject({
  status: z.string(), motivo: code.nullable(), ladoObservado: z.enum(["RECEITA", "SAP"]).nullable(),
  receita: money.nullable(), sap: money.nullable(), delta: money.nullable(),
});
export type SituacaoDoc = z.infer<typeof situacaoSchema>;
const estagioSchema = z.strictObject({ valor: money, origemValor: z.enum(["INFORMADO", "OMITIDO_ZERO"]) });
export type Estagios = Record<string, z.infer<typeof estagioSchema>>;
const itemBase = {
  docId: z.string().regex(DOC), operacao: z.enum(["entrada", "saida"]), chave: z.string().min(1).max(100),
  numero: z.strictObject({ valor: z.string().regex(/^\d{1,10}$/), origem: z.enum(["SAP", "DERIVADO_DA_CHAVE"]) }).nullable(),
  parceiro: z.strictObject({ papel: z.enum(["FORNECEDOR", "CLIENTE"]), cnpj: z.string().regex(/^[0-9A-Z]{12}\d{2}$/), origem: z.enum(["SAP", "DERIVADO_DA_CHAVE"]) }).nullable(),
  parceiroMotivo: code.nullable(),
  apuracao: situacaoSchema, apropriacao: situacaoSchema.nullable(), estagios: z.record(z.string(), estagioSchema),
  quantidadeLinhasSap: z.number().int().nonnegative(),
};
const itemSchema = z.strictObject({ ...itemBase, contribuicao: money.nullable() });
export type DocItem = z.infer<typeof itemSchema>;

export const documentosSchema = z.strictObject({
  contexto: contextoSchema, indicador: z.string().nullable(), valorComposicao: money.nullable(), total: z.number().int().nonnegative(),
  pagina: z.number().int().positive(), tamanho: z.number().int().positive(), totalPaginas: z.number().int().positive(),
  itens: z.array(itemSchema), semAtributo: semAtributoSchema,
});
export type Documentos = z.infer<typeof documentosSchema>;

export const detalheSchema = z.strictObject({
  ...itemBase, contexto: contextoSchema,
  estagiosReceita: z.array(z.strictObject({
    metrica: z.string(), rotulo: z.string(), grupo: z.string(), campo: z.string(), valor: money,
    origemValor: z.enum(["INFORMADO", "OMITIDO_ZERO"]), origem: z.number().int(), modelo: z.number().int(), ponteiro: z.string(),
  })),
  registrosReceita: z.array(z.strictObject({
    origem: z.number().int(), modelo: z.number().int(), emissao: z.string().nullable(), registro: z.string().nullable(), atualizacao: z.string(),
    lote: z.strictObject({ loteId, sha256, capturedAt: z.string() }).nullable(),
  })),
  linhasSap: z.array(z.strictObject({
    itemId: z.string(), numeroNf: z.string().nullable(), cnpjParceiro: z.string().nullable(), valorCbs: money,
    creditoApropriado: money.nullable(), referencia: z.string().regex(/^\/linhas\/\d+$/),
  })),
  somaLinhasSap: money.nullable(),
  evidencia: z.strictObject({
    receita: z.strictObject({
      tipo: z.literal("LOTE_PERSISTIDO_NO_BANCO"), sha256, versaoEsquema: z.string(), geradoEm: z.string(), loteId,
      versao: z.number().int().positive(), capturadoEm: z.string(),
      procedencia: procedenciaReceitaSchema,
    }).nullable(),
    sap: z.strictObject({ layout: z.literal("sap-rel-1"), sha256: z.string().regex(/^[0-9a-f]{64}$/), corte: z.string(), homologacaoApropriacao: z.string().nullable() }).nullable(),
  }),
});
export type Detalhe = z.infer<typeof detalheSchema>;

export const escoposSchema = z.strictObject({
  matrizes: z.array(z.strictObject({ baseCnpj: z.string().regex(RAIZ), pas: z.array(z.string().regex(PA)) })),
});
export type Escopos = z.infer<typeof escoposSchema>;

export const ambientesSchema = z.strictObject({
  ambientes: z.array(z.strictObject({ environment: z.enum(AMBIENTES_REL), rotulo: z.string(), fonte: z.string() })),
});
export type Ambientes = z.infer<typeof ambientesSchema>;
export const fetchAmbientes = (signal?: AbortSignal) => api("GET", ambientesPath(), ambientesSchema, undefined, signal);
export const fetchEscopos = (ambiente: AmbienteRel, signal?: AbortSignal) =>
  api("GET", escoposPath(ambiente), escoposSchema, undefined, signal);
export const fetchResumo = (state: RelState, signal?: AbortSignal) => api("GET", resumoPath(state), resumoSchema, undefined, signal);
export const PAGE_SIZE = 10;
export const fetchDocumentos = (state: RelState, signal?: AbortSignal) =>
  api("GET", documentosPath(state, PAGE_SIZE), documentosSchema, undefined, signal);
export const fetchDetalhe = (state: RelState, doc: string, signal?: AbortSignal) =>
  api("GET", detalhePath(state, doc), detalheSchema, undefined, signal);

// ---- textos ----

/** null = sem registro/linha ("Não informado"); ambíguo = não somado; omitido = zero por omissão na fonte, visível. */
export function valueText(value: string | null, flags: { omitido?: boolean; ambiguo?: boolean } = {}): string {
  if (value === null) return flags.ambiguo ? "Não somado (ambíguo)" : "Não informado";
  return flags.omitido ? `${formatMoney(value)} (omitido na fonte)` : formatMoney(value);
}

/** O total do indicador fecha com a soma da composição devolvida pelo servidor (centavos exatos). */
export function compositionCloses(indicador: string | null, composicao: string | null): boolean {
  if (indicador === null || composicao === null) return indicador === composicao;
  return parseCents(indicador) === parseCents(composicao);
}

const PENDENTES: [string, string][] = [
  ["CREDITO_A_APROPRIAR", "A apropriar"], ["CREDITO_SUSPENSO", "Suspenso"], ["CREDITO_INAPROPRIAVEL", "Inapropriável"],
  ["CREDITO_PRESCRITO", "Prescrito"],
];
/** Estágios oficiais diferentes de zero entre os não liberados; senão "Não informada pela Receita". */
export function classificacaoOficial(estagios: Estagios): string {
  const ativos = PENDENTES.filter(([metric]) => {
    const item = estagios[metric];
    return item !== undefined && parseCents(item.valor) !== 0n;
  }).map(([, label]) => label);
  return ativos.length ? ativos.join(", ") : "Não informada pela Receita";
}

const SITUACAO_LABEL: Record<string, string> = {
  conciliado: "Conciliado", divergente: "Divergente", so_receita: "Só Receita", so_sap: "Só SAP",
  cobertura_pendente: "Cobertura pendente", ambiguo: "Ambíguo", nao_comparavel: "Não comparável",
  apropriacao_conciliada: "Apropriação conciliada", apropriacao_divergente: "Apropriação divergente",
  apropriacao_nao_informada: "Apropriação SAP não informada",
};
export const situacaoLabel = (status: string) => SITUACAO_LABEL[status] ?? "Situação não reconhecida";

const MOTIVO_LABEL: Record<string, string> = {
  SAP_ITEM_REPETIDO: "O mesmo item aparece repetido no SAP; não é somado",
  SAP_ATRIBUTOS_DIVERGENTES: "Linhas do SAP com número ou parceiro diferentes para a mesma chave",
  MULTIPLOS_FATOS_RFB: "Mais de um registro da Receita para a mesma chave",
  CONFLITO_VERSAO: "Versões divergentes da Receita com a mesma data de atualização; fica fora dos totais",
  ORIGEM_SEM_REGRA: "Origem do documento sem regra de comparação aprovada",
  COBERTURA_RECEITA_INCOMPLETA: "A coleta da Receita está incompleta para esta natureza",
  COBERTURA_SAP_INCOMPLETA: "O SAP não foi importado ou está incompleto para esta natureza",
  APROPRIACAO_SAP_NAO_INFORMADA: "Apropriação SAP não informada",
  APROPRIACAO_PARCIAL_NAS_LINHAS: "Só parte das linhas do SAP informa a apropriação; o parcial não é somado",
  CORTE_DIFERENTE: "O lote SAP tem corte diferente do escopo",
};
export const motivoLabel = (motivo: string) => MOTIVO_LABEL[motivo] ?? "Motivo não reconhecido";

// ---- SPEC 05I: procedência, cobertura persistida e parceiro ----

export const shortSha = (sha: string) => sha.slice(0, 12);
export function procedenciaReceita(contexto: Contexto) {
  const { rotulo, feeds } = contexto.procedencia.receita;
  return { rotulo, feeds: (["DEBITOS", "CREDITOS"] as const).map((feed) => ({ feed, lote: feeds[feed] })) };
}
const COBERTURA_MOTIVO_LABEL: Record<string, string> = {
  SEM_BASELINE: "sem baseline revisado", SEM_DECLARACAO: "sem declaração de cobertura",
  CADEIA_NAO_VERIFICADA: "cadeia de lotes não verificada", COLETA_RECEITA_PARCIAL: "coleta parcial",
  PARCIAL: "coleta parcial", INDETERMINADA: "indeterminada",
};
/** Texto honesto quando a Receita persistida não está declarada completa (a ingestão nunca declara COMPLETA). */
export function coberturaReceitaAviso(contexto: Contexto): string | null {
  const lados = [contexto.cobertura.receita.entrada, contexto.cobertura.receita.saida];
  if (lados.every((lado) => lado.situacao === "COMPLETA")) return null;
  const motivos = [...new Set(lados.flatMap((lado) => lado.motivos))].map((m) => COBERTURA_MOTIVO_LABEL[m] ?? "motivo não reconhecido");
  return `Cobertura da Receita não declarada completa (${motivos.join(", ") || "sem motivo informado"}). Notas presentes de um só lado ficam pendentes.`;
}
export const parceiroOrigemTexto = (origem: "SAP" | "DERIVADO_DA_CHAVE") =>
  origem === "SAP" ? "informado pelo SAP" : "derivado da chave de acesso";
const PARCEIRO_MOTIVO_LABEL: Record<string, string> = {
  SAIDA_SEM_DESTINATARIO_NA_CHAVE: "a chave de saída só traz o emitente (a própria empresa), não o destinatário",
  CHAVE_FORA_DO_FORMATO_44: "chave fora do formato de 44 dígitos",
  MODELO_SEM_REGRA_CONFIRMADA: "modelo do documento sem regra confirmada pelo Fiscal",
  MODELO_DIVERGENTE_DA_CHAVE: "modelo informado pela Receita difere do modelo da chave",
  EMITENTE_INVALIDO_NA_CHAVE: "emitente da chave não é um CNPJ",
  EMITENTE_E_A_PROPRIA_EMPRESA: "o emitente da chave é a própria empresa",
  SAP_PARCEIROS_DIVERGENTES: "linhas do SAP com parceiros diferentes",
};
export const parceiroMotivoLabel = (motivo: string) => PARCEIRO_MOTIVO_LABEL[motivo] ?? "Motivo não reconhecido";

export const COBERTURA_LABEL: Record<string, string> = { COMPLETA: "Completa", INCOMPLETA: "Incompleta", NAO_IMPORTADA: "Não importada" };
export const ORIGEM_DADO_LABEL: Record<string, string> = { SAP: "informado pelo SAP", DERIVADO_DA_CHAVE: "derivado da chave" };
export const FONTE_LABEL: Record<string, string> = { RECEITA: "Receita", SAP: "SAP", APLICACAO: "Calculado pela aplicação" };
export const RESSALVA_LABEL: Record<string, string> = {
  INCLUI_REGISTROS_SEM_REGRA: "Inclui registros da Receita sem regra aprovada (mais de um registro ou origem diferente de 0).",
  AGREGACAO_N1_NAO_APROVADA: "Soma itens distintos do SAP por chave (regra N:1 não aprovada pelo Fiscal).",
};

export function describeRelFilters(state: RelState): string[] {
  const parts: string[] = [];
  if (state.operacao) parts.push(state.operacao === "entrada" ? "entradas" : "saídas");
  if (state.parceiro) parts.push(`parceiro contém ${state.parceiro}`);
  if (state.chave) parts.push(`chave contém ${state.chave}`);
  if (state.nota) parts.push(`nota ${state.nota}`);
  if (state.situacao) parts.push(situacaoLabel(state.situacao).toLowerCase());
  return parts;
}

export const coverageMetric = (visao: Visao) => (visao === "creditos" ? "CREDITO_APURADO" : "DEBITO_APURADO");
