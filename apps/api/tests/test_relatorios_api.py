"""SPEC 05H · E3 e 05I · E7: rotas GET /api/v1/relatorios/*. Somente dados sintéticos; nenhuma escrita, rede ou Receita.

A Receita vem de um banco fake (`BancoFake`) carregado como o worker gravaria; o SAP segue do cenário sintético.
"""
import csv
import io
import json
import shutil
import uuid
from decimal import Decimal
from pathlib import Path

import httpx
import openpyxl
import pytest
from relatorios_cenario import BancoFake
from test_auth_companies import Client, register
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth, rfb_credenciais
from cbs.main import app
from cbs.persistence import get_persistence
from cbs.relatorios import COLUNAS_VALOR, ORDEM_VISAO
from cbs.relatorios_api import FontesRelatorio, get_fontes
from cbs.relatorios_fontes import CacheReceita

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "fixtures" / "relatorios"
ENVELOPE = {"code", "message", "correlationId", "retryable"}
FORNECEDOR_A = "99900002" + "000100"
BASE = "/api/v1/relatorios"


class ReadOnlyStore(AuthFakeStore):
    def __init__(self, banco=None):
        super().__init__()
        self.banco = banco or BancoFake()

    async def rfb_snapshot_head(self, *args, **kwargs):
        return await self.banco.rfb_snapshot_head(*args, **kwargs)

    async def rfb_snapshot(self, *args, **kwargs):
        return await self.banco.rfb_snapshot(*args, **kwargs)

    async def rfb_scopes(self, *args, **kwargs):
        return await self.banco.rfb_scopes(*args, **kwargs)

    async def rfb_history_aggregate(self, *args, **kwargs):
        return await self.banco.rfb_history_aggregate(*args, **kwargs)

    async def rfb_history_rows(self, *args, **kwargs):
        return await self.banco.rfb_history_rows(*args, **kwargs)

    async def rfb_supplier_links(self, *args, **kwargs):
        return await self.banco.rfb_supplier_links(*args, **kwargs)

    async def rfb_darf_lines(self, *args, **kwargs):
        return await self.banco.rfb_darf_lines(*args, **kwargs)

    async def rfb_history_versions(self, *args, **kwargs):
        return await self.banco.rfb_history_versions(*args, **kwargs)

    async def rfb_feed_status(self, *args, **kwargs):
        return await self.banco.rfb_feed_status(*args, **kwargs)

    def __getattr__(self, name):
        if name.startswith(("create_sync", "register_", "enqueue", "claim", "complete", "fail_", "promote", "confirm")):
            raise AssertionError(f"escrita proibida em GET: {name}")
        raise AttributeError(name)


@pytest.fixture
def client(monkeypatch):
    async def no_network(*_args, **_kwargs):
        raise AssertionError("transporte de rede chamado em relatório local")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    store = ReadOnlyStore()
    app.dependency_overrides[get_persistence] = lambda: store
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(store, FIXTURES, cache=CacheReceita())
    auth.limiter.failures.clear()
    http = Client()
    assert register(http).status_code == 201
    http.store = store
    yield http
    app.dependency_overrides.clear()


def get(http, path, **params):
    query = {"environment": "demo", "baseCnpj": "00123456", "pa": "2026-08"}
    query.update({key: value for key, value in params.items() if value is not None})
    return http.call("GET", f"{BASE}{path}", params=query)


def ok(response):
    assert response.status_code == 200, response.text
    assert "niConsumidor" not in response.text
    return response.json()


def envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) == ENVELOPE and data["code"] == code
    return data


def sem_eco(response, valores):
    """Nenhum valor recebido volta no corpo de erro. O correlationId é o UUID gerado (o mesmo do cabeçalho) e fica
    fora da busca de substring: seus dígitos hexadecimais podem conter, por acaso, valores como "1e3" ou "1234"."""
    data = response.json()
    correlation = data["correlationId"]
    assert response.headers["X-Correlation-Id"] == correlation
    assert str(uuid.UUID(correlation)) == correlation
    restante = json.dumps({k: v for k, v in data.items() if k != "correlationId"}, ensure_ascii=False)
    for valor in valores:
        assert valor not in restante, valor
        assert valor not in response.text.replace(correlation, ""), valor


def todas_as_paginas(http, visao, indicador, **filtros):
    pagina, itens, primeira = 1, [], None
    while True:
        data = ok(get(http, "/documentos", visao=visao, indicador=indicador, pagina=pagina, tamanho=2, **filtros))
        primeira = primeira or data
        itens.extend(data["itens"])
        if pagina >= data["totalPaginas"]:
            return primeira, itens
        pagina += 1


FILTROS = [{}, {"parceiro": FORNECEDOR_A}, {"situacao": "conciliado"}, {"nota": "101"}, {"chave": "70000"}]


@pytest.mark.parametrize("filtros", FILTROS)
@pytest.mark.parametrize("visao", list(ORDEM_VISAO))
def test_indicador_fecha_com_todas_as_paginas(client, visao, filtros):
    resumo = ok(get(client, "/resumo", visao=visao, **filtros))
    assert resumo["indicadores"], visao
    for item in resumo["indicadores"]:
        primeira, itens = todas_as_paginas(client, visao, item["id"], **filtros)
        assert primeira["total"] == item["documentos"] == len(itens)
        assert primeira["valorComposicao"] == item["valor"]
        soma = sum((Decimal(i["contribuicao"]) for i in itens), Decimal("0.00"))
        assert (None if not itens else f"{soma:.2f}") == item["valor"], item["id"]
        assert len({i["docId"] for i in itens}) == len(itens)


