"""Regras, códigos de saída e atualização de check_coverage.py, com projetos sintéticos e sem rede."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import check_coverage as cc

API, WEB, DB = "apps/api", "apps/web", "apps/persistence"
UPDATE, ACCEPT = "--atualizar", "--aceitar-piora"
WEB_SCRIPT = "node --test test/*.test.ts"
DB_SCRIPT = "npm run build && node --test test/server.test.mjs"
# Conteúdo que nunca pode aparecer em mensagem.
CANARY = "conteudo-sintetico-sigiloso"


def lcov(files: dict[str, tuple[int, int, int]]) -> str:
    """Relatório no formato do Node: por arquivo, itens descobertos e mais dois cobertos de cada tipo."""
    text = "TN:\n"
    for path, (lines, branches, functions) in files.items():
        text += f"SF:{path}\n"
        counts = [0] * functions + [1, 1]
        text += "".join(f"FN:{n},f{n}\n" for n in range(len(counts)))
        text += "".join(f"FNDA:{count},f{n}\n" for n, count in enumerate(counts))
        text += f"FNF:{len(counts)}\nFNH:2\n"
        counts = [0] * branches + [1, 1]
        text += "".join(f"BRDA:{n},{n},0,{count}\n" for n, count in enumerate(counts))
        text += f"BRF:{len(counts)}\nBRH:2\n"
        counts = [0] * lines + [1, 1]
        text += "".join(f"DA:{n},{count}\n" for n, count in enumerate(counts, 1))
        text += f"LH:2\nLF:{len(counts)}\nend_of_record\n"
    return text


def python_report(files: dict[str, tuple[int, int]], covered: int = 2) -> dict:
    """Relatório no formato do coverage: por arquivo, linhas e branches descobertos e `covered` cobertos de cada."""
    def summary(lines, branches, count):
        return {"num_statements": lines + count, "covered_lines": count, "missing_lines": lines, "excluded_lines": 0,
                "num_branches": branches + count, "covered_branches": count, "missing_branches": branches}
    items = {path: {"summary": summary(lines, branches, covered), "missing_lines": list(range(1, lines + 1)),
                    "missing_branches": [[n, n + 1] for n in range(branches)]} for path, (lines, branches) in files.items()}
    totals = summary(sum(lines for lines, _ in files.values()), sum(branches for _, branches in files.values()),
                     covered * len(files))
    return {"meta": {"format": 3, "version": "7.18.0", "branch_coverage": True}, "files": items, "totals": totals}


class ProjectCase(unittest.TestCase):
    """Raiz temporária com as três stacks e Git próprio."""

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.baseline = self.root / cc.BASELINE
        (self.root / "harness").mkdir()
        self.git("init", "-q")

    def git(self, *args):
        env = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
        env |= {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        subprocess.run(["git", *args], cwd=self.root, env=env, check=True, capture_output=True)

    def write(self, path, text=None):
        if text is None:
            text = f"# {CANARY}\nx = 1\n" if path.endswith(".py") else f"// {CANARY}\nexport {{}};\n"
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf8")

    def manifest(self, stack, script, **others):
        self.write(f"{stack}/package.json", json.dumps({"type": "module", "scripts": {**others, "test": script}}))

    def call(self, *args):
        out = io.StringIO()
        with (mock.patch.object(cc, "ROOT", self.root), mock.patch.object(sys, "argv", ["check_coverage.py", *args]),
              contextlib.redirect_stdout(out), contextlib.redirect_stderr(out)):
            code = cc.main()
        self.assertNotIn(CANARY, out.getvalue())
        return code, out.getvalue()


class RuleTests(ProjectCase):
    """Suítes trocadas por relatórios sintéticos; fontes, Git, baseline e comparação são os reais."""

    def setUp(self):
        super().setUp()
        for path in ("a.ts", "ok.ts", "tela.tsx", "tipos.d.ts"):
            self.write(f"{WEB}/src/{path}")
        for path in ("server.ts", "index.ts", "generated/client.ts"):
            self.write(f"{DB}/src/{path}")
        for path in ("__init__.py", "main.py", "worker.py", "parado.py"):
            self.write(f"{API}/cbs/{path}")
        self.write(f"{API}/tests/test_main.py")
        self.reports = {API: {"apps/api/cbs/__init__.py": (0, 0), "apps/api/cbs/main.py": (5, 3),
                              "apps/api/cbs/worker.py": (0, 0)},
                        WEB: {"src/a.ts": (3, 2, 2), "src/ok.ts": (0, 0, 0)},
                        DB: {"dist/server.js": (4, 1, 1), "dist/antigo.js": (9, 9, 9)}}
        self.raw = {}
        self.codes = {}
        self.versions = {"node": "24.19.0", "python": "3.12", "coverage": "7.18.0"}
        self.ran = []
        self.during = lambda: None
        for name, fake in (("run_suite", self.run_suite), ("tool_versions", lambda root: dict(self.versions))):
            patch = mock.patch.object(cc, name, fake)
            patch.start()
            self.addCleanup(patch.stop)
        self.assertEqual(self.call(UPDATE, ACCEPT)[0], 0)
        self.saved = self.baseline.read_text(encoding="utf8")
        self.ran.clear()

    def run_suite(self, root, stack, report):
        self.assertEqual(root, self.root)
        self.assertFalse(report.is_relative_to(self.root))
        self.ran.append(stack)
        self.report_folder = report.parent
        self.during()
        text = self.raw[stack] if stack in self.raw else (
            json.dumps(python_report(self.reports[stack])) if stack == API else lcov(self.reports[stack]))
        if text is not None:
            report.write_text(text, encoding="utf8")
        return self.codes.get(stack, 0)

    def check(self, code, *texts, args=()):
        """Executa, confere código e textos e garante que só uma atualização aceita escreve."""
        got, out = self.call(*args)
        self.assertEqual(got, code, out)
        for text in texts:
            self.assertIn(text, out)
        if code or not args:
            self.assertEqual(self.baseline.read_text(encoding="utf8"), self.saved)
        return out

    def test_unchanged_project_passes_and_runs_each_suite_once(self):
        out = self.check(0, "apps/web: 2 de 3 arquivos carregados", "apps/persistence: 1 de 2 arquivos carregados",
                         "descobertos: 3 linhas, 2 branches, 2 funções", "nunca carregados: 1, com 2 linhas")
        self.assertIn("apps/api: 3 de 4 arquivos carregados; descobertos: 5 linhas, 3 branches; nunca carregados: 1", out)
        self.assertEqual(self.ran, [API, DB, WEB])
        self.assertFalse(self.report_folder.exists())
        self.assertNotIn("antigo", out)

    def test_baseline_is_readable_and_has_only_the_debt(self):
        self.assertEqual(json.loads(self.saved), {"formato": 2, "node": "24.19.0", "python": "3.12", "coverage": "7.18.0",
                                                  "stacks": {
            API: {"descobertos": {"cbs/__init__.py": {"linhas": 0, "branches": 0},
                                  "cbs/main.py": {"linhas": 5, "branches": 3}, "cbs/worker.py": {"linhas": 0, "branches": 0}},
                  "nunca_carregados": ["cbs/parado.py"]},
            DB: {"descobertos": {"src/server.ts": {"linhas": 4, "branches": 1, "funcoes": 1}},
                 "nunca_carregados": ["src/index.ts"]},
            WEB: {"descobertos": {"src/a.ts": {"linhas": 3, "branches": 2, "funcoes": 2},
                                  "src/ok.ts": {"linhas": 0, "branches": 0, "funcoes": 0}},
                  "nunca_carregados": ["src/tela.tsx"]}}})
        self.assertIn('"src/a.ts": {"linhas": 3, "branches": 2, "funcoes": 2}', self.saved)
        self.assertIn('"cbs/main.py": {"linhas": 5, "branches": 3}', self.saved)

    def test_each_metric_going_up_fails_in_every_stack(self):
        for stack, path, source, counts, text in (
                (WEB, "src/a.ts", "src/a.ts", (4, 2, 2), "linhas 3 -> 4"),
                (WEB, "src/a.ts", "src/a.ts", (3, 3, 2), "branches 2 -> 3"),
                (WEB, "src/a.ts", "src/a.ts", (3, 2, 3), "funções 2 -> 3"),
                (WEB, "src/a.ts", "src/a.ts", (3, 1, 3), "funções 2 -> 3"),
                (WEB, "src/a.ts", "src/a.ts", (4, 0, 0), "linhas 3 -> 4"),
                (DB, "dist/server.js", "src/server.ts", (5, 1, 1), "linhas 4 -> 5"),
                (API, "apps/api/cbs/main.py", "cbs/main.py", (6, 3), "linhas 5 -> 6, branches 3 -> 3"),
                (API, "apps/api/cbs/main.py", "cbs/main.py", (5, 4), "linhas 5 -> 5, branches 3 -> 4"),
                # Na API, uma medida que cai não compensa a outra.
                (API, "apps/api/cbs/main.py", "cbs/main.py", (1, 4), "linhas 5 -> 1, branches 3 -> 4"),
                (API, "apps/api/cbs/main.py", "cbs/main.py", (6, 0), "linhas 5 -> 6, branches 3 -> 0")):
            with self.subTest(counts=counts, stack=stack):
                before = self.reports[stack][path]
                self.reports[stack][path] = counts
                self.check(1, f"{stack}/{source}", text)
                self.check(1, "não atualizada", args=(UPDATE,))
                self.reports[stack][path] = before

    def test_fewer_lines_with_more_branches_only_asks_for_the_update(self):
        self.reports[WEB]["src/a.ts"] = (1, 5, 4)
        out = self.check(1, "linhas 3 -> 1, branches 2 -> 5, funções 2 -> 4", cc.UPDATE)
        self.assertNotIn("Piorou", out)
        self.check(0, "linhas 3 -> 1", args=(UPDATE,))
        self.saved = self.baseline.read_text(encoding="utf8")
        self.check(0)

    def test_api_improvement_asks_for_the_update(self):
        for counts in ((4, 3), (5, 2), (0, 0)):
            with self.subTest(counts=counts):
                self.reports[API]["apps/api/cbs/main.py"] = counts
                self.check(1, "Melhorou: apps/api/cbs/main.py", cc.UPDATE)
        self.check(0, args=(UPDATE,))

    def test_improvement_without_update_fails_with_the_command(self):
        for counts in ((2, 2, 2), (3, 1, 2), (3, 2, 1)):
            with self.subTest(counts=counts):
                self.reports[WEB]["src/a.ts"] = counts
                self.check(1, "Melhorou: apps/web/src/a.ts", cc.UPDATE)

    def test_file_that_stops_being_loaded_fails(self):
        for path, stack, source in (("src/ok.ts", WEB, "src/ok.ts"), ("dist/server.js", DB, "src/server.ts"),
                                    ("apps/api/cbs/main.py", API, "cbs/main.py")):
            with self.subTest(source=source):
                before = self.reports[stack].pop(path)
                self.check(1, f"{stack}/{source}", "deixou de ser carregado")
                self.check(1, "não atualizada", args=(UPDATE,))
                self.reports[stack][path] = before

    def test_deleted_file_asks_for_the_update(self):
        self.git("add", "-A")
        (self.root / WEB / "src/tela.tsx").unlink()
        self.check(1, "apps/web/src/tela.tsx", "saiu do projeto", cc.UPDATE)
        self.check(0, "apps/web/src/tela.tsx", args=(UPDATE,))
        self.assertNotIn("tela.tsx", self.baseline.read_text(encoding="utf8"))

    def test_file_that_starts_being_loaded_asks_for_the_update_even_with_debt(self):
        self.reports[WEB]["src/tela.tsx"] = (7, 1, 1)
        self.check(1, "apps/web/src/tela.tsx", "passou a ser carregado", "7 linhas", cc.UPDATE)
        self.check(0, args=(UPDATE,))

    def test_new_file_outside_the_report_fails(self):
        self.write(f"{WEB}/src/novo.ts")
        self.write(f"{WEB}/src/pages/nova.tsx")
        self.write(f"{DB}/src/novo.ts")
        self.write(f"{API}/cbs/novo.py")
        self.write(f"{API}/cbs/sub/novo.py")
        texts = [f"{path}: arquivo novo que nenhum teste carrega"
                 for path in (f"{WEB}/src/novo.ts", f"{WEB}/src/pages/nova.tsx", f"{DB}/src/novo.ts",
                              f"{API}/cbs/novo.py", f"{API}/cbs/sub/novo.py")]
        self.check(1, *texts)
        self.check(1, *texts, "não atualizada", args=(UPDATE,))

    def test_new_file_with_any_debt_fails(self):
        self.write(f"{WEB}/src/novo.ts")
        for counts in ((1, 0, 0), (0, 1, 0), (0, 0, 1)):
            with self.subTest(counts=counts):
                self.reports[WEB]["src/novo.ts"] = counts
                self.check(1, "apps/web/src/novo.ts", "arquivo novo com itens descobertos")

    def test_new_api_file_in_the_report_without_any_executed_line_counts_as_never_loaded(self):
        self.write(f"{API}/cbs/novo.py")
        report = python_report(self.reports[API] | {"apps/api/cbs/novo.py": (2, 0)})
        summary = report["files"]["apps/api/cbs/novo.py"]["summary"]
        for item in (summary, report["totals"]):
            for field in ("num_statements", "covered_lines", "num_branches", "covered_branches"):
                item[field] -= 2
        self.raw[API] = json.dumps(report)
        self.check(1, "apps/api/cbs/novo.py: arquivo novo que nenhum teste carrega")

    def test_new_api_file_with_any_debt_fails_and_without_debt_passes(self):
        self.write(f"{API}/cbs/sub/novo.py")
        for counts in ((1, 0), (0, 1)):
            with self.subTest(counts=counts):
                self.reports[API]["apps/api/cbs/sub/novo.py"] = counts
                self.check(1, "apps/api/cbs/sub/novo.py", "arquivo novo com itens descobertos")
        self.reports[API]["apps/api/cbs/sub/novo.py"] = (0, 0)
        self.check(0, "4 de 5 arquivos", "novos sem dívida, fora da baseline: 1")

    def test_new_file_fully_covered_passes_and_stays_protected(self):
        self.write(f"{WEB}/src/novo.ts")
        self.reports[WEB]["src/novo.ts"] = (0, 0, 0)
        self.check(0, "novos sem dívida, fora da baseline: 1")
        self.reports[WEB]["src/novo.ts"] = (1, 0, 0)
        self.check(1, "apps/web/src/novo.ts")
        self.reports[WEB]["src/novo.ts"] = (0, 0, 0)
        self.check(0, args=(UPDATE,))
        self.assertIn("src/novo.ts", self.baseline.read_text(encoding="utf8"))

    def test_all_problems_are_reported_at_once(self):
        self.reports[WEB] = {"src/a.ts": (2, 2, 2)}
        self.reports[DB]["dist/server.js"] = (5, 1, 1)
        self.write(f"{WEB}/src/novo.ts")
        self.check(1, "apps/web/src/a.ts", "apps/web/src/ok.ts", "apps/web/src/novo.ts", "apps/persistence/src/server.ts")

    def test_unusable_report_is_a_technical_block(self):
        good = lcov(self.reports[WEB])
        ignored = good.replace("DA:1,0\n", "", 1)  # como com um comentário `node:coverage disable`
        for name, text in {
            "ausente": None, "vazio": "", "sem arquivos": "TN:\n", "cortado": good[:-20], "sem totais": good.replace("LF:5\n", ""),
            "linha perdida": ignored, "arquivo repetido": good + good.removeprefix("TN:\n"), "outro formato": '{"total": 1}\n',
            "total não numérico": good.replace("LF:5", "LF:x"),
        }.items():
            with self.subTest(name):
                self.raw[WEB] = text
                self.check(2, "Bloqueio técnico", "relatório")
                self.check(2, args=(UPDATE, ACCEPT))

    def test_unusable_api_report_is_a_technical_block(self):
        def changed(edit):
            report = python_report(self.reports[API])
            edit(report, report["files"]["apps/api/cbs/main.py"])
            return json.dumps(report)

        def excluded(report, item):
            item["summary"]["excluded_lines"] = report["totals"]["excluded_lines"] = 1

        for name, text in {
            "ausente": None, "vazio": "", "outra raiz": "[]", "sem arquivos": json.dumps(python_report({})),
            "cortado": json.dumps(python_report(self.reports[API]))[:-20],
            "sem totais": changed(lambda report, item: report.pop("totals")),
            "sem resumo": changed(lambda report, item: item.pop("summary")),
            "sem campo": changed(lambda report, item: item["summary"].pop("missing_branches")),
            "sem branches": changed(lambda report, item: report["meta"].update(branch_coverage=False)),
            "outro formato": changed(lambda report, item: report["meta"].update(format=4)),
            "arquivo não fecha": changed(lambda report, item: item["summary"].update(covered_lines=9)),
            "lista não fecha": changed(lambda report, item: item["missing_lines"].pop()),
            "total não fecha": changed(lambda report, item: report["files"].pop("apps/api/cbs/worker.py")),
            "texto": changed(lambda report, item: item["summary"].update(missing_lines="5")),
        }.items():
            with self.subTest(name):
                self.raw[API] = text
                self.check(2, "Bloqueio técnico", "relatório")
                self.check(2, args=(UPDATE, ACCEPT))
        self.raw[API] = changed(excluded)
        self.check(2, "excluída", cc.COVERAGE_RC)
        self.check(2, args=(UPDATE, ACCEPT))

    def test_invalid_or_missing_baseline_is_a_technical_block(self):
        entry = '{"linhas": 3, "branches": 2, "funcoes": 2}'
        for name, text in {
            "vazia": "", "json quebrado": self.saved[:-5], "outra raiz": "[]", "sem stack": json.dumps({"formato": 2}),
            "formato anterior": self.saved.replace('"formato": 2', '"formato": 1'),
            "função na api": self.saved.replace('{"linhas": 5, "branches": 3}', '{"linhas": 5, "branches": 3, "funcoes": 0}'),
            "web sem funções": self.saved.replace(entry, '{"linhas": 3, "branches": 2}'),
            "sem coverage": self.saved.replace('  "coverage": "7.18.0",\n', ""),
            "negativo": self.saved.replace('"linhas": 3', '"linhas": -3'),
            "booleano": self.saved.replace('"linhas": 3', '"linhas": true'),
            "texto": self.saved.replace('"linhas": 3', '"linhas": "3"'),
            "chave repetida": self.saved.replace(f'"src/a.ts": {entry}', f'"src/a.ts": {entry}, "src/a.ts": {entry}'),
            "campo a mais": self.saved.replace('"formato": 2', '"formato": 2, "data": "x"'),
            "versão estranha": self.saved.replace("24.19.0", "24"),
        }.items():
            with self.subTest(name):
                self.assertNotEqual(text, self.saved)
                self.baseline.write_text(text, encoding="utf8")
                for args in ((), (UPDATE,), (UPDATE, ACCEPT)):
                    code, out = self.call(*args)
                    self.assertEqual(code, 2, out)
                    self.assertIn(cc.BASELINE, out)
                    self.assertEqual(self.baseline.read_text(encoding="utf8"), text)
        self.baseline.unlink()
        for args in ((), (UPDATE,)):
            self.assertEqual(self.call(*args)[0], 2)
            self.assertFalse(self.baseline.exists())
        self.assertEqual(self.ran, [])

    def test_other_tool_version_blocks_until_the_debt_is_accepted(self):
        for tool, version in (("node", "24.20.0"), ("python", "3.13"), ("coverage", "7.19.0")):
            with self.subTest(tool=tool):
                before = self.versions[tool]
                self.versions[tool] = version
                self.ran.clear()
                for args in ((), (UPDATE,)):
                    self.check(2, before, version, args=args)
                self.assertEqual(self.ran, [])
                self.check(0, f"{before} -> {version}", args=(UPDATE, ACCEPT))
                self.saved = self.baseline.read_text(encoding="utf8")
                self.assertIn(f'"{tool}": "{version}"', self.saved)

    def test_tree_changed_during_the_run_fails_and_is_never_recorded(self):
        for args in ((), (UPDATE,), (UPDATE, ACCEPT)):
            with self.subTest(args=args):
                self.during = lambda: self.write("outro.txt", f"mudou {len(self.ran)}")
                self.check(1, "conteúdo do repositório mudou", args=args)

    def test_folder_without_git_measures_and_says_what_was_not_checked(self):
        shutil.rmtree(self.root / ".git")
        self.during = lambda: self.write("outro.txt", f"mudou {len(self.ran)}")
        self.check(0, "não conferido: pasta sem Git", "2 de 3 arquivos", "1 de 2 arquivos")

    def test_ignored_file_is_not_a_source(self):
        self.write(".gitignore", f"{WEB}/src/local.ts\n")
        self.write(f"{WEB}/src/local.ts")
        self.reports[WEB]["src/local.ts"] = (5, 5, 5)
        self.check(0, "2 de 3 arquivos")

    def test_git_failure_is_a_technical_block(self):
        shutil.rmtree(self.root / ".git")
        (self.root / ".git").mkdir()
        self.check(2, "Bloqueio técnico", "git")

    def test_failing_suite_returns_its_code_without_comparing(self):
        self.reports[WEB]["src/a.ts"] = (1, 1, 1)
        for code in (1, 7):
            for stack in (API, WEB, DB):
                self.codes = {stack: code}
                for args in ((), (UPDATE,), (UPDATE, ACCEPT)):
                    with self.subTest(code=code, stack=stack, args=args):
                        out = self.check(code, "não comparada", args=args)
                        self.assertNotIn("src/a.ts", out)

    def test_accepting_the_debt_writes_and_prints_the_difference(self):
        self.write(f"{WEB}/src/nova.tsx")
        self.reports[WEB]["src/a.ts"] = (9, 2, 2)
        self.check(0, "Piorou: apps/web/src/a.ts: linhas 3 -> 9", "apps/web/src/nova.tsx", args=(UPDATE, ACCEPT))
        self.saved = self.baseline.read_text(encoding="utf8")
        self.assertIn("src/nova.tsx", self.saved)
        self.check(0)

    def test_update_without_difference_keeps_the_file(self):
        self.check(0, "já está atual", args=(UPDATE,))
        self.assertEqual(self.baseline.read_text(encoding="utf8"), self.saved)

    def test_accepting_alone_is_a_usage_error(self):
        with self.assertRaises(SystemExit) as caught:
            self.call(ACCEPT)
        self.assertEqual(caught.exception.code, 2)
        self.assertEqual(self.ran, [])


class CommandTests(ProjectCase):
    """O comando vem do package.json e só nos formatos conhecidos."""

    def setUp(self):
        super().setUp()
        self.write(f"{WEB}/test/b.test.ts")
        self.write(f"{WEB}/test/a.test.ts")
        self.write(f"{WEB}/test/apoio.ts")
        self.write(f"{DB}/test/server.test.mjs")
        self.write(f"{DB}/test/outro.test.mjs")

    def test_known_scripts_become_the_explicit_file_list(self):
        self.manifest(WEB, WEB_SCRIPT)
        self.manifest(DB, DB_SCRIPT)
        self.assertEqual(cc.test_files(self.root, WEB), ["test/a.test.ts", "test/b.test.ts"])
        self.assertEqual(cc.test_files(self.root, DB), ["test/server.test.mjs"])

    def test_any_other_script_is_a_technical_block(self):
        for stack, script in (
                (WEB, "node --test"), (WEB, "node --test test/a.test.ts"), (WEB, "node --test --test-only test/*.test.ts"),
                (WEB, f"{WEB_SCRIPT} || true"), (WEB, f"{WEB_SCRIPT}\n"), (WEB, "vitest run"), (WEB, ""), (WEB, None),
                (DB, "node --test test/server.test.mjs"), (DB, "npm run build && node --test test/*.test.mjs"),
                (DB, f"{DB_SCRIPT}; true"), (DB, f"{DB_SCRIPT} test/$(x).test.mjs"), (DB, f"{DB_SCRIPT} ../x.test.mjs")):
            with self.subTest(script=script, stack=stack):
                self.manifest(stack, script)
                with self.assertRaisesRegex(cc.Blocked, "scripts.test"):
                    cc.test_files(self.root, stack)

    def test_npm_hooks_around_the_script_are_a_technical_block(self):
        for hook in ("pretest", "posttest"):
            self.manifest(WEB, WEB_SCRIPT, **{hook: "echo"})
            with self.assertRaisesRegex(cc.Blocked, "scripts.test"):
                cc.test_files(self.root, WEB)

    def test_missing_manifest_or_test_file_is_a_technical_block(self):
        with self.assertRaises(cc.Blocked):
            cc.test_files(self.root, WEB)
        self.manifest(WEB, WEB_SCRIPT)
        self.manifest(DB, f"{DB_SCRIPT} test/sumiu.test.mjs")
        shutil.rmtree(self.root / WEB / "test")
        for stack in (WEB, DB):
            with self.assertRaisesRegex(cc.Blocked, "nenhum arquivo"):
                cc.test_files(self.root, stack)

    def test_missing_program_or_environment_is_a_technical_block(self):
        for name in ("node", "uv"):
            with mock.patch.object(shutil, "which", lambda program: None if program == name else program), \
                    mock.patch.object(cc.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "1.2.3 4.5.6\n")), \
                    self.assertRaisesRegex(cc.Blocked, name):
                cc.tool_versions(self.root)
        with mock.patch.object(cc.subprocess, "run", return_value=subprocess.CompletedProcess([], 1, "", "")), \
                self.assertRaises(cc.Blocked):
            cc.tool_versions(self.root)

    def test_api_suite_ignores_variables_that_would_change_the_measurement(self):
        inherited = {"COVERAGE_RCFILE": "x", "COVERAGE_CORE": "pytrace", "COVERAGE_PROCESS_START": "x", "CBS_AMBIENTE": "x",
                     "PYTEST_ADDOPTS": "-k nada", "PYTEST_PLUGINS": "x", "CANARIO": "fica"}
        seen = []

        def run(command, **options):
            seen.append(options["env"])
            return subprocess.CompletedProcess(command, 0)

        with (mock.patch.dict(os.environ, inherited), mock.patch.object(cc.subprocess, "run", run),
              contextlib.redirect_stdout(io.StringIO())):
            self.assertEqual(cc.run_suite(self.root, API, Path("/fora/0")), 0)
        self.assertEqual(len(seen), 2)
        for env in seen:
            left = {name: value for name, value in env.items() if name in inherited or name.startswith(("COVERAGE_", "CBS_", "PYTEST_"))}
            self.assertEqual(left, {"COVERAGE_CORE": "ctrace", "COVERAGE_FILE": left["COVERAGE_FILE"], "CANARIO": "fica"})
            self.assertEqual(Path(left["COVERAGE_FILE"]).parent, Path("/fora"))

    def test_failure_only_in_the_json_step_is_a_technical_block(self):
        codes = iter((0, 1))
        with (mock.patch.object(cc.subprocess, "run", lambda command, **_: subprocess.CompletedProcess(command, next(codes))),
              contextlib.redirect_stdout(io.StringIO()), self.assertRaisesRegex(cc.Blocked, "relatório")):
            cc.run_suite(self.root, API, Path("/fora/0"))

    def test_real_repository_scripts_are_accepted(self):
        self.assertEqual(list(cc.STACKS), [API, DB, WEB])
        for stack in (DB, WEB):
            self.assertGreater(len(cc.test_files(cc.ROOT, stack)), 10)


class EndToEndTests(ProjectCase):
    """Projeto mínimo com uv, coverage, Node e npm de verdade: coleta, comparação e códigos."""

    ONE, TWO = "test('um', () => { dobro(0); });\n", "test('dois', () => { dobro(2); });\n"

    API_ONE, API_TWO = "def test_api_um():\n    assert dobro(0) == 0\n", "def test_api_dois():\n    assert dobro(2) == 4\n"
    RULE = "import asyncio\n\n\ndef dobro(x):\n    if x > 1:\n        return asyncio.run(asyncio.to_thread(calcula, x))\n    return 0\n\n\n" \
           "def calcula(x):\n    total = x * 2\n    return total\n"

    def setUp(self):
        super().setUp()
        self.manifest(WEB, WEB_SCRIPT)
        self.manifest(DB, DB_SCRIPT, build="node build.mjs")
        self.write(".gitignore", "dist/\n__pycache__/\n.pytest_cache/\n")
        self.write(f"{API}/pyproject.toml", '[project]\nname = "sintetico"\nversion = "0"\nrequires-python = ">=3.12"\n\n'
                                            '[tool.pytest.ini_options]\npythonpath = ["."]\n')
        shutil.copy(cc.ROOT / cc.COVERAGE_RC, self.root / cc.COVERAGE_RC)
        self.write(f"{API}/cbs/__init__.py", "")
        self.write(f"{API}/cbs/regra.py", self.RULE)
        self.write_api_test(self.API_ONE + self.API_TWO)
        self.write(f"{WEB}/src/dobro.ts", "export function dobro(x: number) {\n  if (x > 1) {\n    return x * 2;\n  }\n  return 0;\n}\n")
        self.write_test(self.ONE + self.TWO)
        self.write(f"{DB}/src/server.ts", "export const porta = 1;\n")
        self.write(f"{DB}/build.mjs", "import { copyFileSync, mkdirSync } from 'node:fs';\nmkdirSync('dist', { recursive: true });\n"
                                      "copyFileSync('src/server.ts', 'dist/server.js');\n")
        self.write(f"{DB}/dist/antigo.js", "export function antigo() {\n  return 1;\n}\n")
        self.write(f"{DB}/test/server.test.mjs", "import test from 'node:test';\nimport { porta } from '../dist/server.js';\n"
                                                 "import '../dist/antigo.js';\ntest('porta', () => { if (porta !== 1) throw new Error(); });\n")

    def write_test(self, cases):
        self.write(f"{WEB}/test/dobro.test.ts", f"import test from 'node:test';\nimport {{ dobro }} from '../src/dobro.ts';\n{cases}")

    def write_api_test(self, cases):
        self.write(f"{API}/tests/test_regra.py", f"from cbs.regra import dobro\n\n\n{cases}")

    def run_checker(self, *args):
        # O uv usa o ambiente já instalado do repositório, sem sincronizar: não baixa nem altera nada.
        env = {**os.environ, "UV_NO_SYNC": "1", "UV_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1",
               "UV_PROJECT_ENVIRONMENT": str(cc.ROOT / "apps/api/.venv")}
        program = "import sys, pathlib, check_coverage as cc; cc.ROOT = pathlib.Path(sys.argv.pop(1)); sys.exit(cc.main())"
        result = subprocess.run([sys.executable, "-c", program, str(self.root), *args], cwd=Path(cc.__file__).parent,
                                env=env, capture_output=True, encoding="utf8", timeout=120)
        return result.returncode, result.stdout + result.stderr

    def test_real_collection_from_creation_to_regression(self):
        code, out = self.run_checker(UPDATE, ACCEPT)
        self.assertEqual(code, 0, out)
        saved = self.baseline.read_text(encoding="utf8")
        self.assertEqual(json.loads(saved)["stacks"], {
            API: {"descobertos": {"cbs/__init__.py": {"linhas": 0, "branches": 0}, "cbs/regra.py": {"linhas": 0, "branches": 0}},
                  "nunca_carregados": []},
            DB: {"descobertos": {"src/server.ts": {"linhas": 0, "branches": 0, "funcoes": 0}}, "nunca_carregados": []},
            WEB: {"descobertos": {"src/dobro.ts": {"linhas": 0, "branches": 0, "funcoes": 0}}, "nunca_carregados": []}})
        code, out = self.run_checker()
        self.assertEqual(code, 0, out)
        self.assertIn("porta", out)  # o resultado dos testes continua na saída
        self.assertIn("dois", out)
        self.assertIn("2 passed", out)

        self.write_test(self.ONE)
        code, out = self.run_checker()
        self.assertEqual(code, 1, out)
        self.assertIn("Piorou: apps/web/src/dobro.ts: linhas 0 -> 2", out)

        self.write_test(self.ONE + "test('falha', () => { throw new Error('x'); });\n")
        code, out = self.run_checker()
        self.assertEqual(code, 1, out)
        self.assertIn("não comparada", out)

        self.write_test(self.ONE + self.TWO)
        self.write(f"{WEB}/src/dobro.ts", "/* node:coverage disable */\nexport function dobro(x: number) {\n  return x;\n}\n")
        code, out = self.run_checker()
        self.assertEqual(code, 2, out)
        self.assertIn("node:coverage", out)
        self.assertEqual(self.baseline.read_text(encoding="utf8"), saved)

    def test_real_api_regressions(self):
        self.write_api_test(self.API_ONE + self.API_TWO)
        self.assertEqual(self.run_checker(UPDATE, ACCEPT)[0], 0)
        saved = self.baseline.read_text(encoding="utf8")

        self.write_api_test(self.API_ONE)
        code, out = self.run_checker()
        self.assertEqual(code, 1, out)
        self.assertIn("Piorou: apps/api/cbs/regra.py: linhas 0 -> 3, branches 0 -> 1", out)

        self.write_api_test(self.API_ONE + self.API_TWO)
        for name in ("nunca.py", "sub/nunca.py"):
            self.write(f"{API}/cbs/{name}", "def f():\n    return 1\n")
        self.write(f"{API}/cbs/regra.py", self.RULE + "\n\ndef escondida(x):  # pragma: no cover\n    return x\n\n\n"
                   "def ramo(x):\n    if x:  # pragma: no branch\n        x = 0\n    return x\n\n\nramo(1)\n")
        code, out = self.run_checker()
        self.assertEqual(code, 1, out)
        self.assertIn("Piorou: apps/api/cbs/regra.py: linhas 0 -> 1, branches 0 -> 1", out)
        for name in ("nunca.py", "sub/nunca.py"):
            self.assertIn(f"Piorou: apps/api/cbs/{name}: arquivo novo que nenhum teste carrega", out)

        for cases, expected in ((self.API_ONE + "def test_falha():\n    assert False\n", 1), ("", 5)):
            self.write_api_test(cases)
            for args in ((), (UPDATE, ACCEPT)):
                code, out = self.run_checker(*args)
                self.assertEqual(code, expected, out)
                self.assertIn("apps/api saiu com", out)
                self.assertNotIn("Piorou", out)
        self.assertEqual(self.baseline.read_text(encoding="utf8"), saved)

    def test_failing_build_stops_before_the_tests(self):
        self.write(f"{DB}/build.mjs", "process.exit(3);\n")
        code, out = self.run_checker(UPDATE, ACCEPT)
        self.assertNotEqual(code, 0, out)
        self.assertNotIn("porta", out)
        self.assertFalse(self.baseline.exists())


if __name__ == "__main__":
    unittest.main()
