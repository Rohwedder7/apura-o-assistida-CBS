"""SPEC 06F (ADR 018) · ambiente ativo e endereços da Receita gravados no banco.

O banco guarda só CAMINHOS (API e token por ambiente) e os hosts de download autorizados; nunca URL nem host da API
ou do token. A origem `https://api.receitafederal.gov.br` é constante deste módulo. A validação é a mesma em três
lugares (API na entrada, persistência na escrita e na leitura, CHECK da migration) e o worker revalida a URL montada
antes de cada uso. Mensagens de erro nunca citam o valor recebido.
"""
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit

RFB_API_HOST = "api.receitafederal.gov.br"
RFB_API_ORIGIN = f"https://{RFB_API_HOST}"
AMBIENTES = ("homologacao", "producao")
SIGLA = {"homologacao": "QAS", "producao": "PRD"}
# Mesmos padrões da persistência (rfbConfig.ts) e dos CHECKs da migration 202612150001. Só ASCII; fullmatch.
API_PATH = {
    "homologacao": re.compile(r"/prr-apuracao-cbs/v[1-9][0-9]?"),
    "producao": re.compile(r"/apuracao-cbs/v[1-9][0-9]?"),
}
TOKEN_PATH = re.compile(r"(/[a-z0-9-]{1,32}){0,3}/token")
DEFAULT_PATHS = {"homologacao": ("/prr-apuracao-cbs/v2", "/token"), "producao": ("/apuracao-cbs/v2", "/token")}
DOWNLOAD_HOST = re.compile(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+")
BLOCKED_SUFFIXES = (".invalid", ".local", ".internal", ".localhost")
MAX_HOSTS = 16
# Job e solicitação parados porque o host do arquivo ainda não foi autorizado (worker grava; API mostra; persistência
# acorda na autorização). Constante única: importada por worker.py e rfb_credenciais.py (SPEC 06F-2).
HOST_NOT_CONFIRMED = "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO"
MAX_VERSION = 2_147_483_647  # int4 positivo (RfbConfigVersion.version)
CHANGES = frozenset({"SEED", "AMBIENTE", "ENDERECOS", "HOST_AUTORIZADO", "HOST_REVOGADO"})
FIELDS = frozenset({
    "version", "activeEnvironment", "homologacaoApiPath", "homologacaoTokenPath", "producaoApiPath",
    "producaoTokenPath", "homologacaoDownloadHosts", "producaoDownloadHosts", "change", "actorUserId",
    "subjectEnvironment", "subjectHost", "createdAt",
})


class ConfigInvalida(ValueError):
    """Configuração da Receita fora do contrato. A mensagem nunca cita o valor."""

    def __init__(self, campo: str):
        super().__init__(f"Configuração da Receita inválida: {campo}")
        self.campo = campo


def _ascii(value: Any) -> bool:
    return isinstance(value, str) and value.isascii()


def valid_api_path(environment: Any, value: Any) -> bool:
    pattern = API_PATH.get(environment) if isinstance(environment, str) else None
    return pattern is not None and _ascii(value) and pattern.fullmatch(value) is not None


def valid_token_path(value: Any) -> bool:
    return _ascii(value) and TOKEN_PATH.fullmatch(value) is not None


def valid_download_host(value: Any) -> bool:
    """Hostname DNS minúsculo com ponto, sem IP, porta, curinga ou sufixo reservado/interno."""
    if not _ascii(value) or len(value) > 253 or DOWNLOAD_HOST.fullmatch(value) is None:
        return False
    if value.endswith(BLOCKED_SUFFIXES) or value == RFB_API_HOST:
        return False
    # Só dígitos e pontos = endereço IPv4 (o padrão DNS também casaria).
    return not all(part.isdigit() for part in value.split("."))


def _checked_url(path: str, campo: str) -> str:
    """Monta a URL com a origem constante e confere o resultado (defesa além da regex)."""
    url = RFB_API_ORIGIN + path
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.netloc != RFB_API_HOST or parts.hostname != RFB_API_HOST
            or parts.port is not None or parts.username is not None or parts.password is not None
            or parts.path != path or parts.query or parts.fragment or "\\" in url or "%" in url):
        raise ConfigInvalida(campo)
    return url


