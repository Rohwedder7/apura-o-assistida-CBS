"""Regressões do registro declarativo dos testes de aceite AT-01..AT-21."""
import json
from pathlib import Path
import tempfile
import unittest

import check_acceptance

SOURCE = """# Testes e operação

| Teste | RF | Preparação e ação | Resultado a demonstrar |
| --- | --- | --- | --- |
| AT-01 Contexto | RF-01 | Ação sintética | Resultado |
| AT-02 Equivalência | RF-02, RF-03 | Ação sintética | Resultado |
"""


class AcceptanceRegistryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / "docs/specs/referencias/aceite-e-operacao.md"
        self.source.parent.mkdir(parents=True)
        self.source.write_text(SOURCE, encoding="utf8")
        self.registry = self.root / "docs/specs/referencias/aceite-registro.json"
        self.entries = [
            {"id": "AT-01", "titulo": "Contexto", "rf": ["RF-01"], "status": "pendente", "teste": None},
            {"id": "AT-02", "titulo": "Equivalência", "rf": ["RF-02", "RF-03"], "status": "pendente", "teste": None},
        ]

    def tearDown(self):
        self.temp.cleanup()

    def check(self):
        self.registry.write_text(json.dumps({
            "version": 1,
            "source": "docs/specs/referencias/aceite-e-operacao.md",
            "tests": self.entries,
        }), encoding="utf8")
        return check_acceptance.verify(self.root, self.registry, expected_count=2)

    def write_test(self, relative: str, body: str) -> None:
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf8")

    def test_all_pending_is_informative_success(self):
        summary = self.check()
        self.assertEqual(summary, {"pendente": 2, "implementado": 0, "validado": 0})

    def test_implemented_without_test_fails(self):
        self.entries[0]["status"] = "implementado"
        with self.assertRaisesRegex(ValueError, "AT-01 marcado como implementado sem arquivo de teste"):
            self.check()

    def test_validated_with_missing_test_file_fails(self):
        self.entries[1].update(status="validado", teste="apps/api/tests/test_inexistente.py")
        with self.assertRaisesRegex(ValueError, "AT-02 aponta para teste inexistente"):
            self.check()

    def test_implemented_test_must_be_test_file_that_cites_the_id(self):
        self.write_test("docs/nota.md", "AT-01\n")
        self.entries[0].update(status="implementado", teste="docs/nota.md")
        with self.assertRaisesRegex(ValueError, "AT-01 aponta para arquivo que não é teste"):
            self.check()
        self.write_test("apps/api/tests/test_contexto.py", "def test_x():\n    pass\n")
        self.entries[0]["teste"] = "apps/api/tests/test_contexto.py"
        with self.assertRaisesRegex(ValueError, "não cita AT-01"):
            self.check()
        self.write_test("apps/api/tests/test_contexto.py", "def test_at_01():\n    \"\"\"AT-01 sintético.\"\"\"\n")
        self.assertEqual(self.check()["implementado"], 1)

    def test_test_path_cannot_escape_repository(self):
        self.entries[0].update(status="implementado", teste="../test_fora.py")
        with self.assertRaisesRegex(ValueError, "AT-01 aponta para teste fora do repositório"):
            self.check()

    def test_unknown_status_fails(self):
        self.entries[0]["status"] = "concluido"
        with self.assertRaisesRegex(ValueError, "AT-01 com status inválido"):
            self.check()

    def test_inventory_drift_fails(self):
        removed = self.entries.pop()
        with self.assertRaisesRegex(ValueError, "Inventário AT divergente"):
            self.check()
        self.entries.append(dict(removed, titulo="Outro título"))
        with self.assertRaisesRegex(ValueError, "AT-02 diverge da matriz"):
            self.check()

    def test_expected_count_is_enforced(self):
        self.source.write_text(SOURCE.rsplit("| AT-02", 1)[0], encoding="utf8")
        self.entries.pop()
        with self.assertRaisesRegex(ValueError, "esperados 2"):
            self.check()

    def test_repository_registry_has_21_tests_and_implemented_evidence_is_explicit(self):
        registry = json.loads(check_acceptance.REGISTRY.read_text(encoding="utf8"))
        self.assertEqual([entry["id"] for entry in registry["tests"]], [f"AT-{n:02d}" for n in range(1, 22)])
        # SPEC 02A/02B/02C/03A/03B: estes ATs têm evidência de software; nada é `validado` sem ambiente autorizado.
        status = {entry["id"]: entry["status"] for entry in registry["tests"]}
        self.assertEqual(
            [identifier for identifier, value in status.items() if value != "pendente"],
            ["AT-02", "AT-03", "AT-04", "AT-05", "AT-06", "AT-07", "AT-08", "AT-12", "AT-13", "AT-14", "AT-17", "AT-19", "AT-20"],
        )
        self.assertEqual(
            (status["AT-05"], status["AT-06"], status["AT-08"], status["AT-14"], status["AT-19"]), ("implementado",) * 5
        )
        # SPEC 03A/03B: leitura, pré-validação e promoção SAP com layout sintético (AT-02, AT-03, AT-04). AT-21
        # (ajustes e arredondamento, regra fiscal) continua pendente: só a parcela de leitura existe.
        self.assertEqual((status["AT-02"], status["AT-03"], status["AT-04"]), ("implementado",) * 3)
        self.assertEqual(status["AT-21"], "pendente")
        # SPEC 04A-1/04A-2a: motor puro e run persistido com evidência sintética e cobertura injetada. Débitos (AT-09),
        # identidade/pista de PA (AT-10) e ajustes/estorno (AT-21) continuam pendentes: faltam ponteiro da linha SAP,
        # pista de competência, adaptador sobre fatos persistidos, cobertura real e regra fiscal de sinal.
        self.assertEqual((status["AT-09"], status["AT-10"], status["AT-21"]), ("pendente",) * 3)
        # SPEC 04C: composição por DARF e sequencial, RAD nas duas perspectivas e PCONT sem chave, com dados sintéticos.
        self.assertEqual(status["AT-12"], "implementado")
        # SPEC 04D-2: proposta, aceite por outra pessoa, conflito de revisão e valor calculado intacto.
        self.assertEqual(status["AT-13"], "implementado")
        # SPEC 05B: exportação com o filtro da tela (AT-17) e do indicador ao registro da causa e de volta à mesma página (AT-20).
        self.assertEqual((status["AT-17"], status["AT-20"]), ("implementado",) * 2)
        self.assertEqual(check_acceptance.verify(), {"pendente": 8, "implementado": 13, "validado": 0})


if __name__ == "__main__":
    unittest.main()
