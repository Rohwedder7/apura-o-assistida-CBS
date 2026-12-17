"""Adaptador da Receita para abertura de consulta e situação do tíquete (SPEC 02A, ADR 006).

Um único caminho de código: o RfbClient recebe um httpx.AsyncBaseTransport. O padrão é o transporte simulado
(host rfb.simulado.invalid). O modo real (SPEC 02D, ADR 013) exige CBS_RFB_REAL_ENABLED=true e a configuração completa
de D3; sem ela falha na partida citando só o nome da variável. SPEC 06D (ADR 016): a credencial vem do cofre (OpenBao),
lida por `credentialRef` do job. SPEC 06F (ADR 018): ambiente e CAMINHOS vêm do banco (RfbConfigVersion), lidos a cada
passo; a origem https://api.receitafederal.gov.br é constante e a URL montada é revalidada antes do uso; o cache de
token é por (ambiente, caminho do token, referência). Os transportes são injetáveis só por código (stub de teste). O corpo da Receita nunca é devolvido, gravado ou logado:
só códigos estáveis saem daqui, mais o `codigoErro` remoto quando casa com o padrão de D6 (mensagemErro é descartada).

Nomes de campo conforme os contratos oficiais (SPEC 02D/02G): o 201 traz tiqueteSolicitacao e tEASegundos; a situação
traz situacao (tEASegundos é aceito quando vier, mas a página 1.4 não o lista), mais codigoErro/mensagemErro em ERRO
e EXPIRADA (só o codigoErro saneado é guardado).
"""
import asyncio
import base64
import logging
import os
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol
from urllib.parse import quote

import httpx

