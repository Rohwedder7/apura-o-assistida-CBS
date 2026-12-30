"""SPEC 06A (ADR 020) · acesso por empresa: política central, matriz A×B, LEITURA, revogação, listas, exportação real,
auditoria e cookie. Somente dados sintéticos; nenhuma rede (o fake de persistência e a fonte de relatórios são locais).
"""
import copy
import json
import uuid

import fixtures_motor as fx
import httpx
import pytest
from fastapi.routing import APIRoute
from sap_fixtures import csv_bytes
from test_auth_companies import Client, register
from test_relatorios_api import FIXTURES, BancoFake, ReadOnlyStore

from cbs import access, auth, importacoes
from cbs.main import app
from cbs.persistence import get_persistence
from cbs.relatorios_api import FontesRelatorio, get_fontes
from cbs.relatorios_fontes import CacheReceita

RAIZ_A, RAIZ_B = "11222333", "22333444"   # cadastradas, não sintéticas (fora do cenário do simulador)
RAIZ_SINTETICA = "00123456"               # do cenário do simulador e dos relatórios sintéticos
LOTE, RUN, FIND, IMP, JOB, KEY = (str(uuid.uuid4()) for _ in range(6))
DOC = "0" * 32
PERMITIDAS = {"session_user", "list_companies", "access_audit", "acessos", "user_by_email", "create_session",
              "user_count", "create_user", "list_users", "delete_session"}


def rotas() -> list[tuple[str, str]]:
    """Todas as rotas da aplicação (métodos x modelo), inclusive as dos routers incluídos."""
    saida = []
    for route in app.routes:
        contexts = route.effective_route_contexts() if type(route).__name__ == "_IncludedRouter" else [route]
        for ctx in contexts:
            if isinstance(ctx, APIRoute) or type(ctx).__name__ == "_EffectiveRouteContext":
                saida.extend((method, ctx.path_format) for method in ctx.methods)
    return saida


class Espiao(ReadOnlyStore):
    """Fake estrito (vínculos declarados um a um) que registra toda chamada fora de sessão, empresas e auditoria."""

    def __init__(self) -> None:
        super().__init__(BancoFake(ambiente="homologacao"))
        self.estrito = True
        self.espiando = False
        self.dados: list[str] = []

    def __getattribute__(self, name):
        value = object.__getattribute__(self, name)
        if (not name.startswith("_") and callable(value) and name not in PERMITIDAS
                and object.__getattribute__(self, "espiando")):
            object.__getattribute__(self, "dados").append(name)
        return value


class BrutoEspiao:
    def __init__(self) -> None:
        self.gravacoes = 0

    def put(self, *_args, **_kwargs):
        self.gravacoes += 1
        raise AssertionError("bruto SAP gravado fora do escopo")


@pytest.fixture
def ambiente(monkeypatch):
    async def no_network(*_args, **_kwargs):
        raise AssertionError("transporte de rede chamado")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    monkeypatch.setenv("CBS_RFB_REAL_UI", "true")
    store = Espiao()
    bruto = BrutoEspiao()
    app.dependency_overrides[get_persistence] = lambda: store
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(store, FIXTURES, cache=CacheReceita())
    app.dependency_overrides[importacoes.get_sap_raw_store] = lambda: bruto
    auth.limiter.failures.clear()
    admin = Client()
    assert register(admin).status_code == 201
    admin_id = admin.call("GET", "/api/auth/me").json()["id"]
    empresas = {}
    for raiz, nome in ((RAIZ_A, "Sintética A"), (RAIZ_B, "Sintética B"), (RAIZ_SINTETICA, "Sintética relatório")):
        company_id = str(uuid.uuid4())
        store.companies[company_id] = {"id": company_id, "cnpj": raiz + "000100", "legalName": nome,
                                       "createdAt": "2026-12-18T00:00:00Z"}
        empresas[raiz] = company_id
    store.vinculos[admin_id] = {RAIZ_A: "OPERACAO"}
    yield {"store": store, "admin": admin, "admin_id": admin_id, "empresas": empresas, "bruto": bruto}
    app.dependency_overrides.clear()


def usuario(env, email, vinculos, role="OPERADOR") -> tuple[Client, str]:
    created = env["admin"].call("POST", "/api/users", json={"name": "Usuária Sintética", "email": email,
                                                          "password": "senha-sintetica-123", "role": role})
    assert created.status_code == 201, created.text
    env["store"].vinculos[created.json()["id"]] = dict(vinculos)
    http = Client()
    assert http.call("POST", "/api/auth/login", json={"email": email, "password": "senha-sintetica-123"}).status_code == 200
    return http, created.json()["id"]


def sem_correlacao(response):
    return {k: v for k, v in response.json().items() if k != "correlationId"}


# ---- 1. Política central: tabela = rotas, rota fictícia = 403 ----

