"""SPEC 06A (ADR 020) · política central de acesso por empresa.

Cada rota da aplicação tem UMA entrada em `POLICY[(método, modelo da rota)]`; a dependência global `autorizar` roda
antes de qualquer parâmetro da rota e aplica, nesta ordem:

1. rota fora da tabela = 403 (falha fechada; um teste confere que tabela e rotas coincidem);
2. sessão (401), sem cache: os vínculos chegam com a sessão a cada requisição, então revogar vale na seguinte;
3. perfil (403) nas políticas de ADMIN;
4. escopo (404 idêntico ao inexistente), resolvido de `baseCnpj`/`environment` da query, `company_id` do path ou
   `companyId` da query. Identificador malformado não é resolvido aqui: a validação da rota responde 422 depois.
   Escopo no corpo ou no multipart é conferido pela própria rota com `exigir()` ANTES de qualquer gravação.

Regra do escopo: com vínculo, o vínculo governa (LEITURA lê; escrita = 403). Sem vínculo, só a demonstração abre raiz
não cadastrada ou sintética; raiz cadastrada não sintética e qualquer raiz em homologacao/producao = 404. Rotas por
empresa (`company_id`/`companyId`) sempre exigem vínculo. 403 fica restrito a perfil insuficiente e escrita com LEITURA.

Auditoria (`AccessAudit`): `auditar()` grava ação, ambiente, raiz, modelo da rota e formato (nunca chave, CNPJ completo
ou filtro). Detalhe e exportação a exigem (falha = 503 sem dado); histórico e negação de escopo são de melhor esforço.
"""
import logging
import re
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import Depends, Request

from cbs import auth
from cbs.envelope import correlation_of
from cbs.observability import log_event
from cbs.persistence import Persistence, get_persistence

logger = logging.getLogger("cbs.access")
Store = Annotated[Persistence, Depends(get_persistence)]

Politica = Literal[
    "PUBLICA",        # sem sessão
    "SESSAO",         # sessão; a rota filtra o que devolve pelos vínculos quando lista empresas ou escopos
    "ESCOPO",         # sessão + escopo da query/path; método inseguro exige OPERACAO
    "ESCOPO_CORPO",   # sessão; a rota chama exigir() com o escopo do corpo antes de gravar
    "ADMIN_ESCOPO",   # ADMIN + escopo da query/path (escrita exige OPERACAO)
    "ADMIN_CORPO",    # ADMIN; a rota chama exigir() com o escopo do corpo antes de gravar
    "ADMIN",          # ADMIN global, sem escopo de empresa
]
ESCRITA = frozenset({"POST", "PUT", "PATCH", "DELETE"})
AMBIENTES = frozenset({"demo", "homologacao", "producao"})
RAIZ = re.compile(r"^[0-9A-Z]{8}$")
EMPRESA = "EMPRESA_NAO_ENCONTRADA"

