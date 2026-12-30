"""Exportação de uma execução em XLSX (SPEC 05B-1 e 05B-2): GET /api/v1/conciliacoes/{run_id}/exportacao, download direto.

- Só `demo`. Acesso pela política central (cbs.access): Leitura e Operação exportam; fora do escopo, 404 sem ler dado.
- A planilha e a conferência estão em cbs.dossie. Leitura fora, conferência divergente ou auditoria não gravada = 503 sem arquivo.
- `situacao` leva só os resultados daquela situação. A execução é lida e conferida inteira do mesmo jeito.
- Mais de MAX_RESSALVAS diferenças na execução = 422, mesmo com filtro: a persistência não devolve os aceites acima disso,
  e exportar parte esconderia justificativa.
- O autor é o usuário da sessão. O nome do arquivo não leva CNPJ nem chave, e a auditoria não leva o id da execução.
"""
import logging
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool

from cbs import access
from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.conciliacao_runs import FindingOut
from cbs.dossie import ConferenciaDivergente, Dossie, montar, quantidade_de_diferencas
from cbs.envelope import correlation_of, error_response
from cbs.fechamentos import MAX_RESSALVAS, SUPPORTED_ENVIRONMENT, revisao_da_execucao
from cbs.motor_debitos import Status
from cbs.observability import log_event
from cbs.persistence import NotFound, Persistence, get_persistence
from cbs.relatorios_exportacao import FORMATOS
from cbs.tratativas import BaseCnpjQuery

logger = logging.getLogger("cbs.dossie")
router = APIRouter(prefix="/api/v1/conciliacoes")
Store = Annotated[Persistence, Depends(get_persistence)]
PAGINA = 500


async def _resultados(store: Persistence, run_id: UUID, environment: str, base_cnpj: str) -> list[FindingOut]:
    itens: list[FindingOut] = []
    apos = 0
    while True:
        pagina = await store.list_reconciliation_findings(run_id, environment, base_cnpj, after_ordinal=apos, limit=PAGINA)
        itens += pagina.items
        # Marcador que não avança encerra a leitura; a conferência recusa a lista incompleta.
        if pagina.nextAfterOrdinal is None or pagina.nextAfterOrdinal <= apos:
            return itens
        apos = pagina.nextAfterOrdinal


@router.get("/{run_id}/exportacao", response_class=Response)
async def exportar_execucao(
    request: Request, run_id: UUID, user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    situacao: Annotated[Status | None, Query()] = None,
):
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        run = await store.get_reconciliation_run(run_id, environment, base_cnpj)
    except NotFound:
        return error_response(request, 404, "CONCILIACAO_NAO_ENCONTRADA")
    if quantidade_de_diferencas(run) > MAX_RESSALVAS:
        return error_response(request, 422, "EXPORTACAO_JUSTIFICATIVAS_ACIMA_DO_LIMITE")
    resultados = await _resultados(store, run_id, environment, base_cnpj)
    revisao = await revisao_da_execucao(store, run_id, environment, base_cnpj, user)
    try:
        conteudo = await run_in_threadpool(montar, Dossie(
            run=run, resultados=resultados, revisao=revisao, gerado_por=user.name, gerado_em=datetime.now(UTC),
            situacao=situacao))
    except ConferenciaDivergente:
        log_event(logger, logging.WARNING, "execucao_exportacao", action="recusada", code="CONFERENCIA_DIVERGENTE")
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    if not await access.auditar(request, store, user, "EXPORTACAO", base_cnpj, environment, formato="xlsx", obrigatoria=True):
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    filtro = "" if situacao is None else "-" + situacao.lower().replace("_", "-")
    return Response(conteudo, media_type=FORMATOS["xlsx"][0], headers={
        "Content-Disposition": f'attachment; filename="execucao-{run.pa}-{run.id[:8]}{filtro}.xlsx"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Correlation-Id": correlation_of(request),
    })
