"""Contrato estrito das leituras internas da Receita persistida (SPEC 05I, ADR 015).

`GET /internal/v1/rfb-snapshot`, `/rfb-snapshot/head` e `/rfb-scopes` do serviço de persistência. Modelos com
`extra="forbid"`: campo inesperado (por exemplo `attributes`, `rawRef`, `contentHash` ou um NI) é recusado e vira
`FonteIndisponivel` em quem consome; nunca é repassado. Dinheiro chega como string decimal e vira `Decimal`.
"""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from cbs.rfb_feeds import PA_PATTERN

Hex64 = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Uuid = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
Instante = Annotated[str, StringConstraints(min_length=1, max_length=100)]
Valor = Annotated[str, StringConstraints(pattern=r"^-?\d{1,16}\.\d{2}$")]
FeedDocumento = Literal["DEBITOS", "CREDITOS"]
Procedencia = Literal["RECEITA_FEDERAL"]


class _Estrito(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class SnapshotFato(_Estrito):
    id: Uuid
    feed: FeedDocumento
    pa: Annotated[str, StringConstraints(pattern=PA_PATTERN)]
    metric: Annotated[str, StringConstraints(pattern=r"^(DEBITO|CREDITO)_[A-Z_]{1,40}$")]
    amount: Valor
    valueSource: Literal["INFORMADO", "OMITIDO_ZERO"]
    itemKey: Annotated[str, StringConstraints(min_length=1, max_length=128)]
    origem: int
    documento: int
    documentKey: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    ordinal: int = Field(ge=1)
    sourcePointer: Annotated[str, StringConstraints(min_length=1, max_length=160)]
    versionSeq: int = Field(ge=1)
    originAt: AwareDatetime
    originSource: Literal["ATUALIZADO_EM", "GERADO_EM"]
    knownAt: AwareDatetime
    emissao: Instante | None
    registro: Instante | None
    loteId: Uuid
    loteSha256: Hex64
    loteVersao: int = Field(ge=1)
    schemaVersion: Annotated[str, StringConstraints(min_length=1, max_length=32)]
    loteCapturedAt: AwareDatetime
    loteGeneratedAt: AwareDatetime
    procedencia: Procedencia
    # SPEC 02F (ADR 008): empate de originAt com conteúdo divergente na versão vigente; o valor não pode ser usado.
    conflitoVersao: bool

    def valor(self) -> Decimal:
        return Decimal(self.amount)


class SnapshotPagina(_Estrito):
    facts: list[SnapshotFato]
    nextAfter: Uuid | None


class CoberturaPersistida(_Estrito):
    seq: int = Field(ge=1)
    state: Literal["COMPLETA", "PARCIAL", "INDETERMINADA"]
    reasons: list[Annotated[str, StringConstraints(pattern=r"^[A-Z0-9_]{1,64}$")]] = Field(max_length=16)
    validFrom: AwareDatetime


class CabecaFeed(_Estrito):
    loteId: Uuid
    sha256: Hex64
    versao: int = Field(ge=1)
    schemaVersion: Annotated[str, StringConstraints(min_length=1, max_length=32)]
    capturedAt: AwareDatetime
    generatedAt: AwareDatetime
    procedencia: Procedencia
    temFatosNoPa: bool
    cobertura: CoberturaPersistida | None


class Cabeca(_Estrito):
    corteConhecimento: AwareDatetime
    feeds: dict[FeedDocumento, CabecaFeed]


class EscopoRfb(_Estrito):
    baseCnpj: Annotated[str, StringConstraints(pattern=r"^[0-9A-Z]{8}$")]
    pas: list[Annotated[str, StringConstraints(pattern=PA_PATTERN)]] = Field(min_length=1)


class Escopos(_Estrito):
    scopes: list[EscopoRfb]
    truncated: bool
