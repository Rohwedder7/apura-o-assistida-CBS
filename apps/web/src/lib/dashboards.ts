/**
 * Dashboards (SPEC 05M). Lógica pura e testável: estado na URL, caminhos de /api/v1/relatorios/dashboard, schemas zod
 * estritos, destinos de drill e geometria dos gráficos. Nenhuma regra fiscal e nenhuma soma de dinheiro: séries,
 * comparações, ranking, concentração e contagens vêm calculados do FastAPI. A geometria é um inteiro 0..10000 calculado
 * em bigint (como a ponte da 05G); o valor exato aparece sempre em texto.
 */
import { z } from "zod";
import { api } from "./api.ts";
import { formatPa } from "./demo.ts";
import { formatCents, formatMoney, isDecimal, parseCents } from "./money.ts";
import { caixaPath, caixaSchema } from "./relatorios-caixa.ts";
import {
  AMBIENTES_REL, type AmbienteRel, applyFiltersState, buildRelSearch, changePainelState, changeVisaoState, DEFAULT_PAGE_SIZE, DEFAULT_REL,
  type EstagioApropriacao, estagioDocsState, faixaDocsState, grupoDocsState, procedenciaReceitaSchema, type RelState, restricaoState, secaoState,
  selectIndicatorState, type Visao,
} from "./relatorios.ts";

// ---- estado na URL ----

export const ABAS = ["visao", "creditos", "fornecedores", "debitos", "conciliacao", "integracoes"] as const;
export type Aba = (typeof ABAS)[number];
export const ABA_LABEL: Record<Aba, string> = {
  visao: "Visão geral", creditos: "Créditos", fornecedores: "Fornecedores", debitos: "Débitos", conciliacao: "Conciliação", integracoes: "Integrações",
};
export const JANELAS = [6, 12] as const;
export const TOPS = [10, 20] as const;
export const BASES = ["saldo_credor", "a_apropriar"] as const;
export type BaseFornecedor = (typeof BASES)[number];
export const BASE_LABEL: Record<BaseFornecedor, string> = { saldo_credor: "Saldo credor disponível", a_apropriar: "A apropriar pendente" };
export type DashState = {
  ambiente: AmbienteRel; raiz: string; pa: string; janela: 6 | 12; aba: Aba;
  // Filtros locais da aba Fornecedores (fora dela não vão à URL).
  top: 10 | 20; base: BaseFornecedor; grupo?: string;
};
export const DEFAULT_DASH: DashState = { ambiente: "demo", raiz: DEFAULT_REL.raiz, pa: DEFAULT_REL.pa, janela: 6, aba: "visao", top: 10, base: "saldo_credor" };

const RAIZ = /^[0-9A-Z]{8}$/;
const PA = /^20[2-9]\d-(0[1-9]|1[0-2])$/;
const GRUPO = /^([0-9A-Z]{12}\d{2}|NAO_IDENTIFICADO)$/;

function normalizeDash(state: DashState): DashState {
  const next: DashState = { ...state };
  if (next.aba !== "fornecedores") { next.top = 10; next.base = "saldo_credor"; delete next.grupo; }
  if (next.grupo === undefined) delete next.grupo;
  return next;
}

export function parseDashSearch(search: string): { state: DashState; canonical: string } {
  const params = new URLSearchParams(search);
  const pick = <T extends string | number>(value: T | undefined, allowed: readonly T[], fallback: T): T =>
    value !== undefined && allowed.includes(value) ? value : fallback;
  const inteiro = (name: string) => { const text = params.get(name); return text !== null && /^\d{1,2}$/.test(text) ? Number.parseInt(text, 10) : undefined; };
  const raiz = params.get("raiz");
  const pa = params.get("pa");
  const grupo = params.get("grupo");
  const state = normalizeDash({
    ambiente: pick(params.get("ambiente") as AmbienteRel ?? undefined, AMBIENTES_REL, DEFAULT_DASH.ambiente),
    raiz: raiz && RAIZ.test(raiz) ? raiz : DEFAULT_DASH.raiz,
    pa: pa && PA.test(pa) ? pa : DEFAULT_DASH.pa,
    janela: pick(inteiro("janela") as 6 | 12 | undefined, JANELAS, DEFAULT_DASH.janela),
    aba: pick(params.get("aba") as Aba ?? undefined, ABAS, DEFAULT_DASH.aba),
    top: pick(inteiro("top") as 10 | 20 | undefined, TOPS, DEFAULT_DASH.top),
    base: pick(params.get("base") as BaseFornecedor ?? undefined, BASES, DEFAULT_DASH.base),
    grupo: grupo && GRUPO.test(grupo) ? grupo : undefined,
  });
  return { state, canonical: buildDashSearch(state) };
}