def test_toda_rota_esta_na_politica_e_nao_ha_sobra():
    existentes = {("GET" if m == "HEAD" else m, p) for m, p in rotas()}
    assert existentes, "inventário vazio: a forma de listar rotas mudou"
    assert existentes - set(access.POLICY) == set(), "rota sem política (falha fechada = 403)"
    assert set(access.POLICY) - existentes == set(), "política sem rota"


def test_rotas_de_escopo_declaram_o_escopo_resolvido_pela_politica():
    for route in (ctx for r in app.routes for ctx in (r.effective_route_contexts()
                  if type(r).__name__ == "_IncludedRouter" else [r]) if hasattr(ctx, "dependant")):
        for method in route.methods:
            regra = access.POLICY.get((method, route.path_format))
            if regra not in ("ESCOPO", "ADMIN_ESCOPO"):
                continue
            query = {p.alias for p in route.dependant.query_params}
            path = {p.name for p in route.dependant.path_params}
            assert {"baseCnpj", "environment"} <= query or "company_id" in path or "companyId" in query, \
                (method, route.path_format)


def test_rota_fora_da_tabela_e_403_mesmo_com_sessao(ambiente):
    @app.get("/api/v1/rota-ficticia-06a")
    async def ficticia():
        return {"vazou": True}

    try:
        resposta = ambiente["admin"].call("GET", "/api/v1/rota-ficticia-06a")
        assert resposta.status_code == 403 and resposta.json()["code"] == "FORBIDDEN"
        assert Client().call("GET", "/api/v1/rota-ficticia-06a").status_code == 403
    finally:
        app.router.routes[:] = [r for r in app.router.routes if getattr(r, "path", "") != "/api/v1/rota-ficticia-06a"]


# ---- 2. Matriz: usuário A com IDs válidos de B = 404, sem chamada de dados ----

def _escopo(raiz, environment="demo", **extra):
    return {"environment": environment, "baseCnpj": raiz, **extra}


MATRIZ_QUERY = [
    ("/api/v1/relatorios/resumo", {"pa": "2026-08", "visao": "creditos"}),
    ("/api/v1/relatorios/documentos", {"pa": "2026-08", "visao": "creditos"}),
    (f"/api/v1/relatorios/documentos/{DOC}", {"pa": "2026-08"}),
    (f"/api/v1/relatorios/documentos/{DOC}/historico", {"pa": "2026-08"}),
    ("/api/v1/relatorios/posicao", {"paDe": "2026-08", "paAte": "2026-09"}),
    ("/api/v1/relatorios/creditos/fornecedores", {"pa": "2026-08"}),
    ("/api/v1/relatorios/creditos/idade", {"pa": "2026-08"}),
    ("/api/v1/relatorios/creditos/evolucao", {"paDe": "2026-08", "paAte": "2026-09"}),
    ("/api/v1/relatorios/exportacao", {"pa": "2026-08", "visao": "creditos", "formato": "csv"}),
    ("/api/v1/relatorios/caixa/pagamentos", {"pa": "2026-08"}),
    ("/api/v1/relatorios/debitos/composicao", {"pa": "2026-08"}),
    ("/api/v1/relatorios/apis", {}),
    ("/api/v1/relatorios/dashboard/serie", {"pa": "2026-08", "janela": "6"}),
    ("/api/v1/relatorios/dashboard/fornecedores", {"pa": "2026-08"}),
    ("/api/v1/relatorios/dashboard/conciliacao", {"pa": "2026-08"}),
    ("/api/v1/cobertura", {"pa": "2026-08", "metrica": "debito_apurado"}),
    ("/api/v1/lotes-sap", {}),
    (f"/api/v1/lotes-sap/{LOTE}", {}),
    (f"/api/v1/lotes-sap/{LOTE}/fatos", {}),
    ("/api/v1/lotes-rfb", {"feed": "DEBITOS"}),
    (f"/api/v1/lotes-rfb/{LOTE}/fatos", {}),
    ("/api/v1/fatos-rfb", {"feed": "DEBITOS", "pa": "2026-08"}),
    ("/api/v1/sincronizacoes", {}),
    (f"/api/v1/sincronizacoes/{JOB}", {}),
    (f"/api/v1/importacoes/{IMP}/previa", {}),
    (f"/api/v1/importacoes/{IMP}/erros", {}),
    ("/api/v1/conciliacoes", {"pa": "2026-08"}),
    (f"/api/v1/conciliacoes/{RUN}/resultados", {}),
    (f"/api/v1/conciliacoes/{RUN}/revisoes", {}),
    (f"/api/v1/conciliacoes/{RUN}/exportacao", {}),
    (f"/api/v1/resultados/{FIND}", {}),
    (f"/api/v1/resultados/{FIND}/caso", {}),
    ("/api/v1/historico-rfb/status", {}),
]


