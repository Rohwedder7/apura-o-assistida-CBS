"""SPEC 05L: caixa (pagamentos e recolhimentos), composição dos débitos, APIs e histórico do documento.
AT-12 (SPEC 04C): RAD nas duas perspectivas e PCONT sem chave achado pelo número do DARF.

Somente dados sintéticos (raiz 00123456, NI 99900xxx, DARF 999…). A vigência, os filtros e a paginação reais estão em
`apps/persistence/test/rfbCaixa.db.test.mjs`; aqui a persistência é o fake do cenário 05H estendido.
Regras NAO_APROVADA: valores informados (linha que não fecha entra e é sinalizada); perspectivas nunca somadas entre si
nem com o débito extinto; contraparte RAD = adquirente, recolhimento = fornecedor, PCONT = nenhuma; vencimento RAD no
dia de Brasília; composição = Σ por campo, origem e modelo (Σ = /resumo); histórico com reentrega agrupada e None ≠ 0,00.
"""
import logging
from datetime import UTC, datetime

import pytest
from test_auth_companies import Client
from test_relatorios_api import envelope, sem_eco
from test_relatorios_fonte_tipada import chamar
from test_relatorios_saldo_liquido import cliente  # noqa: F401 - fixture reutilizada

from cbs.relatorios import Filtros, construir, resumo
from cbs.relatorios_caixa import composicao_debitos, historico_documento, intervalo
from cbs.relatorios_fontes import MOTOR_VERSAO
from cbs.rfb_historico_leitura import VersaoRegistro

BASE = "/api/v1/relatorios"
ADQ = "99900007000100"
FORN = "99900009000100"
CONTRIB = "99900008000100"
D1, D2, D3 = "99900000000000701", "99900000000000702", "99900000000000703"


def linha(darf, *, tipo=1, seq=1, pa="2026-08", principal="10.00", multa="0.00", juros="0.00", total="10.00",
          venc_data=None, venc_em=None, adq=None, forn=None, chave=None, conflito=False):
    item = {"numeroDarf": darf, "tipo": tipo, "sequencial": seq, "pa": pa, "dataArrecadacao": "2026-09-15",
            "vencimentoData": venc_data, "vencimentoEm": venc_em, "niAdquirente": adq, "niFornecedor": forn,
            "chaveDfe": chave, "principal": principal, "multa": multa, "juros": juros, "total": total}
    return {**item, "_conflito": True} if conflito else item


def carregar_caixa(http):
    http.store.banco.caixa = {
        ("demo", "00123456", "PAGAMENTOS"): [
            linha(D1, tipo=1, principal="0.10", multa="0.20", juros="0.03", total="0.33",
                  venc_em=datetime(2026, 8, 21, 1, 30, tzinfo=UTC), adq=ADQ, chave="SINT-05L-K1"),
            linha(D2, tipo=2, seq=1, principal="70.00", multa="1.40", juros="0.70", total="72.10", venc_data="2026-09-20"),
            linha(D2, tipo=2, seq=2, principal="30.00", multa="0.00", juros="0.00", total="31.00", venc_data="2026-09-20"),
            linha(D3, tipo=2, principal="5.00", total="5.00", venc_data="2026-09-20", conflito=True),
        ],
        ("demo", "00123456", "RECOLHIMENTOS"): [
            linha(D3, tipo=1, principal="3.00", total="3.00", venc_data="2026-09-20", forn=FORN, chave="SINT-05L-R1"),
        ],
    }


def caixa_get(http, perspectiva, leitura="eav", **params):
    http.estado["leitura"] = leitura
    query = {"environment": "demo", "baseCnpj": "00123456", "pa": "2026-08", **params}
    return http.call("GET", f"{BASE}/caixa/{perspectiva}", params=query)


# ---- F1 · caixa ----

