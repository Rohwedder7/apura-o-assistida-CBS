"""Contrato do rascunho de importação SAP trocado com o serviço de persistência (SPEC 03A, ADR 009).

A API Python decide formato, limites e regras de leitura (cbs.sap_import); o serviço TypeScript é dono da identidade
do rascunho (calcula o optionsSha256 canônico), do job SAP_IMPORT, do staging append-only e da finalização.

SPEC 03B (ADR 010): a confirmação (SapPromotionIn) é decidida aqui (modo, controles, abrangência) e executada pelo
serviço TypeScript numa transação (lote SapImport promovido, SapFact, SapCoverage). A Idempotency-Key segue só para
virar hash lá; nunca é gravada nem devolvida.
"""
import json
from collections.abc import Iterator
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict

from cbs.batches import BaseCnpj, Environment, Sha256
from cbs.jobs import CorrelationId, IdempotencyKey, JobState, _Strict
from cbs.sap_import import Issue, Row

DraftState = Literal["RECEBIDO", "VALIDADO", "BLOQUEADO"]
Format = Literal["CSV", "XLSX"]
PromotionMode = Literal["SUBSTITUI", "COMPLEMENTA"]
Branches = Literal["TODAS", "PARCIAIS"]
STAGING_BATCH = 500
# bodyLimit das rotas de staging é 2 MiB (apps/persistence/src/sapDrafts.ts); folga para escopo, lease e envelope.
STAGING_MAX_BYTES = 1536 * 1024


class SapDraftCreateIn(_Strict):
    environment: Environment
    baseCnpj: BaseCnpj
    layoutVersion: str
    rawSha256: Sha256
    format: Format
    rawRef: str
    rawBytes: int
    options: dict[str, Any]
    correlationId: CorrelationId | None = None


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class SapDraftRegistration(_Out):
    draftId: str
    jobId: str
    state: DraftState
    optionsSha256: Sha256
    created: bool


class SapDraftJob(_Out):
    id: str
    state: JobState
    attempts: int
    maxAttempts: int
    step: str | None = None
    errorCode: str | None = None
    retryable: bool | None = None
    nextAttemptAt: datetime | None = None
    finishedAt: datetime | None = None


class SapTotal(_Out):
    pa: str
    metric: str
    amount: str
    rows: int


class SapDraftOut(_Out):
    """Visão interna (inclui opções e rawRef para o worker). A API pública nunca devolve rawRef nem options."""

    id: str
    environment: Environment
    baseCnpj: str
    layoutVersion: str
    rawSha256: Sha256
    optionsSha256: Sha256
    options: dict[str, Any]
    format: Format
    rawRef: str
    rawBytes: int
    state: DraftState
    jobId: str
    rowCount: int | None = None
    acceptedCount: int | None = None
    reviewCount: int | None = None
    rejectedCount: int | None = None
    issueCount: int | None = None
    blockingCount: int | None = None
    ignored: dict[str, int] | None = None
    totals: list[SapTotal] | None = None
    stagingSha256: Sha256 | None = None
    correlationId: str | None = None
    createdAt: datetime
    finishedAt: datetime | None = None
    job: SapDraftJob
    lotId: str | None = None  # lote que este rascunho gerou (SPEC 03C F4)


class NotaAttributes(_Out):
    """SPEC 03C: atributos da nota; só no layout sap-nfe-1."""

    empresaCodigo: str | None = None
    operacao: Literal["SAIDA", "ENTRADA"] | None = None
    cfop: str | None = None
    numeroNf: str | None = None
    valorTotal: str | None = None


class SapRowOut(NotaAttributes):
    ordinal: int
    sheet: str | None
    line: int
    status: Literal["APTA", "REVISAO", "REJEITADA"]
    original: dict[str, str]
    cnpjBase: str | None
    pa: str | None
    documentKey: str | None
    amount: str | None
    metric: str