@pytest.mark.parametrize("environment", ["demo", "homologacao"])
@pytest.mark.parametrize(("path", "extra"), MATRIZ_QUERY, ids=[p for p, _ in MATRIZ_QUERY])
def test_matriz_leitura_com_raiz_de_b_e_404_sem_dados(ambiente, path, extra, environment):
    store = ambiente["store"]
    store.espiando = True
    resposta = ambiente["admin"].call("GET", path, params=_escopo(RAIZ_B, environment, **extra))
    assert resposta.status_code == 404, resposta.text
    assert resposta.json()["code"] == "NOT_FOUND"
    assert store.dados == [], f"dados lidos fora do escopo: {store.dados}"
    negacoes = [e for e in store.auditoria if e["acao"] == "NEGACAO_ESCOPO"]
    assert negacoes and negacoes[-1]["baseCnpj"] == RAIZ_B and negacoes[-1]["resultado"] == "NEGADO"
    assert "?" not in negacoes[-1]["recurso"] and RAIZ_B not in negacoes[-1]["recurso"]


def test_confirmacao_com_raiz_de_b_e_404_sem_dados(ambiente):
    store = ambiente["store"]
    store.espiando = True
    resposta = ambiente["admin"].call("POST", f"/api/v1/importacoes/{IMP}/confirmacoes", params=_escopo(RAIZ_B),
                                      json={}, headers={"Idempotency-Key": "k-06a"})
    assert resposta.status_code == 404 and store.dados == []


TRATATIVA = {"resultadoId": FIND, "revisaoEsperada": 0, "situacao": "EM_ANALISE", "motivo": "motivo-sintetico"}


def test_tratativa_com_raiz_de_b_e_404_e_com_leitura_e_403_sem_dados(ambiente):
    """SPEC 04D-1: outra empresa = 404 igual ao inexistente, com a negação na trilha; Leitura lê e não registra."""
    store = ambiente["store"]
    caminho = f"/api/v1/casos/{uuid.uuid4()}/eventos"
    leitora, _ = usuario(ambiente, "leitora-04d@exemplo.test", {RAIZ_A: "LEITURA"})
    store.espiando = True
    fora = ambiente["admin"].call("POST", caminho, params=_escopo(RAIZ_B), json=TRATATIVA)
    assert (fora.status_code, fora.json()["code"]) == (404, "NOT_FOUND")
    evento = store.auditoria[-1]
    assert (evento["acao"], evento["baseCnpj"], evento["resultado"]) == ("NEGACAO_ESCOPO", RAIZ_B, "NEGADO")
    assert evento["recurso"] == "/api/v1/casos/{caso_id}/eventos" and "motivo-sintetico" not in json.dumps(store.auditoria)
    leitura = leitora.call("POST", caminho, params=_escopo(RAIZ_A), json=TRATATIVA)
    assert (leitura.status_code, leitura.json()["code"]) == (403, "FORBIDDEN")
    assert store.dados == []


def test_fechamento_com_raiz_de_b_e_404_e_com_leitura_e_403_sem_dados(ambiente):
    """SPEC 04D-3: fechar uma execução segue a mesma política de escopo da tratativa."""
    store = ambiente["store"]
    caminho = f"/api/v1/conciliacoes/{RUN}/revisoes"
    corpo = {"motivo": "motivo-sintetico", "versaoEsperada": "0" * 64}
    leitora, _ = usuario(ambiente, "leitora-04d3@exemplo.test", {RAIZ_A: "LEITURA"})
    store.espiando = True
    fora = ambiente["admin"].call("POST", caminho, params=_escopo(RAIZ_B), json=corpo)
    assert (fora.status_code, fora.json()["code"]) == (404, "NOT_FOUND")
    assert store.auditoria[-1]["recurso"] == "/api/v1/conciliacoes/{run_id}/revisoes"
    assert "motivo-sintetico" not in json.dumps(store.auditoria)
    leitura = leitora.call("POST", caminho, params=_escopo(RAIZ_A), json=corpo)
    assert (leitura.status_code, leitura.json()["code"]) == (403, "FORBIDDEN")
    assert store.dados == []


def _empresa_b(ambiente):
    return ambiente["empresas"][RAIZ_B]


MATRIZ_EMPRESA = [
    ("GET", "/api/v1/rfb/empresas/{c}/credenciais/homologacao", None, None),
    ("PUT", "/api/v1/rfb/empresas/{c}/credenciais/homologacao", {"clientId": "id-sintetico", "clientSecret": "s-sint"},
     None),
    ("DELETE", "/api/v1/rfb/empresas/{c}/credenciais/homologacao", None, None),
    ("POST", "/api/v1/rfb/empresas/{c}/teste-conexao", {"confirmacaoRaiz": RAIZ_B, "versaoConfiguracao": 1}, None),
    ("GET", "/api/v1/rfb/empresas/{c}/teste-conexao/" + JOB, None, None),
    ("GET", "/api/v1/rfb/consultas", None, "q"),
    ("GET", f"/api/v1/rfb/consultas/{JOB}", None, "q"),
    ("GET", f"/api/v1/rfb/consultas/{JOB}/auditoria", None, "q"),
    ("POST", "/api/v1/rfb/consultas", "corpo", None),
]


