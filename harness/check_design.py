"""Valida o DESIGN.md, a configuração dos MCPs de frontend e a ligação dos agentes ao workflow de UI."""
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
REQUIRED_MCP = {"shadcn", "chrome-devtools", "21st"}
SECTIONS = ("## 1. Princípios", "## 2. Tokens", "## 3. Layout e grid", "## 4. Componentes", "## 5. Estados",
            "## 6. Acessibilidade", "## 7. Movimento", "## 8. Padrões permitidos e proibidos",
            "## 9. Como skills", "## 10. Critérios de aceite visual")
TOKEN_ROW = re.compile(r"^\|\s*`(--[a-z0-9-]+)`\s*\|\s*`([^`]+)`", re.MULTILINE)
CSS_TOKEN = re.compile(r"(?:^|[{;])\s*(--[a-z0-9-]+):\s*([^;}]+)", re.MULTILINE)
SECRET_VALUE = re.compile(r"^(?:\$\{[A-Za-z0-9_:\-]+\}|)$")


def css_tokens(css: str) -> dict[str, str]:
    """Tokens de `:root` e de `@theme` (raios), ignorando comentários; vale o valor base."""
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.DOTALL)
    tokens: dict[str, str] = {}
    for name, value in CSS_TOKEN.findall(css):
        tokens.setdefault(name, value.strip().lower())  # a primeira definição é o valor base (media queries redefinem depois)
    return tokens


def verify_tokens(design: str, css: str) -> int:
    documented = {name: value.strip().lower() for name, value in TOKEN_ROW.findall(design)}
    actual = css_tokens(css)
    if not documented:
        raise ValueError("DESIGN.md sem tabela de tokens")
    for name, value in documented.items():
        if name not in actual:
            raise ValueError(f"Token documentado ausente em index.css: {name}")
        if actual[name] != value:
            raise ValueError(f"Token divergente {name}: DESIGN.md={value} index.css={actual[name]}")
    colors = {name for name, value in actual.items() if re.fullmatch(r"#[0-9a-f]{6}", value)}
    missing = sorted(colors - set(documented))
    if missing:
        raise ValueError(f"Cor de index.css sem documentação em DESIGN.md: {', '.join(missing)}")
    return len(documented)


def verify_design_doc() -> int:
    design = (ROOT / "DESIGN.md").read_text(encoding="utf8")
    for section in SECTIONS:
        if section not in design:
            raise ValueError(f"DESIGN.md sem a seção {section}")
    return verify_tokens(design, (ROOT / "apps/web/src/index.css").read_text(encoding="utf8"))


def pinned(args: list[str]) -> bool:
    package = next((arg for arg in args if re.fullmatch(r"@?[a-z0-9][a-z0-9./-]*@\d+\.\d+\.\d+", arg)), None)
    return package is not None


def verify_mcp_file(path: str, key: str) -> None:
    servers = json.loads((ROOT / path).read_text(encoding="utf8"))[key]
    missing = REQUIRED_MCP - set(servers)
    if missing:
        raise ValueError(f"{path} sem MCP: {', '.join(sorted(missing))}")
    for name in REQUIRED_MCP:
        server = servers[name]
        if server["type"] == "stdio":
            if server["command"] != "npx" or not pinned(server["args"]):
                raise ValueError(f"{path}: {name} precisa de pacote npx com versão exata")
            if "@latest" in " ".join(server["args"]):
                raise ValueError(f"{path}: {name} não pode usar @latest")
        elif not server["url"].startswith("https://"):
            raise ValueError(f"{path}: {name} precisa de HTTPS")
        for header, value in server.get("headers", {}).items():
            if not re.fullmatch(r"\$\{[A-Za-z0-9_:\-]+\}", value):
                raise ValueError(f"{path}: cabeçalho {header} de {name} precisa referenciar variável ou input, não valor literal")
    if "--no-usage-statistics" not in servers["chrome-devtools"]["args"]:
        raise ValueError(f"{path}: chrome-devtools sem --no-usage-statistics")
    if "--isolated" not in servers["chrome-devtools"]["args"]:
        raise ValueError(f"{path}: chrome-devtools sem --isolated")


