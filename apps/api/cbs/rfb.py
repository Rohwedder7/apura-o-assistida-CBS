"""Adaptador da Receita para abertura de consulta e situação do tíquete (SPEC 02A, ADR 006).

Um único caminho de código: o RfbClient recebe um httpx.AsyncBaseTransport. O padrão é o transporte simulado
(host rfb.simulado.invalid). O modo real (SPEC 02D, ADR 013) exige CBS_RFB_REAL_ENABLED=true e a configuração completa
de D3; sem ela falha na partida citando só o nome da variável. O corpo da Receita nunca é devolvido, gravado ou logado:
só códigos estáveis saem daqui, mais o `codigoErro` remoto quando casa com o padrão de D6 (mensagemErro é descartada).

Nomes de campo assumidos (PENDENTE de confirmação no manual vigente): tiqueteSolicitacao, tEASegundos, situacao.
"""
import asyncio
import base64
import logging
import os
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import quote, urlsplit

import httpx

from cbs.rfb_download import (
    SIMULATED_OBJECT_HOST,
    DownloadLink,
    ObjectDownloader,
    RfbDownloadError,
    parse_hosts,
    parse_max_bytes,
)

# O httpx registra a URL em INFO; a URL da Receita contém a raiz do CNPJ e o tíquete. Nunca em log.
for _noisy in ("httpx", "httpcore"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)

logger = logging.getLogger("cbs.rfb")

SIMULATED_HOST = "rfb.simulado.invalid"
SIMULATED_BASE_URL = f"https://{SIMULATED_HOST}/apuracao-cbs/v2"
FEED_PATHS = {"DEBITOS": "debitos", "CREDITOS": "creditos", "PAGAMENTOS": "pagamentos", "RECOLHIMENTOS": "recolhimentos"}
SITUACOES = frozenset({"PENDENTE", "EM_PROCESSAMENTO", "CONCLUIDA", "ERRO", "EXPIRADA"})
TICKET = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
# SPEC 02D (D11): o `ni` do contrato oficial é numérico; raiz alfanumérica nunca chega à Receita.
BASE_CNPJ = re.compile(r"^[0-9]{8}$")
# D6: codigoErro remoto só é guardado se casar com este padrão (texto estável ou número curto).
REMOTE_CODE = re.compile(r"^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$")
MAX_STATUS_RETRY_AFTER = 300
# Soma (21 s) abaixo da metade do lease padrão do worker (60 s): o worker nunca perde o lease esperando a Receita.
REQUEST_TIMEOUT = httpx.Timeout(connect=3.0, read=10.0, write=5.0, pool=3.0)
DEFAULT_RETRY_AFTER = 3600
MAX_RETRY_AFTER = 86400


@dataclass(frozen=True)
class Opened:
    ticket: str
    eta_seconds: int | None


@dataclass(frozen=True)
class UncertainOpen:
    """O POST pode ter sido aceito: nunca repetir automaticamente."""

    reason: str
    remote_code: str | None = None


@dataclass(frozen=True)
class OpenRejected:
    error_code: str
    remote_code: str | None = None


@dataclass(frozen=True)
class RateLimited:
    retry_after_seconds: int


OpenOutcome = Opened | UncertainOpen | OpenRejected | RateLimited


@dataclass(frozen=True)
class Status:
    situacao: str
    eta_seconds: int | None
    remote_code: str | None = None


class RfbStatusError(Exception):
    """Falha ao consultar a situação. A mensagem é só o código estável."""

    def __init__(self, code: str, remote_code: str | None = None, retry_after: int | None = None):
        super().__init__(code)
        self.code = code
        self.remote_code = remote_code
        self.retry_after = retry_after


class RfbRealDisabled(RuntimeError):
    """Modo real solicitado sem CBS_RFB_REAL_ENABLED=true."""


