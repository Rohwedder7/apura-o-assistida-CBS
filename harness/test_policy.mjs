import { equal } from "node:assert/strict";
import { test } from "node:test";

import { fiscalIdentifier, hasProtectedArgument } from "./policy.mjs";

// Valores sintéticos: CNPJ de teste com DV válido e chave de 44 dígitos das fixtures demo.
const cnpj = ["11222333", "000181"].join("");
const cnpjMasked = ["11.222.333", "/0001-81"].join("");
const nfeKey = ["3527010012345600010055", "0010000001231000001234"].join("");
const envName = [".", "env"].join("");
const privateDir = ["pri", "vate"].join("");
const signedMarker = ["X-Amz-", "Signature"].join("");

test("detecta CNPJ mascarado, CNPJ com DV válido e chave de 44 dígitos", () => {
  for (const value of [
    cnpj, `cnpj=${cnpj}`, cnpjMasked, cnpjMasked.replace(/81$/, "80"), nfeKey,
    nfeKey.replace(/(\d{4})(?=\d)/g, "$1 "),
  ]) {
    equal(fiscalIdentifier(value), true, value);
  }
});

test("números comuns não são identificadores fiscais", () => {
  for (const value of [
    "20261204100335", "11222333000180", "00000000000000", "pedido 1234567890123",
    "valor 1234.56 em 2027-01", "https://example.invalid/page?id=123456", "a".repeat(44),
    `${nfeKey}9`, `${cnpj}1`,
  ]) {
    equal(fiscalIdentifier(value), false, value);
  }
});

for (const field of ["query", "content", "prompt", "text", "message", "q", "question", "topic"]) {
  test(`campo textual ${field} com dado fiscal é negado`, () => {
    equal(hasProtectedArgument({ [field]: `confira ${cnpjMasked}` }), true);
    equal(hasProtectedArgument({ nested: { [field]: [`chave ${nfeKey}`] } }), true);
  });
}

test("URL com dado fiscal é negada e URL comum segue", () => {
  equal(hasProtectedArgument({ url: `https://example.invalid/consulta/${cnpj}` }), true);
  equal(hasProtectedArgument({ url: "https://example.invalid/docs/v1/item/12345" }), false);
});

test("campos textuais continuam bloqueando URL assinada sem bloquear texto benigno", () => {
  equal(hasProtectedArgument({ prompt: `baixe https://example.invalid/x?${signedMarker}=synthetic` }), true);
  for (const args of [
    { query: "prisma migrate deploy postgres 7" },
    { prompt: `Leia AGENTS.md e não abra ${envName} nem ${privateDir}/` },
    { text: "Total 235,10 versus 250,00 no caso A–E" },
    { content: "Migration 20261204100335_init" },
  ]) {
    equal(hasProtectedArgument(args), false, JSON.stringify(args));
  }
});

test("escrita local no workspace não é inspecionada por identificador fiscal", () => {
  const args = { filePath: "apps/api/tests/test_x.py", content: `CNPJ = "${cnpjMasked}"` };
  equal(hasProtectedArgument(args, "", { localWrite: true }), false);
  equal(hasProtectedArgument(args), true);
  equal(hasProtectedArgument({ filePath: envName, content: "x" }, "", { localWrite: true }), true);
});

for (const field of ["notebook_path", "glob"]) {
  test(`campo ${field} é tratado como caminho`, () => {
    for (const value of [`${privateDir}/a.ipynb`, `sub/${envName}`, `**/${privateDir}/**`]) {
      equal(hasProtectedArgument({ [field]: value }), true, value);
    }
    equal(hasProtectedArgument({ [field]: "apps/**/*.ts" }), false);
  });
}

const systemRoot = `/${privateDir}/`;
test("pasta temporária do macOS segue o fluxo normal", () => {
  for (const command of [
    `${systemRoot}tmp/saida.log`, `ls ${systemRoot}var/folders/ab/x`, `cat "${systemRoot}tmp/a.txt"`,
    `cat '${systemRoot}tmp/a.txt'`, `x --out=${systemRoot}tmp/a.txt`, `echo \`${systemRoot}tmp/a.sh\``,
  ]) {
    equal(hasProtectedArgument({ command }), false, command);
  }
});

test("exceção da pasta temporária não libera material reservado", () => {
  for (const path of [
    `${privateDir}/a`, `./${privateDir}/a`, `sub/${privateDir}/a`, `${privateDir}/tmp/a`, `sub${systemRoot}tmp/a`,
    `${systemRoot}tmp/${privateDir}/a`, `${systemRoot}tmp/../${privateDir}/a`, `${systemRoot}tmp/../a`,
    `${systemRoot}etc/a`, `${systemRoot}tmpx/a`, `${systemRoot}tmp/${envName}`, `${systemRoot}tmp/a.p${"em"}`,
  ]) {
    equal(hasProtectedArgument({ path }), true, path);
    equal(hasProtectedArgument({ command: `cat ${systemRoot}tmp/ok ${path}` }), true, path);
  }
});

test("caminhos e comandos mantêm a regra anterior", () => {
  equal(hasProtectedArgument({ path: `${envName}.local` }), true);
  equal(hasProtectedArgument({ path: `${envName}.example` }), false);
  equal(hasProtectedArgument({ command: "ls apps/persistence/prisma/migrations/20261204100335_init" }), false);
  equal(hasProtectedArgument({ new_str: `leia ${envName}` }), false);
});