def test_caixa_pagamentos_centavos_contraparte_vencimento_e_linha_que_nao_fecha(cliente):  # noqa: F811
    carregar_caixa(cliente)
    corpo = caixa_get(cliente, "pagamentos").json()
    assert corpo["totais"] == {"principal": "100.10", "multa": "1.60", "juros": "0.73", "total": "103.43"}
    assert (corpo["total"], corpo["linhasQueNaoFecham"], corpo["conflitos"], corpo["totalPaginas"]) == (3, 1, 1, 1)
    rad, pcont1, pcont2 = corpo["linhas"]
    assert (rad["contraparte"], rad["vencimento"], rad["fecha"], rad["total"]) == (ADQ, "2026-08-20", True, "0.33")
    assert (pcont1["contraparte"], pcont1["chaveDfe"], pcont1["fecha"]) == (None, None, True)
    assert (pcont2["fecha"], pcont2["total"]) == (False, "31.00"), "total informado, nunca recalculado"
    assert set(rad) == {"numeroDarf", "tipo", "sequencial", "dataArrecadacao", "vencimento", "pa", "contraparte",
                        "chaveDfe", "principal", "multa", "juros", "total", "fecha"}
    ctx = corpo["contexto"]
    assert (ctx["perspectiva"], ctx["base"], ctx["de"], ctx["ate"], ctx["aprovacaoFiscal"]) == (
        "pagamentos", "pa", "2026-08", "2026-08", "NAO_APROVADA")
    assert ctx["regras"]["perspectivas"] == "PAGAMENTOS_E_RECOLHIMENTOS_NUNCA_SOMADOS"
    assert ctx["procedencia"]["codigo"] == "SIMULADOR"
    texto = str(corpo)
    assert CONTRIB not in texto and "niConsumidor" not in texto and "valorHash" not in texto


def test_caixa_recolhimentos_isolado_e_contraparte_fornecedor(cliente):  # noqa: F811
    carregar_caixa(cliente)
    corpo = caixa_get(cliente, "recolhimentos").json()
    assert corpo["totais"]["total"] == "3.00" and corpo["linhas"][0]["contraparte"] == FORN
    feeds = [p["feed"] for p in cliente.store.banco.pedidos_caixa]
    assert feeds == ["RECOLHIMENTOS"], "uma perspectiva por chamada, nunca somada com a outra"


def test_04c_rad_nas_duas_perspectivas_e_pcont_pela_identidade_financeira(cliente):  # noqa: F811
    """AT-12 · SPEC 04C, critério 2: cada visão conta o RAD uma vez; PCONT sem chave é achado pelo número do DARF."""
    rad = {"tipo": 1, "seq": 1, "principal": "10.00", "multa": "0.20", "juros": "0.13", "total": "10.33",
           "chave": "SINT-04C-RAD"}
    cliente.store.banco.caixa = {
        ("demo", "00123456", "PAGAMENTOS"): [
            linha(D1, **rad, venc_em=datetime(2026, 9, 20, 12, tzinfo=UTC), adq=ADQ),
            linha(D2, tipo=2, principal="5.00", total="5.00", venc_data="2026-09-20")],
        ("demo", "00123456", "RECOLHIMENTOS"): [
            linha(D1, **rad, venc_data="2026-09-20", forn=FORN),
            linha(D3, tipo=1, principal="3.00", total="3.00", venc_data="2026-09-20", forn=FORN)],
    }
    esperado = {"pagamentos": ([D1, D2], "15.33", ADQ), "recolhimentos": ([D1, D3], "13.33", FORN)}
    for perspectiva, (darfs, total, contraparte) in esperado.items():
        corpo = caixa_get(cliente, perspectiva).json()
        assert [item["numeroDarf"] for item in corpo["linhas"]] == darfs, perspectiva
        assert (corpo["total"], corpo["totais"]["total"], corpo["linhas"][0]["contraparte"]) == (2, total, contraparte)
        assert (corpo["contexto"]["perspectiva"], corpo["contexto"]["aprovacaoFiscal"]) == (perspectiva, "NAO_APROVADA")
    corpo = caixa_get(cliente, "pagamentos", numeroDarf=D2).json()
    assert corpo["total"] == 1 and corpo["totais"]["total"] == "5.00"
    pcont = corpo["linhas"][0]
    assert (pcont["numeroDarf"], pcont["tipo"], pcont["sequencial"]) == (D2, 2, 1)
    assert (pcont["chaveDfe"], pcont["contraparte"]) == (None, None), "nenhum vínculo documental inventado"


def test_caixa_vazio_e_null_e_paginas_somam_os_totais(cliente):  # noqa: F811
    vazio = caixa_get(cliente, "pagamentos").json()
    assert (vazio["total"], vazio["totais"], vazio["linhas"], vazio["totalPaginas"]) == (0, None, [], 1)
    carregar_caixa(cliente)
    paginas = [caixa_get(cliente, "pagamentos", tamanho=2, pagina=p).json() for p in (1, 2)]
    assert [len(p["linhas"]) for p in paginas] == [2, 1] and paginas[0]["totalPaginas"] == 2
    centavos = sum(int(item["total"].replace(".", "")) for p in paginas for item in p["linhas"])
    assert centavos == int(paginas[0]["totais"]["total"].replace(".", ""))