V1 = "/api/v1"
POLICY: dict[tuple[str, str], Politica] = {
    # ---- públicas
    ("GET", "/api/health"): "PUBLICA",
    ("GET", "/api/ready"): "PUBLICA",
    ("GET", "/api/auth/bootstrap"): "PUBLICA",
    ("POST", "/api/auth/register"): "PUBLICA",
    ("POST", "/api/auth/login"): "PUBLICA",
    ("POST", "/api/auth/logout"): "PUBLICA",
    # ---- sessão (listas filtradas pelos vínculos na própria rota)
    ("GET", "/api/auth/me"): "SESSAO",
    ("GET", "/api/demo/dashboard"): "SESSAO",
    ("GET", "/api/companies"): "SESSAO",
    ("GET", f"{V1}/relatorios/ambientes"): "SESSAO",
    ("GET", f"{V1}/relatorios/escopos"): "SESSAO",
    ("GET", f"{V1}/importacoes/modelo"): "SESSAO",  # SPEC 03C: arquivo estático, sem dado de empresa
    # ---- leitura de escopo
    ("GET", f"{V1}/relatorios/resumo"): "ESCOPO",
    ("GET", f"{V1}/relatorios/documentos"): "ESCOPO",
    ("GET", f"{V1}/relatorios/documentos/{{doc_id}}"): "ESCOPO",
    ("GET", f"{V1}/relatorios/documentos/{{doc_id}}/historico"): "ESCOPO",
    ("GET", f"{V1}/relatorios/posicao"): "ESCOPO",
    ("GET", f"{V1}/relatorios/creditos/fornecedores"): "ESCOPO",
    ("GET", f"{V1}/relatorios/creditos/idade"): "ESCOPO",
    ("GET", f"{V1}/relatorios/creditos/evolucao"): "ESCOPO",
    ("GET", f"{V1}/relatorios/exportacao"): "ESCOPO",
    ("GET", f"{V1}/relatorios/caixa/{{perspectiva}}"): "ESCOPO",
    ("GET", f"{V1}/relatorios/debitos/composicao"): "ESCOPO",
    ("GET", f"{V1}/relatorios/apis"): "ESCOPO",
    ("GET", f"{V1}/relatorios/dashboard/serie"): "ESCOPO",
    ("GET", f"{V1}/relatorios/dashboard/fornecedores"): "ESCOPO",
    ("GET", f"{V1}/relatorios/dashboard/conciliacao"): "ESCOPO",
    ("GET", f"{V1}/cobertura"): "ESCOPO",
    ("GET", f"{V1}/lotes-sap"): "ESCOPO",
    ("GET", f"{V1}/lotes-sap/{{lote_id}}"): "ESCOPO",
    ("GET", f"{V1}/lotes-sap/{{lote_id}}/fatos"): "ESCOPO",
    ("GET", f"{V1}/lotes-rfb"): "ESCOPO",
    ("GET", f"{V1}/lotes-rfb/{{lote_id}}/fatos"): "ESCOPO",
    ("GET", f"{V1}/fatos-rfb"): "ESCOPO",
    ("GET", f"{V1}/sincronizacoes"): "ESCOPO",
    ("GET", f"{V1}/sincronizacoes/{{job_id}}"): "ESCOPO",
    ("GET", f"{V1}/importacoes/{{import_id}}/previa"): "ESCOPO",
    ("GET", f"{V1}/importacoes/{{import_id}}/erros"): "ESCOPO",
    ("GET", f"{V1}/conciliacoes"): "ESCOPO",
    ("GET", f"{V1}/conciliacoes/{{run_id}}/resultados"): "ESCOPO",
    ("GET", f"{V1}/conciliacoes/{{run_id}}/revisoes"): "ESCOPO",
    ("POST", f"{V1}/conciliacoes/{{run_id}}/revisoes"): "ESCOPO",
    ("GET", f"{V1}/conciliacoes/{{run_id}}/exportacao"): "ESCOPO",
    ("GET", f"{V1}/resultados/{{finding_id}}"): "ESCOPO",
    ("GET", f"{V1}/resultados/{{finding_id}}/caso"): "ESCOPO",
    ("POST", f"{V1}/casos/{{caso_id}}/eventos"): "ESCOPO",
    # ---- escrita de escopo (OPERACAO)
    ("POST", f"{V1}/importacoes/{{import_id}}/confirmacoes"): "ESCOPO",
    ("POST", f"{V1}/sincronizacoes"): "ESCOPO_CORPO",
    ("POST", f"{V1}/importacoes"): "ESCOPO_CORPO",
    ("POST", f"{V1}/conciliacoes"): "ESCOPO_CORPO",
    ("POST", f"{V1}/conciliacoes/dados-gravados"): "ESCOPO_CORPO",
    # ---- ADMIN + escopo
    ("GET", "/api/companies/{company_id}/api-keys"): "ADMIN_ESCOPO",
    ("DELETE", "/api/companies/{company_id}/api-keys/{key_id}"): "ADMIN_ESCOPO",
    ("PUT", "/api/companies/{company_id}/sap-code"): "ADMIN_ESCOPO",  # SPEC 03C F2: exige OPERACAO na raiz
    ("GET", f"{V1}/rfb/empresas/{{company_id}}/credenciais/{{ambiente}}"): "ADMIN_ESCOPO",
    ("PUT", f"{V1}/rfb/empresas/{{company_id}}/credenciais/{{ambiente}}"): "ADMIN_ESCOPO",
    ("DELETE", f"{V1}/rfb/empresas/{{company_id}}/credenciais/{{ambiente}}"): "ADMIN_ESCOPO",
    ("POST", f"{V1}/rfb/empresas/{{company_id}}/teste-conexao"): "ADMIN_ESCOPO",
    ("GET", f"{V1}/rfb/empresas/{{company_id}}/teste-conexao/{{teste_id}}"): "ADMIN_ESCOPO",
    ("GET", f"{V1}/rfb/consultas"): "ADMIN_ESCOPO",
    ("GET", f"{V1}/rfb/consultas/{{job_id}}"): "ADMIN_ESCOPO",
    ("GET", f"{V1}/rfb/consultas/{{job_id}}/auditoria"): "ADMIN_ESCOPO",
    ("POST", f"{V1}/rfb/consultas"): "ADMIN_CORPO",
    ("GET", f"{V1}/historico-rfb/status"): "ADMIN_ESCOPO",
    ("POST", f"{V1}/historico-rfb/backfill"): "ADMIN_CORPO",
    ("POST", f"{V1}/historico-rfb/reprocessamentos"): "ADMIN_CORPO",
    # ---- ADMIN global
    ("GET", "/api/users"): "ADMIN",
    ("POST", "/api/users"): "ADMIN",
    ("POST", "/api/companies"): "ADMIN",
    ("GET", f"{V1}/rfb/status"): "ADMIN",
    ("GET", f"{V1}/rfb/eventos"): "ADMIN",
    ("GET", f"{V1}/rfb/monitoramento"): "ADMIN",
    ("GET", f"{V1}/rfb/configuracao"): "ADMIN",
    ("PUT", f"{V1}/rfb/configuracao/ambiente"): "ADMIN",
    ("PUT", f"{V1}/rfb/configuracao/enderecos/{{ambiente}}"): "ADMIN",
    ("POST", f"{V1}/rfb/configuracao/hosts/{{ambiente}}"): "ADMIN",
    ("DELETE", f"{V1}/rfb/configuracao/hosts/{{ambiente}}/{{host}}"): "ADMIN",
    ("GET", f"{V1}/rfb/configuracao/historico"): "ADMIN",
    ("GET", f"{V1}/acessos"): "ADMIN",
    ("PUT", f"{V1}/acessos/{{user_id}}/{{base_cnpj}}"): "ADMIN",
    ("DELETE", f"{V1}/acessos/{{user_id}}/{{base_cnpj}}"): "ADMIN",
}


