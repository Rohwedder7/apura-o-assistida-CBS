"""Cobertura e visão temporal dos fatos RFB (SPEC 02C, ADR 008). Classificador puro: sem rede, sem banco, sem relógio.

- Fato = (chave, PA, métrica) no escopo ambiente + raiz + feed. Cada promoção grava uma versão com `knownAt` (relógio do
  banco) e `originAt` (atualizadoEm do registro ou geradoEm do arquivo).
- Visão no corte: entre as versões com knownAt <= corte, vence a de maior originAt. Empate de originAt com conteúdo
  divergente (contentHash) é CONFLITO_VERSAO sem vencedor; empate com o mesmo conteúdo não é conflito (vence a de menor
  versionSeq). Arquivo antigo que chega tarde nunca vence uma versão de origem mais recente.
- Cobertura RFB: sem lote = INDETERMINADA; sem declaração (lote sint-1) = INDETERMINADA; sem baseline revisado =
  INDETERMINADA. COMPLETA só com declaração COMPLETA (baseline + revisor) e sem lacuna ou conflito; com lacuna = PARCIAL.
- SAP (SPEC 03B, ADR 010): lê os lotes promovidos que cobrem o PA no corte. A cadeia efetiva por layout vai do lote
  mais novo até o primeiro SUBSTITUI (inclusive). Sem lote no escopo = SAP_NAO_IMPORTADO; PA fora de todo lote =
  PA_FORA_DA_ABRANGENCIA_SAP; filiais parciais = PARCIAL (FILIAIS_PARCIAIS); a abrangência declarada nunca é verificada
  nesta fase (ABRANGENCIA_NAO_VERIFICADA), então o SAP nunca é COMPLETA. O combinado é o pior lado e nunca é COMPLETA;
  o fechamento completo fica bloqueado.
"""
import hashlib
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from cbs.batches import CoverageDeclarationIn, parse_amount
from cbs.jobs import canonical_json
from cbs.rfb_feeds import ALL_METRICS, FEED_OF_METRIC, FEEDS, PA_PATTERN

RULES_VERSION = "cobertura-02c.1"
# Métricas que cada layout SAP sintético produz; fora disso o lado SAP não tem como cobrir a métrica consultada.
# A CBS de Entrada do sap-nfe-1 (CBS_ENTRADA_INFORMADA) fica fora: não é débito nem métrica da Receita (ADR 021 D7).
SAP_LAYOUT_METRICS: dict[str, frozenset[str]] = {
    "sap-sint-1": frozenset({"DEBITO_APURADO"}),
    "sap-nfe-1": frozenset({"DEBITO_APURADO"}),
}
LAYOUT_COM_ENTRADAS = "sap-nfe-1"
Situacao = Literal["COMPLETA", "PARCIAL", "INDETERMINADA"]
SEVERITY = {"COMPLETA": 0, "PARCIAL": 1, "INDETERMINADA": 2}
FactKey = tuple[str, str, str]

Uuid = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
Hex64 = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]
Reason = Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,64}$")]
Pa = Annotated[StrictStr, Field(pattern=PA_PATTERN)]
PositiveInt = Annotated[StrictInt, Field(ge=1, le=2_147_483_647)]


def iso_z(value: datetime) -> str:
    """Instante em UTC com sufixo Z, sem casas decimais supérfluas (determinístico)."""
    instant = value.astimezone(UTC)
    if instant.microsecond == 0:
        spec = "seconds"
    elif instant.microsecond % 1000 == 0:
        spec = "milliseconds"
    else:
        spec = "microseconds"
    return instant.isoformat(timespec=spec).replace("+00:00", "Z")


class _In(BaseModel):
    """Leitura estrita da evidência vinda da persistência: tipo errado = evidência malformada (503 na API)."""

    model_config = ConfigDict(extra="forbid", frozen=True)


