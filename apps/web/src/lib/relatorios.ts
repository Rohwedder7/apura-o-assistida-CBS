/**
 * Relatórios e conciliação de CBS por documento (SPEC 05H, ADR 014). Lógica pura e testável: estado na URL,
 * consultas a /api/v1/relatorios, schemas zod, rótulos e textos de valor. Nenhuma regra fiscal: situações, totais e
 * composição vêm do FastAPI. Dinheiro é string decimal; a conferência indicador x composição é em centavos (bigint).
 * Chave e CNPJ são texto. Com dados reais, chave e parceiro na URL precisam de revisão (aparecem em logs).
 */
import { z } from "zod";
import { api, ApiError, download } from "./api.ts";
import { formatCnpj } from "./format.ts";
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

// ---- SPEC 05K: seções da visão Créditos (só na URL de `visao=creditos`) ----
export const SECOES = ["documentos", "disponiveis", "pendentes", "restricoes", "fornecedores", "idade", "evolucao"] as const;
/** SPEC 05L: seções da visão Débitos (Composição = Σ por origem e modelo). */
export const SECOES_DEBITOS = ["documentos", "composicao"] as const;
export type Secao = (typeof SECOES)[number] | "composicao";
export const SECAO_LABEL: Record<Secao, string> = {
  documentos: "Documentos", disponiveis: "Disponíveis", pendentes: "Pendentes", restricoes: "Restrições",
  fornecedores: "Por fornecedor", idade: "Por idade", evolucao: "Evolução", composicao: "Composição",
};
/** Restrições (um indicador por vez, nunca somados): três da apropriação e o inutilizável, da utilização. */
export const RESTRICOES = ["credito_suspenso", "credito_inapropriavel", "credito_prescrito", "credito_inutilizavel"] as const;
const SECAO_INDICADORES: Partial<Record<Secao, readonly string[]>> = {
  disponiveis: ["credito_saldo"], pendentes: ["credito_a_apropriar"], restricoes: RESTRICOES,
};
/** Seções que mostram grupos, faixas ou PAs no lugar da lista de documentos. */
export const SECOES_AGREGADAS: readonly Secao[] = ["fornecedores", "idade", "evolucao", "composicao"];
export const GRUPO_SORT = ["a_apropriar", "saldo_credor", "apurado", "apropriado", "percentual", "documentos", "cnpj"] as const;
export const GRUPO_SORT_LABEL: Record<string, string> = {
  a_apropriar: "A apropriar", saldo_credor: "Saldo credor", apurado: "Apurado", apropriado: "Apropriado", percentual: "% de apropriação",
  documentos: "Documentos", cnpj: "CNPJ",
};
export const NAO_IDENTIFICADO = "NAO_IDENTIFICADO";
const GRUPO = /^([0-9A-Z]{12}\d{2}|NAO_IDENTIFICADO)$/;
const FAIXA = /^(\d{1,5}_(\d{1,5}|mais)|SEM_IDADE)$/;
const isSecaoLista = (secao?: Secao) => !secao || !SECOES_AGREGADAS.includes(secao);