def api_base_url(environment: str, path: Any) -> str:
    if not valid_api_path(environment, path):
        raise ConfigInvalida("caminhoApi")
    return _checked_url(path, "caminhoApi")


def token_url(path: Any) -> str:
    if not valid_token_path(path):
        raise ConfigInvalida("caminhoToken")
    return _checked_url(path, "caminhoToken")


@dataclass(frozen=True)
class AmbienteConfig:
    api_path: str
    token_path: str
    download_hosts: frozenset[str]

    @property
    def api_url(self) -> str:
        return RFB_API_ORIGIN + self.api_path

    @property
    def token_url(self) -> str:
        return RFB_API_ORIGIN + self.token_path


@dataclass(frozen=True)
class RfbConfig:
    version: int
    active_environment: str
    ambientes: Mapping[str, AmbienteConfig]
    change: str
    actor_user_id: str | None
    subject_environment: str | None
    subject_host: str | None
    created_at: datetime | None


def _hosts(value: Any, campo: str) -> frozenset[str]:
    if not isinstance(value, list) or len(value) > MAX_HOSTS:
        raise ConfigInvalida(campo)
    if not all(valid_download_host(item) for item in value) or len(set(value)) != len(value):
        raise ConfigInvalida(campo)
    return frozenset(value)


def parse_config(data: Any) -> RfbConfig:
    """Snapshot da persistência (uma linha de RfbConfigVersion). Qualquer campo fora do contrato = ConfigInvalida."""
    if not isinstance(data, dict) or set(data) - FIELDS or not {"version", "activeEnvironment"} <= set(data):
        raise ConfigInvalida("snapshot")
    version = data.get("version")
    if type(version) is not int or not 1 <= version <= MAX_VERSION:
        raise ConfigInvalida("version")
    active = data.get("activeEnvironment")
    if active not in AMBIENTES:
        raise ConfigInvalida("activeEnvironment")
    ambientes: dict[str, AmbienteConfig] = {}
    for environment in AMBIENTES:
        api = data.get(f"{environment}ApiPath")
        token = data.get(f"{environment}TokenPath")
        if not valid_api_path(environment, api):
            raise ConfigInvalida(f"{environment}ApiPath")
        if not valid_token_path(token):
            raise ConfigInvalida(f"{environment}TokenPath")
        # Revalida a montagem também (mesma função usada pelo worker antes de cada chamada).
        api_base_url(environment, api)
        token_url(token)
        ambientes[environment] = AmbienteConfig(api, token, _hosts(data.get(f"{environment}DownloadHosts"),
                                                                   f"{environment}DownloadHosts"))
    change = data.get("change")
    if change not in CHANGES:
        raise ConfigInvalida("change")
    actor = data.get("actorUserId")
    if actor is not None and not isinstance(actor, str):
        raise ConfigInvalida("actorUserId")
    subject_env = data.get("subjectEnvironment")
    if subject_env is not None and subject_env not in AMBIENTES:
        raise ConfigInvalida("subjectEnvironment")
    subject_host = data.get("subjectHost")
    if subject_host is not None and not valid_download_host(subject_host):
        raise ConfigInvalida("subjectHost")
    created_raw = data.get("createdAt")
    created = None
    if created_raw is not None:
        if not isinstance(created_raw, str):
            raise ConfigInvalida("createdAt")
        try:
            # Python ≥ 3.11 aceita o sufixo Z.
            created = datetime.fromisoformat(created_raw)
        except ValueError as error:
            raise ConfigInvalida("createdAt") from error
    return RfbConfig(version, active, ambientes, change, actor, subject_env, subject_host, created)
