"""Valida o bloco `estado-atual` do STATE.md e a ordem das SPECs. As mensagens não repetem texto livre."""
from __future__ import annotations

import argparse
from datetime import date
from graphlib import CycleError, TopologicalSorter
import json
from pathlib import Path, PurePosixPath
import re
import sys

from scan_secrets import reserved
from tree_id import Blocked, identify

ROOT = Path(__file__).resolve().parents[1]
STATE = "docs/memory/STATE.md"
START, END = "<!-- estado-atual:inicio -->", "<!-- estado-atual:fim -->"
TASK_ID = re.compile(r"[A-Z][0-9]{1,2}(?:\.[0-9]{1,2}[A-Z]?)?")
SPEC_ID = r"0[0-7][A-Z]?"
FIELDS = {"id", "spec", "estado", "depende_de", "escopo", "autorizacao", "evidencia", "bloqueio", "proxima_acao",
          "pre_requisitos", "referencia"}
STATES = {"pendente", "em_execucao", "bloqueada", "concluida"}
ORDER_HEADER = "## Ordem de implementação"
ORDER_ROW = re.compile(rf"\| \[({SPEC_ID}) · [^\]]+\]\(([^)]+)\) \| (Início|{SPEC_ID}(?:, {SPEC_ID})*) \|.*")
# SPECs com arquivo e sem linha na tabela. Lista fechada: retire daqui ao incluir a linha (C01).
MISSING_ROWS = {"05H", "05I"}
# Concluídas antes do identificador de conteúdo. Lista fechada: não acrescente.
SEM_IDENTIFICADOR = {"H1.1", "H1.2A", "H1.3", "H1.2B", "H1.4A"}
# Registro de encerramento: cada item precisa de texto na mesma linha do rótulo.
RECORD_ITEMS = {
    "Resultados": re.compile(r"^- Resultados\b[^:\n]*:.*\w", re.MULTILINE),
    "Limites": re.compile(r"^- Limites:.*\w", re.MULTILINE),
    "Próxima ação": re.compile(r"^- Próxima ação:(?!\s*Próximo teste:).*\w", re.MULTILINE),
    "Próximo teste": re.compile(r"Próximo teste:.*\w"),
}
MAX_LINES, MAX_CHARS = 20, 4000


def fail(message: str):
    raise ValueError(f"Estado: {message}")


def filled(value) -> bool:
    return isinstance(value, str) and bool(value.strip())


def record(value, *keys: str) -> bool:
    return isinstance(value, dict) and set(value) == set(keys)


def check_cycle(graph: dict, where: str) -> None:
    try:
        TopologicalSorter(graph).prepare()
    except CycleError as error:
        fail(f"ciclo {where}: {' -> '.join(error.args[1])}")


def read_order(specs: Path) -> dict[str, list[str]]:
    """Tabela canônica: SPEC -> dependências diretas."""
    files = {path.name.split("-")[1]: path.name for path in specs.glob("SPEC-*.md")}
    section = (specs / "SPEC.md").read_text(encoding="utf8").partition(f"\n{ORDER_HEADER}\n")[2].split("\n## ", 1)[0]
    rows = [line for line in section.splitlines() if line.startswith("|")][2:]
    if not rows:
        fail("tabela de ordem ausente ou vazia em SPEC.md")
    order: dict[str, list[str]] = {}
    for number, line in enumerate(rows, 1):
        match = ORDER_ROW.fullmatch(line)
        if not match:
            fail(f"linha {number} da tabela de ordem fora do formato")
        spec, link, needs = match.groups()
        if spec in order:
            fail(f"SPEC {spec} repetida na tabela de ordem")
        if files.get(spec) != link:
            fail(f"SPEC {spec} sem arquivo correspondente")
        order[spec] = [] if needs == "Início" else needs.split(", ")
    for spec, needs in order.items():
        absent = [need for need in needs if need not in files]
        if absent:
            fail(f"SPEC {spec}: depende de SPEC sem arquivo: {', '.join(absent)}")
    outside = set(files) - set(order)
    if outside - MISSING_ROWS:
        fail(f"SPEC fora da tabela: {', '.join(sorted(outside - MISSING_ROWS))}")
    if MISSING_ROWS - outside:
        fail(f"retire de MISSING_ROWS em check_state.py: {', '.join(sorted(MISSING_ROWS - outside))}")
    check_cycle(order, "na tabela de ordem")
    return order


def unique_keys(pairs):
    if len({key for key, _ in pairs}) != len(pairs):
        fail("chave repetida no JSON do bloco")
    return dict(pairs)


