"""Regressões do bloco `estado-atual` do STATE.md e da tabela de ordem das SPECs."""
import contextlib
import io
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import check_state
import tree_id
import verify

ROOT = Path(__file__).resolve().parents[1]
START, END = "<!-- estado-atual:inicio -->", "<!-- estado-atual:fim -->"
MARK = "valor-sintetico-7731"
SECTION = "Entrega sintética (2026-12-25)"
RECORD = ("- Entrega: módulo sintético.", "- Resultados desta execução: 3 testes aprovados.", "- Limites: só leitura.",
          "- Próxima ação: uma. Próximo teste: outro.")
OLD = "## Outra entrega (2026-12-24)\n\n- Próxima ação: outra.\n"
TABLE = {"00": "Início", "01A": "00", "01B": "01A", "02A": "01A, 01B"}


def history(*lines):
    return f"## {SECTION}\n\n" + "\n".join(lines) + f"\n\n{OLD}"


HISTORY = history(*RECORD)
REFERENCE = {"branch": "feat/x", "head": "7239265", "arquivos": ["harness/verify.py"]}


def evidence(identifier=None):
    return {"data": "2026-12-25", "secao": SECTION, **({"identificador": identifier} if identifier else {})}


def task(identifier="H1.1", estado="pendente", **changes):
    return {
        "id": identifier, "spec": None, "estado": estado, "depende_de": [], "escopo": "Escopo sintético.",
        "autorizacao": None if estado == "pendente" else "decisão sintética",
        "evidencia": evidence("0" * 64) if estado == "concluida" else None,
        "bloqueio": {"tipo": "externo", "motivo": "espera sintética"} if estado == "bloqueada" else None,
        "proxima_acao": None if estado == "concluida" else "seguir", "pre_requisitos": {},
        "referencia": REFERENCE if estado == "concluida" else None,
        **changes,
    }


def block(tasks):
    body = tasks if isinstance(tasks, str) else json.dumps({"formato": 1, "tarefas": tasks}, ensure_ascii=False, indent=2)
    return f"{START}\n```json\n{body}\n```\n{END}\n"


def order(table):
    rows = "".join(f"| [{spec} · Título](SPEC-{spec}-exemplo.md) | {deps} | Entrega. |\n" for spec, deps in table)
    return f"# Índice\n\n## Ordem de implementação\n\n| SPEC | Depende de | Entrega |\n| --- | --- | --- |\n{rows}\n## Marcos\n\n| a | b |\n"


class StateCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.specs = self.root / "docs/specs"
        self.specs.mkdir(parents=True)
        (self.root / "docs/memory").mkdir()
        for spec in TABLE:
            (self.specs / f"SPEC-{spec}-exemplo.md").write_text("# SPEC\n", encoding="utf8")
        self.write_order(TABLE.items())

    def write_order(self, table):
        (self.specs / "SPEC.md").write_text(order(table), encoding="utf8")

    def check(self, tasks=(), history=HISTORY, text=None):
        content = text if text is not None else f"# Estado\n\n{block(tasks if isinstance(tasks, str) else list(tasks))}\n{history}"
        (self.root / "docs/memory/STATE.md").write_text(content, encoding="utf8")
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            check_state.verify(self.root)
        return output.getvalue()

    def rejects(self, message, *args, **kwargs):
        with self.assertRaisesRegex(ValueError, message) as caught:
            self.check(*args, **kwargs)
        self.assertTrue(str(caught.exception).startswith("Estado: "))
        self.assertNotIn(MARK, str(caught.exception))


class AcceptedTests(StateCase):
    def test_empty_list_is_reported(self):
        output = self.check()
        self.assertIn("nenhuma tarefa em execução", output)
        self.assertIn("Identificador não conferido: pasta sem Git.", output)

    def test_one_running_task_without_spec(self):
        self.assertIn("H1.3 em execução", self.check([task("H1.1", "concluida"), task("H1.3", "em_execucao", depende_de=["H1.1"])]))

    def test_external_block_then_resume_then_close(self):
        self.assertIn("nenhuma tarefa em execução", self.check([task(estado="bloqueada")]))
        self.assertIn("H1.1 em execução", self.check([task(estado="em_execucao")]))
        self.assertIn("nenhuma tarefa em execução", self.check([task(estado="concluida")]))

    def test_running_spec_with_prerequisites(self):
        self.check([task("C01", "em_execucao", spec="02A", pre_requisitos={"01A": SECTION, "01B": SECTION})])
        self.check([task("C01", "em_execucao", spec="00")])

    def test_reference(self):
        self.check([task(referencia=REFERENCE)])