export type Direcao = "asc" | "desc";
/** SPEC 05M: estágios da apropriação (regra no servidor; NAO_APROVADA). */
export const ESTAGIOS_APROPRIACAO = ["SEM", "PARCIAL", "TOTAL", "NAO_INFORMADO"] as const;
export type EstagioApropriacao = (typeof ESTAGIOS_APROPRIACAO)[number];
export const ESTAGIO_LABEL: Record<EstagioApropriacao, string> = {
  SEM: "Sem apropriação", PARCIAL: "Apropriação parcial", TOTAL: "Apropriação total", NAO_INFORMADO: "Apropriação não informada",
};
// ---- SPEC 05L: visões sem documentos (Caixa e APIs), na URL como `visao=caixa|apis` ----
export const PAINEIS = ["caixa", "apis"] as const;
export type Painel = (typeof PAINEIS)[number];
export const PAINEL_LABEL: Record<Painel, string> = { caixa: "Caixa", apis: "APIs" };
export const PERSPECTIVAS = ["pagamentos", "recolhimentos"] as const;
export type Perspectiva = (typeof PERSPECTIVAS)[number];
export const PERSPECTIVA_LABEL: Record<Perspectiva, string> = { pagamentos: "Pagamentos", recolhimentos: "Recolhimentos" };
export const BASES_CAIXA = ["pa", "arrecadacao", "vencimento"] as const;
export type BaseCaixa = (typeof BASES_CAIXA)[number];
export const BASE_CAIXA_LABEL: Record<BaseCaixa, string> = { pa: "Período de apuração (PA)", arrecadacao: "Data de arrecadação", vencimento: "Data de vencimento" };
export const CAIXA_SORT = ["arrecadacao", "vencimento", "pa", "numeroDarf", "principal", "total"] as const;
export const CAIXA_SORT_LABEL: Record<string, string> = {
  arrecadacao: "Arrecadação", vencimento: "Vencimento", pa: "PA", numeroDarf: "Número do DARF", principal: "Principal", total: "Total",
};
export type RelState = {
  ambiente: AmbienteRel; visao: Visao; raiz: string; pa: string; operacao?: Operacao; parceiro?: string; chave?: string; nota?: string;
  situacao?: string; indicador?: string; pagina: number; doc?: string;
  // SPEC 05J: filtros novos, ordenação e tamanho da página (todos na URL; regras e validação final no servidor).
  origem?: string; modelo?: string; serie?: string; valorCampo?: string; valorMin?: string; valorMax?: string;
  emissaoDe?: string; emissaoAte?: string; atualizacaoDe?: string; atualizacaoAte?: string;
  ordenar?: string; direcao?: Direcao; tamanho: number;
  // SPEC 05K: seção da visão Créditos, grupo de fornecedor (CNPJ 14 ou NAO_IDENTIFICADO) e faixa de idade.
  secao?: Secao; grupoFornecedor?: string; idadeFaixa?: string;
  // SPEC 05M: estágio da apropriação (só Créditos; drill do dashboard).
  estagioApropriacao?: EstagioApropriacao;
  // SPEC 05L: visão sem documentos e os filtros próprios da Caixa (perspectiva, base de data, intervalo, tipo, DARF, chave).
  painel?: Painel; perspectiva?: Perspectiva; base?: BaseCaixa; de?: string; ate?: string; tipo?: "1" | "2"; darf?: string; chaveDfe?: string;
};
const CAIXA_KEYS = ["perspectiva", "base", "de", "ate", "tipo", "darf", "chaveDfe"] as const;
export const FILTER_KEYS = ["operacao", "parceiro", "chave", "nota", "situacao", "origem", "modelo", "serie", "valorCampo",
  "valorMin", "valorMax", "emissaoDe", "emissaoAte", "atualizacaoDe", "atualizacaoAte", "grupoFornecedor", "idadeFaixa", "estagioApropriacao"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type RelFilters = Partial<Pick<RelState, FilterKey>>;
export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;
export const DEFAULT_REL: RelState = { ambiente: "demo", visao: "creditos", raiz: "00123456", pa: "2026-08", pagina: 1, tamanho: DEFAULT_PAGE_SIZE };

/** Colunas de valor por visão (espelho de `COLUNAS_VALOR` do servidor; só para normalizar a URL e rotular). */
export const VALUE_COLUMNS: Record<Visao, readonly string[]> = {
  creditos: ["apurado", "apropriado", "a_apropriar", "saldo_credor"],
  debitos: ["apurado", "extinto", "suspenso", "saldo_devedor"],
  saldo: ["saldo_devedor", "saldo_credor"],
  conciliacao: ["receita", "sap", "delta"],
};
export const COMMON_SORT = ["situacao", "nota", "chave", "parceiro", "operacao", "emissao", "atualizacao"] as const;
export const COLUMN_LABEL: Record<string, string> = {
  situacao: "Situação", nota: "Nota", chave: "Chave de acesso", parceiro: "Parceiro", operacao: "Operação", emissao: "Emissão",
  atualizacao: "Atualização na Receita", apurado: "Apurado", apropriado: "Apropriado pela Receita", a_apropriar: "A apropriar",
  saldo_credor: "Saldo credor", extinto: "Extinto", suspenso: "Suspenso", saldo_devedor: "Saldo devedor", receita: "Receita (apurado)",
  sap: "SAP", delta: "SAP − Receita", contribuicao: "Valor no indicador",
};
/** Campos ordenáveis na visão (contribuição só com indicador). */
export const sortFields = (visao: Visao, indicador?: string): string[] =>
  [...COMMON_SORT, ...VALUE_COLUMNS[visao], ...(indicador ? ["contribuicao"] : [])];

const RAIZ = /^[0-9A-Z]{8}$/;
const PA = /^20[2-9]\d-(0[1-9]|1[0-2])$/;
const PARCEIRO = /^[0-9A-Z]{1,14}$/;
const CHAVE = /^[A-Za-z0-9._:-]{1,100}$/;
const NOTA = /^[0-9]{1,9}$/;
const INDICADOR = /^[a-z_]{1,40}$/;
const PAGINA = /^[1-9]\d{0,4}$/;
const DOC = /^[0-9a-f]{32}$/;
const ORIGEM_MODELO = /^\d{1,2}$/;
const SERIE = /^\d{1,3}$/;
const DECIMAL_TEXT = /^-?\d{1,13}(\.\d{1,2})?$/;
const DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DARF = /^\d{17}$/;
const ok = (value: string | null | undefined, pattern: RegExp) => (value != null && pattern.test(value) ? value : undefined);

/** SPEC 05L: Caixa e APIs só guardam escopo, página e os filtros próprios; os filtros de documentos saem da URL. */
function normalizePainel(state: RelState): RelState {
  const painel = state.painel!;
  const next: RelState = { ambiente: state.ambiente, visao: state.visao, raiz: state.raiz, pa: state.pa, painel,
    pagina: painel === "caixa" ? state.pagina : 1, tamanho: (PAGE_SIZES as readonly number[]).includes(state.tamanho) ? state.tamanho : DEFAULT_PAGE_SIZE };
  if (painel === "caixa") {
    if (state.perspectiva === "recolhimentos") next.perspectiva = "recolhimentos";
    // Base de data só com as duas datas válidas e em ordem (o servidor confere os 12 meses e recusa com 422).
    if ((state.base === "arrecadacao" || state.base === "vencimento") && state.de && state.ate && DATA.test(state.de) && DATA.test(state.ate)
      && state.de <= state.ate) { next.base = state.base; next.de = state.de; next.ate = state.ate; }
    if (next.perspectiva !== "recolhimentos" && (state.tipo === "1" || state.tipo === "2")) next.tipo = state.tipo;
    if (state.darf && DARF.test(state.darf)) next.darf = state.darf;
    if (state.chaveDfe && CHAVE.test(state.chaveDfe)) next.chaveDfe = state.chaveDfe;
    // Sem `ordenar`, o servidor ordena por arrecadação; sem `direcao`, decrescente (só "asc" vai à URL).
    if (state.ordenar && (CAIXA_SORT as readonly string[]).includes(state.ordenar) && state.ordenar !== "arrecadacao") next.ordenar = state.ordenar;
    if (state.direcao === "asc") next.direcao = "asc";
  }
  return next;
}

/** Remove o que a visão não admite (operação forçada, apropriação em débito, indicador de outra visão ou operação). */
function normalize(state: RelState): RelState {
  if (state.painel) return normalizePainel(state);
  const forcada = OPERACAO_FORCADA[state.visao];
  const operacao = forcada ? undefined : state.operacao;
  const efetiva = forcada ?? operacao;
  let { situacao, indicador } = state;
  if (situacao && (!SITUACOES.includes(situacao) || ((SITUACOES_APROPRIACAO as readonly string[]).includes(situacao) && efetiva === "saida"))) situacao = undefined;
  if (indicador && (!isIndicatorOf(state.visao, indicador) || (efetiva && operacaoDoIndicador(indicador) !== efetiva))) indicador = undefined;
  // SPEC 05K: seção, grupo e faixa só em Créditos; "documentos" é o padrão (fora da URL). A seção fixa o indicador.
  const creditos = state.visao === "creditos";
  const secao = creditos && state.secao && (SECOES as readonly string[]).includes(state.secao) && state.secao !== "documentos" ? state.secao
    : state.visao === "debitos" && state.secao === "composicao" ? state.secao : undefined;
  const permitidos = secao ? SECAO_INDICADORES[secao] : undefined;
  if (permitidos && !(indicador && permitidos.includes(indicador))) indicador = permitidos[0];
  if (secao && !isSecaoLista(secao)) indicador = undefined;
  const grupoFornecedor = creditos && state.grupoFornecedor && GRUPO.test(state.grupoFornecedor) ? state.grupoFornecedor : undefined;
  const idadeFaixa = creditos && state.idadeFaixa && FAIXA.test(state.idadeFaixa) ? state.idadeFaixa : undefined;
  const estagioApropriacao = creditos && state.estagioApropriacao && (ESTAGIOS_APROPRIACAO as readonly string[]).includes(state.estagioApropriacao)
    ? state.estagioApropriacao : undefined;
  // Ordenação só por campo da visão (ou dos grupos, na seção Por fornecedor); direção só com campo. Faixa de valor só
  // com campo e ao menos um limite.
  const campos: readonly string[] = secao === "fornecedores" ? GRUPO_SORT : isSecaoLista(secao) ? sortFields(state.visao, indicador) : [];
  const ordenar = state.ordenar && campos.includes(state.ordenar) ? state.ordenar : undefined;
  const direcao = ordenar && state.direcao === "desc" ? "desc" : undefined;
  let { valorCampo, valorMin, valorMax } = state;
  if (!valorCampo || !VALUE_COLUMNS[state.visao].includes(valorCampo) || (!valorMin && !valorMax)) {
    valorCampo = undefined; valorMin = undefined; valorMax = undefined;
  }
  const tamanho = (PAGE_SIZES as readonly number[]).includes(state.tamanho) ? state.tamanho : DEFAULT_PAGE_SIZE;
  const next: RelState = { ...state, operacao, situacao, indicador, ordenar, direcao, valorCampo, valorMin, valorMax, tamanho, secao,
    grupoFornecedor, idadeFaixa, estagioApropriacao };
  for (const key of CAIXA_KEYS) delete next[key];
  for (const key of Object.keys(next) as (keyof RelState)[]) if (next[key] === undefined) delete next[key];
  return next;
}

export function parseRelSearch(search: string): { state: RelState; canonical: string } {
  const params = new URLSearchParams(search);
  const visao = params.get("visao");
  const operacao = params.get("operacao");
  const pagina = params.get("pagina");
  const ambiente = params.get("ambiente");
  const painel = (PAINEIS as readonly string[]).includes(visao ?? "") ? (visao as Painel) : undefined;
  const perspectiva = params.get("perspectiva");
  const base = params.get("base");
  const tipo = params.get("tipo");
  const state = normalize({
    ambiente: (AMBIENTES_REL as readonly string[]).includes(ambiente ?? "") ? (ambiente as AmbienteRel) : DEFAULT_REL.ambiente,
    visao: (VISOES as readonly string[]).includes(visao ?? "") ? (visao as Visao) : DEFAULT_REL.visao,
    painel, perspectiva: perspectiva === "recolhimentos" ? "recolhimentos" : undefined,
    base: base === "arrecadacao" || base === "vencimento" ? base : undefined, de: ok(params.get("de"), DATA), ate: ok(params.get("ate"), DATA),
    tipo: tipo === "1" || tipo === "2" ? tipo : undefined, darf: ok(params.get("darf"), DARF), chaveDfe: ok(params.get("chaveDfe"), CHAVE),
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
    origem: ok(params.get("origem"), ORIGEM_MODELO), modelo: ok(params.get("modelo"), ORIGEM_MODELO), serie: ok(params.get("serie"), SERIE),
    valorCampo: params.get("valorCampo") ?? undefined, valorMin: ok(params.get("valorMin"), DECIMAL_TEXT), valorMax: ok(params.get("valorMax"), DECIMAL_TEXT),
    emissaoDe: ok(params.get("emissaoDe"), DATA), emissaoAte: ok(params.get("emissaoAte"), DATA),
    atualizacaoDe: ok(params.get("atualizacaoDe"), DATA), atualizacaoAte: ok(params.get("atualizacaoAte"), DATA),
    ordenar: params.get("ordenar") ?? undefined, direcao: params.get("direcao") === "desc" ? "desc" : undefined,
    tamanho: Number.parseInt(params.get("tamanho") ?? "", 10),
    secao: (params.get("secao") ?? undefined) as Secao | undefined,
    grupoFornecedor: params.get("grupoFornecedor") ?? undefined, idadeFaixa: params.get("idadeFaixa") ?? undefined,
    estagioApropriacao: (params.get("estagioApropriacao") ?? undefined) as EstagioApropriacao | undefined,
  });
  return { state, canonical: buildRelSearch(state) };
}

export function buildRelSearch(state: RelState): string {
  const params = new URLSearchParams();
  if (state.painel) params.set("visao", state.painel);
  else if (state.visao !== DEFAULT_REL.visao) params.set("visao", state.visao);
  for (const key of CAIXA_KEYS) {
    const value = state[key];
    if (value) params.set(key, value);
  }
  if (state.secao) params.set("secao", state.secao);
  if (state.raiz !== DEFAULT_REL.raiz) params.set("raiz", state.raiz);
  if (state.pa !== DEFAULT_REL.pa) params.set("pa", state.pa);
  for (const key of [...FILTER_KEYS, "indicador", "ordenar", "direcao"] as const) {
    const value = state[key];
    if (value) params.set(key, value);
  }
  if (state.tamanho !== DEFAULT_PAGE_SIZE) params.set("tamanho", String(state.tamanho));
  if (state.pagina > 1) params.set("pagina", String(state.pagina));
  if (state.doc) params.set("doc", state.doc);
  if (state.ambiente !== DEFAULT_REL.ambiente) params.set("ambiente", state.ambiente);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const selectIndicatorState = (state: RelState, indicador: string): RelState =>
  normalize({ ...state, indicador, pagina: 1, doc: undefined });
const withoutFilters = (state: RelState): RelState => {
  const next = { ...state };
  for (const key of FILTER_KEYS) delete next[key];
  return next;
};
/** Aplicar substitui todos os filtros pelos do formulário (o ausente sai da URL); volta à página 1 e fecha o detalhe. */
export const applyFiltersState = (state: RelState, filters: RelFilters & { raiz?: string; pa?: string }): RelState =>
  normalize({ ...withoutFilters(state), ...filters, raiz: filters.raiz ?? state.raiz, pa: filters.pa ?? state.pa, pagina: 1, doc: undefined });
/** Remove um filtro (chip); a faixa de valor sai inteira. */
export const removeFilterState = (state: RelState, key: FilterKey): RelState => {
  const next: RelState = { ...state, pagina: 1, doc: undefined };
  if (key === "valorCampo" || key === "valorMin" || key === "valorMax") { delete next.valorCampo; delete next.valorMin; delete next.valorMax; }
  else delete next[key];
  return normalize(next);
};
/** Ordenar volta à página 1 e mantém filtros e indicador; mesmo campo alterna asc → desc → asc. */
export const sortState = (state: RelState, campo: string, direcao?: Direcao): RelState =>
  normalize({ ...state, ordenar: campo, direcao: direcao ?? (state.ordenar === campo && state.direcao !== "desc" ? "desc" : "asc"),
    pagina: 1, doc: undefined });
export const clearSortState = (state: RelState): RelState => normalize({ ...state, ordenar: undefined, direcao: undefined, pagina: 1, doc: undefined });
export const pageSizeState = (state: RelState, tamanho: number): RelState => normalize({ ...state, tamanho, pagina: 1, doc: undefined });
export const changeVisaoState = (state: RelState, visao: Visao): RelState =>
  normalize({ ...state, visao, painel: undefined, indicador: undefined, pagina: 1, doc: undefined });
/** SPEC 05L: Caixa ou APIs (sem documentos); voltar a uma visão de documentos reabre sem os filtros antigos. */
export const changePainelState = (state: RelState, painel: Painel): RelState =>
  normalize({ ...state, painel, secao: undefined, ordenar: undefined, direcao: undefined, pagina: 1, doc: undefined });
export const perspectivaState = (state: RelState, perspectiva: Perspectiva): RelState =>
  normalize({ ...state, perspectiva, tipo: undefined, pagina: 1 });
/** Ordem atual da Caixa (padrão do servidor: arrecadação decrescente). */
export const caixaOrdem = (state: RelState): { campo: string; direcao: Direcao } =>
  ({ campo: state.ordenar ?? "arrecadacao", direcao: state.direcao === "asc" ? "asc" : "desc" });
/** Ordenar a Caixa: mesmo campo alterna a direção; campo novo começa decrescente (valores e datas mais recentes primeiro). */
export const caixaSortState = (state: RelState, campo: string, direcao?: Direcao): RelState => {
  const atual = caixaOrdem(state);
  const sentido = direcao ?? (atual.campo === campo ? (atual.direcao === "desc" ? "asc" : "desc") : "desc");
  return normalize({ ...state, ordenar: campo, direcao: sentido, pagina: 1 });
};
export type CaixaFiltros = Pick<RelState, "raiz" | "pa" | "base" | "de" | "ate" | "tipo" | "darf" | "chaveDfe">;
/** Aplicar a barra da Caixa substitui todos os filtros próprios; volta à página 1. */
export const caixaFiltrosState = (state: RelState, filtros: CaixaFiltros): RelState =>
  normalize({ ...state, base: undefined, de: undefined, ate: undefined, tipo: undefined, darf: undefined, chaveDfe: undefined, ...filtros, pagina: 1 });
export const clearFiltersState = (state: RelState): RelState =>
  normalize({ ...withoutFilters(state), pagina: 1, doc: undefined });
/** Trocar de ambiente zera filtros, indicador, ordenação, página e detalhe (os documentos de um ambiente não existem no outro). */
export const changeAmbienteState = (state: RelState, ambiente: AmbienteRel): RelState =>
  normalize({ ambiente, visao: state.visao, raiz: state.raiz, pa: state.pa, pagina: 1, tamanho: state.tamanho, painel: state.painel,
    perspectiva: state.perspectiva });
export const openDocState = (state: RelState, doc: string): RelState => ({ ...state, doc });
export const closeDocState = (state: RelState): RelState => ({ ...state, doc: undefined });

// SPEC 05I · P2: os botões com aria-pressed alternam; pressionar de novo desfaz a seleção.
export const toggleIndicatorState = (state: RelState, indicador: string): RelState => {
  // SPEC 05K: indicador fora da seção (ou desmarcar o da seção) volta para Documentos; dentro de Restrições, troca a restrição.
  const permitidos = state.secao ? SECAO_INDICADORES[state.secao] : undefined;
  const fora = Boolean(state.secao) && (!permitidos || !permitidos.includes(indicador) || state.indicador === indicador);
  const base = fora ? { ...state, secao: undefined, ordenar: undefined, direcao: undefined } : state;
  return state.indicador === indicador ? normalize({ ...base, indicador: undefined, pagina: 1, doc: undefined }) : selectIndicatorState(base, indicador);
};
/** SPEC 05K: trocar de seção volta à página 1, sem ordenação nem indicador avulso (a seção fixa o seu). */
export const secaoState = (state: RelState, secao: Secao): RelState =>
  normalize({ ...state, secao, indicador: undefined, ordenar: undefined, direcao: undefined, pagina: 1, doc: undefined });
/** Restrição escolhida dentro da seção Restrições (uma por vez). */
export const restricaoState = (state: RelState, indicador: string): RelState =>
  normalize({ ...state, secao: "restricoes", indicador, pagina: 1, doc: undefined });
/** Grupo de fornecedor -> lista de documentos do grupo (nova entrada de histórico; o chip remove o filtro). */
export const grupoDocsState = (state: RelState, grupo: string): RelState =>
  normalize({ ...state, secao: undefined, indicador: undefined, ordenar: undefined, direcao: undefined, grupoFornecedor: grupo, pagina: 1, doc: undefined });
/** SPEC 05M: estágio da apropriação -> lista de Créditos (Documentos) filtrada pelo estágio; o chip remove o filtro. */
export const estagioDocsState = (state: RelState, estagio: EstagioApropriacao): RelState =>
  normalize({ ...state, visao: "creditos", painel: undefined, secao: undefined, indicador: undefined, ordenar: undefined, direcao: undefined,
    estagioApropriacao: estagio, pagina: 1, doc: undefined });
/** Faixa de idade de uma base -> lista com o indicador da base, só positivos, filtrada pela faixa. */
export const faixaDocsState = (state: RelState, base: "saldo_credor" | "a_apropriar", faixa: string): RelState =>
  normalize({ ...state, secao: base === "saldo_credor" ? "disponiveis" : "pendentes", indicador: undefined, ordenar: undefined,
    direcao: undefined, idadeFaixa: faixa, pagina: 1, doc: undefined });
export const toggleSituacaoState = (state: RelState, situacao: string): RelState =>
  applyFiltersState(state, { ...state, situacao: state.situacao === situacao ? undefined : situacao });
export const toggleDocState = (state: RelState, doc: string): RelState =>
  state.doc === doc ? closeDocState(state) : openDocState(state, doc);
/** Identidade do formulário de filtros: visão, escopo e filtros; abrir detalhe, paginar ou escolher indicador não o recria. */
export const filtersFormKey = (state: RelState) =>
  `${state.visao}|${buildRelSearch({ ...state, doc: undefined, pagina: 1, indicador: undefined })}`;
const FIELD_ORDER = ["parceiro", "chave", "nota", "serie", "valorMin", "valorMax", "emissaoAte", "atualizacaoAte"] as const;
/** Primeiro campo inválido na ordem visual do formulário (recebe o foco ao aplicar). */
export const firstInvalidField = (errors: Record<string, string>) => FIELD_ORDER.find((name) => errors[name]);
export const pageState = (state: RelState, pagina: number): RelState => ({ ...state, pagina, doc: undefined });

export const hasFilters = (state: RelState) => FILTER_KEYS.some((key) => Boolean(state[key]));
/** Filtros avançados (atrás de "Mais filtros"): contagem para o rótulo do botão. */
export const ADVANCED_KEYS = ["operacao", "nota", "origem", "modelo", "serie", "valorCampo", "emissaoDe", "emissaoAte", "atualizacaoDe", "atualizacaoAte"] as const;
export const countFilters = (state: RelState, keys: readonly FilterKey[]) => keys.filter((key) => Boolean(state[key])).length;

// ---- consultas ----

function scopeParams(state: RelState): URLSearchParams {
  return new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, pa: state.pa });
}

