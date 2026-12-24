"""SPEC 06D (ADR 016) · credencial da Receita no cofre, teste de conexão e consulta real.

Todas as rotas exigem ADMIN (403 caso contrário) e, nas que alteram estado, a mesma origem (middleware). O navegador
nunca envia `credentialRef`: a referência é derivada do `client_id`.

SPEC 06F-2 (ADR 018): a credencial é por empresa e ambiente (`/empresas/{id}/credenciais/{ambiente}`, QAS =
homologacao, PRD = producao). `CREDENTIAL_SCOPE` só deriva a referência (e, por ela, o caminho no cofre): o mesmo
client_id gera a mesma referência nos dois ambientes, e o segredo só é destruído quando nenhum ambiente a usa.
Teste de conexão e consultas recebem `versaoConfiguracao` (a versão que a tela leu): a API carrega ESSA versão, usa o
ambiente dela e a envia como `configVersion`; a persistência a confere na transação que cria o job, depois da
repetição idempotente. Versão trocada no meio = 409 AMBIENTE_ALTERADO (o ambiente mudou) ou CONFIG_DESATUALIZADA.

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
from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StrictInt, StrictStr, field_validator

from cbs.auth import AdminUser
from cbs.cofre import Cofre, CofreErro, CofreSituacao, build_cofre
from cbs.envelope import correlation_of, error_response
from cbs.jobs import CODE, JobEnqueueIn, public_error
from cbs.observability import log_event
from cbs.persistence import (
    Conflict,
    CursorNotFound,
    NotFound,
    Persistence,
    PersistenceError,
    QuotaExhausted,
    get_persistence,
)
from cbs.rfb import OAUTH_ERRORS
from cbs.rfb_config import HOST_NOT_CONFIRMED, MAX_VERSION, SIGLA, ConfigInvalida, RfbConfig, parse_config
from cbs.rfb_http import Motivo, http_status, motivo
from cbs.sincronizacoes import ValidationFailure, _retry_after, cursor_uuid, erro_publico
from cbs.syncs import (
    DOWNLOAD_HOST,
    RFB_BASE_CNPJ,
    TERMINAL_STATES,
    ErroPublico,
    Feed,
    IngestionState,
    SyncCreateIn,
    SyncState,
    ingestion_state,
    safe_match,
)

logger = logging.getLogger("cbs.rfb_credenciais")
router = APIRouter(prefix="/api/v1/rfb")
Store = Annotated[Persistence, Depends(get_persistence)]
# SPEC 06F-2: só a derivação da referência (e, por ela, do caminho no cofre); o ambiente da credencial é outro campo.
CREDENTIAL_SCOPE = "producao"
RealEnvironment = Literal["homologacao", "producao"]
IDEMPOTENCY_KEY = re.compile(r"^[!-~]{1,128}$")
CLIENT_ID = re.compile(r"^[!-~]{1,512}$")
DOWNLOAD_WINDOW = timedelta(hours=48)
# Orçamento do serviço de persistência (rfbToken.ts, ADR 013 D5).
TOKENS_PER_HOUR = 2


def credential_ref(client_id: str) -> str:
    """ADR 016 D3: rfb- + 32 hex de sha256("producao|" + client_id). Não revela o client_id. Igual nos dois ambientes."""
    return "rfb-" + hashlib.sha256(f"{CREDENTIAL_SCOPE}|{client_id}".encode()).hexdigest()[:32]


async def active_config(store: Persistence) -> RfbConfig | None:
    """PONTO ÚNICO da API para "qual ambiente real" (SPEC 06E/06F, ADR 018): a versão vigente de RfbConfigVersion,
    lida da persistência a cada chamada (sem cache). `CBS_RFB_AMBIENTE` foi removida e não é lida. Persistência fora,
    versão ausente ou linha fora do contrato = None (modo real desligado, nunca produção). Quem cria job lê UMA vez e
    envia a mesma versão (`configVersion`), conferida pela persistência na transação."""
    try:
        return parse_config(await store.rfb_config_current())
    except (PersistenceError, ConfigInvalida, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action="leitura_indisponivel")
        return None


async def active_environment(store: Persistence) -> RealEnvironment | None:
    config = await active_config(store)
    return None if config is None else cast(RealEnvironment, config.active_environment)


def real_ui_enabled(config: RfbConfig | None) -> bool:
    return os.getenv("CBS_RFB_REAL_UI") == "true" and config is not None


async def _environment(store: Persistence) -> str:
    environment = await active_environment(store)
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


VersaoConfiguracao = Annotated[StrictInt, Field(ge=1, le=MAX_VERSION)]


class ConfirmacaoIn(_In):
    confirmacaoRaiz: StrictStr = Field(min_length=1, max_length=8)
    # SPEC 06F-2: versão da configuração que a tela mostrou ao confirmar (obrigatória).
    versaoConfiguracao: VersaoConfiguracao


class ConsultaIn(_In):
    companyId: UUID
    feed: Feed  # SPEC 06I: os quatro feeds do contrato; DARF não é feed de consulta
    confirmacaoRaiz: StrictStr = Field(min_length=1, max_length=8)
    versaoConfiguracao: VersaoConfiguracao


class StatusOut(BaseModel):
    modoReal: bool
    ambiente: RealEnvironment | None
    cofre: CofreSituacao
    downloadHostConfigurado: bool
    aberturasPorDia: int
    tokensPorHora: int
    versaoConfiguracao: int | None


class CredencialOut(BaseModel):
    ambiente: RealEnvironment
    sigla: Literal["QAS", "PRD"]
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
    # SPEC 06G: motivo fechado do pedido de token (TIMEOUT, TRANSPORTE, HTTP_INESPERADO, RESPOSTA_INVALIDA).
    motivo: Motivo | None = None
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
    # SPEC 06I: recordCount do lote gravado (documentos em débitos/créditos; linhas de composição de DARF em
    # pagamentos/recolhimentos). Só a lista informa; None = desconhecido, nunca 0.
    registros: int | None = None


class ConsultaOut(BaseModel):
    jobId: str
    feed: Feed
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


def _credencial_out(environment: str, row: dict[str, Any] | None) -> CredencialOut:
    base = {"ambiente": environment, "sigla": SIGLA[environment]}
    if row is None:
        return CredencialOut(**base, situacao="SEM", clientIdFinal=None, atualizadaEm=None)
    return CredencialOut(**base, situacao="ATIVA", clientIdFinal=str(row.get("clientIdLast4") or "")[-4:],
                         atualizadaEm=row.get("createdAt"))


async def _destroy_orphans(cofre: Cofre, refs: list[Any]) -> None:
    for ref in refs:
        if not isinstance(ref, str):
            continue
        try:
            await cofre.destruir(ref)
        except (CofreErro, ValueError) as error:
            # O banco já não usa a referência; o segredo fica no cofre até nova gravação ou limpeza manual.
            log_event(logger, logging.WARNING, "rfb_credencial", action="destruir_pendente",
                      code=getattr(error, "code", "INVALIDO"))


async def _cofre_ok(cofre: Cofre | None) -> Cofre | None:
    return cofre if cofre is not None and await cofre.situacao() == "OK" else None


async def _load_version(store: Persistence, version: int) -> RfbConfig | None | Literal["INEXISTENTE"]:
    """A versão informada pela tela. Inexistente = "INEXISTENTE"; persistência fora ou linha inválida = None."""
    try:
        config = parse_config(await store.rfb_config_version(version))
    except NotFound:
        return "INEXISTENTE"
    except (PersistenceError, ConfigInvalida, ValueError):
        log_event(logger, logging.WARNING, "rfb_config", action="leitura_indisponivel")
        return None
    return config if config.version == version else None


async def _version_error(request: Request, store: Persistence, environment: str | None) -> JSONResponse:
    """A versão informada não é mais a vigente: 409 AMBIENTE_ALTERADO se o ambiente ativo agora é outro, senão
    CONFIG_DESATUALIZADA (inclusive versão inexistente ou vigente ilegível). Nada foi criado."""
    current = await active_config(store)
    if environment is not None and current is not None and current.active_environment != environment:
        return error_response(request, 409, "AMBIENTE_ALTERADO")
    return error_response(request, 409, "CONFIG_DESATUALIZADA")


async def _guard_real(request: Request, store: Persistence, company_id: UUID, confirmacao: str, version: int
                      ) -> tuple[str, str, str, int] | JSONResponse:
    """Modo real, versão informada, empresa, raiz numérica, confirmação e credencial ATIVA no ambiente DA VERSÃO.
    Devolve (ambiente, raiz, credentialRef, versão). A repetição idempotente com a versão antiga continua aceita pela
    persistência; versão velha sem credencial devolve o erro de versão (não SEM_CREDENCIAL)."""
    if os.getenv("CBS_RFB_REAL_UI") != "true":
        return error_response(request, 409, "MODO_REAL_DESLIGADO")
    config = await _load_version(store, version)
    if config == "INEXISTENTE":
        return await _version_error(request, store, None)
    if config is None:
        return error_response(request, 409, "MODO_REAL_DESLIGADO")
    environment = config.active_environment
    root = await _company_root(store, company_id)
    if root is None:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    if not RFB_BASE_CNPJ.fullmatch(root):
        return error_response(request, 422, "RAIZ_NAO_SUPORTADA_RFB")
    if confirmacao != root:
        return error_response(request, 422, "CONFIRMACAO_DIVERGENTE")
    active = await store.active_rfb_credential(str(company_id), environment)
    if active is None:
        current = await active_config(store)
        if current is None or current.version != version:
            return await _version_error(request, store, environment)
        return error_response(request, 409, "SEM_CREDENCIAL")
    return environment, root, str(active["credentialRef"]), version


async def _creation_conflict(request: Request, store: Persistence, error: Conflict, environment: str
                             ) -> JSONResponse:
    """Conflitos da criação do job: repetição com outro conteúdo, versão da configuração trocada no meio do pedido."""
    if error.code == "IDEMPOTENCY_CONFLICT":
        return error_response(request, 409, error.code)
    if error.code == "CONFIG_DESATUALIZADA":
        return await _version_error(request, store, environment)
    return error_response(request, 500, "INTERNAL")


# ---- Rotas ----

@router.get("/status", response_model=StatusOut)
async def status(_admin: AdminUser, cofre: CofreDep, store: Store):
    # SPEC 06F-2: hosts de download autorizados ficam na configuração do banco (CBS_RFB_DOWNLOAD_HOSTS não é lida);
    # `downloadHostConfigurado` = o ambiente ativo tem ao menos um host autorizado.
    try:
        daily = int(os.getenv("CBS_QUOTA_DAILY_LIMIT", "2"))
    except ValueError:
        daily = 2
    config = await active_config(store)
    return StatusOut(
        modoReal=real_ui_enabled(config),
        ambiente=None if config is None else cast(RealEnvironment, config.active_environment),
        cofre="NAO_CONFIGURADO" if cofre is None else await cofre.situacao(),
        downloadHostConfigurado=config is not None
        and bool(config.ambientes[config.active_environment].download_hosts),
        aberturasPorDia=daily, tokensPorHora=TOKENS_PER_HOUR,
        versaoConfiguracao=None if config is None else config.version,
    )


@router.get("/empresas/{company_id}/credenciais/{ambiente}", response_model=CredencialOut)
async def ler_credencial(request: Request, company_id: UUID, ambiente: RealEnvironment, _admin: AdminUser,
                         store: Store):
    try:
        return _credencial_out(ambiente, await store.active_rfb_credential(str(company_id), ambiente))
    except NotFound:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")


@router.put("/empresas/{company_id}/credenciais/{ambiente}", response_model=CredencialOut)
async def gravar_credencial(
    request: Request, company_id: UUID, ambiente: RealEnvironment, body: CredencialIn, admin: AdminUser, store: Store,
    cofre: CofreDep,
):
    ready = await _cofre_ok(cofre)
    if ready is None:
        return error_response(request, 503, "COFRE_INDISPONIVEL")
    ref = credential_ref(body.clientId)
    try:
        reserved = await store.reserve_rfb_credential(str(company_id), ambiente, ref, body.clientId[-4:], admin.id)
    except NotFound:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    try:
        await ready.gravar(ref, body.clientId, body.clientSecret.get_secret_value())
    except CofreErro as error:
        discarded = await store.discard_rfb_credential(str(reserved["id"]))
        if discarded.get("orphanRefs"):
            await _destroy_orphans(ready, discarded["orphanRefs"])
        log_event(logger, logging.WARNING, "rfb_credencial", action="gravar_falhou", ambiente=ambiente, code=error.code)
        return error_response(request, 503, "COFRE_INDISPONIVEL")
    activated = await store.activate_rfb_credential(str(reserved["id"]))
    await _destroy_orphans(ready, activated.get("orphanRefs") or [])
    log_event(logger, logging.INFO, "rfb_credencial", action="ativada", ambiente=ambiente)
    return _credencial_out(ambiente, activated.get("credential"))


@router.delete("/empresas/{company_id}/credenciais/{ambiente}", status_code=204)
async def revogar_credencial(request: Request, company_id: UUID, ambiente: RealEnvironment, admin: AdminUser,
                             store: Store, cofre: CofreDep):
    ready = await _cofre_ok(cofre)
    if ready is None:
        return error_response(request, 503, "COFRE_INDISPONIVEL")
    try:
        revoked = await store.revoke_rfb_credential(str(company_id), ambiente, admin.id)
    except NotFound:
        return error_response(request, 404, "SEM_CREDENCIAL")
    # Só referências sem uso em NENHUM ambiente: revogar PRD não destrói o segredo que a QAS ainda usa.
    await _destroy_orphans(ready, revoked.get("orphanRefs") or [])
    log_event(logger, logging.INFO, "rfb_credencial", action="revogada", ambiente=ambiente)
    return Response(status_code=204)


@router.post("/empresas/{company_id}/teste-conexao", status_code=202, response_model=TesteCriado)
async def testar_conexao(
    request: Request, company_id: UUID, body: ConfirmacaoIn, admin: AdminUser, store: Store,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    key = _idempotency(idempotency_key)
    guard = await _guard_real(request, store, company_id, body.confirmacaoRaiz, body.versaoConfiguracao)
    if isinstance(guard, JSONResponse):
        return guard
    environment, root, ref, version = guard
    correlation = correlation_of(request)
    job_key = "teste-" + hashlib.sha256(f"{company_id}|{key}".encode()).hexdigest()[:48]
    try:
        job = await store.enqueue_job(JobEnqueueIn(
            kind="RFB_TOKEN_TEST", environment=environment, baseCnpj=root, idempotencyKey=job_key,
            payload={"credentialRef": ref}, correlationId=correlation, configVersion=version, actorUserId=admin.id,
        ))
    except Conflict as error:
        return await _creation_conflict(request, store, error, environment)
    return TesteCriado(testeId=job.id, correlationId=correlation)


def _teste_out(job: Any) -> TesteOut:
    result = job.result if isinstance(job.result, dict) else {}
    codigo = result.get("codigo") if isinstance(result.get("codigo"), str) else None
    codigo = codigo if codigo is not None and CODE.fullmatch(codigo) else None
    status_http = http_status(result.get("httpStatus"))
    reason = motivo(result.get("motivo"))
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
                    erroOauth=oauth, motivo=reason, criadoEm=job.createdAt, em=job.finishedAt)


@router.get("/empresas/{company_id}/teste-conexao/{teste_id}", response_model=TesteOut)
async def ler_teste(request: Request, company_id: UUID, teste_id: UUID, _admin: AdminUser, store: Store):
    root = await _company_root(store, company_id)
    if root is None:
        return error_response(request, 404, "EMPRESA_NAO_ENCONTRADA")
    try:
        job = await store.get_job(teste_id, await _environment(store), root)
    except (NotFound, LookupError):
        return error_response(request, 404, "TESTE_NAO_ENCONTRADO")
    if job.kind != "RFB_TOKEN_TEST":
        return error_response(request, 404, "TESTE_NAO_ENCONTRADO")
    return _teste_out(job)


@router.post("/consultas", status_code=202, response_model=ConsultaCriada)
async def solicitar_consulta(
    request: Request, body: ConsultaIn, admin: AdminUser, store: Store,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    key = _idempotency(idempotency_key)
    # SPEC 06A: empresa do corpo exige vínculo OPERACAO antes de qualquer criação.
    from cbs import access

    await access.exigir_empresa(request, store, admin, body.companyId, escrita=True)
    guard = await _guard_real(request, store, body.companyId, body.confirmacaoRaiz, body.versaoConfiguracao)
    if isinstance(guard, JSONResponse):
        return guard
    environment, root, ref, version = guard
    correlation = correlation_of(request)
    command = SyncCreateIn(environment=environment, credentialRef=ref, baseCnpj=root, feed=body.feed,
                           idempotencyKey=key, correlationId=correlation, configVersion=version,
                           actorUserId=admin.id)
    try:
        registration = await store.create_sync(command, correlation_id=correlation)
    except QuotaExhausted as error:
        return error_response(request, 429, "QUOTA_EXHAUSTED", error.next_eligible_at,
                              _retry_after(error.next_eligible_at))
    except Conflict as error:
        return await _creation_conflict(request, store, error, environment)
    log_event(logger, logging.INFO, "rfb_consulta", action="solicitada", job=str(registration.jobId), feed=body.feed)
    return ConsultaCriada(jobId=registration.jobId, situacao=registration.state, reused=not registration.created,
                          correlationId=correlation)


def _consulta(
    *, job_id: str, feed: Any, state: str, job_state: str, job_code: str | None, sync_code: str | None,
    updated: datetime, opened: datetime | None, concluded: datetime | None, attempts: int | None,
    batch_id: str | None, next_attempt: datetime | None, host: str | None, ticket: str | None, correlation: str,
    records: int | None = None,
) -> ConsultaOut:
    estado = ingestion_state(state, job_state, batch_id)
    waiting = state == "CONCLUIDA" and job_state == "QUEUED" and job_code == HOST_NOT_CONFIRMED
    # CONCLUIDA com download em andamento não é erro: o código de retentativa vira `aguardandoHost` ou só espera.
    erro = None
    if state != "CONCLUIDA" or job_state == "FAILED":
        erro = erro_publico(sync_code, job_state, job_code, correlation, next_attempt)
    return ConsultaOut(
        jobId=job_id, feed=feed, situacao=state, terminal=state in TERMINAL_STATES, tiquete=ticket,
        solicitadaEm=opened, atualizadaEm=updated, concluidaEm=concluded, tentativas=attempts,
        ingestao=IngestaoOut(estado=estado, loteId=batch_id if estado == "PROMOVIDA" else None,
                             proximaTentativaEm=next_attempt if job_state == "QUEUED" else None,
                             registros=records if estado == "PROMOVIDA" else None),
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
    environment = await active_environment(store)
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
        ticket=None, correlation=correlation, records=item.resultRecordCount,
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
        environment = await _environment(store)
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