class BlockTests(StateCase):
    def test_two_running_tasks(self):
        self.rejects("mais de uma tarefa em execução: H1.1, H1.2A", [task("H1.1", "em_execucao"), task("H1.2A", "em_execucao")])

    def test_markers_and_json(self):
        good = block([])
        for name, text in {
            "sem bloco": "", "sem fim": good.replace(END, ""), "sem início": good.replace(START, ""),
            "dois blocos": good * 2, "invertido": f"{END}\n{START}\n", "sem cerca": f"{START}\n{{}}\n{END}\n",
            "duas cercas": good.replace(END, "```json\n{}\n```\n" + END),
        }.items():
            with self.subTest(name):
                self.rejects("bloco", text=f"# Estado\n\n{text}\n{HISTORY}")
        self.rejects("JSON inválido", f'{{"formato": {MARK}}}')
        self.rejects("chave repetida", f'{{"formato": 1, "formato": 1, "tarefas": ["{MARK}"]}}')

    def test_root_and_task_fields(self):
        for body in ("[]", '{"formato": 1}', '{"formato": true, "tarefas": []}', '{"formato": 2, "tarefas": []}',
                     '{"formato": 1, "tarefas": {}}', f'{{"formato": 1, "tarefas": [], "{MARK}": 1}}'):
            with self.subTest(body):
                self.rejects("formato", body)
        missing = task()
        del missing["escopo"]
        for item in (missing, task(**{MARK: 1}), MARK):
            with self.subTest(item=item):
                self.rejects("tarefa 1 com campos", [item])

    def test_field_types(self):
        for field, values in {
            "spec": (1, MARK, "99"), "estado": (MARK, None, []), "depende_de": ("H1.1", None, [1], [MARK]),
            "escopo": ("", " ", None, 1), "autorizacao": (1, ""), "proxima_acao": (1, "", None),
            "evidencia": (MARK, {}, {"data": "2026-12-25"}, {"data": "2026-02-30", "secao": SECTION},
                          {"data": "20261225", "secao": SECTION}, {"data": "2026-12-25", "secao": MARK}),
            "bloqueio": (MARK, {}, {"tipo": "externo", "motivo": MARK}), "pre_requisitos": ([], None, {MARK: SECTION}, {"01A": MARK}, {"01A": 1}),
            "referencia": (MARK, {}),
        }.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.rejects(f"H1.1: .*{field}", [task(**{field: value})])

    def test_identifiers(self):
        for identifier in (MARK, "h1", "H1.2a", "H", "1", "H1.", "H1.1\n", 1, None):
            with self.subTest(identifier=identifier):
                self.rejects("tarefa 1 com id inválido", [task(identifier)])
        self.rejects("H1.1 repetida", [task(), task()])

    def test_dependencies(self):
        self.rejects("H1.1: .*H9", [task(depende_de=["H9"])])
        self.rejects("ciclo", [task(depende_de=["H1.1"])])
        self.rejects("ciclo", [task("H1", depende_de=["H2"]), task("H2", depende_de=["H3"]), task("H3", depende_de=["H1"])])
        for estado in ("em_execucao", "concluida"):
            for previous in ("pendente", "bloqueada"):
                with self.subTest(estado=estado, previous=previous):
                    self.rejects("H2: .*H1", [task("H1", previous), task("H2", estado, depende_de=["H1"])])

    def test_state_requirements(self):
        for estado in ("em_execucao", "concluida"):
            self.rejects("H1.1: .*autorizacao", [task(estado=estado, autorizacao=None)])
        self.rejects("H1.1: .*evidencia", [task(estado="concluida", evidencia=None)])
        for reference in (None, {**REFERENCE, "arquivos": []}):
            with self.subTest(reference=reference):
                self.rejects("H1.1: .*referencia", [task(estado="concluida", referencia=reference)])
        self.rejects("H1.1: .*bloqueio", [task(estado="bloqueada", bloqueio=None)])
        self.rejects("H1.1: .*bloqueio", [task(estado="bloqueada", bloqueio={"tipo": MARK, "motivo": "x"})])
        for estado in ("em_execucao", "bloqueada"):
            self.rejects("H1.1: .*proxima_acao", [task(estado=estado, proxima_acao=None)])

    def test_evidence_section_is_unique_and_visible(self):
        done = [task(estado="concluida")]
        for text in ("", HISTORY * 2, f"### {SECTION}\n", f"<!--\n## {SECTION}\n-->\n"):
            with self.subTest(text=text):
                self.rejects("H1.1: .*evidencia", done, text)

    def test_reference_paths(self):
        good = {"branch": "feat/x", "head": "7239265", "arquivos": ["a.py"]}
        for changes in (
            {"branch": ""}, {"head": MARK}, {"head": "72"}, {"arquivos": MARK}, {"arquivos": [1]}, {"extra": MARK},
            *({"arquivos": [path]} for path in (
                "", ".", f"/{MARK}", f"~/{MARK}", f"a/../{MARK}", f"a\\{MARK}", f"C:/{MARK}", f"pri{'vate'}/{MARK}", f"{MARK}.p{'em'}",
                "docs/memory/STATE.md", "./docs/memory/state.md")),
        ):
            with self.subTest(changes=changes):
                self.rejects("H1.1: .*referencia", [task(referencia={**good, **changes})])


    def test_identifier_is_required_except_for_the_closed_list(self):
        for name in ("H1.1", "H1.2A", "H1.3", "H1.2B", "H1.4A"):
            self.check([task(name, "concluida", evidencia=evidence())])
        for name in ("H1.4C", "H1.4B", "M1", "G0"):
            self.rejects(f"{name}: .*evidencia", [task(name, "concluida", evidencia=evidence())])
        for value in ("a" * 63, "a" * 65, "A" * 64, "g" * 64, "a" * 64 + "\n", MARK, 1, ["a" * 64]):
            for name in ("H1.1", "M1"):
                with self.subTest(name=name, value=value):
                    self.rejects(f"{name}: .*evidencia", [task(name, "concluida", evidencia=evidence(value))])


