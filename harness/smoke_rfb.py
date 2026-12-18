"""Smoke da sincronização com o simulador da Receita no formato oficial (SPEC 02D). Só biblioteca padrão.

Uso: python3 harness/smoke_rfb.py [http://127.0.0.1:8080] [--compose-project NOME]

Cobre, pela borda nginx e com dados sintéticos: sessão; os quatro feeds com a raiz 99900001 até o job SUCCEEDED (lote
oficial promovido); GET /api/v1/cobertura 200 por feed; raiz alfanumérica = 422 RAIZ_NAO_SUPORTADA_RFB; cenário de
erro (99900008, situação ERRO); as leituras locais da SPEC 02E (sincronizações paginadas com limite=1, lotes-rfb, fatos do
lote e fatos-rfb) sem campos proibidos e sem alterar situação, tentativas e atualizadaEm; e os logs do compose sem URL
assinada nem token. Nunca contata a Receita: o worker do
compose usa só o simulador em processo. Imprime só status e códigos; nunca corpo. Só aceita origem de loopback.
"""
import argparse
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import re
import uuid

BASE_CNPJ = "99900001"
ERROR_BASE = "99900008"
FEEDS = {"DEBITOS": "DEBITO_APURADO", "CREDITOS": "CREDITO_APURADO", "PAGAMENTOS": "PAGAMENTO_TOTAL",
         "RECOLHIMENTOS": "RECOLHIMENTO_TOTAL"}
PA = "2026-11"
USER = {"name": "Admin Sintético", "email": "admin@exemplo.test", "password": "senha-sintetica-123"}
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
DEADLINE_SECONDS = 600
# Nada disso pode aparecer em log: caminho da URL assinada simulada, token simulado e marcadores de assinatura.
FORBIDDEN_IN_LOGS = ("objetos.simulado.invalid/objetos/", "token-sintetico-simulado", "X-Amz-", "access_token",
                     "client_secret", "mensagemErro", "Mensagem sintética do simulador")

# SPEC 02E: nenhuma leitura pública pode trazer estes campos.
FORBIDDEN_KEYS = {"attributes", "rawRef", "rawBytes", "credentialRef", "ticket", "idempotencyKey", "contentHash",
                  "requestId", "payload", "checkpoint", "leaseOwner", "mensagemErro"}
AMOUNT = re.compile(r"^-?\d+\.\d{2}$")


class SmokeFailure(Exception):
    pass


def check(condition: bool, message: str) -> None:
    if not condition:
        raise SmokeFailure(message)


class Client:
    def __init__(self, base: str):
        parsed = urllib.parse.urlsplit(base)
        check(parsed.scheme == "http" and parsed.hostname in LOOPBACK, "origem fora de loopback")
        self.base = base.rstrip("/")
        self.cookie = ""

    def call(self, method: str, path: str, body: object | None = None, params: dict | None = None,
             headers: dict | None = None) -> tuple[int, dict | None]:
        url = f"{self.base}{path}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        data = None if body is None else json.dumps(body).encode("utf-8")
        sent = {"Content-Type": "application/json"} if data is not None else {}
        sent.update(headers or {})
        if self.cookie:
            sent["Cookie"] = self.cookie
        request = urllib.request.Request(url, data=data, method=method, headers=sent)  # noqa: S310 - loopback
        try:
            with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310 - loopback checado
                status, raw, set_cookie = response.status, response.read(), response.headers.get("Set-Cookie")
        except urllib.error.HTTPError as error:
            status, raw, set_cookie = error.code, error.read(), None
        if set_cookie and set_cookie.startswith("cbs_session="):
            self.cookie = set_cookie.split(";", 1)[0]
        try:
            return status, json.loads(raw) if raw else None
        except ValueError:
            return status, None


def login(client: Client) -> None:
    status, _ = client.call("POST", "/api/auth/register", USER)
    if status != 201:
        status, _ = client.call("POST", "/api/auth/login", {"email": USER["email"], "password": USER["password"]})
    check(status in (200, 201), f"sessão sintética: {status}")
    check(bool(client.cookie), "sessão sem cookie")


def request_sync(client: Client, base: str, feed: str) -> str:
    status, body = client.call("POST", "/api/v1/sincronizacoes", {"environment": "demo", "baseCnpj": base, "feed": feed},
                               headers={"Idempotency-Key": f"smoke-rfb-{uuid.uuid4()}"})
    check(status == 202 and body is not None, f"POST {feed}: {status}")
    return body["jobId"]


