"""Download isolado do objeto Receita (SPEC 02B)."""
import asyncio
import ipaddress
import re
import socket
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from urllib.parse import urlsplit

import httpx

SIMULATED_OBJECT_HOST = "objetos.simulado.invalid"
DEFAULT_MAX_BYTES = 5 * 1024 * 1024
OBJECT_TOTAL_SECONDS = 30.0
RETRYABLE_CODES = {
    "RFB_LINK_INDISPONIVEL",
    "RFB_LINK_EXPIRADO",
    "RFB_OBJETO_INDISPONIVEL",
    "RFB_NAO_AUTORIZADO",
    "ARQUIVO_TRUNCADO",
    # SPEC 02D: 403, 429 e 404 do endpoint de link têm códigos próprios; todos reagendam dentro da janela de 48 h.
    "RFB_ACESSO_NEGADO",
    "RFB_LIMITE_REQUISICOES",
    "RFB_ARQUIVO_INDISPONIVEL",
}
REJECTED_CODES = {
    "DESTINO_INVALIDO",
    "ARQUIVO_GRANDE_DEMAIS",
    "ARQUIVO_SCHEMA_INCOMPATIVEL",
    "ARQUIVO_TICKET_DIVERGENTE",
    "ARQUIVO_ESCOPO_DIVERGENTE",
    "ARQUIVO_CODIFICACAO_INVALIDA",
    "ARQUIVO_LOTE_ACIMA_DO_LIMITE",
    "SCHEMA_REVISAO_ADULTERADA",
    "RFB_SITUACAO_INCONSISTENTE",
    # SPEC 02C: fato repetido no arquivo e instante de origem além do relógio do banco.
    "ARQUIVO_FATO_DUPLICADO",
    "ARQUIVO_DATA_FUTURA",
}
HOST = re.compile(r"^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")


class DownloadFailure(Exception):
    """SPEC 06G: `http_status` = status da última resposta (None sem resposta); `motivo` fechado (cbs.rfb_http)."""

    def __init__(self, code: str, retryable: bool | None = None, *, http_status: int | None = None,
                 motivo: str | None = None):
        super().__init__(code)
        self.code = code
        self.retryable = code in RETRYABLE_CODES if retryable is None else retryable
        self.http_status = http_status
        self.motivo = motivo


class RfbDownloadError(DownloadFailure):
    def __init__(self, code: str, *, not_found: bool = False, retryable: bool = True, http_status: int | None = None,
                 motivo: str | None = None):
        super().__init__(code, retryable, http_status=http_status, motivo=motivo)
        self.not_found = not_found


@dataclass(frozen=True, repr=False)
class DownloadLink:
    url: str = field(repr=False)
    expires_at: datetime | None = field(repr=False)
    # SPEC 06G: status da resposta que trouxe o link (só o número; a URL assinada nunca sai daqui).
    http_status: int | None = field(default=None, repr=False)


Resolver = Callable[[str], Sequence[str]]


def parse_hosts(value: str) -> frozenset[str]:
    hosts = frozenset(item.strip().lower() for item in value.split(",") if item.strip())
    if not hosts or any(not HOST.fullmatch(host) or _is_ip(host) for host in hosts):
        raise ValueError("CBS_RFB_DOWNLOAD_HOSTS precisa de hosts DNS separados por vírgula")
    return hosts


def parse_max_bytes(value: str | None) -> int:
    if value is None:
        return DEFAULT_MAX_BYTES
    try:
        parsed = int(value)
    except (TypeError, ValueError) as error:
        raise ValueError("CBS_RFB_DOWNLOAD_MAX_BYTES inválido") from error
    if parsed <= 0 or parsed > 64 * 1024 * 1024:
        raise ValueError("CBS_RFB_DOWNLOAD_MAX_BYTES fora do intervalo")
    return parsed


