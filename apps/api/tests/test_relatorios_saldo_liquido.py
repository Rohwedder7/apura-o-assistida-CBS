"""SPEC 04E · S4 (saldo líquido), S5 (posição por competência) e S6 (exportação sem teto). Somente dados sintéticos.

Decisão do Fiscal (2026-12-17, revisável): saldo líquido = Σ saldoDevedor − Σ naoUtilizado.saldoCredor, mesma versão
vigente e corte; pagamentos, extinto e DARF não são descontados de novo; pedidoRessarcimento fora; documento em conflito
sai inteiro; positivo = a pagar; negativo = saldo credor líquido; `indisponivel` só se um feed não tiver dado algum.
"""
import asyncio
import csv
import io
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import openpyxl
import pytest
from test_auth_companies import Client, register
from test_relatorios_api import FIXTURES, ReadOnlyStore
from test_relatorios_dominio import CLIENTE, CORTE, FORNECEDOR_A, MATRIZ, chave, fato, feed, lote_de
from test_relatorios_fonte_tipada import chamar

from cbs import auth
from cbs.main import app
from cbs.persistence import get_persistence
from cbs.relatorios import Cobertura, FeedReceita, Filtros, construir, resumo
from cbs.relatorios_api import FontesRelatorio, get_fontes
from cbs.relatorios_exportacao import exportar, exportar_continuo
from cbs.relatorios_fontes import (
    MOTOR_VERSAO,
    CacheReceita,
    FonteIndisponivel,
    FonteReceitaTipada,
)
from cbs.relatorios_saldo import posicao, saldo_liquido

COMPLETA = {"ENTRADA": Cobertura("COMPLETA", ()), "SAIDA": Cobertura("COMPLETA", ())}
PARCIAL = {n: Cobertura("INCOMPLETA", ("COLETA_RECEITA_PARCIAL",)) for n in ("ENTRADA", "SAIDA")}
AGORA = datetime(2026, 12, 18, 12, tzinfo=UTC)


@pytest.fixture
def cliente(monkeypatch):
    """Mesmo arranjo de `test_relatorios_fonte_tipada.cliente`: banco fake do cenário 05H, leitura trocável."""
    async def no_network(*_args, **_kwargs):
        raise AssertionError("transporte de rede chamado em relatório local")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    store = ReadOnlyStore()
    estado = {"leitura": "eav"}
    app.dependency_overrides[get_persistence] = lambda: store
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(store, FIXTURES, cache=CacheReceita(),
                                                                    leitura=estado["leitura"])
    auth.limiter.failures.clear()
    http = Client()
    assert register(http).status_code == 201
    http.store, http.estado = store, estado
    yield http
    app.dependency_overrides.clear()


def deb(k: str, saldo: str, **extras: str) -> list:
    fatos = [fato(k, "DEBITO_APURADO", saldo), fato(k, "DEBITO_SALDO", saldo)]
    return fatos + [fato(k, metrica, valor) for metrica, valor in extras.items()]


def cred(k: str, saldo: str, **extras: str) -> list:
    fatos = [fato(k, "CREDITO_APURADO", saldo), fato(k, "CREDITO_SALDO", saldo)]
    return fatos + [fato(k, metrica, valor) for metrica, valor in extras.items()]


def relatorio(debitos=(), creditos=(), *, cobertura=COMPLETA, conflitos=frozenset(), linhas=(), sem_feed=None,
              extra=None):
    receita = {"DEBITOS": feed("DEBITOS", debitos), "CREDITOS": FeedReceita(
        feed="CREDITOS", sha256="a" * 64, schema_version="rfb-1.0.0.sint", generated_at=CORTE,
        facts=tuple(creditos), conflitos=frozenset(conflitos))}
    if sem_feed:
        receita[sem_feed] = None
    receita.update(extra or {})
    return construir(base_cnpj="00123456", pa="2026-08", corte=CORTE, receita=receita, cobertura_receita=cobertura,
                     lote=lote_de(list(linhas)) if linhas else None)


K_D1, K_D2 = chave(MATRIZ, 1), chave(MATRIZ, 2)
K_C1, K_C2, K_C3 = chave(FORNECEDOR_A, 11), chave(FORNECEDOR_A, 12), chave(FORNECEDOR_A, 13)