def test_escopos(client):
    data = ok(client.call("GET", f"{BASE}/escopos", params={"environment": "demo"}))
    assert data == {"matrizes": [{"baseCnpj": "00123456", "pas": ["2026-08", "2026-09"]},
                                 {"baseCnpj": "00999999", "pas": ["2026-08"]}]}


def test_resumo_contexto_e_totais(client):
    data = ok(get(client, "/resumo", visao="creditos"))
    contexto = data["contexto"]
    assert contexto["aprovacaoFiscal"] == "NAO_APROVADA" and contexto["evidencia"] == "SINTETICA_SOFTWARE"
    assert contexto["corte"] == "2026-09-05T12:00:00Z"
    assert contexto["cobertura"]["sap"]["entrada"] == {"situacao": "COMPLETA", "motivos": [],
                                                       "origem": "DECLARADA_PELO_CENARIO_SINTETICO"}
    assert contexto["cobertura"]["receita"]["entrada"] == {"situacao": "INCOMPLETA", "motivos": ["SEM_BASELINE"],
                                                           "origem": "PERSISTIDA_NO_BANCO"}
    valores = {item["id"]: item["valor"] for item in data["indicadores"]}
    assert valores["credito_apropriado"] == "150.00" and valores["credito_saldo"] == "130.00"
    # Omitido em todos os registros existentes = 0,00 por omissão (D9), visível; null fica para "sem registro".
    excedente = next(item for item in data["indicadores"] if item["id"] == "credito_excedente")
    assert (excedente["valor"], excedente["omitidosZero"], excedente["documentos"]) == ("0.00", 6, 6)
    assert data["recorte"] == "PERIODO_COMPLETO"


def test_lista_e_detalhe_do_aceite(client):
    lista = ok(get(client, "/documentos", visao="conciliacao", nota="101"))
    (item,) = lista["itens"]
    assert item["apuracao"]["status"] == "conciliado" and item["apuracao"]["delta"] == "0.00"
    assert item["apropriacao"] == {"status": "apropriacao_divergente", "motivo": None, "ladoObservado": None,
                                   "receita": "60.00", "sap": "58.00", "delta": "-2.00"}
    detalhe = ok(get(client, f"/documentos/{item['docId']}"))
    assert detalhe["docId"] == item["docId"] and detalhe["linhasSap"][0]["creditoApropriado"] == "58.00"
    assert detalhe["evidencia"]["sap"]["homologacaoApropriacao"] == "SINTETICA"
    saida = ok(get(client, "/documentos", visao="debitos", nota="201"))["itens"][0]
    assert saida["apropriacao"] is None


@pytest.mark.parametrize(("apropriado_sap", "status", "delta"), [
    ("58.00", "apropriacao_divergente", "-2.00"), (None, "apropriacao_nao_informada", None)])
def test_04b_estagios_e_saldo_vem_da_receita_com_ou_sem_apropriado_no_sap(client, tmp_path, apropriado_sap, status, delta):
    shutil.copytree(FIXTURES, tmp_path / "relatorios")
    caminho = tmp_path / "relatorios" / "00123456" / "sap-2026-08.json"
    sap = json.loads(caminho.read_text(encoding="utf-8"))
    linha = next(item for item in sap["linhas"] if item["itemId"] == "E101-1")
    assert linha.pop("creditoApropriado") == "58.00"
    if apropriado_sap is not None:
        linha["creditoApropriado"] = apropriado_sap
    caminho.write_text(json.dumps(sap), encoding="utf-8")
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(client.store, tmp_path / "relatorios",
                                                                   cache=CacheReceita())
    (item,) = ok(get(client, "/documentos", visao="conciliacao", nota="101"))["itens"]
    detalhe = ok(get(client, f"/documentos/{item['docId']}"))
    assert (detalhe["apuracao"]["status"], detalhe["apuracao"]["delta"]) == ("conciliado", "0.00")
    apropriacao = detalhe["apropriacao"]
    assert (apropriacao["status"], apropriacao["receita"], apropriacao["sap"], apropriacao["delta"]) == (
        status, "60.00", apropriado_sap, delta)
    estagios = {e["metrica"]: (e["valor"], e["origemValor"]) for e in detalhe["estagiosReceita"]}
    assert {m: estagios[m] for m in ("CREDITO_APURADO", "CREDITO_APROPRIADO", "CREDITO_UTILIZADO", "CREDITO_SALDO")} == {
        "CREDITO_APURADO": ("100.00", "INFORMADO"), "CREDITO_APROPRIADO": ("60.00", "INFORMADO"),
        "CREDITO_UTILIZADO": ("20.00", "INFORMADO"), "CREDITO_SALDO": ("40.00", "INFORMADO")}


def test_paginacao_com_pagina_2(client):
    data = ok(get(client, "/documentos", visao="conciliacao", tamanho=10, pagina=2))
    assert data["total"] == 12 and data["totalPaginas"] == 2 and len(data["itens"]) == 2


