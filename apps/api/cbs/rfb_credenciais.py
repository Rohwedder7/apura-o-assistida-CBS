"""SPEC 06D (ADR 016) · credencial da Receita no cofre, teste de conexão e consulta real.

Todas as rotas exigem ADMIN (403 caso contrário) e, nas que alteram estado, a mesma origem (middleware). O navegador
nunca envia ambiente nem `credentialRef`: a referência é derivada do `client_id` e o ambiente da consulta é o ativo
(`active_environment()`; SPEC 06F, ADR 018: a configuração no banco, nunca variável de implantação). A credencial é uma só para os dois ambientes e mantém o escopo `producao` no banco e no cofre (nome do
espaço da credencial, não o ambiente da consulta): nada de recadastro nem de cofre novo.

- A API grava e destrói o par no cofre (política sem leitura) e nunca chama a Receita; o `rfb-worker` faz isso.
- `client_secret` chega como `SecretStr` e não é ecoado, logado nem enviado à persistência; do `client_id` só os
  quatro últimos caracteres voltam à tela e ao banco.
- Teste de conexão e consulta exigem `CBS_RFB_REAL_UI=true` (409 MODO_REAL_DESLIGADO), raiz digitada igual à da
  empresa (422 CONFIRMACAO_DIVERGENTE) e `Idempotency-Key`.
"""
import hashlib
import logging
import os
import re
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StrictStr, field_validator

from cbs.auth import AdminUser
from cbs.cofre import Cofre, CofreErro, CofreSituacao, build_cofre
from cbs.envelope import correlation_of, error_response
from cbs.jobs import CODE, JobEnqueueIn, public_error
from cbs.persistence import Conflict, CursorNotFound, NotFound, Persistence, QuotaExhausted, get_persistence
from cbs.rfb import OAUTH_ERRORS
from cbs.sincronizacoes import ValidationFailure, _retry_after, cursor_uuid, erro_publico
from cbs.syncs import (
    DOWNLOAD_HOST,
    RFB_BASE_CNPJ,
    TERMINAL_STATES,
    ErroPublico,
    IngestionState,
    SyncCreateIn,
    SyncState,
    ingestion_state,
    safe_match,
)

