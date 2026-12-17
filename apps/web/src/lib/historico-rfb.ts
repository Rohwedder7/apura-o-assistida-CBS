import { z } from "zod";
import { api } from "./api.ts";
import { POLL_MS } from "./receita.ts";

/**
 * SPEC 02H · histórico tipado dos arquivos da Receita (só ADMIN; o servidor recusa OPERADOR com 403). Só /api na mesma
 * origem. Nada aqui contata a Receita: a recarga cria tarefas que o worker do ambiente executa relendo o arquivo já
 * guardado; arquivo ausente ou adulterado vira pendência (desvio), nunca dado inventado.
 *
 * Schemas estritos e alinhados a `cbs/historico_rfb.py` (`HistoryStatus`) e `cbs/historico_rfb_api.py` (`BackfillOut`):
 * campo a mais ou a menos = "Resposta inesperada do servidor". Só contagens, códigos e IDs (nunca NI, tíquete ou valor).
 */

export const AMBIENTES_HISTORICO = ["demo", "homologacao", "producao"] as const;
export type AmbienteHistorico = (typeof AMBIENTES_HISTORICO)[number];
export const AMBIENTE_HISTORICO_LABEL: Record<AmbienteHistorico, string> = {
  demo: "Demonstração (simulador)", homologacao: "Produção Restrita (QAS)", producao: "Produção",
};

const RAIZ = /^[0-9A-Z]{8}$/;
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const contagem = z.number().int().min(0).max(2_147_483_647);
const codigo = z.string().regex(/^[A-Z0-9_]{1,64}$/);
const ETAPAS = ["INGESTAO", "BACKFILL", "REPROCESSAMENTO"] as const;
export type Etapa = (typeof ETAPAS)[number];

const jobCounts = z.strictObject({ QUEUED: contagem, RUNNING: contagem, SUCCEEDED: contagem, FAILED: contagem });
export type JobCounts = z.infer<typeof jobCounts>;

export const statusHistoricoSchema = z.strictObject({
  pendentes: z.strictObject({ total: contagem, loteIds: z.array(uuid).max(100) }),
  concluidos: z.strictObject({ INGESTAO: contagem, BACKFILL: contagem, REPROCESSAMENTO: contagem }),
  jobs: z.strictObject({ RFB_BACKFILL: jobCounts, RFB_REPROCESS: jobCounts }),
  drift: z.array(z.strictObject({ etapa: z.enum(ETAPAS), codigo, total: contagem })),
  paridade: z.strictObject({ conferidos: contagem, divergentes: contagem, loteIds: z.array(uuid).max(100) }),
});
export type StatusHistorico = z.infer<typeof statusHistoricoSchema>;

export const backfillSchema = z.strictObject({
  jobs: z.array(z.strictObject({ jobId: uuid, loteId: uuid, criado: z.boolean() })),
  restantes: z.boolean(),
});
export type Backfill = z.infer<typeof backfillSchema>;

/** Raiz aceita pela API (`^[0-9A-Z]{8}$`); fora disso a tela não pergunta nada ao servidor. */
export const raizValida = (raiz: string) => RAIZ.test(raiz);

export function statusUrl(ambiente: AmbienteHistorico, raiz: string): string {
  return `/v1/historico-rfb/status?${new URLSearchParams({ environment: ambiente, baseCnpj: raiz })}`;
}

export function fetchStatusHistorico(ambiente: AmbienteHistorico, raiz: string, signal?: AbortSignal): Promise<StatusHistorico> {
  return api("GET", statusUrl(ambiente, raiz), statusHistoricoSchema, undefined, signal);
}

/** POST idempotente: repetir não duplica tarefa (o servidor devolve 200 com as mesmas). */
export function recarregarHistorico(ambiente: AmbienteHistorico, raiz: string): Promise<Backfill> {
  return api("POST", "/v1/historico-rfb/backfill", backfillSchema, { environment: ambiente, baseCnpj: raiz });
}

/** Escopo da situação lida (ambiente + matriz). Situação de outro escopo nunca é mostrada como a do escopo atual. */
export const escopoDe = (ambiente: AmbienteHistorico, raiz: string) => `${ambiente}:${raiz}`;
export function situacaoDoEscopo(
  lida: { escopo: string; lida: StatusHistorico } | undefined, ambiente: AmbienteHistorico, raiz: string,
): StatusHistorico | undefined {
  return lida && lida.escopo === escopoDe(ambiente, raiz) ? lida.lida : undefined;
}

/** Ambiente inicial do painel: o ativo da instalação; sem ambiente real válido, a demonstração. */
export const ambienteInicial = (ativo: "homologacao" | "producao" | null | undefined): AmbienteHistorico => ativo ?? "demo";