function filterParams(state: RelState): URLSearchParams {
  const params = scopeParams(state);
  params.set("visao", state.visao);
  for (const key of FILTER_KEYS) {
    const value = state[key];
    if (value) params.set(key, value);
  }
  return params;
}

function listParams(state: RelState): URLSearchParams {
  const params = filterParams(state);
  if (!isSecaoLista(state.secao)) return params; // grupos e faixas não são exportados: o arquivo é a lista filtrada
  if (state.indicador) params.set("indicador", state.indicador);
  if (state.secao && SECAO_INDICADORES[state.secao]) params.set("somentePositivo", "true");
  if (state.ordenar) { params.set("ordenar", state.ordenar); params.set("direcao", state.direcao ?? "asc"); }
  return params;
}

/** SPEC 05K: filtros atuais da visão Créditos (sem `visao`, que a rota já fixa). */
function creditParams(state: RelState): URLSearchParams {
  const params = filterParams(state);
  params.delete("visao");
  return params;
}
export function fornecedoresPath(state: RelState): string {
  const params = creditParams(state);
  if (state.ordenar) { params.set("ordenar", state.ordenar); params.set("direcao", state.direcao ?? "asc"); }
  params.set("pagina", String(state.pagina));
  params.set("tamanho", String(state.tamanho));
  return `/v1/relatorios/creditos/fornecedores?${params}`;
}
export const idadePath = (state: RelState) => `/v1/relatorios/creditos/idade?${creditParams(state)}`;

