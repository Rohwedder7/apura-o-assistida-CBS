"""Testes focados do validador de DESIGN.md, MCPs e roteamento de UI."""
import unittest

import check_design

CSS = ":root { --tinta: #151d26; --mesa: #eef2f6; --gutter: 1rem; }\n@theme inline { --radius-surface: 6px; }"
DOC = "| `--tinta` | `#151D26` | x |\n| `--mesa` | `#eef2f6` | y |\n| `--radius-surface` | `6px` | z |"


class CheckDesignTests(unittest.TestCase):
    def test_tokens_in_sync(self):
        self.assertEqual(check_design.verify_tokens(DOC, CSS), 3)

    def test_detects_divergent_token(self):
        with self.assertRaisesRegex(ValueError, "divergente --mesa"):
            check_design.verify_tokens(DOC.replace("#eef2f6", "#eef2f7"), CSS)

    def test_detects_undocumented_color(self):
        with self.assertRaisesRegex(ValueError, "sem documentação"):
            check_design.verify_tokens(DOC.replace("| `--mesa` | `#eef2f6` | y |\n", ""), CSS)

    def test_detects_token_missing_in_css(self):
        with self.assertRaisesRegex(ValueError, "ausente em index.css"):
            check_design.verify_tokens(DOC + "\n| `--fantasma` | `#000000` | w |", CSS)

    def test_pinned_package(self):
        self.assertTrue(check_design.pinned(["-y", "shadcn@4.24.1", "mcp"]))
        self.assertTrue(check_design.pinned(["-y", "@scope/pkg@1.2.3"]))
        self.assertFalse(check_design.pinned(["-y", "shadcn@latest", "mcp"]))
        self.assertFalse(check_design.pinned(["-y", "shadcn", "mcp"]))

    def test_real_repository_passes(self):
        check_design.verify()


if __name__ == "__main__":
    unittest.main()