export function buildDashSearch(input: DashState): string {
  const state = normalizeDash(input);
  const params = new URLSearchParams();
  if (state.aba !== DEFAULT_DASH.aba) params.set("aba", state.aba);
  if (state.janela !== DEFAULT_DASH.janela) params.set("janela", String(state.janela));
  if (state.top !== DEFAULT_DASH.top) params.set("top", String(state.top));
  if (state.base !== DEFAULT_DASH.base) params.set("base", state.base);
  if (state.grupo) params.set("grupo", state.grupo);
  if (state.pa !== DEFAULT_DASH.pa) params.set("pa", state.pa);
  if (state.raiz !== DEFAULT_DASH.raiz) params.set("raiz", state.raiz);
  if (state.ambiente !== DEFAULT_DASH.ambiente) params.set("ambiente", state.ambiente);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Trocar de matriz, PA, ambiente ou janela limpa o fornecedor escolhido (pode não existir no novo escopo). */
export const escopoDashState = (state: DashState, escopo: Partial<Pick<DashState, "ambiente" | "raiz" | "pa" | "janela">>): DashState =>
  normalizeDash({ ...state, ...escopo, grupo: undefined });
export const abaState = (state: DashState, aba: Aba): DashState => normalizeDash({ ...state, aba });

// ---- caminhos ----

const escopo = (state: DashState) => new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, pa: state.pa, janela: String(state.janela) });
export const seriePath = (state: DashState) => `/v1/relatorios/dashboard/serie?${escopo(state)}`;
export function fornecedoresDashPath(state: DashState): string {
  const params = escopo(state);
  params.set("base", state.base);
  params.set("top", String(state.top));
  if (state.grupo) params.set("grupo", state.grupo);
  return `/v1/relatorios/dashboard/fornecedores?${params}`;
}
export const conciliacaoDashPath = (state: DashState) => `/v1/relatorios/dashboard/conciliacao?${escopo(state)}`;

/** Estado de /relatorios com o escopo do dashboard (página 1, sem filtros). */
export const relBase = (state: DashState, pa = state.pa, visao: Visao = "creditos"): RelState =>
  ({ ambiente: state.ambiente, visao, raiz: state.raiz, pa, pagina: 1, tamanho: DEFAULT_PAGE_SIZE });
/** Pagamentos do PA (só totais; nunca somados ao extinto): a rota da Caixa (05L) com base PA. */
export const pagamentosPath = (state: DashState) => caixaPath({ ...relBase(state), tamanho: 10 });

// ---- drill: destino sempre pelas funções de estado de /relatorios ----

const href = (rel: RelState) => `/relatorios${buildRelSearch(rel)}`;
const visaoDoIndicador = (id: string): Visao => (id.startsWith("debito_") ? "debitos" : "creditos");
export const INDICADOR_DA_BASE: Record<BaseFornecedor, string> = { saldo_credor: "credito_saldo", a_apropriar: "credito_a_apropriar" };

export const drillIndicador = (state: DashState, id: string, pa = state.pa) => href(selectIndicatorState(relBase(state, pa, visaoDoIndicador(id)), id));
export const drillSaldoLiquido = (state: DashState, pa = state.pa) => href(changeVisaoState(relBase(state, pa), "saldo"));
export const drillEstagio = (state: DashState, estagio: EstagioApropriacao, pa = state.pa) => href(estagioDocsState(relBase(state, pa), estagio));
export const drillGrupo = (state: DashState, grupo: string, pa = state.pa) =>
  href(selectIndicatorState(grupoDocsState(relBase(state, pa), grupo), INDICADOR_DA_BASE[state.base]));
export const drillFaixa = (state: DashState, grupo: string, faixa: string) =>
  href(faixaDocsState(grupoDocsState(relBase(state), grupo), state.base, faixa));
