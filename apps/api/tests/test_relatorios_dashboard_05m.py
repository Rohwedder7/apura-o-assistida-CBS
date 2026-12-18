"""SPEC 05M: dashboards (série por PA, fornecedores e conciliação). Somente dados sintéticos (raiz 00123456).

Regras NAO_APROVADA (revisáveis): KPI = indicador do /resumo (mesma função); ausência = null, nunca zero; anterior = mês
de calendário anterior; percentual com base zero = null; estágio da apropriação SEM/PARCIAL/TOTAL/NAO_INFORMADO; Σ
ranking + outros = total; concentração = Σ topN ÷ total; % conciliado = conciliado ÷ (conciliado + divergente + só
Receita + só SAP) por quantidade; vínculos lidos uma vez para todos os PAs; ambiente real = SEM_SAP.
"""
import logging
from decimal import Decimal

import pytest
from test_relatorios_api import envelope, sem_eco
from test_relatorios_dominio import COMPLETA, CORTE, FORNECEDOR_A, FORNECEDOR_B, chave, fato, feed, linha_sap, lote_de
from test_relatorios_fonte_tipada import chamar
from test_relatorios_saldo_liquido import cliente  # noqa: F401 - fixture reutilizada

from cbs.relatorios import FiltroInvalido, Filtros, construir, documentos
from cbs.relatorios_dashboard import (
    conciliacao_painel,
    estagio_apropriacao,
    fornecedores_painel,
    janela_pas,
    serie,
)

FORNECEDOR_C = "99900005" + "000100"
LEITURAS = ("eav", "tipado")


def cred(k, apurado, apropriado="0.00", *, a_apropriar="0.00", saldo="0.00", pa="2026-08", **extra):
    valores = {"CREDITO_APURADO": apurado, "CREDITO_APROPRIADO": apropriado, "CREDITO_A_APROPRIAR": a_apropriar,
               "CREDITO_SALDO": saldo, **extra}
    return [fato(k, metrica, valor, pa=pa) for metrica, valor in valores.items() if valor is not None]


def deb(k, apurado, saldo, pa="2026-08", **extra):
    valores = {"DEBITO_APURADO": apurado, "DEBITO_SALDO": saldo, **extra}
    return [fato(k, metrica, valor, pa=pa) for metrica, valor in valores.items()]


def montar(creditos=(), debitos=(), linhas=(), pa="2026-08", ambiente="demo", conflitos=frozenset()):
    receita = {"DEBITOS": feed("DEBITOS", debitos), "CREDITOS": feed("CREDITOS", creditos)}
    if conflitos:
        receita["CREDITOS"] = type(receita["CREDITOS"])(**{**receita["CREDITOS"].__dict__, "conflitos": frozenset(conflitos)})
    return construir(base_cnpj="00123456", pa=pa, corte=CORTE, receita=receita, cobertura_receita=COMPLETA,
                     lote=lote_de(list(linhas)) if linhas else None, ambiente=ambiente)


K1, K2, K3, K4, K5 = (chave(FORNECEDOR_A, n) for n in (501, 502, 503, 504, 505))


# ---- domínio ----

def test_janela_de_meses_de_calendario_terminando_no_pa():
    assert janela_pas("2026-08", 6) == ["2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08"]
    assert janela_pas("2026-02", 6)[0] == "2025-09"
    assert len(janela_pas("2026-12", 12)) == 12 and janela_pas("2026-12", 12)[0] == "2026-01"
    with pytest.raises(ValueError):
        janela_pas("2026-08", 7)


def test_estagio_da_apropriacao_e_conflito_fora():
    rel = montar(cred(K1, "10.00", "0.00") + cred(K2, "10.00", "4.00") + cred(K3, "10.00", "10.00")
                 + cred(K4, "10.00", None) + cred(K5, "0.00", "0.00"), conflitos={chave(FORNECEDOR_A, 599)})
    por_chave = {d.chave: estagio_apropriacao(d) for d in rel.documentos if d.operacao == "entrada"}
    assert por_chave[K1] == "SEM" and por_chave[K2] == "PARCIAL" and por_chave[K3] == "TOTAL"
    assert por_chave[K4] == "NAO_INFORMADO", "apropriado ausente = não informado, nunca zero"
    assert por_chave[K5] == "SEM"
    assert por_chave[chave(FORNECEDOR_A, 599)] is None, "documento em conflito fica fora"
    # O filtro da lista usa a mesma regra; fora da visão Créditos é inválido.
    lista = documentos(rel, "creditos", Filtros(estagio_apropriacao="PARCIAL"), None, 1, 10)
    assert [item["chave"] for item in lista["itens"]] == [K2]
    with pytest.raises(FiltroInvalido):
        documentos(rel, "debitos", Filtros(estagio_apropriacao="SEM"), None, 1, 10)


