import { spawnSync } from "node:child_process";
import { deepEqual, equal, match, ok } from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(readFileSync(new URL("../.github/hooks/cbs.json", import.meta.url)));
function run(event, input) {
  const [entry] = config.hooks[event];
  const [binary, ...args] = entry.command.split(" ");
  equal(binary, "node");
  const result = spawnSync(process.execPath, args, { cwd: root, input, encoding: "utf8" });
  return result;
}
function output(event, payload) {
  const result = run(event, JSON.stringify(payload));
  equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("os três hooks usam o contrato Copilot e carregam contexto", () => {
  equal(config.version, 1);
  deepEqual(Object.keys(config.hooks).sort(), ["postToolUse", "preToolUse", "sessionStart"]);
  match(output("sessionStart", { source: "new" }).additionalContext, /Scout/);
});
for (const [toolName, toolArgs] of [
  ["view", { path: ".env" }], ["edit", { filePath: "sub/.env.local" }],
  ["view", JSON.stringify({ path: "secrets/arquivo.txt" })],
  ["powershell", { command: "Get-Content C:\\app\\private\\dados.csv" }],
  ["web_fetch", { url: "https://example.invalid/x?X-Amz-Signature=synthetic" }],
  ["apply_patch", { input: "*** Update File: app/client.pfx\n@@\n" }]
]) {
  test("nega chamada protegida de " + toolName + " " + typeof toolArgs, () => {
    const result = output("preToolUse", { toolName, toolArgs });
    equal(result.permissionDecision, "deny");
    ok(result.permissionDecisionReason);
  });
}
const syntheticCnpj = ["11.222.333", "/0001-81"].join("");
const syntheticKey = ["3527010012345600010055", "0010000001231000001234"].join("");
for (const [toolName, toolArgs] of [
  ["mcp_context7_query-docs", { libraryId: "/prisma/docs", query: `erro com ${syntheticCnpj}` }],
  ["runSubagent", JSON.stringify({ prompt: `concilie a chave ${syntheticKey}` })],
  ["web_fetch", { url: `https://example.invalid/consulta/${syntheticCnpj.replace(/\D/g, "")}` }],
  ["mcp_figma_note", { text: `CNPJ ${syntheticCnpj}` }],
]) {
  test("nega dado fiscal em campo textual de " + toolName, () => {
    const result = output("preToolUse", { toolName, toolArgs });
    equal(result.permissionDecision, "deny");
  });
}
test("texto e números comuns seguem; escrita local de fixture sintética segue", () => {
  for (const toolArgs of [
    { query: "prisma 7 driver adapter postgres", libraryId: "/prisma/docs" },
    { prompt: "Compare 235,10 com 250,00 na competência 2027-01" },
    { url: "https://example.invalid/docs/v1/item/12345" },
  ]) {
    deepEqual(output("preToolUse", { toolName: "mcp_context7_query-docs", toolArgs }), {});
  }
  deepEqual(output("preToolUse", {
    toolName: "create_file",
    toolArgs: { filePath: "apps/api/tests/test_sintetico.py", content: `CNPJ = "${syntheticCnpj}"` },
  }), {});
});
test("chamadas comuns preservam a decisão de permissão do host", () => {
  for (const path of [".env.example", "sub/.env.example", "docs/README.md"]) {
    deepEqual(output("preToolUse", { toolName: "view", toolArgs: { path } }), {});
  }
  deepEqual(output("preToolUse", { toolName: "edit", toolArgs: { path: "docs/info.md", new_str: "leia .env" } }), {});
});
test("postToolUse diferencia edição e leitura", () => {
  match(output("postToolUse", { toolName: "edit" }).additionalContext, /qualidade/);
  deepEqual(output("postToolUse", { toolName: "view" }), {});
});
test("entrada corrompida falha sem revelar conteúdo", () => {
  const result = run("preToolUse", "{");
  equal(result.status, 1);
  equal(result.stdout, "");
});
