import { z } from "zod";
import { api } from "./api.ts";
import { formatDateTime } from "./format.ts";
import { AMBIENTES_REAIS } from "./receita.ts";

/**
 * SPEC 06F-4 · monitoramento da integração com a Receita (só ADMIN). Só leitura: GET /api/v1/rfb/monitoramento
 * (agregados por ambiente e tokens) e GET /api/v1/rfb/eventos (linha do tempo). Sem polling: a tela relê quando a
 * versão da configuração muda ou o administrador pede "Atualizar". Os eventos chegam com jobId/empresaId/atorId, que o
 * schema descarta (a tela não os mostra). Nada é enviado à Receita a partir daqui.
 */

const instante = z.iso.datetime({ offset: true });
const contagem = z.number().int().min(0).max(2_147_483_647);
const limite = z.number().int().min(1).max(2_147_483_647);

export const TIPOS_EVENTO = [
  "CONFIG_ALTERADA", "CREDENCIAL_ALTERADA", "TOKEN_DESFECHO", "TESTE_SOLICITADO", "TESTE_CONCLUIDO",
  "CONSULTA_SOLICITADA", "CONSULTA_ESTADO", "CONSULTA_INGERIDA", "JOB_ADIADO", "JOB_FALHOU",
] as const;
export type TipoEvento = (typeof TIPOS_EVENTO)[number];
export const TIPO_EVENTO_LABEL: Record<TipoEvento, string> = {
  CONFIG_ALTERADA: "Configuração alterada",
  CREDENCIAL_ALTERADA: "Credencial alterada",
  TOKEN_DESFECHO: "Pedido de token à Receita",
  TESTE_SOLICITADO: "Teste de conexão solicitado",
  TESTE_CONCLUIDO: "Teste de conexão concluído",
  CONSULTA_SOLICITADA: "Consulta solicitada",
  CONSULTA_ESTADO: "Andamento da consulta",
  CONSULTA_INGERIDA: "Consulta importada",
  JOB_ADIADO: "Tarefa adiada",
  JOB_FALHOU: "Tarefa encerrada com falha",
};
/** Rótulo pt-BR do tipo; tipo novo do servidor aparece como veio (nunca some). */
export const tipoEventoLabel = (tipo: string) => (TIPO_EVENTO_LABEL as Record<string, string>)[tipo] ?? tipo;

export const RESULTADOS = ["SUCESSO", "FALHA", "PENDENTE"] as const;
export type Resultado = (typeof RESULTADOS)[number];
export const RESULTADO_LABEL: Record<Resultado, string> = { SUCESSO: "Sucesso", FALHA: "Falha", PENDENTE: "Pendente" };

const ocorrenciaSchema = z.object({
  ocorridoEm: instante, tipo: z.enum(TIPOS_EVENTO), codigo: z.string().regex(/^[A-Z0-9_]{1,64}$/),
  correlationId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
});
export type Ocorrencia = z.infer<typeof ocorrenciaSchema>;
const ambienteSchema = z.object({
  jobs: z.object({ naFila: contagem, emExecucao: contagem, concluidos24h: contagem, falhas24h: contagem }),
  aberturas: z.object({
    limiteDiario: limite, usadasHoje: contagem, cotasBloqueadas: contagem, proximaLiberacaoEm: instante.nullable(),
  }),
  ultimoSucesso: ocorrenciaSchema.nullable(), ultimaFalha: ocorrenciaSchema.nullable(),
});
export type AmbienteMonitorado = z.infer<typeof ambienteSchema>;
export const monitoramentoSchema = z.object({
  geradoEm: instante,
  versaoAtiva: z.object({ versao: limite, ambiente: z.enum(AMBIENTES_REAIS), sigla: z.enum(["QAS", "PRD"]) }).nullable(),
  ambientes: z.object({ homologacao: ambienteSchema, producao: ambienteSchema }),
  tokens: z.object({
    limitePorHora: limite, reservasUltimaHora: contagem, credenciaisNoLimite: contagem, proximaLiberacaoEm: instante.nullable(),
  }),
});
export type Monitoramento = z.infer<typeof monitoramentoSchema>;

/** SPEC 06G: motivo fechado; mesma lista de cbs/rfb_http.py, src/rfbEvents.ts e do CHECK da migration 202612180001. */
export const MOTIVOS = [
  "TIMEOUT", "TRANSPORTE", "RESPOSTA_INVALIDA", "HTTP_INESPERADO", "SEM_TIQUETE", "SITUACAO_DESCONHECIDA",
  "TICKET_CONFLICT", "REIVINDICADA", "OBJETO_HTTP",
] as const;

