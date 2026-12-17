import { z } from "zod";
import { api } from "./api.ts";
import { AMBIENTES_REAIS } from "./receita.ts";
import { MOTIVOS, RESULTADOS, TIPOS_EVENTO } from "./receita-monitoramento.ts";

/**
 * SPEC 06G · trilha de auditoria de UMA consulta à Receita (só ADMIN): GET /api/v1/rfb/consultas/{jobId}/auditoria.
 * Só leitura e sem polling: a tela relê só quando o administrador pede "Atualizar trilha". Cada resposta é marcada com
 * o jobId e a empresa pedidos; resposta de outra consulta (troca rápida de empresa) é descartada no render.
 * Nunca há raiz, CNPJ, tíquete, token ou URL no corpo; só códigos, números e identificadores.
 */

export { MOTIVOS };
export type Motivo = (typeof MOTIVOS)[number];
export const MOTIVO_LABEL: Record<Motivo, string> = {
  TIMEOUT: "Sem resposta no tempo limite",
  TRANSPORTE: "Falha de conexão",
  RESPOSTA_INVALIDA: "Resposta fora do formato esperado",
  HTTP_INESPERADO: "Código HTTP inesperado",
  SEM_TIQUETE: "Resposta sem tíquete",
  SITUACAO_DESCONHECIDA: "Situação desconhecida na resposta",
  TICKET_CONFLICT: "Tíquete já usado por outra consulta",
  REIVINDICADA: "Retomada sem resposta registrada",
  OBJETO_HTTP: "Armazenamento do arquivo recusou",
};
export const motivoLabel = (motivo: Motivo | null) => (motivo ? MOTIVO_LABEL[motivo] : null);

/** "HTTP 500" ou, sem status (sem resposta ou evento anterior à 06G), "HTTP não registrado". */
export const httpText = (status: number | null) => (status === null ? "HTTP não registrado" : `HTTP ${status}`);

export const ORIGEM_LABEL = { api: "Aplicação", worker: "Worker", persistence: "Banco" } as const;

/** Duração legível (ms → "850 ms", "12 s", "3 min 5 s"); nula = null (não mostra). */
export function duracaoText(ms: number | null): string | null {
  if (ms === null) return null;
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

const instante = z.iso.datetime({ offset: true });
const correlation = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);
export const eventoAuditoriaSchema = z.object({
  id: z.number().int().min(1), ocorridoEm: instante, origem: z.enum(["api", "worker", "persistence"]),
  tipo: z.enum(TIPOS_EVENTO), codigo: z.string().regex(/^[A-Z0-9_]{1,64}$/), resultado: z.enum(RESULTADOS),
  duracaoMs: z.number().int().min(0).nullable(), httpStatus: z.number().int().min(100).max(599).nullable(),
  motivo: z.enum(MOTIVOS).nullable(), versaoConfig: z.number().int().min(1).nullable(), correlationId: correlation,
  atorId: z.string().nullable(), associacao: z.enum(["CONSULTA", "PROTOCOLO"]),
});
export type EventoAuditoria = z.infer<typeof eventoAuditoriaSchema>;
export const auditoriaSchema = z.object({
  jobId: z.string().min(1), ambiente: z.enum(AMBIENTES_REAIS), feed: z.string(), situacao: z.string(),
  tentativas: z.number().int().min(0), correlationId: correlation.nullable(), solicitadaEm: instante.nullable(),
  truncado: z.boolean(), correlationIdRequisicao: z.string(), eventos: z.array(eventoAuditoriaSchema),
});
export type Auditoria = z.infer<typeof auditoriaSchema>;

/** Resposta marcada com o que foi pedido e o instante da leitura (relógio do navegador, só para "Lido em"). */
export type AuditoriaCarregada = { jobId: string; companyId: string; lidoEm: string; data: Auditoria };

export async function fetchAuditoria(companyId: string, jobId: string, signal?: AbortSignal): Promise<AuditoriaCarregada> {
  const data = await api("GET",
    `/v1/rfb/consultas/${encodeURIComponent(jobId)}/auditoria?companyId=${encodeURIComponent(companyId)}`,
    auditoriaSchema, undefined, signal);
  return { jobId, companyId, lidoEm: new Date().toISOString(), data };
}

/** Só a trilha desta consulta e desta empresa (o servidor devolve o jobId; confere os dois). */
export function auditoriaDe(loaded: AuditoriaCarregada | undefined, jobId: string, companyId: string): AuditoriaCarregada | undefined {
  return loaded && loaded.jobId === jobId && loaded.companyId === companyId && loaded.data.jobId === jobId ? loaded : undefined;
}

/** Ordem cronológica (id crescente), sem confiar na ordem da resposta. */
export const cronologica = (eventos: readonly EventoAuditoria[]) => [...eventos].sort((a, b) => a.id - b.id);

/** Rótulo do botão que abre e fecha a região. */
export const toggleLabel = (aberta: boolean) => (aberta ? "Ocultar trilha" : "Ver trilha de auditoria");

/** "Atualizar trilha" recusa enquanto carrega (aria-disabled mantém o foco). */
export const podeAtualizar = (loading: boolean) => !loading;

export const NOTA_LEGADO = "Consultas anteriores a esta atualização não têm o código HTTP registrado.";