class SapIssueOut(_Out):
    ordinal: int
    code: str
    severity: Literal["BLOQUEANTE", "REVISAO"]
    sheet: str | None
    line: int | None
    column: str | None
    field: str | None


class SapRowPage(_Out):
    items: list[SapRowOut]
    nextAfter: int | None


class SapIssuePage(_Out):
    items: list[SapIssueOut]
    nextAfter: int | None


class StagingAck(_Out):
    inserted: int
    stored: int


# ---- Promoção (SPEC 03B, ADR 010) ----


class SapControlTotal(_Strict):
    pa: str
    metric: str
    amount: str
    rows: int


class SapControls(_Strict):
    rows: int
    totals: list[SapControlTotal]


class SapCoverageIn(_Strict):
    competencias: list[str]
    branches: Branches


class SapPromotionIn(_Strict):
    environment: Environment
    baseCnpj: BaseCnpj
    idempotencyKey: IdempotencyKey
    stagingSha256: Sha256
    baseVersion: int | None
    mode: PromotionMode
    controls: SapControls
    coverage: SapCoverageIn
    correlationId: CorrelationId | None = None

    def payload(self) -> dict[str, Any]:
        # baseVersion nulo é parte do contrato (primeira versão): só correlationId ausente sai do corpo.
        body = self.model_dump(mode="json")
        if body["correlationId"] is None:
            del body["correlationId"]
        return body


class SapLotCoverage(_Out):
    competencias: list[str]
    branches: Branches
    verified: Literal[False]


class SapLotOut(_Out):
    """Lote SAP promovido (sem rawRef, opções, hash da chave ou do pedido)."""

    id: str
    environment: Environment
    baseCnpj: str
    layoutVersion: str
    version: int
    sha256: Sha256
    rawBytes: int
    draftId: str
    previousId: str | None
    optionsSha256: Sha256
    stagingSha256: Sha256
    mode: PromotionMode
    promotedAt: datetime
    factCount: int
    repeatedKeys: int
    controls: SapControls
    coverage: SapLotCoverage


class SapLotRegistration(SapLotOut):
    created: bool


class SapLotPage(_Out):
    items: list[SapLotOut]
    currentVersion: int | None
    nextAfterVersion: int | None


class SapFactOut(NotaAttributes):
    ordinal: int
    sheet: str | None
    line: int
    cnpjBase: str
    pa: str
    documentKey: str
    metric: str
    amount: str


class SapFactPage(_Out):
    items: list[SapFactOut]
    nextAfter: int | None


def row_payload(row: Row) -> dict[str, Any]:
    return {
        "ordinal": row.ordinal, "sheet": row.sheet, "line": row.line, "status": row.status,
        "original": dict(row.original), "cnpjBase": row.cnpjBase, "pa": row.pa, "documentKey": row.documentKey,
        "amount": row.amount, "metric": row.metric, **row.nfe_values(),
    }


def issue_payload(ordinal: int, issue: Issue) -> dict[str, Any]:
    return {
        "ordinal": ordinal, "code": issue.code, "severity": issue.severity, "sheet": issue.sheet, "line": issue.line,
        "column": issue.column, "field": issue.field,
    }


def staging_batches(items: list[dict[str, Any]], max_items: int = STAGING_BATCH,
                    max_bytes: int = STAGING_MAX_BYTES) -> Iterator[list[dict[str, Any]]]:
    """Lotes em ordem de ordinal limitados por quantidade e por bytes do JSON (mesma codificação do httpx).

    Células longas com caracteres de controle viram escapes de 6 bytes; sem o limite por bytes um lote de 500 itens
    poderia exceder o corpo aceito pela persistência em todas as tentativas.
    """
    batch: list[dict[str, Any]] = []
    size = 0
    for item in items:
        encoded = len(json.dumps(item, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) + 1
        if batch and (len(batch) >= max_items or size + encoded > max_bytes):
            yield batch
            batch, size = [], 0
        batch.append(item)
        size += encoded
    if batch:
        yield batch
