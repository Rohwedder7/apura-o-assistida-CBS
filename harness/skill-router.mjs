import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ROUTER = join(root, ".github/skills/frontend-ux-cbs/SKILL.md");
const WORDS = "front-?end|ui|ux|ui\\/ux|layout|css|tailwind|shadcn|a11y|react|tsx|dashboard|tela|telas|página|páginas|componentes?|botão|botões|formul[aá]rio|modal|menu|sidebar|navega[cç][aã]o|acessibilidade|anima[cç][aãõo]\\p{L}*|transi[cç][aãõo]\\p{L}*|microintera\\p{L}*|responsiv\\p{L}*|estilo|cores?|tipografia|tema";
const UI_PROMPT = new RegExp(`apps/web|(?<![\\p{L}\\d])(?:${WORDS})(?![\\p{L}\\d])`, "iu");
// Heurística: o evento não tem campo documentado que separe aviso interno de pedido humano; vale o início do texto.
const INTERNAL = /^\s*(?:Another Claude session sent a message:\s*)?(?:<task-notification|<agent-message|\[SYSTEM NOTIFICATION)/;
const WEB_PATH = /(^|[\\/])apps[\\/]web[\\/]/;
const EXTRA = [
  [/anima[cç]|transi[cç]|microintera|motion|easing/i, "design-motion-principles"],
  [/shadcn|novo componente|adicionar componente/i, "shadcn"],
  [/acessibilidade|a11y|revis(ar|ão)\b.*(ui|tela|visual|interface)|audit/i, "web-design-guidelines"],
  [/tela nova|nova tela|novo fluxo|hierarquia|ux\b/i, "ui-ux-pro-max"],
];

export function isUiPrompt(prompt) {
  return typeof prompt === "string" && !INTERNAL.test(prompt) && UI_PROMPT.test(prompt);
}

export function isWebEdit(toolName, toolInput) {
  if (!["edit", "write", "multiedit"].includes(String(toolName).toLowerCase())) return false;
  return typeof toolInput?.file_path === "string" && WEB_PATH.test(toolInput.file_path);
}

function routerBody() {
  return readFileSync(ROUTER, "utf8").replace(/^---[\s\S]*?\n---\n/, "").trim();
}

// Uma injeção por sessão e por agente: o subagente não herda o contexto do principal.
function firstTime(input) {
  const key = createHash("sha256").update(`${input.session_id ?? "s"}|${input.agent_id ?? ""}`).digest("hex").slice(0, 24);
  const dir = join(tmpdir(), "cbs-skill-router");
  const marker = join(dir, key);
  if (existsSync(marker)) return false;
  mkdirSync(dir, { recursive: true });
  writeFileSync(marker, "1");
  return true;
}

export function routerContext(input, prompt = "") {
  const extras = EXTRA.filter(([pattern]) => pattern.test(prompt)).map(([, skill]) => skill);
  const lines = ["Roteamento automático da harness (demanda de Frontend/UI/UX detectada). Siga DESIGN.md e o roteador abaixo; não carregue skills fora do gatilho."];
  if (extras.length) lines.push(`Invoque agora com a ferramenta Skill: ${extras.map((s) => `\`${s}\``).join(", ")}.`);
  if (!firstTime(input)) return extras.length ? lines.slice(0, 2).join("\n") : "";
  lines.push("", routerBody());
  return lines.join("\n");
}