def test_serie_ausencia_nao_vira_zero_base_zero_e_anterior_ausente():
    jul = montar(cred(K1, "0.00", saldo="0.00", pa="2026-07"), deb(K2, "50.00", "50.00", pa="2026-07"), pa="2026-07")
    ago = montar(cred(K1, "10.00", "4.00", saldo="6.00"), deb(K2, "80.00", "30.00"))
    dados = serie([("2026-06", None), ("2026-07", jul), ("2026-08", ago)], CORTE, "demo", "2026-08")
    junho, julho, agosto = dados["pas"]
    assert junho["situacao"] == "sem_dados" and junho["credito"]["apurado"] is None and junho["saldoLiquido"]["valor"] is None
    assert agosto["credito"] == {"apurado": "10.00", "apropriado": "4.00", "aApropriar": "0.00", "saldoCredor": "6.00",
                                 "percentualApropriacao": "40.00", "suspenso": None, "inapropriavel": None,
                                 "prescrito": None, "inutilizavel": None}
    assert agosto["debito"]["apurado"] == "80.00" and agosto["debito"]["extinto"] is None
    assert agosto["saldoLiquido"]["valor"] == "24.00" and agosto["apropriacao"] == {
        "sem": 0, "parcial": 1, "total": 0, "naoInformado": 0}
    assert julho["credito"]["percentualApropriacao"] is None, "apurado zero = percentual não informado"
    comp = dados["comparacao"]
    assert (comp["paAtual"], comp["paAnterior"], comp["paAnteriorCalendario"]) == ("2026-08", "2026-07", "2026-07")
    assert comp["itens"]["debito_apurado"] == {"atual": "80.00", "anterior": "50.00", "delta": "30.00", "percentual": "60.00"}
    base_zero = comp["itens"]["credito_apurado"]
    assert base_zero["anterior"] == "0.00" and base_zero["delta"] == "10.00" and base_zero["percentual"] is None
    assert "total" not in dados and "SEM_TOTAL_ENTRE_PAS" in dados["limitacoes"]
    # Mês anterior sem lote: anterior, delta e percentual nulos.
    sem_anterior = serie([("2026-07", None), ("2026-08", ago)], CORTE, "demo", "2026-08")["comparacao"]
    assert sem_anterior["paAnterior"] is None and sem_anterior["paAnteriorCalendario"] == "2026-07"
    assert sem_anterior["itens"]["debito_apurado"] == {"atual": "80.00", "anterior": None, "delta": None, "percentual": None}


def test_fornecedores_ranking_outros_concentracao_e_matriz():
    k_b = chave(FORNECEDOR_B, 511)
    k_c = chave(FORNECEDOR_C, 512)
    ago = montar(cred(K1, "10.00", saldo="6.00") + cred(K2, "5.00", saldo="4.00") + cred(k_b, "9.00", saldo="3.00")
                 + cred(k_c, "1.00", saldo="1.00"))
    jul = montar(cred(chave(FORNECEDOR_A, 513, ), "2.00", saldo="2.00", pa="2026-07"), pa="2026-07")
    dados = fornecedores_painel([("2026-07", jul), ("2026-08", ago)], "2026-08", "saldo_credor", 10, FORNECEDOR_A,
                                (15, 30, 60, 90))
    assert dados["total"] == "14.00"
    ranking = dados["ranking"]
    assert [r["grupo"] for r in ranking] == [FORNECEDOR_A, FORNECEDOR_B, FORNECEDOR_C]
    assert ranking[0] == {"grupo": FORNECEDOR_A, "valor": "10.00", "participacao": "71.43", "documentos": 2, "divergentes": 0}
    soma = sum(Decimal(r["valor"]) for r in ranking) + Decimal(dados["outros"]["valor"] or "0")
    assert soma == Decimal(dados["total"])
    assert dados["concentracao"] == {"top5": "100.00", "top10": "100.00", "top20": "100.00"}
    linha_a = next(item for item in dados["matriz"]["linhas"] if item["grupo"] == FORNECEDOR_A)
    assert dados["matriz"]["pas"] == ["2026-07", "2026-08"] and linha_a["valores"] == {"2026-07": "2.00", "2026-08": "10.00"}
    linha_b = next(item for item in dados["matriz"]["linhas"] if item["grupo"] == FORNECEDOR_B)
    assert linha_b["valores"]["2026-07"] is None, "sem documento no PA = null, nunca zero"
    assert [p["pa"] for p in dados["evolucaoGrupo"]["pas"]] == ["2026-07", "2026-08"]
    # top 1: o resto vai para "outros" e a soma fecha.
    um = fornecedores_painel([("2026-08", ago)], "2026-08", "saldo_credor", 1, None, (15, 30, 60, 90))
    assert len(um["ranking"]) == 1 and um["outros"] == {"valor": "4.00", "grupos": 2}
    assert um["concentracao"]["top5"] == "100.00" and um["evolucaoGrupo"] is None
    vazio = fornecedores_painel([("2026-08", montar((), deb(K2, "1.00", "1.00")))], "2026-08", "saldo_credor", 10, None,
                                (15, 30))
    assert vazio["total"] is None and vazio["ranking"] == [] and vazio["concentracao"]["top5"] is None


