import { Prisma } from "./generated/client.js";
import { logEvent } from "./log.js";

/**
 * SPEC 06F-3 (ADR 018 D6) · eventos da integração com a Receita ("RfbEvent", append-only).
 *
 * `recordEvent` é o ÚNICO ponto de escrita. Roda dentro da transação do fato, sob `SAVEPOINT rfb_event`:
 * - fato revertido = evento revertido junto (mesma transação);
 * - evento que falha (CHECK, gatilho, banco) = `ROLLBACK TO SAVEPOINT`, linha `rfb_event_failed` no log (só tipo, causa
 *   e correlationId) e o fato segue; nunca relança. O evento pode faltar; a trilha de configuração continua nas versões.
 * Ambiente `demo` (ou qualquer outro fora de homologacao|producao) nunca gera evento. Nada de texto livre: tipo, origem,
 * resultado e código são fechados; nunca payload, raiz, CNPJ, token, ticket, host ou URL. Eventos de job leem o
 * próprio job: `Job.correlationId`, `COALESCE(configVersion, 1)` e `empresaId` só quando exatamente uma empresa tem a
 * raiz do job (a raiz nunca é gravada).
 */
export const EVENT_TYPES = [
  "CONFIG_ALTERADA", "CREDENCIAL_ALTERADA", "TOKEN_DESFECHO", "TESTE_SOLICITADO", "TESTE_CONCLUIDO",
  "CONSULTA_SOLICITADA", "CONSULTA_ESTADO", "CONSULTA_INGERIDA", "JOB_ADIADO", "JOB_FALHOU",
] as const;
export const EVENT_ORIGINS = ["api", "worker", "persistence"] as const;
export const EVENT_RESULTS = ["SUCESSO", "FALHA", "PENDENTE"] as const;
export const EVENT_ENVIRONMENTS = ["homologacao", "producao"] as const;
/** SPEC 06G: motivo fechado (mesma lista no CHECK da migration 202612180001, em cbs/rfb_http.py e na tela). */
export const MOTIVOS = [
  "TIMEOUT", "TRANSPORTE", "RESPOSTA_INVALIDA", "HTTP_INESPERADO", "SEM_TIQUETE", "SITUACAO_DESCONHECIDA",
  "TICKET_CONFLICT", "REIVINDICADA", "OBJETO_HTTP",
] as const;
export type Motivo = typeof MOTIVOS[number];
export const HTTP_MIN = 100;
export const HTTP_MAX = 599;
/** Schemas das rotas que recebem os campos (valor inválido = 400 pelo ajv, sem transição). */
export const httpStatusSchema = { type: "integer", minimum: HTTP_MIN, maximum: HTTP_MAX } as const;
export const motivoSchema = { type: "string", enum: MOTIVOS } as const;
export type EventType = typeof EVENT_TYPES[number];
export type EventOrigin = typeof EVENT_ORIGINS[number];
export type EventResult = typeof EVENT_RESULTS[number];

export const CORRELATION = /^[A-Za-z0-9._:-]{1,64}$/;
const CODE = /^[A-Z0-9_]{1,64}$/;
const CAUSE = /^[A-Z0-9_]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_INT = 2_147_483_647;

interface Common {
  tipo: EventType; origem: EventOrigin; codigo: string; resultado: EventResult;
  /** correlationId da requisição; nos eventos de job, só vale se o job não tiver um no formato. */
  correlationId: string;
  atorId?: string | null;
  /** SPEC 06G: código HTTP da última resposta do passo (100..599) e motivo fechado; nulo = sem resposta. */
  httpStatus?: number | null;
  motivo?: Motivo | null;
}
/** Evento com valores explícitos (configuração, credencial, token). */
export interface DirectEvent extends Common {
  ambiente: string; versaoConfig?: number | null; empresaId?: string | null; duracaoMs?: number | null;
  job?: undefined;
}
/** Evento de um job: ambiente, versão, empresa e correlationId saem do próprio job (lido no INSERT … SELECT). */
export interface JobEvent extends Common {
  /** `duracaoMs` explícito (desfecho do token: duração da reserva) vence `desde`. */
  job: { id: string; desde?: "createdAt" | "remoteOpenedAt" | null; duracaoMs?: number | null };
}
export type RfbEventIn = DirectEvent | JobEvent;