class RfbConfigError(ValueError):
    """Configuração do modo real ausente ou inválida. A mensagem cita só o nome da variável, nunca o valor."""

    def __init__(self, variable: str):
        super().__init__(f"Configuração do modo real ausente ou inválida: {variable}")
        self.variable = variable


class TokenError(Exception):
    """Falha ao obter o token. A mensagem é só o código estável; retryable decide o destino do job."""

    def __init__(self, code: str, retryable: bool, http_status: int | None = None, oauth_error: str | None = None):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        # Só para diagnóstico: status HTTP e o `error` padronizado do OAuth2, nunca o corpo.
        self.http_status = http_status
        self.oauth_error = oauth_error


class TokenProvider(Protocol):
    async def token(self) -> str: ...


class TokenReservations(Protocol):
    """Orçamento persistido de tokens (serviço TypeScript): uma renovação em voo e 2 por hora deslizante."""

    async def reserve_rfb_token(self, environment: str, credential_ref: str, holder: str) -> str: ...

    async def resolve_rfb_token(self, reservation_id: str, outcome: str, holder: str) -> None: ...


class SimulatedTokenProvider:
    BEARER = "token-sintetico-simulado"

    async def token(self) -> str:
        return self.BEARER


TOKEN_MAX_SECONDS = 3600
TOKEN_MARGIN_SECONDS = 60
ACCESS_TOKEN = re.compile(r"^[A-Za-z0-9\-._~+/=]{1,4096}$")
# RFC 6749 §5.2: únicos valores de `error` aceitos no diagnóstico.
OAUTH_ERRORS = frozenset({
    "invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type",
    "invalid_scope",
})


def _oauth_error(body: object) -> str | None:
    value = body.get("error") if isinstance(body, dict) else None
    return value if isinstance(value, str) and value in OAUTH_ERRORS else None


