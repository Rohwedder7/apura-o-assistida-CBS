import { z } from "zod";

type ErrorExtra = { code?: string; correlationId?: string; retryable?: boolean; quantidade?: number };

/** Erro de API nos dois formatos: legado `{detail, fields}` e envelope v1 `{code, message, correlationId, retryable}`. */
export class ApiError extends Error {
  readonly status: number;
  readonly fields: Record<string, string>;
  readonly code?: string;
  readonly correlationId?: string;
  readonly retryable?: boolean;
  /** Documentos envolvidos; o servidor só informa em CHAVE_NAO_COMPARAVEL. */
  readonly quantidade?: number;
  constructor(status: number, message: string, fields: Record<string, string> = {}, extra: ErrorExtra = {}) {
    super(message);
    this.status = status;
    this.fields = fields;
    this.code = extra.code;
    this.correlationId = extra.correlationId;
    this.retryable = extra.retryable;
    this.quantidade = extra.quantidade;
  }
}

/** SPEC 06H: falha que só muda com ação do administrador; a tela não oferece "Tentar novamente". */
export const repetirResolve = (error: ApiError | string): boolean =>
  typeof error === "string" || error.code !== "RELATORIO_ACIMA_DO_TETO";

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(handler: () => void) { onUnauthorized = handler; }

const errorBody = z.object({
  detail: z.string().optional(), fields: z.record(z.string(), z.string()).optional(),
  code: z.string().regex(/^[A-Z0-9_]{1,64}$/).optional(), message: z.string().max(500).optional(),
  correlationId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/).optional(), retryable: z.boolean().optional(),
  // Acessória: fora do formato, é descartada sem perder a mensagem do servidor.
  quantidade: z.number().int().nonnegative().optional().catch(undefined),
});

async function errorFrom(response: Response, path: string): Promise<ApiError> {
  const parsed = errorBody.safeParse(await response.json().catch(() => ({})));
  const detail = parsed.success ? parsed.data : {};
  if (response.status === 401 && !path.startsWith("/auth/")) onUnauthorized();
  return new ApiError(response.status, detail.message ?? detail.detail ?? "Algo deu errado. Tente novamente.", detail.fields, {
    code: detail.code, correlationId: detail.correlationId ?? response.headers.get("X-Correlation-Id") ?? undefined,
    retryable: detail.retryable, quantidade: detail.quantidade,
  });
}

const FILENAME = /filename="([A-Za-z0-9._-]{1,120})"/;

/**
 * Download de arquivo por GET em /api na mesma origem (SPEC 05J): mesmo tratamento de erro do `api`, sem ler o corpo
 * como JSON. O nome vem do Content-Disposition só se for seguro; senão, `fallback`.
 */
export async function download(path: string, fallback: string, signal?: AbortSignal): Promise<{ blob: Blob; filename: string }> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method: "GET", signal, credentials: "same-origin" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "Não foi possível falar com o servidor. Verifique a conexão e tente novamente.");
  }
  if (!response.ok) throw await errorFrom(response, path);
  const filename = FILENAME.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? fallback;
  return { blob: await response.blob(), filename };
}

/** Entrega ao navegador um arquivo já baixado, sem navegar nem abrir outra origem. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Todas as chamadas usam /api na mesma origem; o cookie de sessão é HttpOnly e nunca passa pelo JavaScript. */
/** `headers`: cabeçalhos extras do caso de uso (ex.: Idempotency-Key); nunca credencial. */
/** `body` FormData vai como multipart (envio de arquivo); o navegador escreve o Content-Type com o delimitador. */
export async function api<T>(
  method: string, path: string, schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal, headers?: Record<string, string>,
): Promise<T> {
  let response: Response;
  const multipart = body instanceof FormData;
  const merged = { ...(body === undefined || multipart ? {} : { "Content-Type": "application/json" }), ...headers };
  try {
    response = await fetch(`/api${path}`, {
      method, signal, credentials: "same-origin",
      headers: Object.keys(merged).length ? merged : undefined,
      body: body === undefined || multipart ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "Não foi possível falar com o servidor. Verifique a conexão e tente novamente.");
  }
  if (!response.ok) throw await errorFrom(response, path);
  const payload = response.status === 204 ? undefined : await response.json().catch(() => Symbol.for("invalid-json"));
  const result = schema.safeParse(payload);
  if (!result.success) throw new ApiError(response.status, "Resposta inesperada do servidor.", {}, {
    correlationId: response.headers.get("X-Correlation-Id") ?? undefined,
  });
  return result.data;
}

export const roleSchema = z.enum(["ADMIN", "OPERADOR"]);
export const roleLabel = { ADMIN: "Administrador", OPERADOR: "Operador" } as const;
/** SPEC 06A: vínculo por raiz (8 caracteres) e papel. O servidor decide o acesso; a tela só reflete. */
export const papelSchema = z.enum(["OPERACAO", "LEITURA"]);
export type Papel = z.infer<typeof papelSchema>;
export const papelLabel: Record<Papel, string> = { OPERACAO: "Operação", LEITURA: "Leitura" };
export const acessoSchema = z.object({ baseCnpj: z.string().regex(/^[0-9A-Z]{8}$/), papel: papelSchema });
export const userSchema = z.object({
  id: z.string(), email: z.string(), name: z.string(), role: roleSchema, active: z.boolean(),
  acessos: z.array(acessoSchema).default([]),
});
export type User = z.infer<typeof userSchema>;

export const acessosSchema = z.object({
  empresas: z.array(z.object({ baseCnpj: z.string(), razoes: z.array(z.string()) })),
  vinculos: z.array(z.object({ userId: z.string(), baseCnpj: z.string(), papel: papelSchema, concedidoEm: z.string() })),
});
export type Acessos = z.infer<typeof acessosSchema>;

export const companySchema = z.object({
  id: z.string(), cnpj: z.string(), legalName: z.string(), createdAt: z.string(), activeKeys: z.number().int(),
  /** SPEC 03C F2: código SAP da raiz (texto, zeros à esquerda contam); igual na matriz e nas filiais. */
  sapCode: z.string().nullable().default(null),
});
export type Company = z.infer<typeof companySchema>;

export const environmentSchema = z.enum(["homologacao", "producao"]);
export const environmentLabel = { homologacao: "Homologação", producao: "Produção" } as const;
export const apiKeySchema = z.object({
  id: z.string(), label: z.string(), environment: environmentSchema, lastFour: z.string(),
  createdAt: z.string(), revokedAt: z.string().nullable().optional(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;
