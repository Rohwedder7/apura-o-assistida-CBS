"""Regressões do verificador do modelo de ameaças. Raízes temporárias e dados sintéticos."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import check_threat_model as ctm
import gate

# Piso repetido de propósito: tirar um controle da constante também exige mudar este arquivo.
REQUIRED_IDS = {f"G{number}" for number in range(1, 25)}
MINIMUM_PYTEST_NODES = 28

API = "apps/api/tests/test_a.py::test_api"
API_TWO = "apps/api/tests/test_a.py::test_outro"
UNIT = "harness/test_security.py::test_unidade"
NODE = "apps/persistence/test/a.test.mjs::nome com espaço, vírgula"
DB = "apps/persistence/test/b.db.test.mjs::histórico"
WEB = "apps/web/test/w.test.ts::selo"
SMOKE = "harness/smoke_x.py"
REFERENCE = "SPEC 01A; ADR 001 D1"
REQUIRED = {"G1": (API,), "G2": (UNIT, NODE), "G3": (DB,), "G4": (API_TWO, SMOKE)}
ROWS = {
    "G1": ("seguranca", "vigente", (API,)),
    "G2": ("seguranca, qualidade", "vigente", (UNIT, NODE)),
    "G3": ("manual", "vigente", (DB,)),
    "G4": ("seguranca, manual", "vigente", (API_TWO, SMOKE)),
    "G5": ("qualidade", "vigente", (WEB,)),
    "G6": ("—", "lacuna", ()),
}


def table_row(identifier, gates, state, evidence):
    cell = "<br>".join(f"`{item}`" for item in evidence) or "—"
    return f"| {identifier} | Comportamento | {REFERENCE} | Papel | {cell} | {gates} | {state} |"


def document(rows=ROWS, surfaces="Entrada coberta por G1 e G6.", sections=ctm.SECTIONS, extra=""):
    parts = ["# Modelo", ctm.FORMAT_MARKER]
    for name in sections:
        body = "Texto."
        if name == "Surfaces":
            body = surfaces
        elif name == "Global invariants":
            header = "| " + " | ".join(ctm.COLUMNS) + " |"
            body = "\n".join([header, "|" + " --- |" * len(ctm.COLUMNS),
                              *(table_row(key, *value) for key, value in rows.items())])
        parts += [f"## {name}", body]
    return "\n\n".join(parts) + "\n" + extra


class Workspace(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.write("THREAT-MODEL.md", document())
        self.write("apps/api/pyproject.toml", "[tool.pytest.ini_options]\n")
        self.write("apps/api/tests/test_a.py", "def test_api():\n    pass\n\n\ndef test_outro():\n    pass\n")
        self.write("harness/test_security.py",
                   "import unittest\n\n\nclass A(unittest.TestCase):\n    def test_unidade(self):\n        pass\n")
        self.write("harness/smoke_x.py", "")
        self.write("docs/specs/SPEC-01A-sintetica.md", "# SPEC\n")
        self.write("docs/decisions/001-sintetica.md", "- **D1 · Regra.** Texto.\n- **D2 · Outra.** Cita D7.\n")
        self.scripts(test="node --test test/a.test.mjs", db="node --test test/b.db.test.mjs")
        self.write("apps/persistence/test/a.test.mjs", 'test("nome com espaço, vírgula", () => {});\n')
        self.write("apps/persistence/test/b.db.test.mjs", 'describe("histórico", () => {});\n')
        self.write("apps/web/test/w.test.ts", 'test("selo", () => {});\n')

    def write(self, relative, body):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body if isinstance(body, bytes) else body.encode())
        return path

    def scripts(self, test, db):
        self.write("apps/persistence/package.json", json.dumps({"scripts": {"test": test, "test:db": db}}))

    def run_main(self, *args, required=REQUIRED):
        """main() com a raiz temporária; devolve o código e tudo o que foi impresso."""
        out = io.StringIO()
        with (mock.patch.object(ctm, "ROOT", self.root), mock.patch.object(ctm, "REQUIRED_CONTROLS", required),
              contextlib.redirect_stdout(out), contextlib.redirect_stderr(out)):
            code = ctm.main(list(args))
        return code, out.getvalue()

    def assert_policy(self, text, *args):
        code, out = self.run_main(*args)
        self.assertEqual(code, 1, out)
        self.assertIn("Falha de política", out)
        self.assertIn(text, out)
        return out

    def assert_blocked(self, text, *args):
        code, out = self.run_main(*args)
        self.assertEqual(code, 2, out)
        self.assertIn("Bloqueio técnico", out)
        self.assertIn(text, out)
        return out

    def rows(self, **changes):
        self.write("THREAT-MODEL.md", document({**ROWS, **changes}))


class DocumentTests(Workspace):
    def test_valid_document_passes_and_is_not_an_approval(self):
        code, out = self.run_main()
        self.assertEqual(code, 0, out)
        self.assertIn("G6", out)
        self.assertIn("não representa aprovação humana ou fiscal", out)

    def test_missing_model_is_a_policy_failure(self):
        (self.root / "THREAT-MODEL.md").unlink()
        self.assert_policy("modelo ausente")

    def test_empty_model(self):
        self.write("THREAT-MODEL.md", "")
        self.assert_policy("marcador de formato")

    def test_format_marker_is_required(self):
        self.write("THREAT-MODEL.md", document().replace(ctm.FORMAT_MARKER, ""))
        self.assert_policy("marcador de formato")

    def test_missing_extra_or_reordered_section(self):
        names = list(ctm.SECTIONS)
        for sections in (names[:-2] + names[-1:], [*names, "Extra"], [names[1], names[0], *names[2:]]):
            self.write("THREAT-MODEL.md", document(sections=sections))
            self.assert_policy("seções")

    def test_section_with_only_a_placeholder(self):
        for body in ("", "<!-- preencher -->", "TODO", "### Título\n\n- TBD"):
            self.write("THREAT-MODEL.md", document(surfaces=body))
            self.assert_policy("seção sem conteúdo")

    def test_subheading_followed_by_text_is_content(self):
        self.write("THREAT-MODEL.md", document(surfaces="### Entrada\n\nCoberta por G1."))
        code, out = self.run_main()
        self.assertEqual(code, 0, out)

    def test_more_than_250_lines(self):
        self.write("THREAT-MODEL.md", document(extra="texto\n" * 250))
        self.assert_policy("250 linhas")


class ControlTests(Workspace):
    def test_duplicate_identifier(self):
        row = table_row("G1", *ROWS["G1"])
        self.write("THREAT-MODEL.md", document().replace(row, f"{row}\n{row}"))
        self.assert_policy("G1: ID duplicado")

    def test_malformed_identifier_or_row(self):
        for bad in ("| G01 | a | b | c | — | — | lacuna |", "| X | a | b | c | — | — | lacuna |", "| G9 | a | b |"):
            self.write("THREAT-MODEL.md", document(extra=f"{bad}\n"))
            self.assert_policy("linha da tabela inválida")

    def test_table_header_is_fixed(self):
        self.write("THREAT-MODEL.md", document().replace("| Estado |", "| Situação |"))
        self.assert_policy("cabeçalho")

    def test_empty_reference_or_owner(self):
        self.write("THREAT-MODEL.md", document().replace("| Papel |", "|  |", 1))
        self.assert_policy("G1: coluna vazia")

    def test_unknown_state(self):
        self.rows(G6=("—", "aprovado", ()))
        self.assert_policy("G6: estado desconhecido")

    def test_surface_with_unknown_identifier_or_none(self):
        self.write("THREAT-MODEL.md", document(surfaces="Entrada coberta por G99."))
        self.assert_policy("G99: ID citado não existe")
        self.write("THREAT-MODEL.md", document(surfaces="Entrada sem controle citado."))
        self.assert_policy("Surfaces não cita controle")

    def test_only_active_controls_have_evidence(self):
        self.rows(G5=("—", "vigente", ()))
        self.assert_policy("G5: controle vigente sem evidência")
        for state in ("lacuna", "proposto", "retirado"):
            self.rows(G5=("qualidade", state, (WEB,)))
            self.assert_policy("G5: só controle vigente declara evidência e gate")

    def test_gate_column_must_match_the_evidence_path(self):
        self.rows(G5=("seguranca", "vigente", (WEB,)))
        self.assert_policy("G5: gate diferente do derivado")

    def test_required_control_cannot_be_downgraded(self):
        self.rows(G1=("—", "lacuna", ()))
        self.assert_policy("G1: controle obrigatório precisa estar vigente")
        self.rows(G1=("seguranca", "vigente", (API_TWO,)))
        self.assert_policy("G1: evidência diferente da exigida")
        self.write("THREAT-MODEL.md", document({key: value for key, value in ROWS.items() if key != "G3"}))
        self.assert_policy("G3: controle obrigatório ausente")


class ReferenceTests(Workspace):
    """Coluna SPEC/ADR do controle G5."""

    def reference(self, cell):
        self.write("THREAT-MODEL.md", document().replace(f"| G5 | Comportamento | {REFERENCE} |",
                                                         f"| G5 | Comportamento | {cell} |"))

    def refused(self, cell, message):
        self.reference(cell)
        return self.assert_policy(f"G5: {message}")

    def test_valid_references(self):
        for cell in ("sem SPEC localizada", "SPEC 01A", "ADR 001", "SPEC 01A; ADR 001", "ADR 001 D1; SPEC 01A",
                     "SPEC 01A (próximas fatias); ADR 001 D1 e D2"):
            self.reference(cell)
            code, out = self.run_main()
            self.assertEqual(code, 0, (cell, out))

    def test_missing_spec_or_adr(self):
        for cell in ("SPEC 99", "SPEC 01", "SPEC 01B", "ADR 999", "SPEC 01A; ADR 999", "SPEC 99; ADR 001"):
            self.refused(cell, "SPEC ou ADR inexistente")

    def test_missing_decision(self):
        # D7 só é mencionada no texto; decisão é a que abre o próprio item.
        for cell in ("ADR 001 D9", "ADR 001 D1 e D7", "ADR 001 D10"):
            self.refused(cell, "decisão inexistente no ADR")

    def test_free_text(self):
        for cell in ("SPEC", "ver a SPEC 01A", "SPEC 01a", "SPEC 1", "ADR 1", "SPEC 01A, ADR 001", "SPEC 01A;", "SPEC 01A D1",
                     "SPEC 01A (outra nota)", "ADR 001 (próximas fatias)", "sem SPEC localizada; ADR 001",
                     "Sem SPEC localizada", "—", "SPEC 01A; ../x"):
            self.refused(cell, "referência SPEC/ADR em formato inválido")

    def test_ambiguous_reference(self):
        self.write("docs/decisions/001-repetida.md", "- **D1 · Regra.**\n")
        self.refused("ADR 001", "SPEC ou ADR com mais de um arquivo")

    def test_reference_through_a_symlink_to_outside(self):
        with tempfile.TemporaryDirectory() as outside:
            target = Path(outside) / "x.md"
            target.write_text("# SPEC\n")
            (self.root / "docs/specs/SPEC-02B-fora.md").symlink_to(target)
            self.refused("SPEC 02B", "SPEC ou ADR inexistente")

    def test_gaps_are_checked_too(self):
        self.write("THREAT-MODEL.md", document().replace(f"| G6 | Comportamento | {REFERENCE} |",
                                                         "| G6 | Comportamento | SPEC 99 |"))
        self.assert_policy("G6: SPEC ou ADR inexistente")

    def test_reference_is_never_echoed(self):
        marker = "gh" + "p_" + "Y" * 36
        for cell in (marker, f"SPEC 01A; {marker}", f"SPEC 01A ({marker})"):
            self.assertNotIn(marker, self.refused(cell, "referência SPEC/ADR em formato inválido"))


class EvidenceTests(Workspace):
    """Referências de um controle não obrigatório (G5), para isolar a regra de cada caminho."""

    def evidence(self, text, message, gates="qualidade"):
        self.rows(G5=(gates, "vigente", (text,)))
        return self.assert_policy(f"G5: {message}")

    def test_missing_file_or_test(self):
        self.evidence("apps/api/tests/test_z.py::test_api", "arquivo inexistente")
        self.evidence("apps/api/tests/test_a.py::test_z", "teste ausente")
        self.evidence("apps/web/test/w.test.ts::outro", "teste ausente")
        self.evidence("apps/web/test/w.test.ts", "evidência sem nome de teste")
        self.write("docs/x.md", "texto")
        self.evidence("docs/x.md::a", "tipo de evidência não aceito")

    def test_path_outside_the_repository(self):
        self.evidence("../fora/test_a.py::test_api", "caminho fora do repositório")
        self.evidence("apps/api/tests/../../../../x.py::test_api", "caminho fora do repositório")
        self.evidence("/etc/hosts::test_api", "caminho fora do repositório")

    def test_symlink_to_outside(self):
        with tempfile.TemporaryDirectory() as outside:
            target = Path(outside) / "test_b.py"
            target.write_text("def test_api():\n    pass\n")
            (self.root / "apps/api/tests/test_b.py").symlink_to(target)
            self.evidence("apps/api/tests/test_b.py::test_api", "caminho fora do repositório")

    def test_reserved_path_is_refused_even_through_a_symlink(self):
        # Nome montado: a raiz temporária do macOS também fica sob uma pasta com este nome.
        folder = "priv" + "ate"
        self.evidence(f"{folder}/test_a.py::test_api", "caminho reservado")
        self.write(f"{folder}/test_c.py", "def test_api():\n    pass\n")
        (self.root / "apps/api/tests/test_c.py").symlink_to(self.root / folder / "test_c.py")
        self.evidence("apps/api/tests/test_c.py::test_api", "caminho reservado")

    def test_disabled_python_test(self):
        for body in ("# def test_api():\n#     pass\n",
                     "import pytest\n\n@pytest.mark.skip\ndef test_api():\n    pass\n",
                     "import pytest\n\n@pytest.mark.xfail(reason='x')\ndef test_api():\n    pass\n",
                     "import pytest\npytestmark = pytest.mark.skip\n\ndef test_api():\n    pass\n",
                     "import pytest\n\ndef test_api():\n    pytest.skip('x')\n",
                     "import unittest\n\n@unittest.skip('x')\nclass A(unittest.TestCase):\n    def test_api(self):\n        pass\n",
                     "if False:\n    def test_api():\n        pass\n",
                     "def test_api():\n    pass\n\n\ndef test_api():\n    pass\n",
                     "def test_api(:\n"):
            self.write("apps/api/tests/test_d.py", body)
            self.evidence("apps/api/tests/test_d.py::test_api", "")

    def test_disabled_node_test(self):
        for body in ('// test("selo", () => {});', '/* antigo\ntest("selo", () => {});\n*/', 'test.skip("selo", () => {});',
                     'test.todo("selo");', 'test.only("selo", () => {});', 'describe.skip("x", () => {\n  test("selo", () => {});\n});',
                     'test("selo", { skip: true }, () => {});', 'test("selo", { timeout: 1, todo: true }, () => {});',
                     'test("selo", (t) => { t.skip("x"); });'):
            self.write("apps/web/test/w.test.ts", body)
            self.evidence(WEB, "teste ")

    def test_persistence_file_must_be_in_the_package_script(self):
        self.scripts(test="node --test test/outro.test.mjs", db="node --test test/b.db.test.mjs")
        self.assert_policy("G2: arquivo fora das etapas dos gates")

    def test_security_unit_stage_must_stay_in_the_security_gate(self):
        with mock.patch.object(gate, "SECURITY", gate.SECURITY[1:]):
            self.assert_policy("G2: arquivo fora das etapas dos gates")
            self.assert_policy("G2: ", "--run-tests")

    def test_cell_content_is_never_echoed(self):
        marker = "gh" + "p_" + "Z" * 36
        for row in ((marker, "vigente", (WEB,)), ("qualidade", marker, (WEB,)), ("qualidade", "vigente", (marker,)),
                    ("qualidade", "vigente", (f"apps/api/tests/{marker}.py::{marker}",))):
            self.rows(G5=row)
            self.assertNotIn(marker, self.assert_policy("G5"))
        self.write("THREAT-MODEL.md", document(extra=f"| {marker} | a |\n"))
        self.assertNotIn(marker, self.assert_policy("linha da tabela inválida"))
        self.write("THREAT-MODEL.md", document(extra=f"\n## {marker}\n"))
        self.assertNotIn(marker, self.assert_policy("oito seções"))


class TechnicalBlockTests(Workspace):
    def test_unreadable_or_invalid_files(self):
        with mock.patch.object(Path, "read_text", side_effect=PermissionError("detalhe interno")):
            self.assertNotIn("detalhe interno", self.assert_blocked("PermissionError"))
        self.write("THREAT-MODEL.md", b"\xff\xfe\x00")
        self.assert_blocked("UnicodeDecodeError")

    def test_invalid_package_file(self):
        self.write("apps/persistence/package.json", "{")
        self.assert_blocked("package.json")


@contextlib.contextmanager
def silenced():
    """O pytest filho escreve direto no descritor; aqui a saída dele só atrapalha o relatório do gate."""
    real = subprocess.run
    with mock.patch.object(ctm.subprocess, "run",
                           lambda *args, **kwargs: real(*args, **{**kwargs, "stdout": subprocess.DEVNULL,
                                                                  "stderr": subprocess.DEVNULL})):
        yield


class RunTests(Workspace):
    """--run-tests com o pytest real do projeto sobre arquivos temporários."""

    REQUIRED = {"G1": ("apps/api/tests/test_a.py::test_api",), "G2": (UNIT, NODE), "G3": (DB,)}

    def execute(self, body, env=None):
        self.write("apps/api/tests/test_a.py", body)
        with (silenced(), mock.patch.object(ctm, "API_PROJECT", gate.ROOT / "apps/api"),
              mock.patch.dict(os.environ, env or {})):
            return self.run_main("--run-tests", required=self.REQUIRED)

    def test_approved_run_separates_what_was_and_was_not_proved(self):
        body = "import pytest\n\n@pytest.mark.parametrize('v', ['a', 'x[1]'])\ndef test_api(v):\n    pass\n"
        code, out = self.execute(body)
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"Aprovados nesta etapa .*1 testes, 2 casos.*: G1\n")
        self.assertRegex(out, r"harness/test_security\.py.*: G2\n")
        self.assertRegex(out, r"gate qualidade.*: G2\n")
        self.assertRegex(out, r"[Mm]anua.*: G3\n")
        self.assertIn("não representa aprovação humana ou fiscal", out)

    def test_failed_skipped_xfailed_or_missing_test_is_a_policy_failure(self):
        mark = "import pytest\n\n@pytest.mark.{}\ndef test_api():\n    {}\n"
        for body, text in (
            ("def test_api():\n    assert False\n", "caso reprovado"),
            (mark.format("skip", "pass"), "caso pulado"),
            (mark.format("xfail", "assert False"), "caso pulado"),
            (mark.format("xfail", "pass"), "caso reprovado"),
            (mark.format("parametrize('v', [])", "pass").replace("test_api()", "test_api(v)"), "caso pulado"),
            ("def test_outro():\n    pass\n", "código 4"),
        ):
            code, out = self.execute(body)
            self.assertEqual(code, 1, out)
            self.assertIn("Falha de política", out)
            self.assertIn(text, out)

    def test_pytest_variables_are_ignored(self):
        code, out = self.execute("def test_api():\n    pass\n",
                                 {"PYTEST_ADDOPTS": "--co", "PYTEST_PLUGINS": "modulo_inexistente"})
        self.assertEqual(code, 0, out)

    def test_interrupted_pytest_is_a_technical_block(self):
        code, out = self.execute("raise KeyboardInterrupt\n")
        self.assertEqual(code, 2, out)
        self.assertIn("Bloqueio técnico", out)

    def fake_run(self, returncode, xml=None):
        def run(command, **_kwargs):
            if xml is not None:
                option = next(item for item in command if item.startswith("--junitxml="))
                Path(option.split("=", 1)[1]).write_text(xml)
            return subprocess.CompletedProcess(command, returncode)
        with mock.patch.object(ctm.subprocess, "run", run), mock.patch.object(ctm.shutil, "which", lambda name: name):
            return self.run_main("--run-tests", required=self.REQUIRED)

    def test_success_without_executed_case_is_a_policy_failure(self):
        code, out = self.fake_run(0, "<testsuites><testsuite/></testsuites>")
        self.assertEqual(code, 1, out)
        self.assertIn("nenhum caso executado", out)

    def test_exit_codes(self):
        empty = "<testsuites><testsuite/></testsuites>"
        for returncode, xml, expected in ((1, empty, 1), (4, None, 1), (5, empty, 1), (2, empty, 2), (3, empty, 2),
                                          (0, None, 2), (1, None, 2), (0, "<quebrado", 2), (-9, None, 2)):
            code, out = self.fake_run(returncode, xml)
            self.assertEqual(code, expected, (returncode, xml, out))

    def test_missing_uv_is_a_technical_block_with_its_name(self):
        with mock.patch.object(ctm.shutil, "which", lambda _name: None):
            self.assert_blocked("Dependência ausente: uv", "--run-tests")


class RepositoryTests(unittest.TestCase):
    def test_required_controls_floor(self):
        self.assertEqual(set(ctm.REQUIRED_CONTROLS), REQUIRED_IDS)
        self.assertTrue(all(ctm.REQUIRED_CONTROLS.values()))
        self.assertGreaterEqual(len(ctm.pytest_nodes(ctm.REQUIRED_CONTROLS)), MINIMUM_PYTEST_NODES)

    def test_repository_model_is_valid(self):
        self.assertEqual(ctm.check(gate.ROOT, ctm.REQUIRED_CONTROLS), [])

    def test_gate_contract_test_stays_in_the_quality_gate(self):
        self.assertIn([sys.executable, "harness/test_gate.py"], gate.QUALITY)


if __name__ == "__main__":
    # Sem isto a falta de uv viraria reprovação (1), quando é bloqueio de ambiente (2), como nas demais etapas.
    if shutil.which("uv") is None:
        print("Dependência ausente: uv", file=sys.stderr)
        sys.exit(2)
    unittest.main()
