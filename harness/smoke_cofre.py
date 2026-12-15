"""Smoke da SPEC 06D/06E: cofre OpenBao + credencial + rfb-worker contra o stub sintético da Receita. Só biblioteca padrão.

SPEC 06E/06F: o seed da configuração deixa a Produção Restrita (homologacao) ativa; o smoke confere que o stub só
recebeu o caminho `/prr-apuracao-cbs/v2`, que o lote é gravado em homologacao e aparece em /relatorios com a procedência do
ambiente, e que a demonstração recusa a raiz de empresa cadastrada.

Uso (projeto DESCARTÁVEL, nunca o cbs-local):
  CBS_COFRE_DIR=$(mktemp -d) sh scripts/preparar_cofre.sh
  CBS_COFRE_DIR=... CBS_WEB_PORT=18095 docker compose -p cbs-cofre-smoke -f compose.yaml -f compose.cofre.yaml \
      -f compose.rfb-stub.yaml up -d --build --wait
  CBS_COFRE_DIR=... python3 harness/smoke_cofre.py http://127.0.0.1:18095 --compose-project cbs-cofre-smoke

Nenhuma chamada sai da máquina: o rfb-worker usa transporte em memória e não tem rede egress. Credenciais são
sintéticas e geradas aqui (canário aleatório). Ajustes no banco descartável só evitam esperas reais: idade do job
(15 min), próxima tentativa (900 s) e o orçamento de 2 tokens/h a cada processo novo do worker.
Imprime só status e códigos; nunca corpo, segredo ou token.
"""
import argparse
import hashlib
import json
import os
import secrets
import subprocess
import sys
import time
import uuid

from smoke_rfb import Client, SmokeFailure, check

FILES = ["-f", "compose.yaml", "-f", "compose.cofre.yaml", "-f", "compose.rfb-stub.yaml"]
ADMIN = {"name": "Admin Sintético", "email": "admin@exemplo.test", "password": "senha-sintetica-123"}
OPERATOR = {"name": "Operadora Sintética", "email": "op@exemplo.test", "password": "senha-sintetica-123"}
STUB_HOST = "objetos.stub-receita.example"
DEADLINE = 300


def cnpj(root: str) -> str:
    """CNPJ sintético com dígitos verificadores calculados (raiz fictícia 999...)."""
    digits = [int(char) for char in root + "0001"]
    for weights in ([5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]):
        rest = sum(d * w for d, w in zip(digits, weights, strict=True)) % 11
        digits.append(0 if rest < 2 else 11 - rest)
    return "".join(map(str, digits))


class Stack:
    def __init__(self, project: str):
        check(project not in ("", "cbs-local"), "o smoke só roda em projeto descartável")
        check(bool(os.environ.get("CBS_COFRE_DIR")), "defina CBS_COFRE_DIR (pasta temporária)")
        self.project = project

    def compose(self, *args: str, env: dict | None = None, check_rc: bool = True) -> str:
        result = subprocess.run(["docker", "compose", "-p", self.project, *FILES, *args], capture_output=True, check=False,
                                text=True, env={**os.environ, **(env or {})}, timeout=600)
        if check_rc:
            check(result.returncode == 0, f"docker compose {args[0]}: {result.returncode}")
        return result.stdout + result.stderr

    def sql(self, statement: str) -> str:
        return self.compose("exec", "-T", "db", "psql", "-U", "cbs", "-d", "cbs", "-At", "-c", statement).strip()

    def reset_tokens(self) -> None:
        """Cada processo novo do worker pede um token; o orçamento real é 2/h. Só no banco descartável."""
        self.sql('DELETE FROM "RfbTokenReservation"')

    def python(self, service: str, code: str) -> str:
        return self.compose("exec", "-T", service, "/app/.venv/bin/python", "-c", code, check_rc=False).strip()


def session(base: str, user: dict, register: bool) -> Client:
    client = Client(base)
    if register:
        client.call("POST", "/api/auth/register", user)
    status, _ = client.call("POST", "/api/auth/login", {"email": user["email"], "password": user["password"]})
    check(status == 200 and bool(client.cookie), f"login {user['email']}: {status}")
    return client


def wait(client: Client, path: str, params: dict, done, label: str) -> dict:
    deadline = time.monotonic() + DEADLINE
    while time.monotonic() < deadline:
        status, body = client.call("GET", path, params=params)
        check(status == 200 and body is not None, f"GET {label}: {status}")
        if done(body):
            return body
        time.sleep(3)
    raise SmokeFailure(f"prazo esgotado: {label}")


