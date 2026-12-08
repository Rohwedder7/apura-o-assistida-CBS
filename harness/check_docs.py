"""Verifica caminhos locais citados em Markdown do projeto, perfis e skills próprias.

Escopo: Markdown da raiz, docs/, harness/, contracts/, perfis e instruções Copilot/Claude,
skills locais do manifesto, wrappers não vendorizados e skills exclusivas do Claude.
Conteúdo upstream de skills vendorizadas fica fora (é fixado por hash no manifesto).
URLs com esquema (http, https, mailto, skill://) e âncoras não são consultadas.
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
DOC_GLOBS = (
    "*.md",
    "docs/**/*.md",
    "harness/*.md",
    "contracts/*.md",
    ".github/copilot-instructions.md",
    ".github/agents/*.md",
    ".github/instructions/*.md",
    ".claude/agents/*.md",
    ".claude/rules/*.md",
)
# Arquivos pessoais documentados como não versionados.
OPTIONAL_PATHS = {".claude/settings.local.json"}
MARKDOWN_LINK = re.compile(r"\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\)")
REPO_PATH = re.compile(
    r"(?<![\w/.@-])@?((?:docs|harness|contracts|fixtures|apps|third-party|\.github|\.claude|\.vscode)"
    r"/[\w./-]*\w\.(?:md|json|py|mjs|yml|yaml))(?![\w/-])"
)
SCHEME = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")


def project_skill_dirs(root: Path) -> list[Path]:
    manifest_path = root / "third-party/skills-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf8")) if manifest_path.is_file() else {}
    dirs: list[Path] = []
    for name in manifest.get("localSkills", []):
        dirs += [root / ".github/skills" / name, root / ".claude/skills" / name]
    for source in manifest.get("sources", []):
        if source.get("vendored") is False:
            for skill in source["skills"]:
                dirs += [root / path for path in skill["installedPaths"]]
    github = root / ".github/skills"
    claude = root / ".claude/skills"
    if claude.is_dir():
        dirs += [path for path in claude.iterdir() if path.is_dir() and not (github / path.name).exists()]
    return [path for path in dirs if path.is_dir()]


def documents(root: Path) -> list[Path]:
    found: set[Path] = set()
    for pattern in DOC_GLOBS:
        found.update(path for path in root.glob(pattern) if path.is_file())
    for directory in project_skill_dirs(root):
        found.update(path for path in directory.rglob("*.md") if path.is_file())
    return sorted(found, key=lambda path: path.relative_to(root).as_posix())


def _exists_inside(root: Path, target: Path) -> bool:
    resolved = target.resolve()
    return resolved.is_relative_to(root.resolve()) and resolved.exists()


def broken_links(root: Path = ROOT) -> list[str]:
    issues: set[str] = set()
    for document in documents(root):
        relative = document.relative_to(root).as_posix()
        text = document.read_text(encoding="utf8")
        for match in MARKDOWN_LINK.finditer(text):
            target = match.group(1)
            if SCHEME.match(target) or target.startswith("#"):
                continue
            path = unquote(target.split("#", 1)[0].split("?", 1)[0])
            if path and not _exists_inside(root, document.parent / path):
                issues.add(f"{relative} → {target}")
        for match in REPO_PATH.finditer(text):
            path = match.group(1)
            if path not in OPTIONAL_PATHS and not _exists_inside(root, root / path):
                issues.add(f"{relative} → {path}")
    return sorted(issues)


def verify(root: Path = ROOT) -> int:
    issues = broken_links(root)
    if issues:
        raise ValueError("Links locais quebrados:\n- " + "\n- ".join(issues))
    count = len(documents(root))
    print(f"Links locais aprovados: {count} documentos Markdown verificados.")
    return count


if __name__ == "__main__":
    try:
        verify()
    except ValueError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
