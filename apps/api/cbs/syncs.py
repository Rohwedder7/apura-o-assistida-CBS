"""Contrato da sincronização com a Receita (SPEC 02A, ADR 006).

O FastAPI decide o caso de uso, valida entradas e calcula o atraso de polling (função pura, jitter injetável). O serviço
TypeScript é dono das tabelas, do relógio (now() do banco), do fuso e da reserva atômica de cota, e limita o atraso a
30..300 s. Aqui ficam os modelos trocados com ele e com o navegador.
"""
import os
import re
import secrets
from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, StrictStr

from cbs.batches import BaseCnpj, Environment
from cbs.jobs import ConfigVersion, CorrelationId, ErrorCode, IdempotencyKey
from cbs.rfb_http import HttpStatus, Motivo

Feed = Literal["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]
SyncState = Literal[
    "SOLICITADA", "ABRINDO", "COTA_ESGOTADA", "ABERTURA_INCERTA", "PENDENTE", "EM_PROCESSAMENTO", "CONCLUIDA", "ERRO",
    "EXPIRADA", "DONE", "PENDING",
]
TERMINAL_STATES = frozenset({"ABERTURA_INCERTA", "CONCLUIDA", "ERRO", "EXPIRADA", "DONE"})
Outcome = Literal[
    "OPENED", "ABERTURA_INCERTA", "OPEN_REJECTED", "RATE_LIMITED", "POLLED", "SITUACAO_CONCLUIDA", "SITUACAO_ERRO",
    "SITUACAO_EXPIRADA", "DEADLINE_EXCEEDED", "DOWNLOAD_RETRY", "DOWNLOAD_REJECTED", "DOWNLOAD_EXPIRED",
    "LOCAL_REJECTED",
]
CREDENTIAL_REF = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
# SPEC 02D (D11): só raiz numérica abre consulta na Receita; leitura, cobertura e SAP seguem alfanuméricas.
RFB_BASE_CNPJ = re.compile(r"^[0-9]{8}$")
CredentialRef = Annotated[StrictStr, Field(pattern=CREDENTIAL_REF.pattern)]
Ticket = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._:-]{1,128}$")]
# SPEC 02D (D6): codigoErro remoto saneado; mensagemErro nunca é aceita.
RemoteCode = Annotated[StrictStr, Field(pattern=r"^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$")]

# Mesmo padrão do CHECK de SyncRequest.downloadHost (migration 202612110001).
DOWNLOAD_HOST = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")

MIN_DELAY, MAX_DELAY, MAX_JITTER = 30, 300, 0.2
DEADLINE_SECONDS = 240 * 60
DEFAULT_CREDENTIAL_REF = "cred-sintetica-01"


def backoff_seconds(attempt: int, jitter: float) -> int:
    """30·2^n limitado a 300 s, com jitter relativo em [-0,2; 0,2], sempre em [30, 300]."""
    if attempt < 0 or not -MAX_JITTER <= jitter <= MAX_JITTER:
        raise ValueError("Tentativa negativa ou jitter fora de ±20%")
    base = MIN_DELAY * 2 ** min(attempt, 16)
    return int(min(max(round(min(base, MAX_DELAY) * (1 + jitter)), MIN_DELAY), MAX_DELAY))


_random = secrets.SystemRandom()


def system_jitter() -> float:
    return _random.uniform(-MAX_JITTER, MAX_JITTER)


Jitter = Callable[[], float]


def credential_ref(env: dict[str, str] | None = None) -> str:
    """Referência sintética da credencial (nunca o segredo). Não vem do corpo público."""
    value = (os.environ if env is None else env).get("CBS_RFB_CREDENTIAL_REF", DEFAULT_CREDENTIAL_REF)
    if not CREDENTIAL_REF.fullmatch(value):
        raise ValueError("CBS_RFB_CREDENTIAL_REF fora do formato")
    return value


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    def payload(self) -> dict[str, Any]:
        return {key: value for key, value in self.model_dump(mode="json").items() if value is not None}


class SyncCreateIn(_Strict):
    environment: Environment
    credentialRef: CredentialRef
    baseCnpj: BaseCnpj
    feed: Feed
    idempotencyKey: IdempotencyKey
    correlationId: CorrelationId | None = None
    # SPEC 06F-1: versão vigente da configuração da Receita (gravada na solicitação e no job; nulo = 1).
    configVersion: ConfigVersion | None = None
    # SPEC 06F-3: ADMIN que pediu, sempre `admin.id` do servidor; só vai ao evento (fora da identidade da solicitação).
    actorUserId: UUID | None = None


