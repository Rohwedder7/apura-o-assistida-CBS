import { createHash } from "node:crypto";

/**
 * JSON canônico do payload de job (SPEC 01B, ADR 005).
 *
 * - Objetos com chaves ordenadas por ponto de código (= ordem dos bytes UTF-8), sem espaços.
 * - Aceita somente string bem formada, inteiro seguro, booleano, null, array e objeto simples.
 * - Rejeita fracionário, NaN/Infinity, inteiro fora de ±(2^53-1), surrogate isolado e aninhamento > 32.
 *
 * Limite conhecido: o JSON.parse do Fastify entrega `1.0` e `1e2` como inteiros 1 e 100, então esses textos
 * entram aqui já como inteiros. O cliente Python rejeita float antes de enviar (vetor compartilhado em
 * test/fixtures/canonical-vectors.json).
 */
export class CanonicalError extends Error {
  constructor(reason: string) {
    // A mensagem nunca cita o valor recebido.
    super(`Valor fora do JSON canônico: ${reason}`);
    this.name = "CanonicalError";
  }
}

const MAX_DEPTH = 32;

function compareCodePoints(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function encodeString(value: string): string {
  if (LONE_SURROGATE.test(value)) throw new CanonicalError("texto com surrogate isolado");
  return JSON.stringify(value);
}

function encode(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new CanonicalError("aninhamento acima do limite");
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean": return value ? "true" : "false";
    case "string": return encodeString(value);
    case "number":
      if (!Number.isSafeInteger(value)) throw new CanonicalError("número não inteiro ou fora da faixa segura");
      return String(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map((item) => encode(item, depth + 1)).join(",")}]`;
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new CanonicalError("objeto não simples");
      const keys = Object.keys(value).sort(compareCodePoints);
      const record = value as Record<string, unknown>;
      return `{${keys.map((key) => `${encodeString(key)}:${encode(record[key], depth + 1)}`).join(",")}}`;
    }
    default:
      throw new CanonicalError("tipo não suportado");
  }
}

export function canonicalJson(value: unknown): string {
  return encode(value, 0);
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Hash de idempotência do job: sha256(canonical({payload, syncRequestId})). */
export function jobPayloadHash(payload: unknown, syncRequestId: string | null | undefined): string {
  return sha256Hex(canonicalJson({ payload, syncRequestId: syncRequestId ?? null }));
}
