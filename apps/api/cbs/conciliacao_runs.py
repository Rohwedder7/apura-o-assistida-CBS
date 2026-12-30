"""Contrato FastAPI -> persistência do run de conciliação de débitos (SPEC 04A-2a, ADR 012).

O run chega à persistência já calculado (motor, hashes, ordinais); o serviço TypeScript só confere a estrutura e a
coerência mecânica e grava tudo numa transação. Aqui ficam os modelos de leitura, validados de forma estrita: dinheiro
como string decimal com duas casas (ou null), chave como texto. Sem acesso a banco.
"""
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, StrictStr

from cbs.motor_debitos import Composicao, Contagens, Lado, Natureza, Ponte, Status

EVIDENCE_KIND = "SINTETICA_SOFTWARE"
COVERAGE_ORIGIN = "INJETADA"
# SPEC 04A-2b.1: run montado pelo servidor a partir dos fatos persistidos. Só estes dois pares existem (CHECK no banco).
PERSISTED_KIND = "DADOS_GRAVADOS"
DERIVED_COVERAGE = "DERIVADA"
EvidenceKind = Literal["SINTETICA_SOFTWARE", "DADOS_GRAVADOS"]
CoverageOrigin = Literal["INJETADA", "DERIVADA"]
MAX_ITEMS_PER_SIDE = 5_000
MAX_FINDINGS = 2 * MAX_ITEMS_PER_SIDE

Sha256Hex = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]
# Agregados N:1 e deltas podem passar de NUMERIC(18,2); a persistência usa NUMERIC(24,2).
Money = Annotated[StrictStr, Field(pattern=r"^-?\d{1,22}\.\d{2}$")]


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class RunOut(_Out):
    id: StrictStr
    environment: Literal["demo"]
    baseCnpj: StrictStr
    pa: StrictStr
    corte: AwareDatetime
    layout: StrictStr
    regraVersao: StrictStr
    tolerancia: Money
    agregacao: dict[str, str]
    manifestSha256: Sha256Hex
    inputSha256: Sha256Hex
    runKeySha256: Sha256Hex
    resultHash: Sha256Hex
    evidenceKind: EvidenceKind
    coverageOrigin: CoverageOrigin
    rfbItems: StrictInt
    sapItems: StrictInt
    contagens: Contagens
    ponte: Ponte
    findingCount: Annotated[StrictInt, Field(ge=0, le=MAX_FINDINGS)]
    createdAt: datetime


class RunRegistration(RunOut):
    created: bool


Uuid = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]


class RunSummaryOut(_Out):
    """Item de GET /internal/v1/reconciliation-runs (SPEC 04A-2b.4): só resumo, sem hashes, tolerância nem ponte."""

    id: Uuid
    evidenceKind: EvidenceKind
    corte: AwareDatetime
    createdAt: AwareDatetime
    findingCount: Annotated[StrictInt, Field(ge=0, le=MAX_FINDINGS)]
    contagens: Contagens


class RunSummaryPage(_Out):
    items: list[RunSummaryOut]
    nextAfterId: Uuid | None


class FindingOut(_Out):
    id: Uuid  # SPEC 04A-2b: id público do resultado (UUID do finding), aditivo
    ordinal: Annotated[StrictInt, Field(ge=1, le=MAX_FINDINGS)]
    pa: StrictStr
    natureza: Natureza
    modelo: StrictStr
    origem: StrictStr
    chave: StrictStr
    metrica: StrictStr
    status: Status
    motivo: StrictStr | None
    ladoObservado: Lado | None
    rfb: Money | None
    sap: Money | None
    delta: Money | None
    efeitoPonte: Money | None
    composicao: Composicao


class FindingRunSummary(_Out):
    """Resumo mínimo do run no detalhe de um resultado: sem manifestSha256, inputSha256 nem runKeySha256."""

    resultHash: Sha256Hex
    evidenceKind: EvidenceKind
    coverageOrigin: CoverageOrigin
    rfbItems: StrictInt
    sapItems: StrictInt
    createdAt: datetime


class SapPointer(_Out):
    itemId: StrictStr
    importId: Uuid
    ordinal: StrictInt
    sheet: StrictStr | None
    line: StrictInt


class RfbPointer(_Out):
    itemId: StrictStr
    batchId: Uuid
    ordinal: StrictInt
    sourcePointer: StrictStr | None


class Pointers(_Out):
    """Linhas de origem encontradas no ambiente e na raiz do run. Item ausente = ponteiro não resolvido no escopo."""

    rfb: list[RfbPointer]
    sap: list[SapPointer]


class FindingDetailOut(FindingOut):
    """GET /internal/v1/reconciliation-findings/:id (SPEC 04A-2b): uma linha no escopo do run."""

    runId: Uuid
    run: FindingRunSummary
    ponteiros: Pointers | None = None  # SPEC 04A-2b.1: só em run DADOS_GRAVADOS


class StatusSummary(_Out):
    """SPEC 05B-2: quantidade e somas de um status no run inteiro, calculadas no banco. Lado sem nenhum valor é null."""

    status: Status
    grupos: Annotated[StrictInt, Field(ge=0, le=MAX_FINDINGS)]
    rfb: Money | None
    sap: Money | None
    efeitoPonte: Money | None


class FindingPage(_Out):
    items: list[FindingOut]
    nextAfterOrdinal: StrictInt | None
    resumo: StatusSummary | None = None  # SPEC 05B-2: só na leitura filtrada por status