def liquido(rel) -> dict:
    return resumo(rel, "saldo", Filtros())["saldoLiquido"]


# ---- S4 · saldo líquido ----

def test_debito_100_e_saldo_credor_30_da_70_a_pagar():
    item = liquido(relatorio(deb(K_D1, "100.00"), cred(K_C1, "30.00")))
    assert (item["valor"], item["situacao"], item["sinal"], item["motivo"]) == ("70.00", "disponivel", "A_PAGAR", None)
    assert item["rotulo"] == "Saldo líquido do período" and item["origemCalculo"] == "CALCULADO_PELA_APLICACAO"
    assert item["valorARecolher"] is False


def test_credor_maior_da_negativo_saldo_credor_liquido():
    item = liquido(relatorio(deb(K_D1, "20.00"), cred(K_C1, "50.00") + cred(K_C2, "20.00")))
    assert (item["valor"], item["sinal"]) == ("-50.00", "SALDO_CREDOR_LIQUIDO")
    assert liquido(relatorio(deb(K_D1, "30.00"), cred(K_C1, "30.00")))["sinal"] == "ZERO"


def test_documento_em_conflito_sai_inteiro():
    # O conflito (02F) chega como no caminho real: sem fato algum do documento e a chave em `conflitos`.
    rel = relatorio(deb(K_D1, "100.00"), cred(K_C1, "30.00"), conflitos={K_C2})
    item = liquido(rel)
    assert item["valor"] == "70.00"
    memoria = item["memoriaCalculo"]
    assert memoria["documentosFora"] == {"conflito": 1, "semValor": 0, "ambiguo": 0}
    assert memoria["documentosIncluidos"] == {"debitos": 1, "creditos": 1}


def test_so_um_feed_com_dado_fica_indisponivel_sem_somar_um_lado():
    for rel, motivo in ((relatorio(deb(K_D1, "100.00"), ()), "SEM_DADO_CREDITOS"),
                        (relatorio((), cred(K_C1, "30.00")), "SEM_DADO_DEBITOS"),
                        (relatorio(deb(K_D1, "100.00"), (), sem_feed="CREDITOS"), "SEM_DADO_CREDITOS"),
                        (relatorio((), ()), "SEM_DADO_NOS_DOIS_FEEDS")):
        item = liquido(rel)
        assert (item["valor"], item["situacao"], item["motivo"], item["sinal"]) == (None, "indisponivel", motivo, None)
        assert item["memoriaCalculo"]["aprovacaoFiscal"] == "NAO_APROVADA"


def test_ausencia_nao_vira_zero():
    # Entrada só no SAP (sem registro da Receita) não é saldo credor 0,00: o feed de créditos segue sem dado.
    rel = relatorio(deb(K_D1, "100.00"), (), linhas=[{"itemId": "E-1", "chaveAcesso": K_C3, "numeroNf": "13",
                                                     "tipoOperacao": "ENTRADA", "cnpjParceiro": FORNECEDOR_A,
                                                     "valorCbs": "5.00"}])
    item = liquido(rel)
    assert item["valor"] is None and item["motivo"] == "SEM_DADO_CREDITOS"
    assert item["memoriaCalculo"]["documentosFora"]["semValor"] == 1
    parcelas = {p["medida"]: p["valor"] for p in item["memoriaCalculo"]["parcelas"]}
    assert parcelas == {"debito_saldo": "100.00", "credito_saldo": None}


def test_extinto_pagamentos_e_pedido_de_ressarcimento_nao_alteram():
    base = liquido(relatorio(deb(K_D1, "100.00"), cred(K_C1, "30.00")))["valor"]
    pagamento = FeedReceita(feed="PAGAMENTOS", sha256="c" * 64, schema_version="rfb-1.0.0.sint", generated_at=CORTE,
                            facts=(fato(K_D1, "PAGAMENTO_TOTAL", "60.00"),))
    rel = relatorio(deb(K_D1, "100.00", DEBITO_EXTINTO="40.00", DEBITO_PGTO_ANTECIPADO="10.00"),
                    cred(K_C1, "30.00", CREDITO_PEDIDO_RESSARCIMENTO="25.00", CREDITO_UTILIZADO="5.00"),
                    extra={"PAGAMENTOS": pagamento})
    assert liquido(rel)["valor"] == base == "70.00"


