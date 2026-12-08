import { z } from "zod";
import { api } from "./api.ts";

/**
 * Sincronização simulada com a Receita (SPEC 02A, tela da 05A). Lógica pura e testável: montagem do POST/GET,
 * intenção com Idempotency-Key, classificação da situação e polling cancelável. A raiz é sempre texto.
 * Estados reais: apps/api/cbs/syncs.py (SyncState) e apps/persistence/src/syncs.ts (transições).
 */

export const SYNC_ENVIRONMENT = "demo" as const;
export type SyncEnvironment = typeof SYNC_ENVIRONMENT;
export const FEEDS = ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"] as const;
export type Feed = (typeof FEEDS)[number];
export const FEED_LABEL: Record<Feed, string> = {
  DEBITOS: "Débitos", CREDITOS: "Créditos", PAGAMENTOS: "Pagamentos", RECOLHIMENTOS: "Recolhimentos",
};

// SPEC 02D (D11): o `ni` do contrato oficial da Receita é numérico; raiz alfanumérica só existe na camada SAP.
const BASE_CNPJ = /^[0-9]{8}$/;
/** Só remove espaço; nunca converte para número (zero à esquerda é significativo) nem muda a caixa. */
export function normalizeBaseCnpj(value: string): string { return value.trim(); }
export function isBaseCnpj(value: string): boolean { return BASE_CNPJ.test(value); }

/** Uma intenção do usuário = uma Idempotency-Key. Reenviar a mesma intenção repete a chave. */
export type SyncIntent = { environment: SyncEnvironment; baseCnpj: string; feed: Feed; idempotencyKey: string };
type KeySource = () => string;
const randomKey: KeySource = () => crypto.randomUUID();

export function newIntent(input: { baseCnpj: string; feed: Feed }, nextKey: KeySource = randomKey): SyncIntent {
  return { environment: SYNC_ENVIRONMENT, baseCnpj: input.baseCnpj, feed: input.feed, idempotencyKey: nextKey() };
}

/**
 * `envio`: o POST não foi confirmado (rede, 5xx); repetir com a mesma chave para não abrir duas solicitações.
 * `execucao`: o job terminou em falha; a mesma chave devolveria o job falho, então é uma nova intenção.
 */
export function retryIntent(intent: SyncIntent, phase: "envio" | "execucao", nextKey: KeySource = randomKey): SyncIntent {
  return phase === "envio" ? intent : { ...intent, idempotencyKey: nextKey() };
}

export const createdSchema = z.object({
  jobId: z.string().min(1), situacao: z.string(), reused: z.boolean(), correlationId: z.string(),
});
export type SyncCreated = z.infer<typeof createdSchema>;

// `situacao` e `job.state` como texto livre: estado novo no servidor não quebra a tela (vira "em andamento").
export const statusSchema = z.object({
  jobId: z.string().min(1), situacao: z.string(), terminal: z.boolean(), feed: z.string(),
  ticket: z.string().nullable(), etaSeconds: z.number().int().nullable(), etaKnown: z.boolean(),
  nextAttemptAt: z.string().nullable(), updatedAt: z.string(),
  job: z.object({ state: z.string(), attempts: z.number().int() }),
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }).nullable(),
  simulated: z.boolean(), correlationId: z.string(),
});
export type SyncStatus = z.infer<typeof statusSchema>;

export function createSync(intent: SyncIntent, signal?: AbortSignal): Promise<SyncCreated> {
  const body = { environment: intent.environment, baseCnpj: intent.baseCnpj, feed: intent.feed };
  return api("POST", "/v1/sincronizacoes", createdSchema, body, signal, { "Idempotency-Key": intent.idempotencyKey });
}

export function statusPath(jobId: string, environment: SyncEnvironment, baseCnpj: string): string {
  const query = new URLSearchParams({ environment, baseCnpj });
  return `/v1/sincronizacoes/${encodeURIComponent(jobId)}?${query}`;
}

export function fetchSync(jobId: string, environment: SyncEnvironment, baseCnpj: string, signal?: AbortSignal): Promise<SyncStatus> {
  return api("GET", statusPath(jobId, environment, baseCnpj), statusSchema, undefined, signal);
}

export type SyncPhase = "andamento" | "sucesso" | "falha" | "incerta";
export type SyncStep = "solicitada" | "abertura" | "fila" | "processamento" | "arquivo" | "fim";
export const SYNC_STEPS: readonly { id: SyncStep; label: string }[] = [
  { id: "solicitada", label: "Solicitação registrada" },
  { id: "abertura", label: "Abertura da consulta simulada" },
  { id: "fila", label: "Aguardando o simulador" },
  { id: "processamento", label: "Processamento no simulador" },
  { id: "arquivo", label: "Obtenção do arquivo sintético" },
  { id: "fim", label: "Encerramento" },
];
export type SyncClassification = { phase: SyncPhase; step: SyncStep; label: string; description: string };

