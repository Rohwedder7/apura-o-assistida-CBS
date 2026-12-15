"""Regressões do inventário de fases e do índice docs/specs usado pelo preflight."""
from pathlib import Path
import re
import tempfile
import unittest

import verify

SPEC_BODY = "# SPEC\n\n## Implementação\n\n1. Passo.\n\n## Critérios de aceite\n\n- [ ] Critério sintético.\n\n## Passagem para a próxima etapa\n"
PHASE_FILES = [
    "SPEC-00-baseline.md", "SPEC-01A-persistencia.md", "SPEC-01B-jobs.md", "SPEC-02A-consulta-rfb.md",
    "SPEC-03A-leitura-sap.md", "SPEC-04A-motor-debitos.md", "SPEC-05A-tela-piloto.md",
    "SPEC-06A-acessos.md", "SPEC-07-darf-opcional.md",
]


class PhaseInventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.specs = Path(self.temp.name)
        for name in PHASE_FILES:
            (self.specs / name).write_text(SPEC_BODY, encoding="utf8")

    def tearDown(self):
        self.temp.cleanup()

    def test_accepts_eight_phases_with_lettered_deliveries(self):
        phases = verify.verify_phases(self.specs)
        self.assertEqual(list(phases), [f"{n:02d}" for n in range(8)])
        self.assertEqual(phases["01"], ["SPEC-01A-persistencia.md", "SPEC-01B-jobs.md"])

    def test_missing_phase_fails_with_phase_number(self):
        (self.specs / "SPEC-03A-leitura-sap.md").unlink()
        with self.assertRaisesRegex(ValueError, r"Fase ausente em docs/specs: 03"):
            verify.verify_phases(self.specs)

    def test_legacy_header_is_rejected(self):
        (self.specs / "SPEC-02A-consulta-rfb.md").write_text(
            SPEC_BODY.replace("## Critérios de aceite", "## Aceite"), encoding="utf8"
        )
        with self.assertRaisesRegex(ValueError, r"SPEC inválida: SPEC-02A-consulta-rfb.md sem o cabeçalho '## Critérios de aceite'"):
            verify.verify_phases(self.specs)

    def test_header_without_items_is_rejected(self):
        (self.specs / "SPEC-04A-motor-debitos.md").write_text(
            "# SPEC\n\n## Critérios de aceite\n\n## Passagem\n\n- item de outra seção\n", encoding="utf8"
        )
        with self.assertRaisesRegex(ValueError, r"SPEC-04A-motor-debitos.md sem itens em"):
            verify.verify_phases(self.specs)

    def test_invalid_name_or_phase_number_is_rejected(self):
        for name in ("SPEC-08-extra.md", "SPEC-1-curto.md", "SPEC-02a-minusculo.md"):
            path = self.specs / name
            path.write_text(SPEC_BODY, encoding="utf8")
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, rf"SPEC inválida: {name}"):
                verify.verify_phases(self.specs)
            path.unlink()

    def test_duplicate_delivery_id_is_rejected(self):
        (self.specs / "SPEC-01A-outra.md").write_text(SPEC_BODY, encoding="utf8")
        with self.assertRaisesRegex(ValueError, "SPEC duplicada para 01A"):
            verify.verify_phases(self.specs)

    def test_index_must_link_every_spec_and_reference(self):
        (self.specs / "referencias").mkdir()
        for name in ("PRD.md", "SPEC.md", "BND.md", "referencias/aceite-e-operacao.md"):
            (self.specs / name).write_text("# doc\n", encoding="utf8")
        links = [*PHASE_FILES, "PRD.md", "SPEC.md", "BND.md", "referencias/aceite-e-operacao.md"]
        index = self.specs / "README.md"
        index.write_text("\n".join(f"- [{name}]({name})" for name in links), encoding="utf8")
        verify.verify_spec_index(self.specs)
        index.write_text("\n".join(f"- [{name}]({name})" for name in links if name != "SPEC-05A-tela-piloto.md"), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "SPEC-05A-tela-piloto.md"):
            verify.verify_spec_index(self.specs)
        index.unlink()
        with self.assertRaisesRegex(ValueError, "Índice ausente"):
            verify.verify_spec_index(self.specs)

    def test_repository_specs_cover_all_phases(self):
        phases = verify.verify_phases(verify.ROOT / "docs/specs")
        self.assertEqual(len(phases), 8)
        index = (verify.ROOT / "docs/specs/README.md").read_text(encoding="utf8")
        linked = re.findall(r"\]\((SPEC-[^/)]+\.md)\)", index)
        self.assertCountEqual(linked, [name for names in phases.values() for name in names])
        verify.verify_spec_index(verify.ROOT / "docs/specs")


if __name__ == "__main__":
    unittest.main()
