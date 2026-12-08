"""Valida a instalação e a integridade das skills vendorizadas."""
import ast
from hashlib import sha256
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "third-party/skills-manifest.json"


def tree_hash(directory: Path) -> tuple[str, int]:
    digest = sha256()
    files = sorted(path for path in directory.rglob("*") if path.is_file())
    for path in files:
        digest.update(path.relative_to(directory).as_posix().encode("utf8"))
        digest.update(b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\n")
    return digest.hexdigest(), len(files)


def verify_tree(copilot: Path, claude: Path) -> tuple[str, int]:
    copilot_files = sorted(path.relative_to(copilot).as_posix() for path in copilot.rglob("*") if path.is_file())
    claude_files = sorted(path.relative_to(claude).as_posix() for path in claude.rglob("*") if path.is_file())
    if copilot_files != claude_files:
        raise ValueError(f"Árvores divergentes para {copilot.name}: Copilot x Claude")
    for relative in copilot_files:
        if (copilot / relative).read_bytes() != (claude / relative).read_bytes():
            raise ValueError(f"Arquivo divergente em {copilot.name}/{relative}")
    for relative in copilot_files:
        path = Path(relative)
        if "__pycache__" in path.parts or path.suffix == ".pyc" or path.name == ".DS_Store":
            raise ValueError(f"Arquivo de cache em skill: {copilot.name}/{relative}")
        if path.suffix == ".py":
            ast.parse((copilot / relative).read_text(encoding="utf8"), filename=str(copilot / relative))
    return tree_hash(copilot)


def verify():
    manifest = json.loads(MANIFEST.read_text(encoding="utf8"))
    if manifest.get("version") != 1:
        raise ValueError("Versão do manifest de skills inválida")

    expected: set[str] = set()
    for source in manifest["sources"]:
        sha = source["sha"]
        if sha and not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ValueError(f"SHA inválido para {source['id']}: {sha}")
        if source.get("licenseFile"):
            license_file = ROOT / source["licenseFile"]
            if not license_file.is_file():
                raise ValueError(f"Licença ausente para {source['id']}")
        for skill in source["skills"]:
            name = skill["name"]
            if name in expected:
                raise ValueError(f"Skill duplicada no manifest: {name}")
            expected.add(name)
            copilot = ROOT / skill["installedPaths"][0]
            claude = ROOT / skill["installedPaths"][1]
            if not copilot.is_dir() or not claude.is_dir():
                raise ValueError(f"Instalação ausente para {name}")
            skill_file = copilot / "SKILL.md"
            header = skill_file.read_text(encoding="utf8").split("---", 2)[1]
            if f"name: {name}" not in header.splitlines():
                raise ValueError(f"Nome do frontmatter divergente para {name}")
            actual_hash, actual_count = verify_tree(copilot, claude)
            if actual_hash != skill["treeSha256"] or actual_count != skill["fileCount"]:
                raise ValueError(
                    f"Manifest desatualizado para {name}: "
                    f"{actual_hash}/{actual_count} != {skill['treeSha256']}/{skill['fileCount']}"
                )
            for support in skill.get("required", []):
                if not (copilot / support).is_file():
                    raise ValueError(f"Arquivo de apoio ausente: {name}/{support}")
            for pruned in skill.get("prunedPaths", []):
                for root in (copilot, claude):
                    if (root / pruned).exists():
                        raise ValueError(f"Caminho podado instalado em {name}: {pruned}")
            if "hooks:" in header and name == "design-taste-frontend":
                raise ValueError("design-taste-frontend não pode declarar hooks no frontmatter")

    known_local = set(manifest["localSkills"])
    for name in sorted(known_local):
        copilot = ROOT / ".github/skills" / name
        claude = ROOT / ".claude/skills" / name
        if not copilot.is_dir():
            raise ValueError(f"Skill local ausente em .github/skills: {name}")
        if not claude.is_dir():
            raise ValueError(f"Espelho Claude ausente para skill local {name}")
        verify_tree(copilot, claude)

    installed = {path.name for path in (ROOT / ".github/skills").iterdir() if path.is_dir()}
    if installed - known_local != expected:
        missing = sorted((installed - known_local) - expected)
        extra = sorted(expected - (installed - known_local))
        raise ValueError(f"Inventário externo incompatível: ausentes={missing}, excedentes={extra}")

    matrix = manifest["roleMatrix"]
    for role, entry in matrix.items():
        if not set(entry["skills"]).issubset(expected | known_local):
            raise ValueError(f"Matriz cita skill inexistente para {role}")
        if role in {"Scout", "Planner"} and entry["mode"] != "read":
            raise ValueError(f"{role} só pode consumir skills em modo read")

    for excluded in manifest.get("excludedPaths", []):
        for skill_root in (ROOT / ".github/skills", ROOT / ".claude/skills"):
            if any(part == excluded["name"] for path in skill_root.glob(f"*/**/{excluded['name']}") for part in path.parts):
                raise ValueError(f"Caminho excluído instalado: {excluded['name']}")

    print(
        f"Skills aprovadas: {len(expected)} externas com integridade e {len(known_local)} locais "
        "espelhadas byte a byte em .claude/skills."
    )


if __name__ == "__main__":
    verify()