def test_memoria_expoe_formula_corte_cobertura_rotulo_e_nao_aprovada():
    item = liquido(relatorio(deb(K_D1, "100.00"), cred(K_C1, "30.00"), cobertura=PARCIAL))
    memoria = item["memoriaCalculo"]
    assert set(memoria) == {"indicadorId", "formula", "camposOficiais", "escopo", "corte", "versaoDoMotor", "cobertura",
                            "documentosIncluidos", "documentosFora", "parcelas", "rotulo", "aprovacaoFiscal",
                            "limitacao"}
    assert memoria["indicadorId"] == "saldo_liquido" and memoria["rotulo"] == "Saldo líquido do período"
    assert "saldoDevedor" in memoria["formula"] and "saldoCredor" in memoria["formula"]
    assert memoria["camposOficiais"] == ["cbs.saldoDevedor", "cbs.apropriacao.utilizacao.naoUtilizado.saldoCredor"]
    assert memoria["corte"] == "2026-09-05T12:00:00Z" and memoria["versaoDoMotor"] == MOTOR_VERSAO
    assert memoria["cobertura"]["situacao"] == "INCOMPLETA"
    assert memoria["cobertura"]["entrada"]["motivos"] == ["COLETA_RECEITA_PARCIAL"]
    assert memoria["escopo"] == {"ambiente": "demo", "pa": "2026-08", "abrangencia": "PERIODO_COMPLETO"}
    assert memoria["parcelas"] == [{"medida": "debito_saldo", "valor": "100.00"},
                                   {"medida": "credito_saldo", "valor": "30.00"}]
    assert memoria["aprovacaoFiscal"] == "NAO_APROVADA" and "pedidoRessarcimento" in memoria["limitacao"]
    # Cobertura incompleta: mostrado com aviso, nunca escondido.
    assert item["valor"] == "70.00" and item["avisos"] == ["COBERTURA_INCOMPLETA"]


def test_filtros_da_tabela_nao_mudam_o_saldo_do_periodo_e_so_a_visao_saldo_o_traz():
    rel = relatorio(deb(K_D1, "100.00") + deb(K_D2, "5.00"), cred(K_C1, "30.00"))
    assert resumo(rel, "saldo", Filtros(operacao="saida"))["saldoLiquido"]["valor"] == "75.00"
    assert resumo(rel, "saldo", Filtros(chave=K_D2))["saldoLiquido"]["valor"] == "75.00"
    for visao in ("creditos", "debitos", "conciliacao"):
        assert "saldoLiquido" not in resumo(rel, visao, Filtros())


def test_registro_multiplo_entra_com_ressalva_e_a_soma_fecha_com_as_parcelas():
    rel = relatorio(deb(K_D1, "10.00") + [fato(K_D1, "DEBITO_SALDO", "5.00", origem=20),
                                          fato(K_D1, "DEBITO_APURADO", "5.00", origem=20)], cred(K_C1, "3.00"))
    item = liquido(rel)
    assert item["valor"] == "12.00" and "INCLUI_REGISTROS_SEM_REGRA" in item["ressalvas"]


def test_saldo_liquido_em_eav_e_tipado_no_cenario_05h(cliente):
    for leitura in ("eav", "tipado"):
        corpo = chamar(cliente, leitura, "/resumo", visao="saldo").json()
        item = corpo["saldoLiquido"]
        assert (item["valor"], item["sinal"]) == ("443.00", "A_PAGAR"), leitura  # 573,00 − 130,00
        assert item["memoriaCalculo"]["cobertura"]["situacao"] == "INCOMPLETA"
        assert item["avisos"] == ["COBERTURA_INCOMPLETA"]
    eav = chamar(cliente, "eav", "/resumo", visao="saldo").json()
    assert chamar(cliente, "tipado", "/resumo", visao="saldo").json() == eav


# ---- S5 · posição por competência ----