export const resumoPath = (state: RelState) => `/v1/relatorios/resumo?${filterParams(state)}`;
export function documentosPath(state: RelState, tamanho = state.tamanho): string {
  const params = listParams(state);
  params.set("pagina", String(state.pagina));
  params.set("tamanho", String(tamanho));
  return `/v1/relatorios/documentos?${params}`;
}
/** Exportação: mesmo recorte, indicador e ordenação da lista, sem página nem tamanho. */
export function exportacaoPath(state: RelState, formato: "csv" | "xlsx"): string {
  const params = listParams(state);
  params.set("formato", formato);
  return `/v1/relatorios/exportacao?${params}`;
}
export const detalhePath = (state: RelState, doc: string) => `/v1/relatorios/documentos/${encodeURIComponent(doc)}?${scopeParams(state)}`;
export const escoposPath = (ambiente: AmbienteRel) => `/v1/relatorios/escopos?environment=${ambiente}`;
export const ambientesPath = () => "/v1/relatorios/ambientes";
/** SPEC 04E · S5: 12 PAs de calendário terminando no PA escolhido (o servidor recusa intervalo maior). */
export function posicaoIntervalo(pa: string): { paDe: string; paAte: string } {
  const indice = Number(pa.slice(0, 4)) * 12 + Number(pa.slice(5, 7)) - 1 - 11;
  return { paDe: `${Math.floor(indice / 12)}-${String((indice % 12) + 1).padStart(2, "0")}`, paAte: pa };
}
export const evolucaoIntervalo = posicaoIntervalo;
export const evolucaoPath = (state: RelState) =>
  `/v1/relatorios/creditos/evolucao?${new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, ...evolucaoIntervalo(state.pa) })}`;
