"""Regressões do verificador de links Markdown locais."""
import json
from pathlib import Path
import tempfile
import unittest

import check_docs


class CheckDocsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.write("docs/specs/SPEC.md", "# SPEC\n")
        self.write("docs/specs/SPEC-05A-tela-piloto.md", "# 05A\n")
        manifest = {
            "localSkills": ["local-a"],
            "sources": [
                {"id": "wrapper", "vendored": False, "skills": [{"name": "wrap", "installedPaths": [".github/skills/wrap", ".claude/skills/wrap"]}]},
                {"id": "upstream", "skills": [{"name": "ext", "installedPaths": [".github/skills/ext", ".claude/skills/ext"]}]},
            ],
        }
        self.write("third-party/skills-manifest.json", json.dumps(manifest))

    def tearDown(self):
        self.temp.cleanup()

    def write(self, relative: str, body: str) -> Path:
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf8")
        return path

    def issues(self):
        return check_docs.broken_links(self.root)

    def test_valid_relative_links_external_urls_and_anchors_pass(self):
        self.write("README.md", "[specs](docs/specs/SPEC.md) [web](https://example.invalid/x.md) [a](#topo) [m](mailto:a@example.invalid)\n")
        self.write("docs/specs/README.md", "[05A](SPEC-05A-tela-piloto.md#aceite) e `docs/specs/SPEC.md`\n")
        self.assertEqual(self.issues(), [])
        check_docs.verify(self.root)

    def test_broken_markdown_link_fails_with_file_and_target(self):
        self.write("harness/README.md", "[fase 00](../docs/specs/00-harness.md)\n")
        self.assertEqual(self.issues(), ["harness/README.md → ../docs/specs/00-harness.md"])
        with self.assertRaisesRegex(ValueError, "00-harness.md"):
            check_docs.verify(self.root)

    def test_broken_repo_path_in_profile_and_local_skill_fails(self):
        self.write(".github/agents/Scout.agent.md", "Comece por docs/specs/README.md.\n")
        self.write(".github/skills/local-a/SKILL.md", "Leia docs/specs/06-release.md e as fronteiras.\n")
        self.write(".claude/skills/local-a/SKILL.md", "Leia `@docs/specs-cbs/SPEC.md`.\n")
        self.assertEqual(self.issues(), [
            ".claude/skills/local-a/SKILL.md → docs/specs-cbs/SPEC.md",
            ".github/agents/Scout.agent.md → docs/specs/README.md",
            ".github/skills/local-a/SKILL.md → docs/specs/06-release.md",
        ])

    def test_project_wrapper_and_claude_only_skills_are_checked(self):
        self.write(".github/skills/wrap/SKILL.md", "Aplique `docs/specs/05-ui.md`.\n")
        self.write(".claude/skills/orquestrar/SKILL.md", "Use docs/specs/README.md.\n")
        self.assertEqual(self.issues(), [
            ".claude/skills/orquestrar/SKILL.md → docs/specs/README.md",
            ".github/skills/wrap/SKILL.md → docs/specs/05-ui.md",
        ])

    def test_upstream_vendored_skill_content_is_out_of_scope(self):
        self.write(".github/skills/ext/SKILL.md", "[upstream](../excluida/SKILL.md)\n")
        self.assertEqual(self.issues(), [])

    def test_personal_untracked_settings_are_allowed(self):
        self.write("COMECE-AQUI.md", "Preserve `.claude/settings.local.json` como configuração pessoal.\n")
        self.assertEqual(self.issues(), [])

    def test_link_escaping_repository_fails(self):
        self.write("docs/x.md", "[fora](../../fora.md)\n")
        self.assertEqual(self.issues(), ["docs/x.md → ../../fora.md"])

    def test_repository_documents_have_no_broken_local_links(self):
        self.assertEqual(check_docs.broken_links(check_docs.ROOT), [])


if __name__ == "__main__":
    unittest.main()