class RealTokenProvider:
    """OAuth2 client credentials (D4/D5). Token só em memória; cache por ambiente e credencial deste processo.

    Formato da requisição (Basic com client_id:client_secret codificados, form grant_type=client_credentials, sem
    scope) é PENDENTE de homologação (SPEC 06B). 401/403 da API não renovam antes do vencimento: não há invalidação.
    """

    def __init__(
        self, *, token_url: str, client_id_file: str | Path, client_secret_file: str | Path, credential_ref: str,
        environment: str, holder: str, transport: httpx.AsyncBaseTransport, reservations: TokenReservations,
        clock: Callable[[], float] = time.monotonic, timeout: httpx.Timeout = REQUEST_TIMEOUT,
    ):
        self._token_url = token_url
        self._client_id_file = Path(client_id_file)
        self._client_secret_file = Path(client_secret_file)
        self.credential_ref = credential_ref
        self.environment = environment
        self._holder = holder
        self._transport = transport
        self._reservations = reservations
        self._clock = clock
        self._timeout = timeout
        self._lock = asyncio.Lock()
        self._token: str | None = None
        self._valid_until = 0.0

    def __repr__(self) -> str:
        return f"RealTokenProvider(environment={self.environment!r}, credential_ref={self.credential_ref!r})"

    async def token(self) -> str:
        async with self._lock:
            if self._token is not None and self._clock() < self._valid_until - TOKEN_MARGIN_SECONDS:
                return self._token
            reservation = await self._reserve()
            try:
                token, validity = await self._request()
            except BaseException:
                await self._resolve(reservation, "FAILED")
                raise
            await self._resolve(reservation, "ISSUED")
            self._token = token
            self._valid_until = self._clock() + validity
            return token

    async def _reserve(self) -> str:
        from cbs.persistence import Conflict, PersistenceError, TokenBudgetExhausted

        try:
            return await self._reservations.reserve_rfb_token(self.environment, self.credential_ref, self._holder)
        except TokenBudgetExhausted as error:
            raise TokenError("RFB_TOKEN_COTA_ESGOTADA", True) from error
        except Conflict as error:
            if error.code == "TOKEN_RENEWAL_IN_PROGRESS":
                raise TokenError("RFB_TOKEN_RENOVACAO_EM_CURSO", True) from error
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True) from error
        except PersistenceError as error:
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True) from error

    async def _resolve(self, reservation: str, outcome: str) -> None:
        from cbs.persistence import PersistenceError

        try:
            await self._reservations.resolve_rfb_token(reservation, outcome, self._holder)
        except PersistenceError:
            # A reserva continua RESERVED e segue contando no orçamento (conservador). Sem token no log.
            logger.warning("rfb_token action=desfecho_nao_gravado code=PERSISTENCIA_INDISPONIVEL")

    def _credentials(self) -> tuple[str, str]:
        try:
            client_id = self._client_id_file.read_text(encoding="utf-8").strip()
            secret = self._client_secret_file.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError) as error:
            raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False) from error
        if not client_id or not secret:
            raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False)
        return client_id, secret

    async def _request(self) -> tuple[str, int]:
        client_id, secret = self._credentials()
        # RFC 6749 §2.3.1: identificador e segredo codificados como form antes do Basic.
        basic = base64.b64encode(f"{quote(client_id, safe='')}:{quote(secret, safe='')}".encode()).decode()
        try:
            async with httpx.AsyncClient(
                transport=self._transport, timeout=self._timeout, trust_env=False, follow_redirects=False,
            ) as client:
                response = await client.post(
                    self._token_url, content=b"grant_type=client_credentials",
                    headers={
                        "Authorization": f"Basic {basic}", "Accept": "application/json",
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                )
        except httpx.HTTPError:
            # Sem encadear a exceção do httpx: só o código estável segue adiante.
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True) from None
        if response.status_code in (400, 401, 403):
            raise TokenError("RFB_TOKEN_RECUSADO", False, response.status_code, _oauth_error(_json(response)))
        if response.status_code != 200:
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True, response.status_code)
        body = _json(response)
        if not isinstance(body, dict):
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True)
        token = body.get("access_token")
        token_type = body.get("token_type")
        if not isinstance(token, str) or not ACCESS_TOKEN.fullmatch(token):
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True)
        if token_type is not None and (not isinstance(token_type, str) or token_type.lower() != "bearer"):
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True)
        expires_in = body.get("expires_in")
        validity = TOKEN_MAX_SECONDS
        if type(expires_in) is int and expires_in > 0:
            validity = min(expires_in, TOKEN_MAX_SECONDS)
        return token, validity


def remote_code_of(body: Any) -> str | None:
    """D6: codigoErro saneado (texto estável ou número curto); qualquer outra coisa vira None."""
    if not isinstance(body, dict):
        return None
    value = body.get("codigoErro")
    if type(value) is int and 0 <= value <= 999_999:
        value = str(value)
    if isinstance(value, str) and REMOTE_CODE.fullmatch(value):
        return value
    return None


def _eta(value: Any) -> int | None:
    # −1 (ou qualquer valor fora de inteiro não negativo) = estimativa indisponível.
    if type(value) is int and value >= 0:
        return value
    return None


def _json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _retry_after(response: httpx.Response) -> int:
    raw = response.headers.get("retry-after", "")
    if not raw.isdigit():
        return DEFAULT_RETRY_AFTER
    return min(max(int(raw), 1), MAX_RETRY_AFTER)