@pytest.mark.parametrize(("method", "path", "body", "query"), MATRIZ_EMPRESA,
                         ids=[f"{m} {p}" for m, p, _, _ in MATRIZ_EMPRESA])
def test_matriz_empresa_de_b_e_404_sem_dados(ambiente, method, path, body, query):
    store, company = ambiente["store"], _empresa_b(ambiente)
    if body == "corpo":
        body = {"companyId": company, "feed": "DEBITOS", "confirmacaoRaiz": RAIZ_B, "versaoConfiguracao": 1}
    store.espiando = True
    resposta = ambiente["admin"].call(method, path.format(c=company), json=body,
                                      params={"companyId": company} if query else None,
                                      headers={"Idempotency-Key": "k-06a"})
    assert resposta.status_code == 404, resposta.text
    assert resposta.json()["code"] == "EMPRESA_NAO_ENCONTRADA"
    assert store.dados == [], store.dados
    # Idêntico ao inexistente (fora o correlationId).
    inexistente = ambiente["admin"].call(method, path.format(c=str(uuid.uuid4())), json=body,
                                         params={"companyId": str(uuid.uuid4())} if query else None,
                                         headers={"Idempotency-Key": "k-06a"})
    if body and "companyId" in body:
        inexistente = ambiente["admin"].call(method, path, json={**body, "companyId": str(uuid.uuid4())},
                                             headers={"Idempotency-Key": "k-06a"})
    assert (inexistente.status_code, sem_correlacao(inexistente)) == (404, sem_correlacao(resposta))


def test_chaves_legadas_da_empresa_b_404_como_inexistente(ambiente):
    store, company = ambiente["store"], _empresa_b(ambiente)
    store.espiando = True
    for method, path in (("GET", f"/api/companies/{company}/api-keys"),
                         ("DELETE", f"/api/companies/{company}/api-keys/{KEY}")):
        resposta = ambiente["admin"].call(method, path)
        assert resposta.status_code == 404 and resposta.json() == {"detail": "Empresa não encontrada"}
        outra = ambiente["admin"].call(method, path.replace(company, str(uuid.uuid4())))
        assert (outra.status_code, outra.json()) == (404, resposta.json())
    assert store.dados == []


def test_escritas_pelo_corpo_com_raiz_de_b_404_sem_gravar(ambiente):
    store, admin, bruto = ambiente["store"], ambiente["admin"], ambiente["bruto"]
    store.espiando = True
    sync = admin.call("POST", "/api/v1/sincronizacoes", json={"environment": "demo", "baseCnpj": RAIZ_B,
                                                              "feed": "DEBITOS"}, headers={"Idempotency-Key": "k"})
    assert sync.status_code == 404 and sync.json()["code"] == "NOT_FOUND", "escopo antes de RAIZ_DE_EMPRESA_CADASTRADA"
    for path, body in (("/api/v1/historico-rfb/backfill", {"environment": "homologacao", "baseCnpj": RAIZ_B}),
                       ("/api/v1/historico-rfb/reprocessamentos",
                        {"environment": "homologacao", "baseCnpj": RAIZ_B, "jobId": JOB})):
        assert admin.call("POST", path, json=body).status_code == 404
    entrada = fx.entrada()
    entrada = copy.deepcopy(entrada)
    entrada["manifesto"]["escopo"]["baseCnpj"] = RAIZ_B
    concil = admin.call("POST", "/api/v1/conciliacoes", json={"evidenciaTipo": "SINTETICA_SOFTWARE", **entrada})
    assert concil.status_code == 404, concil.text
    gravados = admin.call("POST", "/api/v1/conciliacoes/dados-gravados", json={
        "environment": "demo", "baseCnpj": RAIZ_B, "pa": "2026-08", "corte": "2026-09-10T00:00:00Z"})
    assert gravados.status_code == 404 and gravados.json()["code"] == "NOT_FOUND", gravados.text
    contexto = {"environment": "demo", "baseCnpj": RAIZ_B, "layoutVersion": "sap-sint-1", "localidade": "pt-BR",
                "mapeamento": {"chave": "chave"}, "linhaCabecalho": 1, "separador": ";"}
    from sap_fixtures import MAPPING

    contexto["mapeamento"] = dict(MAPPING)
    envio = admin.call("POST", "/api/v1/importacoes", files={"arquivo": ("s.csv", csv_bytes(), "text/csv")},
                       data={"contexto": json.dumps(contexto)})
    assert envio.status_code == 404, envio.text
    assert bruto.gravacoes == 0, "o bruto SAP nunca é gravado fora do escopo"
    assert store.dados == [], store.dados