def test_caixa_bases_de_data_e_intervalo():
    assert intervalo("pa", "2026-08", None, None) == ("2026-08", "2026-08")
    assert intervalo("pa", None, "2025-09", "2026-08") == ("2025-09", "2026-08")
    assert intervalo("arrecadacao", None, "2026-01-31", "2027-01-30") == ("2026-01-31", "2027-01-30")
    for args in (("pa", None, "2025-08", "2026-08"), ("pa", None, "2026-09", "2026-08"), ("pa", "2026-08", "2026-08", None),
                 ("arrecadacao", None, "2026-01-31", "2027-01-31"), ("vencimento", None, "2026-02-30", "2026-03-01"),
                 ("vencimento", "2026-08", None, None), ("arrecadacao", None, "2026-08", "2026-09"),
                 ("vencimento", None, "2026-09-02", "2026-09-01")):
        with pytest.raises(ValueError):
            intervalo(*args)


def test_caixa_entradas_invalidas_422_sem_eco(cliente):  # noqa: F811
    for params in ({"base": "arrecadacao"}, {"base": "pa", "pa": None, "de": "2025-08", "ate": "2026-08"},
                   {"tipo": "3"}, {"numeroDarf": "123"}, {"tamanho": "101"}, {"ordenar": "valorHash"},
                   {"base": "vencimento", "pa": None, "de": "2026-02-30", "ate": "2026-03-01"},
                   {"chave": "x' OR '1'='1"}):
        query = {k: v for k, v in params.items() if v is not None}
        if params.get("pa", "") is None:
            cliente.estado["leitura"] = "eav"
            resposta = cliente.call("GET", f"{BASE}/caixa/pagamentos", params={
                "environment": "demo", "baseCnpj": "00123456", **query})
        else:
            resposta = caixa_get(cliente, "pagamentos", **query)
        assert resposta.status_code == 422, (params, resposta.text)
        sem_eco(resposta, [str(v) for v in query.values()])
    envelope(caixa_get(cliente, "recolhimentos", tipo="1"), 422, "INVALID")
    assert cliente.call("GET", f"{BASE}/caixa/darf", params={"environment": "demo", "baseCnpj": "00123456",
                                                             "pa": "2026-08"}).status_code == 422
    assert "darf-lines" not in cliente.store.banco.chamadas, "nada é lido com entrada inválida"


@pytest.mark.parametrize("leitura", ["eav", "tipado", "paridade"])
def test_caixa_historico_pendente_503_em_qualquer_leitura(cliente, leitura):  # noqa: F811
    carregar_caixa(cliente)
    cliente.store.banco.caixa_cobertura = {"PAGAMENTOS": {"lotesOficiais": 2, "semHistorico": 1}}
    envelope(caixa_get(cliente, "pagamentos", leitura), 503, "HISTORICO_PENDENTE")


def test_caixa_falha_da_persistencia_503_e_sem_dado_em_log(cliente, caplog):  # noqa: F811
    caplog.set_level(logging.INFO)
    carregar_caixa(cliente)
    assert caixa_get(cliente, "pagamentos").status_code == 200
    cliente.store.banco.falha = RuntimeError("persistência fora")
    envelope(caixa_get(cliente, "pagamentos"), 503, "SERVICE_UNAVAILABLE")
    for proibido in (D1, D2, ADQ, FORN, "00123456", "103.43", "72.10", "SINT-05L"):
        assert proibido not in caplog.text, proibido