export const drillRestricao = (state: DashState, id: string) => href(restricaoState(relBase(state), id));
export const drillSituacao = (state: DashState, situacao: string, pa = state.pa) =>
  href(applyFiltersState(relBase(state, pa, "conciliacao"), { situacao }));
export const drillParceiro = (state: DashState, cnpj: string) =>
  href(applyFiltersState(relBase(state, state.pa, "conciliacao"), { operacao: "entrada", parceiro: cnpj }));
/** Indicador da visão Conciliação (Receita, SAP ou diferença) e a visão inteira de um PA. */
export const drillIndicadorConciliacao = (state: DashState, id: string) => href(selectIndicatorState(relBase(state, state.pa, "conciliacao"), id));
export const drillConciliacaoPa = (state: DashState, pa: string) => href(relBase(state, pa, "conciliacao"));
export const drillComposicao = (state: DashState) => href(secaoState(relBase(state, state.pa, "debitos"), "composicao"));
export const drillPagamentos = (state: DashState) => href(changePainelState(relBase(state), "caixa"));

// ---- geometria (bigint -> inteiro 0..10000; nunca o valor monetário em número) ----

const ESCALA = 10000n;
const centavos = (valores: readonly (string | null)[]) => valores.map((v) => (v === null ? null : parseCents(v)));

/** Barras de grandezas não negativas: comprimento proporcional ao maior valor (negativo vira 0, com o texto exato ao lado). */
export function escalaBarras(valores: readonly (string | null)[]): (number | null)[] {
  const cents = centavos(valores);
  const max = cents.reduce<bigint>((a, b) => (b !== null && b > a ? b : a), 0n);
  return cents.map((c) => (c === null ? null : max === 0n || c <= 0n ? 0 : Number((c * ESCALA) / max)));
}

/** Linha por PA: posição entre o menor e o maior valor (todos iguais = meio); ausência = lacuna. */
export function escalaLinha(valores: readonly (string | null)[]): (number | null)[] {
  const cents = centavos(valores);
  const presentes = cents.filter((c): c is bigint => c !== null);
  if (!presentes.length) return cents.map(() => null);
  const min = presentes.reduce((a, b) => (b < a ? b : a));
  const max = presentes.reduce((a, b) => (b > a ? b : a));
  return cents.map((c) => (c === null ? null : max === min ? 5000 : Number(((c - min) * ESCALA) / (max - min))));
}

/** Contagem inteira como texto decimal (para a mesma geometria das barras). */
export const contagemDecimal = (n: number | null) => (n === null ? null : `${n}.00`);

// ---- textos ----

export type Comparacao = { atual: string | null; anterior: string | null; delta: string | null; percentual: string | null };
const percentualBr = (p: string) => `${p.startsWith("-") ? "\u2212" : ""}${p.replace("-", "").replace(".", ",")}%`;

/** Delta em texto (ícone escolhido pela direção; nunca cor de bom/ruim). Ausência e base zero ditos em palavras. */
export function comparacaoTexto(item: Comparacao, paAnterior: string | null, paCalendario?: string): { direcao: "alta" | "baixa" | "igual" | "sem"; texto: string } {
  const mes = paAnterior ?? paCalendario;
  if (item.delta === null || paAnterior === null) {
    if (item.atual === null) return { direcao: "sem", texto: "Sem comparação: sem dados no PA" };
    return { direcao: "sem", texto: `Sem comparação: ${mes ? formatPa(mes) : "mês anterior"} sem dados` };
  }
  const delta = parseCents(item.delta);
  const pct = item.percentual === null ? " (percentual não se aplica: base zero)" : ` (${percentualBr(item.percentual)})`;
  if (delta === 0n) return { direcao: "igual", texto: `Sem variação em relação a ${formatPa(paAnterior)}` };
  const abs = delta < 0n ? -delta : delta;
  return { direcao: delta > 0n ? "alta" : "baixa", texto: `${formatCents(abs)} ${delta > 0n ? "a mais" : "a menos"} que ${formatPa(paAnterior)}${pct}` };
}

export const percentualTexto = (valor: string | null) => (valor === null ? "Não informado" : percentualBr(valor));
/** Valor de indicador do PA: lacuna (PA sem lote) e ausência têm palavras próprias, nunca "0,00". */
export const kpiTexto = (valor: string | null, semDados: boolean) => (semDados ? "Sem dados no PA" : valor === null ? "Não informado" : formatMoney(valor));