class Declaration(_In):
    seq: PositiveInt
    state: Situacao
    reasons: list[Reason] = Field(min_length=1, max_length=8)
    batchId: Uuid
    baselineRef: StrictStr | None
    reviewer: StrictStr | None
    validFrom: AwareDatetime
    validTo: AwareDatetime | None
    rulesVersion: StrictStr

    @model_validator(mode="after")
    def _complete_needs_baseline(self) -> "Declaration":
        if self.state == "COMPLETA" and (self.baselineRef is None or self.reviewer is None):
            raise ValueError("Declaração COMPLETA sem baseline ou revisor")
        return self


class BatchRef(_In):
    id: Uuid
    version: PositiveInt
    sha256: Hex64
    capturedAt: AwareDatetime
    generatedAt: AwareDatetime
    recordCount: Annotated[StrictInt, Field(ge=0)]
    hasDeclaration: StrictBool


class Gap(_In):
    requestId: Uuid
    state: StrictStr
    errorCode: Reason | None
    at: AwareDatetime


class FactVersion(_In):
    # SPEC 02D: identidade of1 dos fatos oficiais (até 128); sint-2 continua até 64.
    itemKey: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    pa: Pa
    metric: StrictStr
    amount: Decimal
    originAt: AwareDatetime
    originSource: Literal["ATUALIZADO_EM", "GERADO_EM"]
    knownAt: AwareDatetime
    contentHash: Hex64
    versionSeq: PositiveInt
    batchId: Uuid

    @field_validator("amount", mode="before")
    @classmethod
    def _amount(cls, value: Any) -> Decimal:
        # Texto ou Decimal exato; número binário e nulo são recusados.
        amount = parse_amount(value)
        if amount is None:
            raise ValueError("Valor de fato ausente")
        return amount

    @field_validator("metric")
    @classmethod
    def _metric(cls, value: str) -> str:
        if value not in ALL_METRICS:
            raise ValueError("Métrica desconhecida")
        return value

    @property
    def fact_key(self) -> FactKey:
        return (self.itemKey, self.pa, self.metric)


class SapLotEvidence(_In):
    id: Uuid
    version: PositiveInt
    layoutVersion: Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._-]{1,32}$")]
    mode: Literal["SUBSTITUI", "COMPLEMENTA"]
    promotedAt: AwareDatetime
    competencias: list[Pa] = Field(min_length=1, max_length=24)
    branches: Literal["TODAS", "PARCIAIS"]
    verified: Literal[False]
    facts: Annotated[StrictInt, Field(ge=0)]
    amount: Annotated[StrictStr, Field(pattern=r"^-?[0-9]{1,16}\.[0-9]{2}$")]


class SapEvidence(_In):
    promoted: Annotated[StrictInt, Field(ge=0)]
    lots: list[SapLotEvidence]
    truncated: StrictBool


class CoverageEvidence(_In):
    environment: Literal["demo", "homologacao", "producao"]
    baseCnpj: Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{8}$")]
    feed: Literal[FEEDS]  # type: ignore[valid-type]
    pa: Pa
    metric: StrictStr
    cutoff: AwareDatetime
    asOf: AwareDatetime
    batches: list[BatchRef]
    declaration: Declaration | None
    gaps: list[Gap]
    versions: list[FactVersion]
    truncated: StrictBool
    sap: SapEvidence

    @model_validator(mode="after")
    def _same_scope(self) -> "CoverageEvidence":
        if FEED_OF_METRIC.get(self.metric) != self.feed:
            raise ValueError("Métrica fora do feed da evidência")
        if any(item.pa != self.pa or item.metric != self.metric for item in self.versions):
            raise ValueError("Versão fora do PA/métrica consultados")
        if any(self.pa not in lot.competencias or lot.promotedAt > self.cutoff for lot in self.sap.lots):
            raise ValueError("Lote SAP fora do PA ou do corte consultados")
        if len(self.sap.lots) > self.sap.promoted:
            raise ValueError("Lotes SAP acima do total promovido")
        return self


