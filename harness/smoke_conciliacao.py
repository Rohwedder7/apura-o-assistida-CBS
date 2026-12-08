"""Smoke da conciliação de débitos pela borda nginx (SPEC 04A-2a/04A-2b). Só biblioteca padrão e dados sintéticos.

Uso: python3 harness/smoke_conciliacao.py [http://127.0.0.1:8080]

Cobre: POST pequeno 201, replay 200, lista com ids, detalhe 200 sem chaves proibidas, outra raiz 404, POST de ~3 MiB
201 em menos de 45 s (acima do limite padrão de 1 MiB de /api/) e POST acima de 10 MiB recusado com 413 pelo nginx.
Imprime só status, tamanhos e tempos; nunca o corpo. Só aceita origem de loopback.
"""
import http.client
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE_CNPJ = "00123456"
OTHER_BASE = "00999999"
PA = "2027-01"
SCOPE = {"environment": "demo", "baseCnpj": BASE_CNPJ}
USER = {"name": "Admin Sintético", "email": "admin@exemplo.test", "password": "senha-sintetica-123"}
FORBIDDEN_KEYS = {"rawRef", "arquivo", "opcoes", "nomeArquivo", "manifestSha256", "inputSha256", "runKeySha256"}
LIMIT_BYTES = 10 * 1024 * 1024
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class SmokeFailure(Exception):
    pass


def check(condition: bool, message: str) -> None:
    if not condition:
        raise SmokeFailure(message)


def chave(numero: int) -> str:
    """Chave sintética de 44 dígitos gerada (nenhuma chave real)."""
    return f"{numero:044d}"


def item(lado: str, numero: int, valor: str, sufixo: str = "") -> dict:
    return {"itemId": f"{lado}-{numero}{sufixo}"[:128], "pa": PA, "natureza": "DEBITO", "modelo": "55", "origem": "0",
            "chave": chave(numero), "metrica": "DEBITO_APURADO", "valor": valor}


def entrada(rfb: list[dict], sap: list[dict], corte: str = "2027-02-10T12:00:00Z") -> dict:
    return {
        "evidenciaTipo": "SINTETICA_SOFTWARE",
        "manifesto": {"escopo": {"ambiente": "demo", "baseCnpj": BASE_CNPJ, "pa": PA}, "corte": corte,
                      "layout": "sap-sint-1", "regraVersao": "debito-normal-v1", "tolerancia": "0.00",
                      "agregacao": {"DEBITO_APURADO": "N1_ITENS_DISTINTOS"}},
        "rfb": rfb, "sap": sap,
        "cobertura": {"rfb": {"comprovada": True, "grupos": []}, "sap": {"comprovada": True, "grupos": []}},
    }


def pequeno() -> dict:
    """Caso A–E do PRD §4.1 com chaves geradas: 5 grupos, ponte -14.90."""
    sap = [item("sap", 1, "60.00", "-1"), item("sap", 1, "40.00", "-2"), item("sap", 2, "80.10"),
           item("sap", 3, "35.00"), item("sap", 5, "20.00")]
    rfb = [item("rfb", 1, "100.00"), item("rfb", 2, "80.00"), item("rfb", 4, "50.00"), item("rfb", 5, "20.00")]
    return entrada(rfb, sap)


def grande(alvo_bytes: int = 3 * 1024 * 1024) -> dict:
    """Pares sintéticos até ~alvo_bytes (máximo de 5000 itens por lado); itemId longo para encorpar o corpo."""
    pad = "x" * 120
    n = 5000
    codigos = {"modelo": "M" * 24, "origem": "O" * 24}
    data = entrada([{**item("rfb", k, "1.00", pad), **codigos} for k in range(1, n + 1)],
                   [{**item("sap", k, "1.00", pad), **codigos} for k in range(1, n + 1)], corte="2027-02-11T12:00:00Z")
    while len(encode(data)) > alvo_bytes and n > 100:
        n -= 250
        data["rfb"], data["sap"] = data["rfb"][:n], data["sap"][:n]
    return data


def encode(data: object) -> bytes:
    return json.dumps(data, separators=(",", ":")).encode("utf-8")


