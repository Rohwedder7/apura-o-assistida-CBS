import { readFileSync } from "node:fs";

import { isUiPrompt, isWebEdit, routerContext } from "./skill-router.mjs";
import { callContext, forbiddenReason, hasProtectedArgument, sensitive, writeTools } from "./policy.mjs";

const invalidState = "Bloco estado-atual ausente ou inválido em docs/memory/STATE.md. Rode python3 harness/verify.py antes de continuar.";

function output(event, body) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...body } }));
}

// Importação dinâmica: uma falha em state.mjs só afeta a orientação, nunca o PreToolUse.
async function stateNote(kind) {
  try {
    const { readState } = await import("./state.mjs");
    return readState()?.[kind] ?? invalidState;
  } catch {
    return invalidState;
  }
}

async function handle(event, input) {
  if (input.hook_event_name && input.hook_event_name !== event) {
    throw new Error("Evento Claude inconsistente.");
  }
  if (event === "SessionStart") {
    output(event, {
      additionalContext: `Harness CBS ativa. Leia CLAUDE.md e AGENTS.md. Use Scout, Planner e Build em sequência e execute os gates. ${await stateNote("session")}`,
    });
    return;
  }
  if (event === "UserPromptSubmit") {
    if (isUiPrompt(input.prompt)) {
      const additionalContext = routerContext(input, input.prompt);
      if (additionalContext) output(event, { additionalContext });
    }
    return;
  }
  if (event === "PostToolUse") {
    if (typeof input.tool_name !== "string") throw new Error("Evento Claude sem tool_name.");
    if (writeTools.has(input.tool_name.toLowerCase())) {
      output(event, {
        additionalContext: `Alteração aplicada. Execute os gates qualidade e segurança antes de concluir a fatia. ${await stateNote("write")}`,
      });
    }
    return;
  }
  if (event !== "PreToolUse" || typeof input.tool_name !== "string") {
    throw new Error("Evento Claude desconhecido.");
  }
  const toolInput = input.tool_input;
  const protectedCall = typeof toolInput === "string"
    ? sensitive(toolInput)
    : hasProtectedArgument(toolInput, "", callContext(input.tool_name));
  if (protectedCall) {
    output(event, { permissionDecision: "deny", permissionDecisionReason: forbiddenReason });
    return;
  }
  if (isWebEdit(input.tool_name, toolInput)) {
    const additionalContext = routerContext(input);
    if (additionalContext) output(event, { additionalContext });
  }
}

try {
  const event = process.argv[2];
  if (!["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"].includes(event)) {
    throw new Error("Fase Claude inválida.");
  }
  await handle(event, JSON.parse(readFileSync(0, "utf8")));
} catch {
  process.stderr.write("Evento Claude da harness CBS inválido.\n");
  process.exitCode = process.argv[2] === "PreToolUse" ? 2 : 1;
}