def test_conciliacao_percentual_por_quantidade_e_ambiente_real_sem_sap():
    k_div, k_so = chave(FORNECEDOR_A, 521), chave(FORNECEDOR_A, 522)
    rel = montar(cred(K1, "10.00") + cred(k_div, "5.00") + cred(k_so, "3.00"),
                 linhas=[linha_sap("E-1", K1, "ENTRADA", "10.00", numero="501"),
                         linha_sap("E-2", k_div, "ENTRADA", "6.00", numero="521")])
    dados = conciliacao_painel([("2026-08", rel)], "2026-08")
    assert dados["disponivel"] is True and dados["motivo"] is None
    assert dados["contagens"]["conciliado"] == 1 and dados["contagens"]["divergente"] == 1
    assert dados["contagens"]["so_receita"] == 1
    assert dados["percentualConciliado"] == "33.33"
    assert dados["valores"]["entrada"]["delta"] == "1.00"
    real = montar(cred(K1, "10.00"), ambiente="homologacao")
    sem = conciliacao_painel([("2026-08", real)], "2026-08")
    assert (sem["disponivel"], sem["motivo"], sem["contagens"], sem["percentualConciliado"]) == (False, "SEM_SAP", None, None)
    assert sem["porFornecedor"] == [] and sem["valores"] is None


# ---- API ----

def _dash(http, leitura, rota, pa="2026-08", raiz="00123456", **params):
    """`base` aqui é a base da rota de fornecedores (saldo_credor | a_apropriar), não a raiz."""
    http.estado["leitura"] = leitura
    query = {"environment": "demo", "baseCnpj": raiz, "pa": pa, **params}
    return http.call("GET", f"/api/v1/relatorios/dashboard/{rota}", params=query)


def _composicao(http, leitura, visao, indicador, pa="2026-08", **filtros):
    corpo = chamar(http, leitura, "/documentos", pa=pa, visao=visao, indicador=indicador, tamanho=100, **filtros).json()
    return corpo["valorComposicao"], corpo["total"]


KPIS = {  # id do indicador -> caminho na série
    "credito_apurado": ("credito", "apurado"), "credito_apropriado": ("credito", "apropriado"),
    "credito_a_apropriar": ("credito", "aApropriar"), "credito_saldo": ("credito", "saldoCredor"),
    "debito_apurado": ("debito", "apurado"), "debito_extinto": ("debito", "extinto"),
    "debito_suspenso": ("debito", "suspenso"), "debito_saldo": ("debito", "saldo"),
}


