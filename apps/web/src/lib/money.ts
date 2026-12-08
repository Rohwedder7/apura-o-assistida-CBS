/**
 * Dinheiro é sempre string decimal `^-?\d+\.\d{2}$` na fronteira (contrato da API). Somas e comparações usam centavos
 * em bigint; nunca Number, parseFloat ou toFixed. Formatação pt-BR feita à mão para não depender de ICU nem de float.
 */
const DECIMAL = /^-?\d+\.\d{2}$/;
const MINUS = "\u2212";

export function isDecimal(value: string): boolean {
  return DECIMAL.test(value);
}

export function parseCents(value: string): bigint {
  if (!DECIMAL.test(value)) throw new RangeError("Valor monetário fora do contrato decimal");
  const negative = value.startsWith("-");
  const [whole, cents] = value.replace(/^-/, "").split(".");
  const amount = BigInt(whole) * 100n + BigInt(cents);
  return negative ? -amount : amount;
}

export function centsToDecimal(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / 100n;
  const rest = (absolute % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${rest}`;
}

function group(whole: bigint): string {
  return whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** `−R$ 1.234,56`; zero nunca tem sinal (inclui -0.00). */
export function formatCents(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const text = `R$ ${group(absolute / 100n)},${(absolute % 100n).toString().padStart(2, "0")}`;
  return negative ? `${MINUS}${text}` : text;
}

/** Diferença: `+` para positivo (SAP maior), `−` para negativo e nenhum sinal para zero. */
export function formatSignedCents(cents: bigint): string {
  return cents > 0n ? `+${formatCents(cents)}` : formatCents(cents);
}

export function formatMoney(value: string | null): string {
  return value === null ? "—" : formatCents(parseCents(value));
}

export function formatSignedMoney(value: string | null): string {
  return value === null ? "—" : formatSignedCents(parseCents(value));
}

export function sumDecimals(values: readonly string[]): string {
  return centsToDecimal(values.reduce((total, value) => total + parseCents(value), 0n));
}
