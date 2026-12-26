import { spawnSync } from "node:child_process";
import { deepEqual, equal, match, ok } from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

for (const [toolName, toolInput] of [
  ["Glob", { pattern: `${privateDir}/**` }],
  ["Grep", { pattern: "x", glob: `**/${envName}` }],
  ["NotebookEdit", { notebook_path: `${secretDir}/a.ipynb`, new_source: "x" }],
]) {
  test(`nega ${toolName} em ${Object.keys(toolInput).find((key) => key !== "new_source" && toolInput[key] !== "x")}`, () => {
    equal(output("PreToolUse", { tool_name: toolName, tool_input: toolInput }).permissionDecision, "deny");
  });
}

test("glob comum, Grep textual, git e pasta temporária do sistema", () => {
  for (const [tool_name, tool_input] of [
    ["Glob", { pattern: "apps/**/*.ts" }], ["Grep", { pattern: `${privateDir}/` }],
    ["Bash", { command: "git status" }], ["Bash", { command: 'git commit -m "x"' }],
    ["Read", undefined],
  ]) {
    deepEqual(output("PreToolUse", { tool_name, tool_input }), {}, tool_name);
  }
});

test("pasta temporária do macOS é aceita em comando", () => {
  deepEqual(output("PreToolUse", { tool_name: "Bash", tool_input: { command: `ls /${privateDir}/tmp/x` } }), {});
});

test("PostToolUse reconhece MultiEdit e NotebookEdit", () => {
  for (const tool_name of ["MultiEdit", "NotebookEdit"]) {
    match(output("PostToolUse", { tool_name }).additionalContext ?? "", /gates/, tool_name);
  }
});

test("evento corrompido, vazio ou sem ferramenta bloqueia sem revelar conteúdo", () => {
  for (const input of ["{", "", `{"tool_input":"${syntheticCnpj}"`, JSON.stringify({ tool_input: { query: syntheticCnpj } })]) {
    const result = spawnSync(process.execPath, ["harness/claude-hook.mjs", "PreToolUse"], { cwd: root, input, encoding: "utf8" });
    equal(result.status, 2);
    equal(result.stdout, "");
    ok(!result.stderr.includes(syntheticCnpj));
  }
});