def test_cobertura_pendente_e_matriz_sem_sap(client):
    pendente = ok(get(client, "/documentos", visao="conciliacao", pa="2026-09", situacao="cobertura_pendente"))
    assert pendente["total"] == 1 and pendente["itens"][0]["apuracao"]["ladoObservado"] == "SAP"
    saldo = ok(get(client, "/resumo", visao="saldo", baseCnpj="00999999"))
    valores = {item["id"]: item["valor"] for item in saldo["indicadores"]}
    assert valores == {"debito_saldo": "0.00", "credito_saldo": None}
    assert saldo["contexto"]["cobertura"]["sap"]["saida"]["situacao"] == "NAO_IMPORTADA"
    detalhe_id = ok(get(client, "/documentos", visao="debitos", baseCnpj="00999999"))["itens"][0]["docId"]
    evid = ok(get(client, f"/documentos/{detalhe_id}", baseCnpj="00999999"))["evidencia"]
    assert evid["sap"] is None and evid["receita"] is not None


def test_sem_sessao_401(client):
    client.call("POST", "/api/auth/logout")
    envelope(get(client, "/resumo", visao="creditos"), 401, "UNAUTHENTICATED")


def test_ambiente_real_sem_lotes_nao_mistura_com_demo(client):
    """SPEC 06E: os lotes do cenário estão em demo; os ambientes reais não os enxergam."""
    envelope(get(client, "/resumo", visao="creditos", environment="producao"), 404, "RELATORIO_ESCOPO_SEM_DADOS")
    assert ok(client.call("GET", f"{BASE}/escopos", params={"environment": "homologacao"})) == {"matrizes": []}


@pytest.mark.parametrize("params", [
    {"visao": "liquido"},
    {"visao": "creditos", "operacao": "saida"},
    {"visao": "debitos", "situacao": "apropriacao_divergente"},
    {"visao": "debitos", "indicador": "credito_apurado"},
    {"visao": "creditos", "indicador": "inexistente"},
    {"visao": "creditos", "parceiro": "99.900"},
    {"visao": "creditos", "nota": "1234567890"},
    {"visao": "creditos", "chave": "<script>"},
    {"visao": "creditos", "tamanho": 101},
    {"visao": "creditos", "pagina": 0},
    {"visao": "creditos", "situacao": "qualquer"},
    {"visao": "creditos", "baseCnpj": "1234"},
    {"visao": "creditos", "pa": "08/2026"},
])
def test_entrada_invalida_nao_e_ecoada(client, params):
    path = "/documentos" if "indicador" in params or "tamanho" in params or "pagina" in params else "/resumo"
    response = get(client, path, **params)
    envelope(response, 422, "INVALID")
    sem_eco(response, [value for value in params.values() if isinstance(value, str) and len(value) > 3])