class AcessoNegado(Exception):
    """403/404 da política. `code` vai ao envelope de /api/v1/; `detail` às rotas legadas /api/..."""

    def __init__(self, status: int, code: str, detail: str):
        super().__init__(code)
        self.status, self.code, self.detail = status, code, detail


def _proibido() -> AcessoNegado:
    return AcessoNegado(403, "FORBIDDEN", "Apenas administradores podem executar esta ação")


def _escrita_negada() -> AcessoNegado:
    return AcessoNegado(403, "FORBIDDEN", "Seu acesso a esta empresa é somente leitura")


def _fora(code: str = "NOT_FOUND") -> AcessoNegado:
    return AcessoNegado(404, code, "Empresa não encontrada" if code == EMPRESA else "Não encontrado")


def modelo_rota(request: Request) -> str | None:
    route = request.scope.get("route")
    value = getattr(route, "path_format", None)
    return value if isinstance(value, str) else None


def politica(request: Request) -> Politica | None:
    path = modelo_rota(request)
    method = "GET" if request.method == "HEAD" else request.method
    return None if path is None else POLICY.get((method, path))


def papel(user: auth.UserOut, raiz: str) -> str | None:
    return next((item.papel for item in user.acessos if item.baseCnpj == raiz), None)


async def raiz_aberta_na_demo(store: Persistence, raiz: str) -> bool:
    """Demo: raiz não cadastrada ou sintética (cenário do simulador) é aberta; cadastrada não sintética, não."""
    from cbs.sincronizacoes import registered_real_root

    return not await registered_real_root(store, raiz)


async def auditar(request: Request, store: Persistence, user: auth.UserOut, acao: str, raiz: str,
                  ambiente: str | None, *, formato: str | None = None, resultado: str = "SUCESSO",
                  obrigatoria: bool = False) -> bool:
    """Grava um evento em AccessAudit. Obrigatória: devolve False se não gravou (quem chama responde 503 sem dado).
    De melhor esforço: falha vira só uma linha de log (sem raiz nem identificadores)."""
    evento = {"userId": user.id, "acao": acao, "environment": ambiente, "baseCnpj": raiz,
              "recurso": modelo_rota(request), "formato": formato, "resultado": resultado}
    try:
        await store.access_audit(evento, correlation_id=correlation_of(request))
        return True
    except Exception:  # noqa: BLE001 - persistência fora, recusa ou fake sem suporte: nunca vaza o motivo
        log_event(logger, logging.WARNING, "acesso_auditoria", action="falhou", code=acao)
        return not obrigatoria