class ClosingRecordTests(StateCase):
    """Seção citada pela evidência de uma tarefa concluída."""

    def incomplete(self, item, *lines, name="M1"):
        with self.subTest(item=item, lines=len(lines)):
            message = f"^Estado: {name}: registro de encerramento incompleto ou longo demais: {re.escape(item)}$"
            self.rejects(message, [task(name, "concluida")], history(*lines))

    def test_empty_section(self):
        self.incomplete("Resultados, Limites, Próxima ação, Próximo teste")
        self.incomplete("Resultados, Limites, Próxima ação, Próximo teste", f"- {MARK}")

    def test_each_item_is_required_with_text(self):
        first, results, limits, following = RECORD
        for item, *cases in (
            ("Resultados", (first, limits, following), *((first, line, limits, following) for line in (
                "- Resultados:", "- Resultados desta execução: ", "- Resultados: .", f"  - Resultados: {MARK}", f"Resultados: {MARK}"))),
            ("Limites", (first, results, following), *((first, results, line, following) for line in (
                "- Limites:", "- Limites: -", f"- Limites {MARK}", f"- Sem Limites: {MARK}"))),
            ("Próxima ação", (first, results, limits, f"- Próximo teste: {MARK}"), *((first, results, limits, line) for line in (
                "- Próxima ação: Próximo teste: outro.", f"- Próxima ação (2026-12-23): {MARK}. Próximo teste: outro.",
                f"- Próxima ação:\n- Próximo teste: {MARK}"))),
            ("Próximo teste", *((first, results, limits, line) for line in (
                f"- Próxima ação: {MARK}.", "- Próxima ação: uma. Próximo teste:", "- Próxima ação: uma. Próximo teste: ."))),
        ):
            for lines in cases:
                self.incomplete(item, *lines)

    def test_hidden_or_neighbour_text_does_not_count(self):
        self.incomplete("Limites", RECORD[0], RECORD[1], f"<!-- {RECORD[2]} -->", RECORD[3])
        self.incomplete("Próxima ação, Próximo teste", *RECORD[:3], "", "## Vizinha", "", RECORD[3])

    def test_code_fence(self):
        for fence in ("```", "~~~", "  ```", "- ```text"):
            self.incomplete("cerca de código", *RECORD, fence, MARK, fence.lstrip("- "))

    def test_size_limits(self):
        done = [task("M1", "concluida")]
        lines = [*RECORD, *(f"- Linha {number}." for number in range(16))]
        self.check(done, history(*lines))
        self.check(done, history(*"\n\n".join(lines).split("\n")))
        self.incomplete("mais de 20 linhas", *lines, f"- {MARK}")
        size = 4000 - len("\n".join(RECORD)) - len("\n- ")
        self.check(done, history(*RECORD, "- " + "é" * size))
        self.incomplete("mais de 4000 caracteres", *RECORD, "- " + "é" * (size + 1))

    def test_every_closed_task_is_checked_without_exemption(self):
        title = "Entrega vazia (2026-12-26)"
        empty = {**evidence("0" * 64), "secao": title}
        for name in ("H1.1", "H1.4A", "M1"):
            tasks = [task("H9", "concluida"), task(name, "concluida", evidencia=empty), task("H8", "concluida")]
            self.rejects(f"Estado: {name}: registro de encerramento", tasks, f"{HISTORY}\n## {title}\n")

    def test_open_tasks_and_uncited_history_are_not_checked(self):
        for estado in ("pendente", "em_execucao", "bloqueada"):
            self.check([task("M1", estado, evidencia=evidence())], history(f"- {MARK}"))
        self.check([task("M1", "concluida")], f"{HISTORY}\n## Antiga (2026-12-03)\n\n```\n{MARK}\n```\n" + "- log\n" * 30)


