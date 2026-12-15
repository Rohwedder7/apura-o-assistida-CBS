"""Inicialização idempotente do cofre OpenBao (SPEC 06D, ADR 016): `python -m cbs.cofre_init`.

Roda como serviço de uma execução (`cofre-init`, imagem da API, uid 10001) depois do `openbao` saudável:

1. `sys/init` com uma recovery key (o seal static desbloqueia sozinho); a recovery key é gravada primeiro, 0600, na
   pasta do operador. O token root nunca é gravado.
2. Já inicializado e com as credenciais AppRole presentes: nada a fazer.
3. Já inicializado e sem credenciais: falha com COFRE_SEM_APPROLE (o OpenBao 2.7 desliga o generate-root sem
   autenticação; a recuperação é manual e está em docs/CONEXAO-RFB.md).
4. Com o root: KV v2 `cbs-kv`, políticas `cbs-api` (create/update/delete, sem read) e `cbs-rfb-worker` (só read),
   AppRoles com token de 15 min (máx. 1 h), secret_id novo (os anteriores são destruídos), arquivos 0400; por fim o
   root é revogado.

A saída traz só ações e códigos; nunca token, recovery key, role_id ou secret_id.
"""
import asyncio
import os
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import httpx

from cbs.cofre import KV_MOUNT, KV_PREFIX, TIMEOUT, tls_context

POLICIES = {
    "cbs-api": (
        f'path "{KV_MOUNT}/data/{KV_PREFIX}/*" {{\n  capabilities = ["create", "update"]\n}}\n'
        f'path "{KV_MOUNT}/metadata/{KV_PREFIX}/*" {{\n  capabilities = ["delete"]\n}}\n'
    ),
    "cbs-rfb-worker": f'path "{KV_MOUNT}/data/{KV_PREFIX}/*" {{\n  capabilities = ["read"]\n}}\n',
}
ROLES = {"cbs-api": "CBS_COFRE_API_DIR", "cbs-rfb-worker": "CBS_COFRE_WORKER_DIR"}
ROLE_SETTINGS = {
    "token_ttl": "15m", "token_max_ttl": "1h", "token_type": "service", "secret_id_ttl": "0",
    "secret_id_num_uses": 0, "token_num_uses": 0, "bind_secret_id": True,
}
RECOVERY_FILE = "codigo-recuperacao.txt"
WAIT_SECONDS = 90
INIT_TIMEOUT = httpx.Timeout(connect=5.0, read=120.0, write=10.0, pool=5.0)


class InitError(Exception):
    """Falha da inicialização; a mensagem é só um código estável."""


def _write_private(path: Path, value: str, mode: int) -> None:
    """Escrita atômica: arquivo temporário com o modo final, fsync e rename (substitui um 0400 anterior)."""
    temp = path.with_name(f".{path.name}.tmp")
    temp.unlink(missing_ok=True)
    descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(descriptor, value.encode("utf-8"))
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    os.chmod(temp, mode)
    os.replace(temp, path)


