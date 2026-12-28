"""Contrato de harness/gate.py: etapas, ordem, códigos de saída, linha de comando e uso pela CI.

Fica no gate `qualidade` de propósito: aqui se confere que `seguranca` não perdeu etapas, e
test_check_threat_model.py (em `seguranca`) confere que este arquivo continua em `qualidade`.
"""
import contextlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import check_coverage
import gate

PY = sys.executable
UV = ["uv", "run", "--locked", "--project", "apps/api"]
BASELINE_SECURITY = [
    [PY, "harness/test_security.py"],
    [PY, "harness/scan_secrets.py"],
    [*UV, "ruff", "check", "--select", "S", "apps/api/cbs"],
    ["uv", "audit", "--locked", "--project", "apps/api"],
    ["npm", "audit", "--audit-level=high"],
]
THREAT_MODEL_STAGES = [
    [PY, "harness/test_check_threat_model.py"],
    [PY, "harness/check_threat_model.py"],
    [PY, "harness/check_threat_model.py", "--run-tests"],
]
BASELINE_QUALITY = [
    [PY, "harness/verify.py"],
    [PY, "harness/test_verify.py"],
    [PY, "harness/test_check_docs.py"],
    [PY, "harness/test_check_acceptance.py"],
    [PY, "harness/test_check_skills.py"],
    [PY, "harness/test_check_design.py"],
    [PY, "harness/test_backup_restauracao.py"],
    ["node", "--test", "harness/test_policy.mjs"],
    ["node", "--test", "harness/test_hooks.mjs"],
    ["node", "--test", "harness/test_claude_hooks.mjs"],
    [*UV, "ruff", "check", "apps/api"],
    ["npm", "run", "check:persistence"],
    ["npm", "run", "build", "-w", "@cbs/persistence"],
    # As suítes da API, da persistência e da web rodam dentro de check_coverage.py (H1.4B e H1.4D); ver CoverageStageTests.
    [PY, "harness/check_coverage.py"],
    ["npm", "run", "build:web"],
]


def workflow():
    """Texto do ci.yml e o trecho de cada job. Leitura textual: a harness não depende de biblioteca YAML."""
    text = (gate.ROOT / ".github/workflows/ci.yml").read_text(encoding="utf8")
    parts = re.split(r"(?m)^  (\S+?):.*\n", text.split("\njobs:\n")[1])
    return text, dict(zip(parts[1::2], parts[2::2], strict=True))


class StageListTests(unittest.TestCase):
    def test_five_original_security_stages_keep_their_order(self):
        self.assertEqual([stage for stage in gate.SECURITY if stage in BASELINE_SECURITY], BASELINE_SECURITY)

    def test_original_quality_stages_keep_their_order(self):
        self.assertEqual([stage for stage in gate.QUALITY if stage in BASELINE_QUALITY], BASELINE_QUALITY)

    def test_threat_model_stages_run_before_ruff_and_audits(self):
        tests, scan, ruff, uv_audit, npm_audit = BASELINE_SECURITY
        unit, static, run = THREAT_MODEL_STAGES
        self.assertEqual(gate.SECURITY, [tests, scan, unit, static, ruff, run, uv_audit, npm_audit])

    def test_this_file_is_a_quality_stage(self):
        self.assertIn([PY, "harness/test_gate.py"], gate.QUALITY)

    def test_state_tests_are_a_quality_stage(self):
        self.assertIn([PY, "harness/test_check_state.py"], gate.QUALITY)

    def test_boundary_stages_follow_the_prisma_client_generation(self):
        start = gate.QUALITY.index(["npm", "run", "check:persistence"]) + 1
        self.assertEqual(gate.QUALITY[start:start + 4], [
            [PY, "harness/test_check_boundaries.py"],
            [PY, "harness/check_boundaries.py"],
            ["node", "--test", "harness/test_check_boundaries.mjs"],
            ["node", "harness/check_boundaries.mjs"],
        ])


