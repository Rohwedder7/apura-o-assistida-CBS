"""Contrato de lote oficial e evidência SAP trocado com o serviço de persistência (SPEC 01A).

Chaves e raiz do CNPJ são texto; dinheiro é Decimal com no máximo duas casas e viaja como
string com exatamente duas casas ("80.10"). Floats e inteiros nunca são aceitos como valor.

SPEC 02C (ADR 008): item pode trazer PA, métrica e instante de origem (todos ou nenhum); lote com fatos leva a declaração
de cobertura calculada pela API (`coverage`). Sem fatos e sem declaração, o corpo é idêntico ao da 02B.
"""
import re
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    StrictInt,
    StrictStr,
    field_serializer,
    field_validator,
    model_validator,
)

from cbs.rfb_feeds import ALL_METRICS, FEED_OF_METRIC, PA_PATTERN

Environment = Literal["demo", "homologacao", "producao"]
Origin = Literal["RFB_DEBITOS", "RFB_CREDITOS", "RFB_PAGAMENTOS", "RFB_RECOLHIMENTOS"]
BaseCnpj = Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{8}$")]
Sha256 = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]
LayoutVersion = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._-]{1,32}$")]


def _relative_ref(value: str) -> str:
    if value.startswith((".", "/")) or ".." in value.split("/"):
        raise ValueError("Referência ao bruto deve ser um caminho interno relativo")
    return value


# Referência interna ao bruto: caminho relativo, sem esquema, query, barra inicial ou segmento "..".
RawRef = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._/-]{1,128}$"), AfterValidator(_relative_ref)]
RawBytes = Annotated[StrictInt, Field(ge=0, le=2_147_483_647)]

# SPEC 02D (D13): até 20.000 fatos por lote numa transação (limite local).
MAX_ITEMS = 20_000
CENT = Decimal("0.01")
LIMIT = Decimal(10) ** 16
AMOUNT_TEXT = re.compile(r"^-?\d{1,16}(?:\.\d{1,2})?$")


def parse_amount(value: Any) -> Decimal | None:
    """Aceita somente str ou Decimal, finito, até 16 dígitos inteiros e até duas casas."""
    if value is None:
        return None
    if isinstance(value, str):
        if not AMOUNT_TEXT.fullmatch(value):
            raise ValueError("Valor deve ser decimal com até duas casas, ponto como separador")
        amount = Decimal(value)
    elif isinstance(value, Decimal):
        amount = value
    else:
        # ValueError (não TypeError): o Pydantic só converte ValueError em ValidationError.
        raise ValueError("Valor monetário deve ser texto ou Decimal, nunca número binário")  # noqa: TRY004
    try:
        if not amount.is_finite() or amount != amount.quantize(CENT) or abs(amount) >= LIMIT:
            raise ValueError("Valor fora do formato NUMERIC(18,2)")
    except InvalidOperation as error:
        raise ValueError("Valor fora do formato NUMERIC(18,2)") from error
    quantized = amount.quantize(CENT)
    return Decimal("0.00") if quantized.is_zero() else quantized


def amount_text(value: Decimal | None) -> str | None:
    return None if value is None else f"{value:f}"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


FACT_FIELDS = ("pa", "metric", "originAt", "originSource")
# SPEC 02D (ADR 013): forma oficial do fato. Documento e financeiro são tudo-ou-nada; o itemKey é o composto of1.
DOCUMENT_FIELDS = ("origem", "documento", "documentKey")
FINANCIAL_FIELDS = ("tipo", "numeroDarf", "sequencial", "perspective")
OFFICIAL_COMMON = ("sourcePointer", "valueSource", "attributes")
OFFICIAL_FIELDS = (*DOCUMENT_FIELDS, *FINANCIAL_FIELDS, *OFFICIAL_COMMON)
AttributeKey = Literal["emissao", "registro", "dataArrecadacao", "vencimento", "chaveDFE", "niAdquirente",
                       "niContribuinte", "niFornecedor"]
# SPEC 02G: união da tabela 5.1 anterior com a das páginas 1.5 (11/12/2026). O arquivo novo é validado só pelo schema
# vigente (rfb_oficial); a fronteira e o CHECK do banco (migration 202612190001) aceitam a união para que os fatos
# já gravados com códigos retirados continuem válidos. Mesma lista em apps/persistence/src/coverage.ts.
ORIGENS = frozenset({0, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 50, 51, 52, 53, 54, 55, 56})
DOCUMENTOS = frozenset({55, 57, 62, 63, 64, 65, 66, 67, 83, 91, 92, 93, 94, 97, 98})
PERSPECTIVE_OF = {"PAGAMENTOS": "CONTRIBUINTE", "RECOLHIMENTOS": "ADQUIRENTE"}