class Visibility(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    visible: dict[FactKey, FactVersion]
    conflicts: list[FactKey]


def select_visible(versions: list[FactVersion], cutoff: datetime) -> Visibility:
    """Versão visível por fato no corte: maior originAt entre knownAt <= corte; empate divergente = conflito."""
    grouped: dict[FactKey, list[FactVersion]] = {}
    for version in versions:
        if version.knownAt <= cutoff:
            grouped.setdefault(version.fact_key, []).append(version)
    visible: dict[FactKey, FactVersion] = {}
    conflicts: list[FactKey] = []
    for key, candidates in grouped.items():
        newest = max(candidate.originAt for candidate in candidates)
        tied = [candidate for candidate in candidates if candidate.originAt == newest]
        if len({candidate.contentHash for candidate in tied}) > 1:
            conflicts.append(key)
            continue
        visible[key] = min(tied, key=lambda candidate: candidate.versionSeq)
    return Visibility(visible=dict(sorted(visible.items())), conflicts=sorted(conflicts))


def _state(view: Visibility, key: FactKey) -> tuple[str, int] | None:
    if key in view.conflicts:
        return ("CONFLITO", 0)
    version = view.visible.get(key)
    return None if version is None else ("VERSAO", version.versionSeq)


def diff_visible(before: Visibility, after: Visibility) -> list[FactKey]:
    """Chaves cuja versão visível (ou conflito) mudou entre dois cortes."""
    keys = set(before.visible) | set(after.visible) | set(before.conflicts) | set(after.conflicts)
    return sorted(key for key in keys if _state(before, key) != _state(after, key))


class RfbClassification(BaseModel):
    model_config = ConfigDict(frozen=True)

    situacao: Situacao
    motivos: list[str]


def _unique(reasons: list[str]) -> list[str]:
    return list(dict.fromkeys(reasons))


def _classify(evidence: CoverageEvidence, view: Visibility) -> RfbClassification:
    if not evidence.batches:
        return RfbClassification(situacao="INDETERMINADA", motivos=["SEM_LOTE_PROMOVIDO"])
    if evidence.truncated:
        # Evidência incompleta não sustenta nenhuma conclusão.
        return RfbClassification(situacao="INDETERMINADA", motivos=["EVIDENCIA_TRUNCADA"])
    declaration = evidence.declaration
    if declaration is None:
        # Lote sint-1 (antes da 02C): sem PA/métrica e sem declaração; nunca reclassificado.
        return RfbClassification(situacao="INDETERMINADA", motivos=["LOTE_SEM_PA_METRICA"])
    extra: list[str] = []
    if any(not batch.hasDeclaration for batch in evidence.batches):
        extra.append("LOTE_SEM_PA_METRICA")
    if evidence.gaps:
        extra.append("LACUNA_CONHECIDA")
    if view.conflicts:
        extra.append("CONFLITO_VERSAO")
    if declaration.state == "COMPLETA":
        if extra:
            return RfbClassification(situacao="PARCIAL", motivos=extra)
        return RfbClassification(situacao="COMPLETA", motivos=list(declaration.reasons))
    return RfbClassification(situacao=declaration.state, motivos=_unique([*declaration.reasons, *extra]))


def classify_rfb(evidence: CoverageEvidence) -> RfbClassification:
    return _classify(evidence, select_visible(evidence.versions, evidence.cutoff))


def effective_sap_chain(lots: list[SapLotEvidence]) -> list[SapLotEvidence]:
    """Lotes que valem no corte para o PA: por layout, do mais novo até o primeiro SUBSTITUI (inclusive)."""
    chain: list[SapLotEvidence] = []
    for layout in sorted({lot.layoutVersion for lot in lots}):
        for lot in sorted((item for item in lots if item.layoutVersion == layout), key=lambda item: -item.version):
            chain.append(lot)
            if lot.mode == "SUBSTITUI":
                break
    return chain


def classify_sap(evidence: CoverageEvidence) -> RfbClassification:
    """Conservador: nunca COMPLETA (a abrangência declarada pelo operador ainda não é verificada)."""
    sap = evidence.sap
    if sap.truncated:
        return RfbClassification(situacao="INDETERMINADA", motivos=["EVIDENCIA_SAP_TRUNCADA"])
    if sap.promoted == 0:
        return RfbClassification(situacao="INDETERMINADA", motivos=["SAP_NAO_IMPORTADO"])
    chain = effective_sap_chain(sap.lots)
    if not chain:
        return RfbClassification(situacao="INDETERMINADA", motivos=["PA_FORA_DA_ABRANGENCIA_SAP"])
    layouts = {lot.layoutVersion for lot in chain}
    if len(layouts) > 1:
        return RfbClassification(situacao="INDETERMINADA", motivos=["LAYOUTS_SAP_MULTIPLOS"])
    if evidence.metric not in SAP_LAYOUT_METRICS.get(next(iter(layouts)), frozenset()):
        return RfbClassification(situacao="INDETERMINADA", motivos=["METRICA_FORA_DO_LAYOUT_SAP"])
    if layouts == {LAYOUT_COM_ENTRADAS} and all(lot.facts == 0 for lot in chain):
        # SPEC 03C F4: lote só de Entradas confirma o período, mas não diz nada sobre o débito.
        return RfbClassification(situacao="INDETERMINADA", motivos=["SAP_SEM_SAIDAS_NO_PERIODO"])
    if any(lot.branches == "PARCIAIS" for lot in chain):
        return RfbClassification(situacao="PARCIAL", motivos=["FILIAIS_PARCIAIS", "ABRANGENCIA_NAO_VERIFICADA"])
    return RfbClassification(situacao="INDETERMINADA", motivos=["ABRANGENCIA_NAO_VERIFICADA"])


# ---- Relatório público (GET /api/v1/cobertura) ----


class _Out(BaseModel):
    model_config = ConfigDict(frozen=True)


class Abrangencia(_Out):
    lotes: int
    fatosVisiveis: int
    conflitos: int
    lacunas: int


class VersaoEvidencia(_Out):
    chave: str
    versao: int
    valor: str
    origemEm: str
    fonteOrigem: str
    conhecidoEm: str
    lote: str


class LacunaEvidencia(_Out):
    solicitacao: str
    situacao: str
    codigo: str | None
    em: str


class Evidencia(_Out):
    hash: str
    declaracaoSeq: int | None
    lotes: list[str]
    versoes: list[VersaoEvidencia]
    conflitos: list[str]
    lacunas: list[LacunaEvidencia]
    truncada: bool


class CoberturaRfb(_Out):
    situacao: Situacao
    motivos: list[str]
    abrangencia: Abrangencia
    evidencia: Evidencia


class CoberturaLado(_Out):
    situacao: Situacao
    motivos: list[str]


class LoteSapEvidencia(_Out):
    lote: str
    versao: int
    layoutVersion: str
    modo: str
    confirmadoEm: str
    filiais: str
    fatos: int
    valor: str


class EvidenciaSap(_Out):
    promovidos: int
    lotes: list[LoteSapEvidencia]
    truncada: bool


class CoberturaSap(CoberturaLado):
    evidencia: EvidenciaSap


class Bloqueio(_Out):
    fechamentoCompleto: bool
    motivo: str


class Assessment(_Out):
    rfb: CoberturaRfb
    sap: CoberturaSap
    combinado: CoberturaLado
    bloqueio: Bloqueio


def evidence_hash(versions: list[VersaoEvidencia] | list[dict[str, Any]]) -> str:
    """sha256 do JSON canônico das versões conhecidas no corte, em ordem (chave, versão)."""
    rows = [item.model_dump() if isinstance(item, BaseModel) else dict(item) for item in versions]
    rows.sort(key=lambda row: (row["chave"], row["versao"]))
    return hashlib.sha256(canonical_json(rows).encode("utf-8")).hexdigest()


def assess(evidence: CoverageEvidence) -> Assessment:
    view = select_visible(evidence.versions, evidence.cutoff)
    rfb = _classify(evidence, view)
    known = sorted((v for v in evidence.versions if v.knownAt <= evidence.cutoff),
                   key=lambda v: (v.itemKey, v.versionSeq))
    versoes = [
        VersaoEvidencia(
            chave=v.itemKey, versao=v.versionSeq, valor=f"{v.amount:f}", origemEm=iso_z(v.originAt),
            fonteOrigem=v.originSource, conhecidoEm=iso_z(v.knownAt), lote=v.batchId,
        )
        for v in known
    ]
    evidencia = Evidencia(
        hash=evidence_hash(versoes),
        declaracaoSeq=None if evidence.declaration is None else evidence.declaration.seq,
        lotes=[batch.id for batch in evidence.batches],
        versoes=versoes,
        conflitos=[key[0] for key in view.conflicts],
        lacunas=[LacunaEvidencia(solicitacao=gap.requestId, situacao=gap.state, codigo=gap.errorCode, em=iso_z(gap.at))
                 for gap in evidence.gaps],
        truncada=evidence.truncated,
    )
    abrangencia = Abrangencia(lotes=len(evidence.batches), fatosVisiveis=len(view.visible),
                              conflitos=len(view.conflicts), lacunas=len(evidence.gaps))
    sap_side = classify_sap(evidence)
    chain = [] if evidence.sap.truncated else effective_sap_chain(evidence.sap.lots)
    sap = CoberturaSap(situacao=sap_side.situacao, motivos=sap_side.motivos, evidencia=EvidenciaSap(
        promovidos=evidence.sap.promoted,
        lotes=[LoteSapEvidencia(lote=lot.id, versao=lot.version, layoutVersion=lot.layoutVersion, modo=lot.mode,
                                confirmadoEm=iso_z(lot.promotedAt), filiais=lot.branches, fatos=lot.facts,
                                valor=lot.amount) for lot in chain],
        truncada=evidence.sap.truncated,
    ))
    worst = max(rfb.situacao, sap.situacao, key=SEVERITY.__getitem__)
    # O combinado nunca é COMPLETA nesta fase: a abrangência SAP não é verificada (o SAP nunca é COMPLETA).
    combinado = CoberturaLado(situacao="INDETERMINADA" if worst == "COMPLETA" else worst,
                              motivos=_unique([*rfb.motivos, *sap.motivos]))
    return Assessment(
        rfb=CoberturaRfb(situacao=rfb.situacao, motivos=rfb.motivos, abrangencia=abrangencia, evidencia=evidencia),
        sap=sap, combinado=combinado,
        bloqueio=Bloqueio(fechamentoCompleto=combinado.situacao != "COMPLETA", motivo="COBERTURA_COMBINADA_NAO_COMPLETA"),
    )


def ingestion_declaration(current: Declaration | None) -> CoverageDeclarationIn:
    """Declaração que o worker envia com o lote, calculada sobre a vigente (concorrência otimista via basedOnSeq).

    Nunca COMPLETA na ingestão: com baseline revisado, a cadeia baseline -> lotes ainda não é verificada nesta fase.
    """
    if current is not None and current.baselineRef is not None:
        return CoverageDeclarationIn(
            state="INDETERMINADA", reasons=["CADEIA_NAO_VERIFICADA"], rulesVersion=RULES_VERSION,
            baselineRef=current.baselineRef, reviewer=current.reviewer, basedOnSeq=current.seq,
        )
    return CoverageDeclarationIn(
        state="INDETERMINADA", reasons=["SEM_BASELINE"], rulesVersion=RULES_VERSION, baselineRef=None, reviewer=None,
        basedOnSeq=None if current is None else current.seq,
    )
