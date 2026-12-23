from pathlib import Path
import re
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


class NginxAccessLogTests(unittest.TestCase):
    """SPEC 06I: a chave pesquisada em Caixa (e a raiz) vai na query string; o log de acesso nunca pode trazê-la."""

    CONF = Path(__file__).resolve().parents[1] / "apps" / "web" / "nginx.conf"

    def test_access_log_has_only_method_and_path(self):
        conf = re.sub(r"(?m)^\s*#.*$", "", self.CONF.read_text(encoding="utf-8"))
        formats = dict(re.findall(r"log_format\s+(\w+)\s+([^;]+);", conf))
        used = re.findall(r"access_log\s+([^;]+);", conf)
        # Um único access_log, no server: sem ele o nginx.conf da imagem grava "$request" com os argumentos.
        self.assertEqual(used, ["/var/log/nginx/access.log sem_consulta"])
        self.assertRegex(conf, r"server \{[^{}]*access_log ")
        variables = set(re.findall(r"\$(\w+)", formats["sem_consulta"]))
        self.assertEqual(variables, {"remote_addr", "time_iso8601", "request_method", "uri", "status",
                                     "body_bytes_sent", "request_time"})


if __name__ == "__main__":
    unittest.main()
