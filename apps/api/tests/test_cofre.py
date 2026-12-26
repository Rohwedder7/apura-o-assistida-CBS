"""SPEC 06D · cliente do cofre e inicialização, contra um OpenBao falso em memória (httpx.MockTransport).

A matriz real de política (200/403) é verificada contra o OpenBao 2.7.3 no smoke (harness/smoke_cofre.py). Aqui ficam
os contratos do cliente: caminhos, cabeçalhos, mapeamento de erros, cache do token e ausência de segredo em logs.
"""
import asyncio
import json
import logging
import re
import stat

import httpx
import pytest

from cbs.cofre import (
    Cofre,
    CofreConfig,
    CofreIndisponivel,
    CofreNaoConfigurado,
    CofreNegado,
    CofreSelado,
    SegredoAusente,
    cofre_config,
    secret_path,
)
from cbs.cofre_init import POLICIES, RECOVERY_FILE, Inicializador, InitError

REF = "rfb-" + "a" * 32
SECRET = "segredo-sintetico-canario-cofre"


class FakeBao:
    """Políticas como no cofre real: role api sem read, role worker só read."""

    def __init__(self):
        self.initialized = False
        self.sealed = False
        self.kv: dict[str, dict] = {}
        self.requests: list[httpx.Request] = []
        self.logins = 0
        self.revoked: list[str] = []
        self.init_timeout = False
        self.down = False
        self.mounts = {"sys/": {}}
        self.auths = {"token/": {}}
        self.secret_ids: dict[str, list[str]] = {}

    def transport(self):
        return httpx.MockTransport(self.handle)

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.down:
            raise httpx.ConnectError("parado", request=request)
        path = request.url.path.removeprefix("/v1/")
        body = json.loads(request.content) if request.content else {}
        if path == "sys/seal-status":
            return httpx.Response(200, json={"initialized": self.initialized, "sealed": self.sealed})
        if self.sealed:
            return httpx.Response(503, json={"errors": ["Vault is sealed"]})
        if path == "sys/init":
            if self.init_timeout:
                self.initialized = True
                raise httpx.ReadTimeout("lento", request=request)
            self.initialized = True
            return httpx.Response(200, json={"recovery_keys_base64": ["cmVjdXBlcmFjYW8="], "root_token": "root-sint"})
        if path == "auth/approle/login":
            self.logins += 1
            role = {"role-api": "api", "role-worker": "worker"}.get(body.get("role_id"))
            if role is None:
                return httpx.Response(400, json={"errors": ["invalid role"]})
            return httpx.Response(200, json={"auth": {"client_token": f"tok-{role}", "lease_duration": 900}})
        token = request.headers.get("x-vault-token")
        if path.startswith("cbs-kv/"):
            return self.kv_op(request.method, path, body, token)
        if token != "root-sint":
            return httpx.Response(403)
        return self.admin(request.method, path, body)

    def kv_op(self, method, path, body, token):
        ref = path.rsplit("/", 1)[-1]
        if path.startswith("cbs-kv/data/") and method == "POST" and token == "tok-api":
            self.kv[ref] = body["data"]
            return httpx.Response(200, json={"data": {"version": 1}})
        if path.startswith("cbs-kv/data/") and method == "GET" and token == "tok-worker":
            if ref not in self.kv:
                return httpx.Response(404, json={"errors": []})
            return httpx.Response(200, json={"data": {"data": self.kv[ref]}})
        if path.startswith("cbs-kv/metadata/") and method == "DELETE" and token == "tok-api":
            self.kv.pop(ref, None)
            return httpx.Response(204)
        return httpx.Response(403, json={"errors": ["permission denied"]})

    def admin(self, method, path, body):
        if path == "sys/mounts" and method == "GET":
            return httpx.Response(200, json={"data": self.mounts})
        if path.startswith("sys/mounts/"):
            self.mounts[path.removeprefix("sys/mounts/") + "/"] = body
            return httpx.Response(204)
        if path == "sys/auth" and method == "GET":
            return httpx.Response(200, json={"data": self.auths})
        if path.startswith("sys/auth/"):
            self.auths[path.removeprefix("sys/auth/") + "/"] = body
            return httpx.Response(204)
        if path.startswith("sys/policies/acl/") or (path.startswith("auth/approle/role/") and path.count("/") == 3):
            return httpx.Response(204)
        if path.endswith("/role-id"):
            return httpx.Response(200, json={"data": {"role_id": "role-" + path.split("/")[3].removeprefix("cbs-")
                                                      .replace("rfb-", "")}})
        if path.endswith("/secret-id") and method == "LIST":
            keys = self.secret_ids.get(path, [])
            return httpx.Response(200, json={"data": {"keys": keys}}) if keys else httpx.Response(404)
        if path.endswith("/secret-id-accessor/destroy"):
            return httpx.Response(204)
        if path.endswith("/secret-id"):
            self.secret_ids.setdefault(path, []).append("acc")
            return httpx.Response(200, json={"data": {"secret_id": "sid-sintetico"}})
        if path == "auth/token/revoke-self":
            self.revoked.append("root")
            return httpx.Response(204)
        return httpx.Response(404)