def test_caixa_sem_sessao_401_e_real_exige_vinculo(cliente):  # noqa: F811
    anonimo = Client()
    resposta = anonimo.call("GET", f"{BASE}/caixa/pagamentos", params={"environment": "demo", "baseCnpj": "00123456",
                                                                        "pa": "2026-08"})
    assert resposta.status_code == 401
    for rota in ("/apis", "/debitos/composicao"):
        assert anonimo.call("GET", f"{BASE}{rota}", params={"environment": "demo", "baseCnpj": "00123456",
                                                             "pa": "2026-08"}).status_code == 401
    assert "darf-lines" not in cliente.store.banco.chamadas and "feeds" not in cliente.store.banco.chamadas
    cliente.store.estrito = True  # SPEC 06A: vínculos declarados um a um
    created = cliente.call("POST", "/api/users", json={"name": "Operadora Sintética", "email": "op05l@exemplo.test",
                                                        "password": "senha-sintetica-123", "role": "OPERADOR"})
    assert created.status_code == 201, created.text
    operador = Client()
    assert operador.call("POST", "/api/auth/login", json={"email": "op05l@exemplo.test",
                                                          "password": "senha-sintetica-123"}).status_code == 200
    for rota in ("/caixa/pagamentos", "/apis", "/debitos/composicao"):
        envelope(operador.call("GET", f"{BASE}{rota}", params={"environment": "homologacao", "baseCnpj": "00123456",
                                                                "pa": "2026-08"}), 404, "NOT_FOUND")
    assert operador.call("GET", f"{BASE}/caixa/pagamentos", params={
        "environment": "demo", "baseCnpj": "00123456", "pa": "2026-08"}).status_code == 200


# ---- F2a · composição dos débitos ----

@pytest.mark.parametrize("leitura", ["eav", "tipado"])
def test_composicao_soma_igual_ao_resumo(cliente, leitura):  # noqa: F811
    corpo = chamar(cliente, leitura, "/debitos/composicao")
    assert corpo.status_code == 200, corpo.text
    dados = corpo.json()
    indicadores = {i["campo"].split(".")[-1]: i["valor"] for i in chamar(cliente, leitura, "/resumo", visao="debitos")
                   .json()["indicadores"]}
    assert dados["totais"] == {campo["campo"]: indicadores[campo["campo"]] for campo in dados["campos"]}
    assert [c["campo"] for c in dados["campos"]] == ["apurado", "excedente", "inexigivel", "suspenso", "pgtoAntecipado",
                                                     "extinto", "saldoDevedor"]
    for campo in ("apurado", "saldoDevedor"):
        soma = sum(int(g["valores"][campo].replace(".", "")) for g in dados["grupos"] if g["valores"][campo] is not None)
        assert soma == int(dados["totais"][campo].replace(".", ""))
    assert dados["aprovacaoFiscal"] == "NAO_APROVADA"
    # Omitido no arquivo entra como 0,00 (igual ao resumo) e é contado à parte, nunca escondido.
    omitidos_resumo = {i["campo"].split(".")[-1]: i["omitidosZero"] for i in chamar(cliente, leitura, "/resumo", visao="debitos")
                       .json()["indicadores"]}
    assert dados["omitidosZero"] == {c["campo"]: omitidos_resumo[c["campo"]] for c in dados["campos"]}


def test_composicao_eav_igual_tipado(cliente):  # noqa: F811
    a = chamar(cliente, "eav", "/debitos/composicao").json()
    b = chamar(cliente, "tipado", "/debitos/composicao").json()
    assert {k: v for k, v in a.items() if k != "contexto"} == {k: v for k, v in b.items() if k != "contexto"}


def test_composicao_por_origem_e_modelo_ausencia_e_conflito():
    from test_relatorios_dominio import COMPLETA, CORTE, chave, fato, feed

    k1, k2, k3 = (chave("00123456000100", n) for n in (501, 502, 503))
    debitos = [fato(k1, "DEBITO_APURADO", "10.00"), fato(k1, "DEBITO_SALDO", "10.00"),
               fato(k2, "DEBITO_APURADO", "5.00", origem=20), fato(k2, "DEBITO_SALDO", "0.00"),
               fato(k2, "DEBITO_EXTINTO", "0.00", origem=20)]
    receita = {"DEBITOS": feed("DEBITOS", debitos), "CREDITOS": feed("CREDITOS", [])}
    receita["DEBITOS"] = type(receita["DEBITOS"])(**{**receita["DEBITOS"].__dict__, "conflitos": frozenset({k3})})
    rel = construir(base_cnpj="00123456", pa="2026-08", corte=CORTE, receita=receita, cobertura_receita=COMPLETA, lote=None)
    dados = composicao_debitos(rel)
    assert dados["conflitos"] == 1
    grupos = {(g["origem"], g["modelo"]): g for g in dados["grupos"]}
    assert grupos[(0, 55)]["valores"]["extinto"] is None, "ausência nunca vira zero"
    assert grupos[(20, 55)]["valores"]["extinto"] == "0.00", "zero informado continua zero"
    assert dados["totais"]["apurado"] == "15.00" and dados["totais"]["inexigivel"] is None
    assert dados["omitidosZero"]["extinto"] == 0 and grupos[(0, 55)]["omitidosZero"]["saldoDevedor"] == 0
    valores = {i["id"]: i["valor"] for i in resumo(rel, "debitos", Filtros())["indicadores"]}
    assert dados["totais"]["extinto"] == valores["debito_extinto"] and dados["totais"]["apurado"] == valores["debito_apurado"]


