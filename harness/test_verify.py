"""Regressões do inventário de fases, do índice docs/specs e do contrato dos agentes usados pelo preflight."""
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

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


CONTRACT = {
    "Scout": "fase e objetivo; fatos com caminho e símbolo; hipóteses; riscos; lacunas; dados necessários; aceite observável",
    "Planner": "uma fatia; critérios de aceite; dependências; arquivos e sequência; testes por critério; recuperação; condição de aprovação",
    "Build": "regressão que falha antes, ou o motivo de não haver; menor diff; comandos com resultados reais; gates; pendências; recuperação; proposta para o STATE.md",
}
APPROVAL_RULE = "A aprovação vale só para a fatia citada; a seguinte precisa de nova."
RUNS_RULE = "Informe só os agentes efetivamente acionados e não atribua a um agente o trabalho feito pela sessão principal."
PROFILES = {
    ".claude/agents/scout.md": "Scout", ".github/agents/Scout.agent.md": "Scout",
    ".claude/agents/planner.md": "Planner", ".github/agents/Planner.agent.md": "Planner",
    ".claude/agents/build.md": "Build", ".github/agents/Build.agent.md": "Build",
}


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        rows = "".join(f"| {role} | {items} |\n" for role, items in CONTRACT.items())
        self.docs = {
            "AGENTS.md": f"# Regras\n\n{APPROVAL_RULE}\n\n## Contrato de entrega por agente\n\n"
            f"| Papel | Entrega obrigatória |\n| --- | --- |\n{rows}\n{RUNS_RULE}\n\n## Outra seção\n",
            **{path: f"---\nname: {role}\n---\nTexto.\n{self.line(role)}\nFim.\n" for path, role in PROFILES.items()},
        }

    @staticmethod
    def line(role):
        return f"Entrega obrigatória: {CONTRACT[role]}"

    def check(self, changes=None):
        for path, text in {**self.docs, **(changes or {})}.items():
            target = self.root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf8")
        verify.verify_contracts(self.root)

    def rejects(self, path, old, new, message):
        self.assertIn(old, self.docs[path])
        with self.assertRaisesRegex(ValueError, re.escape(message)):
            self.check({path: self.docs[path].replace(old, new, 1)})

    def test_accepts_contract_and_extra_item_replicated(self):
        self.check()
        old, new = CONTRACT["Scout"], CONTRACT["Scout"] + "; item extra"
        self.check({path: text.replace(old, new) for path, text in self.docs.items()})

    def test_table_and_roles_are_required(self):
        scout = f"| Scout | {CONTRACT['Scout']} |\n"
        self.rejects("AGENTS.md", "## Contrato de entrega por agente", "## Outro", "precisa de uma seção")
        self.rejects("AGENTS.md", "| Papel | Entrega obrigatória |\n", "", "sem a tabela")
        for name, new in (("ausente", ""), ("repetido", scout * 2), ("extra", scout + "| Revisor | nada |\n")):
            with self.subTest(papel=name):
                self.rejects("AGENTS.md", scout, new, "uma linha para cada papel")

    def test_each_minimum_item_is_required(self):
        for role, items in CONTRACT.items():
            for item in items.split("; "):
                kept = "; ".join(other for other in items.split("; ") if other != item)
                with self.subTest(role=role, item=item):
                    self.rejects("AGENTS.md", f"| {role} | {items} |", f"| {role} | {kept} |", f"Contrato de {role} sem: {item}")

    def test_each_profile_repeats_its_line_once_in_the_body(self):
        for path, role in PROFILES.items():
            line = self.line(role)
            for name, new in (
                ("ausente", ""), ("alterada", line.replace("; ", ", ", 1)),
                ("duplicada", f"{line}\n{line}"), ("comentário", f"<!-- {line} -->"),
            ):
                with self.subTest(path=path, linha=name):
                    self.rejects(path, line, new, path)
            with self.subTest(path=path, linha="frontmatter"):
                self.rejects(path, f"---\nTexto.\n{line}", f"{line}\n---\nTexto.", path)

    def test_approval_and_runs_rules_are_required(self):
        for rule in (APPROVAL_RULE, RUNS_RULE):
            with self.subTest(rule=rule):
                self.rejects("AGENTS.md", rule, "", f"sem a regra: {rule}")

    def test_preflight_runs_the_contract_check(self):
        with mock.patch.object(verify, "verify_contracts", side_effect=ValueError("contrato")) as check:
            with self.assertRaisesRegex(ValueError, "contrato"):
                verify.verify()
        check.assert_called_once_with(verify.ROOT)

    def test_repository_contract_and_mutated_copies(self):
        verify.verify_contracts(verify.ROOT)
        self.docs = {path: (verify.ROOT / path).read_text(encoding="utf8") for path in self.docs}
        self.check()
        for path, message in (
            ("AGENTS.md", "Contrato de Scout sem: riscos"),
            (".claude/agents/scout.md", ".claude/agents/scout.md"),
            (".github/agents/Scout.agent.md", ".github/agents/Scout.agent.md"),
        ):
            with self.subTest(path=path):
                self.rejects(path, "hipóteses; riscos; ", "hipóteses; ", message)


# Piso repetido de propósito: retirar um item de REQUIRED_DENY também reprova.
DENY = [
    "Read(./." + "env)", "Read(./." + "env.local)", "Read(./pri" + "vate/**)", "Read(./se" + "crets/**)",
    *(f"Read(./**/*.{suffix})" for suffix in ("pfx", "p12", "pem", "key")),
    *(f"mcp__chrome-devtools__{tool}" for tool in (
        "evaluate_script", "upload_file", "set_logpoints", "take_heapsnapshot", "screencast_start")),
    "mcp__21st__generate", "mcp__21st__iterate_generation", "Bash(git push *)", "Bash(gh pr create *)",
]


class DenyTests(unittest.TestCase):
    def check(self, deny):
        with tempfile.TemporaryDirectory() as temp:
            settings = Path(temp) / ".claude/settings.json"
            settings.parent.mkdir()
            settings.write_text(json.dumps({"permissions": {"deny": deny}}), encoding="utf8")
            verify.verify_deny(Path(temp))

    def test_accepts_minimum_and_extra_items(self):
        self.assertEqual(len(DENY), 17)
        self.check(DENY)
        self.check([*DENY, "Bash(rm *)"])

    def test_each_item_is_required(self):
        for item in DENY:
            with self.subTest(item=item), self.assertRaisesRegex(ValueError, re.escape(item)):
                self.check([other for other in DENY if other != item])

    def test_repository_passes_and_preflight_runs_the_check(self):
        verify.verify_deny(verify.ROOT)
        with mock.patch.object(verify, "verify_deny", side_effect=ValueError("deny")) as check:
            with self.assertRaisesRegex(ValueError, "deny"):
                verify.verify()
        check.assert_called_once_with(verify.ROOT)


if __name__ == "__main__":
    unittest.main()
