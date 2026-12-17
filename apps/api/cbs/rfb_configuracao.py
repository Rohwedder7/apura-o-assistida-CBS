"""SPEC 06F (ADR 018) · ambiente, endereços e hosts de download da Receita configurados dentro do sistema.

Só ADMIN (403 caso contrário) e, nas escritas, só a mesma origem (middleware `same_origin_only`). A configuração vive
em `RfbConfigVersion` (append-only) na persistência; aqui a API valida, confere confirmações e pede a versão nova.
Toda escrita devolve a configuração completa (como o GET) e `alterada`; sem mudança real = 200 `alterada: false` e
nenhuma versão nova. Versão base diferente da vigente = 409 CONFIG_DESATUALIZADA; persistência fora ou linha inválida
= 503 CONFIG_INDISPONIVEL. Jobs pendentes continuam no ambiente (e nos caminhos) em que nasceram.

- `GET /api/v1/rfb/configuracao`: versão vigente, ambiente ativo, caminhos/URLs/hosts e o padrão de cada ambiente,
  hosts observados (`hostsObservados`) e jobs pendentes por ambiente (`pendentes`; nulo se não lidos agora).
- `PUT …/ambiente` `{versaoBase, ambiente, confirmacao}`: a confirmação é a sigla do destino (QAS ou PRD).
- `PUT …/enderecos/{ambiente}` `{versaoBase, caminhoApi, caminhoToken}`: só caminhos; fora do padrão = 422
  CAMINHO_INVALIDO sem chamar a persistência. A origem `https://api.receitafederal.gov.br` é constante.
- `POST …/hosts/{ambiente}` `{versaoBase, host}`: só host já observado naquele ambiente (422 HOST_NAO_OBSERVADO), até
  16 (409 LIMITE_HOSTS). A persistência acorda, na mesma transação, os jobs daquele ambiente que esperam o host.
- `DELETE …/hosts/{ambiente}/{host}` `{versaoBase, host}`: o corpo confirma o host do caminho (422
  CONFIRMACAO_DIVERGENTE se diferente).
- `GET …/historico?antes=&limite=`: versões decrescentes com o autor; `proximo` é o cursor da página seguinte.
"""
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr

from cbs.auth import AdminUser
from cbs.envelope import error_response
from cbs.observability import log_event
from cbs.persistence import Conflict, Persistence, PersistenceError, Rejected, get_persistence
from cbs.rfb_config import (
    AMBIENTES,
    CHANGES,
    DEFAULT_PATHS,
    MAX_VERSION,
    SIGLA,
    ConfigInvalida,
    RfbConfig,
    parse_config,
    valid_api_path,
    valid_download_host,
    valid_token_path,
)

# Padrão de "SyncRequest"."downloadHost" (admite IP observado, que aparece mas nunca é autorizável).
from cbs.syncs import DOWNLOAD_HOST as OBSERVED_HOST

logger = logging.getLogger("cbs.rfb_configuracao")
router = APIRouter(prefix="/api/v1/rfb/configuracao")
Store = Annotated[Persistence, Depends(get_persistence)]
RealEnvironment = Literal["homologacao", "producao"]
Versao = Annotated[StrictInt, Field(ge=1, le=MAX_VERSION)]
# Conflitos da persistência que viram código público (o resto = 503 CONFIG_INDISPONIVEL, com log só do código).
CONFLICTS = {"CONFIG_DESATUALIZADA": "CONFIG_DESATUALIZADA", "HOST_LIMIT": "LIMITE_HOSTS"}
REJECTIONS = {"PATH_INVALID": "CAMINHO_INVALIDO", "HOST_NOT_OBSERVED": "HOST_NAO_OBSERVADO"}
MAX_WAITING = 1_000_000


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class AmbienteIn(_In):
    versaoBase: Versao
    ambiente: RealEnvironment
    confirmacao: Literal["QAS", "PRD"]


class EnderecosIn(_In):
    versaoBase: Versao
    # Teto generoso só contra corpo gigante; o conteúdo é conferido pelas regex (422 CAMINHO_INVALIDO, sem eco).
    caminhoApi: StrictStr = Field(max_length=512)
    caminhoToken: StrictStr = Field(max_length=512)


class HostIn(_In):
    versaoBase: Versao
    host: StrictStr = Field(max_length=512)


class CaminhosOut(BaseModel):
    caminhoApi: str
    caminhoToken: str


class HostObservadoOut(BaseModel):
    host: str
    autorizado: bool
    autorizavel: bool
    aguardando: int


class EnderecosOut(BaseModel):
    sigla: Literal["QAS", "PRD"]
    caminhoApi: str
    caminhoToken: str
    urlApi: str
    urlToken: str
    hostsDownload: list[str]
    padrao: CaminhosOut
    # Nulo = não foi possível ler agora (a configuração em si foi lida).
    hostsObservados: list[HostObservadoOut] | None


