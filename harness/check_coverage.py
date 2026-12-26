"""Cobertura dos testes da web e da persistência, comparada com harness/coverage-baseline.json.

Roda cada suíte uma vez, com a coleta nativa do Node. Só escreve com --atualizar. As mensagens trazem arquivo e
números, nunca trecho de código.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from typing import NamedTuple

from tree_id import Blocked, identify, list_files

ROOT = Path(__file__).resolve().parents[1]
BASELINE = "harness/coverage-baseline.json"
UPDATE = "python3 harness/check_coverage.py --atualizar"
FIELDS = ("linhas", "branches", "funcoes")
# Herdadas de um processo em volta, mudariam a coleta ou fariam o Node pular os testes.
NODE_CONTEXT = {"NODE_OPTIONS", "NODE_V8_COVERAGE", "NODE_TEST_CONTEXT"}
# Total, coberto, linha de detalhe e posição da contagem no detalhe.
TOTALS = (("LF", "LH", "DA", 1), ("BRF", "BRH", "BRDA", 3), ("FNF", "FNH", "FNDA", 0))


class Debt(NamedTuple):
    """Itens que nenhum teste executou."""
    lines: int
    branches: int
    functions: int


class Stack(NamedTuple):
    script: re.Pattern
    measured: str
    options: tuple[str, ...]
    build: bool


# Por arquivo: dívida, ou None se nenhum teste o carrega.
Files = dict[str, Debt | None]
STACKS = {
    "apps/persistence": Stack(
        re.compile(r"npm run build && node --test((?: test/[\w.-]+\.test\.mjs)+)", re.ASCII), "dist",
        ("--test-coverage-include=dist/**", "--test-coverage-exclude=dist/generated/**"), True),
    "apps/web": Stack(re.compile(r"node --test (test/\*\.test\.ts)"), "src", ("--test-coverage-include=src/**",), False),
}


def find_program(name: str) -> str:
    program = shutil.which(name)
    if program is None:
        raise Blocked(f"{name} ausente")
    return program


def node_version() -> str:
    result = subprocess.run([find_program("node"), "--version"], capture_output=True, encoding="utf8")
    if result.returncode:
        raise Blocked("node --version falhou")
    return result.stdout.strip().removeprefix("v")


def test_files(root: Path, stack: str) -> list[str]:
    """Arquivos de scripts.test. Outro formato bloqueia, para nenhum teste ficar fora da medição sem aviso."""
    folder = root / stack
    try:
        scripts = json.loads((folder / "package.json").read_text(encoding="utf8"))["scripts"]
        match = STACKS[stack].script.fullmatch(scripts["test"])
        if not match or {"pretest", "posttest"} & set(scripts):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError):
        raise Blocked(f"{stack}/package.json: scripts.test ilegível ou fora do formato aceito") from None
    files = []
    for pattern in match[1].split():
        found = sorted(path.relative_to(folder).as_posix() for path in folder.glob(pattern))
        if not found:
            raise Blocked(f"{stack}: nenhum arquivo para {pattern}")
        files += found
    return files


def run_suite(root: Path, stack: str, report: Path) -> int:
    """Build, quando houver, e testes com coleta. Devolve o código do primeiro comando que falhar."""
    config = STACKS[stack]
    commands = [[find_program("npm"), "run", "build"]] if config.build else []
    commands.append([
        find_program("node"), "--test", "--experimental-test-coverage", *config.options,
        "--test-reporter=spec", "--test-reporter-destination=stdout",
        "--test-reporter=lcov", f"--test-reporter-destination={report}", *test_files(root, stack)])
    env = {name: value for name, value in os.environ.items() if name not in NODE_CONTEXT}
    for command in commands:
        print(f"+ {stack}:", Path(command[0]).stem, *command[1:], flush=True)
        code = subprocess.run(command, cwd=root / stack, env=env).returncode
        if code:
            return code
    return 0


def read_report(path: Path) -> dict[str, Debt]:
    """Dívida por arquivo medido. Totais e detalhes precisam fechar; senão, o relatório não serve."""
    try:
        text = path.read_text(encoding="utf8")
    except (OSError, UnicodeDecodeError):
        raise Blocked("relatório de cobertura ausente ou ilegível") from None
    *records, rest = text.removeprefix("TN:\n").split("end_of_record\n")
    if not records or rest:
        raise Blocked("relatório de cobertura vazio ou truncado")
    files = {}
    for record in records:
        fields: dict[str, list[str]] = {}
        for line in record.split("\n"):
            key, _, value = line.partition(":")
            fields.setdefault(key, []).append(value)
        try:
            [name], debt = fields["SF"], []
            for total, covered, detail, position in TOTALS:
                [found], [hit] = fields[total], fields[covered]
                counts = [value.split(",")[position] for value in fields.get(detail, [])]
                debt.append(int(found) - int(hit))
                if len(counts) != int(found) or counts.count("0") != debt[-1]:
                    raise ValueError
            if name in files:
                raise ValueError
        except (KeyError, ValueError, IndexError):
            raise Blocked("relatório de cobertura com contagem que não fecha: truncado, ou código com comentário "
                          "`node:coverage`, que não é aceito") from None
        files[name.replace("\\", "/")] = Debt(*debt)
    return files


def source_files(root: Path, stack: str) -> list[str]:
    """Fontes em src, relativos à stack: os visíveis ao Git ou, sem Git, os do disco."""
    folder = root / stack
    if (root / ".git").exists():
        listed = list_files(root, "--cached", "--others", "--exclude-standard", "--", f"{stack}/src")
        names = {os.fsdecode(item)[len(stack) + 1:] for item in listed}
    else:
        names = {path.relative_to(folder).as_posix() for path in (folder / "src").rglob("*")}
    found = sorted(name for name in names if name.endswith((".ts", ".tsx")) and not name.endswith(".d.ts")
                   and not name.startswith("src/generated/") and (folder / name).is_file())
    if not found:
        raise Blocked(f"{stack}: nenhum fonte em src")
    return found


def measure(root: Path, stack: str, report: Path) -> Files:
    """Só fontes atuais contam: `.js` antigo em dist, sem `.ts`, fica de fora."""
    loaded, measured = read_report(report), STACKS[stack].measured
    if measured == "src":
        return {name: loaded.get(name) for name in source_files(root, stack)}
    return {name: loaded.get(f"{measured}{Path(name).with_suffix('.js').as_posix().removeprefix('src')}")
            for name in source_files(root, stack)}


def render(version: str, stacks: dict[str, Files]) -> str:
    data = {"formato": 1, "node": version, "stacks": {
        stack: {"descobertos": {name: dict(zip(FIELDS, files[name])) for name in sorted(files) if files[name]},
                "nunca_carregados": sorted(name for name in files if files[name] is None)}
        for stack, files in sorted(stacks.items())}}
    # Uma linha por arquivo, para o diff da revisão.
    return re.sub(r'\{\s+("linhas": \d+,)\s+("branches": \d+,)\s+("funcoes": \d+)\s+\}', r"{\1 \2 \3}",
                  json.dumps(data, indent=2)) + "\n"


def read_baseline(root: Path) -> tuple[str, dict[str, Files]]:
    try:
        text = (root / BASELINE).read_text(encoding="utf8")
        data = json.loads(text)
        version, stacks = data["node"], {}
        for stack, item in data["stacks"].items():
            stacks[stack] = {name: Debt(*(debt[field] for field in FIELDS)) for name, debt in item["descobertos"].items()}
            stacks[stack] |= dict.fromkeys(item["nunca_carregados"])
        numbers = [number for files in stacks.values() for debt in files.values() if debt for number in debt]
        if set(stacks) != set(STACKS) or not re.fullmatch(r"\d+\.\d+\.\d+", version) \
                or any(type(number) is not int or number < 0 for number in numbers) or render(version, stacks) != text:
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise Blocked(f"{BASELINE} ausente ou inválida; recupere pelo Git, sem editar à mão") from None
    return version, stacks


def describe(debt: Debt) -> str:
    return f"descobertos: {debt.lines} linhas, {debt.branches} branches, {debt.functions} funções"


def compare(stack: str, old: Files, new: Files) -> tuple[list[str], list[str]]:
    """O que piorou e o que só pede atualização da baseline."""
    worse, better = [], []
    for name in sorted(old.keys() | new.keys()):
        before, after = old.get(name), new.get(name)
        label = f"{stack}/{name if name.isprintable() else ascii(name)}"
        if name not in new:
            better.append(f"{label}: saiu do projeto")
        elif name not in old:
            if after is None:
                worse.append(f"{label}: arquivo novo que nenhum teste carrega")
            elif any(after):
                worse.append(f"{label}: arquivo novo com itens descobertos ({describe(after)})")
        elif before == after:
            continue
        elif after is None:
            worse.append(f"{label}: deixou de ser carregado pelos testes (antes, {describe(before)})")
        elif before is None:
            better.append(f"{label}: passou a ser carregado ({describe(after)})")
        else:
            # O V8 só conta branches de função executada: com menos linhas descobertas, os outros podem subir.
            rose = after.lines > before.lines or after.lines == before.lines and (
                after.branches > before.branches or after.functions > before.functions)
            (worse if rose else better).append(
                f"{label}: linhas {before.lines} -> {after.lines}, branches {before.branches} -> {after.branches}, "
                f"funções {before.functions} -> {after.functions} (descobertos)")
    return worse, better


def summarize(root: Path, stack: str, old: Files, new: Files) -> str:
    loaded = [debt for debt in new.values() if debt]
    never = [name for name, debt in new.items() if debt is None]
    size = sum(len((root / stack / name).read_bytes().splitlines()) for name in never)
    fresh = sum(1 for name in new if name not in old)
    return (f"{stack}: {len(loaded)} de {len(new)} arquivos carregados; "
            f"{describe(Debt(*map(sum, zip(*loaded))) if loaded else Debt(0, 0, 0))}; "
            f"nunca carregados: {len(never)}, com {size} linhas"
            + (f"; novos sem dívida, fora da baseline: {fresh}" if fresh else ""))


def tree_identifier(root: Path) -> str | None:
    return identify(root)[0] if (root / ".git").exists() else None


def check(root: Path, update: bool, accept: bool) -> int:
    version = node_version()
    if accept and not (root / BASELINE).exists():
        recorded, old = version, {stack: {} for stack in STACKS}
    else:
        recorded, old = read_baseline(root)
    if recorded != version and not accept:
        raise Blocked(f"Node {version} instalado e {recorded} na baseline: a contagem não é comparável. Use a versão "
                      "da baseline; trocá-la exige decisão do usuário (harness/README.md)")
    identifier, new = tree_identifier(root), {}
    with TemporaryDirectory(prefix="cbs-cobertura-") as folder:
        for number, stack in enumerate(STACKS):
            report = Path(folder, f"{number}.info")
            code = run_suite(root, stack, report)
            if code:
                print(f"Cobertura: {stack} saiu com {code}; não comparada nem atualizada.", file=sys.stderr)
                return code
            new[stack] = measure(root, stack, report)

    results = [compare(stack, old[stack], new[stack]) for stack in STACKS]
    worse = [f"Piorou: {message}" for messages, _ in results for message in messages]
    better = [f"Melhorou: {message}" for _, messages in results for message in messages]
    if recorded != version:
        worse.insert(0, f"Piorou: Node da baseline {recorded} -> {version}, contagens não comparáveis")
    changed = tree_identifier(root) != identifier
    refused = changed or bool(worse) and not accept or bool(better) and not update
    print(*worse, *better, sep="\n", end="\n" if worse or better else "", file=sys.stderr if refused else sys.stdout)
    if changed:
        print("Cobertura: o conteúdo do repositório mudou durante a execução; rode de novo.", file=sys.stderr)
    if refused:
        if better and not update:
            print(f"Cobertura: registre a melhora com `{UPDATE}`.", file=sys.stderr)
        if update:
            print("Cobertura: baseline não atualizada.", file=sys.stderr)
        return 1
    if update:
        text = render(version, new)
        same = (root / BASELINE).exists() and (root / BASELINE).read_text(encoding="utf8") == text
        if not same:
            (root / BASELINE).write_text(text, encoding="utf8", newline="\n")
        print("Cobertura: baseline já está atual." if same else f"Cobertura: {BASELINE} atualizada.")
    print(*(summarize(root, stack, new[stack] if update else old[stack], new[stack]) for stack in STACKS), sep="\n")
    if identifier is None:
        print("Mudança durante a execução: não conferido: pasta sem Git.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--atualizar", action="store_true", help="registra só redução de dívida na baseline")
    parser.add_argument("--aceitar-piora", action="store_true",
                        help="com --atualizar, aceita dívida maior ou outro Node; só com decisão do usuário")
    args = parser.parse_args()
    if args.aceitar_piora and not args.atualizar:
        parser.error("--aceitar-piora exige --atualizar")
    try:
        return check(ROOT, args.atualizar, args.aceitar_piora)
    except Blocked as error:
        print(f"Bloqueio técnico: {error}", file=sys.stderr)
        return 2
    except ValueError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
