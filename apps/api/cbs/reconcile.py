from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from enum import StrEnum

ZERO = Decimal("0.00")


class Status(StrEnum):
    CONCILIADO = "conciliado"
    DIVERGENTE = "divergente"
    SO_RECEITA = "so_receita"
    SO_SAP = "so_sap"
    COBERTURA_PENDENTE = "cobertura_pendente"


@dataclass(frozen=True)
class Row:
    chave: str
    receita: Decimal | None
    sap: Decimal | None
    delta: Decimal | None
    status: Status


def reconcile(
    receita: Iterable[tuple[str, Decimal]],
    sap: Iterable[tuple[str, Decimal]],
    *,
    complete: bool,
) -> list[Row]:
    """Compara uma fatia demo já normalizada de uma matriz, PA e métrica."""

    def unique(records: Iterable[tuple[str, Decimal]]) -> dict[str, Decimal]:
        indexed: dict[str, Decimal] = {}
        for key, amount in records:
            if key in indexed:
                raise ValueError("Chave repetida na fatia; valide granularidade e composição")
            if not amount.is_finite() or amount.quantize(Decimal("0.01")) != amount:
                raise ValueError("Valor inválido para moeda")
            indexed[key] = amount
        return indexed

    source = unique(receita)
    internal = unique(sap)
    result = []
    for key in sorted(source.keys() | internal.keys()):
        left, right = source.get(key), internal.get(key)
        if left is not None and right is not None:
            delta = right - left
            status = Status.CONCILIADO if delta == ZERO else Status.DIVERGENTE
        elif not complete:
            delta = None
            status = Status.COBERTURA_PENDENTE
        elif left is None:
            delta = None
            status = Status.SO_SAP
        else:
            delta = None
            status = Status.SO_RECEITA
        result.append(Row(key, left, right, delta, status))
    return result
