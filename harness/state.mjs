import { readFileSync } from "node:fs";

// Orientação para os hooks: confere só o necessário; as regras completas ficam em check_state.py.
const START = "<!-- estado-atual:inicio -->";
const END = "<!-- estado-atual:fim -->";
const TASK_ID = /^[A-Z][0-9]{1,2}(?:\.[0-9]{1,2}[A-Z]?)?$/;
const STATES = new Set(["pendente", "em_execucao", "bloqueada", "concluida"]);

function readTasks(text) {
  const [before, rest, ...others] = text.split(START);
  const parts = (rest ?? "").split(END);
  if (others.length || parts.length !== 2 || before.includes(END)) return null;
  const { formato, tarefas } = JSON.parse(/^\s*```json\r?\n([\s\S]*)\r?\n```\s*$/.exec(parts[0])[1]);
  const valid = formato === 1 && Array.isArray(tarefas)
    && tarefas.every((task) => typeof task.id === "string" && TASK_ID.test(task.id) && STATES.has(task.estado))
    && new Set(tarefas.map((task) => task.id)).size === tarefas.length;
  return valid ? tarefas : null;
}

// Devolve frases fixas com IDs validados, nunca texto livre do bloco; null se o bloco for inválido.
export function stateContext(text) {
  try {
    const tasks = readTasks(text);
    if (!tasks) return null;
    const ids = (state) => tasks.filter((task) => task.estado === state).map((task) => task.id);
    const running = ids("em_execucao");
    if (running.length > 1) return null;
    if (running.length) {
      const current = `Tarefa em execução: ${running[0]}.`;
      return {
        session: `${current} Leia o escopo e a próxima ação no bloco estado-atual de docs/memory/STATE.md. Autorização é decisão do usuário; o bloco não a comprova.`,
        write: current,
      };
    }
    const list = (state) => ids(state).join(", ") || "nenhuma";
    return {
      session: `Nenhuma tarefa em execução. Bloqueadas: ${list("bloqueada")}. Pendentes: ${list("pendente")}. Não inicie sem decisão do usuário.`,
      write: "Sem tarefa em execução no bloco estado-atual; confirme o escopo com o usuário.",
    };
  } catch {
    return null;
  }
}

export function readState() {
  try {
    return stateContext(readFileSync(new URL("../docs/memory/STATE.md", import.meta.url), "utf8"));
  } catch {
    return null;
  }
}
