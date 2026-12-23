"""Stub sintético da Receita para o rfb-worker (SPEC 06D) — SOMENTE TESTE.

Roda o `cbs.worker` real (modo real, cofre real) trocando apenas o transporte HTTP por `httpx.MockTransport`, por
injeção de código em `build_rfb(transport=..., object_transport=..., resolver=...)`. Não existe variável de ambiente
que troque host, transporte ou CA da Receita: este arquivo só entra no contêiner pela sobreposição
`compose.rfb-stub.yaml` (bind mount), sem rede `egress`.

Comportamento (determinístico, sobrevive a reinício porque o tíquete codifica feed e raiz):
- POST /token: Basic obrigatório; client_id que começa com `recusar-` = 401 `invalid_client`; senão token sintético.
- Prefixo da API: `/prr-apuracao-cbs/vN` (Produção Restrita) ou `/apuracao-cbs/vN` (Produção). SPEC 06E: cada
  chamada registra o prefixo em `prefixes` e no log (`prefixo=prr|producao`), para o smoke conferir o ambiente.
  SPEC 06F: os caminhos vêm da configuração no banco; o stub aceita os padrões do contrato (versão e caminho do
  token) e registra o caminho em `paths` e `token_paths` para os testes conferirem a versão usada.
- POST {prefixo}/{debitos|creditos|pagamentos|recolhimentos}/{raiz} (SPEC 06I: o log diz o feed, nunca a raiz):
  raiz 99900077 = timeout (abertura incerta); senão 201 + tíquete.
- GET situacao/{tíquete}: a primeira consulta neste processo = PENDENTE; depois CONCLUIDA.
- GET download/{tíquete}: link para `objetos.stub-receita.example` (host fora da lista padrão).
- GET no objeto: arquivo oficial sintético (schemas 1.0.0) com o tíquete e a raiz. O recolhimento cita a chave do
  crédito sintético (`chaveDFE`), para o smoke conferir o fornecedor em Créditos.

Logs só com ação, contador e a referência derivada do client_id (nunca client_id, segredo, token ou URL).
"""
import asyncio
import base64
import contextlib
import hashlib
import json
import logging
import os
import re
import signal
import sys
from datetime import UTC, datetime, timedelta
from secrets import token_hex
from urllib.parse import unquote

import httpx

API_HOST = "api.receitafederal.gov.br"
OBJECT_HOST = "objetos.stub-receita.example"
TIMEOUT_ROOT = "99900077"
CREDIT_KEY = "SIMULADA-NFE-CREDITO-0001"  # chave do crédito em RfbSimulator._apuracao
API_PATH = re.compile(r"^/(prr-)?apuracao-cbs/v[1-9][0-9]?(/.*)$")
TOKEN_PATH = re.compile(r"^(/[a-z0-9-]{1,32}){0,3}/token$")
OPEN = re.compile(r"^/(debitos|creditos|pagamentos|recolhimentos)/([0-9]{8})$")
TICKET = re.compile(r"^stub\.(DEBITOS|CREDITOS|PAGAMENTOS|RECOLHIMENTOS)\.([0-9]{8})\.[0-9a-f]{12}$")
logger = logging.getLogger("cbs.rfb_stub")


def credential_ref(client_id: str) -> str:
    return "rfb-" + hashlib.sha256(f"producao|{client_id}".encode()).hexdigest()[:32]


