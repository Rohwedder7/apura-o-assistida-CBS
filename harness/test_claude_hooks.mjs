import { spawnSync } from "node:child_process";
import { deepEqual, equal, match, ok } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(readFileSync(new URL("../.claude/settings.json", import.meta.url)));
const envName = [".", "env"].join("");
const secretDir = ["se", "crets"].join("");
const privateDir = ["pri", "vate"].join("");
const signedMarker = ["X-Amz-", "Signature"].join("");

function run(event, payload) {
  const [group] = config.hooks[event];
  const [hook] = group.hooks;
  const [phase] = hook.args.slice(-1);
  const script = hook.args[0].replace("${CLAUDE_PROJECT_DIR}", root);
  equal(hook.command, "node");
  equal(phase, event);
  return spawnSync(process.execPath, [script, phase], {
    cwd: root,
    input: JSON.stringify({ hook_event_name: event, ...payload }),
    encoding: "utf8",
  });
}

function output(event, payload) {
  const result = run(event, payload);
  equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : {};
}

test("settings registram os quatro hooks Claude com preflight fail-closed", () => {
  deepEqual(Object.keys(config.hooks).sort(), ["PostToolUse", "PreToolUse", "SessionStart", "UserPromptSubmit"]);
  const hook = config.hooks.PreToolUse[0].hooks[0];
  equal(hook.onFailure, "block");
  match(output("SessionStart", { source: "startup" }).additionalContext, /Scout/);
});

for (const [toolName, toolInput] of [
  ["Read", { file_path: envName }],
  ["Edit", { file_path: `${secretDir}/dados.txt` }],
  ["Bash", { command: `Get-Content app/${privateDir}/demo.csv` }],
  ["WebFetch", { url: `https://example.invalid/x?${signedMarker}=synthetic` }],
]) {
  test(`nega ${toolName} sobre material reservado`, () => {
    const result = output("PreToolUse", { tool_name: toolName, tool_input: toolInput });
    equal(result.permissionDecision, "deny");
    ok(result.permissionDecisionReason);
  });
}

const syntheticCnpj = ["11.222.333", "/0001-81"].join("");
for (const [toolName, toolInput] of [
  ["Task", { description: "revisar", prompt: `analise ${syntheticCnpj}` }],
  ["WebSearch", { query: `situação ${syntheticCnpj}` }],
  ["mcp__context7__query-docs", { libraryId: "/prisma/docs", query: `${syntheticCnpj}` }],
]) {
  test(`nega dado fiscal textual em ${toolName}`, () => {
    equal(output("PreToolUse", { tool_name: toolName, tool_input: toolInput }).permissionDecision, "deny");
  });
}

test("prompt benigno e Write local com fixture sintética seguem o fluxo de permissão", () => {
  deepEqual(output("PreToolUse", {
    tool_name: "Task",
    tool_input: { description: "revisar", prompt: `Leia AGENTS.md; não abra ${envName}.` },
  }), {});
  deepEqual(output("PreToolUse", {
    tool_name: "Write",
    tool_input: { file_path: "apps/api/tests/test_sintetico.py", content: `CNPJ = "${syntheticCnpj}"` },
  }), {});
});

test("o exemplo público e uma leitura comum seguem o fluxo de permissão", () => {
  deepEqual(output("PreToolUse", {
    tool_name: "Read",
    tool_input: { file_path: `${envName}.example` },
  }), {});
  deepEqual(output("PreToolUse", {
    tool_name: "Read",
    tool_input: { file_path: "docs/README.md" },
  }), {});
});

test("PostToolUse diferencia edição e leitura", () => {
  match(output("PostToolUse", { tool_name: "Edit" }).additionalContext, /gates/);
  deepEqual(output("PostToolUse", { tool_name: "Read" }), {});
});

test("evento corrompido falha e é tratado como bloqueio pela configuração", () => {
  const result = spawnSync(process.execPath, ["harness/claude-hook.mjs", "PreToolUse"], {
    cwd: root,
    input: "{",
    encoding: "utf8",
  });
  equal(result.status, 2);
  equal(result.stdout, "");
});

test("prompt de UI injeta o roteador uma vez por sessão e agente", () => {
  const session = `t-${Date.now()}-${Math.random()}`;
  const first = output("UserPromptSubmit", { session_id: session, prompt: "Adicione uma animação de entrada na tela de conciliações" });
  match(first.additionalContext, /Roteamento automático/);
  match(first.additionalContext, /design-motion-principles/);
  match(first.additionalContext, /U0/);
  const second = output("UserPromptSubmit", { session_id: session, prompt: "Ajuste a animação" });
  match(second.additionalContext, /design-motion-principles/);
  ok(!/U0/.test(second.additionalContext));
  const other = output("UserPromptSubmit", { session_id: session, agent_id: "sub", prompt: "Ajuste a tela" });
  match(other.additionalContext, /U0/);
});

test("prompt sem UI não injeta nada", () => {
  deepEqual(output("UserPromptSubmit", { session_id: "x", prompt: "Corrija o cálculo de juros do motor de débitos" }), {});
});

test("edição em apps/web injeta o roteador; fora dele não", () => {
  const session = `e-${Date.now()}-${Math.random()}`;
  match(output("PreToolUse", { session_id: session, tool_name: "Edit", tool_input: { file_path: "apps/web/src/index.css" } }).additionalContext, /U0/);
  deepEqual(output("PreToolUse", { session_id: `${session}b`, tool_name: "Edit", tool_input: { file_path: "apps/api/cbs/main.py" } }), {});
});