def test_raiz_de_a_com_id_de_b_cai_no_filtro_da_persistencia(ambiente):
    """A com a PRÓPRIA raiz e o lote de B: a política deixa passar e a persistência filtra pelo escopo (404)."""
    calls = []

    async def get_sap_lot(lote_id, environment, base_cnpj):
        from cbs.persistence import NotFound

        calls.append((str(lote_id), environment, base_cnpj))
        raise NotFound()

    ambiente["store"].get_sap_lot = get_sap_lot
    resposta = ambiente["admin"].call("GET", f"/api/v1/lotes-sap/{LOTE}", params=_escopo(RAIZ_A))
    assert resposta.status_code == 404 and resposta.json()["code"] == "LOTE_SAP_NAO_ENCONTRADO"
    assert calls == [(LOTE, "demo", RAIZ_A)]


# ---- 3. LEITURA lê e exporta; escrita = 403 sem efeito; ordem 401 -> 403 -> 422 -> 404 ----

def test_leitura_le_detalha_e_exporta_mas_nao_escreve(ambiente, monkeypatch):
    store = ambiente["store"]
    auditor, auditor_id = usuario(ambiente, "auditora@exemplo.test", {RAIZ_SINTETICA: "LEITURA"})
    escopo = _escopo(RAIZ_SINTETICA, "homologacao", pa="2026-08")
    resumo = auditor.call("GET", "/api/v1/relatorios/resumo", params={**escopo, "visao": "creditos"})
    assert resumo.status_code == 200, resumo.text
    docs = auditor.call("GET", "/api/v1/relatorios/documentos", params={**escopo, "visao": "creditos"}).json()
    doc_id = docs["itens"][0]["docId"] if "itens" in docs else docs["documentos"][0]["docId"]
    antes = len(store.auditoria)
    detalhe = auditor.call("GET", f"/api/v1/relatorios/documentos/{doc_id}", params=escopo)
    assert detalhe.status_code == 200, detalhe.text
    evento = store.auditoria[antes]
    assert (evento["acao"], evento["userId"], evento["baseCnpj"], evento["environment"]) == \
        ("DETALHE", auditor_id, RAIZ_SINTETICA, "homologacao")
    assert evento["recurso"] == "/api/v1/relatorios/documentos/{doc_id}" and doc_id not in json.dumps(evento)
    monkeypatch.setenv("CBS_EXPORTACAO_REAL", "true")
    antes = len(store.auditoria)
    arquivo = auditor.call("GET", "/api/v1/relatorios/exportacao", params={**escopo, "visao": "creditos", "formato": "csv"})
    assert arquivo.status_code == 200, arquivo.text
    exportacoes = [e for e in store.auditoria[antes:] if e["acao"] == "EXPORTACAO"]
    assert len(exportacoes) == 1 and exportacoes[0]["formato"] == "csv"
    # Escrita com LEITURA: 403 sem efeito (a demo sintética não abre escrita para quem tem vínculo LEITURA).
    store.espiando = True
    sync = auditor.call("POST", "/api/v1/sincronizacoes", json={"environment": "demo", "baseCnpj": RAIZ_SINTETICA,
                                                                "feed": "DEBITOS"}, headers={"Idempotency-Key": "k"})
    assert sync.status_code == 403 and sync.json()["code"] == "FORBIDDEN"
    confirma = auditor.call("POST", f"/api/v1/importacoes/{IMP}/confirmacoes",
                            params=_escopo(RAIZ_SINTETICA), json={}, headers={"Idempotency-Key": "k"})
    assert confirma.status_code == 403
    assert store.dados == [] and ambiente["bruto"].gravacoes == 0


def test_ordem_401_403_422_404(ambiente):
    anonimo = Client()
    assert anonimo.call("GET", "/api/v1/relatorios/resumo", params=_escopo(RAIZ_B, pa="x")).status_code == 401
    operador, _ = usuario(ambiente, "op-ordem@exemplo.test", {})
    assert operador.call("GET", "/api/v1/rfb/consultas", params={"companyId": "x"}).status_code == 403, "perfil"
    assert operador.call("GET", "/api/v1/lotes-sap", params=_escopo("curta")).status_code == 422, "formato"
    assert operador.call("GET", "/api/v1/lotes-sap/nao-uuid", params=_escopo(RAIZ_B)).status_code == 422
    assert operador.call("GET", "/api/v1/lotes-sap", params=_escopo(RAIZ_B)).status_code == 404, "escopo"


# ---- 4. Revogação vale na requisição seguinte; concessão/revogação auditadas ----

