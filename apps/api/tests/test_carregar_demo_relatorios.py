"""SPEC 05I · E8: script de carga demo contra um servidor HTTP fake em loopback. Somente dados sintéticos."""
import importlib.util
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "carregar_demo_relatorios.py"
spec = importlib.util.spec_from_file_location("carregar_demo_relatorios", SCRIPT)
carga = importlib.util.module_from_spec(spec)
spec.loader.exec_module(carga)


class Fake:
    def __init__(self, quota=False):
        self.quota = quota
        self.posts: list[tuple[str, str]] = []
        self.jobs: dict[str, str] = {}
        self.polls = 0


def servidor(fake: Fake):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            return

        def _send(self, status, body, cookie=None):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            if cookie:
                self.send_header("Set-Cookie", cookie)
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/api/ready":
                return self._send(200, {"status": "ready"})
            if self.path.startswith("/api/v1/sincronizacoes/"):
                fake.polls += 1
                return self._send(200, {"job": {"state": "SUCCEEDED" if fake.polls > 2 else "RUNNING"}})
            if self.path.startswith("/api/v1/relatorios/escopos"):
                return self._send(200, {"matrizes": [{"baseCnpj": "00123456", "pas": ["2026-08", "2026-09"]},
                                                     {"baseCnpj": "00999999", "pas": ["2026-08"]}]})
            return self._send(404, {})

        def do_POST(self):
            corpo = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/auth/login":
                return self._send(200, {}, "cbs_session=sint; Path=/")
            if self.path == "/api/v1/sincronizacoes":
                assert self.headers.get("Cookie") == "cbs_session=sint"
                if fake.quota:
                    return self._send(429, {"code": "QUOTA_EXHAUSTED", "nextEligibleAt": "2026-12-11T03:00:00Z"})
                chave = self.headers["Idempotency-Key"]
                fake.posts.append((corpo["baseCnpj"], chave))
                reused = chave in fake.jobs
                fake.jobs.setdefault(chave, f"job-{len(fake.jobs)}")
                return self._send(202, {"jobId": fake.jobs[chave], "reused": reused})
            return self._send(404, {})

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def test_carga_idempotente_so_raizes_sinteticas(capsys):
    fake = Fake()
    httpd = servidor(fake)
    base = f"http://127.0.0.1:{httpd.server_port}"
    try:
        assert carga.carregar(base, {}, prazo_s=10, intervalo=0) == 0
        assert carga.carregar(base, {}, prazo_s=10, intervalo=0) == 0
    finally:
        httpd.shutdown()
    assert {raiz for raiz, _ in fake.posts} == {"00123456", "00999999"}
    assert len(fake.jobs) == 8, "mesma chave por raiz e feed (4 feeds, SPEC 05L): reexecução reaproveita os jobs"
    saida = capsys.readouterr().out
    assert "00123456" not in saida and "senha" not in saida and "reaproveitada" in saida


def test_cota_esgotada_avisa_e_nao_contorna():
    fake = Fake(quota=True)
    httpd = servidor(fake)
    try:
        with pytest.raises(carga.CargaFalhou) as erro:
            carga.carregar(f"http://127.0.0.1:{httpd.server_port}", {}, prazo_s=5, intervalo=0)
    finally:
        httpd.shutdown()
    assert erro.value.saida == 3 and "QUOTA_EXHAUSTED" in str(erro.value)
    assert fake.posts == []


@pytest.mark.parametrize("origem", ["http://10.0.0.5:8080", "https://127.0.0.1:8080", "http://exemplo.invalid"])
def test_origem_fora_de_loopback_recusada(origem):
    assert carga.main([origem]) == 2
