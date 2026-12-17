"""SPEC 06G · código HTTP da última resposta da Receita e motivo fechado de cada passo.

Mesma lista em TypeScript (`apps/persistence/src/rfbEvents.ts`), no CHECK da migration `202612180001_rfb_http` e no
schema da tela. Nunca carrega corpo, cabeçalho, URL, token, raiz, CNPJ ou tíquete: só um inteiro 100..599 e um código.
"""
from typing import Annotated, Any, Literal

from pydantic import Field, StrictInt

MOTIVOS = (
    "TIMEOUT", "TRANSPORTE", "RESPOSTA_INVALIDA", "HTTP_INESPERADO", "SEM_TIQUETE", "SITUACAO_DESCONHECIDA",
    "TICKET_CONFLICT", "REIVINDICADA", "OBJETO_HTTP",
)
Motivo = Literal[
    "TIMEOUT", "TRANSPORTE", "RESPOSTA_INVALIDA", "HTTP_INESPERADO", "SEM_TIQUETE", "SITUACAO_DESCONHECIDA",
    "TICKET_CONFLICT", "REIVINDICADA", "OBJETO_HTTP",
]
HTTP_MIN, HTTP_MAX = 100, 599
HttpStatus = Annotated[StrictInt, Field(ge=HTTP_MIN, le=HTTP_MAX)]


def http_status(value: Any) -> int | None:
    """Inteiro 100..599 ou None (bool, texto e fora da faixa viram None)."""
    return value if type(value) is int and HTTP_MIN <= value <= HTTP_MAX else None


def motivo(value: Any) -> str | None:
    return value if isinstance(value, str) and value in MOTIVOS else None


def http_fields(status: Any, reason: Any) -> dict[str, Any]:
    """Campos opcionais para a persistência; nulo não vai."""
    fields: dict[str, Any] = {}
    if http_status(status) is not None:
        fields["httpStatus"] = status
    if motivo(reason) is not None:
        fields["motivo"] = reason
    return fields
