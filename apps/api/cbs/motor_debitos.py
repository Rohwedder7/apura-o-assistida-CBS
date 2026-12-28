"""Motor puro de débitos documentais (SPEC 04A-1, ADR 011). Sem rede, banco, relógio ou persistência.

- Full outer join por identidade (PA, natureza, modelo, origem, chave, métrica) dentro do escopo do manifesto.
- Só (DEBITO, DEBITO_APURADO) é comparável; o resto vira NAO_COMPARAVEL com os valores disponíveis.
- Chave de 1 a 100 caracteres (contrato oficial), usada como veio, sem normalizar. Fora de 44 dígitos (04A-2b.5) o
  grupo também é NAO_COMPARAVEL, antes de AMBIGUO e da cobertura: valor na linha, fora dos totais da comparação.
- Item repetido (mesmo itemId no mesmo lado) = AMBIGUO, nunca somado. Vários itens distintos no lado SAP só são somados
  com a regra N:1 injetada no manifesto (`agregacao`); o padrão é desligado (vários itens = AMBIGUO). Vários fatos RFB
  na mesma identidade são sempre AMBIGUO.
- Delta = SAP − RFB em Decimal; null quando não há comparação. Unilateral só com cobertura comprovada dos dois lados
  para o grupo; senão COBERTURA_PENDENTE com o lado observado.
- Ponte: totais elegíveis, soma dos deltas dos pares, unilaterais assinados (+SAP, −RFB); não elegíveis em bloco à parte.
- Hash SHA-256 do JSON canônico (cbs.jobs) de manifesto + resultados; sem runId, instante de execução ou ordem de entrada.
Premissas declaradas e pendentes do Fiscal no ADR 011. É módulo paralelo: cbs/reconcile.py (demo) não muda.
"""
import hashlib
import re
from collections import defaultdict
from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Any, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PrivateAttr,
    StrictBool,
    StrictStr,
    model_validator,
)

from cbs.batches import BaseCnpj, Environment, amount_text, parse_amount
from cbs.coverage import iso_z
from cbs.jobs import canonical_json
from cbs.rfb_feeds import PA_PATTERN

ZERO = Decimal("0.00")
METRICA_COMPARAVEL = "DEBITO_APURADO"
NATUREZA_COMPARAVEL = "DEBITO"
CHAVE_44 = re.compile(r"[0-9]{44}")  # sempre com fullmatch: `$` aceitaria uma quebra de linha no fim


class Status(StrEnum):
    CONCILIADO = "CONCILIADO"
    DIVERGENTE = "DIVERGENTE"
    DENTRO_DA_TOLERANCIA = "DENTRO_DA_TOLERANCIA"
    SO_RECEITA = "SO_RECEITA"
    SO_SAP = "SO_SAP"
    AMBIGUO = "AMBIGUO"
    COBERTURA_PENDENTE = "COBERTURA_PENDENTE"
    NAO_COMPARAVEL = "NAO_COMPARAVEL"


PARES = frozenset({Status.CONCILIADO, Status.DIVERGENTE, Status.DENTRO_DA_TOLERANCIA})
UNILATERAIS = frozenset({Status.SO_SAP, Status.SO_RECEITA})
ELEGIVEIS = PARES | UNILATERAIS
ORDEM_STATUS = {status: indice for indice, status in enumerate(Status)}


def _valor(value: Any) -> Decimal:
    amount = parse_amount(value)
    if amount is None:
        raise ValueError("Valor obrigatório; ausência é representada pela falta do item")
    return amount


def _tolerancia(value: Any) -> Decimal:
    amount = _valor(value)
    if amount < ZERO:
        raise ValueError("Tolerância não pode ser negativa")
    return amount


def _corte(value: Any) -> Any:
    if not isinstance(value, str | datetime):
        raise ValueError("Corte deve ser instante ISO 8601 com fuso")  # noqa: TRY004 - o Pydantic só converte ValueError
    return value


Valor = Annotated[Decimal, BeforeValidator(_valor)]
Tolerancia = Annotated[Decimal, BeforeValidator(_tolerancia)]
Corte = Annotated[AwareDatetime, BeforeValidator(_corte)]
Pa = Annotated[StrictStr, Field(pattern=PA_PATTERN)]
Codigo = Annotated[StrictStr, Field(pattern=r"^[0-9A-Z_]{1,32}$")]
Metrica = Annotated[StrictStr, Field(pattern=r"^[A-Z_]{1,64}$")]
Chave = Annotated[StrictStr, Field(min_length=1, max_length=100)]
Rotulo = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._:-]{1,64}$")]
ItemId = Annotated[StrictStr, Field(pattern=r"^[A-Za-z0-9._:-]{1,128}$")]
Natureza = Literal["DEBITO", "CREDITO", "PAGAMENTO", "RECOLHIMENTO"]
Lado = Literal["RFB", "SAP"]
IdTuple = tuple[str, str, str, str, str, str]


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Escopo(_Model):
    ambiente: Environment
    baseCnpj: BaseCnpj
    pa: Pa