class CoverageStageTests(unittest.TestCase):
    """check_coverage.py substitui o pytest da API e o `npm run test` das outras duas stacks: precisa rodar as três."""

    def test_coverage_stages_run_after_the_build_and_before_the_web_build(self):
        start = gate.QUALITY.index(["npm", "run", "build", "-w", "@cbs/persistence"]) + 1
        self.assertEqual(gate.QUALITY[start:], [
            [PY, "harness/test_check_coverage.py"],
            [PY, "harness/check_coverage.py"],
            ["npm", "run", "build:web"],
        ])

    def test_api_suite_runs_only_inside_the_coverage_stage(self):
        self.assertEqual([stage for stage in gate.QUALITY if "pytest" in stage], [])

    def test_coverage_stage_runs_every_test_file_of_the_three_stacks(self):
        calls = []

        def run(command, **options):
            calls.append((options["cwd"], command[1:]))
            return subprocess.CompletedProcess(command, 0)

        with (mock.patch.object(check_coverage.subprocess, "run", run), contextlib.redirect_stdout(io.StringIO())):
            for stack in check_coverage.STACKS:
                self.assertEqual(check_coverage.run_suite(gate.ROOT, stack, Path("relatorio")), 0)
        database, web = gate.ROOT / "apps/persistence", gate.ROOT / "apps/web"
        self.assertEqual([folder for folder, _ in calls], [gate.ROOT, gate.ROOT, database, database, web])
        self.assertEqual(calls[0][1], [*UV[1:], "coverage", "run", "--rcfile=harness/coverage.rc", "-m", "pytest", "-q",
                                       "apps/api/tests"])
        self.assertEqual(calls[1][1][:len(UV) + 1], [*UV[1:], "coverage", "json"])
        self.assertEqual(calls[2][1], ["run", "build"])
        named = json.loads((database / "package.json").read_text(encoding="utf8"))["scripts"]["test"].split()[6:]
        for (_, command), files in ((calls[3], named), (calls[4], [f"test/{path.name}" for path in sorted((web / "test").glob("*.test.ts"))])):
            self.assertEqual(command[0], "--test")
            self.assertGreater(len(files), 10)
            self.assertEqual(command[-len(files):], files)

    def test_ci_uses_the_exact_node_version_of_the_baseline(self):
        text, jobs = workflow()
        version = json.loads((gate.ROOT / check_coverage.BASELINE).read_text(encoding="utf8"))["node"]
        self.assertEqual(set(re.findall(r"(?m)^\s+node-version: '(.*)'$", text)), {version})
        for name, job in jobs.items():
            self.assertEqual(job.count("node-version: "), job.count("actions/setup-node@"), name)
        self.assertRegex(version, r"^\d+\.\d+\.\d+$")


class MainTests(unittest.TestCase):
    """main() em memória: nenhuma etapa real é executada."""

    def call(self, name, codes=(), missing=()):
        calls = []

        def run(command, cwd):
            self.assertEqual(cwd, gate.ROOT)
            calls.append(command)
            return subprocess.CompletedProcess(command, codes[len(calls) - 1] if len(calls) <= len(codes) else 0)

        out, err = io.StringIO(), io.StringIO()
        with (mock.patch.object(gate.subprocess, "run", run),
              mock.patch.object(gate.shutil, "which", lambda program: None if program in missing else program),
              mock.patch.object(sys, "argv", ["gate.py", name]),
              contextlib.redirect_stdout(out), contextlib.redirect_stderr(err)):
            code = gate.main()
        return code, calls, out.getvalue(), err.getvalue()

    def test_every_stage_runs_in_order_and_success_is_zero(self):
        for name, stages in (("qualidade", gate.QUALITY), ("seguranca", gate.SECURITY)):
            code, calls, out, _ = self.call(name)
            self.assertEqual((code, calls), (0, stages))
            self.assertIn(f"Gate {name} aprovado.", out)

    def test_stops_at_first_failure_and_returns_its_code(self):
        for failing in (1, 2, 101):
            code, calls, out, _ = self.call("seguranca", codes=(0, 0, failing))
            self.assertEqual((code, calls), (failing, gate.SECURITY[:3]))
            self.assertNotIn("aprovado", out)

    def test_missing_program_is_code_two_with_its_name(self):
        code, calls, out, err = self.call("seguranca", missing=("uv",))
        self.assertEqual(code, 2)
        self.assertEqual(err, "Dependência ausente: uv\n")
        self.assertTrue(all(call[0] == PY for call in calls))
        self.assertNotIn("aprovado", out)


