"""Contrato SAP `sap-rel-1` dos relatórios (SPEC 05H, ADR 014). Puro: sem rede, banco ou relógio.

Uma linha por item de documento: chave de acesso (44 dígitos, texto), número da NF (texto), tipo de operação
(ENTRADA = crédito e fornecedor; SAIDA = débito e cliente), CNPJ do parceiro (texto ou null), valor CBS e, só em
ENTRADA, o crédito apropriado. Dinheiro chega como texto decimal e vira `Decimal` por `parse_amount`; número binário
é recusado. Ausente (`creditoApropriado` omitido ou null) é diferente de `"0.00"`.

Recusa o lote inteiro: crédito apropriado em SAIDA ou sem `colunaApropriacao` no layout, e o mesmo `itemId` em
documentos distintos. O mesmo `itemId` repetido no mesmo documento é aceito e vira AMBIGUO na conciliação.

Não há rota de upload: o contrato é lido por um adaptador (`FonteSap`). O layout SAP real e a homologação da coluna de
apropriação são pendências da fase de upload.
"""
import hashlib
import json
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, Protocol

from pydantic import AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field, StrictStr, model_validator

from cbs.batches import BaseCnpj, parse_amount
from cbs.rfb_feeds import PA_PATTERN

LAYOUT = "sap-rel-1"
MAX_LINHAS = 100_000
TipoOperacao = Literal["ENTRADA", "SAIDA"]
Abrangencia = Literal["COMPLETA", "INCOMPLETA"]


def _valor(value: Any) -> Decimal:
    amount = parse_amount(value)
    if amount is None:
        raise ValueError("Valor CBS obrigatório")
    return amount


def _opcional(value: Any) -> Decimal | None:
    return parse_amount(value)


def _instante(value: Any) -> Any:
    if not isinstance(value, str | datetime):
        raise ValueError("Corte deve ser instante ISO 8601 com fuso")  # noqa: TRY004 - o Pydantic só converte ValueError
    return value


Valor = Annotated[Decimal, BeforeValidator(_valor)]
ValorOpcional = Annotated[Decimal | None, BeforeValidator(_opcional)]
Corte = Annotated[AwareDatetime, BeforeValidator(_instante)]
ChaveAcesso = Annotated[StrictStr, Field(pattern=r"^[0-9]{44}$")]
NumeroNf = Annotated[StrictStr, Field(pattern=r"^[0-9]{1,9}$")]
Cnpj = Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{12}[0-9]{2}$")]
ItemId = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._:-]{1,128}$")]
Pa = Annotated[StrictStr, Field(pattern=PA_PATTERN)]


class _Modelo(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ColunaApropriacao(_Modelo):
    significado: Literal["CREDITO_APROPRIADO_CBS"]
    # Só existe a coluna sintética; a homologação da coluna real é pendência do upload.
    homologacao: Literal["SINTETICA"]


class AbrangenciaLote(_Modelo):
    ENTRADA: Abrangencia
    SAIDA: Abrangencia


class LinhaSap(_Modelo):
    itemId: ItemId
    chaveAcesso: ChaveAcesso
    numeroNf: NumeroNf | None = None
    tipoOperacao: TipoOperacao
    cnpjParceiro: Cnpj | None = None
    valorCbs: Valor
    creditoApropriado: ValorOpcional = None


class LoteSap(_Modelo):
    layout: Literal["sap-rel-1"]
    baseCnpj: BaseCnpj
    pa: Pa
    corte: Corte
    colunaApropriacao: ColunaApropriacao | None
    abrangencia: AbrangenciaLote
    linhas: list[LinhaSap] = Field(max_length=MAX_LINHAS)

    @model_validator(mode="after")
    def _coerente(self) -> "LoteSap":
        documentos: dict[str, tuple[str, str]] = {}
        for linha in self.linhas:
            if linha.creditoApropriado is not None:
                if linha.tipoOperacao != "ENTRADA":
                    raise ValueError("Crédito apropriado só existe em ENTRADA")
                if self.colunaApropriacao is None:
                    raise ValueError("Crédito apropriado informado sem a coluna declarada no layout")
            documento = (linha.tipoOperacao, linha.chaveAcesso)
            if documentos.setdefault(linha.itemId, documento) != documento:
                raise ValueError("Mesmo itemId em documentos distintos")
        return self


class LoteSapCarregado(_Modelo):
    lote: LoteSap
    sha256: str


def ler_lote_sap(data: bytes) -> LoteSapCarregado:
    """Bytes UTF-8 do lote -> lote validado e o SHA-256 dos bytes. Levanta ValueError/ValidationError se inválido.

    Número JSON em campo de dinheiro, chave, NF ou CNPJ é recusado pelo modelo (texto estrito; `parse_amount` só
    aceita texto ou Decimal): dinheiro nunca passa por número binário.
    """
    document = json.loads(data.decode("utf-8"))
    return LoteSapCarregado(lote=LoteSap.model_validate(document), sha256=hashlib.sha256(data).hexdigest())


class FonteSap(Protocol):
    def carregar(self, base_cnpj: str, pa: str) -> LoteSapCarregado | None:
        """Lote do escopo ou None quando nenhum lote foi importado."""
        ...