class Identidade(_Model):
    pa: Pa
    natureza: Natureza
    modelo: Codigo
    origem: Codigo
    chave: Chave
    metrica: Metrica

    def tupla(self) -> IdTuple:
        return (self.pa, self.natureza, self.modelo, self.origem, self.chave, self.metrica)


class Item(Identidade):
    itemId: ItemId
    valor: Valor

    def identidade(self) -> Identidade:
        return Identidade(**self.model_dump(exclude={"itemId", "valor"}))


class Manifesto(_Model):
    escopo: Escopo
    corte: Corte
    layout: Rotulo
    regraVersao: Rotulo
    tolerancia: Tolerancia = ZERO
    # Regra de agregação por métrica. Ausente = desligada (padrão de produção). N:1 não aprovada pelo Fiscal (ADR 011).
    agregacao: dict[Metrica, Literal["N1_ITENS_DISTINTOS"]] = Field(default_factory=dict)


class CoberturaGrupo(_Model):
    identidade: Identidade
    comprovada: StrictBool


class CoberturaLado(_Model):
    """Cobertura injetada. Em produção ela vem de cbs.coverage, que hoje nunca é COMPLETA (ADR 008/010)."""

    comprovada: StrictBool
    grupos: list[CoberturaGrupo] = Field(default_factory=list, max_length=100_000)

    _excecoes: dict[IdTuple, bool] = PrivateAttr(default_factory=dict)

    @model_validator(mode="after")
    def _sem_repeticao(self) -> "CoberturaLado":
        excecoes = {grupo.identidade.tupla(): grupo.comprovada for grupo in self.grupos}
        if len(excecoes) != len(self.grupos):
            raise ValueError("Cobertura repetida para o mesmo grupo")
        self._excecoes = excecoes
        return self

    def para(self, chave: IdTuple) -> bool:
        return self._excecoes.get(chave, self.comprovada)


class Cobertura(_Model):
    rfb: CoberturaLado
    sap: CoberturaLado


class Entrada(_Model):
    manifesto: Manifesto
    rfb: list[Item] = Field(max_length=1_000_000)
    sap: list[Item] = Field(max_length=1_000_000)
    cobertura: Cobertura

    @model_validator(mode="after")
    def _coerente(self) -> "Entrada":
        pa = self.manifesto.escopo.pa
        grupos = [*self.cobertura.rfb.grupos, *self.cobertura.sap.grupos]
        if any(item.pa != pa for item in [*self.rfb, *self.sap]) or any(g.identidade.pa != pa for g in grupos):
            raise ValueError("Item ou cobertura fora do PA do escopo")
        for itens in (self.rfb, self.sap):
            identidades: dict[str, IdTuple] = {}
            for item in itens:
                if identidades.setdefault(item.itemId, item.identidade().tupla()) != item.identidade().tupla():
                    raise ValueError("Mesmo itemId em mais de uma identidade")
        return self


# Saída: dinheiro como string decimal com duas casas; ausência como null.


class Parte(_Model):
    itemId: str
    valor: str


class Composicao(_Model):
    rfb: list[Parte]
    sap: list[Parte]


class Resultado(_Model):
    identidade: Identidade
    status: Status
    motivo: str | None
    ladoObservado: Lado | None
    rfb: str | None
    sap: str | None
    delta: str | None
    efeitoPonte: str | None
    composicao: Composicao


class Contagens(_Model):
    grupos: int
    pares: int
    conciliados: int
    divergentes: int
    dentroDaTolerancia: int
    unilaterais: int
    porStatus: dict[str, int]


class BlocoNaoElegivel(_Model):
    """Montantes brutos dos itens fora da ponte. Não são totais: item repetido aparece tantas vezes quanto veio."""

    status: Status
    grupos: int
    itensSap: int
    itensRfb: int
    somaItensSap: str
    somaItensRfb: str


class Ponte(_Model):
    totalSap: str
    totalRfb: str
    diferencaTotais: str
    somaDeltasPares: str
    somaSoSap: str
    somaSoReceita: str
    ponteCalculada: str
    fecha: bool
    naoElegiveis: list[BlocoNaoElegivel]


