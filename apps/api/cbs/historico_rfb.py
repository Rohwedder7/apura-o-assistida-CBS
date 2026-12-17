"""Contrato do histórico tipado com a persistência (SPEC 02H-S3/S4/S5).

Backfill (RFB_BACKFILL) e reprocessamento (RFB_REPROCESS) são jobs que nunca chamam a Receita: o worker relê o bruto
guardado no volume privado, valida e devolve o histórico (backfill) ou promove o lote com o lease do job
(reprocessamento). Aqui ficam só os modelos estritos trocados com o serviço TypeScript e os códigos de drift.
Nenhum modelo carrega NI, corpo do arquivo ou URL; o tíquete só aparece no contexto interno do worker (nunca em log).
"""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr

from cbs.batches import Environment

HISTORY_KINDS = ("RFB_BACKFILL", "RFB_REPROCESS")
# Falhas terminais do histórico (drift BACKFILL/REPROCESSAMENTO). Erros de parse levam o código do FeedError.
BRUTO_AUSENTE = "BRUTO_AUSENTE"
HASH_DIVERGENTE = "HASH_DIVERGENTE"
SCHEMA_DESCONHECIDO = "SCHEMA_DESCONHECIDO"
PARIDADE_DIVERGENTE = "PARIDADE_DIVERGENTE"
TIQUETE_AUSENTE = "TIQUETE_AUSENTE"

Uuid = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
Sha256 = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]
SchemaVersion = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._-]{1,32}$")]
Pointer = Annotated[StrictStr, Field(pattern=r"^(/[A-Za-z0-9_-]{1,64}){1,16}$", max_length=160)]
Code = Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,64}$")]
Count = Annotated[StrictInt, Field(ge=0, le=2_147_483_647)]
Feed = Literal["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]


class _In(BaseModel):
    """Resposta da persistência: estrita (campo a mais ou tipo diferente = erro, nunca adivinhado)."""

    model_config = ConfigDict(extra="forbid", frozen=True)


class BackfillContext(_In):
    kind: Literal["RFB_BACKFILL"]
    batchId: Uuid
    requestId: Uuid
    feed: Feed
    rawRef: StrictStr | None
    sha256: Sha256
    schemaVersion: SchemaVersion
    ticket: StrictStr | None = Field(repr=False)


class ReprocessContext(_In):
    kind: Literal["RFB_REPROCESS"]
    requestId: Uuid
    feed: Feed
    rejectedSha256: Sha256 | None
    rejectionPath: StrictStr | None
    schemaVersion: SchemaVersion | None
    ticket: StrictStr | None = Field(repr=False)


class BackfillOutcome(_In):
    batchId: Uuid
    resultado: Literal["GRAVADO", "EXISTENTE", "DRIFT"]
    codigo: Code | None = None


class DriftOutcome(_In):
    etapa: Literal["BACKFILL", "REPROCESSAMENTO"]
    codigo: Code


class BackfillJob(_In):
    jobId: Uuid
    batchId: Uuid
    created: StrictBool


class BackfillJobs(_In):
    jobs: list[BackfillJob]
    restantes: StrictBool


class ReprocessJob(_In):
    jobId: Uuid
    requestId: Uuid
    schemaVersion: SchemaVersion
    created: StrictBool


class Pendentes(_In):
    total: Count
    loteIds: list[Uuid] = Field(max_length=100)


class Concluidos(_In):
    INGESTAO: Count
    BACKFILL: Count
    REPROCESSAMENTO: Count


class JobCounts(_In):
    QUEUED: Count
    RUNNING: Count
    SUCCEEDED: Count
    FAILED: Count


class Jobs(_In):
    RFB_BACKFILL: JobCounts
    RFB_REPROCESS: JobCounts


class DriftCount(_In):
    etapa: Literal["INGESTAO", "BACKFILL", "REPROCESSAMENTO"]
    codigo: Code
    total: Count


class Paridade(_In):
    conferidos: Count
    divergentes: Count
    loteIds: list[Uuid] = Field(max_length=100)


class HistoryStatus(_In):
    """Pendências e paridade do escopo: só contagens e IDs (nunca valores, NIs ou tíquetes)."""

    pendentes: Pendentes
    concluidos: Concluidos
    jobs: Jobs
    drift: list[DriftCount]
    paridade: Paridade


class ScopeIn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    environment: Environment
    baseCnpj: Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{8}$")]