def test_revogar_e_reusar_o_mesmo_cookie_da_404(ambiente):
    store, admin = ambiente["store"], ambiente["admin"]
    store.vinculos[ambiente["admin_id"]][RAIZ_SINTETICA] = "OPERACAO"
    operador, op_id = usuario(ambiente, "op-revoga@exemplo.test", {})
    escopo = {**_escopo(RAIZ_SINTETICA, "homologacao", pa="2026-08"), "visao": "creditos"}
    assert operador.call("GET", "/api/v1/relatorios/resumo", params=escopo).status_code == 404
    concedido = admin.call("PUT", f"/api/v1/acessos/{op_id}/{RAIZ_SINTETICA}", json={"papel": "LEITURA"})
    assert concedido.status_code == 200 and concedido.json()["papel"] == "LEITURA"
    assert operador.call("GET", "/api/v1/relatorios/resumo", params=escopo).status_code == 200
    assert admin.call("DELETE", f"/api/v1/acessos/{op_id}/{RAIZ_SINTETICA}").status_code == 204
    depois = operador.call("GET", "/api/v1/relatorios/resumo", params=escopo)
    assert depois.status_code == 404 and depois.json()["code"] == "NOT_FOUND"
    acoes = [(e["acao"], e["alvoUserId"]) for e in store.auditoria if e["acao"] in ("CONCESSAO", "REVOGACAO")]
    assert acoes == [("CONCESSAO", op_id), ("REVOGACAO", op_id)]


def test_api_de_acessos_so_admin_valida_e_lista(ambiente):
    admin = ambiente["admin"]
    operador, op_id = usuario(ambiente, "op-acessos@exemplo.test", {RAIZ_A: "OPERACAO"})
    assert operador.call("GET", "/api/v1/acessos").status_code == 403
    assert operador.call("PUT", f"/api/v1/acessos/{op_id}/{RAIZ_B}", json={"papel": "OPERACAO"}).status_code == 403
    dados = admin.call("GET", "/api/v1/acessos").json()
    assert {e["baseCnpj"] for e in dados["empresas"]} == {RAIZ_A, RAIZ_B, RAIZ_SINTETICA}
    assert {"userId": op_id, "baseCnpj": RAIZ_A, "papel": "OPERACAO"}.items() <= next(
        v for v in dados["vinculos"] if v["userId"] == op_id).items()
    sem_empresa = admin.call("PUT", f"/api/v1/acessos/{op_id}/99887766", json={"papel": "LEITURA"})
    assert sem_empresa.status_code == 422 and sem_empresa.json()["code"] == "RAIZ_SEM_EMPRESA"
    assert admin.call("PUT", f"/api/v1/acessos/{uuid.uuid4()}/{RAIZ_A}", json={"papel": "LEITURA"}).status_code == 404
    for caminho, corpo in ((f"/api/v1/acessos/{op_id}/abc", {"papel": "LEITURA"}),
                           (f"/api/v1/acessos/{op_id}/{RAIZ_A}", {"papel": "ADMIN"}),
                           (f"/api/v1/acessos/nao-uuid/{RAIZ_A}", {"papel": "LEITURA"})):
        assert admin.call("PUT", caminho, json=corpo).status_code == 422
    me = operador.call("GET", "/api/auth/me").json()
    assert me["acessos"] == [{"baseCnpj": RAIZ_A, "papel": "OPERACAO"}]
    usuarios = admin.call("GET", "/api/users").json()
    assert next(u for u in usuarios if u["id"] == op_id)["acessos"] == [{"baseCnpj": RAIZ_A, "papel": "OPERACAO"}]


# ---- 5. Listas sem raiz alheia; demo sintética aberta; raiz cadastrada exige vínculo ----

def test_listas_sem_raiz_alheia(ambiente):
    operador, _ = usuario(ambiente, "op-lista@exemplo.test", {RAIZ_A: "LEITURA"})
    empresas = operador.call("GET", "/api/companies").json()
    assert [e["cnpj"][:8] for e in empresas] == [RAIZ_A]
    escopos = operador.call("GET", "/api/v1/relatorios/escopos", params={"environment": "homologacao"}).json()
    assert escopos["matrizes"] == []
    ambientes = operador.call("GET", "/api/v1/relatorios/ambientes").json()
    assert [a["environment"] for a in ambientes["ambientes"]] == ["demo"]
    admin_empresas = ambiente["admin"].call("GET", "/api/companies").json()
    assert [e["cnpj"][:8] for e in admin_empresas] == [RAIZ_A], "ADMIN também só vê o que tem vínculo"