def authorize_download_host(admin: Client, host: str) -> None:
    """SPEC 06F: autoriza o host observado na configuração da Receita (POST /api/v1/rfb/configuracao/hosts/...).
    PENDENTE da 06F-2: a rota ainda não existe e a variável antiga foi removida. Falha explícita, nunca silenciosa."""
    raise SmokeFailure("PENDENTE 06F-2: autorizar host de download pela configuração da Receita")


def run(base: str, stack: Stack) -> None:
    canary = f"canario-sintetico-{secrets.token_hex(12)}"
    responses: list[str] = []
    admin = session(base, ADMIN, register=True)

    def call(client, method, path, body=None, params=None, headers=None):
        status, data = client.call(method, path, body, params, headers)
        responses.append(json.dumps(data))
        return status, data

    status, rfb = call(admin, "GET", "/api/v1/rfb/status")
    check(status == 200 and rfb["cofre"] == "OK" and rfb["modoReal"] and rfb["aberturasPorDia"] == 4,
          f"status: {status} {rfb and rfb.get('cofre')}")
    check(rfb["ambiente"] == "homologacao", f"ambiente padrão: {rfb.get('ambiente')}")
    print("status: cofre OK, modo real ligado, cota 4, ambiente homologacao (Produção Restrita)")

    companies = {}
    for name, root in (("ok", "99900001"), ("recusa", "99900002"), ("timeout", "99900077")):
        status, created = call(admin, "POST", "/api/companies", {"cnpj": cnpj(root), "legalName": f"Sintética {name}"})
        check(status == 201, f"empresa {name}: {status}")
        companies[name] = (created["id"], root)
    company, root = companies["ok"]

    client_id = "cliente-sintetico-smoke-0001"
    status, saved = call(admin, "PUT", f"/api/v1/rfb/empresas/{company}/credencial",
                         {"clientId": client_id, "clientSecret": canary})
    check(status == 200 and saved["clientIdFinal"] == "0001", f"PUT credencial: {status}")
    for key, cid in (("recusa", "recusar-cliente-sintetico-0002"), ("timeout", "cliente-sintetico-smoke-0003")):
        status, _ = call(admin, "PUT", f"/api/v1/rfb/empresas/{companies[key][0]}/credencial",
                         {"clientId": cid, "clientSecret": canary})
        check(status == 200, f"PUT credencial {key}: {status}")
    print("credencial: gravada no cofre, só o final 0001 volta")

    # Negativos de acesso.
    status, _ = call(admin, "POST", "/api/users", {**OPERATOR, "role": "OPERADOR"})
    check(status == 201, f"operador: {status}")
    operator = session(base, OPERATOR, register=False)
    status, body = call(operator, "PUT", f"/api/v1/rfb/empresas/{company}/credencial",
                        {"clientId": "x", "clientSecret": "y"})
    check(status == 403 and body["code"] == "FORBIDDEN", f"operador PUT: {status}")
    status, _ = call(admin, "POST", "/api/v1/rfb/consultas", {"companyId": company, "feed": "DEBITOS",
                     "confirmacaoRaiz": root}, headers={"Origin": "http://outra.origem.invalid", "Idempotency-Key": "x"})
    check(status == 403, f"origem cruzada: {status}")
    print("acesso: operador 403, origem cruzada 403")

    # Matriz de política no cofre real (a API não lê; o worker não grava nem destrói).
    ref = "rfb-" + hashlib.sha256(f"producao|{client_id}".encode()).hexdigest()[:32]
    probe = ("import asyncio;from cbs.cofre import build_cofre,CofreNegado\n"
             "async def m():\n c=build_cofre()\n try:\n  await c.{op}\n  print('PERMITIDO')\n"
             " except CofreNegado:\n  print('NEGADO')\nasyncio.run(m())")
    check(stack.python("api", probe.format(op=f"ler('{ref}')")).endswith("NEGADO"), "API conseguiu ler o cofre")
    check(stack.python("rfb-worker", probe.format(op=f"gravar('{ref}','x','y')")).endswith("NEGADO"),
          "worker conseguiu gravar no cofre")
    check(stack.python("rfb-worker", probe.format(op=f"destruir('{ref}')")).endswith("NEGADO"),
          "worker conseguiu destruir no cofre")
    print("cofre: API lendo = 403, worker gravando/destruindo = 403")

    # Teste de conexão: raiz errada 422; OK; credencial recusada mostra HTTP 401 e invalid_client.
    status, body = call(admin, "POST", f"/api/v1/rfb/empresas/{company}/teste-conexao", {"confirmacaoRaiz": "99999999"},
                        headers={"Idempotency-Key": "smoke-teste-0"})
    check(status == 422 and body["code"] == "CONFIRMACAO_DIVERGENTE", f"raiz errada: {status}")
    for key, expected in (("ok", "OK"), ("recusa", "FALHOU")):
        target, target_root = companies[key]
        status, created = call(admin, "POST", f"/api/v1/rfb/empresas/{target}/teste-conexao",
                               {"confirmacaoRaiz": target_root}, headers={"Idempotency-Key": f"smoke-teste-{key}"})
        check(status == 202, f"teste {key}: {status}")
        result = wait(admin, f"/api/v1/rfb/empresas/{target}/teste-conexao/{created['testeId']}", {},
                      lambda body: body["estado"] != "AGUARDANDO", f"teste {key}")
        check(result["estado"] == expected, f"teste {key}: {result['estado']}")
        if key == "recusa":
            check(result["httpStatus"] == 401 and result["erroOauth"] == "invalid_client", "diagnóstico do 401")
    print("teste de conexão: OK; recusado com HTTP 401 invalid_client, sem corpo")

    # Recusa de token não prende cota: consulta da empresa recusada vira ERRO local.
    target, target_root = companies["recusa"]
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": target, "feed": "DEBITOS", "confirmacaoRaiz": target_root},
                           headers={"Idempotency-Key": "smoke-recusa"})
    check(status == 202, f"consulta recusada: {status}")
    detail = wait(admin, f"/api/v1/rfb/consultas/{created['jobId']}", {"companyId": target},
                  lambda body: body["terminal"], "consulta recusada")
    check(detail["situacao"] == "ERRO" and detail["erro"]["code"] == "RFB_TOKEN_RECUSADO", "recusa local")
    reservations = stack.sql("SELECT count(*) FROM \"QuotaReservation\" q JOIN \"Job\" j ON j.\"syncRequestId\" = "
                             f"q.\"requestId\" WHERE j.\"id\" = '{created['jobId']}'")
    check(reservations == "0", "recusa de token reservou cota")
    print("token recusado: ERRO local sem reserva de cota")

    # Timeout no POST: um único POST, abertura incerta.
    target, target_root = companies["timeout"]
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": target, "feed": "DEBITOS", "confirmacaoRaiz": target_root},
                           headers={"Idempotency-Key": "smoke-timeout"})
    detail = wait(admin, f"/api/v1/rfb/consultas/{created['jobId']}", {"companyId": target},
                  lambda body: body["terminal"], "timeout")
    check(detail["situacao"] == "ABERTURA_INCERTA", f"timeout: {detail['situacao']}")
    print("timeout na abertura: ABERTURA_INCERTA")

    # Confirmação vencida: worker parado, job envelhecido no banco, zero requisição ao voltar.
    stack.compose("stop", "rfb-worker")
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": company, "feed": "CREDITOS", "confirmacaoRaiz": root},
                           headers={"Idempotency-Key": "smoke-expirada"})
    check(status == 202, f"consulta expirada: {status}")
    stack.sql(f"UPDATE \"Job\" SET \"createdAt\" = now() - interval '16 minutes' WHERE \"id\" = '{created['jobId']}'")
    stack.reset_tokens()
    stack.compose("start", "rfb-worker")
    detail = wait(admin, f"/api/v1/rfb/consultas/{created['jobId']}", {"companyId": company},
                  lambda body: body["terminal"], "expirada")
    check(detail["erro"]["code"] == "CONFIRMACAO_EXPIRADA", "confirmação vencida")
    print("confirmação vencida: CONFIRMACAO_EXPIRADA sem requisição")

    # Fluxo feliz até aguardar host, com reinício do cofre e do worker no meio.
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root},
                           headers={"Idempotency-Key": "smoke-debitos"})
    check(status == 202, f"consulta débitos: {status}")
    job = created["jobId"]
    opened = wait(admin, f"/api/v1/rfb/consultas/{job}", {"companyId": company},
                  lambda body: body["tiquete"] is not None, "abertura")
    stack.compose("restart", "openbao", "rfb-worker")
    stack.reset_tokens()
    concluded = wait(admin, f"/api/v1/rfb/consultas/{job}", {"companyId": company},
                     lambda body: body["aguardandoHost"], "aguardando host")
    check(concluded["tiquete"] == opened["tiquete"], "o tíquete mudou depois do reinício")
    check(concluded["downloadHost"] == STUB_HOST and concluded["prazoDownloadAte"], "host e prazo")
    logs = stack.compose("logs", "--no-color", "rfb-worker")
    check("rfb_stub action=objeto" not in logs, "GET ao objeto com host fora da lista")
    print("aguardando host: mesmo tíquete após reinício, zero GET ao objeto")

    # Host liberado na configuração: pede link novo, baixa e promove em homologacao (Produção Restrita).
    # SPEC 06F: CBS_RFB_DOWNLOAD_HOSTS foi removida (impede a partida do worker); o host passa a ser autorizado por um
    # ADMIN na configuração do banco (HOST_AUTORIZADO, rota da 06F-2). Até lá este passo falha de forma explícita.
    authorize_download_host(admin, STUB_HOST)
    stack.reset_tokens()
    stack.sql(f"UPDATE \"Job\" SET \"nextAttemptAt\" = now() WHERE \"id\" = '{job}'")
    promoted = wait(admin, f"/api/v1/rfb/consultas/{job}", {"companyId": company},
                    lambda body: body["ingestao"]["estado"] in ("PROMOVIDA", "REJEITADA"), "promoção")
    check(promoted["ingestao"]["estado"] == "PROMOVIDA", f"promoção: {promoted['ingestao']['estado']}")
    count = stack.sql("SELECT count(*) FROM \"SourceBatch\" WHERE \"environment\" = 'homologacao' "
                      f"AND \"baseCnpj\" = '{root}'")
    check(count == "1", f"lote homologacao: {count}")
    other = stack.sql("SELECT count(*) FROM \"SourceBatch\" WHERE \"environment\" = 'producao'")
    check(other == "0", f"lote em producao: {other}")
    logs = stack.compose("logs", "--no-color", "rfb-worker")
    check("prefixo=prr" in logs and "prefixo=producao" not in logs, "o stub recebeu caminho fora de /prr-")
    print("host liberado: lote homologacao promovido; stub só recebeu /prr-apuracao-cbs/v2")

    # Relatórios: seletor lista o QAS; Receita do banco com procedência do ambiente; SAP não disponível.
    status, body = call(admin, "GET", "/api/v1/relatorios/ambientes")
    check(status == 200 and [a["environment"] for a in body["ambientes"]] == ["demo", "homologacao"],
          f"ambientes: {status}")
    status, body = call(admin, "GET", "/api/v1/relatorios/escopos", params={"environment": "homologacao"})
    escopo = next((m for m in body["matrizes"] if m["baseCnpj"] == root), None) if status == 200 else None
    check(escopo is not None and escopo["pas"], f"escopos homologacao: {status}")
    status, body = call(admin, "GET", "/api/v1/relatorios/resumo", params={
        "environment": "homologacao", "baseCnpj": root, "pa": escopo["pas"][0], "visao": "debitos"})
    check(status == 200, f"resumo homologacao: {status}")
    contexto = body["contexto"]
    check(contexto["environment"] == "homologacao"
          and contexto["procedencia"]["receita"]["rotulo"] == "Receita Federal · Produção Restrita (QAS)"
          and contexto["procedencia"]["sap"]["codigo"] == "NAO_DISPONIVEL", "procedência do QAS")
    status, body = call(operator, "GET", "/api/v1/relatorios/resumo", params={
        "environment": "homologacao", "baseCnpj": root, "pa": escopo["pas"][0], "visao": "debitos"})
    check(status == 403, f"operador lendo QAS: {status}")
    status, body = call(admin, "GET", "/api/v1/relatorios/escopos", params={"environment": "demo"})
    check(status == 200 and all(m["baseCnpj"] != root for m in body["matrizes"]), "QAS apareceu na demonstração")
    print("relatórios: QAS no seletor, procedência do ambiente, SAP não disponível, operador 403, demo sem QAS")

    # Cota: já há uma abertura de débitos hoje; mais 3 enchem o limite 4; a 5ª é 429.
    for index in range(3):
        status, _ = call(admin, "POST", "/api/v1/rfb/consultas",
                         {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root},
                         headers={"Idempotency-Key": f"smoke-cota-{index}"})
        check(status == 202, f"cota {index}: {status}")
    status, body = call(admin, "POST", "/api/v1/rfb/consultas",
                        {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root},
                        headers={"Idempotency-Key": f"smoke-cota-{uuid.uuid4()}"})
    check(status == 429 and body["code"] == "QUOTA_EXHAUSTED", f"5ª abertura: {status}")
    print("cota: 5ª abertura do dia = 429")

    # Rotas de demonstração não enxergam o ambiente real.
    status, body = call(admin, "GET", "/api/v1/sincronizacoes", params={"environment": "demo", "baseCnpj": root})
    check(status == 200 and body["itens"] == [], "homologacao apareceu na rota demo")
    status, _ = call(admin, "GET", "/api/v1/sincronizacoes", params={"environment": "homologacao", "baseCnpj": root})
    check(status == 422, f"rota demo aceitou homologacao: {status}")
    # SPEC 06E (defeito): o simulador recusa a raiz de uma empresa cadastrada fora das raízes sintéticas.
    status, _ = call(admin, "POST", "/api/companies", {"cnpj": cnpj("11222333"), "legalName": "Sintética cadastrada"})
    check(status == 201, f"empresa não sintética: {status}")
    status, body = call(admin, "POST", "/api/v1/sincronizacoes", {"environment": "demo", "baseCnpj": "11222333",
                        "feed": "DEBITOS"}, headers={"Idempotency-Key": "smoke-demo-cadastrada"})
    check(status == 422 and body["code"] == "RAIZ_DE_EMPRESA_CADASTRADA", f"demo com raiz cadastrada: {status}")
    print("demo: dados do ambiente real invisíveis; raiz cadastrada recusada pelo simulador")

    # Cofre parado: 503 sem linha ATIVA nova.
    stack.compose("stop", "openbao")
    status, body = call(admin, "PUT", f"/api/v1/rfb/empresas/{company}/credencial",
                        {"clientId": "cliente-sintetico-novo-0009", "clientSecret": canary})
    check(status == 503 and body["code"] == "COFRE_INDISPONIVEL", f"cofre parado: {status}")
    stack.compose("start", "openbao")
    wait(admin, "/api/v1/rfb/status", {}, lambda body: body["cofre"] == "OK", "cofre de volta")
    status, credential = call(admin, "GET", f"/api/v1/rfb/empresas/{company}/credencial")
    check(credential["clientIdFinal"] == "0001", "credencial mudou com o cofre parado")
    print("cofre parado: 503, credencial anterior intacta")

    # Canário: em nenhuma resposta, log, banco, inspect ou processo.
    haystacks = {
        "respostas": "\n".join(responses),
        "logs": stack.compose("logs", "--no-color", "api", "persistence", "rfb-worker", "openbao", "cofre-init"),
        "pg_dump": stack.compose("exec", "-T", "db", "pg_dump", "-U", "cbs", "-d", "cbs"),
        "inspect": subprocess.run(["docker", "inspect", *stack.compose("ps", "-q").split()], capture_output=True, check=False,
                                  text=True).stdout,
        "ps": "\n".join(stack.compose("top", service, check_rc=False) for service in ("api", "rfb-worker", "openbao")),
    }
    for name, text in haystacks.items():
        check(canary not in text, f"canário encontrado em {name}")
        check("assinatura=stub-sintetica" not in text, f"URL assinada encontrada em {name}")
    print("canário: ausente de respostas, logs, pg_dump, docker inspect e ps")

    # Revogar destrói no cofre.
    status, _ = call(admin, "DELETE", f"/api/v1/rfb/empresas/{company}/credencial")
    check(status == 204, f"revogar: {status}")
    check(stack.python("rfb-worker", "import asyncio;from cbs.cofre import build_cofre,SegredoAusente\n"
                       "async def m():\n try:\n  await build_cofre().ler('" + ref + "')\n  print('EXISTE')\n"
                       " except SegredoAusente:\n  print('AUSENTE')\nasyncio.run(m())").endswith("AUSENTE"),
          "segredo continua no cofre após revogar")
    print("revogação: segredo apagado do cofre")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:18095")
    parser.add_argument("--compose-project", required=True)
    args = parser.parse_args()
    try:
        run(args.base, Stack(args.compose_project))
    except (SmokeFailure, KeyError, TypeError) as error:
        print(f"smoke cofre reprovado: {error}", file=sys.stderr)
        return 1
    print("smoke cofre aprovado")
    return 0


if __name__ == "__main__":
    sys.exit(main())
