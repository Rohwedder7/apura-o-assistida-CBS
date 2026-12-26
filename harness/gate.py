"""Gates de desenvolvimento. Executar da raiz ou por caminho absoluto."""
import argparse
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PYTHON = sys.executable
UV = ["uv", "run", "--locked", "--project", "apps/api"]
QUALITY = [
    [PYTHON, "harness/verify.py"],
    [PYTHON, "harness/test_verify.py"],
    [PYTHON, "harness/test_check_docs.py"],
    [PYTHON, "harness/test_check_acceptance.py"],
    [PYTHON, "harness/test_check_skills.py"],
    [PYTHON, "harness/test_check_design.py"],
    [PYTHON, "harness/test_check_state.py"],
    [PYTHON, "harness/test_backup_restauracao.py"],
    # Em `qualidade` de propósito: confere que `seguranca` não perdeu etapas (e vice-versa).
    [PYTHON, "harness/test_gate.py"],
    ["node", "--test", "harness/test_policy.mjs"],
    ["node", "--test", "harness/test_hooks.mjs"],
    ["node", "--test", "harness/test_claude_hooks.mjs"],
    [*UV, "ruff", "check", "apps/api"],
    [*UV, "pytest", "-q", "apps/api/tests"],
    ["npm", "run", "check:persistence"],
    [PYTHON, "harness/test_check_boundaries.py"],
    [PYTHON, "harness/check_boundaries.py"],
    ["node", "--test", "harness/test_check_boundaries.mjs"],
    ["node", "harness/check_boundaries.mjs"],
    ["npm", "run", "build", "-w", "@cbs/persistence"],
    [PYTHON, "harness/test_check_coverage.py"],
    # Roda as suítes da persistência (rotas com Prisma stub) e da web e compara a cobertura com a baseline.
    # Os testes com PostgreSQL real ficam em `test:db`.
    [PYTHON, "harness/check_coverage.py"],
    ["npm", "run", "build:web"],
]
SECURITY = [
    [PYTHON, "harness/test_security.py"],
    [PYTHON, "harness/scan_secrets.py"],
    [PYTHON, "harness/test_check_threat_model.py"],
    [PYTHON, "harness/check_threat_model.py"],
    [*UV, "ruff", "check", "--select", "S", "apps/api/cbs"],
    # Testes de API dos controles obrigatórios; os da persistência e da web ficam em `qualidade`.
    [PYTHON, "harness/check_threat_model.py", "--run-tests"],
    ["uv", "audit", "--locked", "--project", "apps/api"],
    ["npm", "audit", "--audit-level=high"],
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gate", choices=["qualidade", "seguranca"])
    gate = parser.parse_args().gate
    for command in QUALITY if gate == "qualidade" else SECURITY:
        executable = shutil.which(command[0])
        if executable is None:
            print(f"Dependência ausente: {command[0]}", file=sys.stderr)
            return 2
        print("+", *command, flush=True)
        result = subprocess.run([executable, *command[1:]], cwd=ROOT)
        if result.returncode:
            return result.returncode
    print(f"Gate {gate} aprovado.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