def test_demo_sintetica_aberta_e_raiz_cadastrada_exige_vinculo(ambiente):
    store = ambiente["store"]
    operador, op_id = usuario(ambiente, "op-demo@exemplo.test", {})
    store.espiando = True
    aberta = operador.call("GET", "/api/v1/relatorios/resumo", params={**_escopo(RAIZ_SINTETICA, pa="2026-08"),
                                                                       "visao": "creditos"})
    # Aberta: a rota lê a fonte (o fake só tem lotes de homologação, então a demo responde "sem dados", não escopo).
    assert aberta.status_code != 404 or aberta.json()["code"] == "RELATORIO_ESCOPO_SEM_DADOS"
    assert store.dados, "raiz sintética do simulador é aberta na demonstração"
    store.dados.clear()
    fechada = operador.call("GET", "/api/v1/relatorios/resumo", params={**_escopo(RAIZ_A, pa="2026-08"),
                                                                        "visao": "creditos"})
    assert fechada.status_code == 404 and fechada.json()["code"] == "NOT_FOUND" and store.dados == []
    store.vinculos[op_id] = {RAIZ_A: "LEITURA"}
    vinculada = operador.call("GET", "/api/v1/relatorios/resumo", params={**_escopo(RAIZ_A, pa="2026-08"),
                                                                          "visao": "creditos"})
    assert vinculada.status_code == 404 and vinculada.json()["code"] == "RELATORIO_ESCOPO_SEM_DADOS"
    assert store.dados, "com vínculo a rota lê a fonte"


def test_empresa_criada_vincula_quem_criou(ambiente):
    admin = ambiente["admin"]
    criada = admin.call("POST", "/api/companies", json={"cnpj": "11.222.333/0001-81", "legalName": "Nova Sintética"})
    assert criada.status_code == 201, criada.text
    me = admin.call("GET", "/api/auth/me").json()
    assert {"baseCnpj": RAIZ_A, "papel": "OPERACAO"} in me["acessos"]


# ---- 6. Exportação real: flag desligada 403; sem vínculo 404; auditoria falhando 503; sucesso = 1 evento ----

def test_exportacao_real(ambiente, monkeypatch):
    store = ambiente["store"]
    auditor, _ = usuario(ambiente, "auditor-exp@exemplo.test", {RAIZ_SINTETICA: "LEITURA"})
    params = {**_escopo(RAIZ_SINTETICA, "homologacao", pa="2026-08"), "visao": "creditos", "formato": "xlsx"}
    desligada = auditor.call("GET", "/api/v1/relatorios/exportacao", params=params)
    assert desligada.status_code == 403 and desligada.json()["code"] == "EXPORTACAO_REAL_DESLIGADA"
    monkeypatch.setenv("CBS_EXPORTACAO_REAL", "true")
    ambientes = auditor.call("GET", "/api/v1/relatorios/ambientes").json()["ambientes"]
    assert next(a for a in ambientes if a["environment"] == "homologacao")["exportacao"] == \
        {"permitida": True, "motivo": None}
    sem_vinculo = auditor.call("GET", "/api/v1/relatorios/exportacao", params={**params, "baseCnpj": "00999999"})
    assert sem_vinculo.status_code == 404
    store.auditoria_fora = True
    falha = auditor.call("GET", "/api/v1/relatorios/exportacao", params=params)
    assert falha.status_code == 503 and "attachment" not in falha.headers.get("content-disposition", "")
    detalhe_falha = auditor.call("GET", f"/api/v1/relatorios/documentos/{DOC}", params=params)
    assert detalhe_falha.status_code in (404, 503)
    store.auditoria_fora = False
    antes = len(store.auditoria)
    ok = auditor.call("GET", "/api/v1/relatorios/exportacao", params=params)
    assert ok.status_code == 200 and "attachment" in ok.headers["content-disposition"]
    assert [e["acao"] for e in store.auditoria[antes:]] == ["EXPORTACAO"]


def test_detalhe_sem_auditoria_e_503_sem_dado(ambiente):
    store = ambiente["store"]
    auditor, _ = usuario(ambiente, "auditor-det@exemplo.test", {RAIZ_SINTETICA: "LEITURA"})
    escopo = _escopo(RAIZ_SINTETICA, "homologacao", pa="2026-08")
    docs = auditor.call("GET", "/api/v1/relatorios/documentos", params={**escopo, "visao": "creditos"}).json()
    doc_id = (docs.get("itens") or docs.get("documentos"))[0]["docId"]
    store.auditoria_fora = True
    resposta = auditor.call("GET", f"/api/v1/relatorios/documentos/{doc_id}", params=escopo)
    assert resposta.status_code == 503 and resposta.json()["code"] == "SERVICE_UNAVAILABLE"
    assert doc_id not in resposta.text


# ---- 7. Cookie Secure ----

@pytest.mark.parametrize(("valor", "host", "secure"), [
    (None, "cbs.empresa.example", True), (None, "127.0.0.1:8080", False), (None, "localhost:8080", False),
    (None, "[::1]:8080", False), ("1", "127.0.0.1:8080", True), ("0", "cbs.empresa.example", False),
])
def test_cookie_secure_por_variavel_e_host(ambiente, monkeypatch, valor, host, secure):
    if valor is None:
        monkeypatch.delenv("CBS_COOKIE_SECURE", raising=False)
    else:
        monkeypatch.setenv("CBS_COOKIE_SECURE", valor)
    resposta = Client().call("POST", "/api/auth/login", json={"email": "admin@exemplo.test",
                                                              "password": "senha-sintetica-123"},
                             headers={"host": host})
    assert resposta.status_code == 200, resposta.text
    cookie = resposta.headers["set-cookie"].lower()
    assert ("; secure" in cookie) is secure, cookie