def test_escopo_sem_dados_e_documento_inexistente(client):
    envelope(get(client, "/resumo", visao="creditos", pa="2026-12"), 404, "RELATORIO_ESCOPO_SEM_DADOS")
    envelope(get(client, "/resumo", visao="creditos", baseCnpj="00000001"), 404, "RELATORIO_ESCOPO_SEM_DADOS")
    envelope(get(client, "/documentos/" + "0" * 32), 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")
    envelope(get(client, "/documentos/XYZ"), 422, "INVALID")


def test_documento_de_outro_escopo_nao_aparece(client):
    doc = ok(get(client, "/documentos", visao="debitos", nota="201"))["itens"][0]["docId"]
    envelope(get(client, f"/documentos/{doc}", pa="2026-09"), 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")


def test_fonte_invalida_e_503_nunca_total_parcial(client, tmp_path):
    copia = tmp_path / "relatorios"
    shutil.copytree(FIXTURES, copia)
    (copia / "00123456" / "sap-2026-08.json").write_text("{", encoding="utf-8")
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(client.store, copia, cache=CacheReceita())
    envelope(get(client, "/resumo", visao="creditos"), 503, "SERVICE_UNAVAILABLE")


# ---- SPEC 05I · E7: Receita do banco, sem fallback para arquivo ----

PROIBIDAS = ("rawRef", "contentHash", "attributes", "niConsumidor")


def _chaves(valor):
    if isinstance(valor, dict):
        for chave, interno in valor.items():
            yield chave
            yield from _chaves(interno)
    elif isinstance(valor, list):
        for item in valor:
            yield from _chaves(item)


def test_escopos_vem_do_banco_e_banco_vazio_e_lista_vazia(client):
    client.store.banco.fatos[("77000009", "DEBITOS")] = []
    data = ok(client.call("GET", f"{BASE}/escopos", params={"environment": "demo"}))
    assert [m["baseCnpj"] for m in data["matrizes"]] == ["00123456", "00999999"]
    client.store.banco = BancoFake(vazio=True)
    assert ok(client.call("GET", f"{BASE}/escopos", params={"environment": "demo"})) == {"matrizes": []}


def test_sem_lote_e_404_com_orientacao_e_sem_ler_arquivo(client, tmp_path, monkeypatch):
    from cbs import relatorios_fontes

    def proibido(*_args, **_kwargs):
        raise AssertionError("Receita lida de arquivo")

    monkeypatch.setattr(relatorios_fontes.FonteReceitaSintetica, "carregar", proibido)
    monkeypatch.setattr(relatorios_fontes, "build_official_catalog", proibido)
    client.store.banco = BancoFake(vazio=True)
    data = envelope(get(client, "/resumo", visao="creditos"), 404, "RELATORIO_ESCOPO_SEM_DADOS")
    assert "Sincronize" in data["message"]


def test_diretorio_de_fixtures_inexistente_nao_impede_a_receita_do_banco(client, tmp_path, monkeypatch):
    from cbs import relatorios_fontes

    monkeypatch.setattr(relatorios_fontes, "build_official_catalog",
                        lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("parser de arquivo chamado")))
    nada = tmp_path / "nao-existe"
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(client.store, nada, cache=CacheReceita())
    data = ok(get(client, "/resumo", visao="creditos"))
    valores = {item["id"]: item["valor"] for item in data["indicadores"]}
    assert valores["credito_apurado"] == "505.00"
    assert data["contexto"]["cobertura"]["sap"]["entrada"]["situacao"] == "NAO_IMPORTADA"
    assert data["contexto"]["corte"] == "2026-10-06T08:00:00Z", "sem cenário SAP, o corte é o conhecido da Receita"


def test_procedencia_demo_e_simulador_no_contexto_e_na_evidencia(client):
    """SPEC 06E (defeito): dado do ambiente demo vem do simulador e nunca é rotulado como Receita Federal, mesmo com
    a procedência RECEITA_FEDERAL gravada no lote (o registro existente não é alterado)."""
    data = ok(get(client, "/documentos", visao="conciliacao", nota="101"))
    procedencia = data["contexto"]["procedencia"]
    assert procedencia["receita"]["rotulo"] == "Simulador (demonstração)"
    assert procedencia["receita"]["codigo"] == "SIMULADOR" and procedencia["receita"]["ambiente"] == "demo"
    assert "Receita Federal" not in str(data["contexto"])
    assert set(procedencia["receita"]["feeds"]) == {"DEBITOS", "CREDITOS"}
    assert procedencia["receita"]["feeds"]["CREDITOS"]["loteId"].endswith("000000000002")
    assert procedencia["sap"] == {"rotulo": "SAP (cenário sintético)", "codigo": "SINTETICA_SOFTWARE"}
    item = data["itens"][0]
    assert item["parceiro"]["origem"] == "SAP" and item["parceiroMotivo"] is None
    detalhe = ok(get(client, f"/documentos/{item['docId']}"))
    assert detalhe["evidencia"]["receita"]["tipo"] == "LOTE_PERSISTIDO_NO_BANCO"
    assert detalhe["evidencia"]["receita"]["procedencia"] == {"rotulo": "Simulador (demonstração)", "codigo": "SIMULADOR",
                                                              "ambiente": "demo"}
    assert detalhe["registrosReceita"][0]["lote"]["loteId"] == procedencia["receita"]["feeds"]["CREDITOS"]["loteId"]
    assert detalhe["registrosReceita"][0]["emissao"].startswith("2026-08")


def test_contrato_05h_preservado_e_so_acrescido(client):
    resumo = ok(get(client, "/resumo", visao="conciliacao"))
    assert {"environment", "baseCnpj", "pa", "corte", "evidencia", "aprovacaoFiscal", "regras", "cobertura"} <= set(
        resumo["contexto"])
    lista = ok(get(client, "/documentos", visao="conciliacao"))
    item = lista["itens"][0]
    assert {"docId", "operacao", "chave", "numero", "parceiro", "apuracao", "apropriacao", "estagios",
            "quantidadeLinhasSap", "contribuicao"} <= set(item)
    detalhe = ok(get(client, f"/documentos/{item['docId']}"))
    assert {"estagiosReceita", "registrosReceita", "linhasSap", "somaLinhasSap", "evidencia", "contexto"} <= set(detalhe)


def test_nenhuma_resposta_traz_campo_proibido(client):
    respostas = [ok(get(client, "/resumo", visao=v)) for v in ORDEM_VISAO]
    lista = ok(get(client, "/documentos", visao="conciliacao", tamanho=100))
    respostas.append(lista)
    respostas.extend(ok(get(client, f"/documentos/{i['docId']}")) for i in lista["itens"])
    respostas.append(ok(client.call("GET", f"{BASE}/escopos", params={"environment": "demo"})))
    for resposta in respostas:
        assert not set(_chaves(resposta)) & set(PROIBIDAS)


def test_banco_indisponivel_e_503(client):
    from cbs.persistence import PersistenceError

    client.store.banco.falha = PersistenceError("indisponível")
    envelope(get(client, "/resumo", visao="creditos"), 503, "SERVICE_UNAVAILABLE")
    envelope(client.call("GET", f"{BASE}/escopos", params={"environment": "demo"}), 503, "SERVICE_UNAVAILABLE")


def _indicadores(http, visao):
    return {item["id"]: item for item in ok(get(http, "/resumo", visao=visao))["indicadores"]}


def test_02f_conflito_de_versao_e_ambiguo_fora_dos_totais_e_sem_valor(client):
    (alvo,) = ok(get(client, "/documentos", visao="conciliacao", nota="101"))["itens"]
    antes = {**_indicadores(client, "creditos"), **_indicadores(client, "conciliacao")}
    fatos = client.store.banco.fatos[("00123456", "CREDITOS")]
    marcados = [f for f in fatos if f["documentKey"] == alvo["chave"] and f["metric"] == "CREDITO_APURADO"]
    assert len(marcados) == 1
    marcados[0]["conflitoVersao"] = True

    depois = {**_indicadores(client, "creditos"), **_indicadores(client, "conciliacao")}
    for ident, metrica in (("credito_apurado", "CREDITO_APURADO"), ("credito_apropriado", "CREDITO_APROPRIADO")):
        contribuicao = Decimal(alvo["estagios"][metrica]["valor"])
        assert Decimal(depois[ident]["valor"]) == Decimal(antes[ident]["valor"]) - contribuicao, ident
        assert depois[ident]["documentos"] == antes[ident]["documentos"] - 1, ident
        assert depois[ident]["semValor"] == antes[ident]["semValor"] + 1, ident
    for ident, lado in (("entrada_sap_cbs", "sap"), ("entrada_delta", "delta")):
        assert Decimal(depois[ident]["valor"]) == Decimal(antes[ident]["valor"]) - Decimal(alvo["apuracao"][lado])

    (item,) = ok(get(client, "/documentos", visao="conciliacao", nota="101"))["itens"]
    assert item["docId"] == alvo["docId"]
    assert item["apuracao"] == {"status": "ambiguo", "motivo": "CONFLITO_VERSAO", "ladoObservado": None,
                                "receita": None, "sap": None, "delta": None}
    assert item["apropriacao"]["status"] == "ambiguo" and item["apropriacao"]["motivo"] == "CONFLITO_VERSAO"
    assert item["estagios"] == {}
    ambiguos = ok(get(client, "/documentos", visao="conciliacao", situacao="ambiguo"))["itens"]
    assert alvo["docId"] in {i["docId"] for i in ambiguos}
    detalhe = ok(get(client, f"/documentos/{alvo['docId']}"))
    assert detalhe["estagiosReceita"] == [] and detalhe["registrosReceita"] == []
    # O total continua fechando com a composição paginada.
    for ident in ("credito_apurado", "credito_apropriado", "entrada_sap_cbs"):
        visao = "creditos" if ident.startswith("credito") else "conciliacao"
        primeira, itens = todas_as_paginas(client, visao, ident)
        assert primeira["valorComposicao"] == depois[ident]["valor"]
        assert alvo["docId"] not in {i["docId"] for i in itens}


def test_02f_snapshot_indisponivel_depois_do_cabeca_e_503(client):
    from cbs.persistence import PersistenceError

    async def falha(*_args, **_kwargs):
        raise PersistenceError("indisponível")

    client.store.banco.rfb_snapshot = falha
    envelope(get(client, "/resumo", visao="creditos"), 503, "SERVICE_UNAVAILABLE")
    envelope(get(client, "/documentos", visao="conciliacao"), 503, "SERVICE_UNAVAILABLE")


def test_logs_sem_cnpj_chave_ou_valor(client, caplog):
    import logging

    caplog.set_level(logging.DEBUG)
    lista = ok(get(client, "/documentos", visao="conciliacao", tamanho=100))
    ok(get(client, f"/documentos/{lista['itens'][0]['docId']}"))
    client.store.banco = BancoFake(vazio=True)
    get(client, "/resumo", visao="creditos")
    # Só os loggers da aplicação: o log de acesso com a query é a pendência já registrada na 05H.
    texto = "\n".join(record.getMessage() for record in caplog.records if record.name.startswith("cbs"))
    assert "relatorio_fonte" in texto
    for item in lista["itens"]:
        assert item["chave"] not in texto
        if item["parceiro"]:
            assert item["parceiro"]["cnpj"] not in texto
    assert "00123456" not in texto and "505.00" not in texto


# ---- SPEC 06E · dados do ambiente real ativo (Produção Restrita), só o lado Receita ----

@pytest.fixture
def real(monkeypatch):
    async def no_network(*_args, **_kwargs):
        raise AssertionError("transporte de rede chamado em relatório local")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    monkeypatch.setenv("CBS_RFB_REAL_UI", "true")
    store = ReadOnlyStore(BancoFake(ambiente="homologacao"))
    app.dependency_overrides[get_persistence] = lambda: store
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(store, FIXTURES, cache=CacheReceita())
    auth.limiter.failures.clear()
    http = Client()
    assert register(http).status_code == 201
    http.store = store
    yield http
    app.dependency_overrides.clear()


QAS_ROTULO = "Receita Federal · Produção Restrita (QAS)"


def test_qas_le_lotes_do_banco_sem_sap_e_com_ambiente_visivel(real):
    escopos = ok(real.call("GET", f"{BASE}/escopos", params={"environment": "homologacao"}))
    assert {m["baseCnpj"] for m in escopos["matrizes"]} == {"00123456", "00999999"}
    data = ok(get(real, "/resumo", visao="conciliacao", environment="homologacao"))
    contexto = data["contexto"]
    assert contexto["environment"] == "homologacao" and contexto["evidencia"] == "RECEITA_SEM_SAP"
    assert contexto["procedencia"]["receita"]["rotulo"] == QAS_ROTULO
    assert contexto["procedencia"]["receita"]["codigo"] == "RECEITA_FEDERAL"
    assert contexto["procedencia"]["receita"]["ambiente"] == "homologacao"
    assert contexto["procedencia"]["sap"] == {"rotulo": "SAP não disponível", "codigo": "NAO_DISPONIVEL"}
    assert contexto["cobertura"]["sap"]["entrada"] == {"situacao": "NAO_IMPORTADA", "motivos": ["SAP_NAO_DISPONIVEL"],
                                                       "origem": "SEM_FONTE_SAP"}
    assert contexto["corte"] == "2026-10-06T08:00:00Z", "sem SAP sintético: o corte é o conhecido da Receita"
    valores = {item["id"]: item["valor"] for item in data["indicadores"]}
    assert valores["credito_apurado"] is not None and valores["entrada_sap_cbs"] is None
    lista = ok(get(real, "/documentos", visao="conciliacao", environment="homologacao", tamanho=100))
    assert lista["itens"] and all(item["quantidadeLinhasSap"] == 0 for item in lista["itens"])
    assert {item["apuracao"]["status"] for item in lista["itens"]} <= {"cobertura_pendente", "nao_comparavel"}
    detalhe = ok(get(real, f"/documentos/{lista['itens'][0]['docId']}", environment="homologacao"))
    assert detalhe["linhasSap"] == [] and detalhe["evidencia"]["sap"] is None
    assert detalhe["evidencia"]["receita"]["procedencia"] == {"rotulo": QAS_ROTULO, "codigo": "RECEITA_FEDERAL",
                                                              "ambiente": "homologacao"}
    assert set(real.store.banco.ambientes_lidos) == {"homologacao"}, "QAS nunca mistura com demo"


def test_qas_nao_mistura_com_demo(real):
    """Os lotes estão só em homologacao: a demonstração não os enxerga."""
    assert ok(real.call("GET", f"{BASE}/escopos", params={"environment": "demo"})) == {"matrizes": []}
    envelope(get(real, "/resumo", visao="creditos"), 404, "RELATORIO_ESCOPO_SEM_DADOS")


def test_ambiente_real_sem_lotes_e_404_e_desconhecido_e_422(real, monkeypatch):
    """Seletor por lotes: qualquer ambiente real é legível por ADMIN (leitura do banco, sem chamar a Receita); sem
    lote = 404 sem dados; fora do catálogo = 422. Independe do modo real e do ambiente ativo."""
    envelope(get(real, "/resumo", visao="creditos", environment="producao"), 404, "RELATORIO_ESCOPO_SEM_DADOS")
    monkeypatch.setenv("CBS_RFB_REAL_UI", "false")
    assert ok(get(real, "/resumo", visao="creditos", environment="homologacao"))["contexto"]["environment"] == "homologacao"
    envelope(get(real, "/resumo", visao="creditos", environment="qas"), 422, "INVALID")


def test_ambiente_real_exige_vinculo_e_nao_perfil(real):
    """SPEC 06A: o perfil ADMIN deixou de ser a regra; quem tem vínculo com a raiz lê o ambiente real."""
    real.store.estrito = True
    created = real.call("POST", "/api/users", json={"name": "Operadora Sintética", "email": "op@exemplo.test",
                                                     "password": "senha-sintetica-123", "role": "OPERADOR"})
    assert created.status_code == 201, created.text
    operator = Client()
    login = operator.call("POST", "/api/auth/login", json={"email": "op@exemplo.test",
                                                           "password": "senha-sintetica-123"})
    assert login.status_code == 200, login.text
    envelope(get(operator, "/resumo", visao="creditos", environment="homologacao"), 404, "NOT_FOUND")
    ambientes = ok(operator.call("GET", f"{BASE}/ambientes"))
    assert [a["environment"] for a in ambientes["ambientes"]] == ["demo"]
    real.store.vinculos[created.json()["id"]] = {"00123456": "LEITURA"}
    assert get(operator, "/resumo", visao="creditos", environment="homologacao").status_code == 200
    ambientes = ok(operator.call("GET", f"{BASE}/ambientes"))
    assert [a["environment"] for a in ambientes["ambientes"]] == ["demo", "homologacao"]
    escopos = ok(operator.call("GET", f"{BASE}/escopos", params={"environment": "homologacao"}))
    assert [m["baseCnpj"] for m in escopos["matrizes"]] == ["00123456"], "sem a raiz alheia 00999999"


def test_ambientes_lista_demo_e_o_real_ativo_com_lotes(real, monkeypatch):
    data = ok(real.call("GET", f"{BASE}/ambientes"))
    assert data == {"ambientes": [
        {"environment": "demo", "rotulo": "Demonstração", "fonte": "Simulador",
         "exportacao": {"permitida": True, "motivo": None}},
        {"environment": "homologacao", "rotulo": "Produção Restrita (QAS)", "fonte": "Receita Federal",
         "exportacao": {"permitida": False, "motivo": "EXPORTACAO_REAL_DESLIGADA"}},
    ]}
    async def producao(_store):
        return "producao"

    monkeypatch.setattr(rfb_credenciais, "active_environment", producao)
    monkeypatch.setenv("CBS_RFB_REAL_UI", "false")
    data = ok(real.call("GET", f"{BASE}/ambientes"))
    assert [a["environment"] for a in data["ambientes"]] == ["demo", "homologacao"], \
        "o seletor segue os lotes gravados (produção sem lotes não aparece), não o ambiente ativo"


def test_ambientes_sem_modo_real_so_demo(client):
    data = ok(client.call("GET", f"{BASE}/ambientes"))
    assert [a["environment"] for a in data["ambientes"]] == ["demo"]


# ---- SPEC 05J · ordenação, totais, filtros novos e exportação ----

@pytest.mark.parametrize(("visao", "campo"), [("conciliacao", "delta"), ("creditos", "apurado"),
                                               ("debitos", "saldo_devedor"), ("saldo", "nota")])
def test_05j_ordenacao_vale_entre_paginas(client, visao, campo):
    for direcao in ("asc", "desc"):
        inteira = ok(get(client, "/documentos", visao=visao, ordenar=campo, direcao=direcao, tamanho=100))
        assert inteira["ordenacao"] == {"campo": campo, "direcao": direcao}
        paginas, pagina = [], 1
        while True:
            data = ok(get(client, "/documentos", visao=visao, ordenar=campo, direcao=direcao, tamanho=2,
                          pagina=pagina))
            paginas += data["itens"]
            if pagina >= data["totalPaginas"]:
                break
            pagina += 1
        assert [i["docId"] for i in paginas] == [i["docId"] for i in inteira["itens"]]


def test_05j_ordenar_delta_desc_por_valor_e_ausente_no_fim(client):
    itens = ok(get(client, "/documentos", visao="conciliacao", ordenar="delta", direcao="desc", tamanho=100))["itens"]
    deltas = [i["apuracao"]["delta"] for i in itens]
    presentes = [Decimal(d) for d in deltas if d is not None]
    assert presentes == sorted(presentes, reverse=True)
    assert deltas[:len(presentes)] == [f"{d:.2f}" for d in presentes] and all(d is None for d in deltas[len(presentes):])


@pytest.mark.parametrize("params", [
    {"visao": "debitos", "ordenar": "receita"}, {"visao": "creditos", "ordenar": "contribuicao"},
    {"visao": "creditos", "ordenar": "<script>"}, {"visao": "creditos", "ordenar": "apurado", "direcao": "x"},
    {"visao": "creditos", "valorCampo": "apurado", "valorMin": "10.00", "valorMax": "1.00"},
    {"visao": "creditos", "valorMin": "1.00"}, {"visao": "creditos", "valorCampo": "apurado", "valorMin": "1e3"},
    {"visao": "creditos", "emissaoDe": "2026-02-30"}, {"visao": "creditos", "emissaoDe": "10/08/2026"},
    {"visao": "creditos", "serie": "1234"}, {"visao": "creditos", "origem": "-1"},
])
def test_05j_entrada_invalida_e_422_sem_eco(client, params):
    rotas = ("/documentos",) if "ordenar" in params else ("/documentos", "/resumo", "/exportacao")
    for rota in rotas:
        resposta = get(client, rota, **({"formato": "csv"} if rota == "/exportacao" else {}), **params)
        envelope(resposta, 422, "INVALID")
        sem_eco(resposta, [v for v in params.values() if v not in ("creditos", "debitos") and len(v) > 2])


def test_05j_rodape_igual_ao_kpi_e_soma_de_todas_as_paginas(client):
    for visao in ORDEM_VISAO:
        kpis = {item["id"]: item["valor"] for item in ok(get(client, "/resumo", visao=visao))["indicadores"]}
        primeira = ok(get(client, "/documentos", visao=visao, tamanho=2))
        for total in primeira["totais"]:
            for coluna in total["colunas"]:
                ident = COLUNAS_VALOR[visao][coluna["id"]][total["operacao"]]
                assert coluna["valor"] == kpis[ident], (visao, coluna)
    totais = ok(get(client, "/documentos", visao="creditos"))["totais"]
    assert {c["id"]: c["valor"] for c in totais[0]["colunas"]} == {
        "apurado": "505.00", "apropriado": "150.00", "a_apropriar": "110.00", "saldo_credor": "130.00"}
    debitos = ok(get(client, "/documentos", visao="debitos"))["totais"][0]["colunas"]
    assert {c["id"]: c["valor"] for c in debitos if c["id"] in ("apurado", "saldo_devedor")} == {
        "apurado": "633.00", "saldo_devedor": "573.00"}


def _csv(resposta):
    assert resposta.status_code == 200, resposta.text
    assert resposta.content.startswith(b"\xef\xbb\xbf")
    texto = resposta.content.decode("utf-8-sig")
    assert "\r\n" in texto and "\n" not in texto.replace("\r\n", "")
    return list(csv.reader(io.StringIO(texto, newline=""), delimiter=";"))


def exportar(http, **params):
    return get(http, "/exportacao", **params)


def test_05j_exportacao_csv_mesmo_conjunto_da_tela_e_cabecalhos(client):
    filtros = {"parceiro": FORNECEDOR_A}
    lista = ok(get(client, "/documentos", visao="conciliacao", ordenar="nota", direcao="desc", tamanho=100, **filtros))
    resposta = exportar(client, visao="conciliacao", formato="csv", ordenar="nota", direcao="desc", **filtros)
    linhas = _csv(resposta)
    cabecalho, corpo = linhas[0], linhas[1:]
    assert len(corpo) == lista["total"]
    chave = cabecalho.index("Chave de acesso")
    assert [linha[chave] for linha in corpo] == [i["chave"] for i in lista["itens"]]
    assert all(len(linha[chave]) == 44 for linha in corpo)
    assert resposta.headers["cache-control"] == "no-store" and resposta.headers["x-content-type-options"] == "nosniff"
    disposicao = resposta.headers["content-disposition"]
    assert disposicao == 'attachment; filename="relatorio-conciliacao-2026-08.csv"' and "00123456" not in disposicao
    assert cabecalho[cabecalho.index("Aprovação fiscal")] and corpo[0][cabecalho.index("Aprovação fiscal")] == "Não aprovada"
    assert corpo[0][cabecalho.index("Cálculo")] == "Calculado pela aplicação"
    resumo = ok(get(client, "/resumo", visao="conciliacao", **filtros))
    assert sum(resumo["contagens"]["apuracao"].values()) == len(corpo)


def test_05j_exportacao_dinheiro_com_virgula_e_delta_negativo_intacto(client):
    linhas = _csv(exportar(client, visao="conciliacao", formato="csv", nota="101"))
    cabecalho, (linha,) = linhas[0], linhas[1:]
    assert linha[cabecalho.index("Diferença de apropriação (SAP − Receita)")] == "-2,00"
    assert linha[cabecalho.index("Receita (apurado)")] == "100,00"
    assert linha[cabecalho.index("SAP − Receita")] == "0,00"
    vazio = _csv(exportar(client, visao="creditos", formato="csv", nota="106"))
    cab, (so_sap,) = vazio[0], vazio[1:]
    assert so_sap[cab.index("Apurado")] == "Não informado"


def test_05j_exportacao_xlsx_texto_e_aba_contexto(client):
    resposta = exportar(client, visao="creditos", formato="xlsx", indicador="credito_apropriado")
    assert resposta.status_code == 200, resposta.text
    assert resposta.headers["content-type"].startswith("application/vnd.openxmlformats")
    livro = openpyxl.load_workbook(io.BytesIO(resposta.content))
    assert livro.sheetnames == ["Documentos", "Contexto"]
    docs = list(livro["Documentos"].iter_rows(values_only=False))
    assert all(cell.data_type == "s" for row in docs for cell in row)
    cabecalho = [c.value for c in docs[0]]
    contribuicoes = [row[cabecalho.index("Valor no indicador")].value for row in docs[1:]]
    soma = sum((Decimal(v.replace(",", ".")) for v in contribuicoes), Decimal("0.00"))
    assert f"{soma:.2f}" == "150.00" and len(docs) - 1 == 6
    contexto = {row[0].value: row[1].value for row in livro["Contexto"].iter_rows()}
    assert contexto["Aprovação fiscal"] == "Não aprovada" and contexto["Cálculo"] == "Calculado pela aplicação"
    assert contexto["Ambiente"] == "Demonstração" and contexto["Indicador"] == "Apropriado pela Receita"


class FonteEspia(FontesRelatorio):
    def __init__(self):
        self.lidas = 0

    async def relatorio(self, *_args, **_kwargs):
        self.lidas += 1
        raise AssertionError("exportação bloqueada leu dados")

    async def escopos(self, *_args, **_kwargs):
        return {"00123456": ["2026-08"]}


def test_05j_exportacao_real_desligada_antes_de_ler_inclusive_admin(real):
    """SPEC 06A: sem CBS_EXPORTACAO_REAL=true, 403 EXPORTACAO_REAL_DESLIGADA antes de ler (mesmo com vínculo)."""
    espia = FonteEspia()
    app.dependency_overrides[get_fontes] = lambda: espia
    for formato in ("csv", "xlsx"):
        dado = envelope(exportar(real, visao="creditos", formato=formato, environment="homologacao"), 403,
                        "EXPORTACAO_REAL_DESLIGADA")
        assert "desligada" in dado["message"]
    envelope(exportar(real, visao="creditos", formato="csv", environment="producao"), 403,
             "EXPORTACAO_REAL_DESLIGADA")
    assert espia.lidas == 0


def test_05j_exportacao_sem_sessao_401_e_operador_sem_vinculo_404(real):
    anonimo = Client()
    envelope(exportar(anonimo, visao="creditos", formato="csv"), 401, "UNAUTHENTICATED")
    real.store.estrito = True
    created = real.call("POST", "/api/users", json={"name": "Operadora Sintética", "email": "op2@exemplo.test",
                                                     "password": "senha-sintetica-123", "role": "OPERADOR"})
    assert created.status_code == 201, created.text
    operador = Client()
    assert operador.call("POST", "/api/auth/login", json={"email": "op2@exemplo.test",
                                                         "password": "senha-sintetica-123"}).status_code == 200
    envelope(exportar(operador, visao="creditos", formato="csv", environment="homologacao"), 404, "NOT_FOUND")


def test_05j_exportacao_fonte_indisponivel_503_sem_arquivo(client):
    client.store.banco.falha = RuntimeError("banco fora")
    from cbs.relatorios_fontes import FonteIndisponivel

    client.store.banco.falha = FonteIndisponivel()
    resposta = exportar(client, visao="creditos", formato="csv")
    envelope(resposta, 503, "SERVICE_UNAVAILABLE")
    assert "attachment" not in resposta.headers.get("content-disposition", "")


def test_05j_exportacao_acima_do_limite_e_recusada_inteira(client, monkeypatch):
    from cbs import relatorios_exportacao

    monkeypatch.setattr(relatorios_exportacao, "LIMITE_EXPORTACAO", 2)
    envelope(exportar(client, visao="conciliacao", formato="csv"), 422, "EXPORTACAO_ACIMA_DO_LIMITE")


def test_05j_log_da_exportacao_sem_cnpj_chave_ou_valor(client, caplog):
    caplog.set_level("INFO", logger="cbs.relatorios")
    assert exportar(client, visao="conciliacao", formato="csv").status_code == 200
    linhas = [r.getMessage() for r in caplog.records if "relatorio_exportacao" in r.getMessage()]
    assert linhas and linhas[-1].startswith("relatorio_exportacao resultado=OK formato=csv documentos=")
    texto = " ".join(r.getMessage() for r in caplog.records)
    assert "00123456" not in texto and "99900002" not in texto and "505" not in texto


def test_05j_resumo_traz_opcoes_e_filtros_novos_no_semAtributo(client):
    data = ok(get(client, "/resumo", visao="creditos"))
    assert data["opcoes"]["origens"] == [0] and data["opcoes"]["modelos"] == [55]
    assert set(data["semAtributo"]) == {"parceiro", "nota", "origem", "modelo", "serie", "emissao", "atualizacao",
                                        "valor"}
    filtrado = ok(get(client, "/resumo", visao="creditos", origem="0"))
    assert filtrado["recorte"] == "RECORTE_FILTRADO" and filtrado["semAtributo"]["origem"] >= 1
    lista = ok(get(client, "/documentos", visao="creditos", origem="0", indicador="credito_apurado", tamanho=100))
    kpi = next(i for i in filtrado["indicadores"] if i["id"] == "credito_apurado")
    assert lista["valorComposicao"] == kpi["valor"] == "505.00"