class Client:
    def __init__(self, base: str):
        parsed = urllib.parse.urlsplit(base)
        check(parsed.scheme == "http" and parsed.hostname in LOOPBACK, "origem fora de loopback")
        self.base = base.rstrip("/")
        self.host, self.port = parsed.hostname, parsed.port or 80
        self.cookie = ""

    def call(self, method: str, path: str, body: object | None = None, params: dict | None = None,
             timeout: float = 60.0) -> tuple[int, dict | None, float]:
        url = f"{self.base}{path}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        data = None if body is None else encode(body)
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if self.cookie:
            headers["Cookie"] = self.cookie
        request = urllib.request.Request(url, data=data, method=method, headers=headers)  # noqa: S310 - loopback
        started = time.monotonic()
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - loopback checado
                status, raw, set_cookie = response.status, response.read(), response.headers.get("Set-Cookie")
        except urllib.error.HTTPError as error:
            status, raw, set_cookie = error.code, error.read(), None
        elapsed = time.monotonic() - started
        if set_cookie and set_cookie.startswith("cbs_session="):
            self.cookie = set_cookie.split(";", 1)[0]
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = None
        return status, parsed, elapsed

    def oversized(self, size: int) -> int:
        """POST com Content-Length acima do limite; o nginx responde 413 sem repassar ao FastAPI."""
        connection = http.client.HTTPConnection(self.host, self.port, timeout=30)
        try:
            connection.putrequest("POST", "/api/v1/conciliacoes")
            connection.putheader("Content-Type", "application/json")
            connection.putheader("Content-Length", str(size))
            if self.cookie:
                connection.putheader("Cookie", self.cookie)
            connection.endheaders()
            chunk = b" " * 65536
            sent = 0
            try:
                while sent < size:
                    piece = chunk[: min(len(chunk), size - sent)]
                    connection.send(piece)
                    sent += len(piece)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return connection.getresponse().status
        finally:
            connection.close()


def keys(value: object) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in keys(v)}
    return set()


def login(client: Client) -> None:
    status, _, _ = client.call("POST", "/api/auth/register", USER)
    if status != 201:
        status, _, _ = client.call("POST", "/api/auth/login", {"email": USER["email"], "password": USER["password"]})
    check(status == 200 or status == 201, f"sessão sintética: {status}")
    check(bool(client.cookie), "sessão sem cookie")


def run(base: str) -> None:
    client = Client(base)
    status, ready, _ = client.call("GET", "/api/ready")
    check(status == 200 and ready == {"status": "ready"}, f"ready: {status}")
    login(client)

    small = pequeno()
    status, created, elapsed = client.call("POST", "/api/v1/conciliacoes", small)
    check(status in (201, 200), f"POST pequeno: {status}")
    print(f"POST pequeno: {status} ({len(encode(small))} B, {elapsed * 1000:.0f} ms)")
    check(created["aprovacaoFiscal"] == "NAO_APROVADA" and created["ponte"]["ponteCalculada"] == "-14.90",
          "resumo A–E")
    status, again, _ = client.call("POST", "/api/v1/conciliacoes", small)
    check(status == 200 and again["runId"] == created["runId"] and again["created"] is False, f"replay: {status}")
    print(f"replay: {status}")

    run_id = created["runId"]
    status, page, _ = client.call("GET", f"/api/v1/conciliacoes/{run_id}/resultados", params={**SCOPE, "limit": 500})
    check(status == 200 and len(page["itens"]) == 5, f"lista: {status}")
    ids = [entry["id"] for entry in page["itens"]]
    check(len(set(ids)) == 5 and all(len(value) == 36 for value in ids), "ids públicos")
    print(f"lista: {status} ({len(ids)} ids)")

    so_sap = next(entry for entry in page["itens"] if entry["status"] == "SO_SAP")
    status, detail, _ = client.call("GET", f"/api/v1/resultados/{so_sap['id']}", params=SCOPE)
    check(status == 200, f"detalhe: {status}")
    leaked = keys(detail) & FORBIDDEN_KEYS
    check(not leaked, f"detalhe com chaves proibidas: {sorted(leaked)}")
    check(detail["rfb"] is None and detail["linhasRfb"] == [] and detail["rastreabilidade"] == "ITEM_ID_INJETADO",
          "detalhe SO_SAP")
    check(detail["runId"] == run_id and detail["aprovacaoFiscal"] == "NAO_APROVADA", "detalhe do run")
    print(f"detalhe: {status} (sem chaves proibidas)")

    status, other, _ = client.call("GET", f"/api/v1/resultados/{so_sap['id']}",
                                   params={"environment": "demo", "baseCnpj": OTHER_BASE})
    check(status == 404 and other["code"] == "RESULTADO_NAO_ENCONTRADO", f"outra raiz: {status}")
    print(f"outra raiz: {status}")

    big = grande()
    size = len(encode(big))
    status, created_big, elapsed = client.call("POST", "/api/v1/conciliacoes", big, timeout=60)
    check(status in (201, 200), f"POST ~3 MiB: {status}")
    check(elapsed < 45, f"POST ~3 MiB em {elapsed:.1f}s")
    check(created_big["totalGrupos"] == len(big["rfb"]), "grupos do POST grande")
    print(f"POST grande: {status} ({size / 1024 / 1024:.2f} MiB, {len(big['rfb'])} itens por lado, {elapsed:.2f}s)")

    status = client.oversized(LIMIT_BYTES + 512 * 1024)
    check(status == 413, f"POST acima de 10 MiB: {status}")
    print(f"POST acima do limite: {status}")


def main() -> int:
    base = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
    try:
        run(base)
    except SmokeFailure as error:
        print(f"FALHA: {error}", file=sys.stderr)
        return 1
    print("smoke conciliação: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