# ---- SPEC 03C F2: código SAP por raiz (ADMIN com OPERACAO; vale para matriz e filiais) ----

def _codigo(http, company_id, code):
    return http.call("PUT", f"/api/companies/{company_id}/sap-code", json={"code": code})


def _filial_de_a(ambiente) -> str:
    company_id = str(uuid.uuid4())
    ambiente["store"].companies[company_id] = {"id": company_id, "cnpj": RAIZ_A + "000200", "legalName": "Filial A",
                                               "createdAt": "2026-12-24T00:00:00Z"}
    return company_id


def test_codigo_sap_preserva_zeros_normaliza_e_vale_para_a_filial(ambiente):
    admin, matriz, filial = ambiente["admin"], ambiente["empresas"][RAIZ_A], _filial_de_a(ambiente)
    assert {e["sapCode"] for e in admin.call("GET", "/api/companies").json()} == {None}
    gravado = _codigo(admin, matriz, "0001")
    assert gravado.status_code == 200, gravado.text
    assert gravado.json() == {"baseCnpj": RAIZ_A, "sapCode": "0001"}
    assert {e["id"]: e["sapCode"] for e in admin.call("GET", "/api/companies").json()} == {matriz: "0001", filial: "0001"}
    # Alterar pela filial muda a raiz inteira; minúsculas e espaços nas pontas são normalizados.
    assert _codigo(admin, filial, " 0a1b ").json()["sapCode"] == "0A1B"
    assert {e["sapCode"] for e in admin.call("GET", "/api/companies").json()} == {"0A1B"}


@pytest.mark.parametrize("code", ["", "1", "001", "00001", "00 1", "00-1", "ßab", "١٢٣٤", "0001\n0", 1, 1000, None])
def test_codigo_sap_invalido_e_422_sem_gravar_nem_ecoar(ambiente, code):
    resposta = _codigo(ambiente["admin"], ambiente["empresas"][RAIZ_A], code)
    assert resposta.status_code == 422, resposta.text
    assert set(resposta.json()["fields"]) == {"code"}
    assert ambiente["store"].codigos_sap == {}


def test_codigo_sap_de_outra_raiz_e_409_sem_dizer_de_quem(ambiente):
    store, admin = ambiente["store"], ambiente["admin"]
    store.codigos_sap = {RAIZ_B: "0002", RAIZ_A: "0001"}
    resposta = _codigo(admin, ambiente["empresas"][RAIZ_A], "0002")
    assert resposta.status_code == 409
    assert set(resposta.json()) == {"detail"}
    for segredo in (RAIZ_B, "22.333.444", "Sintética B", ambiente["empresas"][RAIZ_B]):
        assert segredo not in resposta.text
    assert store.codigos_sap == {RAIZ_B: "0002", RAIZ_A: "0001"}
    # A listagem não traz a raiz sem vínculo nem o código dela.
    assert "0002" not in admin.call("GET", "/api/companies").text


def test_codigo_sap_perfis_e_escopo(ambiente):
    store, empresas = ambiente["store"], ambiente["empresas"]
    anonimo, admin = Client(), ambiente["admin"]
    operador, _ = usuario(ambiente, "op-sap@exemplo.test", {RAIZ_A: "OPERACAO"})
    leitora, _ = usuario(ambiente, "adm-leitura@exemplo.test", {RAIZ_A: "LEITURA"}, role="ADMIN")
    store.espiando = True
    assert _codigo(anonimo, empresas[RAIZ_A], "0001").status_code == 401
    assert _codigo(operador, empresas[RAIZ_A], "0001").status_code == 403, "OPERADOR não altera nem com OPERACAO"
    somente = _codigo(leitora, empresas[RAIZ_A], "0001")
    assert (somente.status_code, somente.json()) == (403, {"detail": "Seu acesso a esta empresa é somente leitura"})
    fora, fantasma = _codigo(admin, empresas[RAIZ_B], "0001"), _codigo(admin, uuid.uuid4(), "0001")
    assert (fora.status_code, fora.json()) == (404, {"detail": "Empresa não encontrada"})
    assert (fantasma.status_code, fantasma.json()) == (404, fora.json())
    assert store.dados == [] and store.codigos_sap == {}
    # Quem só lê continua vendo o código da empresa vinculada.
    store.codigos_sap[RAIZ_A] = "0001"
    assert [e["sapCode"] for e in operador.call("GET", "/api/companies").json()] == ["0001"]
