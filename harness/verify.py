"""Preflight sem dependências de terceiros."""
import json
from pathlib import Path
import re

from check_acceptance import verify as verify_acceptance
from check_design import verify as verify_design
from check_docs import verify as verify_docs
from check_skills import verify as verify_skills

ROOT = Path(__file__).resolve().parents[1]
PHASES = [f"{number:02d}" for number in range(8)]
SPEC_NAME = re.compile(r"SPEC-(\d{2})([A-Z]?)-[a-z0-9]+(?:-[a-z0-9]+)*\.md")
ACCEPTANCE_HEADER = "## Critérios de aceite"
INDEX_DOCS = ("PRD.md", "SPEC.md", "BND.md")
MODELS = {"Scout": "haiku", "Planner": "sonnet", "Build": "opus", "Orquestrador": "sonnet"}
CLAUDE_MODELS = {"scout": "haiku", "planner": "sonnet", "build": "opus", "orquestrador": "sonnet"}


def verify_claude():
    memory = (ROOT / "CLAUDE.md").read_text(encoding="utf8")
    if "@AGENTS.md" not in memory.splitlines():
        raise ValueError("CLAUDE.md precisa importar @AGENTS.md em linha própria")
    copilot = (ROOT / ".github/copilot-instructions.md").read_text(encoding="utf8")
    if "](../AGENTS.md)" not in copilot:
        raise ValueError("Copilot precisa apontar para AGENTS.md")
    for required in ("/orquestrar", "harness/gate.py qualidade", "harness/gate.py seguranca"):
        if required not in memory:
            raise ValueError(f"CLAUDE.md sem {required}")

    settings = json.loads((ROOT / ".claude/settings.json").read_text(encoding="utf8"))
    for event in ("SessionStart", "PreToolUse", "PostToolUse"):
        group, = settings["hooks"][event]
        hook, = group["hooks"]
        if hook["command"] != "node" or hook["args"] != [
            "${CLAUDE_PROJECT_DIR}/harness/claude-hook.mjs",
            event,
        ] or hook["timeout"] <= 0:
            raise ValueError(f"Hook Claude inválido: {event}")
    if settings["hooks"]["PreToolUse"][0]["hooks"][0].get("onFailure") != "block":
        raise ValueError("PreToolUse Claude precisa falhar fechado")

    for agent_name, model in CLAUDE_MODELS.items():
        agent = (ROOT / ".claude/agents" / f"{agent_name}.md").read_text(encoding="utf8")
        header = agent.split("---", 2)[1]
        for field in (f"name: {agent_name}", f"model: {model}"):
            if field not in header.splitlines():
                raise ValueError(f"{agent_name} precisa do campo {field}")
        if not any(line.startswith("permissionMode:") for line in header.splitlines()):
            raise ValueError(f"{agent_name} precisa do campo permissionMode")
        tools = re.search(r"^tools: (.+)$", header, re.MULTILINE).group(1)
        if agent_name in {"scout", "planner"} and any(tool in tools for tool in ["Edit", "Write", "Bash", "Agent"]):
            raise ValueError(f"Ferramentas incompatíveis no agente Claude {agent_name}")
        if agent_name == "build" and any(tool not in tools for tool in ["Edit", "Write", "Bash"]):
            raise ValueError("Build Claude sem ferramentas de implementação")
        if agent_name == "orquestrador" and "Agent(" not in tools:
            raise ValueError("Orquestrador Claude sem delegação restrita")

    shared_skills = [path.parent.name for path in (ROOT / ".github/skills").glob("*/SKILL.md")]
    for skill in shared_skills:
        copilot = (ROOT / ".github/skills" / skill / "SKILL.md").read_text(encoding="utf8")
        claude = (ROOT / ".claude/skills" / skill / "SKILL.md").read_text(encoding="utf8")
        if copilot != claude:
            raise ValueError(f"Skill divergente entre Copilot e Claude: {skill}")
    for skill in ("orquestrar", "verificar"):
        if not (ROOT / ".claude/skills" / skill / "SKILL.md").is_file():
            raise ValueError(f"Skill Claude faltante: {skill}")

    rules = {path.stem: path.read_text(encoding="utf8") for path in (ROOT / ".claude/rules").glob("*.md")}
    if set(rules) != {"python", "prisma", "web"} or any("paths:" not in body for body in rules.values()):
        raise ValueError("Rules Claude incompletas")