def read_block(text: str) -> tuple[list, list[tuple[str, str]]]:
    """Tarefas do bloco e seções `## ` do restante do arquivo, como título e texto."""
    if text.count(START) != 1 or text.count(END) != 1 or text.index(START) > text.index(END):
        fail("o arquivo precisa de exatamente um bloco estado-atual")
    before, rest = text.split(START)
    inside, after = rest.split(END)
    match = re.fullmatch(r"\s*```json\n(.*)\n```\s*", inside, re.DOTALL)
    if not match or "```" in match[1]:
        fail("o bloco precisa conter só uma cerca json")
    try:
        data = json.loads(match[1], object_pairs_hook=unique_keys)
    except json.JSONDecodeError as error:
        raise ValueError(f"Estado: JSON inválido na linha {error.lineno} do bloco") from None
    if not record(data, "formato", "tarefas") or type(data["formato"]) is not int or data["formato"] != 1 \
            or not isinstance(data["tarefas"], list):
        fail("o bloco precisa de formato 1 e da lista tarefas")
    history = re.sub(r"<!--.*?(?:-->|\Z)", "", before + after, flags=re.DOTALL)
    parts = [part.partition("\n") for part in re.split(r"^## ", history, flags=re.MULTILINE)[1:]]
    return data["tarefas"], [(title.strip(), body.strip()) for title, _, body in parts]


def valid_evidence(value, titles: list[str], optional_identifier: bool) -> bool:
    if not (record(value, "data", "secao", "identificador") or optional_identifier and record(value, "data", "secao")) \
            or not all(map(filled, value.values())) \
            or not re.fullmatch(r"[0-9a-f]{64}", value.get("identificador", "0" * 64)):
        return False
    try:
        date.fromisoformat(value["data"])
    except ValueError:
        return False
    return bool(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value["data"])) and titles.count(value["secao"]) == 1


def valid_path(value) -> bool:
    if not filled(value) or re.search(r"[\\:]", value) or value.startswith(("/", "~")):
        return False
    path = PurePosixPath(value)
    return bool(path.parts) and ".." not in path.parts and not reserved(path) and str(path).lower() != STATE.lower()


def valid_reference(value) -> bool:
    return (record(value, "branch", "head", "arquivos") and filled(value["branch"]) and filled(value["head"])
            and bool(re.fullmatch(r"[0-9a-f]{7,40}", value["head"]))
            and isinstance(value["arquivos"], list) and all(map(valid_path, value["arquivos"])))


def check_fields(task: dict, titles: list[str], files: set[str]) -> None:
    """Forma de cada campo e o que o estado da própria tarefa exige."""
    state, block = task["estado"], task["bloqueio"]
    known = isinstance(state, str) and state in STATES
    started = known and state in {"em_execucao", "concluida"}
    needs, ready = task["depende_de"], task["pre_requisitos"]
    checks = {
        "estado": known,
        "spec": task["spec"] is None or isinstance(task["spec"], str) and task["spec"] in files,
        "depende_de": isinstance(needs, list) and all(isinstance(need, str) and TASK_ID.fullmatch(need) for need in needs),
        "escopo": filled(task["escopo"]),
        "autorizacao": filled(task["autorizacao"]) or task["autorizacao"] is None and not started,
        "evidencia": valid_evidence(task["evidencia"], titles, state != "concluida" or task["id"] in SEM_IDENTIFICADOR)
        or task["evidencia"] is None and state != "concluida",
        "bloqueio": (record(block, "tipo", "motivo") and block["tipo"] in ("externo", "interno") and filled(block["motivo"]))
        if state == "bloqueada" else block is None,
        "proxima_acao": filled(task["proxima_acao"]) or task["proxima_acao"] is None and state == "concluida",
        "pre_requisitos": isinstance(ready, dict) and all(
            spec in files and isinstance(title, str) and titles.count(title) == 1 for spec, title in ready.items()),
        "referencia": valid_reference(task["referencia"]) and (state != "concluida" or bool(task["referencia"]["arquivos"]))
        or task["referencia"] is None and state != "concluida",
    }
    wrong = [field for field, valid in checks.items() if not valid]
    if wrong:
        fail(f"{task['id']}: campo inválido ou incompatível com o estado: {', '.join(wrong)}")