def test_api_serie_kpis_iguais_ao_drill_em_eav_e_tipado(cliente):  # noqa: F811
    corpos = {}
    for leitura in LEITURAS:
        resposta = _dash(cliente, leitura, "serie", pa="2026-09", janela=6)
        assert resposta.status_code == 200, resposta.text
        corpo = corpos[leitura] = resposta.json()
        assert [p["pa"] for p in corpo["pas"]] == ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"]
        assert corpo["pas"][0]["situacao"] == "sem_dados" and corpo["pas"][0]["debito"]["apurado"] is None
        assert corpo["contexto"]["aprovacaoFiscal"] == "NAO_APROVADA"
        for pa in ("2026-08", "2026-09"):
            linha = next(p for p in corpo["pas"] if p["pa"] == pa)
            for indicador, (lado, campo) in KPIS.items():
                visao = "creditos" if lado == "credito" else "debitos"
                assert linha[lado][campo] == _composicao(cliente, leitura, visao, indicador, pa)[0], (leitura, pa, indicador)
            for estagio, campo in (("SEM", "sem"), ("PARCIAL", "parcial"), ("TOTAL", "total"), ("NAO_INFORMADO", "naoInformado")):
                total = chamar(cliente, leitura, "/documentos", pa=pa, visao="creditos", estagioApropriacao=estagio,
                               tamanho=100).json()["total"]
                assert linha["apropriacao"][campo] == total, (leitura, pa, estagio)
        agosto = next(p for p in corpo["pas"] if p["pa"] == "2026-08")
        assert agosto["saldoLiquido"]["valor"] == "443.00" and agosto["saldoLiquido"]["sinal"] == "A_PAGAR"
        comp = corpo["comparacao"]
        assert comp["paAtual"] == "2026-09" and comp["paAnterior"] == "2026-08"
        item = comp["itens"]["saldo_liquido"]
        assert item["anterior"] == "443.00"
        if item["atual"] is not None:
            assert Decimal(item["delta"]) == Decimal(item["atual"]) - Decimal("443.00")
    assert corpos["eav"] == corpos["tipado"]


def test_api_fornecedores_celulas_iguais_ao_drill_e_vinculos_lidos_uma_vez(cliente):  # noqa: F811
    cliente.store.banco.vinculos = {"35270199900002000100550010000001011700001010": [FORNECEDOR_C]}
    cliente.store.banco.vinculos_cobertura = {"lotesOficiais": 1, "semHistorico": 0}
    for leitura in LEITURAS:
        for base, indicador in (("saldo_credor", "credito_saldo"), ("a_apropriar", "credito_a_apropriar")):
            cliente.store.banco.chamadas.clear()
            resposta = _dash(cliente, leitura, "fornecedores", pa="2026-08", janela=6, base=base, top=10)
            assert resposta.status_code == 200, resposta.text
            assert cliente.store.banco.chamadas.count("links") == 1, "vínculos lidos uma vez para todos os PAs"
            corpo = resposta.json()
            assert corpo["ranking"] and corpo["matriz"]["linhas"] and corpo["aging"]["linhas"]
            soma = sum((Decimal(r["valor"]) for r in corpo["ranking"]), Decimal("0.00"))
            soma += Decimal(corpo["outros"]["valor"] or "0.00")
            assert corpo["total"] is not None and soma == Decimal(corpo["total"])
            fornecedores_05k = chamar(cliente, leitura, "/creditos/fornecedores", pa="2026-08").json()
            assert corpo["total"] == fornecedores_05k["totais"]["saldoCredor" if base == "saldo_credor" else "aApropriar"]
            for linha in corpo["matriz"]["linhas"]:
                for pa, valor in linha["valores"].items():
                    if corpo["contexto"]["cortes"][pa] is None:
                        assert valor is None, "PA sem lote = lacuna, nunca zero"
                        continue
                    drill = _composicao(cliente, leitura, "creditos", indicador, pa, grupoFornecedor=linha["grupo"])[0]
                    assert valor == drill, (leitura, base, linha["grupo"], pa)
            for linha in corpo["aging"]["linhas"]:
                for faixa, valor in [*linha["valores"].items(), ("SEM_IDADE", linha["semIdade"])]:
                    drill = _composicao(cliente, leitura, "creditos", indicador, grupoFornecedor=linha["grupo"],
                                        idadeFaixa=faixa, somentePositivo="true", pa="2026-08")[0]
                    assert valor == drill, (leitura, base, linha["grupo"], faixa)
    escolhido = _dash(cliente, "eav", "fornecedores", janela=6, grupo=FORNECEDOR_C).json()["evolucaoGrupo"]
    assert escolhido["grupo"] == FORNECEDOR_C and len(escolhido["pas"]) == 6


