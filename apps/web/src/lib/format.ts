const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });

const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export function formatDate(iso: string): string {
  return date.format(new Date(iso));
}

/** Data e hora no fuso de Brasília (America/Sao_Paulo), independente do fuso da máquina. */
export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** CNPJ é texto (pode ser alfanumérico). Aqui só se remove a máscara e se confere o formato. */
export function normalizeCnpj(value: string): string {
  return value.replace(/[.\-/\s]/g, "").toUpperCase();
}

export function isCnpjShape(value: string): boolean {
  return /^[0-9A-Z]{12}[0-9]{2}$/.test(normalizeCnpj(value));
}

export function formatCnpj(value: string): string {
  const v = normalizeCnpj(value);
  return v.length === 14 ? `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12)}` : value;
}