class RfbClient:
    def __init__(
        self, base_url: str, transport: httpx.AsyncBaseTransport, token_provider: TokenProvider,
        timeout: httpx.Timeout = REQUEST_TIMEOUT,
    ):
        self.base_url = base_url.rstrip("/")
        self._transport = transport
        self._tokens = token_provider
        self._timeout = timeout

    async def token(self) -> str:
        """Obtido antes de registrar a intenção: falha aqui nunca deixa uma abertura em ABRINDO."""
        return await self._tokens.token()

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=self._transport, timeout=self._timeout, trust_env=False, follow_redirects=False,
        )

    async def open(self, feed: str, base_cnpj: str, token: str) -> OpenOutcome:
        if feed not in FEED_PATHS or not BASE_CNPJ.fullmatch(base_cnpj):
            raise ValueError("Recurso ou raiz inválidos")
        url = f"{self.base_url}/{FEED_PATHS[feed]}/{base_cnpj}"
        try:
            async with self._client() as client:
                response = await client.post(
                    url, content=b'{"urlRetorno":""}',
                    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                )
        except httpx.TimeoutException:
            return UncertainOpen("TIMEOUT")
        except httpx.HTTPError:
            return UncertainOpen("TRANSPORTE")
        if response.status_code in (400, 401, 403):
            code = {400: "RFB_REQUISICAO_INVALIDA", 401: "RFB_NAO_AUTORIZADO", 403: "RFB_ACESSO_NEGADO"}
            return OpenRejected(code[response.status_code], remote_code_of(_json(response)))
        if response.status_code == 429:
            return RateLimited(_retry_after(response))
        if response.status_code != 201:
            # D7: 404/500/inesperado = desfecho desconhecido, nunca repetido.
            return UncertainOpen("HTTP_INESPERADO", remote_code_of(_json(response)))
        body = _json(response)
        if not isinstance(body, dict):
            return UncertainOpen("RESPOSTA_INVALIDA")
        ticket = body.get("tiqueteSolicitacao")
        situacao = body.get("situacao")
        if not isinstance(ticket, str) or not TICKET.fullmatch(ticket):
            return UncertainOpen("SEM_TIQUETE")
        if situacao is not None and situacao not in SITUACOES:
            return UncertainOpen("SITUACAO_DESCONHECIDA")
        return Opened(ticket=ticket, eta_seconds=_eta(body.get("tEASegundos")))

    async def status(self, ticket: str, token: str) -> Status:
        if not isinstance(ticket, str) or not TICKET.fullmatch(ticket) or ticket in (".", ".."):
            raise RfbStatusError("RFB_RESPOSTA_INVALIDA")
        try:
            async with self._client() as client:
                response = await client.get(
                    f"{self.base_url}/situacao/{ticket}", headers={"Authorization": f"Bearer {token}"},
                )
        except httpx.HTTPError as error:
            raise RfbStatusError("RFB_INDISPONIVEL") from error
        if response.status_code != 200:
            remote = remote_code_of(_json(response))
            if response.status_code == 429:
                raise RfbStatusError("RFB_LIMITE_REQUISICOES", remote, min(_retry_after(response),
                                                                           MAX_STATUS_RETRY_AFTER))
            code = {
                400: "RFB_REQUISICAO_INVALIDA", 401: "RFB_NAO_AUTORIZADO", 403: "RFB_ACESSO_NEGADO",
                404: "RFB_TIQUETE_DESCONHECIDO",
            }.get(response.status_code, "RFB_INDISPONIVEL")
            raise RfbStatusError(code, remote)
        body = _json(response)
        if not isinstance(body, dict) or body.get("situacao") not in SITUACOES:
            # Situação desconhecida: evidência fica no job (retentável), nada é promovido.
            raise RfbStatusError("RFB_RESPOSTA_INVALIDA")
        remote = remote_code_of(body) if body["situacao"] == "ERRO" else None
        return Status(situacao=body["situacao"], eta_seconds=_eta(body.get("tEASegundos")), remote_code=remote)

    async def download_link(self, ticket: str, token: str) -> DownloadLink:
        if not isinstance(ticket, str) or not TICKET.fullmatch(ticket) or ticket in (".", ".."):
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL")
        try:
            async with self._client() as client:
                response = await client.get(
                    f"{self.base_url}/download/{ticket}",
                    headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                )
        except httpx.HTTPError as error:
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL") from error
        if response.status_code == 404:
            raise RfbDownloadError("RFB_ARQUIVO_INDISPONIVEL", not_found=True)
        if response.status_code != 200:
            code = {401: "RFB_NAO_AUTORIZADO", 403: "RFB_ACESSO_NEGADO", 429: "RFB_LIMITE_REQUISICOES"}
            raise RfbDownloadError(code.get(response.status_code, "RFB_LINK_INDISPONIVEL"), retryable=True)
        body = _json(response)
        if not isinstance(body, dict) or not isinstance(body.get("urlAssinada"), str):
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL")
        expires_raw = body.get("urlAssinadaExpiraEm")
        expires_at = None
        if expires_raw is not None:
            if not isinstance(expires_raw, str):
                raise RfbDownloadError("RFB_LINK_INDISPONIVEL")
            try:
                expires_at = datetime.fromisoformat(expires_raw)
            except ValueError as error:
                raise RfbDownloadError("RFB_LINK_INDISPONIVEL") from error
            if expires_at.tzinfo is None:
                raise RfbDownloadError("RFB_LINK_INDISPONIVEL")
        return DownloadLink(body["urlAssinada"], expires_at)