// Expressões constantes (Prisma.raw só recebe texto fixo): duração em ms desde a coluna, dentro de int4 e >= 0.
const DURATION = {
  createdAt: Prisma.raw(`LEAST(GREATEST(floor(extract(epoch from (now() - j."createdAt")) * 1000), 0), ${MAX_INT})::int`),
  remoteOpenedAt: Prisma.raw(`CASE WHEN s."remoteOpenedAt" IS NULL THEN NULL ELSE
    LEAST(GREATEST(floor(extract(epoch from (now() - s."remoteOpenedAt")) * 1000), 0), ${MAX_INT})::int END`),
  none: Prisma.raw("NULL::int"),
} as const;

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);
const optionalUuid = (value: unknown) => value === undefined || value === null || (typeof value === "string" && UUID.test(value));
const optionalInt = (value: unknown, min: number, max = MAX_INT) =>
  value === undefined || value === null || (Number.isInteger(value) && (value as number) >= min && (value as number) <= max);
const optionalMotivo = (value: unknown) => value === undefined || value === null || isOneOf(MOTIVOS, value);

/** SPEC 06G: lê httpStatus/motivo de um objeto não confiável (ex.: `result` do teste); inválido = null. */
export function httpOf(source: unknown): { httpStatus: number | null; motivo: Motivo | null } {
  const record = typeof source === "object" && source !== null && !Array.isArray(source) ? source as Record<string, unknown> : {};
  const status = record.httpStatus;
  return {
    httpStatus: Number.isInteger(status) && (status as number) >= HTTP_MIN && (status as number) <= HTTP_MAX ? status as number : null,
    motivo: isOneOf(MOTIVOS, record.motivo) ? record.motivo : null,
  };
}

function valid(event: RfbEventIn): boolean {
  const common = isOneOf(EVENT_TYPES, event.tipo) && isOneOf(EVENT_ORIGINS, event.origem)
    && isOneOf(EVENT_RESULTS, event.resultado) && typeof event.codigo === "string" && CODE.test(event.codigo)
    && typeof event.correlationId === "string" && CORRELATION.test(event.correlationId) && optionalUuid(event.atorId)
    && optionalInt(event.httpStatus, HTTP_MIN, HTTP_MAX) && optionalMotivo(event.motivo);
  if (!common) return false;
  if (event.job) return typeof event.job.id === "string" && UUID.test(event.job.id) && optionalInt(event.job.duracaoMs, 0);
  return optionalInt(event.versaoConfig, 1) && optionalUuid(event.empresaId) && optionalInt(event.duracaoMs, 0);
}

function causeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && CAUSE.test(code) ? code : "UNKNOWN";
}

function failed(event: RfbEventIn, cause: string): false {
  logEvent("rfb_event_failed", {
    tipo: event.tipo, cause, correlationId: CORRELATION.test(String(event.correlationId)) ? event.correlationId : undefined,
  });
  return false;
}