export const posicaoPath = (state: RelState) =>
  `/v1/relatorios/posicao?${new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, ...posicaoIntervalo(state.pa) })}`;
/** Identidade da lista: tudo menos o detalhe aberto (abrir/fechar o detalhe não recarrega a lista). */
export const listKey = (state: RelState) => documentosPath({ ...state, doc: undefined });
export const summaryKey = (state: RelState) => resumoPath(state);

// ---- schemas ----

const money = z.string().refine(isDecimal, "decimal");
const CNPJ14 = /^[0-9A-Z]{12}\d{2}$/;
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
export const procedenciaReceitaSchema = z.union([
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
const contagem = z.number().int().nonnegative();
const semAtributoSchema = z.strictObject({
  parceiro: contagem, nota: contagem, origem: contagem, modelo: contagem, serie: contagem, emissao: contagem, atualizacao: contagem, valor: contagem,
});
export type SemAtributo = z.infer<typeof semAtributoSchema>;

// ---- SPEC 04E · S4: saldo líquido do período (calculado pela aplicação; regra do Fiscal revisável, NAO_APROVADA) ----
const coberturaLiquido = z.strictObject({
  situacao: z.enum(["COMPLETA", "INCOMPLETA"]),
  entrada: z.strictObject({ situacao: z.enum(["COMPLETA", "INCOMPLETA", "NAO_IMPORTADA"]), motivos: z.array(code) }),
  saida: z.strictObject({ situacao: z.enum(["COMPLETA", "INCOMPLETA", "NAO_IMPORTADA"]), motivos: z.array(code) }),
});
const liquidoMotivo = z.enum(["SEM_DADO_DEBITOS", "SEM_DADO_CREDITOS", "SEM_DADO_NOS_DOIS_FEEDS"]);
const liquidoSinal = z.enum(["A_PAGAR", "SALDO_CREDOR_LIQUIDO", "ZERO"]);
export const memoriaCalculoSchema = z.strictObject({
  indicadorId: z.literal("saldo_liquido"), formula: z.string(), camposOficiais: z.array(z.string()),
  escopo: z.strictObject({ ambiente: z.enum(AMBIENTES_REL), pa: z.string().regex(PA), abrangencia: z.literal("PERIODO_COMPLETO") }),
  corte: z.string(), versaoDoMotor: z.string().max(40), cobertura: coberturaLiquido,
  documentosIncluidos: z.strictObject({ debitos: contagem, creditos: contagem }),
  documentosFora: z.strictObject({ conflito: contagem, semValor: contagem, ambiguo: contagem }),
  parcelas: z.tuple([
    z.strictObject({ medida: z.literal("debito_saldo"), valor: money.nullable() }),
    z.strictObject({ medida: z.literal("credito_saldo"), valor: money.nullable() }),
  ]),
  rotulo: z.string(), aprovacaoFiscal: z.literal("NAO_APROVADA"), limitacao: z.string(),
});
export type MemoriaCalculo = z.infer<typeof memoriaCalculoSchema>;
const liquidoValor = z.strictObject({
  valor: money.nullable(), situacao: z.enum(["disponivel", "indisponivel"]), motivo: liquidoMotivo.nullable(), sinal: liquidoSinal.nullable(),
}).refine((item) => (item.situacao === "disponivel") === (item.valor !== null)
  && (item.valor === null) === (item.motivo !== null) && (item.valor === null) === (item.sinal === null), "saldo líquido incoerente");
export const saldoLiquidoSchema = z.strictObject({
  id: z.literal("saldo_liquido"), rotulo: z.string(), valor: money.nullable(), situacao: z.enum(["disponivel", "indisponivel"]),
  motivo: liquidoMotivo.nullable(), sinal: liquidoSinal.nullable(), avisos: z.array(z.literal("COBERTURA_INCOMPLETA")),
  ressalvas: z.array(code), origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"), valorARecolher: z.literal(false),
  memoriaCalculo: memoriaCalculoSchema,
}).refine(({ valor, situacao, motivo, sinal }) => liquidoValor.safeParse({ valor, situacao, motivo, sinal }).success, "saldo líquido incoerente");
export type SaldoLiquido = z.infer<typeof saldoLiquidoSchema>;

export const resumoSchema = z.strictObject({
  contexto: contextoSchema, visao: z.enum(VISOES), recorte: z.enum(["PERIODO_COMPLETO", "RECORTE_FILTRADO"]),
  indicadores: z.array(indicadorSchema),
  contagens: z.strictObject({ apuracao: z.record(z.string(), z.number().int()), apropriacao: z.record(z.string(), z.number().int()) }),
  semAtributo: semAtributoSchema,
  opcoes: z.strictObject({ origens: z.array(z.number().int()), modelos: z.array(z.number().int()), series: z.array(z.string().regex(SERIE)) }),
  saldoLiquido: saldoLiquidoSchema.optional(),
}).refine((resumo) => (resumo.visao === "saldo") === (resumo.saldoLiquido !== undefined), "saldo líquido só na visão saldo");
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
  // SPEC 05K: origem RECOLHIMENTO e, só quando houver, as alternativas de nível inferior que divergem.
  parceiro: z.strictObject({
    papel: z.enum(["FORNECEDOR", "CLIENTE"]), cnpj: z.string().regex(CNPJ14), origem: z.enum(["RECOLHIMENTO", "SAP", "DERIVADO_DA_CHAVE"]),
    divergencias: z.array(z.strictObject({ origem: z.enum(["SAP", "DERIVADO_DA_CHAVE"]), cnpj: z.string().regex(CNPJ14) })).min(1).optional(),
  }).nullable(),
  parceiroMotivo: code.nullable(),
  apuracao: situacaoSchema, apropriacao: situacaoSchema.nullable(), estagios: z.record(z.string(), estagioSchema),
  quantidadeLinhasSap: z.number().int().nonnegative(),
  emissao: z.string().nullable(), atualizacao: z.string().nullable(), origens: z.array(z.number().int()), modelos: z.array(z.number().int()),
  serie: z.string().regex(SERIE).nullable(),
};
const itemSchema = z.strictObject({ ...itemBase, contribuicao: money.nullable() });
export type DocItem = z.infer<typeof itemSchema>;

export const documentosSchema = z.strictObject({
  contexto: contextoSchema, indicador: z.string().nullable(), valorComposicao: money.nullable(), total: z.number().int().nonnegative(),
  pagina: z.number().int().positive(), tamanho: z.number().int().positive(), totalPaginas: z.number().int().positive(),
  itens: z.array(itemSchema), semAtributo: semAtributoSchema,
  ordenacao: z.strictObject({ campo: z.string().nullable(), direcao: z.enum(["asc", "desc"]).nullable() }),
  totais: z.array(z.strictObject({
    operacao: z.enum(["entrada", "saida"]),
    colunas: z.array(z.strictObject({ id: z.string(), valor: money.nullable(), documentos: contagem, semValor: contagem, parcial: z.boolean() })),
    multiplosRegistros: contagem,
  })),
});
export type Documentos = z.infer<typeof documentosSchema>;
export type TotalOperacao = Documentos["totais"][number];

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
  ambientes: z.array(z.strictObject({
    environment: z.enum(AMBIENTES_REL), rotulo: z.string(), fonte: z.string(),
    exportacao: z.strictObject({ permitida: z.boolean(), motivo: code.nullable() }),
  })),
});
export type Ambientes = z.infer<typeof ambientesSchema>;

