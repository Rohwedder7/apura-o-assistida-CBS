"""Envelope de erro e correlationId de /api/v1/ (SPEC 02A, ADR 006).

Toda resposta sob /api/v1/ leva X-Correlation-Id. Erros saem como {code, message (pt-BR), correlationId, retryable}
(+ nextEligibleAt só em QUOTA_EXHAUSTED e quantidade só em CHAVE_NAO_COMPARAVEL), inclusive 401/403/404/405 e
validação. Rotas legadas /api/... mantêm {"detail"}. Nada recebido é ecoado: o código vem do catálogo de
cbs.jobs (ou das recusas da SPEC 04D) e o correlationId só é aceito no formato seguro.
"""
import uuid
from datetime import datetime

from fastapi import Request
from fastapi.responses import JSONResponse

from cbs.jobs import PublicJobError, public_error, safe_correlation
from cbs.observability import set_correlation

V1_PREFIX = "/api/v1/"
STATUS_CODES = {
    401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED", 409: "INTERNAL",
    422: "INVALID", 503: "SERVICE_UNAVAILABLE",
}
# SPEC 04D · recusas da tratativa e do fechamento. Só a API as emite, então ficam fora do catálogo de jobs; nenhuma se resolve repetindo.
MENSAGENS_04D = {
    "CASO_NAO_ENCONTRADO": "Tratativa não encontrada para este resultado.",
    "REVISAO_CONFLITANTE": "Outra pessoa registrou antes. Recarregue o histórico e confira antes de enviar.",
    "LIMITE_EVENTOS": "Este documento atingiu o limite de 200 registros de tratativa.",
    "TRANSICAO_INVALIDA": "Este registro não é possível na situação atual da tratativa.",
    "AUTOR_NAO_PODE_ACEITAR": "Você propôs esta justificativa. O aceite precisa ser de outra pessoa com acesso de Operação a "
                              "esta empresa.",
    "REVISOR_SEM_VINCULO": "Para aceitar ou reabrir, é preciso ter acesso de Operação concedido nesta empresa. Peça a um "
                           "administrador.",
    "VALORES_ALTERADOS": "Os valores desta execução são diferentes dos citados na proposta. Registre Em análise e proponha "
                         "de novo.",
    "EVIDENCIA_OBRIGATORIA": "Informe a referência da evidência para propor a justificativa.",
    # Fechamento da execução (04D-3).
    "FECHAMENTO_BLOQUEADO": "Esta execução ainda tem pendências que impedem o fechamento. Recarregue e confira.",
    "FECHAMENTO_CONFLITANTE": "A tratativa mudou depois que você abriu esta tela. Recarregue e confira.",
    "EXECUCAO_JA_FECHADA": "Esta execução já foi fechada.",
    "FECHAMENTO_SEM_VINCULO": "Para fechar, é preciso ter acesso de Operação concedido nesta empresa.",
}


def is_v1(path: str) -> bool:
    return path.startswith(V1_PREFIX) or path == V1_PREFIX.rstrip("/")


def assign_correlation(request: Request) -> str:
    """Aceita X-Correlation-Id no formato ^[A-Za-z0-9._:-]{1,64}$; senão gera um UUID. Guarda no escopo."""
    value = safe_correlation(request.headers.get("x-correlation-id")) or str(uuid.uuid4())
    request.state.correlation_id = value
    # SPEC 06F-3: o mesmo id segue para a persistência (Persistence._call) e para os eventos e logs da requisição.
    set_correlation(value)
    return value


def correlation_of(request: Request) -> str:
    value = getattr(request.state, "correlation_id", None)
    return value if isinstance(value, str) else assign_correlation(request)


def error_response(
    request: Request, status: int, code: str, next_eligible_at: datetime | None = None,
    headers: dict[str, str] | None = None, quantidade: int | None = None,
) -> JSONResponse:
    correlation = correlation_of(request)
    if code in MENSAGENS_04D:
        error = PublicJobError(code=code, message=MENSAGENS_04D[code], correlationId=correlation, retryable=False)
    else:
        error = public_error(code, correlation)
    content: dict[str, object] = {
        "code": error.code, "message": error.message, "correlationId": correlation, "retryable": error.retryable,
    }
    if error.code == "QUOTA_EXHAUSTED" and next_eligible_at is not None:
        content["nextEligibleAt"] = next_eligible_at.isoformat().replace("+00:00", "Z")
    if error.code == "CHAVE_NAO_COMPARAVEL" and quantidade is not None:
        content["quantidade"] = quantidade
    return JSONResponse(content, status_code=status, headers={**(headers or {}), "X-Correlation-Id": correlation})


def status_code_error(request: Request, status: int) -> JSONResponse:
    return error_response(request, status, STATUS_CODES.get(status, "INTERNAL"))