class ReceitaStub:
    def __init__(self) -> None:
        self.token_posts = 0
        self.open_posts = 0
        self.status_gets = 0
        self.link_gets = 0
        self.object_gets = 0
        self.token_refs: list[str] = []
        self.prefixes: list[str] = []
        self.paths: list[str] = []
        self.token_paths: list[str] = []
        self._polled: set[str] = set()
        self._opened = 0

    def _log(self, action: str, count: int, extra: str = "") -> None:
        logger.info("rfb_stub action=%s count=%s%s", action, count, extra)

    def api_transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._api)

    def object_transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._object)

    @staticmethod
    def resolve(host: str) -> list[str]:
        # Endereço público fictício só para a checagem de destino; o transporte é em memória.
        return ["8.8.8.8"] if host.lower() == OBJECT_HOST else []

    async def _api(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != API_HOST or request.url.scheme != "https":
            raise httpx.ConnectError("stub recusa outro destino", request=request)
        path = request.url.path
        if request.method == "POST" and TOKEN_PATH.fullmatch(path):
            self.token_paths.append(path)
            return self._token(request)
        if request.headers.get("authorization", "").startswith("Bearer stub-token-") is False:
            return httpx.Response(401)
        api = API_PATH.fullmatch(path)
        if api is None:
            return httpx.Response(404)
        prefix = "prr" if api.group(1) else "producao"
        self.prefixes.append(prefix)
        self.paths.append(path)
        logger.info("rfb_stub action=api prefixo=%s", prefix)
        rest = api.group(2)
        if request.method == "POST":
            return self._open(request, rest)
        if request.method == "GET" and rest.startswith("/situacao/"):
            return self._status(rest.rsplit("/", 1)[-1])
        if request.method == "GET" and rest.startswith("/download/"):
            return self._link(rest.rsplit("/", 1)[-1])
        return httpx.Response(404)

    def _token(self, request: httpx.Request) -> httpx.Response:
        self.token_posts += 1
        scheme, _, encoded = request.headers.get("authorization", "").partition(" ")
        try:
            client_id_raw, _, secret_raw = base64.b64decode(encoded).decode().partition(":")
        except ValueError:
            return httpx.Response(400, json={"error": "invalid_request"})
        client_id, secret = unquote(client_id_raw), unquote(secret_raw)
        if scheme != "Basic" or not client_id or not secret or request.content != b"grant_type=client_credentials":
            return httpx.Response(400, json={"error": "invalid_request"})
        ref = credential_ref(client_id)
        self.token_refs.append(ref)
        if client_id.startswith("recusar-"):
            self._log("token_recusado", self.token_posts, f" ref={ref}")
            return httpx.Response(401, json={"error": "invalid_client", "error_description": "corpo sintético"})
        self._log("token", self.token_posts, f" ref={ref}")
        return httpx.Response(200, json={"access_token": f"stub-token-{self.token_posts}", "token_type": "Bearer",
                                         "expires_in": 3600})

    def _open(self, request: httpx.Request, rest: str) -> httpx.Response:
        match = OPEN.fullmatch(rest)
        if not match or request.content != b'{"urlRetorno":""}':
            return httpx.Response(400, json={"codigoErro": "REQUISICAO_INVALIDA"})
        self.open_posts += 1
        feed, root = match.group(1).upper(), match.group(2)
        self._log("abertura", self.open_posts, f" feed={match.group(1)}")
        if root == TIMEOUT_ROOT:
            raise httpx.ReadTimeout("tempo esgotado sintético", request=request)
        self._opened += 1
        # Aleatório por abertura: o PID no contêiner é sempre 1 e o tíquete não pode se repetir entre reinícios.
        digest = hashlib.sha256(f"{feed}|{root}|{self._opened}|{token_hex(8)}".encode()).hexdigest()[:12]
        return httpx.Response(201, json={"tiqueteSolicitacao": f"stub.{feed}.{root}.{digest}", "tEASegundos": 30,
                                         "situacao": "PENDENTE"})

    def _status(self, ticket: str) -> httpx.Response:
        if not TICKET.fullmatch(ticket):
            return httpx.Response(404)
        self.status_gets += 1
        first = ticket not in self._polled
        self._polled.add(ticket)
        self._log("situacao", self.status_gets)
        return httpx.Response(200, json={"situacao": "PENDENTE" if first else "CONCLUIDA",
                                         "tEASegundos": -1 if first else 0})

    def _link(self, ticket: str) -> httpx.Response:
        if not TICKET.fullmatch(ticket):
            return httpx.Response(404)
        self.link_gets += 1
        self._log("link", self.link_gets)
        expires = (datetime.now(UTC) + timedelta(hours=1)).isoformat().replace("+00:00", "Z")
        return httpx.Response(200, json={
            "urlAssinada": f"https://{OBJECT_HOST}/obj/{ticket}?assinatura=stub-sintetica",
            "urlAssinadaExpiraEm": expires,
        })

    async def _object(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != OBJECT_HOST or request.method != "GET":
            raise httpx.ConnectError("stub recusa outro destino", request=request)
        ticket = request.url.path.removeprefix("/obj/")
        match = TICKET.fullmatch(ticket)
        if not match:
            return httpx.Response(404)
        self.object_gets += 1
        self._log("objeto", self.object_gets)
        from cbs.rfb_simulator import SIMULATED_CONSUMER, RfbSimulator

        generated = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
        apuracao = RfbSimulator._apuracao(match.group(1), generated)
        if match.group(1) == "RECOLHIMENTOS":
            apuracao[0]["pagamentos"][0]["composicao"][0]["chaveDFE"] = CREDIT_KEY
        document = {"tiqueteSolicitacao": ticket, "ni": match.group(2), "niConsumidor": SIMULATED_CONSUMER,
                    "geradoEm": generated.isoformat().replace("+00:00", "Z"),
                    "apuracao": apuracao}
        return httpx.Response(200, content=RfbSimulator._encode(document))


def main() -> None:
    from cbs.persistence import Persistence
    from cbs.rfb import build_rfb
    from cbs.worker import build_worker, serve, worker_id

    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stdout)
    if os.environ.get("CBS_RFB_STUB") != "sintetico":
        raise SystemExit("rfb_stub_worker só roda na sobreposição de teste (compose.rfb-stub.yaml)")
    stub = ReceitaStub()
    store = Persistence()
    identity = worker_id()
    components = build_rfb(reservations=store, holder=identity, transport=stub.api_transport(),
                           object_transport=stub.object_transport(), resolver=stub.resolve, config_source=store)
    worker = build_worker(store, components, identity)
    idle = float(os.getenv("CBS_WORKER_IDLE_SECONDS", "2"))

    async def run() -> None:
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(signum, stop.set)
        logger.info("rfb_stub action=iniciado ambientes=%s kinds=%s", ",".join(worker.claim_environments),
                    ",".join(worker.kinds))
        with contextlib.suppress(asyncio.CancelledError):
            await serve(worker, idle, stop)

    asyncio.run(run())
    print(json.dumps({"rfb_stub": "encerrado"}))


if __name__ == "__main__":
    main()
