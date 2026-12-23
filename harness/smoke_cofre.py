"""Smoke da SPEC 06D/06E: cofre OpenBao + credencial + rfb-worker contra o stub sintético da Receita. Só biblioteca padrão.

SPEC 06E/06F: o seed da configuração deixa a Produção Restrita (homologacao) ativa; o smoke confere que o stub só
recebeu o caminho `/prr-apuracao-cbs/v2`, que o lote é gravado em homologacao e aparece em /relatorios com a procedência do
ambiente, e que a demonstração recusa a raiz de empresa cadastrada.

SPEC 06F-2: credencial por ambiente (`/credenciais/{ambiente}`), teste e consulta com `versaoConfiguracao` (versão
velha = 409 sem job) e host de download autorizado pela configuração (`POST /api/v1/rfb/configuracao/hosts/...`),
nunca por variável de ambiente.

SPEC 06F-4: `GET /api/v1/rfb/monitoramento` (ADMIN; operador 403) conta o job concluído em QAS depois da consulta,
sem raiz nem credentialRef.

SPEC 06F-3: eventos da integração em `GET /api/v1/rfb/eventos` (ADMIN; operador 403): a sequência troca de host →
credencial → teste → consulta → ingestão aparece com o correlationId da consulta, sem raiz, CNPJ, ticket ou canário.

SPEC 06G: trilha de auditoria por consulta (`GET /api/v1/rfb/consultas/{id}/auditoria`, ADMIN; operador 403; outra
empresa 404) em ordem cronológica, com o código HTTP de cada passo (201 na abertura, 200 na situação e no GET do
arquivo, 401 no token recusado) e o motivo TIMEOUT sem status na abertura que estourou o tempo; o teste de conexão OK
mostra HTTP 200.

SPEC 06I: créditos, pagamentos e recolhimentos pelo mesmo fluxo real (stub), lotes só em homologacao, visão APIs com os
quatro feeds sem histórico pendente, Caixa com as duas perspectivas sem soma, fornecedor do crédito vindo do recolhimento
e chave canário pesquisada em Caixa ausente dos logs (inclusive o do nginx).

Uso (projeto DESCARTÁVEL, nunca o cbs-local; pasta do cofre temporária, nunca ~/.cbs-cofre):
  CBS_COFRE_DIR=$(mktemp -d "$HOME/cbs-cofre-smoke.XXXXXX") sh scripts/preparar_cofre.sh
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
AMBIENTE = "homologacao"  # o seed da configuração deixa a Produção Restrita ativa
CRED = f"/credenciais/{AMBIENTE}"
DEADLINE = 300
# Identificadores dos arquivos sintéticos (RfbSimulator._apuracao): consumidor/adquirente, fornecedor e chaves.
STUB_NIS = ("99900002000100", "99900003000100")
STUB_KEYS = ("SIMULADA-NFE-DEBITO-0001", "SIMULADA-NFE-CREDITO-0001")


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
        folder = os.environ.get("CBS_COFRE_DIR", "")
        check(bool(folder), "defina CBS_COFRE_DIR (pasta temporária)")
        check(os.path.realpath(folder) != os.path.realpath(os.path.expanduser("~/.cbs-cofre")),
              "CBS_COFRE_DIR não pode ser a pasta do cofre do usuário (~/.cbs-cofre)")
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


def config_version(admin: Client) -> int:
    """Versão vigente da configuração, como a tela lê (status), para teste de conexão e consultas."""
    status, body = admin.call("GET", "/api/v1/rfb/status")
    check(status == 200 and isinstance(body.get("versaoConfiguracao"), int), f"versão da configuração: {status}")
    return body["versaoConfiguracao"]


def authorize_download_host(admin: Client, operator: Client, host: str) -> int:
    """SPEC 06F-2: o host observado aparece na configuração e um ADMIN o autoriza com a versão que leu (GET da versão,
    POST do host). Confere antes: operador 403, versão velha 409 e host não observado 422. Devolve a versão nova."""
    status, config = admin.call("GET", "/api/v1/rfb/configuracao")
    check(status == 200 and config["ambiente"] == AMBIENTE, f"GET configuração: {status}")
    base = config["versao"]
    observed = {item["host"]: item for item in config["ambientes"][AMBIENTE]["hostsObservados"] or []}
    item = observed.get(host)
    check(item is not None and not item["autorizado"] and item["autorizavel"] and item["aguardando"] >= 1,
          "host observado ausente, já autorizado ou sem consulta aguardando")
    path = f"/api/v1/rfb/configuracao/hosts/{AMBIENTE}"
    status, _ = operator.call("POST", path, {"versaoBase": base, "host": host})
    check(status == 403, f"operador autorizando host: {status}")
    status, body = admin.call("POST", path, {"versaoBase": base, "host": "nunca-visto.stub-receita.example"})
    check(status == 422 and body["code"] == "HOST_NAO_OBSERVADO", f"host não observado: {status}")
    if base > 1:
        status, body = admin.call("POST", path, {"versaoBase": base - 1, "host": host})
        check(status == 409 and body["code"] == "CONFIG_DESATUALIZADA", f"versão velha: {status}")
    status, body = admin.call("POST", path, {"versaoBase": base, "host": host})
    check(status == 200 and body["alterada"] and body["versao"] == base + 1
          and host in body["ambientes"][AMBIENTE]["hostsDownload"], f"autorizar host: {status}")
    return body["versao"]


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
    status, saved = call(admin, "PUT", f"/api/v1/rfb/empresas/{company}{CRED}",
                         {"clientId": client_id, "clientSecret": canary})
    check(status == 200 and saved["clientIdFinal"] == "0001" and saved["ambiente"] == AMBIENTE, f"PUT credencial: {status}")
    for key, cid in (("recusa", "recusar-cliente-sintetico-0002"), ("timeout", "cliente-sintetico-smoke-0003")):
        status, _ = call(admin, "PUT", f"/api/v1/rfb/empresas/{companies[key][0]}{CRED}",
                         {"clientId": cid, "clientSecret": canary})
        check(status == 200, f"PUT credencial {key}: {status}")
    status, other = call(admin, "GET", f"/api/v1/rfb/empresas/{company}/credenciais/producao")
    check(status == 200 and other["situacao"] == "SEM", f"credencial PRD: {status}")
    print("credencial: gravada no cofre em homologacao, só o final 0001 volta; PRD continua sem credencial")
    version = config_version(admin)

    # Negativos de acesso.
    status, _ = call(admin, "POST", "/api/users", {**OPERATOR, "role": "OPERADOR"})
    check(status == 201, f"operador: {status}")
    operator = session(base, OPERATOR, register=False)
    status, body = call(operator, "PUT", f"/api/v1/rfb/empresas/{company}{CRED}",
                        {"clientId": "x", "clientSecret": "y"})
    check(status == 403 and body["code"] == "FORBIDDEN", f"operador PUT: {status}")
    status, _ = call(admin, "POST", "/api/v1/rfb/consultas", {"companyId": company, "feed": "DEBITOS",
                     "confirmacaoRaiz": root, "versaoConfiguracao": version},
                     headers={"Origin": "http://outra.origem.invalid", "Idempotency-Key": "x"})
    check(status == 403, f"origem cruzada: {status}")
    status, _ = call(operator, "GET", "/api/v1/rfb/configuracao")
    check(status == 403, f"operador lendo a configuração: {status}")
    print("acesso: operador 403 (credencial e configuração), origem cruzada 403")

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
    status, body = call(admin, "POST", f"/api/v1/rfb/empresas/{company}/teste-conexao", {"confirmacaoRaiz": "99999999",
                        "versaoConfiguracao": version}, headers={"Idempotency-Key": "smoke-teste-0"})
    check(status == 422 and body["code"] == "CONFIRMACAO_DIVERGENTE", f"raiz errada: {status}")
    for key, expected in (("ok", "OK"), ("recusa", "FALHOU")):
        target, target_root = companies[key]
        status, created = call(admin, "POST", f"/api/v1/rfb/empresas/{target}/teste-conexao",
                               {"confirmacaoRaiz": target_root, "versaoConfiguracao": version},
                               headers={"Idempotency-Key": f"smoke-teste-{key}"})
        check(status == 202, f"teste {key}: {status}")
        result = wait(admin, f"/api/v1/rfb/empresas/{target}/teste-conexao/{created['testeId']}", {},
                      lambda body: body["estado"] != "AGUARDANDO", f"teste {key}")
        check(result["estado"] == expected, f"teste {key}: {result['estado']}")
        if key == "ok":
            check(result["httpStatus"] == 200, f"SPEC 06G: teste OK sem HTTP 200: {result['httpStatus']}")
        if key == "recusa":
            check(result["httpStatus"] == 401 and result["erroOauth"] == "invalid_client", "diagnóstico do 401")
    print("teste de conexão: OK; recusado com HTTP 401 invalid_client, sem corpo")

    # Recusa de token não prende cota: consulta da empresa recusada vira ERRO local.
    target, target_root = companies["recusa"]
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": target, "feed": "DEBITOS", "confirmacaoRaiz": target_root, "versaoConfiguracao": version},
                           headers={"Idempotency-Key": "smoke-recusa"})
    check(status == 202, f"consulta recusada: {status}")
    detail = wait(admin, f"/api/v1/rfb/consultas/{created['jobId']}", {"companyId": target},
                  lambda body: body["terminal"], "consulta recusada")
    check(detail["situacao"] == "ERRO" and detail["erro"]["code"] == "RFB_TOKEN_RECUSADO", "recusa local")
    refused_job = created["jobId"]
    reservations = stack.sql("SELECT count(*) FROM \"QuotaReservation\" q JOIN \"Job\" j ON j.\"syncRequestId\" = "
                             f"q.\"requestId\" WHERE j.\"id\" = '{created['jobId']}'")
    check(reservations == "0", "recusa de token reservou cota")
    print("token recusado: ERRO local sem reserva de cota")

    # Timeout no POST: um único POST, abertura incerta.
    target, target_root = companies["timeout"]
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": target, "feed": "DEBITOS", "confirmacaoRaiz": target_root, "versaoConfiguracao": version},
                           headers={"Idempotency-Key": "smoke-timeout"})
    detail = wait(admin, f"/api/v1/rfb/consultas/{created['jobId']}", {"companyId": target},
                  lambda body: body["terminal"], "timeout")
    check(detail["situacao"] == "ABERTURA_INCERTA", f"timeout: {detail['situacao']}")
    timeout_job = created["jobId"]
    print("timeout na abertura: ABERTURA_INCERTA")

    # Confirmação vencida: worker parado, job envelhecido no banco, zero requisição ao voltar.
    stack.compose("stop", "rfb-worker")
    status, created = call(admin, "POST", "/api/v1/rfb/consultas",
                           {"companyId": company, "feed": "CREDITOS", "confirmacaoRaiz": root, "versaoConfiguracao": version},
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
                           {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root, "versaoConfiguracao": version},
                           headers={"Idempotency-Key": "smoke-debitos"})
    check(status == 202, f"consulta débitos: {status}")
    job = created["jobId"]
    job_correlation = created["correlationId"]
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

    # Host liberado na configuração (SPEC 06F-2): um ADMIN autoriza o host observado; a mesma transação acorda o job.
    old_version = version
    version = authorize_download_host(admin, operator, STUB_HOST)
    stack.reset_tokens()
    promoted = wait(admin, f"/api/v1/rfb/consultas/{job}", {"companyId": company},
                    lambda body: not body["aguardandoHost"], "job acordado pela autorização")
    print(f"host autorizado pela configuração: versão {old_version}→{version}, job acordado sem reiniciar o worker")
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

    # Versão velha depois da autorização: 409, nenhum job novo.
    jobs_before = stack.sql('SELECT count(*) FROM "Job"')
    status, body = call(admin, "POST", "/api/v1/rfb/consultas",
                        {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root, "versaoConfiguracao": old_version},
                        headers={"Idempotency-Key": "smoke-versao-velha"})
    check(status == 409 and body["code"] == "CONFIG_DESATUALIZADA", f"versão velha: {status}")
    check(stack.sql('SELECT count(*) FROM "Job"') == jobs_before, "versão velha criou job")
    print("versão velha da configuração: 409 CONFIG_DESATUALIZADA, nenhum job")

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
    # SPEC 06A (ADR 020 D3): sem vínculo com a raiz = 404 de escopo, igual ao inexistente.
    check(status == 404 and body["code"] == "NOT_FOUND", f"operador sem vínculo lendo QAS: {status}")
    status, body = call(admin, "GET", "/api/v1/relatorios/escopos", params={"environment": "demo"})
    check(status == 200 and all(m["baseCnpj"] != root for m in body["matrizes"]), "QAS apareceu na demonstração")
    print("relatórios: QAS no seletor, procedência do ambiente, SAP não disponível, operador sem vínculo 404, demo sem QAS")

    # Cota: já há uma abertura de débitos hoje; mais 3 enchem o limite 4; a 5ª é 429.
    for index in range(3):
        status, _ = call(admin, "POST", "/api/v1/rfb/consultas",
                         {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root, "versaoConfiguracao": version},
                         headers={"Idempotency-Key": f"smoke-cota-{index}"})
        check(status == 202, f"cota {index}: {status}")
    status, body = call(admin, "POST", "/api/v1/rfb/consultas",
                        {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": root, "versaoConfiguracao": version},
                        headers={"Idempotency-Key": f"smoke-cota-{uuid.uuid4()}"})
    check(status == 429 and body["code"] == "QUOTA_EXHAUSTED", f"5ª abertura: {status}")
    print("cota: 5ª abertura do dia = 429")

    tickets, search = check_financial_feeds(call, admin, stack, company, root, version)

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
    status, body = call(admin, "PUT", f"/api/v1/rfb/empresas/{company}{CRED}",
                        {"clientId": "cliente-sintetico-novo-0009", "clientSecret": canary})
    check(status == 503 and body["code"] == "COFRE_INDISPONIVEL", f"cofre parado: {status}")
    stack.compose("start", "openbao")
    wait(admin, "/api/v1/rfb/status", {}, lambda body: body["cofre"] == "OK", "cofre de volta")
    status, credential = call(admin, "GET", f"/api/v1/rfb/empresas/{company}{CRED}")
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
    check_logs(stack, (root, cnpj(root), *STUB_NIS, *STUB_KEYS, search, opened["tiquete"], *tickets))

    # Revogar destrói no cofre.
    status, _ = call(admin, "DELETE", f"/api/v1/rfb/empresas/{company}{CRED}")
    check(status == 204, f"revogar: {status}")
    check(stack.python("rfb-worker", "import asyncio;from cbs.cofre import build_cofre,SegredoAusente\n"
                       "async def m():\n try:\n  await build_cofre().ler('" + ref + "')\n  print('EXISTE')\n"
                       " except SegredoAusente:\n  print('AUSENTE')\nasyncio.run(m())").endswith("AUSENTE"),
          "segredo continua no cofre após revogar")
    print("revogação: segredo apagado do cofre")
    check_events(call, admin, operator, job, job_correlation, (canary, root, opened["tiquete"], client_id, STUB_HOST))
    check_monitoring(call, admin, operator, (canary, root, ref, opened["tiquete"], client_id, STUB_HOST, company, job))
    check_audit(call, admin, operator, companies, job, refused_job, timeout_job,
                (canary, root, cnpj(root), ref, opened["tiquete"], client_id, STUB_HOST, "assinatura="))


def check_financial_feeds(call, admin: Client, stack: Stack, company: str, root: str, version: int) -> tuple[list, str]:
    """SPEC 06I: os outros três feeds pelo fluxo real, com a cota de DEBITOS já esgotada (a cota é por feed)."""
    stack.reset_tokens()

    def ask(feed: str, key: str) -> tuple[int, dict]:
        return call(admin, "POST", "/api/v1/rfb/consultas", {"companyId": company, "feed": feed, "confirmacaoRaiz": root,
                    "versaoConfiguracao": version}, headers={"Idempotency-Key": key})

    status, _ = ask("DARF", "smoke-06i-darf")
    check(status == 422, f"DARF aceito como feed: {status}")
    tickets = []
    for feed in ("CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"):
        status, created = ask(feed, f"smoke-06i-{feed}")
        check(status == 202, f"consulta {feed}: {status}")
        done = wait(admin, f"/api/v1/rfb/consultas/{created['jobId']}", {"companyId": company},
                    lambda body: body["ingestao"]["estado"] in ("PROMOVIDA", "REJEITADA") or body["erro"], feed)
        check(done["ingestao"]["estado"] == "PROMOVIDA", f"{feed}: {done['ingestao']['estado']} {done['erro']}")
        tickets.append(done["tiquete"])
    status, _ = ask("RECOLHIMENTOS", "smoke-06i-PAGAMENTOS")
    check(status == 409, f"mesma chave com outro feed: {status}")
    logs = stack.compose("logs", "--no-color", "rfb-worker")
    check(all(logs.count(f" feed={feed}\n") == 1 for feed in ("creditos", "pagamentos", "recolhimentos")),
          "o stub não recebeu uma abertura em cada caminho de feed")
    check("prefixo=producao" not in logs, "o stub recebeu caminho de Produção")
    # As aberturas extras do teste de cota também viram lote de DEBITOS: aqui só importam ambiente e origem.
    batches = stack.sql('SELECT DISTINCT "environment" || \':\' || "origin" FROM "SourceBatch" ORDER BY 1').split()
    check(batches == [f"{AMBIENTE}:RFB_{feed}" for feed in ("CREDITOS", "DEBITOS", "PAGAMENTOS", "RECOLHIMENTOS")],
          f"lotes por ambiente: {batches}")
    print("06I: créditos, pagamentos e recolhimentos promovidos só em homologacao; DARF 422; cota por feed")

    scope = {"environment": AMBIENTE, "baseCnpj": root}
    status, apis = call(admin, "GET", "/api/v1/relatorios/apis", params=scope)
    check(status == 200 and [f["feed"] for f in apis["feeds"]] == ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]
          and all(f["lotes"] >= 1 and f["semHistorico"] == 0 for f in apis["feeds"]), f"visão APIs: {status}")
    for perspective, lines, total in (("pagamentos", 2, "1469.12"), ("recolhimentos", 1, "1234.56")):
        status, body = call(admin, "GET", f"/api/v1/relatorios/caixa/{perspective}", params={**scope, "pa": "2026-11"})
        check(status == 200 and body["total"] == lines and body["totais"]["total"] == total
              and body["contexto"]["perspectiva"] == perspective, f"caixa {perspective}: {status}")
        check(body["contexto"]["regras"]["perspectivas"] == "PAGAMENTOS_E_RECOLHIMENTOS_NUNCA_SOMADOS", "regra da caixa")
    status, body = call(admin, "GET", "/api/v1/relatorios/creditos/fornecedores", params={**scope, "pa": "2026-11"})
    check(status == 200 and body["contexto"]["aprovacaoFiscal"] == "NAO_APROVADA", f"fornecedores: {status}")
    text = json.dumps(body)
    check(STUB_NIS[1] in text and "RECOLHIMENTO" in text, "fornecedor do crédito não veio do recolhimento")
    print("06I: APIs com quatro feeds e semHistorico=0; Caixa com 1469.12 e 1234.56 em perspectivas separadas; "
          "fornecedor do crédito pelo recolhimento (NAO_APROVADA)")

    # Chave canário pesquisada em Caixa, pela API e pela URL da tela, com o referer que um navegador poderia mandar.
    search = f"CANARIO-CHAVE-{secrets.token_hex(12)}"
    referer = {"Referer": f"{admin.base}/relatorios?visao=caixa&chave={search}"}
    status, body = call(admin, "GET", "/api/v1/relatorios/caixa/pagamentos",
                        params={**scope, "pa": "2026-11", "chave": search}, headers=referer)
    check(status == 200 and body["total"] == 0, f"busca por chave: {status}")
    admin.call("GET", "/relatorios", params={"visao": "caixa", "raiz": root, "chave": search}, headers=referer)
    return tickets, search


def check_logs(stack: Stack, forbidden: tuple) -> None:
    """SPEC 06I: nenhum serviço registra raiz, NI, chave ou tíquete; o nginx registra só método e caminho."""
    web = stack.compose("logs", "--no-color", "web")
    check("GET /api/v1/relatorios/caixa/pagamentos 200 " in web, "o log de acesso do nginx sumiu")
    for service in ("web", "api", "persistence", "rfb-worker"):
        logs = web if service == "web" else stack.compose("logs", "--no-color", service)
        for index, value in enumerate(forbidden):
            check(value not in logs, f"identificador {index} no log de {service}")
    print("logs: web, api, persistence e rfb-worker sem raiz, NI, chave (inclusive a canário) ou tíquete")


def audit_of(call, client: Client, company: str, job: str) -> tuple[int, dict]:
    return call(client, "GET", f"/api/v1/rfb/consultas/{job}/auditoria", params={"companyId": company})


def check_audit(call, admin: Client, operator: Client, companies: dict, job: str, refused_job: str, timeout_job: str,
                forbidden: tuple) -> None:
    """SPEC 06G: a trilha de cada consulta mostra o código HTTP de cada passo, sem dado fiscal nem segredo."""
    company = companies["ok"][0]
    status, _ = audit_of(call, operator, company, job)
    check(status == 403, f"operador lendo a trilha: {status}")
    status, body = audit_of(call, admin, companies["recusa"][0], job)
    check(status == 404 and body["code"] == "CONSULTA_NAO_ENCONTRADA", f"trilha por outra empresa: {status}")
    status, trail = audit_of(call, admin, company, job)
    check(status == 200 and trail["jobId"] == job and trail["ambiente"] == AMBIENTE, f"trilha: {status}")
    ids = [item["id"] for item in trail["eventos"]]
    check(ids == sorted(ids) and len(set(ids)) == len(ids), "trilha fora da ordem cronológica")
    steps = {(item["tipo"], item["codigo"]): item for item in trail["eventos"]}
    for key, http in ((("CONSULTA_ESTADO", "OPENED"), 201), (("CONSULTA_ESTADO", "SITUACAO_CONCLUIDA"), 200),
                      (("CONSULTA_INGERIDA", "PROMOVIDA"), 200)):
        check(key in steps and steps[key]["httpStatus"] == http, f"HTTP de {key}: {steps.get(key, {}).get('httpStatus')}")
    check(steps[("CONSULTA_SOLICITADA", "DEBITOS")]["httpStatus"] is None, "solicitação não tem resposta da Receita")
    check(all(item["associacao"] == "CONSULTA" for item in trail["eventos"]), "evento associado só pelo protocolo")
    tokens = [item for item in trail["eventos"] if item["tipo"] == "TOKEN_DESFECHO"]
    check(all(item["httpStatus"] == 200 for item in tokens if item["codigo"] == "ISSUED"), "token emitido sem HTTP 200")
    status, refused = audit_of(call, admin, companies["recusa"][0], refused_job)
    rejected = [item for item in refused["eventos"] if item["codigo"] == "RFB_TOKEN_RECUSADO"] if status == 200 else []
    check(rejected and rejected[0]["httpStatus"] == 401, f"recusa do token sem HTTP 401: {status}")
    status, slow = audit_of(call, admin, companies["timeout"][0], timeout_job)
    uncertain = [item for item in slow["eventos"] if item["codigo"] == "ABERTURA_INCERTA"] if status == 200 else []
    check(uncertain and uncertain[0]["httpStatus"] is None and uncertain[0]["motivo"] == "TIMEOUT",
          f"timeout sem motivo TIMEOUT: {uncertain[:1]}")
    text = json.dumps([trail, refused, slow])
    for value in forbidden:
        check(value not in text, "identificador ou segredo na trilha")
    print(f"auditoria: {len(trail['eventos'])} eventos em ordem; HTTP 201/200/200 na consulta, 401 no token recusado, "
          "TIMEOUT sem status na abertura; operador 403, outra empresa 404, sem dado fiscal")


def check_events(call, admin: Client, operator: Client, job: str, correlation: str, forbidden: tuple) -> None:
    """SPEC 06F-3: os fatos do smoke viraram eventos (na transação de cada fato), sem payload nem identificador fiscal."""
    status, _ = call(operator, "GET", "/api/v1/rfb/eventos")
    check(status == 403, f"operador lendo eventos: {status}")
    items, cursor = [], None
    for _ in range(40):
        params = {"limite": 50, **({"antes": cursor} if cursor else {})}
        status, page = call(admin, "GET", "/api/v1/rfb/eventos", params=params)
        check(status == 200 and isinstance(page.get("itens"), list), f"GET eventos: {status}")
        items += page["itens"]
        cursor = page["proximo"]
        if cursor is None:
            break
    ids = [item["id"] for item in items]
    check(ids == sorted(ids, reverse=True) and len(set(ids)) == len(ids), "eventos fora de ordem ou repetidos")
    kinds = {(item["tipo"], item["codigo"]) for item in items}
    for expected in (("CONFIG_ALTERADA", "HOST_AUTORIZADO"), ("CREDENCIAL_ALTERADA", "ATIVADA"),
                     ("CREDENCIAL_ALTERADA", "REVOGADA"), ("TESTE_SOLICITADO", "SOLICITADO"),
                     ("TOKEN_DESFECHO", "ISSUED"), ("TESTE_CONCLUIDO", "OK"), ("CONSULTA_SOLICITADA", "DEBITOS"),
                     ("CONSULTA_ESTADO", "OPENED"), ("CONSULTA_ESTADO", "SITUACAO_CONCLUIDA"),
                     ("CONSULTA_INGERIDA", "PROMOVIDA")):
        check(expected in kinds, f"evento ausente: {expected}")
    check(all(item["ambiente"] == AMBIENTE for item in items), "evento fora do ambiente ativo (demo não gera evento)")
    status, page = call(admin, "GET", "/api/v1/rfb/eventos", params={"correlationId": correlation, "limite": 50})
    check(status == 200, f"eventos por correlationId: {status}")
    flow = [item["tipo"] for item in reversed(page["itens"])]
    check(flow[:1] == ["CONSULTA_SOLICITADA"] and flow[-1:] == ["CONSULTA_INGERIDA"] and "CONSULTA_ESTADO" in flow,
          f"sequência da consulta: {flow}")
    # TOKEN_DESFECHO leva o correlationId do job (o worker o repassa), mas não o jobId.
    check(all(item["jobId"] == job or item["tipo"] == "TOKEN_DESFECHO" for item in page["itens"]),
          "evento da consulta com outro job")
    status, by_job = call(admin, "GET", "/api/v1/rfb/eventos", params={"jobId": job, "limite": 50})
    check(status == 200 and [i["id"] for i in by_job["itens"]] == [i["id"] for i in page["itens"] if i["jobId"]],
          "filtro por job")
    status, body = call(admin, "GET", "/api/v1/rfb/eventos", params={"limite": 51})
    check(status == 422 and body["code"] == "INVALID", f"limite inválido: {status}")
    text = json.dumps(items)
    for value in forbidden:
        check(value not in text, "identificador ou segredo em evento")
    print(f"eventos: {len(items)} em ordem, sequência da consulta {'→'.join(flow)}, operador 403, sem dado fiscal")


def check_monitoring(call, admin: Client, operator: Client, forbidden: tuple) -> None:
    """SPEC 06F-4: depois da consulta, o monitoramento conta o job concluído em QAS, sem identificador nem segredo."""
    status, _ = call(operator, "GET", "/api/v1/rfb/monitoramento")
    check(status == 403, f"operador lendo o monitoramento: {status}")
    status, body = call(admin, "GET", "/api/v1/rfb/monitoramento")
    check(status == 200, f"GET monitoramento: {status}")
    check(set(body) == {"geradoEm", "versaoAtiva", "ambientes", "tokens"}, "corpo do monitoramento fora do contrato")
    check(set(body["ambientes"]) == {"homologacao", "producao"}, "ambientes do monitoramento (demo nunca)")
    qas = body["ambientes"][AMBIENTE]
    check(qas["jobs"]["concluidos24h"] >= 1, f"concluídos em QAS: {qas['jobs']['concluidos24h']}")
    check(qas["ultimoSucesso"] is not None, "último sucesso em QAS ausente")
    check(body["versaoAtiva"] is not None and body["versaoAtiva"]["ambiente"] == AMBIENTE, "versão ativa")
    text = json.dumps(body)
    for value in forbidden:
        check(value not in text, "identificador ou segredo no monitoramento")
    for key in ("credentialRef", "baseCnpj", "empresaId", "jobId", "atorId", "ticket", "raiz"):
        check(key not in text, f"campo proibido no monitoramento: {key}")
    print(f"monitoramento: QAS concluídos24h={qas['jobs']['concluidos24h']}, versão {body['versaoAtiva']['versao']}, "
          "operador 403, sem raiz nem credentialRef")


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
