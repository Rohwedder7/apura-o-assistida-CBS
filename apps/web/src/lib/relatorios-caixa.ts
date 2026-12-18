/**
 * SPEC 05L: Caixa (pagamentos e recolhimentos), APIs (estado dos quatro feeds), composição dos débitos e histórico do
 * documento. Lógica pura e testável: caminhos de /api/v1/relatorios, schemas zod estritos e textos. Nenhuma regra
 * fiscal: vigência, totais, "fecha", contraparte e alterações vêm do servidor. Dinheiro é string decimal; DARF, CNPJ e
 * chave são texto. Sem DARF a emitir: `numeroDarf` só identifica a linha paga.
 */
import { z } from "zod";
import { api } from "./api.ts";
import { formatCnpj } from "./format.ts";
import { isDecimal } from "./money.ts";
import {
  AMBIENTES_REL, caixaOrdem, CAIXA_SORT, contextoSchema, type Perspectiva, PERSPECTIVAS, procedenciaReceitaSchema, type RelState,
} from "./relatorios.ts";

const money = z.string().refine(isDecimal, "decimal");
const code = z.string().regex(/^[A-Z0-9_]{1,64}$/);
const contagem = z.number().int().nonnegative();
const RAIZ = /^[0-9A-Z]{8}$/;
const PA = /^20[2-9]\d-(0[1-9]|1[0-2])$/;
const DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const CNPJ14 = /^\d{14}$/;
const LIMITE = z.string().refine((v) => PA.test(v) || DATA.test(v), "PA ou data");
const cobertura = z.strictObject({ situacao: z.enum(["COMPLETA", "INCOMPLETA"]), motivos: z.array(code) });
const contextoLeitura = {
  environment: z.enum(AMBIENTES_REL), baseCnpj: z.string().regex(RAIZ), aprovacaoFiscal: z.literal("NAO_APROVADA"),
  evidencia: z.enum(["SINTETICA_SOFTWARE", "RECEITA_SEM_SAP"]), procedencia: procedenciaReceitaSchema,
};

// ---- caminhos ----

export const perspectivaDe = (state: RelState): Perspectiva => state.perspectiva ?? "pagamentos";

/** Caixa: base PA usa o PA do escopo; base de data usa o intervalo escolhido. Ordem e direção sempre explícitas. */
export function caixaPath(state: RelState): string {
  const params = new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz });
  if (state.base && state.de && state.ate) { params.set("base", state.base); params.set("de", state.de); params.set("ate", state.ate); }
  else { params.set("base", "pa"); params.set("pa", state.pa); }
  if (state.tipo && perspectivaDe(state) === "pagamentos") params.set("tipo", state.tipo);
  if (state.darf) params.set("numeroDarf", state.darf);
  if (state.chaveDfe) params.set("chave", state.chaveDfe);
  const ordem = caixaOrdem(state);
  params.set("ordenar", ordem.campo);
  params.set("direcao", ordem.direcao);
  params.set("pagina", String(state.pagina));
  params.set("tamanho", String(state.tamanho));
  return `/v1/relatorios/caixa/${perspectivaDe(state)}?${params}`;
}
export const apisPath = (state: RelState) =>
  `/v1/relatorios/apis?${new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz })}`;
export const composicaoPath = (state: RelState) =>
  `/v1/relatorios/debitos/composicao?${new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, pa: state.pa })}`;
export const historicoPath = (state: RelState, doc: string) =>
  `/v1/relatorios/documentos/${encodeURIComponent(doc)}/historico?${new URLSearchParams({ environment: state.ambiente, baseCnpj: state.raiz, pa: state.pa })}`;

// ---- schemas ----

