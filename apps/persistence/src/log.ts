/**
 * SPEC 06F-3 (ADR 018 D6) · log técnico em JSON de uma linha, com lista permitida de chaves e padrão por chave.
 *
 * Só entram `event` e as chaves abaixo, cada uma conferida pelo seu padrão; chave desconhecida ou valor fora do padrão
 * é descartado (nunca truncado nem escapado para caber). Nada de mensagem de erro, corpo, payload, raiz, token, ticket
 * ou URL. Escrever o log nunca lança: uma falha aqui não pode mudar o desfecho da requisição.
 */
const PATTERNS = {
  code: /^[A-Z][A-Z0-9_]{0,63}$/,
  cause: /^[A-Z0-9_]{1,32}$/,
  correlationId: /^[A-Za-z0-9._:-]{1,64}$/,
  route: /^[A-Za-z0-9/:_.-]{0,128}$/,
  tipo: /^[A-Z_]{1,32}$/,
  jobId: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
} as const;
const EVENT = /^[a-z0-9_]{1,64}$/;

export type LogKey = keyof typeof PATTERNS;
export type LogFields = Partial<Record<LogKey, unknown>>;

/** Linha JSON `{event, ...campos permitidos}` em stderr, na ordem em que os campos chegaram. */
export function logEvent(event: string, fields: LogFields = {}): void {
  try {
    if (!EVENT.test(event)) return;
    const entry: Record<string, string> = { event };
    for (const [key, value] of Object.entries(fields)) {
      const pattern = (PATTERNS as Record<string, RegExp>)[key];
      if (pattern && typeof value === "string" && pattern.test(value)) entry[key] = value;
    }
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  } catch {
    // Log é acessório: nunca derruba a rota.
  }
}