def test_posicao_separa_estoque_e_movimento_sem_somar_e_sem_total():
    jun = relatorio(deb(K_D1, "100.00", DEBITO_EXTINTO="40.00"), cred(K_C1, "30.00"))
    jul = relatorio(deb(K_D2, "8.00"), ())
    dados = posicao([("2026-06", jun), ("2026-07", jul)], CORTE, "demo")
    assert [linha["pa"] for linha in dados["pas"]] == ["2026-06", "2026-07"]
    assert "total" not in dados and all("total" not in linha for linha in dados["pas"])
    junho = dados["pas"][0]
    assert set(junho) == {"pa", "situacao", "estoque", "movimento", "cobertura", "memoriaCalculo"}
    assert junho["estoque"] == {"debitoSaldo": "100.00", "creditoSaldo": "30.00",
                                "saldoLiquido": {"valor": "70.00", "situacao": "disponivel", "motivo": None,
                                                 "sinal": "A_PAGAR"}}
    assert junho["movimento"] == {"debitoApurado": "100.00", "creditoApurado": "30.00"}
    julho = dados["pas"][1]
    assert julho["estoque"]["saldoLiquido"] == {"valor": None, "situacao": "indisponivel",
                                                "motivo": "SEM_DADO_CREDITOS", "sinal": None}
    assert julho["movimento"]["creditoApurado"] is None, "ausente não vira zero"
    assert dados["corte"] == "2026-09-05T12:00:00Z" and dados["aprovacaoFiscal"] == "NAO_APROVADA"
    assert "COBERTURA_POR_FEED_SEM_PA" in dados["limitacoes"]
    assert dados["regras"] == {"estoqueEMovimento": "NUNCA_SOMADOS", "entrePAs": "SEM_ACUMULO",
                               "paiEFilho": "SEM_DUPLA_CONTAGEM"}
    # Estoque e movimento nunca somados: nenhum número da linha é soma de estoque com movimento.
    assert Decimal(junho["estoque"]["saldoLiquido"]["valor"]) == Decimal("100.00") - Decimal("30.00")


def test_posicao_pela_api_usa_o_mesmo_corte_em_todos_os_pas(cliente):
    for leitura in ("eav", "tipado"):
        cliente.store.banco.cortes_head.clear()
        cliente.estado["leitura"] = leitura
        resposta = cliente.call("GET", "/api/v1/relatorios/posicao", params={
            "environment": "demo", "baseCnpj": "00123456", "paDe": "2026-01", "paAte": "2026-12"})
        assert resposta.status_code == 200, resposta.text
        corpo = resposta.json()
        assert [linha["pa"] for linha in corpo["pas"]] == ["2026-08", "2026-09"]
        cortes = {linha["memoriaCalculo"]["corte"] for linha in corpo["pas"]}
        assert cortes == {corpo["corte"]}, "todos os PAs no mesmo corte"
        # Um cabeça fixa o corte (relógio do banco); cada PA é lido com esse corte explícito.
        assert cliente.store.banco.cortes_head[0] is None
        assert set(cliente.store.banco.cortes_head[1:]) == {cliente.store.banco.corte}
        assert corpo["pas"][0]["estoque"]["saldoLiquido"]["valor"] == "443.00"
        assert corpo["contexto"]["aprovacaoFiscal"] == "NAO_APROVADA"


def test_posicao_entrada_invalida_e_escopo_vazio(cliente):
    def get(**params):
        cliente.estado["leitura"] = "eav"
        return cliente.call("GET", "/api/v1/relatorios/posicao",
                            params={"environment": "demo", "baseCnpj": "00123456", **params})
    assert get(paDe="2026-09", paAte="2026-08").status_code == 422
    assert get(paDe="2025-01", paAte="2026-12").status_code == 422, "intervalo acima de 12 PAs"
    vazio = get(paDe="2026-01", paAte="2026-02")
    assert vazio.status_code == 404 and vazio.json()["code"] == "RELATORIO_ESCOPO_SEM_DADOS"