def utc_text(value: datetime) -> str:
    """Instante em UTC com sufixo Z (o banco guarda timestamptz; o fuso original não é fato)."""
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


class BatchItemIn(_Strict):
    ordinal: StrictInt = Field(ge=1, le=2_147_483_647)
    key: StrictStr = Field(min_length=1, max_length=128)
    amount: Decimal | None
    # SPEC 02C: campos de fato (todos ou nenhum).
    pa: StrictStr | None = Field(default=None, pattern=PA_PATTERN)
    metric: StrictStr | None = Field(default=None, pattern=r"^[A-Z_]{1,32}$")
    originAt: AwareDatetime | None = None
    originSource: Literal["ATUALIZADO_EM", "GERADO_EM"] | None = None
    # SPEC 02D: campos oficiais (opcionais; lote antigo continua idêntico).
    origem: StrictInt | None = None
    documento: StrictInt | None = None
    documentKey: StrictStr | None = Field(default=None, min_length=1, max_length=100)
    tipo: Literal[1, 2] | None = None
    numeroDarf: StrictStr | None = Field(default=None, pattern=r"^[0-9]{17}$")
    sequencial: StrictInt | None = Field(default=None, ge=1, le=99_999_999)
    perspective: Literal["CONTRIBUINTE", "ADQUIRENTE"] | None = None
    sourcePointer: StrictStr | None = Field(default=None, pattern=r"^(/[A-Za-z0-9_-]{1,64}){1,16}$", max_length=160)
    valueSource: Literal["INFORMADO", "OMITIDO_ZERO"] | None = None
    attributes: dict[AttributeKey, Annotated[StrictStr, Field(min_length=1, max_length=100)]] | None = None

    @field_validator("amount", mode="before")
    @classmethod
    def _parse_amount(cls, value: Any) -> Decimal | None:
        return parse_amount(value)

    @model_validator(mode="after")
    def _fact_fields(self) -> "BatchItemIn":
        present = [getattr(self, name) is not None for name in FACT_FIELDS]
        if any(present) and not all(present):
            raise ValueError("Campos de fato são todos ou nenhum")
        if all(present):
            if self.metric not in ALL_METRICS:
                raise ValueError("Métrica desconhecida")
            if self.amount is None:
                raise ValueError("Fato sem valor")
        if any(getattr(self, name) is not None for name in OFFICIAL_FIELDS):
            if not all(present):
                raise ValueError("Campos oficiais só acompanham fatos")
            self._official_form()
        return self

    def _official_form(self) -> None:
        document = [getattr(self, name) is not None for name in DOCUMENT_FIELDS]
        financial = [getattr(self, name) is not None for name in FINANCIAL_FIELDS]
        if not all(getattr(self, name) is not None for name in OFFICIAL_COMMON):
            raise ValueError("Fato oficial incompleto")
        if all(document) and not any(financial):
            if self.origem not in ORIGENS or self.documento not in DOCUMENTOS:
                raise ValueError("Origem ou documento fora do dicionário oficial")
            expected = f"of1:{self.origem}:{self.documento}:{self.documentKey}"
        elif all(financial) and not any(document):
            if self.valueSource != "INFORMADO":
                raise ValueError("Financeiro não omite valores")
            expected = f"of1:{self.tipo}:{self.numeroDarf}:{self.sequencial}"
        else:
            raise ValueError("Fato oficial com forma mista")
        if self.__dict__["key"] != expected:
            raise ValueError("itemKey diverge da identidade oficial")
        if self.valueSource == "OMITIDO_ZERO" and self.amount != Decimal("0.00"):
            raise ValueError("OMITIDO_ZERO exige valor zero")

    @property
    def is_official(self) -> bool:
        return self.valueSource is not None

    @property
    def is_fact(self) -> bool:
        return self.pa is not None

    @field_serializer("amount")
    def _serialize_amount(self, value: Decimal | None) -> str | None:
        return amount_text(value)

    @field_serializer("originAt")
    def _serialize_origin(self, value: datetime | None) -> str | None:
        return None if value is None else utc_text(value)


def _reference(value: str | None) -> str | None:
    if value is not None and ".." in value:
        raise ValueError("Referência inválida")
    return value