// ---- SPEC 04E · S5: posição por competência (estoque e movimento por PA, mesmo corte, sem total) ----
const posicaoLinhaSchema = z.strictObject({
  pa: z.string().regex(PA), situacao: z.enum(["com_dados", "sem_dados"]),
  estoque: z.strictObject({ debitoSaldo: money.nullable(), creditoSaldo: money.nullable(), saldoLiquido: liquidoValor }),
  movimento: z.strictObject({ debitoApurado: money.nullable(), creditoApurado: money.nullable() }),
  cobertura: coberturaLiquido.nullable(), memoriaCalculo: memoriaCalculoSchema.nullable(),
});
export type PosicaoLinha = z.infer<typeof posicaoLinhaSchema>;
export const posicaoSchema = z.strictObject({
  contexto: z.strictObject({
    environment: z.enum(AMBIENTES_REL), baseCnpj: z.string().regex(RAIZ), paDe: z.string().regex(PA), paAte: z.string().regex(PA),
    corte: z.string(), aprovacaoFiscal: z.literal("NAO_APROVADA"), evidencia: z.enum(["SINTETICA_SOFTWARE", "RECEITA_SEM_SAP"]),
    procedencia: procedenciaReceitaSchema,
  }),
  corte: z.string(), pas: z.array(posicaoLinhaSchema).max(12),
  limitacoes: z.array(z.enum(["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS"])),
  regras: z.strictObject({ estoqueEMovimento: z.literal("NUNCA_SOMADOS"), entrePAs: z.literal("SEM_ACUMULO"), paiEFilho: z.literal("SEM_DUPLA_CONTAGEM") }),
  origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"), aprovacaoFiscal: z.literal("NAO_APROVADA"), formula: z.string(), limitacao: z.string(),
});
export type Posicao = z.infer<typeof posicaoSchema>;
// ---- SPEC 05K: por fornecedor, por idade e evolução (calculados pela aplicação; NAO_APROVADA) ----
const percent = money.nullable();
const medidasGrupo = {
  documentos: contagem, apurado: money.nullable(), apropriado: money.nullable(), saldoCredor: money.nullable(), aApropriar: money.nullable(),
  suspenso: money.nullable(), inapropriavel: money.nullable(), prescrito: money.nullable(), inutilizavel: money.nullable(),
  percentualApropriacao: percent, participacaoPendencias: percent,
};
const grupoSchema = z.strictObject({
  grupo: z.string().regex(GRUPO), origens: z.array(z.enum(["RECOLHIMENTO", "SAP", "DERIVADO_DA_CHAVE"])), divergentes: contagem,
  motivos: z.record(code, contagem), ...medidasGrupo,
});
export type GrupoFornecedor = z.infer<typeof grupoSchema>;
export const fornecedoresSchema = z.strictObject({
  contexto: contextoSchema, total: contagem, pagina: z.number().int().positive(), tamanho: z.number().int().positive(),
  totalPaginas: z.number().int().positive(), ordenacao: z.strictObject({ campo: z.enum(GRUPO_SORT), direcao: z.enum(["asc", "desc"]) }),
  identificacao: z.strictObject({ recolhimentos: z.enum(["COMPLETA", "PENDENTE_HISTORICO", "SEM_LOTE"]) }),
  totais: z.strictObject(medidasGrupo), grupos: z.array(grupoSchema), naoIdentificado: z.literal(NAO_IDENTIFICADO),
  regras: z.strictObject({
    identificacao: z.string(), percentualApropriacao: z.string(), participacaoPendencias: z.string(), arredondamento: z.string(),
    elegibilidade: z.string(), aprovacaoFiscal: z.literal("NAO_APROVADA"),
  }),
});
export type Fornecedores = z.infer<typeof fornecedoresSchema>;
const faixaDef = z.strictObject({ id: z.string().regex(FAIXA), de: contagem, ate: contagem.nullable() });
const baseIdadeSchema = z.strictObject({
  indicador: z.enum(["credito_saldo", "credito_a_apropriar"]), total: money.nullable(), documentos: contagem,
  faixas: z.array(z.strictObject({ id: z.string().regex(FAIXA), de: contagem, ate: contagem.nullable(), valor: money.nullable(), documentos: contagem })),
  semIdade: z.strictObject({ valor: money.nullable(), documentos: contagem }),
});
export type BaseIdade = z.infer<typeof baseIdadeSchema>;
export const idadeSchema = z.strictObject({
  contexto: contextoSchema, dataBase: z.literal("EMISSAO"), referencia: z.string(), fuso: z.literal("America/Sao_Paulo"),
  faixas: z.array(faixaDef).min(2), bases: z.strictObject({ saldo_credor: baseIdadeSchema, a_apropriar: baseIdadeSchema }),
  origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"), aprovacaoFiscal: z.literal("NAO_APROVADA"),
});
export type Idade = z.infer<typeof idadeSchema>;
const evolucaoLinha = z.strictObject({
  pa: z.string().regex(PA), situacao: z.enum(["com_dados", "sem_dados"]), apurado: money.nullable(), apropriado: money.nullable(),
  aApropriar: money.nullable(), saldoCredor: money.nullable(), percentualApropriacao: percent, documentos: contagem,
  cobertura: z.strictObject({ situacao: z.enum(["COMPLETA", "INCOMPLETA", "NAO_IMPORTADA"]), motivos: z.array(code) }).nullable(),
});
export type EvolucaoLinha = z.infer<typeof evolucaoLinha>;
export const evolucaoSchema = z.strictObject({
  contexto: z.strictObject({
    environment: z.enum(AMBIENTES_REL), baseCnpj: z.string().regex(RAIZ), paDe: z.string().regex(PA), paAte: z.string().regex(PA),
    corte: z.string(), aprovacaoFiscal: z.literal("NAO_APROVADA"), evidencia: z.enum(["SINTETICA_SOFTWARE", "RECEITA_SEM_SAP"]),
    procedencia: procedenciaReceitaSchema,
  }),
  corte: z.string(), pas: z.array(evolucaoLinha).max(12), limitacoes: z.array(z.enum(["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS"])),
  origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"), aprovacaoFiscal: z.literal("NAO_APROVADA"),
  regras: z.strictObject({ percentualApropriacao: z.string(), arredondamento: z.string() }),
});
export type Evolucao = z.infer<typeof evolucaoSchema>;
export const fetchFornecedores = (state: RelState, signal?: AbortSignal) => api("GET", fornecedoresPath(state), fornecedoresSchema, undefined, signal);
export const fetchIdade = (state: RelState, signal?: AbortSignal) => api("GET", idadePath(state), idadeSchema, undefined, signal);
export const fetchEvolucao = (state: RelState, signal?: AbortSignal) => api("GET", evolucaoPath(state), evolucaoSchema, undefined, signal);
/** Percentual exato devolvido pelo servidor (2 casas, HALF_UP); ausente = "Não informado", nunca 0%. */
export const percentualTexto = (valor: string | null) => (valor === null ? "Não informado" : `${valor.replace(".", ",")}%`);
export const grupoTexto = (grupo: string) => (grupo === NAO_IDENTIFICADO ? "Não identificado" : formatCnpj(grupo));
export function faixaTexto(id: string): string {
  if (id === "SEM_IDADE") return "Sem idade";
  const [de, ate] = id.split("_");
  return ate === "mais" ? `${de} dias ou mais` : `${de} a ${ate} dias`;
}
export const IDENTIFICACAO_TEXTO: Record<string, string | null> = {
  COMPLETA: null,
  PENDENTE_HISTORICO: "O histórico tipado de algum lote de recolhimentos ainda não foi gerado: parte dos fornecedores pode estar identificada só pelo SAP ou pela chave. Um administrador pode recarregar o histórico em Receita Federal.",
  SEM_LOTE: "Sem lote de recolhimentos da Receita neste ambiente e corte: os fornecedores vêm do SAP ou da chave de acesso.",
};