class Inicializador:
    def __init__(
        self, env: Mapping[str, str], *, transport: httpx.AsyncBaseTransport | None = None,
        out: Callable[[str], None] = print, sleep: Callable[[float], Any] = asyncio.sleep,
    ):
        self.addr = (env.get("CBS_COFRE_ADDR") or "").rstrip("/")
        self.ca_file = Path(env.get("CBS_COFRE_CA_FILE") or "/run/cbs-cofre/ca/ca.crt")
        self.recovery_dir = Path(env.get("CBS_COFRE_RECOVERY_DIR") or "/run/cbs-cofre/recuperacao")
        self.role_dirs = {role: Path(env.get(variable) or "") for role, variable in ROLES.items()}
        self._transport = transport
        self._out = out
        self._sleep = sleep
        if not self.addr.startswith("https://") or any(not str(path) or str(path) == "." for path in self.role_dirs.values()):
            raise InitError("CONFIGURACAO_INCOMPLETA")

    def _client(self) -> httpx.AsyncClient:
        verify = tls_context(self.ca_file) if self._transport is None else True
        return httpx.AsyncClient(base_url=self.addr, transport=self._transport, verify=verify, timeout=TIMEOUT,
                                 trust_env=False, follow_redirects=False)

    async def _call(self, method: str, path: str, token: str | None = None, body: dict[str, Any] | None = None,
                    expect: tuple[int, ...] = (200, 204), timeout: httpx.Timeout = TIMEOUT,
                    lost: str = "COFRE_INDISPONIVEL") -> Any:
        headers = {"X-Vault-Request": "true"}
        if token is not None:
            headers["X-Vault-Token"] = token
        try:
            async with self._client() as client:
                response = await client.request(method, f"/v1/{path}", json=body, headers=headers, timeout=timeout)
        except httpx.HTTPError:
            raise InitError(lost) from None
        if response.status_code not in expect:
            raise InitError(f"COFRE_HTTP_{response.status_code}")
        if response.status_code == 204 or not response.content:
            return None
        try:
            return response.json()
        except ValueError:
            raise InitError("COFRE_RESPOSTA_INVALIDA") from None

    async def _wait(self, predicate: Callable[[dict[str, Any]], bool], code: str) -> dict[str, Any]:
        for _ in range(WAIT_SECONDS):
            try:
                status = await self._call("GET", "sys/seal-status")
                if isinstance(status, dict) and predicate(status):
                    return status
            except InitError:
                pass
            await self._sleep(1)
        raise InitError(code)

    def _configured(self) -> bool:
        return all((path / "role_id").is_file() and (path / "secret_id").is_file() for path in self.role_dirs.values())

    async def run(self) -> str:
        status = await self._wait(lambda _status: True, "COFRE_INALCANCAVEL")
        root: str
        if not status.get("initialized"):
            self.recovery_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            # A inicialização com raft pode levar vários segundos. Sem resposta, o cofre pode ter sido inicializado sem
            # que a recovery key chegasse aqui: o código próprio orienta recriar o volume (ainda não há segredo nele).
            result = await self._call("PUT", "sys/init", body={"recovery_shares": 1, "recovery_threshold": 1},
                                      timeout=INIT_TIMEOUT, lost="INIT_SEM_RESPOSTA")
            keys = result.get("recovery_keys_base64") if isinstance(result, dict) else None
            token = result.get("root_token") if isinstance(result, dict) else None
            if not isinstance(keys, list) or len(keys) != 1 or not isinstance(token, str):
                raise InitError("INIT_RESPOSTA_INVALIDA")
            # A recovery key vai ao disco antes de qualquer outra etapa: sem ela não há como recuperar o root.
            _write_private(self.recovery_dir / RECOVERY_FILE, keys[0], 0o600)
            self._out("cofre_init action=inicializado")
            root = token
        elif self._configured():
            self._out("cofre_init action=ja_configurado")
            return "ja_configurado"
        else:
            # Inicializado sem as credenciais AppRole (volume perdido ou falha no meio da configuração). O OpenBao 2.7
            # mantém desligado o generate-root sem autenticação; a recuperação é manual (docs/CONEXAO-RFB.md).
            raise InitError("COFRE_SEM_APPROLE")
        try:
            await self._wait(lambda value: value.get("sealed") is False, "COFRE_SELADO")
            await self._configure(root)
        finally:
            await self._call("POST", "auth/token/revoke-self", token=root, expect=(200, 204, 403))
            self._out("cofre_init action=root_revogado")
        return "configurado"

    async def _configure(self, root: str) -> None:
        mounts = await self._call("GET", "sys/mounts", token=root)
        if f"{KV_MOUNT}/" not in (mounts or {}).get("data", mounts or {}):
            await self._call("POST", f"sys/mounts/{KV_MOUNT}", token=root,
                             body={"type": "kv", "options": {"version": "2"}, "description": "CBS credenciais"})
        auths = await self._call("GET", "sys/auth", token=root)
        if "approle/" not in (auths or {}).get("data", auths or {}):
            await self._call("POST", "sys/auth/approle", token=root, body={"type": "approle"})
        for name, policy in POLICIES.items():
            await self._call("PUT", f"sys/policies/acl/{name}", token=root, body={"policy": policy})
        for role, directory in self.role_dirs.items():
            await self._call("POST", f"auth/approle/role/{role}", token=root,
                             body={**ROLE_SETTINGS, "token_policies": [role]})
            role_id = (await self._call("GET", f"auth/approle/role/{role}/role-id", token=root))["data"]["role_id"]
            listed = await self._call("LIST", f"auth/approle/role/{role}/secret-id", token=root, expect=(200, 404))
            for accessor in ((listed or {}).get("data") or {}).get("keys") or []:
                await self._call("POST", f"auth/approle/role/{role}/secret-id-accessor/destroy", token=root,
                                 body={"secret_id_accessor": accessor})
            secret_id = (await self._call("POST", f"auth/approle/role/{role}/secret-id", token=root))["data"]["secret_id"]
            _write_private(directory / "role_id", role_id, 0o400)
            _write_private(directory / "secret_id", secret_id, 0o400)
            self._out(f"cofre_init action=approle role={role}")


def main() -> None:
    try:
        result = asyncio.run(Inicializador(os.environ).run())
    except InitError as error:
        print(f"cofre_init action=falhou code={error}", file=sys.stderr)
        sys.exit(1)
    print(f"cofre_init action=concluido resultado={result}")


if __name__ == "__main__":
    main()