@dataclass(frozen=True)
class RfbComponents:
    client: RfbClient
    downloader: ObjectDownloader
    # D1: ambiente dos jobs que este processo pode reclamar (demo no simulado; homologacao|producao no real).
    environment: str = "demo"


REAL_ENVIRONMENTS = frozenset({"homologacao", "producao"})
REAL_REQUIRED_VARIABLES = (
    "CBS_RFB_ENVIRONMENT", "CBS_RFB_BASE_URL", "CBS_RFB_TOKEN_URL", "CBS_RFB_API_HOSTS", "CBS_RFB_DOWNLOAD_HOSTS",
    "CBS_RFB_CLIENT_ID_FILE", "CBS_RFB_CLIENT_SECRET_FILE", "CBS_RFB_CREDENTIAL_REF", "CBS_RFB_TOKEN_AUTH",
)
CREDENTIAL_REF = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")


@dataclass(frozen=True)
class RealConfig:
    environment: str
    base_url: str
    token_url: str
    api_hosts: frozenset[str]
    download_hosts: frozenset[str]
    client_id_file: Path = field(repr=False)
    client_secret_file: Path = field(repr=False)
    credential_ref: str
    max_bytes: int


def _required(env: Mapping[str, str], name: str) -> str:
    value = env.get(name)
    if value is None or not value.strip():
        raise RfbConfigError(name)
    return value.strip()


def _api_url(env: Mapping[str, str], name: str, hosts: frozenset[str]) -> str:
    raw = _required(env, name)
    try:
        parsed = urlsplit(raw)
        port = parsed.port
    except ValueError as error:
        raise RfbConfigError(name) from error
    host = (parsed.hostname or "").lower()
    if (
        parsed.scheme != "https" or not host or host not in hosts or port not in (None, 443)
        or parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment
        or not parsed.path.startswith("/")
    ):
        raise RfbConfigError(name)
    return raw.rstrip("/")


def _secret_file(env: Mapping[str, str], name: str) -> Path:
    path = Path(_required(env, name))
    if not path.is_file() or not os.access(path, os.R_OK):
        raise RfbConfigError(name)
    return path


