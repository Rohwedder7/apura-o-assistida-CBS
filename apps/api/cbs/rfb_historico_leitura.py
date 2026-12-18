"""Contrato estrito da agregação e da lista tipadas do histórico da Receita (SPEC 04E · S1/S2).

`POST /internal/v1/rfb-history/aggregate` e `/rows` do serviço de persistência. A FastAPI monta só a especificação
fechada (enums de medida, dimensão, filtro, ordenação e conflito, e o corte); o SQL é da persistência. Modelos com
`extra="forbid"`: campo inesperado (NI, tíquete, `rawRef`, hash de valor) é recusado e vira `FonteIndisponivel` em
quem consome. Dinheiro chega como string decimal (`numeric(18,2)`) e vira `Decimal`; `None` nunca vira zero aqui.
"""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from cbs.rfb_feeds import PA_PATTERN
from cbs.rfb_oficial import DOCUMENT_METRICS, HISTORICO_COLUNA

Uuid = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
Hex64 = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Valor = Annotated[str, StringConstraints(pattern=r"^-?\d{1,16}\.\d{2}$")]
Medida = Annotated[str, StringConstraints(pattern=r"^(DEBITO|CREDITO)_[A-Z_]{1,40}$")]
Coluna = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z]{1,32}$")]
FeedDocumento = Literal["DEBITOS", "CREDITOS"]
EscritaPor = Literal["INGESTAO", "REPROCESSAMENTO", "BACKFILL"]

MEDIDAS: dict[str, tuple[str, ...]] = {feed: tuple(metric for _, metric, _ in regras)
                                       for feed, regras in DOCUMENT_METRICS.items()}
COLUNAS: dict[str, tuple[str, ...]] = {feed: tuple(HISTORICO_COLUNA[metric] for metric in medidas)
                                       for feed, medidas in MEDIDAS.items()}


class _Estrito(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class LoteAgregado(_Estrito):
    loteId: Uuid
    versao: int = Field(ge=1)
    escritaPor: EscritaPor
    registros: int = Field(ge=1)


class CoberturaHistorico(_Estrito):
    """Cobertura do HISTÓRICO TIPADO (não a cobertura fiscal): lote oficial com fato no PA e sem histórico."""

    lotesOficiais: int = Field(ge=0)
    semHistorico: int = Field(ge=0)
    loteIdsSemHistorico: list[Uuid] = Field(max_length=100)


class Conflitos(_Estrito):
    registros: int = Field(ge=0)
    documentos: int = Field(ge=0)


class GrupoAgregado(_Estrito):
    chave: int
    total: dict[Medida, Valor | None]
    informados: dict[Medida, int]
    semValor: dict[Medida, int]
    registros: int = Field(ge=0)
    documentos: int = Field(ge=0)


class Agregacao(_Estrito):
    corte: AwareDatetime
    cobertura: CoberturaHistorico
    total: dict[Medida, Valor | None]
    informados: dict[Medida, int]
    semValor: dict[Medida, int]
    registros: int = Field(ge=0)
    documentos: int = Field(ge=0)
    conflitos: Conflitos
    lotes: list[LoteAgregado]
    grupos: list[GrupoAgregado] | None = None

    def valor(self, medida: str) -> Decimal | None:
        texto = self.total.get(medida)
        return None if texto is None else Decimal(texto)


class RegistroTipado(_Estrito):
    itemKey: Annotated[str, StringConstraints(min_length=1, max_length=128)]
    pa: Annotated[str, StringConstraints(pattern=PA_PATTERN)]
    origem: int
    documento: int
    chave: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    emissao: AwareDatetime
    registro: AwareDatetime
    atualizacao: AwareDatetime
    knownAt: AwareDatetime
    sourcePointer: Annotated[str, StringConstraints(min_length=1, max_length=160)]
    loteId: Uuid
    loteSha256: Hex64
    loteVersao: int = Field(ge=1)
    loteCapturedAt: AwareDatetime
    escritaPor: EscritaPor
    valores: dict[Coluna, Valor | None]
    conflitoVersao: bool
    documentoEmConflito: bool


class PaginaTipada(_Estrito):
    corte: AwareDatetime
    registros: list[RegistroTipado]
    nextCursor: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,512}$")] | None


# ---- SPEC 05K · vínculos chave de acesso -> fornecedor pelos recolhimentos (somente leitura) ----

Ni14 = Annotated[str, StringConstraints(pattern=r"^[0-9]{14}$")]


class VinculoFornecedor(_Estrito):
    chave: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    fornecedores: list[Ni14] = Field(min_length=1, max_length=100)


class CoberturaVinculos(_Estrito):
    """Lotes oficiais RECOLHIMENTOS até o corte e quantos ainda não têm histórico tipado."""

    lotesOficiais: int = Field(ge=0)
    semHistorico: int = Field(ge=0)


class PaginaVinculos(_Estrito):
    corte: AwareDatetime
    links: list[VinculoFornecedor] = Field(max_length=1000)
    nextCursor: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,512}$")] | None
    cobertura: CoberturaVinculos
