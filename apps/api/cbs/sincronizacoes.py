"""Caso de uso público da sincronização com a Receita (SPEC 02A): /api/v1/sincronizacoes.

POST registra a solicitação (SyncRequest + Job) e devolve 202 com o jobId; a abertura na Receita é feita pelo worker.
GET lê só o estado local (nunca abre consulta). Sessão e defesa de origem são as mesmas do restante da API. A credencial
é uma referência sintética de configuração (CBS_RFB_CREDENTIAL_REF), nunca aceita do corpo.
"""
import json
import math
import os
import re
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse

from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.envelope import correlation_of, error_response
from cbs.jobs import public_error
from cbs.persistence import Conflict, CursorNotFound, NotFound, Persistence, QuotaExhausted, get_persistence
from cbs.syncs import (
    RFB_BASE_CNPJ,
    TERMINAL_STATES,
    ErroPublico,
    Feed,
    JobResumo,
    PaginaSincronizacoes,
    SincronizacaoCriada,
    SincronizacaoIn,
    SincronizacaoOut,
    SyncCreateIn,
    credential_ref,
    resumo,
)

router = APIRouter(prefix="/api/v1/sincronizacoes")
Store = Annotated[Persistence, Depends(get_persistence)]
IDEMPOTENCY_KEY = re.compile(r"^[!-~]{1,128}$")
SUPPORTED_ENVIRONMENT = "demo"


class ValidationFailure(Exception):
    """Entrada inválida detectada fora do Pydantic (sem citar o valor)."""

    def __init__(self, code: str = "INVALID"):
        super().__init__(code)
        self.code = code


def synthetic_roots() -> frozenset[str]:
    """SPEC 06E: raízes sintéticas declaradas no cenário do simulador (as únicas cadastráveis que a demo simula).
    Arquivo ilegível = nenhuma exceção (falha fechada: toda raiz cadastrada é recusada)."""
    from cbs.rfb_simulator import default_fixture

    path = Path(os.getenv("CBS_RFB_SIMULATOR") or default_fixture())
    try:
        roots = json.loads(path.read_text(encoding="utf-8")).get("raizes", {})
    except (OSError, ValueError, AttributeError):
        return frozenset()
    return frozenset(root for root in roots if isinstance(root, str) and RFB_BASE_CNPJ.fullmatch(root))


async def registered_real_root(store: Persistence, base_cnpj: str) -> bool:
    """Raiz de empresa cadastrada que não é sintética: simular aqui gravaria dado de demonstração sob uma empresa."""
    if base_cnpj in synthetic_roots():
        return False
    for company in await store.list_companies():
        cnpj = company.get("cnpj")
        if isinstance(cnpj, str) and cnpj[:8] == base_cnpj:
            return True
    return False


def simulated() -> bool:
    return os.getenv("CBS_RFB_MODE", "simulado") != "real"


def cursor_uuid(value: str | None) -> str | None:
    """SPEC 02E: cursor opaco é um UUID; malformado = 422 CURSOR_INVALIDO (sem ecoar o valor)."""
    if value is None:
        return None
    try:
        return str(UUID(value))
    except ValueError:
        raise ValidationFailure("CURSOR_INVALIDO") from None


COTA_ENCERRADA_CODE = "RFB_TOKEN_COTA_ENCERRADA"


def _brasilia() -> timezone | ZoneInfo:
    """Fuso de Brasília; sem base IANA na imagem, UTC-3 fixo (sem horário de verão desde 2019)."""
    try:
        return ZoneInfo("America/Sao_Paulo")
    except ZoneInfoNotFoundError:
        return timezone(timedelta(hours=-3))


def libera_texto(libera_em: datetime) -> str:
    """Sufixo da mensagem de RFB_TOKEN_COTA_ENCERRADA: dia e hora em que o orçamento de tokens libera."""
    local = libera_em.astimezone(_brasilia())
    return f" Peça novamente após {local:%d/%m} às {local:%H:%M} (horário de Brasília)."


def erro_publico(sync_code: str | None, job_state: str, job_code: str | None, correlation: str,
                 libera_em: datetime | None = None) -> ErroPublico | None:
    """Mesma regra do detalhe: só desfechos terminais viram erro público (desconhecido = INTERNAL).
    `libera_em` (nextAttemptAt da visão) completa a mensagem de RFB_TOKEN_COTA_ENCERRADA com o horário de liberação."""
    code = sync_code or (job_code if job_state == "FAILED" else None)
    if code is None:
        return None
    public = public_error(code, correlation)
    message = public.message
    if public.code == COTA_ENCERRADA_CODE and libera_em is not None and libera_em.tzinfo is not None:
        message += libera_texto(libera_em)
    return ErroPublico(code=public.code, message=message, retryable=False)