class TransitionIn(_Strict):
    outcome: Outcome
    ticket: Ticket | None = None
    etaSeconds: Annotated[StrictInt, Field(ge=-1, le=2_147_483_647)] | None = None
    delaySeconds: Annotated[StrictInt, Field(ge=0, le=86_400)] | None = None
    retryAfterSeconds: Annotated[StrictInt, Field(ge=1, le=86_400)] | None = None
    situacao: Literal["PENDENTE", "EM_PROCESSAMENTO"] | None = None
    errorCode: ErrorCode | None = None
    remoteErrorCode: RemoteCode | None = None
    rejectionPath: Annotated[StrictStr, Field(pattern=r"^(/[A-Za-z0-9_-]{1,64}){1,16}$", max_length=256)] | None = None
    rejectedSha256: Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")] | None = None
    # SPEC 02H: versão do schema que recusou o bruto (só ARQUIVO_SCHEMA_INCOMPATIVEL); a persistência grava o drift.
    schemaVersion: Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._-]{1,32}$")] | None = None
    # SPEC 06D: só o hostname do link (validado); a URL assinada nunca é gravada.
    downloadHost: Annotated[StrictStr, Field(pattern=DOWNLOAD_HOST.pattern, max_length=253)] | None = None
    # SPEC 06G: código HTTP da última resposta do passo e motivo fechado (admitidos em qualquer outcome).
    httpStatus: HttpStatus | None = None
    motivo: Motivo | None = None
    # Só LOCAL_REJECTED RFB_TOKEN_COTA_ENCERRADA: quando o orçamento de tokens libera (gravado em nextAttemptAt).
    liberaEm: AwareDatetime | None = None


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class SyncRegistration(_Out):
    requestId: str
    jobId: str
    state: SyncState
    created: bool


class SyncJobView(_Out):
    state: str
    attempts: int
    maxAttempts: int
    version: int
    step: str | None = None
    errorCode: str | None = None
    retryable: bool | None = None
    correlationId: str | None = None


class SyncView(_Out):
    """Visão composta SyncRequest + Job, sem payload, checkpoint nem credencial."""

    requestId: str
    jobId: str
    environment: Environment
    baseCnpj: str
    feed: Feed
    state: SyncState
    ticket: str | None = None
    etaSeconds: int | None = None
    errorCode: str | None = None
    remoteErrorCode: str | None = None
    rejectionPath: str | None = None
    rejectedSha256: str | None = None
    downloadHost: str | None = None
    remoteOpenedAt: datetime | None = None
    concludedAt: datetime | None = None
    elapsedSeconds: int | None = None
    downloadElapsedSeconds: int | None = None
    nextAttemptAt: datetime | None = None
    updatedAt: datetime
    job: SyncJobView


class OpenIntent(_Out):
    slot: int
    bucketDate: str


class QuotaView(_Out):
    bucketDate: str
    tz: str
    limit: int
    used: int
    byOutcome: dict[str, int]
    suspendedUntil: datetime | None = None
    nextEligibleAt: datetime | None = None


# ---- Contrato público (/api/v1/sincronizacoes) ----

class SincronizacaoIn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    environment: Environment
    baseCnpj: BaseCnpj
    feed: Feed


class SincronizacaoCriada(BaseModel):
    jobId: str
    situacao: SyncState
    reused: bool
    correlationId: str


class ErroPublico(BaseModel):
    code: str
    message: str
    retryable: bool


class JobResumo(BaseModel):
    state: str
    attempts: int


class SincronizacaoOut(BaseModel):
    jobId: str
    situacao: SyncState
    terminal: bool
    feed: Feed
    ticket: str | None
    etaSeconds: int | None
    etaKnown: bool
    nextAttemptAt: datetime | None
    updatedAt: datetime
    job: JobResumo
    error: ErroPublico | None
    simulated: bool
    correlationId: str


# ---- SPEC 02E · leitura local (GET sem escrita e sem Receita). Modelos internos com allowlist explícita. ----