def _is_ip(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return False
    return True


def _resolve(host: str) -> list[str]:
    if host.lower() == SIMULATED_OBJECT_HOST:
        return ["8.8.8.8"]
    return [item[4][0] for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]


def check_destination(
    raw_url: str, allowed_hosts: frozenset[str], resolver: Resolver | None,
) -> httpx.URL:
    try:
        parsed = urlsplit(raw_url)
        host = parsed.hostname
        if (
            parsed.scheme.lower() != "https"
            or not host
            or host.lower() not in allowed_hosts
            or parsed.username is not None
            or parsed.password is not None
            or parsed.port not in (None, 443)
            or not parsed.path.startswith("/")
            or parsed.fragment
        ):
            raise DownloadFailure("DESTINO_INVALIDO")
        addresses = list((resolver or _resolve)(host))
        if not addresses or any(not _public_ip(address) for address in addresses):
            raise DownloadFailure("DESTINO_INVALIDO")
        return httpx.URL(raw_url)
    except (ValueError, OSError, httpx.InvalidURL) as error:
        raise DownloadFailure("DESTINO_INVALIDO") from error


def _public_ip(value: str) -> bool:
    address = ipaddress.ip_address(value)
    return address.is_global and not address.is_multicast and not address.is_reserved


class ObjectDownloader:
    """Cliente sem credenciais, cookies, redirecionamento ou transporte compartilhado com a Receita."""

    def __init__(
        self, transport: httpx.AsyncBaseTransport, allowed_hosts: frozenset[str],
        max_bytes: int = DEFAULT_MAX_BYTES, total_seconds: float = OBJECT_TOTAL_SECONDS,
        resolver: Resolver | None = None,
    ):
        # SPEC 06F: lista vazia é o estado do seed (nenhum host autorizado) e nega tudo: check_destination recusa
        # qualquer host fora do conjunto antes de resolver DNS ou abrir conexão.
        if max_bytes <= 0:
            raise ValueError("Limite de bytes inválido")
        self._transport = transport
        self.allowed_hosts = frozenset(host.lower() for host in allowed_hosts)
        self.max_bytes = max_bytes
        self.total_seconds = total_seconds
        self._resolver = resolver

    async def fetch(self, link: DownloadLink) -> bytes:
        if link.expires_at is not None:
            if link.expires_at.tzinfo is None:
                raise DownloadFailure("RFB_LINK_EXPIRADO")
            if link.expires_at <= datetime.now(UTC):
                raise DownloadFailure("RFB_LINK_EXPIRADO")
        url = check_destination(link.url, self.allowed_hosts, self._resolver)
        try:
            async with asyncio.timeout(self.total_seconds):
                async with httpx.AsyncClient(
                    transport=self._transport, timeout=httpx.Timeout(self.total_seconds),
                    trust_env=False, follow_redirects=False,
                ) as client:
                    client.headers.clear()
                    async with client.stream(
                        "GET", url, headers={"Accept-Encoding": "identity"},
                    ) as response:
                        # SPEC 06G: armazenamento respondeu sem 200 = OBJETO_HTTP com o status; 200 vai junto às
                        # recusas do conteúdo. Só o número, nunca a URL assinada ou o corpo.
                        status = response.status_code
                        if response.is_redirect:
                            raise DownloadFailure("DESTINO_INVALIDO", http_status=status, motivo="OBJETO_HTTP")
                        if status in (401, 403):
                            raise DownloadFailure("RFB_NAO_AUTORIZADO", http_status=status, motivo="OBJETO_HTTP")
                        if status != 200:
                            raise DownloadFailure("RFB_OBJETO_INDISPONIVEL", http_status=status, motivo="OBJETO_HTTP")
                        if response.headers.get("content-encoding"):
                            raise DownloadFailure("ARQUIVO_CODIFICACAO_INVALIDA", http_status=status)
                        declared = response.headers.get("content-length")
                        if declared is not None:
                            try:
                                expected = int(declared)
                            except ValueError as error:
                                raise DownloadFailure("ARQUIVO_TRUNCADO", http_status=status) from error
                            if expected > self.max_bytes:
                                raise DownloadFailure("ARQUIVO_GRANDE_DEMAIS", http_status=status)
                        else:
                            expected = None
                        body = bytearray()
                        async for chunk in response.aiter_bytes():
                            if len(body) + len(chunk) > self.max_bytes:
                                raise DownloadFailure("ARQUIVO_GRANDE_DEMAIS", http_status=status)
                            body.extend(chunk)
                        if expected is not None and len(body) != expected:
                            raise DownloadFailure("ARQUIVO_TRUNCADO", http_status=status)
                        return bytes(body)
        except DownloadFailure:
            raise
        except (TimeoutError, httpx.TimeoutException) as error:
            raise DownloadFailure("RFB_OBJETO_INDISPONIVEL", motivo="TIMEOUT") from error
        except httpx.HTTPError as error:
            raise DownloadFailure("RFB_OBJETO_INDISPONIVEL", motivo="TRANSPORTE") from error