export const emAndamento = (jobs: JobCounts) => jobs.QUEUED + jobs.RUNNING;

export type FaseHistorico = "andamento" | "pendente" | "vazio";
/** Andamento vence: enquanto houver recarga na fila ou rodando, o botão fica desabilitado e o status é relido. */
export function faseHistorico(status: StatusHistorico): FaseHistorico {
  if (emAndamento(status.jobs.RFB_BACKFILL) > 0) return "andamento";
  return status.pendentes.total > 0 ? "pendente" : "vazio";
}

/** Motivo (texto) de o botão estar desabilitado; `undefined` = pode recarregar. Nunca só a aparência desabilitada. */
export function bloqueioRecarga(status: StatusHistorico | undefined, enviando: boolean): string | undefined {
  if (enviando) return "Enviando o pedido de recarga…";
  if (!status) return "Aguardando a situação do histórico.";
  const fase = faseHistorico(status);
  if (fase === "andamento") return "Há uma recarga em andamento; aguarde a conclusão.";
  if (fase === "vazio") return "Nada a recarregar.";
  return undefined;
}

/** Resultado do POST: 202 (criou tarefa) ⇔ algum `criado`; 200 = todas já existiam. Mesma regra de `historico_rfb_api.py`. */
export function resumoRecarga(resultado: Backfill): { http: 200 | 202; texto: string } {
  const criadas = resultado.jobs.filter((job) => job.criado).length;
  const existentes = resultado.jobs.length - criadas;
  const restantes = resultado.restantes ? " Ainda há arquivos além deste lote; peça a recarga de novo quando este terminar." : "";
  if (criadas > 0) {
    const ja = existentes > 0 ? ` ${plural(existentes, "já estava", "já estavam")} na fila.` : "";
    return { http: 202, texto: `Recarga registrada: ${plural(criadas, "arquivo", "arquivos")} na fila do processamento.${ja}${restantes}${ACOMPANHE}` };
  }
  if (existentes > 0) {
    return { http: 200, texto: `Nada novo: ${plural(existentes, "arquivo já estava", "arquivos já estavam")} na fila de recarga.${restantes}` };
  }
  return { http: 200, texto: "Nada a recarregar: todos os arquivos já têm histórico." };
}

const ACOMPANHE = " O resultado aparece na situação acima; arquivo ausente ou adulterado entra em Pendências.";
const plural = (total: number, um: string, varios: string) => `${total} ${total === 1 ? um : varios}`;

export const ESCRITA_LABEL: Record<Etapa, string> = {
  INGESTAO: "Na importação", BACKFILL: "Pela recarga", REPROCESSAMENTO: "Pelo reprocessamento",
};
export const ETAPA_LABEL: Record<Etapa, string> = {
  INGESTAO: "Importação", BACKFILL: "Recarga", REPROCESSAMENTO: "Reprocessamento",
};

const DESVIO_LABEL: Record<string, string> = {
  BRUTO_AUSENTE: "Arquivo guardado não encontrado",
  HASH_DIVERGENTE: "Arquivo guardado diferente do registrado (possível adulteração)",
  SCHEMA_DESCONHECIDO: "Versão de layout desconhecida",
  PARIDADE_DIVERGENTE: "Valores diferentes dos já importados",
  TIQUETE_AUSENTE: "Consulta sem o protocolo original",
  ARQUIVO_SCHEMA_INCOMPATIVEL: "Arquivo fora do layout vigente",
};
/** Rótulo pt-BR do desvio; código novo do servidor aparece como veio (nunca some). */
export const desvioLabel = (codigo: string) => DESVIO_LABEL[codigo] ?? codigo;

export const comHistorico = (status: StatusHistorico) =>
  status.concluidos.INGESTAO + status.concluidos.BACKFILL + status.concluidos.REPROCESSAMENTO;

/** Frase da situação ao lado do selo. "Nada a recarregar" distingue ambiente sem arquivo de ambiente já completo. */
export function fraseSituacao(status: StatusHistorico): string {
  const fase = faseHistorico(status);
  if (fase === "andamento") return `A situação é relida a cada ${POLL_MS / 1000} s enquanto esta página estiver aberta.`;
  if (fase === "pendente") return `${plural(status.pendentes.total, "arquivo importado ainda não tem", "arquivos importados ainda não têm")} histórico.`;
  const total = comHistorico(status);
  return total === 0 ? "Nenhum arquivo importado neste ambiente para esta matriz."
    : `${total === 1 ? "O arquivo importado já tem" : `Os ${total} arquivos importados já têm`} histórico.`;
}

export const totalDesvios = (status: StatusHistorico) => status.drift.reduce((soma, item) => soma + item.total, 0);