const linhaCaixa = z.strictObject({
  numeroDarf: z.string().regex(/^\d{17}$/), tipo: z.union([z.literal(1), z.literal(2)]), sequencial: z.number().int().positive(),
  dataArrecadacao: z.string().regex(DATA), vencimento: z.string().regex(DATA), pa: z.string().regex(PA),
  contraparte: z.string().regex(CNPJ14).nullable(), chaveDfe: z.string().min(1).max(100).nullable(),
  principal: money, multa: money, juros: money, total: money, fecha: z.boolean(),
});
export type LinhaCaixa = z.infer<typeof linhaCaixa>;
const totaisCaixa = z.strictObject({ principal: money, multa: money, juros: money, total: money });
export const caixaSchema = z.strictObject({
  contexto: z.strictObject({
    ...contextoLeitura, perspectiva: z.enum(PERSPECTIVAS), rotulo: z.string(), base: z.enum(["pa", "arrecadacao", "vencimento"]),
    de: LIMITE, ate: LIMITE, corte: z.string(), cobertura: cobertura.nullable(),
    historico: z.strictObject({ lotesOficiais: contagem, semHistorico: contagem }),
    regras: z.record(z.string(), z.string()), ordenacao: z.strictObject({ campo: z.enum(CAIXA_SORT), direcao: z.enum(["asc", "desc"]) }),
  }),
  total: contagem, pagina: z.number().int().positive(), tamanho: z.number().int().positive().max(100), totalPaginas: z.number().int().positive(),
  totais: totaisCaixa.nullable(), linhasQueNaoFecham: contagem, conflitos: contagem, linhas: z.array(linhaCaixa).max(100),
}).refine((c) => (c.total === 0) === (c.totais === null), "totais só com linhas")
  .refine((c) => c.contexto.perspectiva === "pagamentos" || c.linhas.every((l) => l.tipo === 1), "recolhimento só tipo 1");
export type Caixa = z.infer<typeof caixaSchema>;