export const fetchPosicao = (state: RelState, signal?: AbortSignal) => api("GET", posicaoPath(state), posicaoSchema, undefined, signal);
export const fetchAmbientes = (signal?: AbortSignal) => api("GET", ambientesPath(), ambientesSchema, undefined, signal);
export const fetchEscopos = (ambiente: AmbienteRel, signal?: AbortSignal) =>
  api("GET", escoposPath(ambiente), escoposSchema, undefined, signal);
export const fetchResumo = (state: RelState, signal?: AbortSignal) => api("GET", resumoPath(state), resumoSchema, undefined, signal);
export const fetchDocumentos = (state: RelState, signal?: AbortSignal) =>
  api("GET", documentosPath(state), documentosSchema, undefined, signal);
export const exportRelatorio = (state: RelState, formato: "csv" | "xlsx", signal?: AbortSignal) =>
  download(exportacaoPath(state, formato), `relatorio-${state.visao}-${state.pa}.${formato}`, signal);
/** SPEC 06A: exportação real exige vínculo, auditoria e a liberação da instalação (CBS_EXPORTACAO_REAL, padrão desligada). */
export const EXPORT_BLOCKED_TEXT = "A exportação de dados reais está desligada nesta instalação.";
export const fetchDetalhe = (state: RelState, doc: string, signal?: AbortSignal) =>
  api("GET", detalhePath(state, doc), detalheSchema, undefined, signal);

// ---- textos ----

const LIQUIDO_MOTIVO_LABEL: Record<string, string> = {
  SEM_DADO_DEBITOS: "sem documento de débito com valor", SEM_DADO_CREDITOS: "sem documento de crédito com valor",
  SEM_DADO_NOS_DOIS_FEEDS: "sem documento com valor em débitos e créditos",
};
const LIQUIDO_SINAL_LABEL: Record<string, string> = {
  A_PAGAR: "A pagar (não é valor a recolher)", SALDO_CREDOR_LIQUIDO: "Saldo credor líquido", ZERO: "Zero",
};
export const liquidoSinalTexto = (sinal: string | null) => (sinal ? LIQUIDO_SINAL_LABEL[sinal] ?? "Sinal não reconhecido" : "Não se aplica");
export const liquidoMotivoTexto = (motivo: string | null) => (motivo ? LIQUIDO_MOTIVO_LABEL[motivo] ?? "motivo não reconhecido" : "");
/** Valor exato do líquido; indisponível sempre com o motivo, nunca "0,00" por ausência. */
export function liquidoTexto(item: Pick<SaldoLiquido, "valor" | "motivo">): string {
  return item.valor === null ? `Indisponível: ${liquidoMotivoTexto(item.motivo)}` : formatMoney(item.valor);
}
export const PARCELA_LABEL: Record<string, string> = { debito_saldo: "Σ saldo devedor (débitos)", credito_saldo: "Σ saldo credor (créditos)" };

/** SPEC 04E: leitura tipada com lote ainda sem histórico (503 próprio, sem cair para a leitura antiga). */
export const historicoPendente = (error: { status: number; code?: string } | undefined) =>
  error?.status === 503 && error.code === "HISTORICO_PENDENTE";
export const HISTORICO_PENDENTE_TEXTO = "O histórico tipado dos arquivos da Receita ainda não foi gerado para algum lote deste escopo. "
  + "Os totais não são exibidos para não misturar leituras. Um administrador pode recarregar o histórico em Receita Federal.";
/** SPEC 06H: título do erro da exportação; a explicação vem do servidor (ex.: 429 EXPORTACAO_EM_ANDAMENTO). */
export function tituloErroExportacao(code: string | undefined): string {
  if (code === "EXPORTACAO_EM_ANDAMENTO") return "Exportação em andamento";
  if (code === "EXPORTACAO_ACIMA_DO_LIMITE") return "Recorte acima do limite de exportação";
  return "Não foi possível exportar";
}

/** SPEC 06H: a explicação vem do servidor; repetir não resolve (`repetirResolve`). */
export const ACIMA_DO_TETO_TITULO = "Período acima do limite da leitura";

/** Título e mensagem do estado de erro: o histórico pendente tem texto próprio (o protocolo de suporte é mantido). */
export function erroRelatorio(error: ApiError, title: string): { title: string; error: ApiError } {
  if (error.code === "RELATORIO_ACIMA_DO_TETO") return { title: ACIMA_DO_TETO_TITULO, error };
  if (!historicoPendente(error)) return { title, error };
  return { title: "Histórico da Receita pendente neste escopo",
    error: new ApiError(error.status, HISTORICO_PENDENTE_TEXTO, {}, { code: error.code, correlationId: error.correlationId, retryable: error.retryable }) };
}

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
export const parceiroOrigemTexto = (origem: "RECOLHIMENTO" | "SAP" | "DERIVADO_DA_CHAVE") =>
  origem === "RECOLHIMENTO" ? "informado nos recolhimentos da Receita" : origem === "SAP" ? "informado pelo SAP" : "derivado da chave de acesso";
const PARCEIRO_MOTIVO_LABEL: Record<string, string> = {
  SAIDA_SEM_DESTINATARIO_NA_CHAVE: "a chave de saída só traz o emitente (a própria empresa), não o destinatário",
  CHAVE_FORA_DO_FORMATO_44: "chave fora do formato de 44 dígitos",
  MODELO_SEM_REGRA_CONFIRMADA: "modelo do documento sem regra confirmada pelo Fiscal",
  MODELO_DIVERGENTE_DA_CHAVE: "modelo informado pela Receita difere do modelo da chave",
  EMITENTE_INVALIDO_NA_CHAVE: "emitente da chave não é um CNPJ",
  EMITENTE_E_A_PROPRIA_EMPRESA: "o emitente da chave é a própria empresa",
  SAP_PARCEIROS_DIVERGENTES: "linhas do SAP com parceiros diferentes",
  RECOLHIMENTO_FORNECEDORES_DIVERGENTES: "recolhimentos da Receita com fornecedores diferentes para a mesma chave",
};
export const parceiroMotivoLabel = (motivo: string) => PARCEIRO_MOTIVO_LABEL[motivo] ?? "Motivo não reconhecido";