/** Sem jobId, empresaId e atorId: o zod descarta as chaves não declaradas. SPEC 06G: HTTP e motivo (ausente = nulo). */
export const eventoSchema = z.object({
  id: limite, ocorridoEm: instante, correlationId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
  tipo: z.string().regex(/^[A-Z_]{1,32}$/), ambiente: z.enum(AMBIENTES_REAIS), codigo: z.string().regex(/^[A-Z0-9_]{1,64}$/),
  resultado: z.enum(RESULTADOS),
  httpStatus: z.number().int().min(100).max(599).nullable().default(null),
  motivo: z.enum(MOTIVOS).nullable().default(null),
});
export type Evento = z.infer<typeof eventoSchema>;
export const eventosSchema = z.object({ itens: z.array(eventoSchema), proximo: limite.nullable() });
export type Eventos = z.infer<typeof eventosSchema>;

export const PAGE_SIZE = 20;
export const fetchMonitoramento = (signal?: AbortSignal) =>
  api("GET", "/v1/rfb/monitoramento", monitoramentoSchema, undefined, signal);

/** Página carregada junto com o cursor pedido: a tela só mostra itens da página que está na pilha. */
export type EventosCarregados = { antes: number | undefined; page: Eventos };
export async function fetchEventos(antes: number | undefined, signal?: AbortSignal): Promise<EventosCarregados> {
  const query = new URLSearchParams({ limite: String(PAGE_SIZE) });
  if (antes !== undefined) query.set("antes", String(antes));
  return { antes, page: await api("GET", `/v1/rfb/eventos?${query}`, eventosSchema, undefined, signal) };
}
export const eventosDaPagina = (loaded: EventosCarregados | undefined, antes: number | undefined) =>
  loaded && loaded.antes === antes ? loaded.page : undefined;

/** Pilha de cursores da linha do tempo: [undefined] = primeira página. */
export type Pilha = readonly (number | undefined)[];
export const PRIMEIRA: Pilha = [undefined];
export const proxima = (pilha: Pilha, proximo: number | null): Pilha => proximo === null ? pilha : [...pilha, proximo];
export const anterior = (pilha: Pilha): Pilha => pilha.length > 1 ? pilha.slice(0, -1) : pilha;
/** "Atualizar": nova leitura (tick) e volta à primeira página da linha do tempo. */
export const atualizar = (estado: { tick: number; pilha: Pilha }) => ({ tick: estado.tick + 1, pilha: PRIMEIRA });

export const SITUACOES = [
  { chave: "naFila", rotulo: "Na fila" },
  { chave: "emExecucao", rotulo: "Em execução" },
  { chave: "concluidos24h", rotulo: "Concluídos nas últimas 24 h" },
  { chave: "falhas24h", rotulo: "Falhas nas últimas 24 h" },
] as const satisfies readonly { chave: keyof AmbienteMonitorado["jobs"]; rotulo: string }[];

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

export function aberturasText(a: AmbienteMonitorado["aberturas"]): string {
  const parts = [`${a.usadasHoje} hoje`, `limite de ${a.limiteDiario} por credencial e fonte`,
    plural(a.cotasBloqueadas, "bloqueada", "bloqueadas")];
  if (a.proximaLiberacaoEm) parts.push(`libera em ${formatDateTime(a.proximaLiberacaoEm)}`);
  return parts.join(" · ");
}

export function tokensText(t: Monitoramento["tokens"]): string {
  const parts = [plural(t.reservasUltimaHora, "pedido na última hora", "pedidos na última hora"),
    `limite de ${t.limitePorHora} por hora por credencial, somando QAS e PRD`,
    plural(t.credenciaisNoLimite, "credencial no limite", "credenciais no limite")];
  if (t.proximaLiberacaoEm) parts.push(`libera em ${formatDateTime(t.proximaLiberacaoEm)}`);
  return parts.join(" · ");
}

export const staleText = (geradoEm: string) => `Leitura de ${formatDateTime(geradoEm)}, não atualizada.`;

/**
 * O servidor já está numa versão mais nova que a da tela (outro admin trocou). Versão do servidor menor = leitura do
 * monitoramento anterior ao salvamento feito nesta tela; não é mudança e não gera alerta.
 */
export const configMudou = (versaoAtiva: Monitoramento["versaoAtiva"], versaoTela: number) =>
  versaoAtiva !== null && versaoAtiva.versao > versaoTela;

export type Passo = "first" | "prev" | "next";
/**
 * Depois de navegar na linha do tempo: "aguardar" enquanto a página pedida não chegou (no primeiro render após o clique
 * o carregamento ainda não começou); "titulo" quando o botão usado ficou indisponível (fim, início ou erro) e o foco
 * deve ir ao título do painel; "manter" quando o botão segue disponível.
 */
export function focoAposNavegar(estado: {
  passo: Passo | null; loading: boolean; carregada: boolean; erro: boolean; proximo: number | null; noInicio: boolean;
}): "aguardar" | "titulo" | "manter" {
  if (estado.passo === null || estado.loading || (!estado.carregada && !estado.erro)) return "aguardar";
  const ended = estado.passo === "next" ? estado.proximo === null : estado.noInicio;
  return ended ? "titulo" : "manter";
}
