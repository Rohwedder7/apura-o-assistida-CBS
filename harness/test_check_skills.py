"""Testes focados do validador de skills vendorizadas."""
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import check_skills


class CheckSkillsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def make_skill(self, name: str, body: str = "conteúdo") -> tuple[Path, Path]:
        copilot = self.root / ".github/skills" / name
        claude = self.root / ".claude/skills" / name
        for path in (copilot, claude):
            path.mkdir(parents=True)
            (path / "SKILL.md").write_text(f"---\nname: {name}\n---\n{body}\n", encoding="utf8")
        return copilot, claude

    def test_detects_divergent_support_file(self):
        copilot, claude = self.make_skill("sample")
        (copilot / "reference.md").write_text("a", encoding="utf8")
        (claude / "reference.md").write_text("b", encoding="utf8")
        with self.assertRaisesRegex(ValueError, "Arquivo divergente"):
            check_skills.verify_tree(copilot, claude)

    def test_tree_hash_covers_paths_and_content(self):
        first = self.root / "first"
        second = self.root / "second"
        first.mkdir()
        second.mkdir()
        (first / "a.txt").write_text("x", encoding="utf8")
        (second / "a.txt").write_text("y", encoding="utf8")
        self.assertNotEqual(check_skills.tree_hash(first)[0], check_skills.tree_hash(second)[0])

    def test_rejects_python_cache(self):
        copilot, claude = self.make_skill("sample")
        for root in (copilot, claude):
            (root / "cache.pyc").write_bytes(b"x")
        with self.assertRaisesRegex(ValueError, "cache"):
            check_skills.verify_tree(copilot, claude)

    def test_manifest_verifies_role_mode_and_missing_support(self):
        copilot, claude = self.make_skill("sample")
        (copilot / "ref.md").write_text("a", encoding="utf8")
        (claude / "ref.md").write_text("a", encoding="utf8")
        digest, count = check_skills.tree_hash(copilot)
        manifest = {
            "version": 1,
            "sources": [{
                "id": "sample-source",
                "repo": "https://example.invalid/sample",
                "sha": "a" * 40,
                "license": "MIT",
                "licenseFile": None,
                "skills": [{
                    "name": "sample",
                    "upstreamPath": "skills/sample",
                    "installedPaths": [".github/skills/sample", ".claude/skills/sample"],
                    "treeSha256": digest,
                    "fileCount": count,
                    "required": ["missing.md"],
                }],
            }],
            "localSkills": [],
            "roleMatrix": {"Planner": {"mode": "read", "skills": ["sample"]}},
            "excludedPaths": [],
        }
        manifest_path = self.root / "manifest.json"
        manifest_path.write_text(json.dumps(manifest), encoding="utf8")
        with patch.object(check_skills, "ROOT", self.root), patch.object(check_skills, "MANIFEST", manifest_path):
            with self.assertRaisesRegex(ValueError, "Arquivo de apoio ausente"):
                check_skills.verify()

    def test_pruned_path_must_not_be_installed(self):
        copilot, claude = self.make_skill("sample")
        for root in (copilot, claude):
            (root / "assets").mkdir()
            (root / "assets/a.txt").write_text("a", encoding="utf8")
        digest, count = check_skills.tree_hash(copilot)
        manifest = {
            "version": 1,
            "sources": [{
                "id": "sample-source", "repo": "https://example.invalid/sample", "sha": "a" * 40,
                "license": "MIT", "licenseFile": None,
                "skills": [{
                    "name": "sample", "upstreamPath": "skills/sample",
                    "installedPaths": [".github/skills/sample", ".claude/skills/sample"],
                    "treeSha256": digest, "fileCount": count, "required": [], "prunedPaths": ["assets"],
                }],
            }],
            "localSkills": [], "roleMatrix": {}, "excludedPaths": [],
        }
        manifest_path = self.root / "manifest.json"
        manifest_path.write_text(json.dumps(manifest), encoding="utf8")
        with patch.object(check_skills, "ROOT", self.root), patch.object(check_skills, "MANIFEST", manifest_path):
            with self.assertRaisesRegex(ValueError, "Caminho podado instalado"):
                check_skills.verify()

    def write_manifest(self, local: list[str]) -> Path:
        manifest = {"version": 1, "sources": [], "localSkills": local, "roleMatrix": {}, "excludedPaths": []}
        path = self.root / "manifest.json"
        path.write_text(json.dumps(manifest), encoding="utf8")
        return path

    def test_local_skill_mirror_is_compared_byte_by_byte(self):
        copilot, claude = self.make_skill("local-sample")
        (copilot / "references").mkdir()
        (claude / "references").mkdir()
        (copilot / "references/guia.md").write_bytes(b"linha\n")
        (claude / "references/guia.md").write_bytes(b"linha\r\n")
        manifest_path = self.write_manifest(["local-sample"])
        with patch.object(check_skills, "ROOT", self.root), patch.object(check_skills, "MANIFEST", manifest_path):
            with self.assertRaisesRegex(ValueError, "Arquivo divergente em local-sample/references/guia.md"):
                check_skills.verify()
            (claude / "references/guia.md").write_bytes(b"linha\n")
            check_skills.verify()

    def test_local_skill_without_claude_mirror_fails(self):
        _copilot, claude = self.make_skill("local-sample")
        for path in claude.iterdir():
            path.unlink()
        claude.rmdir()
        manifest_path = self.write_manifest(["local-sample"])
        with (
            patch.object(check_skills, "ROOT", self.root),
            patch.object(check_skills, "MANIFEST", manifest_path),
            self.assertRaisesRegex(ValueError, "Espelho Claude ausente para skill local local-sample"),
        ):
            check_skills.verify()

    def test_local_skill_extra_mirror_file_fails(self):
        _copilot, claude = self.make_skill("local-sample")
        (claude / "extra.md").write_text("x", encoding="utf8")
        manifest_path = self.write_manifest(["local-sample"])
        with (
            patch.object(check_skills, "ROOT", self.root),
            patch.object(check_skills, "MANIFEST", manifest_path),
            self.assertRaisesRegex(ValueError, "Árvores divergentes para local-sample"),
        ):
            check_skills.verify()


if __name__ == "__main__":
    unittest.main()
