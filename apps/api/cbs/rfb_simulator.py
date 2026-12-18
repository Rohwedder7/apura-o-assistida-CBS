"""Simulador determinístico da Receita (SPEC 02A; formato oficial desde a SPEC 02D). httpx.MockTransport que só aceita
rfb.simulado.invalid.

Cenário escolhido pela raiz sintética (fixtures/rfb-simulador.demo.json). O tíquete é derivado de uma semente,
do recurso, da raiz e de um contador, com hash: nunca contém a raiz. O cenário fica codificado no tíquete, então a
situação continua consultável depois de reiniciar o processo. O log `rfb_sim_post` cita só cenário, recurso e status.

SPEC 05I: o cenário com `"dados": "relatorios"` serve os bytes de `<fixtures>/relatorios/<raiz>/rfb-<feed>.json`
(o mesmo diretório da definição), trocando só a string literal de `tiqueteSolicitacao` pelo tíquete da sessão (os
decimais ficam exatos, sem passar por float). Sem arquivo para o par raiz x feed, serve o objeto oficial vazio
(`apuracao: []`) com `geradoEm` fixo, determinístico. Arquivo ilegível ou sem o literal = 500 (nunca bytes alterados).

SPEC 02D: o objeto segue os schemas oficiais 1.0.0 (aninhado, PA MM/AAAA, ni numérico, niConsumidor obrigatório) e os
erros trazem `codigoErro` e `mensagemErro` sintéticos. Raízes numéricas fictícias (99900001..99900012).
"""
import hashlib
import json
import logging
import re
import secrets
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx

from cbs.rfb import FEED_PATHS, SIMULATED_HOST, SimulatedTokenProvider
from cbs.rfb_download import SIMULATED_OBJECT_HOST

logger = logging.getLogger("cbs.rfb_simulator")

PATHS = {path: feed for feed, path in FEED_PATHS.items()}
SIMULATED_PA = "2026-11"
OFFICIAL_PA = "11/2026"
# Titular sintético da credencial (procurador): 14 dígitos com DV inválido, nunca a raiz consultada.
SIMULATED_CONSUMER = "99900001000100"
OPEN_PATH = re.compile(r"^/apuracao-cbs/v2/([a-z]+)/([0-9]{8})$")
ERROR_BODIES = {
    400: {"codigoErro": "REQUISICAO_INVALIDA", "mensagemErro": "Mensagem sintética do simulador."},
    401: {"codigoErro": "NAO_AUTORIZADO", "mensagemErro": "Mensagem sintética do simulador."},
    403: {"codigoErro": "ACESSO_NEGADO", "mensagemErro": "Mensagem sintética do simulador."},
    500: {"codigoErro": "ERRO_INTERNO", "mensagemErro": "Mensagem sintética do simulador."},
    503: {"codigoErro": "INDISPONIVEL", "mensagemErro": "Mensagem sintética do simulador."},
}
STATUS_PATH = re.compile(r"^/apuracao-cbs/v2/situacao/sim-([a-z0-9]{1,24})-([0-9a-f]{24})$")
RELATORIOS_FEEDS = ("DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS")  # 05K recolhimentos; 05L pagamentos (Caixa)
RELATORIOS_VAZIO_GERADO_EM = "2026-09-05T11:00:00Z"
# SPEC 02G: códigos oficiais da situação (1.4) e do download.
TERMINAL_ERRORS = {"ERRO": "ERRO_INTERNO", "EXPIRADA": "EXPIRADA"}
NOT_FOUND_DOWNLOAD = {"codigoErro": "ARQUIVO_INDISPONIVEL", "mensagemErro": "Mensagem sintética do simulador."}
DOWNLOAD_PATH = re.compile(r"^/apuracao-cbs/v2/download/(sim-[a-z0-9]{1,24}-[0-9a-f]{24})$")


def default_fixture() -> Path:
    container = Path("/app/fixtures/rfb-simulador.demo.json")
    if container.exists():
        return container
    return Path(__file__).resolve().parents[3] / "fixtures" / "rfb-simulador.demo.json"