CHANGED = "Estado: o conteúdo mudou depois da evidência e não há tarefa em execução"


class GitCase(StateCase):
    """Repositório Git temporário, com identidade sintética passada por comando."""

    def setUp(self):
        super().setUp()
        self.git("init", "-q")
        for name, content in {"app/a.txt": b"um\n", "app/b.txt": b"dois\n", "app/com espaço é.txt": b"x", ".gitignore": b"ignorado/\n__pycache__/\n"}.items():
            self.put(name, content)
        if os.name != "nt":
            self.put("app/quebra\nde linha.txt", b"y")
        self.put("docs/memory/STATE.md", b"# Estado\n")
        self.commit()

    def git(self, *args, cwd=None):
        env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        identity = ("-c", "user.name=Teste", "-c", "user.email=teste@exemplo.test", "-c", "commit.gpgsign=false")
        subprocess.run(["git", *identity, *args], cwd=cwd or self.root, env=env, check=True, capture_output=True)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "sintético")

    def put(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return path

    def closed(self, name="M1"):
        return task(name, "concluida", evidencia=evidence(tree_id.identify(self.root)[0]))


class ContentTests(GitCase):
    def test_any_change_after_closing_is_rejected_until_undone(self):
        done = [self.closed()]
        self.assertIn("Identificador conferido", self.check(done))
        path = self.root / "app/a.txt"
        other = self.root / "app/outro.txt"
        cases = {
            "alterar": (lambda: path.write_bytes(b"tres\n"), lambda: path.write_bytes(b"um\n")),
            "criar": (lambda: other.write_bytes(b""), other.unlink),
            "apagar": (path.unlink, lambda: path.write_bytes(b"um\n")),
            "renomear": (lambda: path.rename(other), lambda: other.rename(path)),
        }
        if os.name != "nt":
            cases["executável"] = (lambda: path.chmod(0o755), lambda: path.chmod(0o644))
        for name, (change, undo) in cases.items():
            with self.subTest(name):
                change()
                self.rejects(CHANGED, done)
                self.rejects(tree_id.identify(self.root)[0], done)
                undo()
                self.check(done)

    def test_swapped_contents_are_a_change(self):
        done = [self.closed()]
        self.put("app/a.txt", b"dois\n")
        self.put("app/b.txt", b"um\n")
        self.rejects(CHANGED, done)

    def test_committing_the_same_content_keeps_the_value(self):
        self.put("app/a.txt", b"novo\n")
        self.put("app/novo.txt", b"novo\n")
        (self.root / "app/b.txt").unlink()
        done = [self.closed()]
        self.check(done)
        self.commit()
        self.check(done)
        self.rejects(CHANGED, [{**done[0], "evidencia": evidence("0" * 64)}])

    def test_state_file_ignored_files_and_line_endings_do_not_count(self):
        done = [self.closed()]
        self.check(done, HISTORY + "\n- Nota nova.\n")
        self.put("ignorado/x.txt", b"x")
        self.put("app/a.txt", b"um\r\n")
        self.check(done)
        self.put("app/bin", b"\0\n")
        binary = [self.closed()]
        self.put("app/bin", b"\0\r\n")
        self.rejects(CHANGED, binary)

    def test_running_task_or_folder_without_git_is_not_checked(self):
        done = self.closed()
        self.put("app/a.txt", b"mudou\n")
        self.assertIn("Identificador não conferido: M2 em execução.", self.check([done, task("M2", "em_execucao")]))
        shutil.rmtree(self.root / ".git")
        self.assertIn("Identificador não conferido: pasta sem Git.", self.check([done]))

    def test_old_tasks_are_exempt_next_to_a_new_one_and_older_values_match(self):
        first = self.closed("M1")
        self.put("app/a.txt", b"mudou\n")
        tasks = [task("H1.1", "concluida", evidencia=evidence()), first, self.closed("M2")]
        self.check(tasks)
        self.put("app/a.txt", b"um\n")
        self.check(tasks)

    def test_without_any_identifier(self):
        for tasks in ([], [task()], [task("H1.1", "concluida", evidencia=evidence())]):
            self.rejects("Estado: nenhuma tarefa concluída tem identificador e não há tarefa em execução.", tasks)

    @unittest.skipIf(os.name == "nt", "symlink")
    def test_symlink_uses_the_target_text(self):
        link = self.root / "app/atalho"
        link.symlink_to("a.txt")
        done = [self.closed()]
        self.check(done)
        link.unlink()
        link.symlink_to("inexistente")
        self.rejects(CHANGED, done)

    def test_worktree_and_git_variables(self):
        expected = tree_id.identify(self.root)
        with tempfile.TemporaryDirectory() as temp:
            self.git("worktree", "add", "-q", f"{temp}/copia")
            self.assertTrue(Path(temp, "copia/.git").is_file())
            self.assertEqual(tree_id.identify(Path(temp, "copia")), expected)
        with mock.patch.dict(os.environ, {"GIT_DIR": "/inexistente", "GIT_INDEX_FILE": "/inexistente"}):
            self.assertEqual(tree_id.identify(self.root), expected)

    def test_reserved_path_is_not_read(self):
        self.put(".env.example", b"X=\n")
        self.check([self.closed()])
        path = self.put(f"pri{'vate'}/{MARK}.txt", b"x")
        path.chmod(0)
        self.rejects("Estado: caminho reservado visível ao Git; identificador não calculado.", [task("M1", "concluida")])

    def test_technical_blocks(self):
        done = [self.closed()]
        with mock.patch("shutil.which", return_value=None), self.assertRaisesRegex(tree_id.Blocked, "git"):
            self.check(done)
        self.git("init", "-q", "app/interno")
        self.git("commit", "-q", "--allow-empty", "-m", "x", cwd=self.root / "app/interno")
        self.git("add", "app/interno")
        with self.assertRaisesRegex(tree_id.Blocked, "diretório"):
            self.check(done)
        shutil.rmtree(self.root / ".git")
        (self.root / ".git").mkdir()
        with self.assertRaises(tree_id.Blocked):
            self.check(done)

    @unittest.skipIf(os.name == "nt" or getattr(os, "geteuid", lambda: 1)() == 0, "permissões")
    def test_unreadable_file_blocks(self):
        done = [self.closed()]
        (self.root / "app/a.txt").chmod(0)
        with self.assertRaises(tree_id.Blocked):
            self.check(done)


class CommandTests(GitCase):
    """check_state.py copiado para o repositório temporário."""

    def setUp(self):
        super().setUp()
        (self.root / "harness").mkdir()
        for name in ("check_state.py", "tree_id.py", "scan_secrets.py"):
            shutil.copy(ROOT / "harness" / name, self.root / "harness" / name)
        self.commit()

    def run_copy(self, *args, **env):
        return subprocess.run([sys.executable, str(self.root / "harness/check_state.py"), *args],
                              env={**os.environ, **env}, capture_output=True, text=True, encoding="utf8")

    def snapshot(self):
        return {str(path): (path.stat().st_mtime_ns, path.read_bytes()) for path in self.root.rglob("*")
                if path.is_file() and "__pycache__" not in path.parts}

    def test_exit_codes(self):
        self.check([self.closed()])
        self.assertEqual(self.run_copy().returncode, 0)
        self.put("app/a.txt", b"mudou\n")
        changed = self.run_copy()
        self.assertEqual((changed.returncode, changed.stdout), (1, ""))
        self.assertTrue(changed.stderr.startswith(CHANGED), changed.stderr)
        blocked = self.run_copy(PATH=str(self.root / "vazio"))
        self.assertEqual((blocked.returncode, blocked.stdout), (2, ""))
        self.assertTrue(blocked.stderr.startswith("Bloqueio técnico: "), blocked.stderr)

    def test_identifier_option_prints_and_writes_nothing(self):
        self.check([self.closed()])
        self.put("app/novo.txt", b"x")
        self.put("app/a.txt", b"mudou\n")
        before = self.snapshot()
        result = self.run_copy("--identificador")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[0], tree_id.identify(self.root)[0])
        self.assertIn("app/novo.txt", result.stdout)
        self.assertNotIn("app/a.txt", result.stdout)
        self.assertEqual(self.snapshot(), before)