export const COBERTURA_LABEL: Record<string, string> = { COMPLETA: "Completa", INCOMPLETA: "Incompleta", NAO_IMPORTADA: "Não importada" };
export const ORIGEM_DADO_LABEL: Record<string, string> = { RECOLHIMENTO: "recolhimentos da Receita", SAP: "informado pelo SAP", DERIVADO_DA_CHAVE: "derivado da chave" };
export const FONTE_LABEL: Record<string, string> = { RECEITA: "Receita", SAP: "SAP", APLICACAO: "Calculado pela aplicação" };
export const RESSALVA_LABEL: Record<string, string> = {
  INCLUI_REGISTROS_SEM_REGRA: "Inclui registros da Receita sem regra aprovada (mais de um registro ou origem diferente de 0).",
  AGREGACAO_N1_NAO_APROVADA: "Soma itens distintos do SAP por chave (regra N:1 não aprovada pelo Fiscal).",
};

const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const faixa = (de?: string, ate?: string) => de && ate ? `${dataBr(de)} a ${dataBr(ate)}` : de ? `desde ${dataBr(de)}` : `até ${dataBr(ate!)}`;
const valorBr = (value: string) => value.replace(".", ",");

/** Chips dos filtros aplicados: rótulo legível e a chave que o remove. Datas e faixas viram um chip só. */
export function filterChips(state: RelState): { key: FilterKey; label: string }[] {
  const chips: { key: FilterKey; label: string }[] = [];
  if (state.operacao) chips.push({ key: "operacao", label: state.operacao === "entrada" ? "Entradas" : "Saídas" });
  if (state.situacao) chips.push({ key: "situacao", label: `Situação: ${situacaoLabel(state.situacao)}` });
  if (state.parceiro) chips.push({ key: "parceiro", label: `Parceiro contém ${state.parceiro}` });
  if (state.chave) chips.push({ key: "chave", label: `Chave contém ${state.chave}` });
  if (state.nota) chips.push({ key: "nota", label: `Nota ${state.nota}` });
  if (state.origem) chips.push({ key: "origem", label: `Origem ${state.origem}` });
  if (state.modelo) chips.push({ key: "modelo", label: `Modelo ${state.modelo}` });
  if (state.serie) chips.push({ key: "serie", label: `Série ${state.serie}` });
  if (state.valorCampo) {
    const limites = [state.valorMin && `≥ ${valorBr(state.valorMin)}`, state.valorMax && `≤ ${valorBr(state.valorMax)}`].filter(Boolean).join(" e ");
    chips.push({ key: "valorCampo", label: `${COLUMN_LABEL[state.valorCampo] ?? "Valor"} ${limites}` });
  }
  if (state.emissaoDe || state.emissaoAte) chips.push({ key: state.emissaoDe ? "emissaoDe" : "emissaoAte", label: `Emissão ${faixa(state.emissaoDe, state.emissaoAte)}` });
  if (state.grupoFornecedor) chips.push({ key: "grupoFornecedor", label: state.grupoFornecedor === NAO_IDENTIFICADO ? "Fornecedor não identificado" : `Fornecedor ${formatCnpj(state.grupoFornecedor)}` });
  if (state.estagioApropriacao) chips.push({ key: "estagioApropriacao", label: ESTAGIO_LABEL[state.estagioApropriacao] });
  if (state.idadeFaixa) chips.push({ key: "idadeFaixa", label: state.idadeFaixa === "SEM_IDADE" ? "Sem idade" : `Idade ${faixaTexto(state.idadeFaixa)}` });
  if (state.atualizacaoDe || state.atualizacaoAte) chips.push({ key: state.atualizacaoDe ? "atualizacaoDe" : "atualizacaoAte", label: `Atualização ${faixa(state.atualizacaoDe, state.atualizacaoAte)}` });
  return chips;
}
/** Remover o chip de datas tira o intervalo inteiro. */
export const removeChipState = (state: RelState, key: FilterKey): RelState => {
  if (key === "emissaoDe" || key === "emissaoAte") return removeFilterState(removeFilterState(state, "emissaoDe"), "emissaoAte");
  if (key === "atualizacaoDe" || key === "atualizacaoAte") return removeFilterState(removeFilterState(state, "atualizacaoDe"), "atualizacaoAte");
  return removeFilterState(state, key);
};

export function describeRelFilters(state: RelState): string[] {
  return filterChips(state).map((chip) => chip.label.charAt(0).toLowerCase() + chip.label.slice(1));
}

const SEM_ATRIBUTO_LABEL: Record<keyof SemAtributo, [string, string]> = {
  parceiro: ["sem parceiro conhecido", "sem parceiro conhecido"], nota: ["sem número de nota", "sem número de nota"],
  origem: ["sem registro da Receita (origem)", "sem registro da Receita (origem)"], modelo: ["sem registro da Receita (modelo)", "sem registro da Receita (modelo)"],
  serie: ["sem série derivável da chave", "sem série derivável da chave"], emissao: ["sem data de emissão", "sem data de emissão"],
  atualizacao: ["sem data de atualização", "sem data de atualização"], valor: ["sem valor no campo filtrado", "sem valor no campo filtrado"],
};
/** "Fora do recorte por atributo desconhecido": só os atributos com contagem. */
export const semAtributoTexto = (sem: SemAtributo): string[] =>
  (Object.keys(SEM_ATRIBUTO_LABEL) as (keyof SemAtributo)[]).filter((key) => sem[key] > 0)
    .map((key) => `${sem[key]} ${SEM_ATRIBUTO_LABEL[key][sem[key] === 1 ? 0 : 1]}`);

/** Cobertura resumida por fonte para a faixa compacta: completa só se as duas naturezas forem completas. */
export function coberturaResumo(contexto: Contexto): { receita: string; sap: string } {
  const combina = (lado: Contexto["cobertura"]["receita"]) => {
    const values = [lado.entrada.situacao, lado.saida.situacao];
    if (values.every((v) => v === "COMPLETA")) return "COMPLETA";
    if (values.every((v) => v === "NAO_IMPORTADA")) return "NAO_IMPORTADA";
    return "INCOMPLETA";
  };
  return { receita: combina(contexto.cobertura.receita), sap: combina(contexto.cobertura.sap) };
}
export const APROVACAO_LABEL: Record<string, string> = { NAO_APROVADA: "Não aprovada" };
/** Rótulo de célula ausente por coluna da visão (ausente nunca vira zero). */
export const isPageBeyondTotal = (lista: { pagina: number; totalPaginas: number; total: number }) => lista.total > 0 && lista.pagina > lista.totalPaginas;

export const coverageMetric = (visao: Visao) => (visao === "creditos" ? "CREDITO_APURADO" : "DEBITO_APURADO");

const dia = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
/** Dia civil em Brasília (mesmo fuso dos filtros de data do servidor); texto ilegível volta como veio. */
export function formatDay(iso: string | null): string {
  if (iso === null) return "Não informado";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dia.format(date);
}