// ---- schemas ----

const money = z.string().refine(isDecimal, "decimal");
const code = z.string().regex(/^[A-Z0-9_]{1,64}$/);
const contagem = z.number().int().nonnegative();
const paKey = z.string().regex(PA);
const situacaoCobertura = z.enum(["COMPLETA", "INCOMPLETA", "NAO_IMPORTADA"]);
const contextoDash = z.strictObject({
  environment: z.enum(AMBIENTES_REL), baseCnpj: z.string().regex(RAIZ), aprovacaoFiscal: z.literal("NAO_APROVADA"),
  evidencia: z.enum(["SINTETICA_SOFTWARE", "RECEITA_SEM_SAP"]), procedencia: procedenciaReceitaSchema, pa: paKey,
  janela: z.union([z.literal(6), z.literal(12)]), paDe: paKey, paAte: paKey, corteConhecimento: z.string(),
  cortes: z.record(paKey, z.string().nullable()), cobertura: z.record(paKey, z.enum(["COMPLETA", "INCOMPLETA"]).nullable()),
});
export type ContextoDash = z.infer<typeof contextoDash>;
const ladoCobertura = z.strictObject({ situacao: situacaoCobertura, motivos: z.array(code) });
const liquido = z.strictObject({
  valor: money.nullable(), situacao: z.enum(["disponivel", "indisponivel"]),
  motivo: z.enum(["SEM_DADO_DEBITOS", "SEM_DADO_CREDITOS", "SEM_DADO_NOS_DOIS_FEEDS"]).nullable(),
  sinal: z.enum(["A_PAGAR", "SALDO_CREDOR_LIQUIDO", "ZERO"]).nullable(),
}).refine((l) => (l.valor === null) === (l.situacao === "indisponivel"), "saldo líquido incoerente");
const linhaSerie = z.strictObject({
  pa: paKey, situacao: z.enum(["com_dados", "sem_dados"]),
  cobertura: z.strictObject({ situacao: z.enum(["COMPLETA", "INCOMPLETA"]), entrada: ladoCobertura, saida: ladoCobertura }).nullable(),
  credito: z.strictObject({
    apurado: money.nullable(), apropriado: money.nullable(), aApropriar: money.nullable(), saldoCredor: money.nullable(),
    percentualApropriacao: money.nullable(), suspenso: money.nullable(), inapropriavel: money.nullable(), prescrito: money.nullable(),
    inutilizavel: money.nullable(),
  }),
  debito: z.strictObject({
    apurado: money.nullable(), extinto: money.nullable(), suspenso: money.nullable(), saldo: money.nullable(), excedente: money.nullable(),
    inexigivel: money.nullable(), pgtoAntecipado: money.nullable(),
  }),
  saldoLiquido: liquido,
  apropriacao: z.strictObject({ sem: contagem.nullable(), parcial: contagem.nullable(), total: contagem.nullable(), naoInformado: contagem.nullable() }),
});
export type LinhaSerie = z.infer<typeof linhaSerie>;
const comparado = z.strictObject({ atual: money.nullable(), anterior: money.nullable(), delta: money.nullable(), percentual: money.nullable() });
export const serieSchema = z.strictObject({
  contexto: contextoDash, pas: z.array(linhaSerie).min(1).max(12),
  comparacao: z.strictObject({ paAtual: paKey, paAnterior: paKey.nullable(), paAnteriorCalendario: paKey, itens: z.record(z.string().regex(/^[a-z_]{1,40}$/), comparado) }),
  limitacoes: z.array(code), regras: z.record(z.string(), z.string()), origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"),
  aprovacaoFiscal: z.literal("NAO_APROVADA"),
});
export type Serie = z.infer<typeof serieSchema>;