def wait_terminal(client: Client, job_id: str, base: str, deadline: float) -> dict:
    while time.monotonic() < deadline:
        status, body = client.call("GET", f"/api/v1/sincronizacoes/{job_id}", params={"environment": "demo",
                                                                                     "baseCnpj": base})
        check(status == 200 and body is not None, f"GET sincronização: {status}")
        if body["job"]["state"] in ("SUCCEEDED", "FAILED"):
            return body
        time.sleep(5)
    raise SmokeFailure("prazo do smoke esgotado sem desfecho")


def keys_of(value: object) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {key for inner in value.values() for key in keys_of(inner)}
    if isinstance(value, list):
        return {key for inner in value for key in keys_of(inner)}
    return set()


def read(client: Client, path: str, **params: object) -> dict:
    status, body = client.call("GET", path, params={"environment": "demo", "baseCnpj": BASE_CNPJ, **params})
    check(status == 200 and isinstance(body, dict), f"GET {path}: {status}")
    leaked = keys_of(body) & FORBIDDEN_KEYS
    check(not leaked, f"GET {path} com campos proibidos: {sorted(leaked)}")
    return body


def snapshot(client: Client, job_ids: list[str]) -> dict[str, tuple]:
    result = {}
    for job_id in job_ids:
        status, body = client.call("GET", f"/api/v1/sincronizacoes/{job_id}",
                                   params={"environment": "demo", "baseCnpj": BASE_CNPJ})
        check(status == 200 and body is not None, f"detalhe {job_id}: {status}")
        result[job_id] = (body["situacao"], body["job"]["state"], body["job"]["attempts"], body["updatedAt"])
    return result


def check_reads(client: Client, jobs: dict[str, str]) -> None:
    """SPEC 02E: GETs locais, só demo, sem escrita (estado antes == depois)."""
    before = snapshot(client, list(jobs.values()))
    full = read(client, "/api/v1/sincronizacoes", limite=100)
    by_job = {item["jobId"]: item for item in full["itens"]}
    for feed, job_id in jobs.items():
        item = by_job.get(job_id)
        check(item is not None, f"lista sem o job de {feed}")
        check(item["ingestao"]["estado"] == "PROMOVIDA" and item["ingestao"]["loteId"], f"ingestão {feed}")
        check(item["consulta"]["situacao"] == "CONCLUIDA", f"consulta {feed}")
    paged, after = [], None
    for _ in range(200):
        page = read(client, "/api/v1/sincronizacoes", limite=1, **({"apos": after} if after else {}))
        paged.extend(item["jobId"] for item in page["itens"])
        after = page["proximo"]
        if after is None:
            break
    check(paged == [item["jobId"] for item in full["itens"]], "paginação limite=1 diverge da lista completa")
    print(f"sincronizacoes: {len(paged)} itens; limite=1 reproduz o conjunto; ingestão PROMOVIDA nos 4 feeds")

    status, body = client.call("GET", "/api/v1/lotes-rfb", params={"environment": "homologacao", "baseCnpj": BASE_CNPJ,
                                                                   "feed": "DEBITOS"})
    # SPEC 06A: em homologação a raiz sem vínculo responde 404 antes da regra de ambiente (escopo vem antes).
    check(status == 404 and (body or {}).get("code") == "NOT_FOUND", f"homologação sem vínculo: {status}")
    for feed in FEEDS:
        lots = read(client, "/api/v1/lotes-rfb", feed=feed)
        check(bool(lots["itens"]), f"lotes-rfb {feed} vazio")
        lot_id = by_job[jobs[feed]]["ingestao"]["loteId"]
        check(lot_id in {lot["loteId"] for lot in lots["itens"]}, f"lote promovido ausente em {feed}")
        facts = read(client, f"/api/v1/lotes-rfb/{lot_id}/fatos", limite=500)
        latest = read(client, "/api/v1/fatos-rfb", feed=feed, pa=PA, limite=500)
        check(latest["semantica"] == "ULTIMA_VERSAO_CONHECIDA", "semântica fatos-rfb")
        for fact in facts["itens"] + latest["itens"]:
            check(isinstance(fact["valor"], str) and AMOUNT.fullmatch(fact["valor"]) is not None, "valor não é string")
        print(f"{feed}: lotes {len(lots['itens'])}, fatos do lote {len(facts['itens'])}, "
              f"fatos-rfb {PA} {len(latest['itens'])}")
    check(snapshot(client, list(jobs.values())) == before, "GET alterou situação, tentativas ou atualizadaEm")
    print("leituras 02E: nenhuma linha alterada (situação, tentativas e atualizadaEm iguais)")


