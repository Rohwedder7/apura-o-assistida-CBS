"""Cliente mínimo do cofre OpenBao (SPEC 06D, ADR 016).

KV v2 em `cbs-kv`, caminho `rfb/producao/{credentialRef}`. Autenticação por AppRole (role_id e secret_id em arquivos
0400 de um volume próprio de cada serviço); token só em memória, renovado por novo login perto do vencimento. TLS
sempre validado contra a CA local (sem `verify=False`, sem proxy do ambiente, sem redirecionamento).

A política do cofre é quem garante a separação: a API só cria, atualiza e destrói (nunca lê); o rfb-worker só lê.
Nada aqui registra client_id, client_secret, token, role_id ou secret_id: exceções e logs levam só códigos estáveis.
"""
import asyncio
import os
import re
import ssl
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx

KV_MOUNT = "cbs-kv"
KV_PREFIX = "rfb/producao"
CREDENTIAL_REF = re.compile(r"^rfb-[0-9a-f]{32}$")
# Cofre na rede interna: respostas rápidas; a soma fica muito abaixo do lease do worker.
TIMEOUT = httpx.Timeout(connect=2.0, read=5.0, write=5.0, pool=2.0)
TOKEN_MARGIN_SECONDS = 60
MAX_SECRET_LENGTH = 512
CofreSituacao = Literal["OK", "NAO_CONFIGURADO", "SELADO", "INDISPONIVEL"]


class CofreErro(Exception):
    """Falha do cofre. A mensagem é só o código estável."""

    code = "COFRE_INDISPONIVEL"

    def __init__(self, code: str | None = None):
        super().__init__(code or self.code)
        if code is not None:
            self.code = code


class CofreNaoConfigurado(CofreErro):
    code = "COFRE_NAO_CONFIGURADO"


class CofreIndisponivel(CofreErro):
    code = "COFRE_INDISPONIVEL"


class CofreSelado(CofreIndisponivel):
    code = "COFRE_SELADO"


class CofreNegado(CofreErro):
    """403 da política: a operação não é permitida a este serviço (nunca repetir)."""

    code = "COFRE_NEGADO"


class SegredoAusente(CofreErro):
    code = "COFRE_SEGREDO_AUSENTE"


@dataclass(frozen=True)
class CofreConfig:
    addr: str
    ca_file: Path
    approle_dir: Path = field(repr=False)


def cofre_config(env: Mapping[str, str] | None = None) -> CofreConfig | None:
    """None = cofre não configurado neste processo (compose padrão). Endereço só https, sem credencial na URL."""
    env = os.environ if env is None else env
    addr = (env.get("CBS_COFRE_ADDR") or "").strip()
    if not addr:
        return None
    parsed = urlsplit(addr)
    if (
        parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query
        or parsed.fragment or parsed.path not in ("", "/")
    ):
        raise CofreNaoConfigurado()
    ca_file = Path(env.get("CBS_COFRE_CA_FILE") or "/run/cbs-cofre/ca/ca.crt")
    approle_dir = Path(env.get("CBS_COFRE_APPROLE_DIR") or "/run/cbs-cofre/approle")
    return CofreConfig(addr=addr.rstrip("/"), ca_file=ca_file, approle_dir=approle_dir)


def secret_path(credential_ref: str) -> str:
    if not CREDENTIAL_REF.fullmatch(credential_ref):
        raise ValueError("credentialRef fora do formato")
    return f"{KV_PREFIX}/{credential_ref}"


def tls_context(ca_file: Path) -> ssl.SSLContext:
    try:
        context = ssl.create_default_context(cafile=str(ca_file))
    except (OSError, ssl.SSLError) as error:
        raise CofreNaoConfigurado() from error
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def _read_small(path: Path) -> str:
    try:
        value = path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError) as error:
        raise CofreNaoConfigurado() from error
    if not value or len(value) > 256:
        raise CofreNaoConfigurado()
    return value


