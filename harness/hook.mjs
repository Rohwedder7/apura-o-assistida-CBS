import { readFileSync } from "node:fs";

import { forbiddenReason, hasProtectedArgument, sensitive, writeTools } from "./policy.mjs";

const forbidden = { permissionDecision: "deny", permissionDecisionReason: forbiddenReason };

function handle(phase, event) {
  if (phase === "sessionStart") {
    return { additionalContext: "Harness CBS ativa. Leia AGENTS.md. Scout pesquisa, Planner planeja e Build implementa e executa os gates." };
  }
  if (typeof event.toolName !== "string") throw new Error("Evento sem toolName.");
  if (phase === "postToolUse") {
    return writeTools.has(event.toolName.toLowerCase())
      ? { additionalContext: "Alteração aplicada. Ao concluir a fatia, execute os gates qualidade e seguranca e reporte os resultados." }
      : {};
  }
  if (phase !== "preToolUse") throw new Error("Evento desconhecido.");
  let args = event.toolArgs;
  if (typeof args === "string") {
    try { args = JSON.parse(args); }
    catch { return sensitive(args) ? forbidden : {}; }
  }
  const context = { localWrite: writeTools.has(event.toolName.toLowerCase()) };
  if (args && typeof args === "object") return hasProtectedArgument(args, "", context) ? forbidden : {};
  return typeof args === "string" && sensitive(args) ? forbidden : {};
}

try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  process.stdout.write(JSON.stringify(handle(process.argv[2], event)));
} catch {
  process.stderr.write("Evento da harness CBS inválido.\n");
  process.exitCode = 1;
}