const feedEstado = z.strictObject({
  feed: z.enum(["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]), rotulo: z.string(), cobertura: cobertura.nullable(),
  consulta: z.strictObject({ estado: code, rotulo: z.string(), em: z.string(), errorCode: code.nullable() }).nullable(),
  ingestao: z.strictObject({ versao: z.number().int().positive(), geradoEm: z.string(), capturadoEm: z.string(), registros: contagem }).nullable(),
  lotes: contagem, semHistorico: contagem, desvios: contagem,
});
export type FeedEstado = z.infer<typeof feedEstado>;
export const apisSchema = z.strictObject({
  contexto: z.strictObject(contextoLeitura), feeds: z.array(feedEstado).length(4),
  regras: z.strictObject({ etapas: z.string(), estado: z.string() }),
});
export type Apis = z.infer<typeof apisSchema>;

const CAMPOS_DEBITO = ["apurado", "excedente", "inexigivel", "suspenso", "pgtoAntecipado", "extinto", "saldoDevedor"] as const;
const valoresDebito = z.strictObject(Object.fromEntries(CAMPOS_DEBITO.map((c) => [c, money.nullable()])) as Record<(typeof CAMPOS_DEBITO)[number], z.ZodNullable<typeof money>>);
const omitidosDebito = z.strictObject(Object.fromEntries(CAMPOS_DEBITO.map((c) => [c, contagem])) as Record<(typeof CAMPOS_DEBITO)[number], typeof contagem>);
export const composicaoSchema = z.strictObject({
  contexto: contextoSchema, campos: z.array(z.strictObject({ campo: z.enum(CAMPOS_DEBITO), rotulo: z.string() })).length(7),
  grupos: z.array(z.strictObject({ origem: z.number().int(), modelo: z.number().int(), documentos: contagem, registros: contagem, valores: valoresDebito,
    omitidosZero: omitidosDebito })),
  totais: valoresDebito, omitidosZero: omitidosDebito, documentos: contagem, conflitos: contagem, regras: z.record(z.string(), z.string()),
  origemCalculo: z.literal("CALCULADO_PELA_APLICACAO"), aprovacaoFiscal: z.literal("NAO_APROVADA"),
});
export type Composicao = z.infer<typeof composicaoSchema>;

const versaoSchema = z.strictObject({
  atualizacao: z.string(), conhecidoEm: z.string(), vigente: z.boolean(), conflito: z.boolean(), origem: z.number().int(), modelo: z.number().int(),
  arquivos: z.array(z.strictObject({ loteId: z.string().regex(/^[0-9a-f-]{36}$/), versao: z.number().int().positive(), conhecidoEm: z.string(),
    escritaPor: z.enum(["INGESTAO", "REPROCESSAMENTO", "BACKFILL"]) })).min(1),
  valores: z.array(z.strictObject({ campo: z.string().regex(/^[a-zA-Z]{1,32}$/), rotulo: z.string(), valor: money.nullable() })),
  alteracoes: z.array(z.strictObject({ campo: z.string().regex(/^[a-zA-Z]{1,32}$/), de: money.nullable(), para: money.nullable() })),
});
export type Versao = z.infer<typeof versaoSchema>;
export const historicoSchema = z.strictObject({
  docId: z.string().regex(/^[0-9a-f]{32}$/), operacao: z.enum(["entrada", "saida"]), chave: z.string().min(1).max(100),
  contexto: z.strictObject({ ...contextoLeitura, pa: z.string().regex(PA), corteConhecimento: z.string().nullable() }),
  versoes: z.array(versaoSchema), regras: z.record(z.string(), z.string()),
});
export type Historico = z.infer<typeof historicoSchema>;

export const fetchCaixa = (state: RelState, signal?: AbortSignal) => api("GET", caixaPath(state), caixaSchema, undefined, signal);
export const fetchApis = (state: RelState, signal?: AbortSignal) => api("GET", apisPath(state), apisSchema, undefined, signal);
export const fetchComposicao = (state: RelState, signal?: AbortSignal) => api("GET", composicaoPath(state), composicaoSchema, undefined, signal);
export const fetchHistorico = (state: RelState, doc: string, signal?: AbortSignal) =>
  api("GET", historicoPath(state, doc), historicoSchema, undefined, signal);

// ---- textos ----

export const tipoTexto = (perspectiva: Perspectiva, tipo: 1 | 2) =>
  perspectiva === "recolhimentos" ? "RAD (recolhimento como adquirente)" : tipo === 1 ? "RAD (pago pelo adquirente)" : "PCONT (pago pelo contribuinte)";
export const tipoCurto = (tipo: 1 | 2) => (tipo === 1 ? "RAD" : "PCONT");
export const contraparteTexto = (perspectiva: Perspectiva, linha: Pick<LinhaCaixa, "contraparte" | "tipo">) =>
  linha.contraparte ? formatCnpj(linha.contraparte) : perspectiva === "pagamentos" && linha.tipo === 2 ? "Própria empresa (PCONT)" : "Não informada";
export const contraparteRotulo = (perspectiva: Perspectiva) => (perspectiva === "recolhimentos" ? "Fornecedor" : "Adquirente");
/** Última consulta: ausência é "Sem consulta", nunca 0 nem "concluída". */
export const consultaTexto = (feed: FeedEstado) => (feed.consulta ? feed.consulta.rotulo : "Sem consulta");
export function ingestaoTexto(feed: FeedEstado): string {
  if (!feed.ingestao) return "Sem lote gravado";
  const n = feed.ingestao.registros;
  return n === 0 ? "0 registros (arquivo vazio)" : `${n} ${n === 1 ? "registro" : "registros"}`;
}
export const ESCRITA_LABEL: Record<string, string> = { INGESTAO: "ingestão", REPROCESSAMENTO: "reprocessamento", BACKFILL: "recarga" };
/** Zero por omissão no arquivo (OMITIDO_ZERO): visível ao lado do valor, como no resumo. */
export function omitidoTexto(omitidos: number, registros: number): string | null {
  if (omitidos === 0) return null;
  return omitidos >= registros ? "omitido na fonte" : `${omitidos} ${omitidos === 1 ? "zero" : "zeros"} por omissão`;
}