class CoverageDeclarationIn(_Strict):
    """Declaração de cobertura RFB enviada com o lote (ADR 008). COMPLETA exige baseline revisado identificado."""

    state: Literal["COMPLETA", "PARCIAL", "INDETERMINADA"]
    reasons: list[Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,64}$")]] = Field(min_length=1, max_length=8)
    rulesVersion: StrictStr = Field(pattern=r"^[A-Za-z0-9._-]{1,32}$")
    baselineRef: Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),
                           AfterValidator(_reference)] | None
    reviewer: Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")] | None
    basedOnSeq: Annotated[StrictInt, Field(ge=1, le=2_147_483_647)] | None

    @model_validator(mode="after")
    def _consistent(self) -> "CoverageDeclarationIn":
        if len(set(self.reasons)) != len(self.reasons):
            raise ValueError("Motivo repetido")
        if self.state == "COMPLETA" and (self.baselineRef is None or self.reviewer is None):
            raise ValueError("COMPLETA exige baseline e revisor")
        return self


# ---- SPEC 02H · histórico tipado (arquivo registro a registro, paridade conferida pela persistência) ----

Valor = Annotated[Decimal | None, BeforeValidator(parse_amount), PlainSerializer(amount_text)]
ValorObrigatorio = Annotated[Decimal, BeforeValidator(parse_amount), PlainSerializer(amount_text)]
Pointer = Annotated[StrictStr, Field(pattern=r"^(/[A-Za-z0-9_-]{1,64}){1,16}$", max_length=160)]
Ordinal = Annotated[StrictInt, Field(ge=1, le=2_147_483_647)]
Instante = Annotated[StrictStr, Field(min_length=10, max_length=40)]
Ni14 = Annotated[StrictStr, Field(pattern=r"^[0-9]{14}$")]
VALORES_DO_FEED: dict[str, tuple[tuple[str, bool], ...]] = {
    "DEBITOS": (("apurado", True), ("saldoDevedor", True), ("extinto", False), ("excedente", False),
                ("inexigivel", False), ("suspenso", False), ("pgtoAntecipado", False)),
    "CREDITOS": (("apurado", True), ("aApropriar", False), ("apropriado", False), ("utilizado", False),
                 ("saldoCredor", True), ("excedente", False), ("inapropriavel", False), ("suspenso", False),
                 ("prescrito", False), ("inutilizavel", False), ("restabelecido", False),
                 ("pedidoRessarcimento", False)),
}


class DocumentoHistIn(_Strict):
    ordinal: Ordinal
    pa: StrictStr = Field(pattern=PA_PATTERN)
    origem: StrictInt
    documento: StrictInt
    chave: StrictStr = Field(min_length=1, max_length=100)
    emissao: Instante
    registro: Instante
    atualizacao: Instante
    sourcePointer: Pointer
    valores: dict[StrictStr, Valor]


class ComposicaoHistIn(_Strict):
    ordinal: Ordinal
    sequencial: StrictInt = Field(ge=1, le=99_999_999)
    pa: StrictStr = Field(pattern=PA_PATTERN)
    vencimento: Instante
    niContribuinte: Ni14 | None
    niFornecedor: Ni14 | None
    chaveDfe: Annotated[StrictStr, Field(min_length=1, max_length=100)] | None
    principal: ValorObrigatorio
    multa: ValorObrigatorio
    juros: ValorObrigatorio
    total: ValorObrigatorio
    sourcePointer: Pointer


class DarfHistIn(_Strict):
    ordinal: Ordinal
    dataArrecadacao: StrictStr = Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    numeroDarf: StrictStr = Field(pattern=r"^[0-9]{17}$")
    tipo: Literal[1, 2]
    niAdquirente: Ni14 | None
    niContribuinte: Ni14 | None
    sourcePointer: Pointer
    composicao: list[ComposicaoHistIn] = Field(min_length=1)


class HistoricoIn(_Strict):
    """Arquivo registro a registro (SPEC 02H). niConsumidor pode ser CPF: nunca logar nem expor."""

    tiqueteSolicitacao: StrictStr = Field(min_length=1, max_length=128)
    ni: StrictStr = Field(pattern=r"^[0-9]{8}$")
    niInformado: StrictStr = Field(pattern=r"^([0-9]{8}|[0-9]{14})$")
    niConsumidor: StrictStr = Field(pattern=r"^([0-9]{11}|[0-9]{14})$", repr=False)
    geradoEm: Instante
    registros: list[DocumentoHistIn] | list[DarfHistIn] = Field(max_length=MAX_ITEMS)

    @model_validator(mode="after")
    def _ni(self) -> "HistoricoIn":
        if self.niInformado[:8] != self.ni:
            raise ValueError("niInformado diverge da raiz")
        return self