from cbs import rfb_config
from cbs.observability import current_job, log_event
from cbs.rfb_config import AMBIENTES, ConfigInvalida, RfbConfig, api_base_url, parse_config, token_url
from cbs.rfb_download import (
    SIMULATED_OBJECT_HOST,
    DownloadLink,
    ObjectDownloader,
    Resolver,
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


# SPEC 06G: cada desfecho carrega o código HTTP da última resposta (None = nenhuma resposta) e um motivo fechado
# (cbs.rfb_http.MOTIVOS) quando o desfecho é incerto ou não houve resposta. Nunca corpo, cabeçalho ou URL.
@dataclass(frozen=True)
class Opened:
    ticket: str
    eta_seconds: int | None
    http_status: int | None = 201
    motivo: str | None = None


@dataclass(frozen=True)
class UncertainOpen:
    """O POST pode ter sido aceito: nunca repetir automaticamente. `reason` = motivo (TIMEOUT, TRANSPORTE…)."""

    reason: str
    remote_code: str | None = None
    http_status: int | None = None

    @property
    def motivo(self) -> str:
        return self.reason


@dataclass(frozen=True)
class OpenRejected:
    error_code: str
    remote_code: str | None = None
    http_status: int | None = None
    motivo: str | None = None


@dataclass(frozen=True)
class RateLimited:
    retry_after_seconds: int
    http_status: int | None = 429
    motivo: str | None = None


OpenOutcome = Opened | UncertainOpen | OpenRejected | RateLimited


@dataclass(frozen=True)
class Status:
    situacao: str
    eta_seconds: int | None
    remote_code: str | None = None
    http_status: int | None = 200
    motivo: str | None = None


class RfbStatusError(Exception):
    """Falha ao consultar a situação. A mensagem é só o código estável."""

    def __init__(self, code: str, remote_code: str | None = None, retry_after: int | None = None, *,
                 http_status: int | None = None, motivo: str | None = None):
        super().__init__(code)
        self.code = code
        self.remote_code = remote_code
        self.retry_after = retry_after
        self.http_status = http_status
        self.motivo = motivo


class RfbRealDisabled(RuntimeError):
    """Modo real solicitado sem CBS_RFB_REAL_ENABLED=true."""


class RfbConfigError(ValueError):
    """Configuração do modo real ausente ou inválida. A mensagem cita só o nome da variável, nunca o valor."""

    def __init__(self, variable: str):
        super().__init__(f"Configuração do modo real ausente ou inválida: {variable}")
        self.variable = variable


class TokenError(Exception):
    """Falha ao obter o token. A mensagem é só o código estável; retryable decide o destino do job."""

    def __init__(self, code: str, retryable: bool, http_status: int | None = None, oauth_error: str | None = None,
                 motivo: str | None = None, next_eligible_at: datetime | None = None):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        # Só para diagnóstico: status HTTP e o `error` padronizado do OAuth2, nunca o corpo.
        self.http_status = http_status
        self.oauth_error = oauth_error
        # SPEC 06G: TIMEOUT, TRANSPORTE, HTTP_INESPERADO ou RESPOSTA_INVALIDA (None nas recusas 400/401/403).
        self.motivo = motivo
        # Orçamento de 2 tokens/h esgotado: instante (relógio do banco) em que um novo pedido cabe. None = desconhecido.
        self.next_eligible_at = next_eligible_at


class TokenProvider(Protocol):
    """Fonte de token por credencial lógica (o simulado ignora a referência)."""

    async def token(self, credential_ref: str) -> str: ...


# Lê (client_id, client_secret) da referência. Só o rfb-worker tem leitura no cofre.
CredentialReader = Callable[[str], Awaitable[tuple[str, str]]]


class TokenReservations(Protocol):
    """Orçamento persistido de tokens (serviço TypeScript): uma renovação em voo e 2 por hora deslizante."""

    async def reserve_rfb_token(self, environment: str, credential_ref: str, holder: str) -> str: ...

    async def resolve_rfb_token(self, reservation_id: str, outcome: str, holder: str, *, http_status: int | None = None,
                                motivo: str | None = None, job_id: str | None = None) -> None: ...


# SPEC 06G: status do último pedido de token FEITO neste contexto (None = token em cache ou nenhum pedido). O teste de
# conexão o zera antes e o lê depois para incluir `httpStatus` no OK.
_token_request_status: ContextVar[int | None] = ContextVar("cbs_token_request_status", default=None)


def last_token_status() -> int | None:
    return _token_request_status.get()


def clear_token_status() -> None:
    _token_request_status.set(None)


class SimulatedTokenProvider:
    BEARER = "token-sintetico-simulado"

    async def token(self, credential_ref: str | None = None) -> str:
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
    """OAuth2 client credentials (D4/D5) de UMA credencial. Token só em memória; cache deste processo.

    Formato da requisição (Basic com client_id:client_secret codificados, form grant_type=client_credentials, sem
    scope) é PENDENTE de homologação (SPEC 06B). 401/403 da API não renovam antes do vencimento: não há invalidação.
    SPEC 06D: a credencial é lida (do cofre) ANTES de reservar o orçamento: cofre indisponível não gasta token.
    """

    def __init__(
        self, *, token_url: str, credentials: Callable[[], Awaitable[tuple[str, str]]], credential_ref: str,
        environment: str, holder: str, transport: httpx.AsyncBaseTransport, reservations: TokenReservations,
        clock: Callable[[], float] = time.monotonic, timeout: httpx.Timeout = REQUEST_TIMEOUT,
    ):
        self._token_url = token_url
        self._credentials_source = credentials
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

    @property
    def cached(self) -> bool:
        return self._token is not None and self._clock() < self._valid_until - TOKEN_MARGIN_SECONDS

    async def token(self, credential_ref: str | None = None) -> str:
        async with self._lock:
            if self._token is not None and self.cached:
                return self._token
            client_id, secret = await self._credentials()
            reservation = await self._reserve()
            try:
                token, validity = await self._request(client_id, secret)
            except TokenError as error:
                await self._resolve(reservation, "FAILED", error.http_status, error.motivo)
                raise
            except BaseException:
                await self._resolve(reservation, "FAILED")
                raise
            await self._resolve(reservation, "ISSUED", 200)
            _token_request_status.set(200)
            self._token = token
            self._valid_until = self._clock() + validity
            return token

    async def _reserve(self) -> str:
        from cbs.persistence import Conflict, PersistenceError, TokenBudgetExhausted

        try:
            return await self._reservations.reserve_rfb_token(self.environment, self.credential_ref, self._holder)
        except TokenBudgetExhausted as error:
            raise TokenError("RFB_TOKEN_COTA_ESGOTADA", True, next_eligible_at=error.next_eligible_at) from error
        except Conflict as error:
            if error.code == "TOKEN_RENEWAL_IN_PROGRESS":
                raise TokenError("RFB_TOKEN_RENOVACAO_EM_CURSO", True) from error
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True) from error
        except PersistenceError as error:
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True) from error

    async def _resolve(self, reservation: str, outcome: str, http_status: int | None = None,
                       motivo: str | None = None) -> None:
        from cbs.persistence import PersistenceError

        try:
            # SPEC 06G: o jobId do passo (contexto do worker) vira a chave do evento; o correlationId pode repetir.
            await self._reservations.resolve_rfb_token(reservation, outcome, self._holder, http_status=http_status,
                                                       motivo=motivo, job_id=current_job())
        except PersistenceError:
            # A reserva continua RESERVED e segue contando no orçamento (conservador). Sem token no log.
            log_event(logger, logging.WARNING, "rfb_token", action="desfecho_nao_gravado", code="PERSISTENCIA_INDISPONIVEL")

    async def _credentials(self) -> tuple[str, str]:
        from cbs.cofre import CofreErro, CofreIndisponivel

        try:
            client_id, secret = await self._credentials_source()
        except CofreIndisponivel:
            # Cofre parado ou selado: transitório, o job volta à fila (sem gastar token).
            raise TokenError("RFB_COFRE_INDISPONIVEL", True) from None
        except (CofreErro, ValueError):
            # Segredo ausente, política negada ou referência fora do formato: terminal.
            raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False) from None
        if not client_id or not secret:
            raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False)
        return client_id, secret

    async def _request(self, client_id: str, secret: str) -> tuple[str, int]:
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
        except httpx.TimeoutException:
            # Sem encadear a exceção do httpx: só o código estável segue adiante.
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True, motivo="TIMEOUT") from None
        except httpx.HTTPError:
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True, motivo="TRANSPORTE") from None
        status = response.status_code
        _token_request_status.set(status)
        if status in (400, 401, 403):
            raise TokenError("RFB_TOKEN_RECUSADO", False, status, _oauth_error(_json(response)))
        if status != 200:
            raise TokenError("RFB_TOKEN_INDISPONIVEL", True, status, motivo="HTTP_INESPERADO")
        invalid = TokenError("RFB_TOKEN_INDISPONIVEL", True, status, motivo="RESPOSTA_INVALIDA")
        body = _json(response)
        if not isinstance(body, dict):
            raise invalid
        token = body.get("access_token")
        token_type = body.get("token_type")
        if not isinstance(token, str) or not ACCESS_TOKEN.fullmatch(token):
            raise invalid
        if token_type is not None and (not isinstance(token_type, str) or token_type.lower() != "bearer"):
            raise invalid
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

    async def token(self, credential_ref: str) -> str:
        """Obtido antes de registrar a intenção: falha aqui nunca deixa uma abertura em ABRINDO."""
        return await self._tokens.token(credential_ref)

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
        status = response.status_code
        if status in (400, 401, 403):
            code = {400: "RFB_REQUISICAO_INVALIDA", 401: "RFB_NAO_AUTORIZADO", 403: "RFB_ACESSO_NEGADO"}
            return OpenRejected(code[status], remote_code_of(_json(response)), status)
        if status == 429:
            return RateLimited(_retry_after(response), status)
        if status != 201:
            # D7: 404/500/inesperado = desfecho desconhecido, nunca repetido.
            return UncertainOpen("HTTP_INESPERADO", remote_code_of(_json(response)), status)
        body = _json(response)
        if not isinstance(body, dict):
            return UncertainOpen("RESPOSTA_INVALIDA", http_status=status)
        ticket = body.get("tiqueteSolicitacao")
        situacao = body.get("situacao")
        if not isinstance(ticket, str) or not TICKET.fullmatch(ticket):
            return UncertainOpen("SEM_TIQUETE", http_status=status)
        if situacao is not None and situacao not in SITUACOES:
            return UncertainOpen("SITUACAO_DESCONHECIDA", http_status=status)
        return Opened(ticket=ticket, eta_seconds=_eta(body.get("tEASegundos")), http_status=status)

    async def status(self, ticket: str, token: str) -> Status:
        if not isinstance(ticket, str) or not TICKET.fullmatch(ticket) or ticket in (".", ".."):
            raise RfbStatusError("RFB_RESPOSTA_INVALIDA")
        try:
            async with self._client() as client:
                response = await client.get(
                    f"{self.base_url}/situacao/{ticket}", headers={"Authorization": f"Bearer {token}"},
                )
        except httpx.TimeoutException:
            raise RfbStatusError("RFB_INDISPONIVEL", motivo="TIMEOUT") from None
        except httpx.HTTPError:
            raise RfbStatusError("RFB_INDISPONIVEL", motivo="TRANSPORTE") from None
        status = response.status_code
        if status != 200:
            remote = remote_code_of(_json(response))
            if status == 429:
                raise RfbStatusError("RFB_LIMITE_REQUISICOES", remote, min(_retry_after(response),
                                                                           MAX_STATUS_RETRY_AFTER), http_status=status)
            known = {
                400: "RFB_REQUISICAO_INVALIDA", 401: "RFB_NAO_AUTORIZADO", 403: "RFB_ACESSO_NEGADO",
                404: "RFB_TIQUETE_DESCONHECIDO",
            }
            if status in known:
                raise RfbStatusError(known[status], remote, http_status=status)
            raise RfbStatusError("RFB_INDISPONIVEL", remote, http_status=status, motivo="HTTP_INESPERADO")
        body = _json(response)
        if not isinstance(body, dict) or body.get("situacao") not in SITUACOES:
            # Situação desconhecida: evidência fica no job (retentável), nada é promovido.
            raise RfbStatusError("RFB_RESPOSTA_INVALIDA", http_status=status, motivo="RESPOSTA_INVALIDA")
        # SPEC 02G: a situação 1.4 envia codigoErro em ERRO e em EXPIRADA; nas demais ele é ignorado.
        remote = remote_code_of(body) if body["situacao"] in ("ERRO", "EXPIRADA") else None
        return Status(situacao=body["situacao"], eta_seconds=_eta(body.get("tEASegundos")), remote_code=remote,
                      http_status=status)

    async def download_link(self, ticket: str, token: str) -> DownloadLink:
        if not isinstance(ticket, str) or not TICKET.fullmatch(ticket) or ticket in (".", ".."):
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL")
        try:
            async with self._client() as client:
                response = await client.get(
                    f"{self.base_url}/download/{ticket}",
                    headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                )
        except httpx.TimeoutException:
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL", motivo="TIMEOUT") from None
        except httpx.HTTPError:
            raise RfbDownloadError("RFB_LINK_INDISPONIVEL", motivo="TRANSPORTE") from None
        status = response.status_code
        if status == 404:
            raise RfbDownloadError("RFB_ARQUIVO_INDISPONIVEL", not_found=True, http_status=status)
        if status != 200:
            code = {401: "RFB_NAO_AUTORIZADO", 403: "RFB_ACESSO_NEGADO", 429: "RFB_LIMITE_REQUISICOES"}
            raise RfbDownloadError(code.get(status, "RFB_LINK_INDISPONIVEL"), retryable=True, http_status=status,
                                   motivo=None if status in code else "HTTP_INESPERADO")
        invalid = RfbDownloadError("RFB_LINK_INDISPONIVEL", http_status=status, motivo="RESPOSTA_INVALIDA")
        body = _json(response)
        if not isinstance(body, dict) or not isinstance(body.get("urlAssinada"), str):
            raise invalid
        expires_raw = body.get("urlAssinadaExpiraEm")
        expires_at = None
        if expires_raw is not None:
            if not isinstance(expires_raw, str):
                raise invalid
            try:
                expires_at = datetime.fromisoformat(expires_raw)
            except ValueError:
                raise invalid from None
            if expires_at.tzinfo is None:
                raise invalid
        return DownloadLink(body["urlAssinada"], expires_at, http_status=status)


