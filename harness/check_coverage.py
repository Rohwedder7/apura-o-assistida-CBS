"""Cobertura dos testes da API, da persistência e da web, comparada com harness/coverage-baseline.json.

Roda cada suíte uma vez, com o coverage do Python ou a coleta nativa do Node. Só escreve com --atualizar. As mensagens trazem arquivo e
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

from gate import UV
from tree_id import Blocked, identify, list_files

ROOT = Path(__file__).resolve().parents[1]
BASELINE = "harness/coverage-baseline.json"
COVERAGE_RC = "harness/coverage.rc"
UPDATE = "python3 harness/check_coverage.py --atualizar"
API = "apps/api"
API_TESTS = f"{API}/tests"
# Campo da baseline e nome nas mensagens.
LABELS = {"linhas": "linhas", "branches": "branches", "funcoes": "funções"}
TOOLS = {"node": "Node", "python": "Python", "coverage": "coverage"}
# Herdadas de um processo em volta, mudariam a coleta ou fariam o Node ou o pytest pular testes.
INHERITED = re.compile(r"NODE_(OPTIONS|V8_COVERAGE|TEST_CONTEXT)|PYTEST_(ADDOPTS|PLUGINS)|(COVERAGE|CBS)_.*")
# Total, coberto, linha de detalhe e posição da contagem no detalhe.
TOTALS = (("LF", "LH", "DA", 1), ("BRF", "BRH", "BRDA", 3), ("FNF", "FNH", "FNDA", 0))
# Total, coberto e descoberto no resumo do coverage.
SUMMARY = (("num_statements", "covered_lines", "missing_lines"), ("num_branches", "covered_branches", "missing_branches"))


class Stack(NamedTuple):
    source: str
    suffixes: tuple[str, ...]
    fields: tuple[str, ...]
    script: re.Pattern | None = None
    options: tuple[str, ...] = ()
    build: bool = False


# Itens que nenhum teste executou, na ordem de Stack.fields.
Debt = tuple[int, ...]
# Por arquivo: dívida, ou None se nenhum teste o carrega.
Files = dict[str, Debt | None]
NODE = ("src", (".ts", ".tsx"), ("linhas", "branches", "funcoes"))
STACKS = {
    API: Stack("cbs", (".py",), ("linhas", "branches")),
    "apps/persistence": Stack(
        *NODE, re.compile(r"npm run build && node --test((?: test/[\w.-]+\.test\.mjs)+)", re.ASCII),
        ("--test-coverage-include=dist/**", "--test-coverage-exclude=dist/generated/**"), True),
    "apps/web": Stack(*NODE, re.compile(r"node --test (test/\*\.test\.ts)"), ("--test-coverage-include=src/**",)),
}


def find_program(name: str) -> str:
    program = shutil.which(name)
    if program is None:
        raise Blocked(f"{name} ausente")
    return program


def tool_versions(root: Path) -> dict[str, str]:
    """Versões que mudam a contagem. Do Python, só a linha 3.x: o patch não é fixado."""
    node = subprocess.run([find_program("node"), "--version"], capture_output=True, encoding="utf8")
    code = "import coverage, platform; print(platform.python_version(), coverage.__version__)"
    api = subprocess.run([find_program("uv"), *UV[1:], "python", "-c", code], cwd=root, capture_output=True, encoding="utf8")
    if node.returncode or api.returncode:
        raise Blocked("não foi possível ler as versões do Node ou do ambiente da API (uv)")
    python, coverage = api.stdout.split()
    return {"node": node.stdout.strip().removeprefix("v"), "python": ".".join(python.split(".")[:2]), "coverage": coverage}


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


def suite_commands(root: Path, stack: str, report: Path) -> list[list[str]]:
    """Build, quando houver, e testes com coleta."""
    if stack == API:
        return [[find_program("uv"), *UV[1:], "coverage", "run", f"--rcfile={COVERAGE_RC}", "-m", "pytest", "-q", API_TESTS]]
    config = STACKS[stack]
    commands = [[find_program("npm"), "run", "build"]] if config.build else []
    return [*commands, [
        find_program("node"), "--test", "--experimental-test-coverage", *config.options,
        "--test-reporter=spec", "--test-reporter-destination=stdout",
        "--test-reporter=lcov", f"--test-reporter-destination={report}", *test_files(root, stack)]]


def run_suite(root: Path, stack: str, report: Path) -> int:
    """Devolve o código do primeiro comando que falhar."""
    env = {name: value for name, value in os.environ.items() if not INHERITED.fullmatch(name)}
    folder = root / stack
    if stack == API:
        folder = root
        env |= {"COVERAGE_CORE": "ctrace", "COVERAGE_FILE": f"{report}.dados"}
    for command in suite_commands(root, stack, report):
        print(f"+ {stack}:", Path(command[0]).stem, *command[1:], flush=True)
        code = subprocess.run(command, cwd=folder, env=env).returncode
        if code:
            return code
    if stack == API:
        convert = [find_program("uv"), *UV[1:], "coverage", "json", "-q", f"--rcfile={COVERAGE_RC}", "-o", str(report)]
        if subprocess.run(convert, cwd=folder, env=env).returncode:
            raise Blocked("o coverage não gerou o relatório da API")
    return 0


def read_python_report(path: Path) -> Files:
    """Dívida por arquivo. Sem nenhuma linha executada, o arquivo está no relatório mas nunca foi carregado."""
    try:
        data = json.loads(path.read_text(encoding="utf8"))
        if data["meta"]["format"] != 3 or data["meta"]["branch_coverage"] is not True or not data["files"]:
            raise ValueError
        files, excluded = {}, 0
        sums = dict.fromkeys((field for group in SUMMARY for field in group), 0)
        for name, item in data["files"].items():
            summary, debt = item["summary"], []
            for total, covered, missing in SUMMARY:
                numbers = [summary[field] for field in (total, covered, missing)]
                if any(type(number) is not int or number < 0 for number in numbers) \
                        or numbers[0] != numbers[1] + numbers[2] or len(item[missing]) != numbers[2]:
                    raise ValueError
                debt.append(numbers[2])
            for field in sums:
                sums[field] += summary[field]
            excluded += summary["excluded_lines"]
            files[name.replace("\\", "/")] = None if summary["num_statements"] and not summary["covered_lines"] else tuple(debt)
        if any(data["totals"][field] != value for field, value in sums.items()):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise Blocked("relatório de cobertura da API ausente, ilegível ou com contagem que não fecha") from None
    if excluded:
        raise Blocked(f"relatório de cobertura da API com linha excluída da conta; confira {COVERAGE_RC}")
    return files


def read_report(path: Path) -> Files:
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
        files[name.replace("\\", "/")] = tuple(debt)
    return files


def source_files(root: Path, stack: str) -> list[str]:
    """Fontes relativos à stack: os visíveis ao Git ou, sem Git, os do disco."""
    folder, config = root / stack, STACKS[stack]
    if (root / ".git").exists():
        listed = list_files(root, "--cached", "--others", "--exclude-standard", "--", f"{stack}/{config.source}")
        names = {os.fsdecode(item)[len(stack) + 1:] for item in listed}
    else:
        names = {path.relative_to(folder).as_posix() for path in (folder / config.source).rglob("*")}
    found = sorted(name for name in names if name.endswith(config.suffixes) and not name.endswith(".d.ts")
                   and not name.startswith("src/generated/") and (folder / name).is_file())
    if not found:
        raise Blocked(f"{stack}: nenhum fonte em {config.source}")
    return found


def report_name(stack: str, name: str) -> str:
    """Caminho do fonte no relatório."""
    if stack == API:
        return f"{stack}/{name}"
    return f"dist{Path(name).with_suffix('.js').as_posix().removeprefix('src')}" if STACKS[stack].build else name


def measure(root: Path, stack: str, report: Path) -> Files:
    """Só fontes atuais contam: `.js` antigo em dist, sem `.ts`, fica de fora."""
    loaded = read_python_report(report) if stack == API else read_report(report)
    return {name: loaded.get(report_name(stack, name)) for name in source_files(root, stack)}


def render(versions: dict[str, str], stacks: dict[str, Files]) -> str:
    data = {"formato": 2, **{tool: versions[tool] for tool in TOOLS}, "stacks": {
        stack: {"descobertos": {name: dict(zip(STACKS[stack].fields, files[name])) for name in sorted(files) if files[name]},
                "nunca_carregados": sorted(name for name in files if files[name] is None)}
        for stack, files in sorted(stacks.items())}}
    # Uma linha por arquivo, para o diff da revisão.
    return re.sub(r'\{\s+("linhas": [^{}]*?)\s+\}', lambda match: "{" + " ".join(match[1].split()) + "}",
                  json.dumps(data, indent=2)) + "\n"


def read_baseline(root: Path) -> tuple[dict[str, str], dict[str, Files]]:
    try:
        text = (root / BASELINE).read_text(encoding="utf8")
        data = json.loads(text)
        versions, stacks = {tool: data[tool] for tool in TOOLS}, {}
        for stack, item in data["stacks"].items():
            stacks[stack] = {name: tuple(debt[field] for field in STACKS[stack].fields)
                             for name, debt in item["descobertos"].items()}
            stacks[stack] |= dict.fromkeys(item["nunca_carregados"])
        numbers = [number for files in stacks.values() for debt in files.values() if debt for number in debt]
        if set(stacks) != set(STACKS) or not all(re.fullmatch(r"\d+(\.\d+){1,2}", version) for version in versions.values()) \
                or any(type(number) is not int or number < 0 for number in numbers) or render(versions, stacks) != text:
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise Blocked(f"{BASELINE} ausente ou inválida; recupere pelo Git, sem editar à mão") from None
    return versions, stacks


def describe(stack: str, debt: Debt) -> str:
    return "descobertos: " + ", ".join(f"{number} {LABELS[field]}" for field, number in zip(STACKS[stack].fields, debt))


def rose(stack: str, before: Debt, after: Debt) -> bool:
    """O V8 só conta branches de função executada: no Node, com menos linhas descobertas, os outros podem subir."""
    if stack != API and after[0] < before[0]:
        return False
    return any(new > old for old, new in zip(before, after))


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
                worse.append(f"{label}: arquivo novo com itens descobertos ({describe(stack, after)})")
        elif before == after:
            continue
        elif after is None:
            worse.append(f"{label}: deixou de ser carregado pelos testes (antes, {describe(stack, before)})")
        elif before is None:
            better.append(f"{label}: passou a ser carregado ({describe(stack, after)})")
        else:
            changes = ", ".join(f"{LABELS[field]} {old_count} -> {new_count}" for field, old_count, new_count
                                in zip(STACKS[stack].fields, before, after))
            (worse if rose(stack, before, after) else better).append(f"{label}: {changes} (descobertos)")
    return worse, better


def summarize(root: Path, stack: str, old: Files, new: Files) -> str:
    loaded = [debt for debt in new.values() if debt]
    never = [name for name, debt in new.items() if debt is None]
    size = sum(len((root / stack / name).read_bytes().splitlines()) for name in never)
    fresh = sum(1 for name in new if name not in old)
    return (f"{stack}: {len(loaded)} de {len(new)} arquivos carregados; "
            f"{describe(stack, tuple(map(sum, zip(*loaded))) if loaded else (0,) * len(STACKS[stack].fields))}; "
            f"nunca carregados: {len(never)}, com {size} linhas"
            + (f"; novos sem dívida, fora da baseline: {fresh}" if fresh else ""))


def tree_identifier(root: Path) -> str | None:
    return identify(root)[0] if (root / ".git").exists() else None


def check(root: Path, update: bool, accept: bool) -> int:
    versions = tool_versions(root)
    if accept and not (root / BASELINE).exists():
        recorded, old = versions, {stack: {} for stack in STACKS}
    else:
        recorded, old = read_baseline(root)
    different = [tool for tool in TOOLS if recorded[tool] != versions[tool]]
    if different and not accept:
        found = "; ".join(f"{TOOLS[tool]} {versions[tool]} instalado e {recorded[tool]} na baseline" for tool in different)
        raise Blocked(f"{found}: a contagem não é comparável. Use a versão da baseline; trocá-la exige decisão do "
                      "usuário (harness/README.md)")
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
    worse = [f"Piorou: {TOOLS[tool]} da baseline {recorded[tool]} -> {versions[tool]}, contagens não comparáveis"
             for tool in different]
    worse += [f"Piorou: {message}" for messages, _ in results for message in messages]
    better = [f"Melhorou: {message}" for _, messages in results for message in messages]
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
        text = render(versions, new)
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
                        help="com --atualizar, aceita dívida maior ou outra versão das ferramentas; só com decisão do usuário")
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