class PendentesOut(BaseModel):
    homologacao: int
    producao: int


class ConfiguracaoOut(BaseModel):
    versao: int
    ambiente: RealEnvironment
    sigla: Literal["QAS", "PRD"]
    alteradaEm: datetime | None
    ambientes: dict[RealEnvironment, EnderecosOut]
    pendentes: PendentesOut | None


class TrocaOut(ConfiguracaoOut):
    alterada: bool


class HistoricoItemOut(BaseModel):
    versao: int
    alteradaEm: datetime
    alteracao: Literal["SEED", "AMBIENTE", "ENDERECOS", "HOST_AUTORIZADO", "HOST_REVOGADO"]
    ambiente: RealEnvironment
    sujeitoAmbiente: RealEnvironment | None
    sujeitoHost: str | None
    autor: str | None


class HistoricoOut(BaseModel):
    itens: list[HistoricoItemOut]
    proximo: int | None


def _count(value: Any) -> int | None:
    return value if type(value) is int and 0 <= value <= MAX_WAITING else None


async def _observed(store: Persistence, environment: str, config: RfbConfig) -> list[HostObservadoOut] | None:
    """Revalida tudo o que vem da persistência: host fora do padrão DNS some; autorizável exige a mesma regra da
    escrita (sem IP, sufixo interno ou o host da API) e autorizado é sempre o da configuração lida."""
    try:
        rows = await store.rfb_config_observed_hosts(environment)
    except (PersistenceError, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action="observados_indisponivel")
        return None
    authorized = config.ambientes[environment].download_hosts
    out: dict[str, HostObservadoOut] = {}
    for row in rows:
        host = row.get("host")
        waiting = _count(row.get("waiting"))
        if not isinstance(host, str) or waiting is None or len(host) > 253:
            continue
        if OBSERVED_HOST.fullmatch(host) is None:
            continue
        out[host] = HostObservadoOut(host=host, autorizado=host in authorized,
                                     autorizavel=row.get("authorizable") is True and valid_download_host(host),
                                     aguardando=waiting)
    for host in authorized:
        out.setdefault(host, HostObservadoOut(host=host, autorizado=True, autorizavel=True, aguardando=0))
    return [out[host] for host in sorted(out)]


async def _pending(store: Persistence) -> PendentesOut | None:
    try:
        data = await store.rfb_config_pending()
    except (PersistenceError, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action="pendentes_indisponivel")
        return None
    counts = {environment: _count(data.get(environment)) for environment in AMBIENTES}
    if any(value is None for value in counts.values()):
        return None
    return PendentesOut(homologacao=counts["homologacao"], producao=counts["producao"])


async def _out(store: Persistence, config: RfbConfig) -> dict[str, Any]:
    ambientes = {}
    for environment in AMBIENTES:
        item = config.ambientes[environment]
        api_default, token_default = DEFAULT_PATHS[environment]
        ambientes[environment] = EnderecosOut(
            sigla=SIGLA[environment], caminhoApi=item.api_path, caminhoToken=item.token_path, urlApi=item.api_url,
            urlToken=item.token_url, hostsDownload=sorted(item.download_hosts),
            padrao=CaminhosOut(caminhoApi=api_default, caminhoToken=token_default),
            hostsObservados=await _observed(store, environment, config),
        )
    return {"versao": config.version, "ambiente": config.active_environment,
            "sigla": SIGLA[config.active_environment], "alteradaEm": config.created_at, "ambientes": ambientes,
            "pendentes": await _pending(store)}


async def _write(request: Request, store: Persistence, base: int, action: str,
                 call: Callable[[], Awaitable[dict[str, Any]]]) -> TrocaOut | JSONResponse:
    """Escrita comum: traduz os códigos da persistência e devolve a configuração completa + `alterada`."""
    try:
        config = parse_config(await call())
    except Conflict as error:
        if error.code in CONFLICTS:
            return error_response(request, 409, CONFLICTS[error.code])
        log_event(logger, logging.WARNING, "rfb_config", action=f"{action}_recusada", code=error.code)
        return error_response(request, 503, "CONFIG_INDISPONIVEL")
    except Rejected as error:
        if error.code in REJECTIONS:
            return error_response(request, 422, REJECTIONS[error.code])
        log_event(logger, logging.WARNING, "rfb_config", action=f"{action}_recusada", code="REJECTED")
        return error_response(request, 503, "CONFIG_INDISPONIVEL")
    except (PersistenceError, ConfigInvalida, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action=f"{action}_indisponivel")
        return error_response(request, 503, "CONFIG_INDISPONIVEL")
    alterada = config.version > base
    if alterada:
        log_event(logger, logging.INFO, "rfb_config", action=action, versao=config.version, change=config.change)
    return TrocaOut(**await _out(store, config), alterada=alterada)