class ManifestoSaida(_Model):
    escopo: Escopo
    corte: str
    layout: str
    regraVersao: str
    tolerancia: str
    agregacao: dict[str, str]


class Execucao(_Model):
    manifesto: ManifestoSaida
    resultados: list[Resultado]
    contagens: Contagens
    ponte: Ponte
    hash: str


def _texto(value: Decimal) -> str:
    quantized = value.quantize(Decimal("0.01"))
    return amount_text(ZERO if quantized.is_zero() else quantized) or "0.00"


def _opcional(value: Decimal | None) -> str | None:
    return None if value is None else _texto(value)


def _resolver(lado: Lado, itens: list[Item], n1: bool) -> tuple[Decimal | None, str | None]:
    """Valor do lado no grupo, ou o motivo pelo qual não há valor único."""
    if not itens:
        return None, None
    ids = [item.itemId for item in itens]
    if len(set(ids)) != len(ids):
        return None, "ITEM_REPETIDO"
    if len(itens) == 1:
        return itens[0].valor, None
    if lado == "RFB":
        return None, "MULTIPLOS_FATOS_RFB"
    if not n1:
        return None, "MULTIPLOS_ITENS_SEM_REGRA_N1"
    return sum((item.valor for item in itens), ZERO), None


def _partes(itens: list[Item]) -> list[Parte]:
    ordenados = sorted(itens, key=lambda item: (item.itemId, item.valor))
    return [Parte(itemId=item.itemId, valor=_texto(item.valor)) for item in ordenados]


def _motivo_nao_comparavel(identidade: Identidade) -> str | None:
    if identidade.metrica != METRICA_COMPARAVEL:
        return "METRICA_SEM_EQUIVALENCIA"
    if identidade.natureza != NATUREZA_COMPARAVEL:
        return "NATUREZA_SEM_EQUIVALENCIA"
    return None if CHAVE_44.fullmatch(identidade.chave) else "CHAVE_FORA_DO_FORMATO_44"


def _classificar(entrada: Entrada, chave: IdTuple, rfb: list[Item], sap: list[Item]) -> Resultado:
    manifesto = entrada.manifesto
    identidade = (rfb or sap)[0].identidade()
    composicao = Composicao(rfb=_partes(rfb), sap=_partes(sap))

    def linha(status: Status, *, motivo: str | None = None, lado: Lado | None = None,
              valor_rfb: Decimal | None = None, valor_sap: Decimal | None = None,
              delta: Decimal | None = None, efeito: Decimal | None = None) -> Resultado:
        return Resultado(identidade=identidade, status=status, motivo=motivo, ladoObservado=lado,
                         rfb=_opcional(valor_rfb), sap=_opcional(valor_sap), delta=_opcional(delta),
                         efeitoPonte=_opcional(efeito), composicao=composicao)

    motivo = _motivo_nao_comparavel(identidade)
    if motivo:
        unico_rfb = rfb[0].valor if len(rfb) == 1 else None
        unico_sap = sap[0].valor if len(sap) == 1 else None
        return linha(Status.NAO_COMPARAVEL, motivo=motivo, valor_rfb=unico_rfb, valor_sap=unico_sap)

    n1 = manifesto.agregacao.get(identidade.metrica) == "N1_ITENS_DISTINTOS"
    valor_sap, motivo_sap = _resolver("SAP", sap, n1)
    valor_rfb, motivo_rfb = _resolver("RFB", rfb, n1)
    if motivo_sap or motivo_rfb:
        return linha(Status.AMBIGUO, motivo=motivo_sap or motivo_rfb, valor_rfb=valor_rfb, valor_sap=valor_sap)

    if valor_rfb is not None and valor_sap is not None:
        delta = valor_sap - valor_rfb
        if delta == ZERO:
            status = Status.CONCILIADO
        elif abs(delta) <= manifesto.tolerancia:
            status = Status.DENTRO_DA_TOLERANCIA
        else:
            status = Status.DIVERGENTE
        return linha(status, valor_rfb=valor_rfb, valor_sap=valor_sap, delta=delta, efeito=delta)

    cobertura = entrada.cobertura
    comprovada = cobertura.rfb.para(chave) and cobertura.sap.para(chave)
    if valor_sap is not None:
        if not comprovada:
            return linha(Status.COBERTURA_PENDENTE, motivo="COBERTURA_NAO_COMPROVADA", lado="SAP", valor_sap=valor_sap)
        return linha(Status.SO_SAP, valor_sap=valor_sap, efeito=valor_sap)
    if not comprovada:
        return linha(Status.COBERTURA_PENDENTE, motivo="COBERTURA_NAO_COMPROVADA", lado="RFB", valor_rfb=valor_rfb)
    return linha(Status.SO_RECEITA, valor_rfb=valor_rfb, efeito=-valor_rfb)


