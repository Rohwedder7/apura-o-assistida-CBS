import { readFileSync } from "node:fs";

import { callContext, forbiddenReason, hasProtectedArgument, publicationReason, publishes, sensitive, writeTools } from "./policy.mjs";

const forbidden = { permissionDecision: "deny", permissionDecisionReason: forbiddenReason };
const publication = { permissionDecision: "deny", permissionDecisionReason: publicationReason };

const invalidState = "Bloco estado-atual ausente ou inválido em docs/memory/STATE.md. Rode python3 harness/verify.py antes de continuar.";

// Importação dinâmica: uma falha em state.mjs só afeta a orientação, nunca o PreToolUse.
async function stateNote(kind) {
  try {
    const { readState } = await import("./state.mjs");
    return readState()?.[kind] ?? invalidState;
  } catch {
    return invalidState;
  }
}

async function handle(phase, event) {
  if (phase === "sessionStart") {
    return { additionalContext: `Harness CBS ativa. Leia AGENTS.md. Scout pesquisa, Planner planeja e Build implementa e executa os gates. ${await stateNote("session")}` };
  }
  const toolName = event.toolName ?? event.tool_name;
  if (typeof toolName !== "string") throw new Error("Evento sem toolName.");
  if (phase === "postToolUse") {
    return writeTools.has(toolName.toLowerCase())
      ? { additionalContext: `Alteração aplicada. Ao concluir a fatia, execute os gates qualidade e seguranca e reporte os resultados. ${await stateNote("write")}` }
      : {};
  }
  if (phase !== "preToolUse") throw new Error("Evento desconhecido.");
  let args = event.toolArgs ?? event.tool_input ?? event.toolInput;
  if (typeof args === "string") {
    try { args = JSON.parse(args); }
    catch { return sensitive(args) ? forbidden : {}; }
  }
  if (publishes(args)) return publication;
  if (args && typeof args === "object") return hasProtectedArgument(args, "", callContext(toolName)) ? forbidden : {};
  return typeof args === "string" && sensitive(args) ? forbidden : {};
}

try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  process.stdout.write(JSON.stringify(await handle(process.argv[2], event)));
} catch {
  process.stderr.write("Evento da harness CBS inválido.\n");
  process.exitCode = 1;
}