def check_record(name: str, body: str) -> None:
    """A seção citada por uma tarefa concluída traz os itens da retomada e não é um log."""
    wrong = [item for item, pattern in RECORD_ITEMS.items() if not pattern.search(body)]
    if "```" in body or "~~~" in body:
        wrong.append("cerca de código")
    if sum(bool(line.strip()) for line in body.splitlines()) > MAX_LINES:
        wrong.append(f"mais de {MAX_LINES} linhas")
    if len(body) > MAX_CHARS:
        wrong.append(f"mais de {MAX_CHARS} caracteres")
    if wrong:
        fail(f"{name}: registro de encerramento incompleto ou longo demais: {', '.join(wrong)}")


def check_dependencies(tasks: dict[str, dict], order: dict[str, list[str]]) -> None:
    for name, task in tasks.items():
        absent = [need for need in task["depende_de"] if need not in tasks]
        if absent:
            fail(f"{name}: depende de tarefa fora do bloco: {', '.join(absent)}")
    check_cycle({name: task["depende_de"] for name, task in tasks.items()}, "entre tarefas")
    open_specs = {task["spec"] for task in tasks.values() if task["estado"] != "concluida"}
    for name, task in tasks.items():
        if task["estado"] not in {"em_execucao", "concluida"}:
            continue
        unfinished = [need for need in task["depende_de"] if tasks[need]["estado"] != "concluida"]
        if unfinished:
            fail(f"{name}: dependência não concluída: {', '.join(unfinished)}")
        if task["estado"] == "concluida" or task["spec"] is None:
            continue
        if task["spec"] not in order:
            fail(f"{name}: SPEC {task['spec']} sem linha na tabela de ordem")
        missing = [spec for spec in order[task["spec"]] if spec not in task["pre_requisitos"] or spec in open_specs]
        if missing:
            fail(f"{name}: pré-requisito sem evidência ou com tarefa aberta: {', '.join(missing)}")


def check_content(root: Path, tasks: dict[str, dict], running: list[str]) -> str:
    """Sem tarefa em execução, o conteúdo precisa ser o de alguma evidência registrada."""
    if running:
        return f"Identificador não conferido: {running[0]} em execução."
    if not (root / ".git").exists():
        return "Identificador não conferido: pasta sem Git."
    closed = {task["evidencia"]["identificador"]: name for name, task in tasks.items()
              if task["estado"] == "concluida" and "identificador" in task["evidencia"]}
    if not closed:
        fail("nenhuma tarefa concluída tem identificador e não há tarefa em execução.")
    current, _ = identify(root)
    if current not in closed:
        fail(f"o conteúdo mudou depois da evidência e não há tarefa em execução. Identificador atual: {current}. "
             "Registre a tarefa, com autorização do usuário, ou desfaça a mudança (harness/README.md).")
    return f"Identificador conferido com a evidência de {closed[current]}."


def verify(root: Path = ROOT) -> None:
    order = read_order(root / "docs/specs")
    items, sections = read_block((root / STATE).read_text(encoding="utf8"))
    titles = [title for title, _ in sections]
    tasks: dict[str, dict] = {}
    for number, task in enumerate(items, 1):
        if not record(task, *FIELDS):
            fail(f"tarefa {number} com campos diferentes do formato")
        name = task["id"]
        if not isinstance(name, str) or not TASK_ID.fullmatch(name):
            fail(f"tarefa {number} com id inválido")
        if name in tasks:
            fail(f"tarefa {name} repetida")
        check_fields(task, titles, set(order) | MISSING_ROWS)
        if task["estado"] == "concluida":
            check_record(name, dict(sections)[task["evidencia"]["secao"]])
        tasks[name] = task
    running = [name for name, task in tasks.items() if task["estado"] == "em_execucao"]
    if len(running) > 1:
        fail(f"mais de uma tarefa em execução: {', '.join(running)}")
    check_dependencies(tasks, order)
    content = check_content(root, tasks, running)
    current = f"{running[0]} em execução" if running else "nenhuma tarefa em execução"
    print(f"Estado atual: {current}. Dívida para C01: {', '.join(sorted(MISSING_ROWS))}.")
    print(content)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--identificador", action="store_true", help="só imprime o identificador atual; não grava")
    try:
        if parser.parse_args().identificador:
            current, new = identify(ROOT)
            print(current)
            print(f"Arquivos novos não rastreados que contam: {len(new)}")
            print(*(name if name.isprintable() else ascii(name) for name in new), sep="\n", end="\n" if new else "")
        else:
            verify()
    except Blocked as error:
        print(f"Bloqueio técnico: {error}", file=sys.stderr)
        return 2
    except ValueError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