# Referência derivada do client_id (ADR 016 D3): rfb- + 32 hex.
CREDENTIAL_REF = re.compile(r"^rfb-[0-9a-f]{32}$")


class RfbConfigUnavailable(Exception):
    """SPEC 06F: configuração da Receita indisponível ou fora do contrato. Nenhuma requisição à Receita."""


class ConfigSource(Protocol):
    """Leitura da configuração no serviço de persistência (snapshot cru; validado aqui com rfb_config)."""

    async def rfb_config_current(self) -> dict[str, Any]: ...

    async def rfb_config_version(self, version: int) -> dict[str, Any]: ...


class _JobTokens:
    """TokenProvider de um job: cache por (ambiente, caminho do token, referência) no RealRfb."""

    def __init__(self, owner: "RealRfb", environment: str, token_path: str, token_url: str):
        self._owner = owner
        self._environment = environment
        self._token_path = token_path
        self._token_url = token_url

    async def token(self, credential_ref: str) -> str:
        return await self._owner.provider(self._environment, self._token_path, self._token_url,
                                          credential_ref).token()


class RealRfb:
    """SPEC 06F (ADR 018) · resolução por job no rfb-worker. A cada passo lê a configuração VIGENTE (sem TTL) e, se o
    job nasceu em outra versão, a versão dele: os CAMINHOS vêm da versão do job, os hosts de download da vigente.
    A URL é montada com a origem constante e revalidada (rfb_config) antes de criar o cliente. Qualquer falha de
    leitura ou validação = RfbConfigUnavailable, sem nenhuma requisição e sem padrão de reserva."""

    def __init__(
        self, *, source: ConfigSource, transport: httpx.AsyncBaseTransport,
        object_transport: httpx.AsyncBaseTransport, resolver: Resolver | None, reservations: TokenReservations,
        credentials: CredentialReader, holder: str, max_bytes: int, clock: Callable[[], float] = time.monotonic,
    ):
        self._source = source
        self._transport = transport
        self._object_transport = object_transport
        self._resolver = resolver
        self._reservations = reservations
        self._read = credentials
        self._holder = holder
        self._max_bytes = max_bytes
        self._clock = clock
        self._providers: dict[tuple[str, str, str], RealTokenProvider] = {}

    def __repr__(self) -> str:
        return f"RealRfb(providers={len(self._providers)})"

    def provider(self, environment: str, token_path: str, token_url: str, credential_ref: str) -> RealTokenProvider:
        if not isinstance(credential_ref, str) or not CREDENTIAL_REF.fullmatch(credential_ref):
            raise TokenError("RFB_CREDENCIAL_INDISPONIVEL", False)
        key = (environment, token_path, credential_ref)
        provider = self._providers.get(key)
        if provider is None:
            async def credentials() -> tuple[str, str]:
                return await self._read(credential_ref)

            provider = RealTokenProvider(
                token_url=token_url, credentials=credentials, credential_ref=credential_ref,
                environment=environment, holder=self._holder, transport=self._transport,
                reservations=self._reservations, clock=self._clock,
            )
            self._providers[key] = provider
        return provider

    async def _snapshot(self, version: int | None) -> RfbConfig:
        from cbs.persistence import PersistenceError

        try:
            if version is None:
                return parse_config(await self._source.rfb_config_current())
            config = parse_config(await self._source.rfb_config_version(version))
        except (PersistenceError, httpx.HTTPError, ValueError, TypeError, KeyError):
            # Persistência fora, rota ausente (antes da 06F-1), corpo inesperado ou linha adulterada: nada é chamado.
            raise RfbConfigUnavailable() from None
        if config.version != version:
            raise RfbConfigUnavailable()
        return config

    async def for_job(self, environment: str, config_version: int | None) -> tuple[RfbClient, ObjectDownloader]:
        if environment not in AMBIENTES:
            raise RfbConfigUnavailable()
        born_version = 1 if config_version is None else config_version
        if type(born_version) is not int or not 1 <= born_version <= rfb_config.MAX_VERSION:
            raise RfbConfigUnavailable()
        current = await self._snapshot(None)
        born = current if born_version == current.version else await self._snapshot(born_version)
        paths = born.ambientes[environment]
        try:
            base_url = api_base_url(environment, paths.api_path)
            token_address = token_url(paths.token_path)
        except ConfigInvalida:
            raise RfbConfigUnavailable() from None
        client = RfbClient(base_url, self._transport, _JobTokens(self, environment, paths.token_path, token_address))
        downloader = ObjectDownloader(self._object_transport, current.ambientes[environment].download_hosts,
                                      self._max_bytes, resolver=self._resolver)
        return client, downloader


