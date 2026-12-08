"""Detecta material reservado ou padrões de credencial sem registrar os valores."""
from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
SKIP_BUILD = {".git", ".venv", "__pycache__", ".pytest_cache", ".ruff_cache", "node_modules", "dist", "test-results", "playwright-report"}
SIGNS = {
    "chave privada": re.compile(rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"),
    "token GitHub": re.compile(rb"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b"),
    "token Anthropic": re.compile(rb"\bsk-ant-[A-Za-z0-9_-]{28,}"),
    "URL de storage assinada": re.compile(rb"[?&]X-Amz-Signature=[0-9a-fA-F]{64}\b", re.I),
}
RESERVED_SUFFIXES = {".pfx", ".p12", ".pem", ".key"}


def reserved(path: Path) -> bool:
    parts = [part.lower() for part in path.parts]
    name = parts[-1]
    return (
        any(part in {"private", "secrets"} for part in parts)
        or path.suffix.lower() in RESERVED_SUFFIXES
        or (name == ".env" or name.startswith(".env.")) and name != ".env.example"
    )


def candidates(root: Path):
    git = shutil.which("git")
    if git:
        found = subprocess.run([git, "rev-parse", "--show-toplevel"], cwd=root, capture_output=True)
        if found.returncode == 0 and Path(os.fsdecode(found.stdout).strip()).resolve() == root.resolve():
            listing = subprocess.check_output(
                [git, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=root
            )
            for name in set(listing.split(b"\0")) - {b""}:
                yield Path(os.fsdecode(name))
            return
    for directory, folders, filenames in os.walk(root):
        folders[:] = [f for f in folders if f not in SKIP_BUILD and not (Path(directory) / f).is_symlink()]
        for name in filenames:
            file = Path(directory) / name
            if (root / "apps/persistence/src/generated") in file.parents:
                continue
            yield file.relative_to(root)


def inspect(root: Path, path: Path) -> str | None:
    if reserved(path):
        return "caminho reservado"
    file = root / path
    if not file.exists():
        return None
    if file.is_symlink() or not file.resolve().is_relative_to(root.resolve()):
        return "link requer revisão"
    with file.open("rb") as stream:
        # A sobreposição conserva padrões que cruzam uma fronteira de bloco.
        previous = b""
        while chunk := stream.read(256 * 1024):
            segment = previous + chunk
            for category, pattern in SIGNS.items():
                if pattern.search(segment):
                    return category
            previous = segment[-512:]
    return None


def main() -> int:
    failures = 0
    seen = 0
    for path in candidates(ROOT):
        seen += 1
        issue = inspect(ROOT, path)
        if issue:
            failures += 1
            print(f"{path.as_posix()} — {issue}", file=sys.stderr)
    print(f"Gate de segredos: {seen} caminhos, {failures} achado(s).")
    return int(failures > 0)


if __name__ == "__main__":
    sys.exit(main())