class OrderTests(StateCase):
    def test_running_spec_requires_prerequisites(self):
        for given in ({}, {"01A": SECTION}):
            self.rejects("C01: .*01B", [task("C01", "em_execucao", spec="02A", pre_requisitos=given)])
        ready = {"01A": SECTION, "01B": SECTION}
        for estado in ("pendente", "bloqueada"):
            self.rejects("C02: .*01B", [task("C01", estado, spec="01B"), task("C02", "em_execucao", spec="02A", pre_requisitos=ready)])

    def test_table_problems(self):
        rows = list(TABLE.items())
        for name, table, message in (
            ("duplicada", [*rows, ("00", "Início")], "00 repetida"),
            ("dependência sem arquivo", [*rows[:-1], ("02A", "07")], "02A: .*07"),
            ("dependência inválida", [*rows[:-1], ("02A", MARK)], "linha 4"),
            ("dependência vazia", [*rows[:-1], ("02A", " ")], "linha 4"),
            ("sem arquivo", [*rows, ("07", "00")], "07 sem arquivo"),
            ("ciclo direto", [*rows[:-1], ("02A", "02A")], "ciclo"),
            ("ciclo indireto", [("00", "02A"), *rows[1:]], "ciclo"),
            ("fora da tabela", rows[:-1], "fora da tabela: 02A"),
            ("vazia", [], "tabela"),
        ):
            with self.subTest(name):
                self.write_order(table)
                self.rejects(message)

    def test_no_spec_is_exempt_from_the_table(self):
        for spec in ("05H", "05I"):
            (self.specs / f"SPEC-{spec}-exemplo.md").write_text("# SPEC\n", encoding="utf8")
        self.rejects("fora da tabela: 05H, 05I")

    def test_missing_section(self):
        (self.specs / "SPEC.md").write_text("# Índice\n", encoding="utf8")
        self.rejects("tabela")