async def verificar(request: Request, store: Persistence, user: auth.UserOut, raiz: str, ambiente: str | None,
                    escrita: bool, nao_encontrado: str = "NOT_FOUND") -> None:
    """Escopo de UMA raiz. `ambiente=None` = rota por empresa (vínculo sempre exigido)."""
    atual = papel(user, raiz)
    if atual is None:
        if ambiente == "demo" and await raiz_aberta_na_demo(store, raiz):
            return
        await auditar(request, store, user, "NEGACAO_ESCOPO", raiz, ambiente, resultado="NEGADO")
        raise _fora(nao_encontrado)
    if escrita and atual != "OPERACAO":
        raise _escrita_negada()


async def exigir(request: Request, store: Persistence, user: auth.UserOut, raiz: str, ambiente: str | None, *,
                 escrita: bool) -> None:
    """Escopo vindo do corpo ou do multipart: a rota chama ANTES de qualquer gravação (inclusive o bruto SAP)."""
    await verificar(request, store, user, raiz, ambiente, escrita)


async def exigir_empresa(request: Request, store: Persistence, user: auth.UserOut, company_id: UUID, *,
                         escrita: bool) -> str:
    """Empresa vinda do corpo: inexistente e fora do vínculo = o mesmo 404 EMPRESA_NAO_ENCONTRADA. Devolve a raiz."""
    raiz = await raiz_da_empresa(store, str(company_id))
    if raiz is None:
        raise _fora(EMPRESA)
    await verificar(request, store, user, raiz, None, escrita, EMPRESA)
    return raiz


async def raiz_da_empresa(store: Persistence, company_id: str) -> str | None:
    for company in await store.list_companies():
        if company.get("id") == company_id:
            cnpj = company.get("cnpj")
            return cnpj[:8] if isinstance(cnpj, str) and len(cnpj) == 14 else None
    return None


def _uuid(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return str(UUID(value))
    except ValueError:
        return None


DOC_ID = re.compile(r"^[0-9a-f]{32}$")


def _ids_bem_formados(request: Request) -> bool:
    """Identificadores do path (`*_id`) no formato da rota: UUID, ou 32 hex em `doc_id`. Malformado = a validação da
    rota responde 422 antes do 404 de escopo (ordem da ADR 020 D3)."""
    for name, value in request.path_params.items():
        if name == "doc_id":
            if not DOC_ID.fullmatch(str(value)):
                return False
        elif name.endswith("_id") and _uuid(value) is None:
            return False
    return True


async def _escopo(request: Request, store: Persistence, user: auth.UserOut, escrita: bool) -> None:
    if not _ids_bem_formados(request):
        return
    if "company_id" in request.path_params or "companyId" in request.query_params:
        company = request.path_params.get("company_id", request.query_params.get("companyId"))
        company_id = _uuid(company)
        if company_id is None:
            return  # formato inválido: a rota responde 422
        raiz = await raiz_da_empresa(store, company_id)
        if raiz is None:
            raise _fora(EMPRESA)
        await verificar(request, store, user, raiz, None, escrita, EMPRESA)
        return
    raiz, ambiente = request.query_params.get("baseCnpj"), request.query_params.get("environment")
    if raiz is None or ambiente is None or not RAIZ.fullmatch(raiz) or ambiente not in AMBIENTES:
        return  # ausente ou malformado: a validação da rota responde 422
    await verificar(request, store, user, raiz, ambiente, escrita)


async def autorizar(request: Request, store: Store) -> None:
    """Dependência global (cbs.main): tabela → sessão → perfil → escopo, antes dos parâmetros da rota."""
    regra = politica(request)
    if regra is None:
        raise _proibido()
    if regra == "PUBLICA":
        return
    user = await auth.current_user(request, store)
    if regra in ("ADMIN", "ADMIN_ESCOPO", "ADMIN_CORPO") and user.role != "ADMIN":
        raise _proibido()
    if regra in ("ESCOPO", "ADMIN_ESCOPO"):
        await _escopo(request, store, user, request.method in ESCRITA)


async def visiveis(store: Persistence, user: auth.UserOut, ambiente: str, raizes: list[str]) -> list[str]:
    """Listas (escopos, ambientes): só as raízes que o usuário leria pela mesma regra de `verificar`."""
    from cbs.sincronizacoes import synthetic_roots

    cadastradas: set[str] | None = None
    saida = []
    for raiz in raizes:
        if papel(user, raiz) is None:
            if ambiente != "demo":
                continue
            if cadastradas is None:
                cadastradas = {c["cnpj"][:8] for c in await store.list_companies() if isinstance(c.get("cnpj"), str)}
                cadastradas -= synthetic_roots()
            if raiz in cadastradas:
                continue
        saida.append(raiz)
    return saida
