import csv
import json
import logging
import os
from collections import Counter
from dataclasses import asdict
from decimal import Decimal
from pathlib import Path
from typing import Literal

import httpx
from fastapi import Depends, FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from cbs import (
    access,
    acessos,
    auth,
    cobertura,
    companies,
    conciliacao,
    dossie_api,
    fechamentos,
    historico_rfb_api,
    importacoes,
    lotes_rfb,
    lotes_sap,
    relatorios_api,
    relatorios_creditos,
    relatorios_fontes,
    rfb_auditoria,
    rfb_configuracao,
    rfb_credenciais,
    rfb_eventos,
    rfb_monitoramento,
    sincronizacoes,
    tratativas,
)
from cbs.envelope import assign_correlation, error_response, is_v1, status_code_error
from cbs.persistence import PersistenceError
from cbs.rawstore import RawStoreError
from cbs.reconcile import ZERO, Status, reconcile


def fixtures_dir(module: Path, configured: str | None) -> Path:
    if configured:
        return Path(configured)
    return module.resolve().parents[3] / "fixtures"




def configure_logging() -> None:
    """SPEC 06F-3: os módulos `cbs.*` escrevem uma linha JSON por evento (cbs.observability.log_event); o handler só
    repassa a mensagem, em INFO. Idempotente (não duplica o handler ao recarregar)."""
    cbs_logger = logging.getLogger("cbs")
    if not any(getattr(handler, "_cbs_json", False) for handler in cbs_logger.handlers):
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(message)s"))
        handler._cbs_json = True  # type: ignore[attr-defined]
        cbs_logger.addHandler(handler)
    cbs_logger.setLevel(logging.INFO)


configure_logging()
# SPEC 04E · S3: CBS_RELATORIOS_LEITURA inválida impede o boot (sem adivinhar a fonte dos relatórios).
relatorios_fontes.modo_leitura()
# SPEC 05K: CBS_AGING_FAIXAS inválida (não crescente, zero, texto) impede o boot.
relatorios_creditos.limites_idade()
# SPEC 06A (ADR 020): política central de acesso como dependência global (tabela -> sessão -> perfil -> escopo).
app = FastAPI(title="Apuração Assistida CBS", version="0.1.0", dependencies=[Depends(access.autorizar)])
app.include_router(auth.router)
app.include_router(companies.router)
app.include_router(sincronizacoes.router)
app.include_router(cobertura.router)
app.include_router(importacoes.router)
app.include_router(lotes_sap.router)
app.include_router(lotes_rfb.router)
app.include_router(lotes_rfb.facts_router)
app.include_router(conciliacao.router)
app.include_router(conciliacao.resultados_router)
app.include_router(tratativas.router)
app.include_router(fechamentos.router)
app.include_router(dossie_api.router)
app.include_router(relatorios_api.router)
app.include_router(rfb_credenciais.router)
app.include_router(rfb_configuracao.router)
app.include_router(rfb_eventos.router)
app.include_router(rfb_auditoria.router)
app.include_router(rfb_monitoramento.router)
app.include_router(historico_rfb_api.router)
app.include_router(acessos.router)

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
MESSAGES = {
    "missing": "Campo obrigatório",
    "string_too_short": "Valor curto demais",
    "string_too_long": "Valor longo demais",
    "literal_error": "Valor não permitido",
}


@app.middleware("http")
async def same_origin_only(request: Request, call_next):
    """Defesa extra contra CSRF: requisições que alteram estado precisam vir da própria origem.

    Em /api/v1/ (SPEC 02A) também fixa o correlationId e o devolve em X-Correlation-Id em toda resposta.
    """
    v1 = is_v1(request.url.path)
    correlation = assign_correlation(request) if v1 else None
    origin = request.headers.get("origin")
    if request.method in UNSAFE_METHODS and origin and origin.split("://", 1)[-1] != request.headers.get("host"):
        if v1:
            return status_code_error(request, 403)
        return JSONResponse({"detail": "Origem não permitida"}, status_code=403)
    response = await call_next(request)
    if correlation is not None:
        response.headers["X-Correlation-Id"] = correlation
    return response


@app.exception_handler(PersistenceError)
async def persistence_unavailable(request: Request, _error: PersistenceError):
    if is_v1(request.url.path):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return JSONResponse({"detail": "Serviço temporariamente indisponível. Tente novamente."}, status_code=503)