# ---- F2b · APIs ----

def _feed(feed, **extra):
    return {"feed": feed, "cobertura": None, "consulta": None, "ingestao": None, "lotes": 0, "semHistorico": 0,
            "desvios": 0, **extra}


def test_apis_quatro_feeds_consulta_com_falha_e_lote_antigo_e_lote_vazio(cliente):  # noqa: F811
    em = datetime(2026, 12, 1, 10, tzinfo=UTC)
    cliente.store.banco.feeds_estado = {"feeds": [
        _feed("DEBITOS", cobertura={"state": "COMPLETA", "reasons": []},
              consulta={"state": "ERRO", "updatedAt": em, "errorCode": "RFB_SITUACAO_ERRO"},
              ingestao={"version": 2, "generatedAt": em, "capturedAt": em, "recordCount": 5}, lotes=2),
        _feed("CREDITOS", consulta={"state": "CONCLUIDA", "updatedAt": em, "errorCode": None},
              ingestao={"version": 1, "generatedAt": em, "capturedAt": em, "recordCount": 0}, lotes=1),
        _feed("PAGAMENTOS", lotes=1, semHistorico=1, desvios=2,
              ingestao={"version": 1, "generatedAt": em, "capturedAt": em, "recordCount": 3}),
        _feed("RECOLHIMENTOS"),
    ]}
    corpo = cliente.call("GET", f"{BASE}/apis", params={"environment": "demo", "baseCnpj": "00123456"})
    assert corpo.status_code == 200, corpo.text
    feeds = {f["feed"]: f for f in corpo.json()["feeds"]}
    assert list(feeds) == ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]
    assert feeds["DEBITOS"]["consulta"] == {"estado": "ERRO", "rotulo": "Erro", "em": "2026-12-01T10:00:00Z",
                                            "errorCode": "RFB_SITUACAO_ERRO"}
    assert feeds["DEBITOS"]["ingestao"]["versao"] == 2 and feeds["DEBITOS"]["cobertura"]["situacao"] == "COMPLETA"
    assert feeds["CREDITOS"]["ingestao"]["registros"] == 0 and feeds["CREDITOS"]["consulta"] is not None
    assert feeds["PAGAMENTOS"]["consulta"] is None and feeds["PAGAMENTOS"]["ingestao"]["registros"] == 3
    assert (feeds["PAGAMENTOS"]["semHistorico"], feeds["PAGAMENTOS"]["desvios"]) == (1, 2)
    assert feeds["RECOLHIMENTOS"] == {"feed": "RECOLHIMENTOS", "rotulo": "Recolhimentos", "cobertura": None,
                                      "consulta": None, "ingestao": None, "lotes": 0, "semHistorico": 0, "desvios": 0}
    for proibido in ("tiquete", "ticket", "sha256", "niConsumidor", "url", "rawRef"):
        assert proibido not in corpo.text.lower()


def test_apis_estado_desconhecido_ou_falha_503(cliente):  # noqa: F811
    em = datetime(2026, 12, 1, 10, tzinfo=UTC)
    cliente.store.banco.feeds_estado = {"feeds": [_feed("DEBITOS", consulta={"state": "INVENTADO", "updatedAt": em,
                                                                            "errorCode": None}),
                                                  _feed("CREDITOS"), _feed("PAGAMENTOS"), _feed("RECOLHIMENTOS")]}
    envelope(cliente.call("GET", f"{BASE}/apis", params={"environment": "demo", "baseCnpj": "00123456"}), 503,
             "SERVICE_UNAVAILABLE")


# ---- F2c · histórico do documento ----

def _versao(lote, atualizacao, valores, *, vigente=False, conflito=False, known="2026-10-06T08:00:00Z", item="of1:0:55:K"):
    base = {"apurado": "70.00", "saldoDevedor": "70.00", "extinto": None, "excedente": None, "inexigivel": None,
            "suspenso": None, "pgtoAntecipado": None}
    return {"itemKey": item, "origem": 0, "documento": 55, "atualizacao": atualizacao, "knownAt": known,
            "loteId": f"00000000-0000-4000-8000-{lote:012d}", "loteVersao": lote, "escritaPor": "INGESTAO",
            "vigente": vigente, "conflito": conflito, "valores": {**base, **valores}}