const IN_PROGRESS: Record<string, Omit<SyncClassification, "phase">> = {
  SOLICITADA: { step: "solicitada", label: "Solicitada", description: "A solicitação foi registrada e aguarda o worker." },
  PENDING: { step: "solicitada", label: "Solicitada", description: "A solicitação foi registrada e aguarda o worker." },
  ABRINDO: { step: "abertura", label: "Abrindo", description: "O worker está abrindo a consulta no simulador." },
  COTA_ESGOTADA: {
    step: "abertura", label: "Aguardando cota",
    description: "A cota diária simulada se esgotou; o worker tenta de novo quando ela for liberada.",
  },
  PENDENTE: { step: "fila", label: "Pendente", description: "O simulador recebeu a consulta e ainda não começou a processar." },
  EM_PROCESSAMENTO: { step: "processamento", label: "Em processamento", description: "O simulador está processando a consulta." },
};

/**
 * Nunca declara sucesso por omissão. O servidor marca CONCLUIDA como terminal, mas o arquivo ainda é baixado depois;
 * só `job.state === "SUCCEEDED"` confirma o fim. Situação desconhecida continua "em andamento".
 */
export function classifySync(status: SyncStatus): SyncClassification {
  const { situacao } = status;
  const job = status.job.state;
  if (situacao === "ABERTURA_INCERTA") {
    return {
      phase: "incerta", step: "abertura", label: "Abertura incerta",
      description: "Não foi possível confirmar se a consulta simulada foi aberta. Ela não é repetida automaticamente, para não duplicar a solicitação.",
    };
  }
  if (situacao === "ERRO") return { phase: "falha", step: "processamento", label: "Falhou", description: "O simulador devolveu erro para esta consulta." };
  if (situacao === "EXPIRADA") return { phase: "falha", step: "processamento", label: "Expirada", description: "A consulta simulada expirou antes de o arquivo ser obtido." };
  if (situacao === "CONCLUIDA" || situacao === "DONE") {
    if (job === "SUCCEEDED") return { phase: "sucesso", step: "fim", label: "Concluída", description: "Consulta simulada concluída e arquivo sintético registrado." };
    if (job === "FAILED") return { phase: "falha", step: "arquivo", label: "Falhou ao obter o arquivo", description: "O simulador concluiu, mas o arquivo sintético não pôde ser registrado." };
    return { phase: "andamento", step: "arquivo", label: "Obtendo arquivo", description: "O simulador concluiu; o worker está obtendo e registrando o arquivo sintético." };
  }
  if (job === "FAILED") return { phase: "falha", step: IN_PROGRESS[situacao]?.step ?? "solicitada", label: "Falhou", description: "O worker encerrou a solicitação com falha." };
  const known = IN_PROGRESS[situacao];
  if (known) return { phase: "andamento", ...known };
  return {
    phase: "andamento", step: "solicitada", label: "Em andamento",
    description: "Situação ainda não reconhecida por esta tela; o acompanhamento continua até um desfecho confirmado.",
  };
}

/** Intervalo fixo de 5 s e no máximo 72 consultas (6 min) por acompanhamento; depois, o usuário retoma. */
export const SYNC_POLL = { intervalMs: 5_000, maxAttempts: 72 } as const;

export type PollResult =
  | { kind: "terminal"; status: SyncStatus }
  | { kind: "limite"; status: SyncStatus | undefined }
  | { kind: "cancelado" };

type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;
const defaultSleep: Sleep = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
  signal.addEventListener("abort", done, { once: true });
});

/** Consulta até um desfecho (sucesso, falha ou incerta), o limite ou o cancelamento. Erro de consulta é propagado. */
export async function pollSync({ fetchStatus, onUpdate, signal, sleep = defaultSleep, intervalMs = SYNC_POLL.intervalMs, maxAttempts = SYNC_POLL.maxAttempts }: {
  fetchStatus: (signal: AbortSignal) => Promise<SyncStatus>; onUpdate: (status: SyncStatus) => void; signal: AbortSignal;
  sleep?: Sleep; intervalMs?: number; maxAttempts?: number;
}): Promise<PollResult> {
  let last: SyncStatus | undefined;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal.aborted) return { kind: "cancelado" };
    if (attempt > 0) {
      await sleep(intervalMs, signal);
      if (signal.aborted) return { kind: "cancelado" };
    }
    let status: SyncStatus;
    try {
      status = await fetchStatus(signal);
    } catch (error) {
      if (signal.aborted) return { kind: "cancelado" };
      throw error;
    }
    if (signal.aborted) return { kind: "cancelado" };
    last = status;
    onUpdate(status);
    if (classifySync(status).phase !== "andamento") return { kind: "terminal", status };
  }
  return { kind: "limite", status: last };
}