class ProcessTests(unittest.TestCase):
    """O gate.py real, copiado para uma raiz temporária com etapas de mentira: prova o código que a CI recebe."""

    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.log = self.root / "etapas.log"
        (self.root / "harness").mkdir()
        shutil.copy(gate.__file__, self.root / "harness/gate.py")
        for command in [*gate.QUALITY, *gate.SECURITY]:
            if command[0] == PY:
                self.stage(command[1], 0)

    def stage(self, relative, code):
        (self.root / relative).write_text(
            "import os, sys\n"
            f"open(os.environ['ETAPAS'], 'a').write({relative!r} + '\\n')\n"
            f"sys.exit({code})\n", encoding="utf8")

    def run_gate(self, *args):
        # PATH vazio: `uv` e `npm` ficam ausentes, então nada da máquina é executado.
        env = {**os.environ, "PATH": str(self.root / "sem-programas"), "ETAPAS": str(self.log)}
        return subprocess.run([PY, str(self.root / "harness/gate.py"), *args], env=env, capture_output=True, text=True,
                              timeout=60)

    def test_stage_code_reaches_the_process_and_stops_the_gate(self):
        for code in (1, 2, 7):
            self.log.unlink(missing_ok=True)
            self.stage("harness/scan_secrets.py", code)
            result = self.run_gate("seguranca")
            self.assertEqual(result.returncode, code, result.stderr)
            self.assertEqual(self.log.read_text().split(), ["harness/test_security.py", "harness/scan_secrets.py"])
            self.assertNotIn("aprovado", result.stdout)

    def test_failing_threat_model_fails_the_process(self):
        self.stage("harness/check_threat_model.py", 1)
        result = self.run_gate("seguranca")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.log.read_text().split()[-1], "harness/check_threat_model.py")

    def test_missing_program_is_code_two(self):
        result = self.run_gate("seguranca")
        self.assertEqual(result.returncode, 2)
        self.assertIn("Dependência ausente: uv", result.stderr)

    def test_command_line_accepts_only_the_two_gates(self):
        for args in ((), ("outro",), ("qualidade", "seguranca")):
            result = self.run_gate(*args)
            self.assertEqual(result.returncode, 2, args)
            self.assertIn("usage:", result.stderr)
        self.assertFalse(self.log.exists())


class WorkflowTests(unittest.TestCase):
    """A CI precisa chamar os dois gates reais, o `test:db` e os smokes, sem etapa que esconda falha."""

    def setUp(self):
        self.text, self.jobs = workflow()

    def test_ci_has_exactly_the_known_jobs(self):
        self.assertEqual(set(self.jobs), {"gates", "smoke", "banco", "smoke-gravados"})

    def test_ci_runs_both_gates_and_docker_waits_for_them(self):
        gates, smoke = self.jobs["gates"], self.jobs["smoke"]
        self.assertRegex(gates, r"(?m)^        gate: \[qualidade, seguranca\]$")
        self.assertRegex(gates, r"(?m)^      - run: python harness/gate\.py \$\{\{ matrix\.gate \}\}$")
        self.assertRegex(gates, r"(?m)^          python-version: '3\.12'$")
        self.assertRegex(smoke, r"(?m)^    needs: gates$")
        self.assertNotIn("continue-on-error", self.text)
        self.assertNotRegex(gates, r"(?m)^\s+(- )?if:")

    def test_database_job_runs_test_db_in_parallel_on_the_local_image(self):
        job = self.jobs["banco"]
        image = r"(?m)^\s+image: (\S+)$"
        compose = (gate.ROOT / "compose.test.yaml").read_text(encoding="utf8")
        self.assertEqual(re.findall(image, job), re.findall(image, compose))
        self.assertRegex(job, r"(?m)^      CBS_TEST_DATABASE_URL: postgresql://\S+@127\.0\.0\.1:55432/cbs_test$")
        self.assertNotIn("needs:", job)
        runs = re.findall(r"(?m)^      - run: (.+)$", job)
        self.assertLess(runs.index("npm run generate -w @cbs/persistence"), runs.index("npm run test:db -w @cbs/persistence"))

    def test_stored_data_smoke_has_its_own_stack(self):
        # O simulador aceita 2 aberturas de DEBITOS por dia por ambiente, e o smoke_rfb.py já usa as duas.
        def smokes(name):
            return re.findall(r"(?m)^        run: python3 harness/(smoke_.+)$", self.jobs[name])

        self.assertEqual(smokes("smoke"), ["smoke_conciliacao.py http://127.0.0.1:8080", "smoke_rfb.py http://127.0.0.1:8080"])
        self.assertEqual(smokes("smoke-gravados"), ["smoke_conciliacao.py http://127.0.0.1:8080 --dados-gravados"])
        self.assertEqual(self.text.count("--dados-gravados"), 1)
        self.assertRegex(self.jobs["smoke-gravados"], r"(?m)^    needs: gates$")

    def test_ci_keeps_its_protections(self):
        self.assertEqual(self.text.count("permissions:"), 1)
        self.assertIn("\npermissions:\n  contents: read\njobs:\n", self.text)
        self.assertRegex(self.jobs["gates"], r"(?m)^      fail-fast: false$")
        self.assertEqual(re.findall(r"(?m)^\s+(?:- )?if:.*\n.*$", self.text),
                         ["      - if: always()\n        run: docker compose down -v"] * 2)
        for action in re.findall(r"uses:\s*(\S+)", self.text):
            self.assertTrue(action.startswith("actions/"), action)
        for name, job in self.jobs.items():
            self.assertRegex(job, r"(?m)^    timeout-minutes: \d+$", name)


if __name__ == "__main__":
    unittest.main()