def test_historico_agrupa_reentrega_e_null_para_zero_e_alteracao():
    versoes = [VersaoRegistro.model_validate(v) for v in (
        _versao(3, "2026-08-20T10:00:00Z", {"extinto": "0.00", "saldoDevedor": "60.00"}, vigente=True,
                known="2026-10-07T08:00:00Z"),
        _versao(1, "2026-08-13T10:00:00Z", {}),
        _versao(2, "2026-08-13T10:00:00Z", {}, known="2026-10-06T09:00:00Z"),
    )]
    itens = historico_documento("DEBITOS", versoes)
    assert len(itens) == 2
    atual, anterior = itens
    assert atual["vigente"] and not anterior["vigente"]
    assert atual["alteracoes"] == [{"campo": "saldoDevedor", "de": "70.00", "para": "60.00"},
                                   {"campo": "extinto", "de": None, "para": "0.00"}]
    assert [a["versao"] for a in anterior["arquivos"]] == [1, 2] and anterior["alteracoes"] == []
    assert anterior["conhecidoEm"] == "2026-10-06T08:00:00Z"
    assert {v["campo"]: v["valor"] for v in anterior["valores"]}["extinto"] is None
    assert next(v for v in atual["valores"] if v["campo"] == "saldoDevedor")["rotulo"] == "Saldo devedor"


def _doc_id(http, base="00123456", pa="2026-08", operacao="saida"):
    lista = chamar(http, "eav", "/documentos", base=base, pa=pa, visao="conciliacao", tamanho="100").json()
    return next(item for item in lista["itens"] if item["operacao"] == operacao and item["apuracao"]["status"] != "so_sap")


def test_historico_pela_api_no_corte_do_cabeca_e_404_de_outro_escopo(cliente):  # noqa: F811
    item = _doc_id(cliente)
    corpo = chamar(cliente, "eav", f"/documentos/{item['docId']}/historico")
    assert corpo.status_code == 200, corpo.text
    dados = corpo.json()
    assert dados["chave"] == item["chave"] and len(dados["versoes"]) == 1 and dados["versoes"][0]["vigente"]
    assert dados["contexto"]["corteConhecimento"] == "2026-12-09T10:00:00.123456Z"
    assert cliente.store.banco.cortes_versoes[-1] == cliente.store.banco.corte
    outro = _doc_id(cliente, base="00999999")
    envelope(chamar(cliente, "eav", f"/documentos/{outro['docId']}/historico"), 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")
    envelope(chamar(cliente, "eav", f"/documentos/{'0' * 32}/historico"), 404, "RELATORIO_DOCUMENTO_NAO_ENCONTRADO")


@pytest.mark.parametrize("leitura", ["eav", "tipado"])
def test_historico_pendente_503_em_qualquer_leitura(cliente, leitura):  # noqa: F811
    item = _doc_id(cliente)
    cliente.store.banco.versoes_cobertura = {"lotesOficiais": 2, "semHistorico": 1}
    envelope(chamar(cliente, leitura, f"/documentos/{item['docId']}/historico"), 503, "HISTORICO_PENDENTE")


def test_historico_le_todas_as_paginas_e_teto_503(cliente):  # noqa: F811
    item = _doc_id(cliente)
    chave = ("00123456", "DEBITOS", item["chave"])
    muitas = [_versao(n, f"2026-08-{(n % 28) + 1:02d}T10:00:00Z", {"apurado": f"{n}.00"}, vigente=n == 1,
                      item="of1:0:55:" + item["chave"]) for n in range(1, 251)]
    cliente.store.banco.versoes[chave] = muitas
    dados = chamar(cliente, "eav", f"/documentos/{item['docId']}/historico").json()
    assert sum(len(v["arquivos"]) for v in dados["versoes"]) == 250
    cliente.store.banco.versoes[chave] = muitas * 9  # 2250 > 10 páginas de 200
    envelope(chamar(cliente, "eav", f"/documentos/{item['docId']}/historico"), 503, "SERVICE_UNAVAILABLE")


def test_motor_versao_subiu():
    assert MOTOR_VERSAO == "05l-f2.1"