def _soma(valores: list[str | None]) -> Decimal:
    return sum((Decimal(valor) for valor in valores if valor is not None), ZERO)


def _ponte(resultados: list[Resultado]) -> Ponte:
    elegiveis = [linha for linha in resultados if linha.status in ELEGIVEIS]
    total_sap = _soma([linha.sap for linha in elegiveis])
    total_rfb = _soma([linha.rfb for linha in elegiveis])
    pares = _soma([linha.delta for linha in elegiveis if linha.status in PARES])
    so_sap = _soma([linha.efeitoPonte for linha in elegiveis if linha.status == Status.SO_SAP])
    so_receita = _soma([linha.efeitoPonte for linha in elegiveis if linha.status == Status.SO_RECEITA])
    calculada = pares + so_sap + so_receita
    diferenca = total_sap - total_rfb

    blocos: dict[Status, list[Resultado]] = defaultdict(list)
    for linha in resultados:
        if linha.status not in ELEGIVEIS:
            blocos[linha.status].append(linha)
    nao_elegiveis = [
        BlocoNaoElegivel(
            status=status,
            grupos=len(linhas),
            itensSap=sum(len(linha.composicao.sap) for linha in linhas),
            itensRfb=sum(len(linha.composicao.rfb) for linha in linhas),
            somaItensSap=_texto(_soma([parte.valor for linha in linhas for parte in linha.composicao.sap])),
            somaItensRfb=_texto(_soma([parte.valor for linha in linhas for parte in linha.composicao.rfb])),
        )
        for status, linhas in sorted(blocos.items(), key=lambda par: ORDEM_STATUS[par[0]])
    ]
    return Ponte(
        totalSap=_texto(total_sap), totalRfb=_texto(total_rfb), diferencaTotais=_texto(diferenca),
        somaDeltasPares=_texto(pares), somaSoSap=_texto(so_sap), somaSoReceita=_texto(so_receita),
        ponteCalculada=_texto(calculada), fecha=calculada == diferenca, naoElegiveis=nao_elegiveis,
    )


def _contagens(resultados: list[Resultado]) -> Contagens:
    por_status = {status.value: 0 for status in Status}
    for linha in resultados:
        por_status[linha.status.value] += 1
    return Contagens(
        grupos=len(resultados),
        pares=sum(por_status[status.value] for status in PARES),
        conciliados=por_status[Status.CONCILIADO.value],
        divergentes=por_status[Status.DIVERGENTE.value],
        dentroDaTolerancia=por_status[Status.DENTRO_DA_TOLERANCIA.value],
        unilaterais=sum(por_status[status.value] for status in UNILATERAIS),
        porStatus=por_status,
    )


def _manifesto_saida(manifesto: Manifesto) -> ManifestoSaida:
    return ManifestoSaida(
        escopo=manifesto.escopo, corte=iso_z(manifesto.corte), layout=manifesto.layout,
        regraVersao=manifesto.regraVersao, tolerancia=_texto(manifesto.tolerancia),
        agregacao=dict(sorted(manifesto.agregacao.items())),
    )


def hash_resultado(manifesto: ManifestoSaida, resultados: list[Resultado]) -> str:
    """SHA-256 do JSON canônico de manifesto + resultados ordenados (mesmo codificador dos jobs)."""
    payload = {"manifesto": manifesto.model_dump(mode="json"),
               "resultados": [linha.model_dump(mode="json") for linha in resultados]}
    return hashlib.sha256(canonical_json(payload).encode("utf-8")).hexdigest()


def executar(entrada: Entrada | Mapping[str, Any]) -> Execucao:
    """Classifica os grupos do escopo e monta a ponte. Entrada inválida levanta ValidationError."""
    dados = entrada if isinstance(entrada, Entrada) else Entrada.model_validate(entrada)
    grupos: dict[IdTuple, tuple[list[Item], list[Item]]] = defaultdict(lambda: ([], []))
    for item in dados.rfb:
        grupos[item.identidade().tupla()][0].append(item)
    for item in dados.sap:
        grupos[item.identidade().tupla()][1].append(item)
    resultados = [_classificar(dados, chave, *grupos[chave]) for chave in sorted(grupos)]
    manifesto = _manifesto_saida(dados.manifesto)
    return Execucao(manifesto=manifesto, resultados=resultados, contagens=_contagens(resultados),
                    ponte=_ponte(resultados), hash=hash_resultado(manifesto, resultados))
