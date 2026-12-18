"""Carga demo dos relatórios pelo fluxo real de sincronização (SPEC 05I). Só biblioteca padrão.

Uso: python3 scripts/carregar_demo_relatorios.py [http://127.0.0.1:8080]

Pede, pela borda HTTP da aplicação, POST /api/v1/sincronizacoes para as duas raízes SINTÉTICAS do cenário
(00123456 e 00999999) x DEBITOS, CREDITOS, PAGAMENTOS (SPEC 05L) e RECOLHIMENTOS (SPEC 05K), com Idempotency-Key fixa por raiz e feed, e espera cada job terminar. O
worker baixa do simulador (o modo real fica desligado no compose), passa o arquivo pelo parser oficial e promove o lote
em /source-batches; os relatórios passam a ler esse lote do banco. Reexecutar é idempotente (mesma chave = mesmo job).

Recusa qualquer origem fora de loopback. Imprime só status, códigos e contagens; nunca corpo, CNPJ, chave ou valor.
Credenciais: CBS_DEMO_EMAIL e CBS_DEMO_PASSWORD (padrão: o administrador sintético do smoke); nunca impressas.
Se a cota diária bloquear, informa o código e sai com 3, sem contornar.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

RAIZES = ("00123456", "00999999")
FEEDS = ("DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS")  # 05K: fornecedor; 05L: caixa
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
USUARIO_SINTETICO = {"name": "Admin Sintético", "email": "admin@exemplo.test", "password": "senha-sintetica-123"}
CHAVE_VERSAO = "v1"


class CargaFalhou(Exception):
    def __init__(self, mensagem: str, saida: int = 1):
        super().__init__(mensagem)
        self.saida = saida


def chave_idempotencia(raiz: str, feed: str) -> str:
    return f"demo-relatorios-{raiz}-{feed.lower()}-{CHAVE_VERSAO}"


class Cliente:
    def __init__(self, base: str, timeout: float = 30.0):
        partes = urllib.parse.urlsplit(base)
        if partes.scheme != "http" or partes.hostname not in LOOPBACK:
            raise CargaFalhou("origem fora de loopback recusada", 2)
        self.base = base.rstrip("/")
        self.cookie = ""
        self.timeout = timeout

    def chamar(self, metodo: str, caminho: str, corpo: object | None = None, params: dict | None = None,
               headers: dict | None = None) -> tuple[int, dict | None]:
        url = f"{self.base}{caminho}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        dados = None if corpo is None else json.dumps(corpo).encode("utf-8")
        enviados = {"Content-Type": "application/json"} if dados is not None else {}
        enviados.update(headers or {})
        if self.cookie:
            enviados["Cookie"] = self.cookie
        pedido = urllib.request.Request(url, data=dados, method=metodo, headers=enviados)
        try:
            with urllib.request.urlopen(pedido, timeout=self.timeout) as resposta:
                status, bruto, cookie = resposta.status, resposta.read(), resposta.headers.get("Set-Cookie")
        except urllib.error.HTTPError as erro:
            status, bruto, cookie = erro.code, erro.read(), None
        if cookie and cookie.startswith("cbs_session="):
            self.cookie = cookie.split(";", 1)[0]
        try:
            return status, json.loads(bruto) if bruto else None
        except ValueError:
            return status, None


def entrar(cliente: Cliente, ambiente: dict) -> None:
    email = ambiente.get("CBS_DEMO_EMAIL", USUARIO_SINTETICO["email"])
    senha = ambiente.get("CBS_DEMO_PASSWORD", USUARIO_SINTETICO["password"])
    status, _ = cliente.chamar("POST", "/api/auth/login", {"email": email, "password": senha})
    if status != 200:
        status, _ = cliente.chamar("POST", "/api/auth/register", {**USUARIO_SINTETICO, "email": email, "password": senha})
    if status not in (200, 201) or not cliente.cookie:
        raise CargaFalhou(f"sessão não aberta ({status}); defina CBS_DEMO_EMAIL/CBS_DEMO_PASSWORD")


def solicitar(cliente: Cliente, raiz: str, feed: str) -> str:
    status, corpo = cliente.chamar("POST", "/api/v1/sincronizacoes", {"environment": "demo", "baseCnpj": raiz,
                                                                      "feed": feed},
                                   headers={"Idempotency-Key": chave_idempotencia(raiz, feed)})
    if status == 429:
        proximo = (corpo or {}).get("nextEligibleAt", "desconhecido")
        raise CargaFalhou(f"{feed}: cota diária esgotada (QUOTA_EXHAUSTED); próxima janela {proximo}", 3)
    if status != 202 or not isinstance(corpo, dict) or "jobId" not in corpo:
        raise CargaFalhou(f"{feed}: solicitação recusada ({status} {(corpo or {}).get('code')})")
    print(f"{raiz[:2]}…{feed}: {status} {'reaproveitada' if corpo.get('reused') else 'nova'}")
    return corpo["jobId"]


def aguardar(cliente: Cliente, raiz: str, job: str, prazo: float, intervalo: float) -> str:
    while time.monotonic() < prazo:
        status, corpo = cliente.chamar("GET", f"/api/v1/sincronizacoes/{job}",
                                       params={"environment": "demo", "baseCnpj": raiz})
        if status != 200 or not isinstance(corpo, dict):
            raise CargaFalhou(f"consulta do job: {status}")
        estado = corpo["job"]["state"]
        if estado in ("SUCCEEDED", "FAILED"):
            return estado if estado == "SUCCEEDED" else f"FAILED {(corpo.get('error') or {}).get('code')}"
        time.sleep(intervalo)
    raise CargaFalhou("prazo esgotado sem desfecho")


def carregar(base: str, ambiente: dict | None = None, prazo_s: float = 600, intervalo: float = 3) -> int:
    ambiente = os.environ if ambiente is None else ambiente
    cliente = Cliente(base)
    status, _ = cliente.chamar("GET", "/api/ready")
    if status != 200:
        raise CargaFalhou(f"/api/ready: {status}")
    entrar(cliente, ambiente)
    jobs = {(raiz, feed): solicitar(cliente, raiz, feed) for raiz in RAIZES for feed in FEEDS}
    prazo = time.monotonic() + prazo_s
    falhas = 0
    for (raiz, feed), job in jobs.items():
        desfecho = aguardar(cliente, raiz, job, prazo, intervalo)
        print(f"{raiz[:2]}…{feed}: {desfecho}")
        falhas += desfecho != "SUCCEEDED"
    if falhas:
        raise CargaFalhou(f"{falhas} sincronização(ões) sem sucesso")
    status, escopos = cliente.chamar("GET", "/api/v1/relatorios/escopos", params={"environment": "demo"})
    if status != 200 or not isinstance(escopos, dict):
        raise CargaFalhou(f"escopos: {status}")
    nossos = [m for m in escopos["matrizes"] if m["baseCnpj"] in RAIZES]
    print(f"relatórios: {len(nossos)} matriz(es) sintética(s) com {sum(len(m['pas']) for m in nossos)} PA(s) no banco")
    if len(nossos) != len(RAIZES):
        raise CargaFalhou("escopos sintéticos ausentes nos relatórios")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:8080")
    args = parser.parse_args(argv)
    try:
        carregar(args.base)
    except CargaFalhou as erro:
        print(f"carga demo reprovada: {erro}", file=sys.stderr)
        return erro.saida
    except (KeyError, TypeError, OSError) as erro:
        print(f"carga demo reprovada: {type(erro).__name__}", file=sys.stderr)
        return 1
    print("carga demo concluída")
    return 0


if __name__ == "__main__":
    sys.exit(main())