Amount = Annotated[StrictStr, Field(pattern=r"^-?\d+\.\d{2}$")]
REMOTE_CODE = re.compile(r"^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$")
REJECTION_PATH = re.compile(r"^(/[A-Za-z0-9_-]{1,64}){1,16}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
IngestionState = Literal[
    "PROMOVIDA", "REJEITADA", "AGUARDANDO_DOWNLOAD", "SEM_ARQUIVO", "NAO_INICIADA", "INDETERMINADA",
]
_NO_FILE = frozenset({"ERRO", "EXPIRADA", "ABERTURA_INCERTA"})
_NOT_STARTED = frozenset({"SOLICITADA", "ABRINDO", "COTA_ESGOTADA", "PENDENTE", "EM_PROCESSAMENTO"})


def ingestion_state(situacao: str, job_state: str, result_batch_id: str | None,
                    reprocessed_batch_id: str | None = None) -> IngestionState:
    """Precedência fixa (SPEC 02E). PROMOVIDA usa result.batchId do job (cobre conteúdo repetido, que aponta o lote
    anterior), nunca a relação SyncRequest.batch. SPEC 02H-S4: o job recusado por schema continua FAILED; se o bruto
    foi reprocessado depois, a solicitação aparece ingerida com o lote do reprocessamento."""
    if job_state == "SUCCEEDED" and result_batch_id:
        return "PROMOVIDA"
    if job_state == "FAILED" and reprocessed_batch_id:
        return "PROMOVIDA"
    if situacao == "CONCLUIDA" and job_state == "FAILED":
        return "REJEITADA"
    if situacao == "CONCLUIDA" and job_state in ("QUEUED", "RUNNING"):
        return "AGUARDANDO_DOWNLOAD"
    if situacao in _NO_FILE:
        return "SEM_ARQUIVO"
    if situacao in _NOT_STARTED:
        return "NAO_INICIADA"
    return "INDETERMINADA"


def safe_match(pattern: re.Pattern[str], value: str | None) -> str | None:
    """Revalida na saída: fora do padrão vira nulo (nunca ecoa texto livre)."""
    return value if value is not None and pattern.fullmatch(value) else None


class SyncListItem(_Out):
    jobId: str
    feed: Feed
    state: SyncState
    openedAt: datetime
    updatedAt: datetime
    concludedAt: datetime | None = None
    errorCode: str | None = None
    remoteErrorCode: str | None = None
    rejectionPath: str | None = None
    rejectedSha256: str | None = None
    jobState: str
    jobErrorCode: str | None = None
    nextAttemptAt: datetime | None = None
    resultBatchId: str | None = None
    # SPEC 06I: recordCount do lote de resultBatchId; None = desconhecido (nunca 0).
    resultRecordCount: int | None = None
    # SPEC 02H-S4: lote do reprocessamento de uma solicitação cujo job terminou FAILED.
    reprocessedBatchId: str | None = None
    downloadHost: str | None = None
    attempts: int | None = None


class SyncListPage(_Out):
    items: list[SyncListItem]
    nextAfter: str | None


class RfbFactOut(_Out):
    id: str
    batchId: str
    ordinal: int
    feed: Feed
    pa: str
    metric: str
    amount: Amount
    valueSource: Literal["INFORMADO", "OMITIDO_ZERO"] | None = None
    itemKey: str
    origem: int | None = None
    documento: int | None = None
    documentKey: str | None = None
    tipo: int | None = None
    numeroDarf: str | None = None
    sequencial: int | None = None
    perspective: str | None = None
    sourcePointer: str | None = None
    versionSeq: int
    originAt: datetime
    originSource: str
    knownAt: datetime


class RfbLotFactPage(_Out):
    facts: list[RfbFactOut]
    nextAfterOrdinal: int | None


class RfbLatestFactOut(RfbFactOut):
    """SPEC 02H-S0: versão vigente com o sinal de empate divergente (mesma janela do rfb-snapshot)."""

    conflitoVersao: bool


class RfbFactPage(_Out):
    facts: list[RfbLatestFactOut]
    nextAfter: str | None


class Consulta(BaseModel):
    situacao: SyncState
    terminal: bool
    concluidaEm: datetime | None
    codigoErroRemoto: str | None


class Rejeicao(BaseModel):
    caminho: str | None
    sha256: str | None


class Ingestao(BaseModel):
    estado: IngestionState
    loteId: str | None
    proximaTentativaEm: datetime | None
    rejeicao: Rejeicao | None


class SincronizacaoResumo(BaseModel):
    jobId: str
    feed: Feed
    solicitadaEm: datetime
    atualizadaEm: datetime
    consulta: Consulta
    ingestao: Ingestao
    erro: ErroPublico | None


class PaginaSincronizacoes(BaseModel):
    itens: list[SincronizacaoResumo]
    proximo: str | None
    simulated: bool
    correlationId: str


def resumo(item: SyncListItem, erro: ErroPublico | None) -> SincronizacaoResumo:
    """Monta o item público campo a campo (allowlist): sem tíquete, credencial, chave, payload ou lease."""
    estado = ingestion_state(item.state, item.jobState, item.resultBatchId, item.reprocessedBatchId)
    lote = item.resultBatchId if item.jobState == "SUCCEEDED" else item.reprocessedBatchId
    rejeicao = None
    if estado == "REJEITADA" and (item.rejectionPath is not None or item.rejectedSha256 is not None):
        rejeicao = Rejeicao(caminho=safe_match(REJECTION_PATH, item.rejectionPath),
                            sha256=safe_match(SHA256, item.rejectedSha256))
    return SincronizacaoResumo(
        jobId=item.jobId, feed=item.feed, solicitadaEm=item.openedAt, atualizadaEm=item.updatedAt,
        consulta=Consulta(situacao=item.state, terminal=item.state in TERMINAL_STATES, concluidaEm=item.concludedAt,
                          codigoErroRemoto=safe_match(REMOTE_CODE, item.remoteErrorCode)),
        ingestao=Ingestao(
            estado=estado, loteId=lote if estado == "PROMOVIDA" else None,
            proximaTentativaEm=item.nextAttemptAt if item.jobState == "QUEUED" else None, rejeicao=rejeicao,
        ),
        erro=erro,
    )