def verify_phases(spec_dir: Path) -> dict[str, list[str]]:
    """Agrupa docs/specs/SPEC-NN[letra]-slug.md pelas fases 00-07 e exige critérios de aceite."""
    found: dict[str, list[str]] = {}
    seen: set[str] = set()
    for path in sorted(spec_dir.glob("SPEC-*.md")):
        match = SPEC_NAME.fullmatch(path.name)
        if not match or match.group(1) not in PHASES:
            raise ValueError(
                f"SPEC inválida: {path.name} (esperado SPEC-NN[letra]-slug.md com NN entre 00 e 07)"
            )
        delivery = match.group(1) + match.group(2)
        if delivery in seen:
            raise ValueError(f"SPEC duplicada para {delivery}: {path.name}")
        seen.add(delivery)
        lines = path.read_text(encoding="utf8").splitlines()
        if ACCEPTANCE_HEADER not in (line.strip() for line in lines):
            raise ValueError(f"SPEC inválida: {path.name} sem o cabeçalho '{ACCEPTANCE_HEADER}'")
        start = [line.strip() for line in lines].index(ACCEPTANCE_HEADER) + 1
        section = []
        for line in lines[start:]:
            if line.startswith("## "):
                break
            section.append(line)
        if not any(line.lstrip().startswith("- ") for line in section):
            raise ValueError(f"SPEC inválida: {path.name} sem itens em '{ACCEPTANCE_HEADER}'")
        found.setdefault(match.group(1), []).append(path.name)
    missing = [phase for phase in PHASES if phase not in found]
    if missing:
        raise ValueError(f"Fase ausente em docs/specs: {', '.join(missing)}")
    return {phase: found[phase] for phase in PHASES}


def verify_spec_index(spec_dir: Path) -> None:
    """docs/specs/README.md precisa apontar para cada SPEC, documento-base e referência."""
    index = spec_dir / "README.md"
    if not index.is_file():
        raise ValueError(f"Índice ausente: {index.name} em {spec_dir.name}")
    text = index.read_text(encoding="utf8")
    expected = [path.name for path in sorted(spec_dir.glob("SPEC-*.md"))]
    expected += [name for name in INDEX_DOCS if (spec_dir / name).is_file()]
    expected += [f"referencias/{path.name}" for path in sorted((spec_dir / "referencias").glob("*.md"))]
    missing = [name for name in expected if f"]({name})" not in text]
    if missing:
        raise ValueError(f"Índice docs/specs/README.md sem link para: {', '.join(missing)}")


def verify():
    for role, family in MODELS.items():
        agent = (ROOT / ".github/agents" / f"{role}.agent.md").read_text(encoding="utf8")
        header = agent.split("---", 2)[1]
        for field in (f"name: {role}", "target: github-copilot", f"model: claude-{family}-5.5", "model-policy: required"):
            if field not in header.splitlines():
                raise ValueError(f"{role} precisa do campo {field}")
        tools = re.search(r"^tools: (.+)$", header, re.MULTILINE).group(1)
        if role in {"Scout", "Planner"} and any(tool in tools for tool in ["edit", "execute", "agent"]):
            raise ValueError(f"Ferramentas de escrita ou delegação em {role}")
    hooks = json.loads((ROOT / ".github/hooks/cbs.json").read_text())
    for event in ("sessionStart", "preToolUse", "postToolUse"):
        entry, = hooks["hooks"][event]
        if entry["command"] != f"node harness/hook.mjs {event}" or entry["timeoutSec"] <= 0:
            raise ValueError(event)
    phases = verify_phases(ROOT / "docs/specs")
    verify_spec_index(ROOT / "docs/specs")
    for path in [".vscode/mcp.json", "contracts/rfb-endpoints.json", ".vscode/tasks.json"]:
        json.loads((ROOT / path).read_text(encoding="utf8"))
    if len(list((ROOT / ".github/skills").glob("*/SKILL.md"))) < 7:
        raise ValueError("Skills faltantes")
    verify_claude()
    verify_skills()
    verify_design()
    verify_docs()
    verify_acceptance()
    deliveries = sum(map(len, phases.values()))
    print(
        f"Preflight aprovado: Copilot + Claude, 4 agentes, hooks, rules, skills, design, "
        f"{len(phases)} fases ({deliveries} SPECs), links locais e registro de aceite."
    )


if __name__ == "__main__":
    verify()
