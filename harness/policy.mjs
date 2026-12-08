const protectedPath = /(?:^|[\s/\\="'`])(?:\x2eenv(?:\.[\w.-]+)?(?![\w.-])|[^\s/\\"']+\.(?:pfx|p12|pem|key)\b|(?:private|secrets)[/\\])/i;
const safeExample = /\x2eenv\x2eexample(?=$|[\s"'\x60])/gi;
const signedUrl = /[?&]X-Amz-(?:Signature|Credential)=/i;

// Identificadores fiscais em texto: CNPJ com máscara, CNPJ de 14 dígitos com DV válido
// e sequência isolada de 44 dígitos (formato de chave de acesso NF-e/código de arrecadação).
const maskedCnpj = /(?<!\d)\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?!\d)/;
const bareCnpj = /(?<!\d)\d{14}(?!\d)/g;
const accessKey = /(?<!\d)\d{4}(?:[ .]?\d{4}){10}(?!\d)/;

export const forbiddenReason = "A chamada aponta para material reservado do projeto. Use uma fixture sintética.";
export const writeTools = new Set(["edit", "create", "apply_patch", "write", "replace_string_in_file", "create_file"]);

const sensitiveArgs = new Set([
  "path", "file", "filePath", "file_path", "filename", "dir", "directory",
  "command", "cmd", "url", "uri", "paths", "files", "target_file",
]);
// Campos de texto livre enviados a buscas, MCPs, subagentes e ferramentas externas.
const textArgs = new Set(["query", "q", "prompt", "content", "text", "message", "question", "topic"]);
const urlArgs = new Set(["url", "uri"]);

function validCnpj(digits) {
  if (/^(\d)\1{13}$/.test(digits)) return false;
  const numbers = [...digits].map(Number);
  const check = (length) => {
    let weight = length - 7;
    let sum = 0;
    for (let index = 0; index < length; index += 1) {
      sum += numbers[index] * weight;
      weight = weight === 2 ? 9 : weight - 1;
    }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return check(12) === numbers[12] && check(13) === numbers[13];
}

export function fiscalIdentifier(value) {
  if (maskedCnpj.test(value) || accessKey.test(value)) return true;
  return [...value.matchAll(bareCnpj)].some(([digits]) => validCnpj(digits));
}

export function sensitive(value) {
  return protectedPath.test(value.replace(safeExample, "EXAMPLE")) || signedUrl.test(value);
}

export function hasProtectedArgument(value, field = "", context = {}) {
  if (typeof value === "string") {
    if (field === "patch" || field === "patchText" || field === "input") {
      return value.split(/\r?\n/).some(
        (line) => /^\*\*\* (?:Add File|Update File|Delete File|Move to):/.test(line) && sensitive(line),
      );
    }
    if (sensitiveArgs.has(field) && sensitive(value)) return true;
    if (urlArgs.has(field) && fiscalIdentifier(value)) return true;
    if (textArgs.has(field)) {
      // Texto livre não é tratado como caminho: mencionar um arquivo reservado é permitido.
      // Escrita local no workspace fica sob os gates; a negação mira dados que saem da sessão.
      return signedUrl.test(value) || (!context.localWrite && fiscalIdentifier(value));
    }
    return false;
  }
  if (Array.isArray(value)) return value.some((item) => hasProtectedArgument(item, field, context));
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, item]) => hasProtectedArgument(item, key, context));
  }
  return false;
}