class RepositoryTests(StateCase):
    def test_real_state_and_order(self):
        with contextlib.redirect_stdout(io.StringIO()) as output:
            check_state.verify(ROOT)
        self.assertNotIn("Dívida para C01", output.getvalue())

    def test_reports_specs_are_in_the_real_order(self):
        table = check_state.read_order(ROOT / "docs/specs")
        self.assertEqual(table.get("05H"), ["02D", "04A", "04B", "05D"])
        self.assertEqual(table.get("05I"), ["05H", "02C", "02D"])

    def test_mutated_copy_of_the_real_state(self):
        for path in self.specs.iterdir():
            path.unlink()
        for path in (ROOT / "docs/specs").glob("SPEC*.md"):
            (self.specs / path.name).write_bytes(path.read_bytes())
        text = (ROOT / "docs/memory/STATE.md").read_text(encoding="utf8")
        body = re.search(rf"{START}\n```json\n(.*?)\n```\n{END}\n", text, re.DOTALL)
        self.assertIsNotNone(body, "STATE.md sem bloco")
        tasks = json.loads(body[1])["tarefas"]

        def changed(*extra):
            return text.replace(body[0], block([*tasks, *extra]))

        self.check(text=changed())
        self.rejects("mais de uma tarefa em execução", text=changed(task("Z98", "em_execucao"), task("Z99", "em_execucao")))
        self.rejects("Z98: .*evidencia", text=changed(task("Z98", "concluida", evidencia={"data": "2026-12-25", "secao": MARK})))

    def test_preflight_propagates_the_failure(self):
        with mock.patch.object(verify, "verify_state", side_effect=ValueError("Estado: x")) as check:
            with self.assertRaisesRegex(ValueError, "Estado: x"), contextlib.redirect_stdout(io.StringIO()):
                verify.verify()
        check.assert_called_once_with(verify.ROOT)

    def test_preflight_exits_with_two_on_a_technical_block(self):
        errors = io.StringIO()
        with (mock.patch.object(check_state, "verify", side_effect=tree_id.Blocked("causa sintética")),
              contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(errors),
              self.assertRaises(SystemExit) as caught):
            runpy.run_path(verify.__file__, run_name="__main__")
        self.assertEqual(caught.exception.code, 2)
        self.assertEqual(errors.getvalue(), "Bloqueio técnico: causa sintética\n")


if __name__ == "__main__":
    unittest.main()