class Cofre:
    def __init__(
        self, config: CofreConfig, *, transport: httpx.AsyncBaseTransport | None = None,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._config = config
        self._transport = transport
        self._clock = clock
        self._lock = asyncio.Lock()
        self._token: str | None = None
        self._valid_until = 0.0

    def __repr__(self) -> str:
        return f"Cofre(addr={self._config.addr!r})"

    def _client(self) -> httpx.AsyncClient:
        verify: ssl.SSLContext | bool = tls_context(self._config.ca_file) if self._transport is None else True
        return httpx.AsyncClient(
            base_url=self._config.addr, transport=self._transport, verify=verify, timeout=TIMEOUT, trust_env=False,
            follow_redirects=False,
        )

    async def _request(self, method: str, path: str, *, token: str | None = None,
                       json: dict[str, Any] | None = None) -> httpx.Response:
        headers = {"X-Vault-Request": "true"}
        if token is not None:
            headers["X-Vault-Token"] = token
        try:
            async with self._client() as client:
                response = await client.request(method, f"/v1/{path}", json=json, headers=headers)
        except httpx.HTTPError:
            # Sem encadear a exceção do httpx (pode citar a URL); só o código estável.
            raise CofreIndisponivel() from None
        if response.status_code == 503:
            raise CofreSelado()
        if response.status_code >= 500:
            raise CofreIndisponivel()
        return response

    async def situacao(self) -> CofreSituacao:
        """Sem autenticação (sys/seal-status). Nunca lança."""
        try:
            response = await self._request("GET", "sys/seal-status")
        except CofreSelado:
            return "SELADO"
        except CofreNaoConfigurado:
            return "NAO_CONFIGURADO"
        except CofreErro:
            return "INDISPONIVEL"
        body = _json(response)
        if response.status_code != 200 or not isinstance(body, dict):
            return "INDISPONIVEL"
        if body.get("initialized") is not True:
            return "NAO_CONFIGURADO"
        if body.get("sealed") is not False:
            return "SELADO"
        if not (self._config.approle_dir / "role_id").is_file() or not (self._config.approle_dir / "secret_id").is_file():
            return "NAO_CONFIGURADO"
        return "OK"

    async def _login(self) -> str:
        if self._token is not None and self._clock() < self._valid_until - TOKEN_MARGIN_SECONDS:
            return self._token
        role_id = _read_small(self._config.approle_dir / "role_id")
        secret_id = _read_small(self._config.approle_dir / "secret_id")
        response = await self._request("POST", "auth/approle/login", json={"role_id": role_id, "secret_id": secret_id})
        if response.status_code in (400, 403):
            raise CofreNegado()
        body = _json(response)
        auth = body.get("auth") if isinstance(body, dict) else None
        token = auth.get("client_token") if isinstance(auth, dict) else None
        ttl = auth.get("lease_duration") if isinstance(auth, dict) else None
        if response.status_code != 200 or not isinstance(token, str) or not token or type(ttl) is not int:
            raise CofreIndisponivel()
        self._token = token
        self._valid_until = self._clock() + ttl
        return token

    async def _authorized(self, method: str, path: str, json: dict[str, Any] | None = None) -> httpx.Response:
        async with self._lock:
            token = await self._login()
        response = await self._request(method, path, token=token, json=json)
        if response.status_code == 403:
            # Token vencido ou revogado também responde 403: um novo login; se repetir, é a política.
            async with self._lock:
                self._token = None
                token = await self._login()
            response = await self._request(method, path, token=token, json=json)
            if response.status_code == 403:
                raise CofreNegado()
        return response

    async def gravar(self, credential_ref: str, client_id: str, client_secret: str) -> None:
        """Cria ou substitui (nova versão) o par. Política da API: create/update, sem read."""
        path = f"{KV_MOUNT}/data/{secret_path(credential_ref)}"
        response = await self._authorized(
            "POST", path, {"data": {"client_id": client_id, "client_secret": client_secret}},
        )
        if response.status_code not in (200, 204):
            raise CofreIndisponivel()

    async def destruir(self, credential_ref: str) -> None:
        """Apaga todas as versões e os metadados. Idempotente (404 = já não existe)."""
        path = f"{KV_MOUNT}/metadata/{secret_path(credential_ref)}"
        response = await self._authorized("DELETE", path)
        if response.status_code not in (200, 204, 404):
            raise CofreIndisponivel()

    async def ler(self, credential_ref: str) -> tuple[str, str]:
        """Só o rfb-worker tem política de leitura. Devolve (client_id, client_secret); nunca loga."""
        path = f"{KV_MOUNT}/data/{secret_path(credential_ref)}"
        response = await self._authorized("GET", path)
        if response.status_code == 404:
            raise SegredoAusente()
        body = _json(response)
        data = body.get("data") if isinstance(body, dict) else None
        inner = data.get("data") if isinstance(data, dict) else None
        if response.status_code != 200 or not isinstance(inner, dict):
            raise CofreIndisponivel()
        client_id, secret = inner.get("client_id"), inner.get("client_secret")
        if not _valid(client_id) or not _valid(secret):
            raise SegredoAusente()
        return client_id, secret


def _valid(value: object) -> bool:
    return isinstance(value, str) and 0 < len(value) <= MAX_SECRET_LENGTH and value == value.strip()


def _json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def build_cofre(env: Mapping[str, str] | None = None) -> Cofre | None:
    config = cofre_config(env)
    return None if config is None else Cofre(config)