def test_posicao_historico_pendente_503(cliente):
    cliente.store.banco.sem_historico.add(("00123456", "CREDITOS"))
    cliente.estado["leitura"] = "tipado"
    resposta = cliente.call("GET", "/api/v1/relatorios/posicao", params={
        "environment": "demo", "baseCnpj": "00123456", "paDe": "2026-08", "paAte": "2026-09"})
    assert resposta.status_code == 503 and resposta.json()["code"] == "HISTORICO_PENDENTE"


# ---- S6 · exportação sem teto pelo cursor da lista tipada ----

def _csv(conteudo: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(conteudo.decode("utf-8-sig"), newline=""), delimiter=";"))


def _sem_gerado_em(linhas: list[list[str]]) -> list[list[str]]:
    indice = linhas[0].index("Gerado em")
    return [linha[:indice] + linha[indice + 1:] for linha in linhas]


CASOS = [
    {"visao": "conciliacao"}, {"visao": "creditos", "indicador": "credito_apropriado"},
    {"visao": "debitos", "direcao": "desc"}, {"visao": "saldo"}, {"visao": "conciliacao", "situacao": "divergente"},
    {"visao": "creditos", "parceiro": FORNECEDOR_A[:6]},
]


@pytest.mark.parametrize("caso", CASOS)
def test_exportacao_continua_tipada_igual_a_exportacao_e_a_lista(cliente, caso):
    params = {"formato": "csv", "ordenar": "chave", "direcao": "asc", **caso}
    eav = chamar(cliente, "eav", "/exportacao", **params)
    tipado = chamar(cliente, "tipado", "/exportacao", **params)
    assert eav.status_code == tipado.status_code == 200, tipado.text
    assert _sem_gerado_em(_csv(tipado.content)) == _sem_gerado_em(_csv(eav.content))
    lista = chamar(cliente, "tipado", "/documentos", tamanho=100, **{k: v for k, v in params.items()
                                                                       if k != "formato"}).json()
    linhas = _csv(tipado.content)
    indice = linhas[0].index("Chave de acesso")
    assert [linha[indice] for linha in linhas[1:]] == [item["chave"] for item in lista["itens"]]


def test_exportacao_continua_xlsx_texto_e_contexto_com_saldo_liquido(cliente):
    resposta = chamar(cliente, "tipado", "/exportacao", visao="saldo", formato="xlsx")
    assert resposta.status_code == 200, resposta.text
    livro = openpyxl.load_workbook(io.BytesIO(resposta.content))
    assert livro.sheetnames == ["Documentos", "Contexto"]
    assert all(c.data_type == "s" for row in livro["Documentos"].iter_rows() for c in row)
    contexto = {row[0].value: row[1].value for row in livro["Contexto"].iter_rows()}
    assert contexto["Saldo líquido do período"] == "443,00"
    assert contexto["Saldo líquido · sinal"] == "A pagar (não é valor a recolher)"
    assert contexto["Ordenação"] == "Chave de acesso (crescente)"
    csv_eav = _csv(chamar(cliente, "eav", "/exportacao", visao="saldo", formato="csv").content)
    assert csv_eav[1][csv_eav[0].index("Saldo líquido do período")] == "443,00"


def test_exportacao_sem_teto_na_tipada_e_teto_mantido_no_eav(cliente, monkeypatch):
    from cbs import relatorios_exportacao
    monkeypatch.setattr(relatorios_exportacao, "LIMITE_EXPORTACAO", 2)
    eav = chamar(cliente, "eav", "/exportacao", visao="conciliacao", formato="csv")
    assert eav.status_code == 422 and eav.json()["code"] == "EXPORTACAO_ACIMA_DO_LIMITE"
    tipado = chamar(cliente, "tipado", "/exportacao", visao="conciliacao", formato="csv")
    assert tipado.status_code == 200 and len(_csv(tipado.content)) - 1 == 12
    # Ordenação que a lista tipada não entrega por cursor continua no caminho em memória (com o teto).
    ordenada = chamar(cliente, "tipado", "/exportacao", visao="conciliacao", formato="csv", ordenar="delta")
    assert ordenada.status_code == 422


