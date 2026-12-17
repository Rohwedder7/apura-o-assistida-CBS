"""SPEC 06F-3 (ADR 018 D6) · correlationId por contexto e log técnico em JSON com lista permitida.

- `assign_correlation` (envelope) define o correlationId da requisição; o worker define o do job depois do claim e o
  restaura no `finally`. `Persistence._call` usa o do contexto quando não recebe um explícito, então o mesmo id chega
  à persistência e aos eventos (`RfbEvent`).
- `log_event(logger, level, event, **fields)` escreve UMA linha JSON. Só entram as chaves de `PATTERNS`, cada uma
  conferida pelo seu padrão; o resto é descartado (nunca truncado). Sem mensagem de exceção, corpo, payload, raiz,
  CNPJ, token, ticket, host ou URL. Escrever o log nunca lança: a falha do log não pode mudar o que o worker ou a API
  fazem (inclusive as requisições à Receita).

Fora desta fatia (declarado na SPEC 06F-3): `sap_worker`, `rfb_simulator` e `relatorios_api` mantêm o log anterior.
"""
import json
import logging
import re
from contextvars import ContextVar, Token
from typing import Any

CORRELATION = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_EVENT = re.compile(r"^[a-z0-9_]{1,64}$")
MAX_VERSION = 2_147_483_647

PATTERNS: dict[str, re.Pattern[str]] = {
    "action": re.compile(r"^[a-z0-9_]{1,64}$"),
    # Começa por letra: um código só de dígitos poderia ser uma raiz de CNPJ.
    "code": re.compile(r"^[A-Z][A-Z0-9_]{0,63}$"),
    "job": _UUID,
    "operation": re.compile(r"^[a-z0-9_]{1,64}$"),
    "correlationId": CORRELATION,
    "ambiente": re.compile(r"^(demo|homologacao|producao)$"),
    "feed": re.compile(r"^(DEBITOS|CREDITOS|PAGAMENTOS|RECOLHIMENTOS)$"),
    "change": re.compile(r"^(SEED|AMBIENTE|ENDERECOS|HOST_AUTORIZADO|HOST_REVOGADO)$"),
    "tipo": re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$"),
    "lote": _UUID,
}
# `versao` é inteiro (1..2^31-1), conferido à parte.
ALLOWED_KEYS = frozenset({*PATTERNS, "versao"})

_correlation: ContextVar[str | None] = ContextVar("cbs_correlation_id", default=None)


def current_correlation() -> str | None:
    """correlationId do contexto atual (requisição da API ou job do worker); None fora deles."""
    value = _correlation.get()
    return value if isinstance(value, str) and CORRELATION.fullmatch(value) else None


def set_correlation(value: Any) -> Token[str | None]:
    """Define o correlationId do contexto (valor fora do formato = nenhum). Devolve o token para `reset_correlation`."""
    return _correlation.set(value if isinstance(value, str) and CORRELATION.fullmatch(value) else None)


def reset_correlation(token: Token[str | None]) -> None:
    _correlation.reset(token)


_job: ContextVar[str | None] = ContextVar("cbs_job_id", default=None)


def current_job() -> str | None:
    """SPEC 06G: jobId do passo atual do worker (vai ao desfecho do token); None fora de um job."""
    value = _job.get()
    return value if isinstance(value, str) and _UUID.fullmatch(value) else None


def set_job(value: Any) -> Token[str | None]:
    """Define o jobId do contexto (fora do formato = nenhum). Devolve o token para `reset_job`."""
    return _job.set(value if isinstance(value, str) and _UUID.fullmatch(value) else None)


def reset_job(token: Token[str | None]) -> None:
    _job.reset(token)


def _allowed(key: str, value: Any) -> bool:
    if key == "versao":
        return type(value) is int and 1 <= value <= MAX_VERSION
    pattern = PATTERNS.get(key)
    return pattern is not None and isinstance(value, str) and pattern.fullmatch(value) is not None


def log_event(logger: logging.Logger, level: int, event: str, **fields: Any) -> None:
    """Uma linha JSON `{"event": ..., campos permitidos}`; correlationId do contexto quando não informado."""
    try:
        if not isinstance(event, str) or not _EVENT.fullmatch(event):
            return
        if "correlationId" not in fields:
            fields["correlationId"] = current_correlation()
        entry: dict[str, Any] = {"event": event}
        for key, value in fields.items():
            if key in ALLOWED_KEYS and _allowed(key, value):
                entry[key] = value
        logger.log(level, json.dumps(entry, ensure_ascii=True, separators=(",", ":")))
    except Exception:  # noqa: BLE001, S110 — o log é acessório: nunca muda o desfecho de quem chamou
        pass
