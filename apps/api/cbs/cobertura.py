"""Consulta pública de cobertura (SPEC 02C, ADR 008): GET /api/v1/cobertura.

Somente leitura: lê a evidência de cobertura da persistência no corte pedido (padrão: agora, pelo relógio do banco) e
classifica RFB, SAP (lotes promovidos na 03B) e combinado com o classificador puro de cbs.coverage. Nunca contacta a
Receita, nunca cria sincronização ou job. Mesma sessão e envelope de erro de /api/v1/; nenhum valor recebido é ecoado.
"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, ValidationError

from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.coverage import Bloqueio, CoberturaLado, CoberturaRfb, CoberturaSap, CoverageEvidence, assess, iso_z
from cbs.envelope import correlation_of, error_response
from cbs.persistence import Conflict, NotFound, Persistence, get_persistence
from cbs.rfb_feeds import ALL_METRICS, FEED_OF_METRIC, PA_PATTERN
from cbs.sincronizacoes import SUPPORTED_ENVIRONMENT, ValidationFailure

router = APIRouter(prefix="/api/v1/cobertura")
Store = Annotated[Persistence, Depends(get_persistence)]
Metrica = Literal[ALL_METRICS]  # type: ignore[valid-type]


class Escopo(BaseModel):
    model_config = ConfigDict(frozen=True)

    environment: str
    baseCnpj: str
    feed: str
    pa: str
    metrica: str


class CoberturaOut(BaseModel):
    model_config = ConfigDict(frozen=True)

    escopo: Escopo
    corte: str
    rfb: CoberturaRfb
    sap: CoberturaSap
    combinado: CoberturaLado
    bloqueio: Bloqueio
    correlationId: str


@router.get("", response_model=CoberturaOut)
async def consultar(
    request: Request, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()],
    base_cnpj: Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")],
    pa: Annotated[str, Query(pattern=PA_PATTERN)],
    metrica: Annotated[Metrica, Query()],
    corte: Annotated[AwareDatetime | None, Query()] = None,
):
    if environment != SUPPORTED_ENVIRONMENT:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")
    correlation = correlation_of(request)
    try:
        raw = await store.coverage_evidence(environment, base_cnpj, pa, metrica, corte)
    except NotFound:
        return error_response(request, 404, "ESCOPO_SEM_SINCRONIZACAO")
    except Conflict as error:
        if error.code == "CUTOFF_IN_FUTURE":
            return error_response(request, 422, "CORTE_FUTURO")
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    try:
        evidence = CoverageEvidence.model_validate(raw)
    except ValidationError:
        # Evidência malformada nunca vira classificação: falha fechada.
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    if (evidence.environment, evidence.baseCnpj, evidence.pa, evidence.metric) != (environment, base_cnpj, pa, metrica):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    report = assess(evidence)
    return CoberturaOut(
        escopo=Escopo(environment=environment, baseCnpj=base_cnpj, feed=FEED_OF_METRIC[metrica], pa=pa,
                      metrica=metrica),
        corte=iso_z(evidence.cutoff), rfb=report.rfb, sap=report.sap, combinado=report.combinado,
        bloqueio=report.bloqueio, correlationId=correlation,
    )
