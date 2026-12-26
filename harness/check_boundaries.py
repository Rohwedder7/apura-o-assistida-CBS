"""Fronteiras e ciclos de importação da API. Web e persistência ficam em check_boundaries.mjs.

Só enxerga imports diretos. As mensagens trazem arquivo, linha e regra, nunca trecho de código.
"""
from __future__ import annotations

import ast
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "apps/api/cbs"
APPS = {"api", "persistence", "web"}
GUIDE = "harness/README.md"
DRIVERS = {"psycopg", "psycopg2", "asyncpg", "pg8000", "sqlalchemy", "sqlmodel", "prisma"}
RECEITA = {"cbs.rfb", "cbs.rfb_download"}
RECEITA_IMPORTERS = {"cbs.worker", "cbs.rfb_simulator", "cbs.rfb"}
# Dívida fechada por aresta: não acrescente; retire quando o ciclo for desfeito.
DEBT = frozenset({
    "cbs.access -> cbs.sincronizacoes", "cbs.sincronizacoes -> cbs.access",
    "cbs.relatorios -> cbs.relatorios_saldo", "cbs.relatorios_saldo -> cbs.relatorios",
    "cbs.rfb -> cbs.rfb_simulator", "cbs.rfb_simulator -> cbs.rfb",
})


class Blocked(Exception):
    """O verificador não conseguiu analisar o código."""


def module_name(path: Path) -> str:
    parts = ["cbs", *path.with_suffix("").parts]
    return ".".join(parts[:-1] if parts[-1] == "__init__" else parts)


def dynamic_loaders(tree: ast.AST) -> set[str]:
    """Nomes locais de `import_module`, inclusive com alias."""
    return {"__import__"} | {
        alias.asname or alias.name for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.module == "importlib"
        for alias in node.names if alias.name == "import_module"
    }


def bound_names(tree: ast.AST) -> set[str]:
    names = {"*"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            names.add(node.id)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            names |= {alias.asname or alias.name.split(".")[0] for alias in node.names}
    return names


def read_imports(tree: ast.AST, package: list[str]):
    """(linha, módulo, nomes importados). Módulo None: alvo dinâmico; vazio: relativo acima do pacote."""
    loaders = dynamic_loaders(tree)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield node.lineno, alias.name, []
        elif isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level:
                parents = package[:len(package) - node.level + 1]
                base = ".".join([*parents, *filter(None, [node.module])]) if parents else ""
            yield node.lineno, base, [alias.name for alias in node.names]
        elif isinstance(node, ast.Call):
            called = node.func
            if isinstance(called, ast.Name) and called.id in loaders \
                    or isinstance(called, ast.Attribute) and called.attr in {"import_module", "__import__"}:
                target = node.args[0].value if node.args and isinstance(node.args[0], ast.Constant) else None
                yield node.lineno, target if isinstance(target, str) and target[:1] != "." else None, []


def allowed_receita(module: str, base: str, names: list[str]) -> bool:
    return module in RECEITA_IMPORTERS or module == "cbs.rfb_credenciais" and base == "cbs.rfb" and names == ["OAUTH_ERRORS"]


def cyclic(edges: set[tuple[str, str]]) -> set[str]:
    """Arestas dentro de um ciclo: o destino alcança a origem."""
    graph: dict[str, set[str]] = {}
    for source, target in edges:
        graph.setdefault(source, set()).add(target)

    def reach(start: str) -> set[str]:
        seen, pending = {start}, [start]
        while pending:
            new = graph.get(pending.pop(), set()) - seen
            seen |= new
            pending += new
        return seen

    reached = {target: reach(target) for _, target in edges}
    return {f"{source} -> {target}" for source, target in edges if source in reached[target]}


def scan(root: Path, debt: frozenset[str] = DEBT) -> tuple[list[str], str]:
    messages: list[str] = []

    def report(place: str, rule: str, origin: str) -> None:
        message = f"Fronteira: {place}: {rule} ({origin})"
        if message not in messages:
            messages.append(message)

    for app in sorted(path.name for path in (root / "apps").iterdir() if path.is_dir()):
        if app not in APPS and not app.startswith("."):
            report(f"apps/{app}", "app sem regra de fronteira", GUIDE)
    base_dir = root / SOURCE
    trees: dict[str, tuple[Path, ast.AST]] = {}
    for path in sorted(base_dir.rglob("*")):
        relative = path.relative_to(base_dir)
        if path.is_dir() or "__pycache__" in relative.parts or path.name == ".DS_Store":
            continue
        if path.suffix != ".py":
            report(f"{SOURCE}/{relative.as_posix()}", "extensão não analisada", GUIDE)
            continue
        try:
            trees[module_name(relative)] = (relative, ast.parse(path.read_text(encoding="utf8")))
        except (OSError, SyntaxError, ValueError):
            raise Blocked(f"{SOURCE}/{relative.as_posix()} ilegível ou com erro de sintaxe") from None
    if not trees:
        report(SOURCE, "nenhum arquivo analisado", GUIDE)

    edges: set[tuple[str, str]] = set()
    for module, (relative, tree) in trees.items():
        package = module.split(".") if relative.name == "__init__.py" else module.split(".")[:-1]
        for line, base, names in read_imports(tree, package):
            place = f"{SOURCE}/{relative.as_posix()}:{line}"
            if base is None:
                report(place, "import dinâmico sem alvo literal", GUIDE)
                continue
            if base.split(".")[0] in DRIVERS:
                report(place, "a API não acessa o banco; use a persistência", "ADR 001 e ADR 009")
            if base and base.split(".")[0] != "cbs":
                continue
            targets = {f"{base}.{name}" if f"{base}.{name}" in trees else base for name in names} or {base}
            is_package = base in trees and trees[base][0].name == "__init__.py"
            unknown = is_package and any(f"{base}.{name}" not in trees and name not in bound_names(trees[base][1]) for name in names)
            if unknown or not targets <= set(trees):
                report(place, "import interno que não resolve", GUIDE)
                continue
            if targets & RECEITA and not allowed_receita(module, base, names):
                report(place, "cliente da Receita só no worker e no simulador", "SPEC 06D")
            edges |= {(module, target) for target in targets}
    cycles = cyclic(edges)
    messages += [f"Ciclo novo: {edge}" for edge in sorted(cycles - debt)]
    messages += [f"Dívida resolvida: retire {edge}" for edge in sorted(debt - cycles)]
    return messages, f"API: {len(trees)} módulos, {len(edges)} arestas, {len(debt)} em dívida."


def check(root: Path, debt: frozenset[str] = DEBT) -> list[str]:
    return scan(root, debt)[0]


def main() -> int:
    try:
        messages, summary = scan(ROOT)
    except Blocked as error:
        print(f"Bloqueio técnico: {error}", file=sys.stderr)
        return 2
    print(*messages or [summary], sep="\n", file=sys.stderr if messages else sys.stdout)
    return 1 if messages else 0


if __name__ == "__main__":
    sys.exit(main())