def _retry_after(next_eligible_at: datetime | None) -> dict[str, str]:
    if next_eligible_at is None:
        return {}
    seconds = math.ceil((next_eligible_at - datetime.now(UTC)).total_seconds())
    return {"Retry-After": str(max(seconds, 1))}


@router.post("", status_code=202, response_model=SincronizacaoCriada)
async def solicitar(
    request: Request, body: SincronizacaoIn, user: CurrentUser, store: Store,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    if idempotency_key is None or not IDEMPOTENCY_KEY.fullmatch(idempotency_key):
        raise ValidationFailure()
    if body.environment != SUPPORTED_ENVIRONMENT:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")
    if not RFB_BASE_CNPJ.fullmatch(body.baseCnpj):
        # SPEC 02D (D11): o `ni` do arquivo oficial é numérico; raiz alfanumérica nunca abre consulta na Receita.
        raise ValidationFailure("RAIZ_NAO_SUPORTADA_RFB")
    # SPEC 06A: escopo (404/403) antes de RAIZ_DE_EMPRESA_CADASTRADA e de qualquer gravação.
    from cbs import access

    await access.exigir(request, store, user, body.baseCnpj, body.environment, escrita=True)
    if await registered_real_root(store, body.baseCnpj):
        raise ValidationFailure("RAIZ_DE_EMPRESA_CADASTRADA")
    correlation = correlation_of(request)
    command = SyncCreateIn(
        environment=body.environment, credentialRef=credential_ref(), baseCnpj=body.baseCnpj, feed=body.feed,
        idempotencyKey=idempotency_key, correlationId=correlation,
    )
    try:
        registration = await store.create_sync(command, correlation_id=correlation)
    except QuotaExhausted as error:
        return error_response(request, 429, "QUOTA_EXHAUSTED", error.next_eligible_at,
                              _retry_after(error.next_eligible_at))
    except Conflict as error:
        code = "IDEMPOTENCY_CONFLICT" if error.code == "IDEMPOTENCY_CONFLICT" else "INTERNAL"
        return error_response(request, 409 if code != "INTERNAL" else 500, code)
    return SincronizacaoCriada(
        jobId=registration.jobId, situacao=registration.state, reused=not registration.created,
        correlationId=correlation,
    )


@router.get("", response_model=PaginaSincronizacoes)
async def listar(
    request: Request, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")],
    feed: Annotated[Feed | None, Query()] = None, apos: Annotated[str | None, Query(max_length=64)] = None,
    limite: Annotated[int, Query(ge=1, le=100)] = 50,
):
    """SPEC 02E: lista local (openedAt DESC). `consulta.situacao` é a situação registrada localmente; `ingestao` é
    derivada do job. Nunca chama a Receita nem escreve."""
    if environment != SUPPORTED_ENVIRONMENT:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")
    after = cursor_uuid(apos)
    correlation = correlation_of(request)
    try:
        page = await store.list_syncs(environment, base_cnpj, feed=feed, after=after, limit=limite,
                                      correlation_id=correlation)
    except CursorNotFound:
        raise ValidationFailure("CURSOR_INVALIDO") from None
    itens = [resumo(item, erro_publico(item.errorCode, item.jobState, item.jobErrorCode, correlation, item.nextAttemptAt))
             for item in page.items]
    return PaginaSincronizacoes(itens=itens, proximo=page.nextAfter, simulated=simulated(), correlationId=correlation)


@router.get("/{job_id}", response_model=SincronizacaoOut)
async def consultar(
    request: Request, job_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")],
):
    if environment != SUPPORTED_ENVIRONMENT:
        raise ValidationFailure("AMBIENTE_NAO_SUPORTADO")
    correlation = correlation_of(request)
    try:
        view = await store.get_sync(job_id, environment, base_cnpj, correlation_id=correlation)
    except NotFound:
        return error_response(request, 404, "NOT_FOUND")
    # Só desfechos terminais viram erro público (código estável do catálogo; desconhecido = INTERNAL).
    error = erro_publico(view.errorCode, view.job.state, view.job.errorCode, correlation, view.nextAttemptAt)
    return SincronizacaoOut(
        jobId=view.jobId, situacao=view.state, terminal=view.state in TERMINAL_STATES, feed=view.feed,
        ticket=view.ticket, etaSeconds=view.etaSeconds, etaKnown=view.etaSeconds is not None,
        nextAttemptAt=view.nextAttemptAt, updatedAt=view.updatedAt,
        job=JobResumo(state=view.job.state, attempts=view.job.attempts), error=error, simulated=simulated(),
        correlationId=correlation,
    )


def validation_failure_response(request: Request, error: ValidationFailure) -> JSONResponse:
    return error_response(request, 422, error.code)