@dataclass(frozen=True)
class RfbComponents:
    client: RfbClient | None
    downloader: ObjectDownloader | None
    # D1: ambiente dos jobs que este processo pode reclamar (demo no simulado). No real é None e o worker alterna
    # explicitamente homologacao e producao (nunca omite o ambiente no claim: omitido = qualquer um, inclusive demo).
    environment: str | None = "demo"
    # SPEC 06F: no modo real, cliente e downloader são resolvidos por job a partir da configuração do banco.
    real: RealRfb | None = None


# SPEC 06F (ADR 018): ambiente e caminhos vêm do banco. Na implantação ficam só o método de autenticação e os limites.
RFB_API_HOST = rfb_config.RFB_API_HOST
REAL_REQUIRED_VARIABLES = ("CBS_RFB_TOKEN_AUTH",)
# Configuração que poderia apontar para outro ambiente ou host, ou que migrou para o banco: presente = falha na partida.
REMOVED_VARIABLES = (
    "CBS_RFB_ENVIRONMENT", "CBS_RFB_BASE_URL", "CBS_RFB_TOKEN_URL", "CBS_RFB_API_HOSTS", "CBS_RFB_AMBIENTE",
    "CBS_RFB_DOWNLOAD_HOSTS",
)


@dataclass(frozen=True)
class RealConfig:
    max_bytes: int