async function insert(tx: Prisma.TransactionClient, event: RfbEventIn): Promise<void> {
  const ator = event.atorId ?? null;
  const status = event.httpStatus ?? null;
  const motivo = event.motivo ?? null;
  if (event.job) {
    const explicit = event.job.duracaoMs;
    const duration = explicit === undefined || explicit === null
      ? DURATION[event.job.desde ?? "none"] : Prisma.sql`${explicit}::int`;
    await tx.$executeRaw`
      INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "versaoConfig", "jobId", "empresaId",
        "atorId", "codigo", "resultado", "duracaoMs", "httpStatus", "motivo")
      SELECT CASE WHEN j."correlationId" ~ '^[A-Za-z0-9._:-]{1,64}$' THEN j."correlationId" ELSE ${event.correlationId} END,
        ${event.origem}, ${event.tipo}, j."environment", COALESCE(j."configVersion", 1), j."id",
        (SELECT CASE WHEN count(*) = 1 THEN (array_agg(c."id"))[1] END FROM "Company" AS c
          WHERE left(c."cnpj", 8) = j."baseCnpj"),
        ${ator}::uuid, ${event.codigo}, ${event.resultado}, ${duration}, ${status}::smallint, ${motivo}::text
      FROM "Job" AS j LEFT JOIN "SyncRequest" AS s ON s."id" = j."syncRequestId"
      WHERE j."id" = ${event.job.id}::uuid AND j."environment" IN ('homologacao', 'producao')`;
    return;
  }
  await tx.$executeRaw`
    INSERT INTO "RfbEvent" ("correlationId", "origem", "tipo", "ambiente", "versaoConfig", "empresaId", "atorId",
      "codigo", "resultado", "duracaoMs", "httpStatus", "motivo")
    VALUES (${event.correlationId}, ${event.origem}, ${event.tipo}, ${event.ambiente}, ${event.versaoConfig ?? null}::int,
      ${event.empresaId ?? null}::uuid, ${ator}::uuid, ${event.codigo}, ${event.resultado},
      ${event.duracaoMs ?? null}::int, ${status}::smallint, ${motivo}::text)`;
}

/**
 * SPEC 06G (sem inundar): true se o último evento deste job e tipo tem outra tripla (código, httpStatus, motivo) ou
 * não existe. Roda na transação do fato, com a linha do job já travada (FOR UPDATE), então não há corrida entre
 * passos do mesmo job. Só lê; falha de leitura = true (o evento pode sobrar, nunca some).
 */
export async function eventChanged(
  tx: Prisma.TransactionClient, jobId: string, tipo: EventType,
  next: { codigo: string; httpStatus?: number | null; motivo?: string | null },
): Promise<boolean> {
  // SAVEPOINT: uma leitura que falha não pode deixar a transação do fato abortada.
  try {
    await tx.$executeRaw`SAVEPOINT rfb_event_read`;
  } catch {
    return true;
  }
  try {
    const [last] = await tx.$queryRaw<{ codigo: string; httpStatus: number | null; motivo: string | null }[]>`
      SELECT "codigo", "httpStatus"::int AS "httpStatus", "motivo" FROM "RfbEvent"
      WHERE "jobId" = ${jobId}::uuid AND "tipo" = ${tipo} ORDER BY "id" DESC LIMIT 1`;
    await tx.$executeRaw`RELEASE SAVEPOINT rfb_event_read`;
    if (!last) return true;
    return last.codigo !== next.codigo || last.httpStatus !== (next.httpStatus ?? null)
      || last.motivo !== (next.motivo ?? null);
  } catch {
    try {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT rfb_event_read`;
      await tx.$executeRaw`RELEASE SAVEPOINT rfb_event_read`;
    } catch {
      // Sem como desfazer só a leitura: o COMMIT do fato falhará e o chamador verá o erro do banco.
    }
    return true;
  }
}

/**
 * Grava o evento na transação do chamador. true = gravado (ou nada a gravar em job demo); false = não gravado, com
 * `rfb_event_failed` no log. Nunca lança e nunca deixa a transação do fato abortada.
 */
export async function recordEvent(tx: Prisma.TransactionClient, event: RfbEventIn): Promise<boolean> {
  // demo (ou ambiente desconhecido) nunca gera evento; evento de job filtra o ambiente no próprio SELECT.
  if (!event.job && !isOneOf(EVENT_ENVIRONMENTS, event.ambiente)) return true;
  if (!valid(event)) return failed(event, "INVALID");
  try {
    await tx.$executeRaw`SAVEPOINT rfb_event`;
  } catch (error) {
    return failed(event, causeOf(error));
  }
  try {
    await insert(tx, event);
    await tx.$executeRaw`RELEASE SAVEPOINT rfb_event`;
    return true;
  } catch (error) {
    try {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT rfb_event`;
      await tx.$executeRaw`RELEASE SAVEPOINT rfb_event`;
    } catch {
      // Sem como desfazer só o evento: o COMMIT do fato falhará e o chamador verá o erro do banco.
    }
    return failed(event, causeOf(error));
  }
}