class SourceBatchIn(_Strict):
    requestId: UUID
    environment: Environment
    baseCnpj: BaseCnpj
    origin: Origin
    sha256: Sha256
    schemaVersion: StrictStr = Field(min_length=1, max_length=32)
    generatedAt: AwareDatetime
    recordCount: StrictInt = Field(ge=0, le=2_147_483_647)
    rawRef: RawRef | None = None
    rawBytes: RawBytes | None = None
    items: list[BatchItemIn] = Field(default_factory=list, max_length=MAX_ITEMS)
    coverage: CoverageDeclarationIn | None = None
    # SPEC 02H: escrita dupla (EAV + tipado) na mesma transação; ausente = corpo idêntico ao anterior.
    historico: HistoricoIn | None = None

    @model_validator(mode="after")
    def _unique_ordinals(self) -> "SourceBatchIn":
        if len({item.ordinal for item in self.items}) != len(self.items):
            raise ValueError("Ordinal repetido no lote")
        facts = [item for item in self.items if item.is_fact]
        if facts and len(facts) != len(self.items):
            raise ValueError("Lote mistura itens com e sem fatos")
        if facts and self.coverage is None:
            raise ValueError("Lote com fatos exige declaração de cobertura")
        if self.coverage is not None and self.items and not facts:
            raise ValueError("Declaração de cobertura só acompanha fatos")
        feed = self.origin.removeprefix("RFB_")
        if any(FEED_OF_METRIC[item.metric] != feed for item in facts):  # type: ignore[index]
            raise ValueError("Métrica de outro feed")
        for item in facts:
            if item.documentKey is not None and feed not in ("DEBITOS", "CREDITOS"):
                raise ValueError("Fato de documento em feed financeiro")
            if item.tipo is not None and PERSPECTIVE_OF.get(feed) != item.perspective:
                raise ValueError("Fato financeiro em feed ou perspectiva incoerente")
            if item.tipo == 2 and feed == "RECOLHIMENTOS":
                raise ValueError("Recolhimento só admite tipo 1")
        identities = {(item.__dict__["key"], item.pa, item.metric) for item in facts}
        if len(identities) != len(facts):
            raise ValueError("DUPLICATE_FACT_KEY: mesma chave, PA e métrica repetidas no lote")
        if self.historico is not None:
            self._historico_do_feed(feed, self.historico)
        return self

    def _historico_do_feed(self, feed: str, historico: HistoricoIn) -> None:
        if self.coverage is None:
            raise ValueError("Histórico exige a declaração de cobertura")
        documentos = feed in VALORES_DO_FEED
        for registro in historico.registros:
            if isinstance(registro, DocumentoHistIn) != documentos:
                raise ValueError("Forma do histórico incoerente com o feed")
            if isinstance(registro, DocumentoHistIn):
                colunas = VALORES_DO_FEED[feed]
                if set(registro.valores) != {name for name, _ in colunas}:
                    raise ValueError("Valores do histórico incoerentes com o feed")
                if any(required and registro.valores[name] is None for name, required in colunas):
                    raise ValueError("Valor obrigatório ausente no histórico")

    def payload(self) -> dict[str, Any]:
        data = self.model_dump(mode="json")
        optional = (*FACT_FIELDS, *OFFICIAL_FIELDS)
        data["items"] = [
            {name: value for name, value in item.items() if name not in optional or value is not None}
            for item in data["items"]
        ]
        omit = {"rawRef", "rawBytes", "coverage", "historico"}
        return {key: value for key, value in data.items() if not (key in omit and value is None)}


class SapImportIn(_Strict):
    environment: Environment
    baseCnpj: BaseCnpj
    layoutVersion: LayoutVersion
    sha256: Sha256
    rawRef: RawRef | None = None
    rawBytes: RawBytes | None = None

    def payload(self) -> dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class BatchRegistration(_Out):
    id: str
    environment: Environment
    baseCnpj: str
    origin: Origin
    sha256: str
    version: int
    created: bool
    itemCount: int


class SourceBatchOut(_Out):
    id: str
    requestId: str
    environment: Environment
    baseCnpj: str
    origin: Origin
    sha256: str
    version: int
    schemaVersion: str
    generatedAt: datetime
    capturedAt: datetime
    recordCount: int
    rawRef: str | None = None
    rawBytes: int | None = None
    itemCount: int


class SourceBatchPage(_Out):
    batches: list[SourceBatchOut]
    nextAfterVersion: int | None


class BatchItemOut(_Out):
    ordinal: int
    key: StrictStr
    amount: Decimal | None

    @field_validator("amount", mode="before")
    @classmethod
    def _parse_amount(cls, value: Any) -> Decimal | None:
        return parse_amount(value)


class BatchItemPage(_Out):
    items: list[BatchItemOut]
    nextAfterOrdinal: int | None


class SapImportOut(_Out):
    id: str
    environment: Environment
    baseCnpj: str
    layoutVersion: str
    sha256: str
    version: int
    rawRef: str | None = None
    rawBytes: int | None = None
    capturedAt: datetime
    created: bool | None = None


class SapImportPage(_Out):
    imports: list[SapImportOut]
    nextAfterVersion: int | None