def _required(env: Mapping[str, str], name: str) -> str:
    value = env.get(name)
    if value is None or not value.strip():
        raise RfbConfigError(name)
    return value.strip()


def real_config(env: Mapping[str, str]) -> RealConfig:
    """Parte da implantação do rfb-worker (SPEC 06F): método de autenticação e limite do arquivo. Ambiente, caminhos
    e hosts de download vêm do banco por job (RealRfb.for_job), nunca de variável."""
    for name in REMOVED_VARIABLES:
        if name in env:
            raise RfbConfigError(name)
    if _required(env, "CBS_RFB_TOKEN_AUTH") != "basic":
        raise RfbConfigError("CBS_RFB_TOKEN_AUTH")
    try:
        max_bytes = parse_max_bytes(env.get("CBS_RFB_DOWNLOAD_MAX_BYTES"))
    except ValueError as error:
        raise RfbConfigError("CBS_RFB_DOWNLOAD_MAX_BYTES") from error
    return RealConfig(max_bytes=max_bytes)


def build_rfb(
    env: Mapping[str, str] | None = None, *, reservations: TokenReservations | None = None, holder: str | None = None,
    credentials: CredentialReader | None = None, transport: httpx.AsyncBaseTransport | None = None,
    object_transport: httpx.AsyncBaseTransport | None = None, resolver: Resolver | None = None,
    config_source: ConfigSource | None = None,
) -> RfbComponents:
    """`credentials`, `transport`, `object_transport`, `resolver` e `config_source` são injeção por código (stub
    sintético do smoke e testes); não existe variável de ambiente que troque host, transporte ou CA da Receita."""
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
        if credentials is None:
            from cbs.cofre import build_cofre

            cofre = build_cofre(env)
            if cofre is None:
                raise RfbConfigError("CBS_COFRE_ADDR")
            credentials = cofre.ler
        if reservations is None or config_source is None:
            from cbs.persistence import Persistence

            store = Persistence()
            reservations = reservations or store
            config_source = config_source or store
        real = RealRfb(
            source=config_source, transport=transport or httpx.AsyncHTTPTransport(retries=0),
            object_transport=object_transport or httpx.AsyncHTTPTransport(retries=0), resolver=resolver,
            reservations=reservations, credentials=credentials, holder=holder or "rfb-worker",
            max_bytes=config.max_bytes,
        )
        return RfbComponents(None, None, None, real)
    raise ValueError("CBS_RFB_MODE deve ser 'simulado' ou 'real'")


def build_rfb_client(env: Mapping[str, str] | None = None) -> RfbClient:
    """Compatibilidade com a construção do cliente 02A (só o modo simulado tem cliente fixo)."""
    client = build_rfb(env).client
    if client is None:
        raise ValueError("No modo real o cliente é resolvido por job (SPEC 06F)")
    return client