def worker_actions(logs: str) -> set[str]:
    """SPEC 06F-3: o worker registra JSON por linha (`{"event": "sync_worker", "action": ...}`), após o prefixo do compose."""
    actions = set()
    for line in logs.splitlines():
        start = line.find("{")
        if start < 0:
            continue
        try:
            record = json.loads(line[start:])
        except ValueError:
            continue
        if isinstance(record, dict) and record.get("event") == "sync_worker" and isinstance(record.get("action"), str):
            actions.add(record["action"])
    return actions


def compose_logs(project: str | None) -> str:
    command = ["docker", "compose"] + (["-p", project] if project else []) + ["logs", "--no-color", "worker", "api"]
    result = subprocess.run(command, capture_output=True, text=True, timeout=60, check=False)  # noqa: S603
    check(result.returncode == 0, f"docker compose logs: {result.returncode}")
    return result.stdout + result.stderr


def run(base_url: str, project: str | None) -> None:
    client = Client(base_url)
    status, ready = client.call("GET", "/api/ready")
    check(status == 200 and ready == {"status": "ready"}, f"ready: {status}")
    login(client)

    status, body = client.call("POST", "/api/v1/sincronizacoes",
                               {"environment": "demo", "baseCnpj": "SIMCICLO", "feed": "DEBITOS"},
                               headers={"Idempotency-Key": f"smoke-rfb-{uuid.uuid4()}"})
    check(status == 422 and body is not None and body.get("code") == "RAIZ_NAO_SUPORTADA_RFB",
          f"raiz alfanumérica: {status}")
    print(f"raiz alfanumérica: {status} RAIZ_NAO_SUPORTADA_RFB")

    deadline = time.monotonic() + DEADLINE_SECONDS
    jobs = {feed: request_sync(client, BASE_CNPJ, feed) for feed in FEEDS}
    error_job = request_sync(client, ERROR_BASE, "DEBITOS")
    for feed, job_id in jobs.items():
        final = wait_terminal(client, job_id, BASE_CNPJ, deadline)
        check(final["job"]["state"] == "SUCCEEDED" and final["situacao"] == "CONCLUIDA",
              f"{feed}: {final['situacao']}/{final['job']['state']}/{(final.get('error') or {}).get('code')}")
        print(f"{feed}: CONCLUIDA/SUCCEEDED")
        status, coverage = client.call("GET", "/api/v1/cobertura", params={
            "environment": "demo", "baseCnpj": BASE_CNPJ, "pa": PA, "metrica": FEEDS[feed]})
        check(status == 200 and coverage is not None, f"cobertura {feed}: {status}")
        print(f"cobertura {feed}: {status} ({coverage['rfb']['situacao']})")

    check_reads(client, jobs)

    final = wait_terminal(client, error_job, ERROR_BASE, deadline)
    check(final["situacao"] == "ERRO" and final["job"]["state"] == "FAILED", f"cenário de erro: {final['situacao']}")
    check((final.get("error") or {}).get("code") == "RFB_SITUACAO_ERRO", "código público do erro")
    print("cenário de erro (99900008): ERRO/FAILED RFB_SITUACAO_ERRO")

    logs = compose_logs(project)
    leaked = [marker for marker in FORBIDDEN_IN_LOGS if marker in logs]
    check(not leaked, f"logs com conteúdo proibido: {leaked}")
    check("baixada" in worker_actions(logs), "worker sem registro de download")
    print(f"logs: {len(logs.splitlines())} linhas sem URL assinada, token ou mensagem remota")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:8080")
    parser.add_argument("--compose-project", default=None)
    args = parser.parse_args()
    try:
        run(args.base, args.compose_project)
    except (SmokeFailure, KeyError, TypeError) as error:
        print(f"smoke RFB reprovado: {error}", file=sys.stderr)
        return 1
    print("smoke RFB aprovado")
    return 0


if __name__ == "__main__":
    sys.exit(main())