const grupoCampo = z.string().regex(GRUPO);
const faixaId = z.string().regex(/^(\d{1,5}_(\d{1,5}|mais)|SEM_IDADE)$/);
export const fornecedoresDashSchema = z.strictObject({
  contexto: contextoDash, base: z.enum(BASES), top: z.union([z.literal(10), z.literal(20)]), total: money.nullable(),
  ranking: z.array(z.strictObject({ grupo: grupoCampo, valor: money, participacao: money.nullable(), documentos: contagem, divergentes: contagem })).max(20),
  outros: z.strictObject({ valor: money.nullable(), grupos: contagem }),
  concentracao: z.strictObject({ top5: money.nullable(), top10: money.nullable(), top20: money.nullable() }),
  matriz: z.strictObject({ pas: z.array(paKey), linhas: z.array(z.strictObject({ grupo: grupoCampo, valores: z.record(paKey, money.nullable()) })) }),
  aging: z.strictObject({
    dataBase: z.literal("EMISSAO"), referencia: z.string().nullable(),
    faixas: z.array(z.strictObject({ id: faixaId, de: contagem, ate: contagem.nullable() })).min(2),
    linhas: z.array(z.strictObject({ grupo: grupoCampo, valores: z.record(faixaId, money.nullable()), semIdade: money.nullable() })),
  }),
  evolucaoGrupo: z.strictObject({
    grupo: grupoCampo,
    pas: z.array(z.strictObject({
      pa: paKey, situacao: z.enum(["com_dados", "sem_dados"]), apurado: money.nullable(), apropriado: money.nullable(), aApropriar: money.nullable(),
      saldoCredor: money.nullable(), percentualApropriacao: money.nullable(), documentos: contagem,
    })),
  }).nullable(),
  identificacao: z.strictObject({ recolhimentos: z.enum(["COMPLETA", "PENDENTE_HISTORICO", "SEM_LOTE"]) }),
  regras: z.record(z.string(), z.string()),
});
export type FornecedoresDash = z.infer<typeof fornecedoresDashSchema>;

const contagensSchema = z.strictObject({
  conciliado: contagem, divergente: contagem, so_receita: contagem, so_sap: contagem, cobertura_pendente: contagem, ambiguo: contagem,
  nao_comparavel: contagem,
});
export type ContagensConciliacao = z.infer<typeof contagensSchema>;
const valoresLado = z.strictObject({ receita: money.nullable(), sap: money.nullable(), delta: money.nullable() });
export const conciliacaoDashSchema = z.strictObject({
  contexto: contextoDash, disponivel: z.boolean(), motivo: z.enum(["SEM_SAP", "SEM_DADOS_NO_PA"]).nullable(), contagens: contagensSchema.nullable(),
  percentualConciliado: money.nullable(), naoComparaveis: contagem.nullable(),
  valores: z.strictObject({ entrada: valoresLado, saida: valoresLado }).nullable(),
  porFornecedor: z.array(z.strictObject({
    grupo: grupoCampo, documentos: contagem, contagens: contagensSchema, percentualConciliado: money.nullable(), delta: money.nullable(),
  })).max(20),
  porFornecedorTotal: contagem,
  porPa: z.array(z.strictObject({
    pa: paKey, situacao: z.enum(["com_dados", "sem_dados"]), disponivel: z.boolean(), contagens: contagensSchema.nullable(), percentualConciliado: money.nullable(),
  })),
  regras: z.record(z.string(), z.string()),
}).refine((d) => d.disponivel === (d.contagens !== null && d.valores !== null && d.motivo === null), "disponibilidade incoerente");
export type ConciliacaoDash = z.infer<typeof conciliacaoDashSchema>;

export const fetchSerie = (state: DashState, signal?: AbortSignal) => api("GET", seriePath(state), serieSchema, undefined, signal);
export const fetchFornecedoresDash = (state: DashState, signal?: AbortSignal) => api("GET", fornecedoresDashPath(state), fornecedoresDashSchema, undefined, signal);
export const fetchConciliacaoDash = (state: DashState, signal?: AbortSignal) => api("GET", conciliacaoDashPath(state), conciliacaoDashSchema, undefined, signal);
export const fetchPagamentos = (state: DashState, signal?: AbortSignal) => api("GET", pagamentosPath(state), caixaSchema, undefined, signal);

/** O que o dashboard não mostra nesta versão (dito em texto na tela). */
export const FORA_DO_ESCOPO = [
  "SAP real: a conciliação usa o SAP sintético só na demonstração.",
  "Saldo exigível: a tela mostra o saldo devedor informado pela Receita.",
  "Valor liberado: atualização na Receita não é liberação.",
  "Cobertura por competência: a cobertura é declarada por feed, sem PA.",
  "Rejeitados: desvio de schema na ingestão não é documento rejeitado.",
  "DARF e exportação do dashboard: use Relatórios para exportar documentos.",
];