class RfbSimulator:
    def __init__(self, definition: dict[str, Any], seed: str | None = None, data_dir: Path | None = None):
        if definition.get("host") != SIMULATED_HOST:
            raise ValueError("O simulador só aceita o host rfb.simulado.invalid")
        self.scenarios: dict[str, dict[str, Any]] = definition["cenarios"]
        self.roots: dict[str, str] = definition["raizes"]
        self.default: str = definition["cenarioPadrao"]
        if self.default not in self.scenarios or any(name not in self.scenarios for name in self.roots.values()):
            raise ValueError("Cenário inexistente na definição do simulador")
        if any(not re.fullmatch(r"[a-z0-9]{1,24}", name) for name in self.scenarios):
            raise ValueError("Nome de cenário inválido")
        if any(spec.get("dados") not in (None, "relatorios") for spec in self.scenarios.values()):
            raise ValueError("Fonte de dados de cenário inválida")
        self.data_dir = data_dir
        self.seed = seed if seed else secrets.token_hex(8)
        self.post_count = 0
        self.status_count = 0
        self.link_count = 0
        self.object_count = 0
        self.posts_by_scenario: Counter[str] = Counter()
        self._opened: Counter[tuple[str, str]] = Counter()
        self._polls: Counter[str] = Counter()
        self._tickets: dict[str, tuple[str, str]] = {}
        self._objects: dict[str, str] = {}

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != SIMULATED_HOST or request.url.scheme != "https":
            raise httpx.ConnectError("Simulador recusa host fora de rfb.simulado.invalid", request=request)
        if request.headers.get("authorization") != f"Bearer {SimulatedTokenProvider.BEARER}":
            return httpx.Response(401)
        if request.method == "POST":
            return self._open(request)
        if request.method == "GET":
            if request.url.path.startswith("/apuracao-cbs/v2/download/"):
                return self._download_link(request)
            return self._status(request)
        return httpx.Response(405)

    def _open(self, request: httpx.Request) -> httpx.Response:
        match = OPEN_PATH.fullmatch(request.url.path)
        if not match or match.group(1) not in PATHS:
            return httpx.Response(404)
        feed, root = PATHS[match.group(1)], match.group(2)
        try:
            body = json.loads(request.content)
        except ValueError:
            body = None
        if body != {"urlRetorno": ""}:
            return httpx.Response(400)
        name = self.roots.get(root, self.default)
        opening = self.scenarios[name].get("abertura", {})
        self.post_count += 1
        self.posts_by_scenario[name] += 1
        if opening.get("falha") == "timeout":
            logger.info("rfb_sim_post cenario=%s feed=%s status=timeout", name, feed)
            raise httpx.ReadTimeout("Tempo esgotado simulado", request=request)
        status = int(opening.get("status", 201))
        logger.info("rfb_sim_post cenario=%s feed=%s status=%s", name, feed, status)
        if status == 429:
            return httpx.Response(429, headers={"Retry-After": str(opening.get("retryAfter", 600))})
        if status != 201:
            return httpx.Response(status, json=ERROR_BODIES.get(status, {"codigoErro": "ERRO"}))
        self._opened[(root, feed)] += 1
        sequence = self._opened[(root, feed)]
        if opening.get("semTiquete"):
            return httpx.Response(201, json={"tEASegundos": opening.get("tEASegundos", -1)})
        digest = hashlib.sha256(f"{self.seed}|{feed}|{root}|{sequence}".encode()).hexdigest()[:24]
        ticket = f"sim-{name}-{digest}"
        self._tickets[ticket] = (feed, root)
        # SPEC 02G: o 201 oficial traz só tiqueteSolicitacao e tEASegundos; o ciclo começa no 1º GET da situação.
        return httpx.Response(201, json={"tiqueteSolicitacao": ticket, "tEASegundos": opening.get("tEASegundos", -1)})

    def _download_link(self, request: httpx.Request) -> httpx.Response:
        match = DOWNLOAD_PATH.fullmatch(request.url.path)
        if not match or match.group(1) not in self._tickets:
            # SPEC 02G: 404 oficial do download = ARQUIVO_INDISPONIVEL (o cliente reconsulta a situação).
            return httpx.Response(404, json=NOT_FOUND_DOWNLOAD)
        ticket = match.group(1)
        token = hashlib.sha256(f"{self.seed}|object|{ticket}".encode()).hexdigest()
        self._objects[token] = ticket
        self.link_count += 1
        expires = (datetime.now(UTC) + timedelta(hours=24)).isoformat().replace("+00:00", "Z")
        return httpx.Response(200, json={
            "urlAssinada": f"https://{SIMULATED_OBJECT_HOST}/objetos/{token}",
            "urlAssinadaExpiraEm": expires,
        })

    def _status(self, request: httpx.Request) -> httpx.Response:
        match = STATUS_PATH.fullmatch(request.url.path)
        if not match or match.group(1) not in self.scenarios:
            return httpx.Response(404)
        self.status_count += 1
        ticket = f"sim-{match.group(1)}-{match.group(2)}"
        situacoes = self.scenarios[match.group(1)].get("situacoes", ["PENDENTE"])
        index = min(self._polls[ticket], len(situacoes) - 1)
        self._polls[ticket] += 1
        situacao = situacoes[index]
        terminal = situacao in ("CONCLUIDA", "ERRO", "EXPIRADA")
        body: dict[str, Any] = {"situacao": situacao, "tEASegundos": 0 if terminal else -1}
        if situacao in TERMINAL_ERRORS:
            # SPEC 02G: situação 1.4 envia codigoErro em ERRO (ERRO_INTERNO) e EXPIRADA (EXPIRADA).
            body.update(codigoErro=TERMINAL_ERRORS[situacao], mensagemErro="Mensagem sintética do simulador.")
        return httpx.Response(200, json=body)

    def object_transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._object_handle)

    def resolve_object_host(self, host: str) -> list[str]:
        if host.lower() != SIMULATED_OBJECT_HOST:
            return []
        return ["8.8.8.8"]

    @staticmethod
    def _apuracao(feed: str, generated: datetime) -> list[dict[str, Any]]:
        """Conteúdo oficial sintético (schemas 1.0.0) com PA 11/2026 e valores em centavos exatos."""
        stamp = (generated - timedelta(minutes=5)).isoformat().replace("+00:00", "Z")
        day = generated.date().isoformat()
        if feed == "DEBITOS":
            return [{"pa": OFFICIAL_PA, "debitos": [
                {"origem": 0, "documento": 55, "chave": "SIMULADA-NFE-DEBITO-0001", "emissao": stamp, "registro": stamp,
                 "atualizacao": stamp, "cbs": {"apurado": "APURADO", "extinto": "EXTINTO", "saldoDevedor": "SALDO"}},
                {"origem": 20, "documento": 55, "chave": "SIMULADA-NFE-DEBITO-0001", "emissao": stamp,
                 "registro": stamp, "atualizacao": stamp, "cbs": {"apurado": 0, "saldoDevedor": 0}},
            ]}]
        if feed == "CREDITOS":
            return [{"pa": OFFICIAL_PA, "creditos": [
                {"origem": 0, "documento": 55, "chave": "SIMULADA-NFE-CREDITO-0001", "emissao": stamp,
                 "registro": stamp, "atualizacao": stamp,
                 "cbs": {"apurado": "APURADO", "apropriacao": {"apropriado": "APURADO", "utilizacao": {
                     "utilizado": "EXTINTO", "naoUtilizado": {"saldoCredor": "SALDO"}}}}},
            ]}]
        if feed == "PAGAMENTOS":
            return [{"dataArrecadacao": day, "pagamentos": [
                {"numeroDARF": "99900000000000001", "tipo": 1, "niAdquirente": "99900002000100", "composicao": [
                    {"sequencial": 1, "pa": OFFICIAL_PA, "vencimento": f"{day}T00:00:00Z",
                     "niContribuinte": SIMULATED_CONSUMER, "principal": "APURADO", "multa": 0, "juros": 0,
                     "total": "APURADO"}]},
                {"numeroDARF": "99900000000000002", "tipo": 2, "niContribuinte": SIMULATED_CONSUMER, "composicao": [
                    {"sequencial": 1, "pa": OFFICIAL_PA, "vencimento": day, "principal": "EXTINTO", "multa": 0,
                     "juros": 0, "total": "EXTINTO"}]},
            ]}]
        return [{"dataArrecadacao": day, "pagamentos": [
            {"numeroDARF": "99900000000000003", "tipo": 1, "composicao": [
                {"sequencial": 1, "pa": OFFICIAL_PA, "vencimento": day, "niFornecedor": "99900003000100",
                 "principal": "APURADO", "multa": 0, "juros": 0, "total": "APURADO"}]},
        ]}]

    @staticmethod
    def _encode(document: dict[str, Any]) -> bytes:
        # Números exatos no texto (sem float binário): marcadores trocados por literais decimais.
        text = json.dumps(document, ensure_ascii=False)
        for marker, literal in (("APURADO", "1234.56"), ("EXTINTO", "234.56"), ("SALDO", "1000.00")):
            text = text.replace(f'"{marker}"', literal)
        return text.encode("utf8")

    def _object_handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != SIMULATED_OBJECT_HOST or request.url.scheme != "https":
            raise httpx.ConnectError("Objeto simulado recusa outro destino", request=request)
        token = request.url.path.removeprefix("/objetos/")
        ticket = self._objects.get(token)
        if request.method != "GET" or ticket is None:
            return httpx.Response(404)
        feed, root = self._tickets[ticket]
        self.object_count += 1
        scenario = ticket.split("-")[1]
        if self.scenarios[scenario].get("dados") == "relatorios":
            content = self._relatorios(feed, root, ticket)
            if content is None:
                return httpx.Response(500, json=ERROR_BODIES[500])
            return httpx.Response(200, content=content)
        generated = datetime.now(UTC).replace(microsecond=0)
        body = {
            "tiqueteSolicitacao": ticket,
            "ni": root,
            "niConsumidor": SIMULATED_CONSUMER,
            "geradoEm": generated.isoformat().replace("+00:00", "Z"),
            "apuracao": self._apuracao(feed, generated),
        }
        return httpx.Response(200, content=self._encode(body))


    def _relatorios(self, feed: str, root: str, ticket: str) -> bytes | None:
        """Arquivo oficial do cenário com o tíquete da sessão; None se ilegível ou sem o literal (nunca adivinha)."""
        if self.data_dir is None or not re.fullmatch(r"[0-9]{8}", root) or feed not in RELATORIOS_FEEDS:
            return None
        path = self.data_dir / "relatorios" / root / f"rfb-{feed.lower()}.json"
        if not path.exists():
            return json.dumps({"tiqueteSolicitacao": ticket, "ni": root, "niConsumidor": SIMULATED_CONSUMER,
                               "geradoEm": RELATORIOS_VAZIO_GERADO_EM, "apuracao": []}).encode("utf8")
        try:
            data = path.read_bytes()
            literal = json.loads(data)["tiqueteSolicitacao"]
        except (OSError, ValueError, KeyError, TypeError):
            return None
        if not isinstance(literal, str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", literal):
            return None
        marker = f'"tiqueteSolicitacao": {json.dumps(literal)}'.encode()
        if data.count(marker) != 1:
            return None
        logger.info("rfb_sim_objeto cenario=relatorios feed=%s", feed)
        return data.replace(marker, f'"tiqueteSolicitacao": {json.dumps(ticket)}'.encode())


def load_simulator(path: str | Path, seed: str | None = None) -> RfbSimulator:
    path = Path(path)
    return RfbSimulator(json.loads(path.read_text(encoding="utf-8")), seed=seed, data_dir=path.parent)