def test_percurso_tipado_passa_do_teto_de_paginas_da_leitura_em_memoria():
    store = ReadOnlyStore()
    pequena = FonteReceitaTipada(store, cache=CacheReceita(), max_paginas=1, limite=2)
    with pytest.raises(FonteIndisponivel):
        asyncio.run(pequena.carregar("00123456", "2026-08"))
    referencia = asyncio.run(FonteReceitaTipada(store, cache=CacheReceita()).carregar("00123456", "2026-08"))
    from cbs.relatorios_fontes import montar_relatorio

    rel = montar_relatorio("00123456", "2026-08", referencia, None, None)

    async def percorrer():
        percurso = await pequena.percorrer("00123456", "2026-08", "demo", None, None)
        store.banco.chamadas.clear()
        docs = []
        async for doc in percurso.documentos():
            if not docs:
                # Preguiçoso: o primeiro documento sai com no máximo uma página de cada feed.
                assert store.banco.chamadas.count("rows") <= 2
            docs.append(doc)
        return percurso, docs

    percurso, docs = asyncio.run(percorrer())
    esperado = sorted(rel.documentos, key=lambda d: d.chave)
    assert [d.doc_id for d in docs] == [d.doc_id for d in esperado]
    assert [d.estagios for d in docs] == [d.estagios for d in esperado]
    assert store.banco.chamadas.count("rows") > 2, "várias páginas lidas pelo cursor"
    conteudo, n = asyncio.run(exportar_continuo(percurso, "creditos", Filtros(), None, "chave", "asc", "csv", AGORA))
    em_memoria, m = exportar(rel, "creditos", Filtros(), None, "chave", "asc", "csv", AGORA)
    assert n == m and conteudo.read() == em_memoria


def test_exportacao_continua_soma_divergente_503_sem_arquivo(cliente):
    registro = cliente.store.banco.historico[("00123456", "DEBITOS")][0]
    original = cliente.store.banco.rfb_history_aggregate

    async def agregacao_errada(*args, **kwargs):
        resposta = await original(*args, **kwargs)
        if args[3] == "DEBITOS":
            total = {**resposta.total, "DEBITO_APURADO": "1.00"}
            return resposta.model_copy(update={"total": total})
        return resposta

    cliente.store.banco.rfb_history_aggregate = agregacao_errada
    assert registro
    # A leitura em memória confere a soma antes de montar; a contínua confere ao fim, antes de entregar o arquivo.
    resposta = chamar(cliente, "tipado", "/exportacao", visao="debitos", formato="csv")
    assert resposta.status_code == 503 and resposta.json()["code"] == "SERVICE_UNAVAILABLE"
    assert "text/csv" not in resposta.headers.get("content-type", "")


class Espia(FontesRelatorio):
    def __init__(self):
        self.leitura = "tipado"

    async def relatorio(self, *_args, **_kwargs):
        raise AssertionError("exportação bloqueada leu dados")

    async def percurso(self, *_args, **_kwargs):
        raise AssertionError("exportação bloqueada leu dados")

    async def escopos(self, *_args, **_kwargs):
        return {"00123456": ["2026-08"]}


def test_exportacao_continua_bloqueada_fora_da_demo_antes_de_ler(cliente):
    # O primeiro usuário registrado é ADMIN: a regra de ambiente real passa e só o bloqueio da 06A responde.
    app.dependency_overrides[get_fontes] = lambda: Espia()
    for ambiente in ("homologacao", "producao"):
        for formato in ("csv", "xlsx"):
            resposta = cliente.call("GET", "/api/v1/relatorios/exportacao", params={
                "environment": ambiente, "baseCnpj": "00123456", "pa": "2026-08", "visao": "creditos",
                "formato": formato, "ordenar": "chave"})
            assert resposta.status_code == 403 and resposta.json()["code"] == "EXPORTACAO_BLOQUEADA_ATE_06A"


def test_saldo_liquido_e_funcao_pura_reutilizada_pelo_resumo():
    rel = relatorio(deb(K_D1, "100.00"), cred(K_C1, "30.00"), linhas=[
        {"itemId": "S-1", "chaveAcesso": K_D1, "numeroNf": "1", "tipoOperacao": "SAIDA", "cnpjParceiro": CLIENTE,
         "valorCbs": "100.00"}])
    assert saldo_liquido(rel.documentos, rel) == liquido(rel)