@router.get("", response_model=ConfiguracaoOut)
async def ler_configuracao(request: Request, _admin: AdminUser, store: Store):
    try:
        config = parse_config(await store.rfb_config_current())
    except (PersistenceError, ConfigInvalida, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action="leitura_indisponivel")
        return error_response(request, 503, "CONFIG_INDISPONIVEL")
    return ConfiguracaoOut(**await _out(store, config))


@router.put("/ambiente", response_model=TrocaOut)
async def trocar_ambiente(request: Request, body: AmbienteIn, admin: AdminUser, store: Store
                          ) -> TrocaOut | JSONResponse:
    if body.confirmacao != SIGLA[body.ambiente]:
        return error_response(request, 422, "CONFIRMACAO_DIVERGENTE")
    return await _write(request, store, body.versaoBase, "ambiente_trocado",
                        lambda: store.rfb_config_set_environment(body.versaoBase, body.ambiente, admin.id))


@router.put("/enderecos/{ambiente}", response_model=TrocaOut)
async def editar_enderecos(request: Request, ambiente: RealEnvironment, body: EnderecosIn, admin: AdminUser,
                           store: Store) -> TrocaOut | JSONResponse:
    # Primeira das quatro camadas: nada fora do padrão chega à persistência (nem ao log).
    if not valid_api_path(ambiente, body.caminhoApi) or not valid_token_path(body.caminhoToken):
        return error_response(request, 422, "CAMINHO_INVALIDO")
    return await _write(request, store, body.versaoBase, "enderecos_alterados", lambda: store.rfb_config_set_paths(
        body.versaoBase, ambiente, body.caminhoApi, body.caminhoToken, admin.id))


@router.post("/hosts/{ambiente}", response_model=TrocaOut)
async def autorizar_host(request: Request, ambiente: RealEnvironment, body: HostIn, admin: AdminUser, store: Store
                         ) -> TrocaOut | JSONResponse:
    if not valid_download_host(body.host):
        return error_response(request, 422, "HOST_NAO_OBSERVADO")
    return await _write(request, store, body.versaoBase, "host_autorizado", lambda: store.rfb_config_authorize_host(
        body.versaoBase, ambiente, body.host, admin.id))


@router.delete("/hosts/{ambiente}/{host}", response_model=TrocaOut)
async def revogar_host(request: Request, ambiente: RealEnvironment, host: str, body: HostIn, admin: AdminUser,
                       store: Store) -> TrocaOut | JSONResponse:
    if body.host != host:
        return error_response(request, 422, "CONFIRMACAO_DIVERGENTE")
    return await _write(request, store, body.versaoBase, "host_revogado", lambda: store.rfb_config_revoke_host(
        body.versaoBase, ambiente, body.host, admin.id))


def _history_item(row: Any) -> HistoricoItemOut | None:
    """Revalida cada item; fora do contrato é omitido (nunca ecoado)."""
    if not isinstance(row, dict):
        return None
    version, change = row.get("version"), row.get("change")
    active, subject = row.get("activeEnvironment"), row.get("subjectEnvironment")
    host, author, created = row.get("subjectHost"), row.get("actorName"), row.get("createdAt")
    if type(version) is not int or not 1 <= version <= MAX_VERSION or change not in CHANGES:
        return None
    if active not in AMBIENTES or (subject is not None and subject not in AMBIENTES):
        return None
    if host is not None and not valid_download_host(host):
        return None
    if author is not None and (not isinstance(author, str) or len(author) > 200):
        return None
    try:
        when = datetime.fromisoformat(created) if isinstance(created, str) else None
    except ValueError:
        when = None
    if when is None:
        return None
    return HistoricoItemOut(versao=version, alteradaEm=when, alteracao=change, ambiente=active,
                            sujeitoAmbiente=subject, sujeitoHost=host, autor=author)


@router.get("/historico", response_model=HistoricoOut)
async def historico(
    request: Request, _admin: AdminUser, store: Store,
    antes: Annotated[int | None, Query(ge=1, le=MAX_VERSION)] = None,
    limite: Annotated[int, Query(ge=1, le=50)] = 20,
):
    try:
        data = await store.rfb_config_history(antes, limite)
    except (PersistenceError, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action="historico_indisponivel")
        return error_response(request, 503, "CONFIG_INDISPONIVEL")
    rows = data.get("items")
    if not isinstance(rows, list):
        return error_response(request, 503, "CONFIG_INDISPONIVEL")
    itens = [item for item in (_history_item(row) for row in rows) if item is not None]
    proximo = data.get("next")
    proximo = proximo if type(proximo) is int and 1 <= proximo <= MAX_VERSION else None
    return HistoricoOut(itens=itens, proximo=proximo)