test("recusa não repete o valor recebido", () => {
  const result = run("PreToolUse", { tool_name: "WebSearch", tool_input: { query: `situação ${syntheticCnpj}` } });
  ok(result.stdout.includes("deny"));
  ok(!(result.stdout + result.stderr).includes(syntheticCnpj));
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

const uiText = "Ajuste a tela de conciliações";
function routed(prompt) {
  const { additionalContext = "" } = output("UserPromptSubmit", { session_id: `r-${Date.now()}-${Math.random()}`, prompt });
  return /Roteamento automático/.test(additionalContext);
}

for (const marker of ["<task-notification>", '<agent-message from="build">', "[SYSTEM NOTIFICATION - x]"]) {
  test(`aviso interno ${marker} não aciona o roteador`, () => {
    for (const prefix of ["", "\n  ", "Another Claude session sent a message:\n"]) {
      equal(routed(`${prefix}${marker}\n${uiText}`), false, prefix);
    }
  });
}

for (const word of ["design", "interface", "tabela", "visual"]) {
  test(`palavra solta "${word}" não aciona o roteador`, () => {
    equal(routed(`Revise a ${word} do contrato de importação`), false);
  });
}

test("pedido de UI continua roteado, mesmo citando um marcador no meio", () => {
  for (const prompt of [
    uiText, "Crie um componente de filtro", "Corrija apps/web/src/index.css",
    `${uiText} quando chegar <task-notification>`, `Another Claude session sent a message:\n${uiText}`,
  ]) {
    equal(routed(prompt), true, prompt);
  }
});

test("edição em apps/web injeta o roteador; fora dele não", () => {
  const session = `e-${Date.now()}-${Math.random()}`;
  match(output("PreToolUse", { session_id: session, tool_name: "Edit", tool_input: { file_path: "apps/web/src/index.css" } }).additionalContext, /U0/);
  deepEqual(output("PreToolUse", { session_id: `${session}b`, tool_name: "Edit", tool_input: { file_path: "apps/api/cbs/main.py" } }), {});
});

// Cópia temporária dos hooks com STATE.md sintético: o resultado não depende da tarefa ativa no projeto.
const freeText = `texto-livre ${syntheticCnpj}`;
const invalidState = "Bloco estado-atual ausente ou inválido em docs/memory/STATE.md. Rode python3 harness/verify.py antes de continuar.";
const stateTask = (id, estado) => ({ id, estado, escopo: freeText, proxima_acao: freeText, bloqueio: { tipo: "externo", motivo: freeText } });
const stateBlock = (body) => `<!-- estado-atual:inicio -->\n\`\`\`json\n${body}\n\`\`\`\n<!-- estado-atual:fim -->\n`;
const stateDoc = (...tarefas) => `# Estado\n\n${stateBlock(JSON.stringify({ formato: 1, tarefas }))}\n## A\n\n- Próxima ação: H8.\n\n## B\n\n- Próxima ação: H9.\n`;

function harnessCopy(t, state, stateModule) {
  const dir = mkdtempSync(join(tmpdir(), "cbs-hooks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(root, "harness"), join(dir, "harness"), {
    recursive: true, filter: (path) => path.endsWith("harness") || path.endsWith(".mjs"),
  });
  mkdirSync(join(dir, "docs/memory"), { recursive: true });
  if (state !== undefined) writeFileSync(join(dir, "docs/memory/STATE.md"), state);
  if (stateModule !== undefined) writeFileSync(join(dir, "harness/state.mjs"), stateModule);
  return (event, input) => spawnSync(process.execPath, ["harness/claude-hook.mjs", event], {
    cwd: dir, input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8",
  });
}

const running = "Tarefa em execução: H1.2B.";
const idle = "Sem tarefa em execução no bloco estado-atual; confirme o escopo com o usuário.";
const idleSession = (blocked, pending) => `Nenhuma tarefa em execução. Bloqueadas: ${blocked}. Pendentes: ${pending}. Não inicie sem decisão do usuário.`;
const stateCases = [
  ["em execução", stateDoc(stateTask("H1.1", "concluida"), stateTask("H1.2B", "em_execucao"), stateTask("H7", "pendente")),
    `${running} Leia o escopo e a próxima ação no bloco estado-atual de docs/memory/STATE.md. Autorização é decisão do usuário; o bloco não a comprova.`, running],
  ["só pendentes", stateDoc(stateTask("H1.4", "pendente"), stateTask("C01", "pendente")), idleSession("nenhuma", "H1.4, C01"), idle],
  ["bloqueada", stateDoc(stateTask("H1.4", "bloqueada")), idleSession("H1.4", "nenhuma"), idle],
  ["lista vazia", stateDoc(), idleSession("nenhuma", "nenhuma"), idle],
  ["sem STATE.md", undefined, invalidState, invalidState],
  ["sem marcadores", `# Estado\n\n${freeText}\n`, invalidState, invalidState],
  ["dois blocos", stateDoc() + stateDoc(), invalidState, invalidState],
  ["JSON inválido", stateBlock(`{"formato": 1, "tarefas": [${freeText}`), invalidState, invalidState],
  ["sem lista", stateBlock('{"formato": 1, "tarefas": {}}'), invalidState, invalidState],
  ["tarefa nula", stateDoc(null), invalidState, invalidState],
  ["ID inválido", stateDoc(stateTask(freeText, "em_execucao")), invalidState, invalidState],
  ["ID repetido", stateDoc(stateTask("H1", "pendente"), stateTask("H1", "pendente")), invalidState, invalidState],
  ["estado desconhecido", stateDoc(stateTask("H1", freeText)), invalidState, invalidState],
  ["duas em execução", stateDoc(stateTask("H1", "em_execucao"), stateTask("H2", "em_execucao")), invalidState, invalidState],
];
const brokenModules = [["com erro ao carregar", "throw new Error('x');"], ["com sintaxe inválida", "{"], ["sem readState", ""]];

function noteOf(result) {
  equal(result.status, 0, result.stderr);
  ok(!(result.stdout + result.stderr).includes(syntheticCnpj));
  return JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
}

for (const [name, state, session, write] of stateCases) {
  test(`estado ${name}: SessionStart e PostToolUse orientam`, (t) => {
    const copy = harnessCopy(t, state);
    const start = noteOf(copy("SessionStart", { source: "startup" }));
    ok(start.startsWith("Harness CBS ativa.") && start.endsWith(`gates. ${session}`), start);
    const after = noteOf(copy("PostToolUse", { tool_name: "Edit" }));
    ok(after.startsWith("Alteração aplicada.") && after.endsWith(`fatia. ${write}`), after);
  });
}

for (const [name, module] of brokenModules) {
  test(`state.mjs ${name}: orientação avisa e sai com 0`, (t) => {
    const copy = harnessCopy(t, stateDoc(), module);
    ok(noteOf(copy("SessionStart", {})).endsWith(`gates. ${invalidState}`));
    ok(noteOf(copy("PostToolUse", { tool_name: "Write" })).endsWith(`fatia. ${invalidState}`));
  });
  test(`state.mjs ${name} e sem STATE.md: PreToolUse mantém as decisões`, (t) => {
    const copy = harnessCopy(t, undefined, module);
    const denied = copy("PreToolUse", { tool_name: "Read", tool_input: { file_path: `${privateDir}/a` } });
    equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, "deny");
    for (const event of [{ tool_name: "Bash", tool_input: { command: "git status" } }, { tool_name: "Read", tool_input: { file_path: "docs/README.md" } }]) {
      const result = copy("PreToolUse", event);
      deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
    }
    for (const [event, status] of [["PreToolUse", 2], ["PostToolUse", 1], ["SessionStart", 1], ["Outro", 1]]) {
      const result = copy(event, `{"x":"${syntheticCnpj}"`);
      deepEqual([result.status, result.stdout, result.stderr.includes(syntheticCnpj)], [status, "", false], event);
    }
    const read = copy("PostToolUse", { tool_name: "Read" });
    deepEqual([read.status, read.stdout], [0, ""]);
  });
}