def approle(tmp_path, role):
    directory = tmp_path / role
    directory.mkdir()
    (directory / "role_id").write_text(f"role-{role}")
    (directory / "secret_id").write_text("sid-sintetico")
    return directory


def client(bao, tmp_path, role="api"):
    return Cofre(CofreConfig("https://openbao:8200", tmp_path / "ca.crt", approle(tmp_path, role)),
                 transport=bao.transport())


def run(coroutine):
    return asyncio.run(coroutine)


def test_api_writes_and_destroys_but_cannot_read_and_worker_only_reads(tmp_path):
    bao = FakeBao()
    bao.initialized = True
    api, worker = client(bao, tmp_path, "api"), client(bao, tmp_path, "worker")
    run(api.gravar(REF, "cliente-sint", SECRET))
    with pytest.raises(CofreNegado):
        run(api.ler(REF))
    assert run(worker.ler(REF)) == ("cliente-sint", SECRET)
    with pytest.raises(CofreNegado):
        run(worker.gravar(REF, "x", "y"))
    run(api.destruir(REF))
    with pytest.raises(SegredoAusente):
        run(worker.ler(REF))
    write = next(r for r in bao.requests if r.method == "POST" and "cbs-kv" in r.url.path)
    assert write.url.path == f"/v1/cbs-kv/data/rfb/producao/{REF}"
    assert write.headers["x-vault-request"] == "true"


def test_token_is_cached_and_relogin_happens_once_on_403(tmp_path):
    bao = FakeBao()
    bao.initialized = True
    api = client(bao, tmp_path)
    run(api.gravar(REF, "a", "b"))
    run(api.gravar(REF, "a", "b"))
    assert bao.logins == 1
    with pytest.raises(CofreNegado):
        run(api.ler(REF))
    assert bao.logins == 2, "403 tenta um novo login (token vencido) e só então desiste"


@pytest.mark.parametrize("situation, expected", [
    ("ok", "OK"), ("sealed", "SELADO"), ("down", "INDISPONIVEL"), ("uninit", "NAO_CONFIGURADO"),
    ("no_files", "NAO_CONFIGURADO"),
])
def test_situacao(tmp_path, situation, expected):
    bao = FakeBao()
    bao.initialized = situation != "uninit"
    bao.sealed = situation == "sealed"
    bao.down = situation == "down"
    cofre = client(bao, tmp_path)
    if situation == "no_files":
        (tmp_path / "api" / "secret_id").unlink()
    assert run(cofre.situacao()) == expected