def verify_agents() -> None:
    claude = {n: (ROOT / ".claude/agents" / f"{n}.md").read_text(encoding="utf8") for n in ("scout", "planner", "build", "orquestrador")}
    for name, body in claude.items():
        if "frontend-ux-cbs" not in body and name != "scout":
            raise ValueError(f"Agente Claude {name} sem roteamento de UI (frontend-ux-cbs)")
        if name != "orquestrador" and "DESIGN.md" not in body:
            raise ValueError(f"Agente Claude {name} sem referência a DESIGN.md")
    for name in ("scout", "planner", "orquestrador"):
        tools = re.search(r"^tools: (.+)$", claude[name], re.MULTILINE).group(1)
        if "mcp__" in tools:
            raise ValueError(f"{name} não pode receber MCP de escrita ou navegador")
    build_tools = re.search(r"^tools: (.+)$", claude["build"], re.MULTILINE).group(1)
    for needed in ("mcp__shadcn__", "mcp__chrome-devtools__take_snapshot", "mcp__21st__"):
        if needed not in build_tools:
            raise ValueError(f"Build Claude sem {needed}")
    for forbidden in ("evaluate_script", "upload_file", "set_logpoints"):
        if forbidden in build_tools:
            raise ValueError(f"Build Claude não deve expor {forbidden}")
    for role in ("Scout", "Planner", "Build"):
        body = (ROOT / ".github/agents" / f"{role}.agent.md").read_text(encoding="utf8")
        if "DESIGN.md" not in body:
            raise ValueError(f"Agente Copilot {role} sem referência a DESIGN.md")
    copilot_tools = re.search(r"^tools: (.+)$", (ROOT / ".github/agents/Build.agent.md").read_text(encoding="utf8"), re.MULTILINE).group(1)
    if "chrome-devtools/take_snapshot" not in copilot_tools or "evaluate_script" in copilot_tools:
        raise ValueError("Build Copilot com MCP de navegador incorreto")


DENIED = ("mcp__chrome-devtools__evaluate_script", "mcp__chrome-devtools__upload_file",
          "mcp__chrome-devtools__set_logpoints", "mcp__21st__generate", "mcp__21st__iterate_generation")


def verify_permissions() -> None:
    """A lista `tools` do agente não filtra MCP no cliente (observado na 2.1.81): a restrição real é o deny do projeto."""
    deny = json.loads((ROOT / ".claude/settings.json").read_text(encoding="utf8"))["permissions"]["deny"]
    settings = json.loads((ROOT / ".claude/settings.json").read_text(encoding="utf8"))
    hook, = settings["hooks"]["UserPromptSubmit"][0]["hooks"]
    if hook["args"] != ["${CLAUDE_PROJECT_DIR}/harness/claude-hook.mjs", "UserPromptSubmit"] or hook.get("onFailure") == "block":
        raise ValueError("Hook UserPromptSubmit do roteador de UI inválido")
    if not (ROOT / "harness/skill-router.mjs").is_file():
        raise ValueError("harness/skill-router.mjs ausente")
    missing = [tool for tool in DENIED if tool not in deny]
    if missing:
        raise ValueError(f".claude/settings.json sem deny para: {', '.join(missing)}")


def verify_router() -> None:
    skill = (ROOT / ".github/skills/frontend-ux-cbs/SKILL.md").read_text(encoding="utf8")
    for name in re.findall(r"`((?:design-[a-z-]+|ui-ux-pro-max|frontend-design|web-design-guidelines|shadcn|figma-ui))`", skill):
        if not (ROOT / ".github/skills" / name).is_dir():
            raise ValueError(f"Router de UI cita skill inexistente: {name}")
    for doc in ("CLAUDE.md", "AGENTS.md"):
        if "DESIGN.md" not in (ROOT / doc).read_text(encoding="utf8"):
            raise ValueError(f"{doc} não referencia DESIGN.md")


def verify() -> None:
    tokens = verify_design_doc()
    verify_mcp_file(".mcp.json", "mcpServers")
    verify_mcp_file(".vscode/mcp.json", "servers")
    verify_agents()
    verify_permissions()
    verify_router()
    print(f"Design: DESIGN.md com {tokens} tokens sincronizados com index.css, MCPs fixados e sem segredo, agentes ligados ao workflow de UI.")


if __name__ == "__main__":
    verify()
