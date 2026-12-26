"""Regressões das fronteiras e ciclos da API."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import check_boundaries

ROOT = Path(__file__).resolve().parents[1]
MARK = "valor_sintetico_7731"


class BoundaryCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for app in ("api/cbs", "persistence", "web"):
            (self.root / "apps" / app).mkdir(parents=True)

    def write(self, files):
        base = self.root / "apps/api/cbs"
        for path in sorted(base.rglob("*"), reverse=True):
            path.unlink() if path.is_file() else path.rmdir()
        for name, text in {"__init__.py": "", **files}.items():
            (base / name).parent.mkdir(parents=True, exist_ok=True)
            (base / name).write_text(text, encoding="utf8")

    def check(self, files, debt=()):
        self.write(files)
        return check_boundaries.check(self.root, frozenset(debt))

    def rejects(self, files, *expected, debt=()):
        messages = self.check(files, debt)
        self.assertEqual(len(messages), len(expected), messages)
        for message, part in zip(messages, expected):
            self.assertIn(part, message)
            self.assertNotIn(MARK, message)


class DriverTests(BoundaryCase):
    def test_api_imports_psycopg(self):
        self.rejects({"a.py": "import psycopg\n"}, "Fronteira: apps/api/cbs/a.py:1: ")
        self.rejects({"a.py": f"def f():\n    {MARK} = 1\n    import psycopg\n"}, "Fronteira: apps/api/cbs/a.py:3: ")

    def test_every_driver_and_form(self):
        for name in ("psycopg", "psycopg2", "asyncpg", "pg8000", "sqlalchemy", "sqlmodel", "prisma"):
            for code in (f"import {name}", f"import {name}.x as y", f"from {name} import z", f"from {name}.x import z",
                         f"__import__('{name}')", f"import importlib\nimportlib.import_module('{name}.x')"):
                with self.subTest(code=code):
                    self.rejects({"a.py": code}, "ADR 001 e ADR 009")


class RfbTests(BoundaryCase):
    BASE = {"rfb.py": "OAUTH_ERRORS = 1\nabrir = 2\n", "rfb_download.py": "", "rfb_config.py": ""}

    def test_restricted_modules(self):
        for name in ("rfb", "rfb_download"):
            for code in (f"import cbs.{name}", f"import cbs.{name} as x", f"from cbs import {name}", f"from cbs import {name} as x",
                         f"from cbs.{name} import abrir", f"from . import {name}", f"from .{name} import abrir",
                         f"def f():\n    from cbs.{name} import abrir", f"__import__('cbs.{name}')"):
                with self.subTest(code=code):
                    self.rejects({**self.BASE, "main.py": code}, "SPEC 06D")
        self.rejects({**self.BASE, "rfb_download.py": "from cbs.rfb import abrir"}, "SPEC 06D")

    def test_allowed_importers(self):
        for importer in ("worker.py", "rfb_simulator.py"):
            self.assertEqual(self.check({**self.BASE, importer: "from cbs import rfb, rfb_download"}), [])
        self.assertEqual(self.check({**self.BASE, "rfb.py": "from cbs.rfb_download import x"}), [])
        self.assertEqual(self.check({**self.BASE, "main.py": "from cbs import rfb_config\nimport cbs.rfb_config"}), [])

    def test_credentials_only_use_oauth_errors(self):
        path = "rfb_credenciais.py"
        self.assertEqual(self.check({**self.BASE, path: "from cbs.rfb import OAUTH_ERRORS"}), [])
        for code in ("from cbs.rfb import abrir", "from cbs.rfb import OAUTH_ERRORS, abrir", "from cbs.rfb import *",
                     "import cbs.rfb", "from cbs import rfb", "from cbs.rfb_download import x"):
            with self.subTest(code=code):
                self.rejects({**self.BASE, path: code}, "SPEC 06D")


class CycleTests(BoundaryCase):
    def test_new_cycles(self):
        expected = ("Ciclo novo: cbs.a -> cbs.b", "Ciclo novo: cbs.b -> cbs.a")
        for name, code in {
            "topo": "import cbs.a", "tardio": "def f():\n    from cbs.a import x", "relativo": "from . import a",
            "tipo": "from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from cbs.a import X",
            "reexportação": "from cbs.a import x as x\n__all__ = ['x']", "dinâmico literal": "__import__('cbs.a')",
        }.items():
            with self.subTest(name):
                self.rejects({"a.py": "import cbs.b", "b.py": code}, *expected)
        self.rejects({"a.py": "from cbs import a"}, "Ciclo novo: cbs.a -> cbs.a")
        self.rejects({"a.py": "import cbs.b", "b.py": "import cbs.c", "c.py": "import cbs.a"}, "a -> cbs.b", "b -> cbs.c", "c -> cbs.a")

    def test_debt_is_closed_by_edge(self):
        debt = ("cbs.a -> cbs.b", "cbs.b -> cbs.a")
        pair = {"a.py": "import cbs.b", "b.py": "import cbs.a"}
        self.assertEqual(self.check(pair, debt), [])
        self.rejects({**pair, "b.py": "import cbs.a\nimport cbs.c", "c.py": "import cbs.a"},
                     "Ciclo novo: cbs.b -> cbs.c", "Ciclo novo: cbs.c -> cbs.a", debt=debt)
        self.rejects({**pair, "b.py": ""}, "Dívida resolvida: retire cbs.a -> cbs.b", "Dívida resolvida: retire cbs.b -> cbs.a", debt=debt)


class CoverageTests(BoundaryCase):
    def test_dynamic_target_must_be_literal(self):
        for code in (f"__import__({MARK})", f"import importlib\nimportlib.import_module({MARK})", "import importlib as i\ni.import_module('.a', 'cbs')",
                     f"from importlib import import_module as load\nload({MARK})", "__import__()"):
            with self.subTest(code=code):
                self.rejects({"a.py": code}, "dinâmico")

    def test_unresolved_internal_import(self):
        for code in ("import cbs.nada", "from cbs.nada import x", "from cbs import nada", "from . import nada", "from ... import x"):
            with self.subTest(code=code):
                self.rejects({"a.py": code}, "apps/api/cbs/a.py:1: import interno que não resolve")

    def test_unknown_files_apps_and_empty_stack(self):
        self.rejects({"a.pyx": ""}, "apps/api/cbs/a.pyx")
        (self.root / "apps/novo").mkdir()
        self.rejects({}, "apps/novo")
        (self.root / "apps/novo").rmdir()
        self.write({})
        (self.root / "apps/api/cbs/__init__.py").unlink()
        self.assertEqual(len(check_boundaries.check(self.root, frozenset())), 1)

    def test_valid_tree(self):
        self.assertEqual(self.check({
            "a.py": "# import psycopg\n'''from cbs import rfb'''\nx = 'import sqlalchemy'\nimport json, httpx\nfrom cbs import b, VERSAO\nfrom .sub import c\n",
            "__init__.py": "VERSAO = 1\n", "b.py": "", "sub/__init__.py": "", "sub/c.py": "from ..b import x\nfrom . import d\n", "sub/d.py": "",
        }), [])


class ProcessTests(BoundaryCase):
    def run_copy(self, files):
        self.write(files)
        (self.root / "harness").mkdir(exist_ok=True)
        shutil.copy(check_boundaries.__file__, self.root / "harness/check_boundaries.py")
        return subprocess.run([sys.executable, str(self.root / "harness/check_boundaries.py")], capture_output=True, text=True)

    def test_exit_codes(self):
        real = subprocess.run([sys.executable, check_boundaries.__file__], capture_output=True, text=True)
        self.assertEqual(real.returncode, 0, real.stderr)
        self.assertRegex(real.stdout, r"API: \d+ módulos, \d+ arestas, 6 em dívida")
        self.assertEqual(self.run_copy({"a.py": "import psycopg"}).returncode, 1)
        for name, content in {"sintaxe": f"def {MARK}(", "nulo": f"{MARK}\0"}.items():
            with self.subTest(name):
                broken = self.run_copy({"a.py": content})
                self.assertEqual(broken.returncode, 2)
                self.assertIn("Bloqueio técnico: apps/api/cbs/a.py", broken.stderr)
                self.assertNotIn(MARK, broken.stdout + broken.stderr)

    def test_real_repository(self):
        self.assertEqual(check_boundaries.check(ROOT), [])


if __name__ == "__main__":
    unittest.main()