def test_sealed_or_down_raise_unavailable_without_leaking(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    bao = FakeBao()
    bao.initialized = True
    bao.sealed = True
    with pytest.raises(CofreSelado) as sealed:
        run(client(bao, tmp_path).gravar(REF, "cliente-sint", SECRET))
    bao.sealed, bao.down = False, True
    with pytest.raises(CofreIndisponivel) as down:
        run(Cofre(CofreConfig("https://openbao:8200", tmp_path / "ca.crt", tmp_path / "api"),
                  transport=bao.transport()).gravar(REF, "cliente-sint", SECRET))
    for error in (sealed.value, down.value):
        assert SECRET not in repr(error) and error.__cause__ is None
    assert SECRET not in caplog.text


def test_config_and_reference_format(tmp_path):
    assert cofre_config({}) is None
    for addr in ("http://openbao:8200", "https://u:p@openbao:8200", "https://openbao:8200/v1"):
        with pytest.raises(CofreNaoConfigurado):
            cofre_config({"CBS_COFRE_ADDR": addr})
    assert cofre_config({"CBS_COFRE_ADDR": "https://openbao:8200"}).addr == "https://openbao:8200"
    for ref in ("cred-sintetica-01", "rfb-" + "A" * 32, "rfb-../x"):
        with pytest.raises(ValueError):
            secret_path(ref)


def init_env(tmp_path):
    for name in ("rec", "api", "wk"):
        (tmp_path / name).mkdir(exist_ok=True)
    return {"CBS_COFRE_ADDR": "https://openbao:8200", "CBS_COFRE_RECOVERY_DIR": str(tmp_path / "rec"),
            "CBS_COFRE_API_DIR": str(tmp_path / "api"), "CBS_COFRE_WORKER_DIR": str(tmp_path / "wk")}


async def no_sleep(_seconds):
    return None


def test_init_writes_recovery_first_then_approles_0400_and_revokes_root(tmp_path, capsys):
    bao = FakeBao()
    init = Inicializador(init_env(tmp_path), transport=bao.transport(), sleep=no_sleep)
    assert run(init.run()) == "configurado"
    recovery = tmp_path / "rec" / RECOVERY_FILE
    assert stat.S_IMODE(recovery.stat().st_mode) == 0o600
    for role in ("api", "wk"):
        for name in ("role_id", "secret_id"):
            assert stat.S_IMODE((tmp_path / role / name).stat().st_mode) == 0o400
    assert bao.revoked == ["root"]
    assert "kv" in json.dumps(bao.mounts["cbs-kv/"]) and "approle/" in bao.auths
    printed = capsys.readouterr().out
    assert "root-sint" not in printed and "sid-sintetico" not in printed and "cmVjdXBlcmFjYW8=" not in printed
    assert run(Inicializador(init_env(tmp_path), transport=bao.transport(), sleep=no_sleep).run()) == "ja_configurado"


def test_vault_policies_give_api_no_read_and_worker_only_read(tmp_path):
    """Lê a política real enviada ao cofre (o FakeBao decide a negação por conta própria e não a interpreta)."""
    granted = {
        role: {path: set(re.findall(r'"([^"]+)"', capabilities))
               for path, capabilities in re.findall(r'path "([^"]+)" \{\s*capabilities = \[([^\]]*)\]\s*\}', policy)}
        for role, policy in POLICIES.items()
    }
    assert granted == {
        "cbs-api": {"cbs-kv/data/rfb/producao/*": {"create", "update"}, "cbs-kv/metadata/rfb/producao/*": {"delete"}},
        "cbs-rfb-worker": {"cbs-kv/data/rfb/producao/*": {"read"}},
    }
    assert all(policy.count("path ") == len(granted[role]) for role, policy in POLICIES.items()), "regra não interpretada"
    bao = FakeBao()
    run(Inicializador(init_env(tmp_path), transport=bao.transport(), sleep=no_sleep).run())
    sent = {r.url.path.removeprefix("/v1/"): json.loads(r.content) for r in bao.requests if r.content}
    for role, policy in POLICIES.items():
        assert sent[f"sys/policies/acl/{role}"] == {"policy": policy}
        assert sent[f"auth/approle/role/{role}"]["token_policies"] == [role]


def test_init_without_approles_on_initialized_vault_fails_closed(tmp_path):
    bao = FakeBao()
    bao.initialized = True
    with pytest.raises(InitError, match="COFRE_SEM_APPROLE"):
        run(Inicializador(init_env(tmp_path), transport=bao.transport(), sleep=no_sleep).run())


def test_init_timeout_has_its_own_code(tmp_path):
    bao = FakeBao()
    bao.init_timeout = True
    with pytest.raises(InitError, match="INIT_SEM_RESPOSTA"):
        run(Inicializador(init_env(tmp_path), transport=bao.transport(), sleep=no_sleep).run())
