from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scan_secrets import inspect


class SecurityTests(unittest.TestCase):
    def test_reserved_path_is_blocked_without_reading_it(self):
        with TemporaryDirectory() as directory:
            self.assertEqual(inspect(Path(directory), Path("private/teste.csv")), "caminho reservado")

    def test_detects_synthetic_marker_and_allows_template(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "sample.txt").write_text("gh" + "p_" + "a" * 36)
            (root / ".env.example").write_text("CHAVE=preencher")
            self.assertEqual(inspect(root, Path("sample.txt")), "token GitHub")
            self.assertIsNone(inspect(root, Path(".env.example")))


if __name__ == "__main__":
    unittest.main()