def test_api_conciliacao_contagens_iguais_ao_resumo(cliente):  # noqa: F811
    for leitura in LEITURAS:
        corpo = _dash(cliente, leitura, "conciliacao", janela=6).json()
        resumo = chamar(cliente, leitura, "/resumo", visao="conciliacao").json()
        assert corpo["disponivel"] is True and corpo["motivo"] is None
        assert {k: v for k, v in corpo["contagens"].items() if v} == resumo["contagens"]["apuracao"]
        ind = {i["id"]: i["valor"] for i in resumo["indicadores"]}
        assert corpo["valores"]["entrada"] == {"receita": ind["credito_apurado"], "sap": ind["entrada_sap_cbs"],
                                               "delta": ind["entrada_delta"]}
        assert corpo["valores"]["saida"] == {"receita": ind["debito_apurado"], "sap": ind["saida_sap_cbs"],
                                             "delta": ind["saida_delta"]}
        c = corpo["contagens"]
        base = c["conciliado"] + c["divergente"] + c["so_receita"] + c["so_sap"]
        esperado = None if base == 0 else f"{(Decimal(c['conciliado']) * 100 / base).quantize(Decimal('0.01'))}"
        assert corpo["percentualConciliado"] == esperado
        assert [p["pa"] for p in corpo["porPa"]][-2:] == ["2026-07", "2026-08"]
        assert len(corpo["porFornecedor"]) <= 20


def test_api_entrada_invalida_422_sem_eco_401_404_e_log_sem_dados(cliente, caplog):  # noqa: F811
    caplog.set_level(logging.INFO)
    for rota, params in (("serie", {"janela": "7"}), ("fornecedores", {"base": "x'--"}), ("fornecedores", {"top": "15"}),
                         ("fornecedores", {"grupo": "abc"}), ("conciliacao", {"janela": "0"})):
        resposta = _dash(cliente, "eav", rota, **params)
        envelope(resposta, 422, "INVALID")
        sem_eco(resposta, [v for v in params.values() if len(v) > 1])
    envelope(chamar(cliente, "eav", "/documentos", visao="debitos", estagioApropriacao="SEM"), 422, "INVALID")
    assert _dash(cliente, "eav", "serie", raiz="00000000").status_code == 404
    envelope(_dash(cliente, "eav", "serie", pa="2025-01"), 404, "RELATORIO_ESCOPO_SEM_DADOS")
    texto = caplog.text
    for proibido in ("00123456", "443.00", FORNECEDOR_A, "505.00"):
        assert proibido not in texto, proibido
    from test_auth_companies import Client

    anonimo = Client().call("GET", "/api/v1/relatorios/dashboard/serie",
                            params={"environment": "demo", "baseCnpj": "00123456", "pa": "2026-08"})
    assert anonimo.status_code == 401


def test_api_falha_e_historico_pendente_sao_503_sem_total(cliente):  # noqa: F811
    cliente.store.banco.sem_historico.add(("00123456", "CREDITOS"))
    for rota in ("serie", "fornecedores", "conciliacao"):
        resposta = _dash(cliente, "tipado", rota)
        envelope(resposta, 503, "HISTORICO_PENDENTE")
    cliente.store.banco.sem_historico.clear()
    cliente.store.banco.falha = RuntimeError("persistência fora")
    for rota in ("serie", "fornecedores", "conciliacao"):
        resposta = _dash(cliente, "eav", rota)
        envelope(resposta, 503, "SERVICE_UNAVAILABLE")
        assert "pas" not in resposta.json()


def test_api_exportacao_aceita_o_estagio_e_traz_os_mesmos_documentos(cliente):  # noqa: F811
    import csv
    import io

    totais = 0
    for estagio in ("SEM", "PARCIAL", "TOTAL", "NAO_INFORMADO"):
        lista = chamar(cliente, "eav", "/documentos", visao="creditos", estagioApropriacao=estagio, tamanho=100).json()
        arquivo = chamar(cliente, "eav", "/exportacao", visao="creditos", estagioApropriacao=estagio, formato="csv")
        assert arquivo.status_code == 200, arquivo.text
        linhas = list(csv.reader(io.StringIO(arquivo.content.decode("utf-8-sig")), delimiter=";"))
        chaves = {item["chave"] for item in lista["itens"]}
        assert sum(1 for linha in linhas if any(c in chaves for c in linha)) == lista["total"], estagio
        totais += lista["total"]
    assert totais > 0
