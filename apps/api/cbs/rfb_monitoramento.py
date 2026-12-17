"""SPEC 06F-4 · `GET /api/v1/rfb/monitoramento`: retrato agregado da integração com a Receita (só ADMIN; OPERADOR 403).

Somente leitura: os números vêm de `GET /internal/v1/rfb-monitoring` (uma transação RepeatableRead na persistência,
sem lock nem evento) e a versão ativa de `rfb_credenciais.active_config`. Nada é enviado à Receita.

- Corpo da persistência revalidado por inteiro (extra = proibido): fora do contrato ou persistência fora =
  503 SERVICE_UNAVAILABLE. Nunca se inventam zeros.
- Configuração ilegível (e só ela) = `versaoAtiva: null`; os números continuam.
- Nunca sai credentialRef, raiz, CNPJ, empresaId, jobId, atorId, ticket ou host: o modelo não tem esses campos.
"""
import logging
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, StrictStr, ValidationError

from cbs.auth import AdminUser
from cbs.envelope import error_response
from cbs.observability import CORRELATION, log_event
from cbs.persistence import Persistence, PersistenceError, get_persistence
from cbs.rfb_config import SIGLA
from cbs.rfb_credenciais import active_config

logger = logging.getLogger("cbs.rfb_monitoramento")
router = APIRouter(prefix="/api/v1/rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
MAX_INT = 2_147_483_647

Contagem = Annotated[StrictInt, Field(ge=0, le=MAX_INT)]
Limite = Annotated[StrictInt, Field(ge=1, le=MAX_INT)]
TipoOcorrencia = Literal["TOKEN_DESFECHO", "TESTE_CONCLUIDO", "CONSULTA_INGERIDA", "CONSULTA_ESTADO", "JOB_FALHOU"]


class _Fechado(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Jobs(_Fechado):
    naFila: Contagem
    emExecucao: Contagem
    concluidos24h: Contagem
    falhas24h: Contagem


class Aberturas(_Fechado):
    limiteDiario: Limite
    usadasHoje: Contagem
    cotasBloqueadas: Contagem
    proximaLiberacaoEm: AwareDatetime | None


class Ocorrencia(_Fechado):
    ocorridoEm: AwareDatetime
    tipo: TipoOcorrencia
    codigo: Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,64}$")]
    correlationId: Annotated[StrictStr, Field(pattern=CORRELATION.pattern)]


class Ambiente(_Fechado):
    jobs: Jobs
    aberturas: Aberturas
    ultimoSucesso: Ocorrencia | None
    ultimaFalha: Ocorrencia | None


class Ambientes(_Fechado):
    homologacao: Ambiente
    producao: Ambiente


class Tokens(_Fechado):
    limitePorHora: Limite
    reservasUltimaHora: Contagem
    credenciaisNoLimite: Contagem
    proximaLiberacaoEm: AwareDatetime | None


class Agregados(_Fechado):
    """Exatamente o corpo da persistência."""

    geradoEm: AwareDatetime
    ambientes: Ambientes
    tokens: Tokens


class VersaoAtiva(_Fechado):
    versao: Limite
    ambiente: Literal["homologacao", "producao"]
    sigla: Literal["QAS", "PRD"]


class MonitoramentoOut(Agregados):
    versaoAtiva: VersaoAtiva | None


def _agregados(data: Any) -> Agregados | None:
    if not isinstance(data, dict):
        return None
    try:
        return Agregados.model_validate(data)
    except ValidationError:
        return None


@router.get("/monitoramento", response_model=MonitoramentoOut)
async def monitoramento(request: Request, _admin: AdminUser, store: Store) -> MonitoramentoOut | JSONResponse:
    try:
        agregados = _agregados(await store.rfb_monitoring())
    except (PersistenceError, ValueError):
        agregados = None
    if agregados is None:
        log_event(logger, logging.WARNING, "rfb_monitoramento", action="leitura_indisponivel")
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    config = await active_config(store)
    versao = None if config is None else VersaoAtiva.model_validate({
        "versao": config.version, "ambiente": config.active_environment, "sigla": SIGLA[config.active_environment],
    })
    return MonitoramentoOut(**agregados.model_dump(), versaoAtiva=versao)