logger = logging.getLogger("cbs.rfb_credenciais")
router = APIRouter(prefix="/api/v1/rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
# Escopo da credencial (banco `RfbCredential.environment`, caminho `rfb/producao/*` no cofre e derivação da referência).
CREDENTIAL_SCOPE = "producao"
RealEnvironment = Literal["homologacao", "producao"]
IDEMPOTENCY_KEY = re.compile(r"^[!-~]{1,128}$")
CLIENT_ID = re.compile(r"^[!-~]{1,512}$")
DOWNLOAD_WINDOW = timedelta(hours=48)
HOST_NOT_CONFIRMED = "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO"
# Orçamento do serviço de persistência (rfbToken.ts, ADR 013 D5).
TOKENS_PER_HOUR = 2


def credential_ref(client_id: str) -> str:
    """ADR 016 D3: rfb- + 32 hex de sha256("producao|" + client_id). Não revela o client_id. Igual nos dois ambientes."""
    return "rfb-" + hashlib.sha256(f"{CREDENTIAL_SCOPE}|{client_id}".encode()).hexdigest()[:32]


# SPEC 06F-0: valor provisório e fixo (Produção Restrita = seed v1 da configuração). Não vem de variável.
PROVISIONAL_ENVIRONMENT: RealEnvironment = "homologacao"


def active_environment() -> RealEnvironment | None:
    """PONTO ÚNICO da API para "qual ambiente real" (SPEC 06E/06F): rotas da Receita e status chamam só esta função.
    `CBS_RFB_AMBIENTE` foi removida (SPEC 06F) e não é lida. A 06F-1 troca só este corpo pela versão vigente de
    RfbConfigVersion; configuração indisponível ou inválida = None (modo real desligado, nunca produção)."""
    return PROVISIONAL_ENVIRONMENT


def real_ui_enabled() -> bool:
    return os.getenv("CBS_RFB_REAL_UI") == "true" and active_environment() is not None


def _environment() -> str:
    environment = active_environment()
    if environment is None:  # rotas de leitura: sem ambiente válido não há o que listar
        raise LookupError("ambiente real indisponível")
    return environment


def get_cofre() -> Cofre | None:
    try:
        return build_cofre()
    except CofreErro:
        return None


CofreDep = Annotated[Cofre | None, Depends(get_cofre)]


# ---- Modelos públicos ----

class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class CredencialIn(_In):
    clientId: StrictStr = Field(min_length=1, max_length=512)
    clientSecret: SecretStr = Field(min_length=1, max_length=512)

    @field_validator("clientId")
    @classmethod
    def _client_id(cls, value: str) -> str:
        if not CLIENT_ID.fullmatch(value):
            raise ValueError("client_id com espaço ou caractere fora do ASCII visível")
        return value

    @field_validator("clientSecret")
    @classmethod
    def _secret(cls, value: SecretStr) -> SecretStr:
        raw = value.get_secret_value()
        if raw != raw.strip() or any(ord(char) < 32 for char in raw):
            raise ValueError("client_secret com espaço nas pontas ou caractere de controle")
        return value


class ConfirmacaoIn(_In):
    confirmacaoRaiz: StrictStr = Field(min_length=1, max_length=8)


class ConsultaIn(_In):
    companyId: UUID
    feed: Literal["DEBITOS", "CREDITOS"]
    confirmacaoRaiz: StrictStr = Field(min_length=1, max_length=8)


class StatusOut(BaseModel):
    modoReal: bool
    ambiente: RealEnvironment | None
    cofre: CofreSituacao
    downloadHostConfigurado: bool
    aberturasPorDia: int
    tokensPorHora: int


class CredencialOut(BaseModel):
    situacao: Literal["SEM", "ATIVA"]
    clientIdFinal: str | None
    atualizadaEm: datetime | None


class TesteCriado(BaseModel):
    testeId: str
    correlationId: str


class TesteOut(BaseModel):
    testeId: str
    estado: Literal["AGUARDANDO", "OK", "FALHOU", "EXPIRADO"]
    codigo: str | None
    mensagem: str | None
    httpStatus: int | None
    erroOauth: str | None
    criadoEm: datetime
    em: datetime | None


class ConsultaCriada(BaseModel):
    jobId: str
    situacao: SyncState
    reused: bool
    correlationId: str


class IngestaoOut(BaseModel):
    estado: IngestionState
    loteId: str | None
    proximaTentativaEm: datetime | None


class ConsultaOut(BaseModel):
    jobId: str
    feed: Literal["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]
    situacao: SyncState
    terminal: bool
    tiquete: str | None = None
    solicitadaEm: datetime | None = None
    atualizadaEm: datetime
    concluidaEm: datetime | None
    tentativas: int | None
    ingestao: IngestaoOut
    aguardandoHost: bool
    downloadHost: str | None
    prazoDownloadAte: datetime | None
    erro: ErroPublico | None
    simulated: bool = False


class PaginaConsultas(BaseModel):
    itens: list[ConsultaOut]
    proximo: str | None
    simulated: bool = False
    correlationId: str


# ---- Auxiliares ----

async def _company_root(store: Persistence, company_id: UUID) -> str | None:
    for company in await store.list_companies():
        if company.get("id") == str(company_id):
            cnpj = company.get("cnpj")
            return cnpj[:8] if isinstance(cnpj, str) and len(cnpj) == 14 else None
    return None


def _idempotency(value: str | None) -> str:
    if value is None or not IDEMPOTENCY_KEY.fullmatch(value):
        raise ValidationFailure("CHAVE_IDEMPOTENCIA_INVALIDA")
    return value


def _credencial_out(row: dict[str, Any] | None) -> CredencialOut:
    if row is None:
        return CredencialOut(situacao="SEM", clientIdFinal=None, atualizadaEm=None)
    return CredencialOut(situacao="ATIVA", clientIdFinal=str(row.get("clientIdLast4") or "")[-4:],
                         atualizadaEm=row.get("createdAt"))


async def _destroy_orphans(cofre: Cofre, refs: list[Any]) -> None:
    for ref in refs:
        if not isinstance(ref, str):
            continue
        try:
            await cofre.destruir(ref)
        except (CofreErro, ValueError) as error:
            # O banco já não usa a referência; o segredo fica no cofre até nova gravação ou limpeza manual.
            logger.warning("rfb_credencial action=destruir_pendente code=%s", getattr(error, "code", "INVALIDO"))


async def _cofre_ok(cofre: Cofre | None) -> Cofre | None:
    return cofre if cofre is not None and await cofre.situacao() == "OK" else None


async def _guard_real(request: Request, store: Persistence, company_id: UUID, confirmacao: str
                      ) -> tuple[str, str, str] | JSONResponse:
    """Modo real, empresa, raiz numérica, confirmação e credencial ATIVA. Devolve (ambiente, raiz, credentialRef)."""
    environment = active_environment()
    if not real_ui_enabled() or environment is None:
        return error_response(request, 409, "MODO_REAL_DESLIGADO")
    root = await _company_root(store, company_id)
    if root is None:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    if not RFB_BASE_CNPJ.fullmatch(root):
        return error_response(request, 422, "RAIZ_NAO_SUPORTADA_RFB")
    if confirmacao != root:
        return error_response(request, 422, "CONFIRMACAO_DIVERGENTE")
    active = await store.active_rfb_credential(str(company_id))
    if active is None:
        return error_response(request, 409, "SEM_CREDENCIAL")
    return environment, root, str(active["credentialRef"])


# ---- Rotas ----

@router.get("/status", response_model=StatusOut)
async def status(_admin: AdminUser, cofre: CofreDep):
    # SPEC 06F: hosts de download autorizados ficam na configuração do banco (06F-2) e CBS_RFB_DOWNLOAD_HOSTS não é
    # mais lida. Até lá nenhum host está autorizado (seed), coerente com o worker, que não baixa nada.
    try:
        daily = int(os.getenv("CBS_QUOTA_DAILY_LIMIT", "2"))
    except ValueError:
        daily = 2
    return StatusOut(
        modoReal=real_ui_enabled(), ambiente=active_environment(), cofre="NAO_CONFIGURADO" if cofre is None else await cofre.situacao(),
        downloadHostConfigurado=False, aberturasPorDia=daily,
        tokensPorHora=TOKENS_PER_HOUR,
    )


@router.get("/empresas/{company_id}/credencial", response_model=CredencialOut)
async def ler_credencial(request: Request, company_id: UUID, _admin: AdminUser, store: Store):
    try:
        return _credencial_out(await store.active_rfb_credential(str(company_id)))
    except NotFound:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")


@router.put("/empresas/{company_id}/credencial", response_model=CredencialOut)
async def gravar_credencial(
    request: Request, company_id: UUID, body: CredencialIn, admin: AdminUser, store: Store, cofre: CofreDep,
):
    ready = await _cofre_ok(cofre)
    if ready is None:
        return error_response(request, 503, "COFRE_INDISPONIVEL")
    ref = credential_ref(body.clientId)
    try:
        reserved = await store.reserve_rfb_credential(str(company_id), ref, body.clientId[-4:], admin.id)
    except NotFound:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    try:
        await ready.gravar(ref, body.clientId, body.clientSecret.get_secret_value())
    except CofreErro as error:
        discarded = await store.discard_rfb_credential(str(reserved["id"]))
        if discarded.get("orphanRefs"):
            await _destroy_orphans(ready, discarded["orphanRefs"])
        logger.warning("rfb_credencial action=gravar_falhou code=%s", error.code)
        return error_response(request, 503, "COFRE_INDISPONIVEL")
    activated = await store.activate_rfb_credential(str(reserved["id"]))
    await _destroy_orphans(ready, activated.get("orphanRefs") or [])
    logger.info("rfb_credencial action=ativada")
    return _credencial_out(activated.get("credential"))


@router.delete("/empresas/{company_id}/credencial", status_code=204)
async def revogar_credencial(request: Request, company_id: UUID, _admin: AdminUser, store: Store, cofre: CofreDep):
    ready = await _cofre_ok(cofre)
    if ready is None:
        return error_response(request, 503, "COFRE_INDISPONIVEL")
    try:
        revoked = await store.revoke_rfb_credential(str(company_id))
    except NotFound:
        return error_response(request, 404, "SEM_CREDENCIAL")
    await _destroy_orphans(ready, revoked.get("orphanRefs") or [])
    logger.info("rfb_credencial action=revogada")
    return Response(status_code=204)


@router.post("/empresas/{company_id}/teste-conexao", status_code=202, response_model=TesteCriado)
async def testar_conexao(
    request: Request, company_id: UUID, body: ConfirmacaoIn, _admin: AdminUser, store: Store,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    key = _idempotency(idempotency_key)
    guard = await _guard_real(request, store, company_id, body.confirmacaoRaiz)
    if isinstance(guard, JSONResponse):
        return guard
    environment, root, ref = guard
    correlation = correlation_of(request)
    job_key = "teste-" + hashlib.sha256(f"{company_id}|{key}".encode()).hexdigest()[:48]
    try:
        job = await store.enqueue_job(JobEnqueueIn(
            kind="RFB_TOKEN_TEST", environment=environment, baseCnpj=root, idempotencyKey=job_key,
            payload={"credentialRef": ref}, correlationId=correlation,
        ))
    except Conflict as error:
        code = "IDEMPOTENCY_CONFLICT" if error.code == "IDEMPOTENCY_CONFLICT" else "INTERNAL"
        return error_response(request, 409 if code != "INTERNAL" else 500, code)
    return TesteCriado(testeId=job.id, correlationId=correlation)


def _teste_out(job: Any) -> TesteOut:
    result = job.result if isinstance(job.result, dict) else {}
    codigo = result.get("codigo") if isinstance(result.get("codigo"), str) else None
    codigo = codigo if codigo is not None and CODE.fullmatch(codigo) else None
    status_http = result.get("httpStatus")
    status_http = status_http if type(status_http) is int and 100 <= status_http <= 599 else None
    oauth = result.get("erroOauth") if result.get("erroOauth") in OAUTH_ERRORS else None
    if job.state in ("QUEUED", "RUNNING"):
        estado, codigo = "AGUARDANDO", None
    elif job.state == "SUCCEEDED" and codigo == "OK":
        estado = "OK"
    elif job.state == "SUCCEEDED" and codigo == "CONFIRMACAO_EXPIRADA":
        estado = "EXPIRADO"
    else:
        estado = "FALHOU"
        codigo = codigo or job.errorCode or "INTERNAL"
    mensagem = None if codigo in (None, "OK") else public_error(codigo, None).message
    return TesteOut(testeId=job.id, estado=estado, codigo=codigo, mensagem=mensagem, httpStatus=status_http,
                    erroOauth=oauth, criadoEm=job.createdAt, em=job.finishedAt)


@router.get("/empresas/{company_id}/teste-conexao/{teste_id}", response_model=TesteOut)
async def ler_teste(request: Request, company_id: UUID, teste_id: UUID, _admin: AdminUser, store: Store):
    root = await _company_root(store, company_id)
    if root is None:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    try:
        job = await store.get_job(teste_id, _environment(), root)
    except (NotFound, LookupError):
        return error_response(request, 404, "TESTE_NAO_ENCONTRADO")
    if job.kind != "RFB_TOKEN_TEST":
        return error_response(request, 404, "TESTE_NAO_ENCONTRADO")
    return _teste_out(job)


@router.post("/consultas", status_code=202, response_model=ConsultaCriada)
async def solicitar_consulta(
    request: Request, body: ConsultaIn, _admin: AdminUser, store: Store,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    key = _idempotency(idempotency_key)
    guard = await _guard_real(request, store, body.companyId, body.confirmacaoRaiz)
    if isinstance(guard, JSONResponse):
        return guard
    environment, root, ref = guard
    correlation = correlation_of(request)
    command = SyncCreateIn(environment=environment, credentialRef=ref, baseCnpj=root, feed=body.feed,
                           idempotencyKey=key, correlationId=correlation)
    try:
        registration = await store.create_sync(command, correlation_id=correlation)
    except QuotaExhausted as error:
        return error_response(request, 429, "QUOTA_EXHAUSTED", error.next_eligible_at,
                              _retry_after(error.next_eligible_at))
    except Conflict as error:
        code = "IDEMPOTENCY_CONFLICT" if error.code == "IDEMPOTENCY_CONFLICT" else "INTERNAL"
        return error_response(request, 409 if code != "INTERNAL" else 500, code)
    logger.info("rfb_consulta action=solicitada job=%s feed=%s", registration.jobId, body.feed)
    return ConsultaCriada(jobId=registration.jobId, situacao=registration.state, reused=not registration.created,
                          correlationId=correlation)


def _consulta(
    *, job_id: str, feed: Any, state: str, job_state: str, job_code: str | None, sync_code: str | None,
    updated: datetime, opened: datetime | None, concluded: datetime | None, attempts: int | None,
    batch_id: str | None, next_attempt: datetime | None, host: str | None, ticket: str | None, correlation: str,
) -> ConsultaOut:
    estado = ingestion_state(state, job_state, batch_id)
    waiting = state == "CONCLUIDA" and job_state == "QUEUED" and job_code == HOST_NOT_CONFIRMED
    # CONCLUIDA com download em andamento não é erro: o código de retentativa vira `aguardandoHost` ou só espera.
    erro = None
    if state != "CONCLUIDA" or job_state == "FAILED":
        erro = erro_publico(sync_code, job_state, job_code, correlation)
    return ConsultaOut(
        jobId=job_id, feed=feed, situacao=state, terminal=state in TERMINAL_STATES, tiquete=ticket,
        solicitadaEm=opened, atualizadaEm=updated, concluidaEm=concluded, tentativas=attempts,
        ingestao=IngestaoOut(estado=estado, loteId=batch_id if estado == "PROMOVIDA" else None,
                             proximaTentativaEm=next_attempt if job_state == "QUEUED" else None),
        aguardandoHost=waiting, downloadHost=safe_match(DOWNLOAD_HOST, host),
        prazoDownloadAte=concluded + DOWNLOAD_WINDOW if concluded is not None and state == "CONCLUIDA" else None,
        erro=erro,
    )


@router.get("/consultas", response_model=PaginaConsultas)
async def listar_consultas(
    request: Request, _admin: AdminUser, store: Store, company_id: Annotated[UUID, Query(alias="companyId")],
    apos: Annotated[str | None, Query(max_length=64)] = None, limite: Annotated[int, Query(ge=1, le=50)] = 20,
):
    root = await _company_root(store, company_id)
    if root is None:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    correlation = correlation_of(request)
    environment = active_environment()
    if environment is None:
        return PaginaConsultas(itens=[], proximo=None, correlationId=correlation)
    try:
        page = await store.list_syncs(environment, root, after=cursor_uuid(apos), limit=limite,
                                      correlation_id=correlation)
    except CursorNotFound:
        raise ValidationFailure("CURSOR_INVALIDO") from None
    itens = [_consulta(
        job_id=item.jobId, feed=item.feed, state=item.state, job_state=item.jobState, job_code=item.jobErrorCode,
        sync_code=item.errorCode, updated=item.updatedAt, opened=item.openedAt, concluded=item.concludedAt,
        attempts=item.attempts, batch_id=item.resultBatchId, next_attempt=item.nextAttemptAt, host=item.downloadHost,
        ticket=None, correlation=correlation,
    ) for item in page.items]
    return PaginaConsultas(itens=itens, proximo=page.nextAfter, correlationId=correlation)


@router.get("/consultas/{job_id}", response_model=ConsultaOut)
async def ler_consulta(
    request: Request, job_id: UUID, _admin: AdminUser, store: Store,
    company_id: Annotated[UUID, Query(alias="companyId")],
):
    root = await _company_root(store, company_id)
    if root is None:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    correlation = correlation_of(request)
    try:
        environment = _environment()
        view = await store.get_sync(job_id, environment, root, correlation_id=correlation)
    except (NotFound, LookupError):
        return error_response(request, 404, "CONSULTA_NAO_ENCONTRADA")
    batch_id = None
    if view.job.state == "SUCCEEDED":
        result = (await store.get_job(job_id, environment, root)).result or {}
        batch_id = result.get("batchId") if isinstance(result.get("batchId"), str) else None
    return _consulta(
        job_id=view.jobId, feed=view.feed, state=view.state, job_state=view.job.state, job_code=view.job.errorCode,
        sync_code=view.errorCode, updated=view.updatedAt, opened=None, concluded=view.concludedAt,
        attempts=view.job.attempts, batch_id=batch_id, next_attempt=view.nextAttemptAt, host=view.downloadHost,
        ticket=view.ticket, correlation=correlation,
    )