@app.exception_handler(RawStoreError)
async def raw_store_unavailable(request: Request, _error: RawStoreError):
    """Volume privado do bruto ausente ou inválido: indisponibilidade, sem citar caminho."""
    if is_v1(request.url.path):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    return JSONResponse({"detail": "Serviço temporariamente indisponível. Tente novamente."}, status_code=503)


@app.exception_handler(access.AcessoNegado)
async def acesso_negado(request: Request, error: access.AcessoNegado):
    """SPEC 06A: 403 de perfil/escrita e 404 de escopo (idêntico ao inexistente) da política central."""
    if is_v1(request.url.path):
        return error_response(request, error.status, error.code)
    return JSONResponse({"detail": error.detail}, status_code=error.status)


@app.exception_handler(StarletteHTTPException)
async def http_error(request: Request, error: StarletteHTTPException):
    """/api/v1/ usa o envelope (401/403/404/405...); o resto mantém o {"detail"} padrão do FastAPI."""
    if is_v1(request.url.path):
        return status_code_error(request, error.status_code)
    return await http_exception_handler(request, error)


@app.exception_handler(sincronizacoes.ValidationFailure)
async def v1_validation_failure(request: Request, error: sincronizacoes.ValidationFailure):
    return sincronizacoes.validation_failure_response(request, error)


@app.exception_handler(RequestValidationError)
async def invalid_input(request: Request, error: RequestValidationError):
    """Resposta 422 em pt-BR, sem ecoar os valores recebidos (podem ser senhas ou chaves)."""
    if is_v1(request.url.path):
        return error_response(request, 422, "INVALID")
    fields: dict[str, str] = {}
    for item in error.errors():
        name = str(item["loc"][-1])
        text = str(item["msg"]).removeprefix("Value error, ") if item["type"] == "value_error" else MESSAGES.get(
            item["type"], "Valor inválido"
        )
        fields.setdefault(name, text)
    detail = next(iter(fields.values()), "Dados inválidos")
    return JSONResponse({"detail": detail, "fields": fields}, status_code=422)
FIXTURES = fixtures_dir(Path(__file__), os.getenv("CBS_FIXTURES"))


class DemoRow(BaseModel):
    chave: str
    receita: Decimal | None
    sap: Decimal | None
    delta: Decimal | None
    status: Status


class Dashboard(BaseModel):
    ambiente: Literal["demo"]
    cnpjBase: str
    competencia: str
    metrica: Literal["debito_apurado"]
    coberturaCompleta: bool
    totalReceita: Decimal
    totalSap: Decimal
    contagem: dict[Status, int]
    linhas: list[DemoRow]


@app.get("/api/health")
def health():
    return {"status": "ok", "mode": "demo"}


@app.get("/api/ready", responses={503: {"description": "Persistência indisponível"}})
async def readiness():
    origin = os.getenv("CBS_PERSISTENCE_URL")
    token = os.getenv("CBS_PERSISTENCE_TOKEN")
    if origin and token:
        try:
            async with httpx.AsyncClient(timeout=3.0, trust_env=False, follow_redirects=False) as client:
                response = await client.get(
                    f"{origin}/internal/v1/readiness", headers={"Authorization": f"Bearer {token}"}
                )
                if response.status_code == 200:
                    return {"status": "ready"}
        except httpx.RequestError:
            pass
    return JSONResponse({"status": "unavailable"}, status_code=503)


@app.get("/api/demo/dashboard", response_model=Dashboard, dependencies=[Depends(auth.current_user)])
def dashboard():
    source = json.loads((FIXTURES / "receita-debitos.demo.json").read_text(encoding="utf8"))
    with (FIXTURES / "sap-saidas.demo.csv").open(encoding="utf8", newline="") as data:
        internal = [(r["chave"], Decimal(r["cbs_valor"].replace(",", ".")))
                    for r in csv.DictReader(data, delimiter=";")]
    receita = [(r["chave"], Decimal(r["valor"])) for r in source["lancamentos"]]
    rows = reconcile(receita, internal, complete=source["coberturaCompleta"])
    counts = Counter(row.status for row in rows)
    return Dashboard(
        ambiente="demo", cnpjBase=source["cnpjBase"], competencia=source["competencia"],
        metrica="debito_apurado", coberturaCompleta=source["coberturaCompleta"],
        totalReceita=sum((amount for _, amount in receita), ZERO),
        totalSap=sum((amount for _, amount in internal), ZERO),
        contagem={status: counts[status] for status in Status},
        linhas=[DemoRow(**asdict(row)) for row in rows],
    )
