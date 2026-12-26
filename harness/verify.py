"""Preflight sem dependências de terceiros."""
import json
from pathlib import Path
import re
import sys

from check_acceptance import verify as verify_acceptance
from check_design import verify as verify_design
from check_docs import verify as verify_docs
from check_skills import verify as verify_skills
from check_state import verify as verify_state
from tree_id import Blocked

ROOT = Path(__file__).resolve().parents[1]
PHASES = [f"{number:02d}" for number in range(8)]
SPEC_NAME = re.compile(r"SPEC-(\d{2})([A-Z]?)-[a-z0-9]+(?:-[a-z0-9]+)*\.md")
ACCEPTANCE_HEADER = "## Critérios de aceite"
INDEX_DOCS = ("PRD.md", "SPEC.md", "BND.md")
MODELS = {"Scout": "haiku", "Planner": "sonnet", "Build": "opus", "Orquestrador": "sonnet"}
CLAUDE_MODELS = {"scout": "haiku", "planner": "sonnet", "build": "opus", "orquestrador": "sonnet"}
AGENT_FILES = {
    "Scout": (".claude/agents/scout.md", ".github/agents/Scout.agent.md"),
    "Planner": (".claude/agents/planner.md", ".github/agents/Planner.agent.md"),
    "Build": (".claude/agents/build.md", ".github/agents/Build.agent.md"),
}
CONTRACT_HEADER = "## Contrato de entrega por agente"
DELIVERY = "Entrega obrigatória: "
# Itens mínimos: retirar um deles exige mudar também a lista repetida em test_verify.py.
CONTRACT_ITEMS = {
    "Scout": "fase e objetivo; fatos com caminho e símbolo; hipóteses; riscos; lacunas; dados necessários; aceite observável",
    "Planner": "uma fatia; critérios de aceite; dependências; arquivos e sequência; testes por critério; recuperação; condição de aprovação",
    "Build": "regressão que falha antes, ou o motivo de não haver; menor diff; comandos com resultados reais; gates; pendências; recuperação; proposta para o STATE.md",
}
CONTRACT_RULES = (
    "A aprovação vale só para a fatia citada; a seguinte precisa de nova.",
    "Informe só os agentes efetivamente acionados e não atribua a um agente o trabalho feito pela sessão principal.",
)
# Piso de permissions.deny do Claude; itens extras são aceitos. Literais partidos por causa da própria política.
REQUIRED_DENY = (
    "Read(./." + "env)", "Read(./." + "env.local)", "Read(./pri" + "vate/**)", "Read(./se" + "crets/**)",
    "Read(./**/*." + "pfx)", "Read(./**/*." + "p12)", "Read(./**/*." + "pem)", "Read(./**/*." + "key)",
    "mcp__chrome-devtools__evaluate_script", "mcp__chrome-devtools__upload_file",
    "mcp__chrome-devtools__set_logpoints", "mcp__chrome-devtools__take_heapsnapshot",
    "mcp__chrome-devtools__screencast_start", "mcp__21st__generate", "mcp__21st__iterate_generation",
    "Bash(git push *)", "Bash(gh pr create *)",
)


def visible(text: str) -> str:
    return re.sub(r"<!--.*?(?:-->|\Z)", "", text, flags=re.DOTALL)


def read_contract(text: str) -> dict[str, str]:
    """Lê a tabela de entrega de AGENTS.md e exige papéis, itens mínimos e regras."""
    text = visible(text)
    for rule in CONTRACT_RULES:
        if rule not in text:
            raise ValueError(f"AGENTS.md sem a regra: {rule}")
    if text.splitlines().count(CONTRACT_HEADER) != 1:
        raise ValueError(f"AGENTS.md precisa de uma seção '{CONTRACT_HEADER}'")
    section = text.split(CONTRACT_HEADER + "\n", 1)[1].split("\n## ", 1)[0]
    rows = re.findall(r"^\| ([^|\n]+) \| ([^|\n]+) \|$", section, re.MULTILINE)
    if rows[:2] != [("Papel", "Entrega obrigatória"), ("---", "---")]:
        raise ValueError("AGENTS.md sem a tabela do contrato de entrega")
    if sorted(role for role, _ in rows[2:]) != sorted(CONTRACT_ITEMS):
        raise ValueError("Contrato de entrega precisa de uma linha para cada papel: Scout, Planner e Build")
    contract = dict(rows[2:])
    for role, items in CONTRACT_ITEMS.items():
        missing = [item for item in items.split("; ") if item not in contract[role].split("; ")]
        if missing:
            raise ValueError(f"Contrato de {role} sem: {'; '.join(missing)}")
    return contract


def verify_contracts(root: Path) -> None:
    """Cada perfil, nos dois clientes, repete no corpo a linha do seu papel."""
    contract = read_contract((root / "AGENTS.md").read_text(encoding="utf8"))
    for role, paths in AGENT_FILES.items():
        for path in paths:
            body = visible((root / path).read_text(encoding="utf8").split("---", 2)[2])
            found = [line for line in body.splitlines() if DELIVERY.strip() in line]
            if found != [DELIVERY + contract[role]]:
                raise ValueError(f"{path}: 'Entrega obrigatória' precisa aparecer uma vez, igual a AGENTS.md")


def verify_deny(root: Path) -> None:
    settings = json.loads((root / ".claude/settings.json").read_text(encoding="utf8"))
    missing = [item for item in REQUIRED_DENY if item not in settings["permissions"]["deny"]]
    if missing:
        raise ValueError(f".claude/settings.json sem deny para: {', '.join(missing)}")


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
    verify_contracts(ROOT)
    verify_deny(ROOT)
    verify_state(ROOT)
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
    try:
        verify()
    except Blocked as error:
        print(f"Bloqueio técnico: {error}", file=sys.stderr)
        sys.exit(2)
