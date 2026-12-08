"""Valida o registro declarativo dos testes de aceite (AT) contra a matriz da referência.

O registro fica em docs/specs/referencias/aceite-registro.json. Enquanto todos os ATs estiverem
pendentes, o resultado é informativo. Um AT marcado como implementado ou validado exige ao menos
um arquivo de teste existente no repositório, com nome de teste reconhecido e que cite o ID do AT.
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / "docs/specs/referencias/aceite-registro.json"
EXPECTED_COUNT = 21
STATUSES = ("pendente", "implementado", "validado")
EVIDENCE_REQUIRED = {"implementado", "validado"}
ROW = re.compile(r"^\|\s*(AT-\d{2})\s+([^|]+?)\s*\|\s*([^|]+?)\s*\|", re.MULTILINE)
TEST_FILE = re.compile(r"(?:^test_.+\.(?:py|mjs|js|ts)|.+_test\.py|.+\.(?:test|spec)\.(?:ts|tsx|js|mjs))$")


def source_inventory(source: Path) -> list[dict]:
    rows = []
    for identifier, title, requirements in ROW.findall(source.read_text(encoding="utf8")):
        rows.append({
            "id": identifier,
            "titulo": title.strip(),
            "rf": [item.strip() for item in requirements.split(",")],
        })
    return rows


def _test_paths(entry: dict) -> list[str]:
    value = entry.get("teste")
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value.strip() else []
    if isinstance(value, list) and all(isinstance(item, str) and item.strip() for item in value):
        return value
    raise ValueError(f"{entry['id']} com campo teste inválido: use null, caminho ou lista de caminhos")


def _check_test(root: Path, identifier: str, relative: str) -> None:
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError(f"{identifier} aponta para teste fora do repositório: {relative}")
    if not path.is_file():
        raise ValueError(f"{identifier} aponta para teste inexistente: {relative}")
    if not TEST_FILE.match(path.name):
        raise ValueError(f"{identifier} aponta para arquivo que não é teste: {relative}")
    if identifier not in path.read_text(encoding="utf8"):
        raise ValueError(f"{identifier}: o teste {relative} não cita {identifier}")


def verify(root: Path = ROOT, registry_path: Path = REGISTRY, expected_count: int = EXPECTED_COUNT) -> dict[str, int]:
    registry = json.loads(registry_path.read_text(encoding="utf8"))
    if registry.get("version") != 1:
        raise ValueError("Versão do registro de aceite inválida")
    expected = source_inventory(root / registry["source"])
    if len(expected) != expected_count:
        raise ValueError(f"Matriz de aceite com {len(expected)} ATs; esperados {expected_count}")
    entries = registry["tests"]
    if [entry.get("id") for entry in entries] != [row["id"] for row in expected]:
        raise ValueError(
            "Inventário AT divergente da matriz: "
            f"registro={[entry.get('id') for entry in entries]} matriz={[row['id'] for row in expected]}"
        )
    summary = dict.fromkeys(STATUSES, 0)
    for entry, row in zip(entries, expected):
        identifier = row["id"]
        if entry.get("titulo") != row["titulo"] or entry.get("rf") != row["rf"]:
            raise ValueError(f"{identifier} diverge da matriz em título ou RF")
        status = entry.get("status")
        if status not in STATUSES:
            raise ValueError(f"{identifier} com status inválido: {status!r}")
        paths = _test_paths(entry)
        if status in EVIDENCE_REQUIRED and not paths:
            raise ValueError(f"{identifier} marcado como {status} sem arquivo de teste")
        for relative in paths:
            _check_test(root, identifier, relative)
        summary[status] += 1
    mode = "informativo: nenhum AT implementado" if summary["pendente"] == len(entries) else "com evidência verificada"
    print(
        f"Registro de aceite ({mode}): {len(entries)} ATs · "
        + ", ".join(f"{count} {status}" for status, count in summary.items())
        + "."
    )
    return summary


if __name__ == "__main__":
    try:
        verify()
    except ValueError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