def real_config(env: Mapping[str, str]) -> RealConfig:
    """D3: toda a configuração do modo real, sem default para URL nem para o método de autenticação."""
    environment = _required(env, "CBS_RFB_ENVIRONMENT")
    if environment not in REAL_ENVIRONMENTS:
        raise RfbConfigError("CBS_RFB_ENVIRONMENT")
    if _required(env, "CBS_RFB_TOKEN_AUTH") != "basic":
        raise RfbConfigError("CBS_RFB_TOKEN_AUTH")
    try:
        api_hosts = parse_hosts(_required(env, "CBS_RFB_API_HOSTS"))
    except ValueError as error:
        raise RfbConfigError("CBS_RFB_API_HOSTS") from error
    try:
        download_hosts = parse_hosts(_required(env, "CBS_RFB_DOWNLOAD_HOSTS"))
    except ValueError as error:
        raise RfbConfigError("CBS_RFB_DOWNLOAD_HOSTS") from error
    base_url = _api_url(env, "CBS_RFB_BASE_URL", api_hosts)
    token_url = _api_url(env, "CBS_RFB_TOKEN_URL", api_hosts)
    credential_ref = _required(env, "CBS_RFB_CREDENTIAL_REF")
    if not CREDENTIAL_REF.fullmatch(credential_ref):
        raise RfbConfigError("CBS_RFB_CREDENTIAL_REF")
    client_id_file = _secret_file(env, "CBS_RFB_CLIENT_ID_FILE")
    client_secret_file = _secret_file(env, "CBS_RFB_CLIENT_SECRET_FILE")
    try:
        max_bytes = parse_max_bytes(env.get("CBS_RFB_DOWNLOAD_MAX_BYTES"))
    except ValueError as error:
        raise RfbConfigError("CBS_RFB_DOWNLOAD_MAX_BYTES") from error
    return RealConfig(
        environment=environment, base_url=base_url, token_url=token_url, api_hosts=api_hosts,
        download_hosts=download_hosts, client_id_file=client_id_file, client_secret_file=client_secret_file,
        credential_ref=credential_ref, max_bytes=max_bytes,
    )


def build_rfb(
    env: Mapping[str, str] | None = None, *, reservations: TokenReservations | None = None, holder: str | None = None,
) -> RfbComponents:
    env = os.environ if env is None else env
    mode = env.get("CBS_RFB_MODE", "simulado")
    if mode == "simulado":
        from cbs.rfb_simulator import default_fixture, load_simulator

        hosts_raw = env.get("CBS_RFB_DOWNLOAD_HOSTS")
        hosts = frozenset({SIMULATED_OBJECT_HOST}) if hosts_raw is None else parse_hosts(hosts_raw)
        if hosts != frozenset({SIMULATED_OBJECT_HOST}):
            raise ValueError("CBS_RFB_DOWNLOAD_HOSTS no modo simulado precisa usar objetos.simulado.invalid")
        simulator = load_simulator(env.get("CBS_RFB_SIMULATOR") or default_fixture(), seed=env.get("CBS_RFB_SIM_SEED"))
        client = RfbClient(SIMULATED_BASE_URL, simulator.transport(), SimulatedTokenProvider())
        downloader = ObjectDownloader(
            simulator.object_transport(), hosts, parse_max_bytes(env.get("CBS_RFB_DOWNLOAD_MAX_BYTES")),
            resolver=simulator.resolve_object_host,
        )
        return RfbComponents(client, downloader, "demo")
    if mode == "real":
        if env.get("CBS_RFB_REAL_ENABLED") != "true":
            raise RfbRealDisabled("Integração real com a Receita desligada (CBS_RFB_REAL_ENABLED)")
        config = real_config(env)
        if reservations is None:
            from cbs.persistence import Persistence

            reservations = Persistence()
        tokens = RealTokenProvider(
            token_url=config.token_url, client_id_file=config.client_id_file,
            client_secret_file=config.client_secret_file, credential_ref=config.credential_ref,
            environment=config.environment, holder=holder or "worker", transport=httpx.AsyncHTTPTransport(retries=0),
            reservations=reservations,
        )
        client = RfbClient(config.base_url, httpx.AsyncHTTPTransport(retries=0), tokens)
        downloader = ObjectDownloader(httpx.AsyncHTTPTransport(retries=0), config.download_hosts, config.max_bytes)
        return RfbComponents(client, downloader, config.environment)
    raise ValueError("CBS_RFB_MODE deve ser 'simulado' ou 'real'")


def build_rfb_client(env: Mapping[str, str] | None = None) -> RfbClient:
    """Compatibilidade com a construção do cliente 02A (mesmas regras de build_rfb)."""
    return build_rfb(env).client
