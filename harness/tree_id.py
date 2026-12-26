"""Identificador do conteúdo do repositório, igual antes e depois do commit. Só lê; não cobre o STATE.md."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess

from scan_secrets import reserved

STATE = b"docs/memory/STATE.md"
# Variáveis de um hook ou comando Git em volta apontariam para outro repositório ou índice.
GIT_CONTEXT = {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"}
INDEX_KINDS = {b"120000": b"l", b"100755": b"x"}


class Blocked(Exception):
    """Não foi possível verificar; não é reprovação."""


def list_files(root: Path, *options: str) -> list[bytes]:
    git = shutil.which("git")
    if git is None:
        raise Blocked("git ausente")
    env = {name: value for name, value in os.environ.items() if name not in GIT_CONTEXT}
    result = subprocess.run([git, "ls-files", "-z", *options], cwd=root, env=env, capture_output=True)
    if result.returncode:
        raise Blocked("git ls-files falhou")
    return [item for item in result.stdout.split(b"\0") if item]


def read_entry(path: Path, index_mode: bytes) -> tuple[bytes, bytes] | None:
    """Tipo e conteúdo; None se o arquivo foi apagado do disco."""
    try:
        mode = path.lstat().st_mode
        if stat.S_ISLNK(mode):
            return b"l", os.fsencode(os.readlink(path))
        if stat.S_ISDIR(mode):
            raise Blocked("entrada do Git é diretório, como submódulo ou repositório interno")
        content = path.read_bytes()
    except (FileNotFoundError, NotADirectoryError):
        return None
    except OSError:
        raise Blocked("arquivo do repositório ilegível") from None
    if os.name == "nt":
        kind = INDEX_KINDS.get(index_mode, b"f")
    else:
        kind = b"x" if mode & stat.S_IXUSR else b"f"
    return kind, content if b"\0" in content else content.replace(b"\r\n", b"\n")


def identify(root: Path) -> tuple[str, list[str]]:
    """SHA-256 do conteúdo visível ao Git e os arquivos novos, ainda não rastreados, que contam."""
    modes = {}
    for item in list_files(root, "--cached", "--stage"):
        details, _, name = item.partition(b"\t")
        modes[name] = details.split(b" ")[0]
    new = set(list_files(root, "--others", "--exclude-standard")) - {STATE}
    names = sorted((set(modes) | new) - {STATE})
    if any(reserved(Path(os.fsdecode(name))) for name in names):
        raise ValueError("Estado: caminho reservado visível ao Git; identificador não calculado.")
    total = hashlib.sha256()
    for name in names:
        entry = read_entry(root / os.fsdecode(name), modes.get(name, b""))
        if entry:
            kind, content = entry
            # O nome não contém byte nulo; tipo e hash têm tamanho fixo.
            total.update(name + b"\0" + kind + hashlib.sha256(content).digest())
    return total.hexdigest(), sorted(map(os.fsdecode, new))
