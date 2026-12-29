"""SPEC 05H · E2: conciliação por documento, indicadores e filtros (módulo puro). Somente dados sintéticos.

Totais esperados do cenário calculados à mão no plano; cada indicador é a soma exata da sua composição.
"""
import random
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from relatorios_cenario import relatorio_cenario

from cbs import motor_debitos
from cbs.relatorios import (
    COLUNAS_VALOR,
    INDICADORES,
    Cobertura,
    FeedReceita,
    FiltroInvalido,
    Filtros,
    composicao,
    construir,
    detalhe,
    documentos,
    filtrar,
    resumo,
)
from cbs.rfb_oficial import OfficialFact
from cbs.sap_relatorio import LoteSap, LoteSapCarregado

FORNECEDOR_A = "99900002" + "000100"
FORNECEDOR_B = "99900004" + "000100"
CLIENTE = "99900003" + "000100"
MATRIZ = "00123456" + "000100"
CORTE = datetime(2026, 9, 5, 12, tzinfo=UTC)
COMPLETA = {"ENTRADA": Cobertura("COMPLETA", ()), "SAIDA": Cobertura("COMPLETA", ())}


def chave(emitente: str, nnf: int) -> str:
    return "35" + "2701" + emitente + "55" + "001" + f"{nnf:09d}" + "1" + f"{70000000 + nnf:08d}" + "0"


def rel(base="00123456", pa="2026-08"):
    return relatorio_cenario(base, pa)


def doc_por_numero(relatorio, operacao, numero):
    return next(d for d in relatorio.documentos if d.operacao == operacao and d.numero and d.numero.valor == numero)


def valor(relatorio, visao, indicador, filtros=None):
    data = resumo(relatorio, visao, filtros or Filtros())
    return next(item for item in data["indicadores"] if item["id"] == indicador)


# ---- aceite central ----

def test_aceite_apropriacao_100_60_100_58():
    e101 = doc_por_numero(rel(), "entrada", "101")
    assert e101.apuracao.status == "conciliado"
    assert (e101.apuracao.receita, e101.apuracao.sap, e101.apuracao.delta) == (
        Decimal("100.00"), Decimal("100.00"), Decimal("0.00"))
    assert e101.apropriacao is not None
    assert e101.apropriacao.status == "apropriacao_divergente"
    assert (e101.apropriacao.receita, e101.apropriacao.sap, e101.apropriacao.delta) == (
        Decimal("60.00"), Decimal("58.00"), Decimal("-2.00"))


# ---- totais do cenário 00123456 / 2026-08 ----

@pytest.mark.parametrize(("visao", "indicador", "esperado"), [
    ("creditos", "credito_apurado", "505.00"),
    ("creditos", "credito_apropriado", "150.00"),
    ("creditos", "credito_a_apropriar", "110.00"),
    ("creditos", "credito_suspenso", "200.00"),
    ("creditos", "credito_inapropriavel", "30.00"),
    ("creditos", "credito_prescrito", "15.00"),
    ("creditos", "credito_utilizado", "20.00"),
    ("creditos", "credito_saldo", "130.00"),
    ("debitos", "debito_apurado", "633.00"),
    ("debitos", "debito_extinto", "40.00"),
    ("debitos", "debito_suspenso", "15.00"),
    ("debitos", "debito_saldo", "573.00"),
    ("conciliacao", "entrada_sap_cbs", "429.90"),
    ("conciliacao", "entrada_delta", "-0.10"),
    ("conciliacao", "apropriacao_sap", "148.00"),
    ("conciliacao", "apropriacao_delta", "-2.00"),
    ("conciliacao", "saida_sap_cbs", "702.90"),
    ("conciliacao", "saida_delta", "0.10"),
    ("saldo", "debito_saldo", "573.00"),
    ("saldo", "credito_saldo", "130.00"),
])
def test_totais_esperados(visao, indicador, esperado):
    item = valor(rel(), visao, indicador)
    assert item["valor"] == esperado
    assert item["origemCalculo"] == "CALCULADO_PELA_APLICACAO" and item["formula"]


def test_apropriado_conta_omitidos_e_sem_valor():
    item = valor(rel(), "creditos", "credito_apropriado")
    assert (item["documentos"], item["omitidosZero"], item["semValor"], item["parcial"]) == (6, 4, 1, False)


def test_contagens_por_situacao():
    data = resumo(rel(), "conciliacao", Filtros())
    assert data["contagens"]["apuracao"] == {
        "conciliado": 5, "divergente": 2, "ambiguo": 1, "so_receita": 2, "so_sap": 2}
    apropriacao = data["contagens"]["apropriacao"]
    assert apropriacao["apropriacao_divergente"] == 1
    assert apropriacao["apropriacao_conciliada"] == 2
    assert apropriacao["apropriacao_nao_informada"] == 2


def test_filtro_parceiro_em_creditos():
    filtros = Filtros(parceiro=FORNECEDOR_A)
    assert valor(rel(), "creditos", "credito_apurado", filtros)["valor"] == "390.00"
    assert valor(rel(), "creditos", "credito_apropriado", filtros)["valor"] == "150.00"
    assert resumo(rel(), "creditos", filtros)["recorte"] == "RECORTE_FILTRADO"


def test_pa_com_coleta_incompleta_nunca_vira_so_sap():
    relatorio = rel(pa="2026-09")
    e301 = doc_por_numero(relatorio, "entrada", "301")
    assert e301.apuracao.status == "cobertura_pendente"
    assert e301.apuracao.motivo == "COBERTURA_RECEITA_INCOMPLETA" and e301.apuracao.ladoObservado == "SAP"
    assert valor(relatorio, "creditos", "credito_apurado")["valor"] is None
    saldo = valor(relatorio, "saldo", "debito_saldo")
    assert saldo["valor"] == "50.00" and saldo["parcial"] is True


def test_matriz_sem_sap_zero_informado_e_ausencia():
    relatorio = rel(base="00999999")
    assert valor(relatorio, "saldo", "debito_saldo")["valor"] == "0.00"
    assert valor(relatorio, "saldo", "credito_saldo")["valor"] is None
    sap = valor(relatorio, "conciliacao", "saida_sap_cbs")
    assert sap["valor"] is None and sap["parcial"] is True
    s401 = relatorio.documentos[0]
    assert s401.apuracao.status == "cobertura_pendente" and s401.apuracao.motivo == "COBERTURA_SAP_INCOMPLETA"


# ---- precedência e casos do cenário ----

def test_multiplos_itens_sap_sao_somados_com_linhas_visiveis():
    e102 = doc_por_numero(rel(), "entrada", "102")
    assert e102.apuracao.status == "conciliado" and e102.apuracao.sap == Decimal("90.00")
    assert [linha.itemId for _, linha in e102.linhas] == ["E102-1", "E102-2"]
    assert e102.apropriacao.status == "apropriacao_conciliada"


def test_item_repetido_e_ambiguo_e_nao_somado():
    e104 = doc_por_numero(rel(), "entrada", "104")
    assert (e104.apuracao.status, e104.apuracao.motivo) == ("ambiguo", "SAP_ITEM_REPETIDO")
    assert e104.apuracao.sap is None and e104.apuracao.delta is None
    assert e104.apropriacao.status == "ambiguo"


def test_apropriacao_nao_informada_mantem_comparacao_do_apurado():
    e103 = doc_por_numero(rel(), "entrada", "103")
    assert e103.apuracao.status == "divergente" and e103.apuracao.delta == Decimal("-0.10")
    assert e103.apropriacao.status == "apropriacao_nao_informada"
    assert e103.apropriacao.sap is None and e103.apropriacao.receita == Decimal("0.00")
    assert e103.estagios["CREDITO_APROPRIADO"] == (Decimal("0.00"), "OMITIDO_ZERO")


def test_zero_informado_no_sap_contra_zero_omitido_na_receita():
    e107 = doc_por_numero(rel(), "entrada", "107")
    assert e107.apropriacao.status == "apropriacao_conciliada"
    assert e107.apropriacao.sap == Decimal("0.00") and e107.apropriacao.delta == Decimal("0.00")


def test_so_sap_e_so_receita_com_cobertura_completa():
    relatorio = rel()
    assert doc_por_numero(relatorio, "entrada", "106").apuracao.status == "so_sap"
    assert doc_por_numero(relatorio, "entrada", "106").apropriacao.status == "so_sap"
    assert doc_por_numero(relatorio, "entrada", "105").apuracao.status == "so_receita"
    assert doc_por_numero(relatorio, "entrada", "105").apropriacao.status == "apropriacao_nao_informada"


def test_numero_e_parceiro_sap_tem_precedencia_e_derivacao_so_em_entrada():
    relatorio = rel()
    e101 = doc_por_numero(relatorio, "entrada", "101")
    assert (e101.numero.origem, e101.parceiro.origem, e101.parceiro.papel) == ("SAP", "SAP", "FORNECEDOR")
    e105 = doc_por_numero(relatorio, "entrada", "105")
    assert (e105.numero.valor, e105.numero.origem) == ("105", "DERIVADO_DA_CHAVE")
    assert (e105.parceiro.cnpj, e105.parceiro.origem) == (FORNECEDOR_B, "DERIVADO_DA_CHAVE")
    s203 = doc_por_numero(relatorio, "saida", "203")
    assert s203.numero.origem == "DERIVADO_DA_CHAVE" and s203.parceiro is None
    s201 = doc_por_numero(relatorio, "saida", "201")
    assert (s201.parceiro.cnpj, s201.parceiro.papel) == (CLIENTE, "CLIENTE")


def test_identificadores_sao_texto_e_dinheiro_decimal():
    for doc in rel().documentos:
        assert isinstance(doc.chave, str) and len(doc.doc_id) == 32
        for value in (doc.apuracao.receita, doc.apuracao.sap, doc.apuracao.delta):
            assert value is None or isinstance(value, Decimal)


# ---- filtros e composição num só lugar ----

def test_filtro_chave_nota_situacao_e_sem_atributo():
    relatorio = rel()
    alvo = chave(FORNECEDOR_A, 101)
    assert [d.numero.valor for d in filtrar(relatorio, "creditos", Filtros(chave=alvo[-12:].lower())).docs] == ["101"]
    assert [d.numero.valor for d in filtrar(relatorio, "conciliacao", Filtros(nota="000202")).docs] == ["202"]
    pendentes = filtrar(relatorio, "conciliacao", Filtros(situacao="so_sap")).docs
    assert sorted(d.numero.valor for d in pendentes) == ["106", "204"]
    sem = filtrar(relatorio, "debitos", Filtros(parceiro="99900003"))
    assert sem.sem_atributo["parceiro"] == 1 and sem.sem_atributo["nota"] == 0  # S203 sem SAP: parceiro desconhecido
    assert set(sem.sem_atributo) == {"parceiro", "nota", "origem", "modelo", "serie", "emissao", "atualizacao", "valor"}
    assert len(sem.docs) == 4


@pytest.mark.parametrize(("visao", "filtros"), [
    ("creditos", Filtros(operacao="saida")),
    ("debitos", Filtros(operacao="entrada")),
    ("debitos", Filtros(situacao="apropriacao_divergente")),
    ("conciliacao", Filtros(operacao="saida", situacao="apropriacao_conciliada")),
])
def test_filtro_incompativel_com_a_visao(visao, filtros):
    with pytest.raises(FiltroInvalido):
        filtrar(rel(), visao, filtros)


def test_indicador_fora_da_visao_e_invalido():
    with pytest.raises(FiltroInvalido):
        documentos(rel(), "debitos", Filtros(), "credito_apurado", 1, 10)


def test_resumo_e_lista_usam_a_mesma_composicao():
    relatorio = rel()
    for visao in ("creditos", "debitos", "saldo", "conciliacao"):
        for item in resumo(relatorio, visao, Filtros())["indicadores"]:
            lista = documentos(relatorio, visao, Filtros(), item["id"], 1, 100)
            assert lista["valorComposicao"] == item["valor"]
            assert lista["total"] == item["documentos"]


def test_indicador_sem_documento_com_valor_e_null_nunca_zero():
    relatorio = rel()
    recorte = filtrar(relatorio, "creditos", Filtros(nota="106")).docs
    assert composicao(recorte, INDICADORES["credito_apurado"]) == []
    item = valor(relatorio, "creditos", "credito_apurado", Filtros(nota="106"))
    assert item["valor"] is None and item["documentos"] == 0


def test_sem_indicador_liquido_e_sem_soma_entre_estagios():
    ids = set(INDICADORES)
    assert not any("liquido" in item or "compensa" in item for item in ids)


def test_detalhe_traz_composicao_lado_a_lado_e_evidencia():
    relatorio = rel()
    e101 = doc_por_numero(relatorio, "entrada", "101")
    data = detalhe(relatorio, e101.doc_id)
    assert data is not None
    assert data["linhasSap"][0]["referencia"].startswith("/linhas/")
    assert any(e["metrica"] == "CREDITO_APROPRIADO" and e["valor"] == "60.00" for e in data["estagiosReceita"])
    assert data["evidencia"]["receita"]["tipo"] == "ARQUIVO_SINTETICO_FORMATO_OFICIAL"
    assert data["evidencia"]["sap"]["layout"] == "sap-rel-1"
    assert detalhe(relatorio, "0" * 32) is None


# ---- casos negativos sintéticos (unitários) ----

def fato(chave_doc, metric, amount, *, origem=0, documento=55, source="INFORMADO", pa="2026-08"):
    return OfficialFact(
        ordinal=1, item_key=f"of1:{origem}:{documento}:{chave_doc}", pa=pa, metric=metric, amount=Decimal(amount),
        value_source=source, origin_at=CORTE, origin_source="ATUALIZADO_EM", source_pointer="/apuracao/0/debitos/0",
        origem=origem, documento=documento, document_key=chave_doc,
        attributes={"emissao": "2026-08-10T09:00:00Z", "registro": "2026-08-10T09:30:00Z"},
    )


def feed(name, facts):
    return FeedReceita(feed=name, sha256="a" * 64, schema_version="rfb-1.0.0.sint", generated_at=CORTE,
                       facts=tuple(facts))


def lote_de(linhas, *, corte="2026-09-05T12:00:00Z", coluna=True):
    data = {
        "layout": "sap-rel-1", "baseCnpj": "00123456", "pa": "2026-08", "corte": corte,
        "colunaApropriacao": {"significado": "CREDITO_APROPRIADO_CBS", "homologacao": "SINTETICA"} if coluna else None,
        "abrangencia": {"ENTRADA": "COMPLETA", "SAIDA": "COMPLETA"}, "linhas": linhas,
    }
    return LoteSapCarregado(lote=LoteSap.model_validate(data), sha256="b" * 64)


def linha_sap(item, chave_doc, tipo, valor_cbs, apropriado=None, numero="1", parceiro=FORNECEDOR_A):
    row = {"itemId": item, "chaveAcesso": chave_doc, "numeroNf": numero, "tipoOperacao": tipo,
           "cnpjParceiro": parceiro, "valorCbs": valor_cbs}
    if apropriado is not None:
        row["creditoApropriado"] = apropriado
    return row


def montar(debitos=(), creditos=(), linhas=(), **kwargs):
    return construir(base_cnpj="00123456", pa="2026-08", corte=CORTE,
                     receita={"DEBITOS": feed("DEBITOS", debitos), "CREDITOS": feed("CREDITOS", creditos)},
                     cobertura_receita=kwargs.pop("cobertura", COMPLETA), lote=lote_de(list(linhas), **kwargs))


def test_origem_0_e_20_na_mesma_chave_e_ambiguo():
    k = chave(MATRIZ, 1)
    relatorio = montar(debitos=[fato(k, "DEBITO_APURADO", "10.00"), fato(k, "DEBITO_APURADO", "5.00", origem=20)],
                       linhas=[linha_sap("S-1", k, "SAIDA", "10.00", parceiro=CLIENTE)])
    doc = relatorio.documentos[0]
    assert (doc.apuracao.status, doc.apuracao.motivo, doc.apuracao.receita) == ("ambiguo", "MULTIPLOS_FATOS_RFB", None)
    item = valor(relatorio, "debitos", "debito_apurado")
    assert item["valor"] == "15.00" and item["ressalvas"] == ["INCLUI_REGISTROS_SEM_REGRA"]


def test_origem_20_isolada_nao_e_comparavel():
    k = chave(FORNECEDOR_A, 2)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00", origem=20),
                                 fato(k, "CREDITO_APROPRIADO", "10.00", origem=20)],
                       linhas=[linha_sap("E-1", k, "ENTRADA", "10.00", "10.00")])
    doc = relatorio.documentos[0]
    assert (doc.apuracao.status, doc.apuracao.motivo, doc.apuracao.delta) == ("nao_comparavel", "ORIGEM_SEM_REGRA", None)
    assert (doc.apropriacao.status, doc.apropriacao.motivo) == ("nao_comparavel", "ORIGEM_SEM_REGRA")


def test_chave_nao_numerica_nao_deriva_numero_nem_parceiro():
    relatorio = montar(creditos=[fato("SINTETICA-NFE-0001", "CREDITO_APURADO", "10.00")])
    doc = relatorio.documentos[0]
    assert doc.numero is None and doc.parceiro is None


def test_atributos_sap_conflitantes_sao_ambiguos():
    k = chave(FORNECEDOR_A, 3)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")],
                       linhas=[linha_sap("E-1", k, "ENTRADA", "5.00", numero="3"),
                               linha_sap("E-2", k, "ENTRADA", "5.00", numero="4")])
    doc = relatorio.documentos[0]
    assert (doc.apuracao.status, doc.apuracao.motivo, doc.apuracao.sap) == ("ambiguo", "SAP_ATRIBUTOS_DIVERGENTES", None)


def test_apropriacao_parcial_nas_linhas_nao_soma_parcial():
    k = chave(FORNECEDOR_A, 4)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00"), fato(k, "CREDITO_APROPRIADO", "10.00")],
                       linhas=[linha_sap("E-1", k, "ENTRADA", "5.00", "5.00"), linha_sap("E-2", k, "ENTRADA", "5.00")])
    doc = relatorio.documentos[0]
    assert (doc.apropriacao.status, doc.apropriacao.motivo) == ("apropriacao_nao_informada",
                                                                 "APROPRIACAO_PARCIAL_NAS_LINHAS")
    assert doc.apropriacao.sap is None
    assert valor(relatorio, "conciliacao", "apropriacao_sap")["valor"] is None


def test_corte_diferente_na_apropriacao():
    k = chave(FORNECEDOR_A, 5)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00"), fato(k, "CREDITO_APROPRIADO", "10.00")],
                       linhas=[linha_sap("E-1", k, "ENTRADA", "10.00", "10.00")], corte="2026-09-06T12:00:00Z")
    doc = relatorio.documentos[0]
    assert doc.apuracao.status == "conciliado"
    assert (doc.apropriacao.status, doc.apropriacao.motivo) == ("nao_comparavel", "CORTE_DIFERENTE")


def test_layout_sem_coluna_de_apropriacao():
    k = chave(FORNECEDOR_A, 6)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")],
                       linhas=[linha_sap("E-1", k, "ENTRADA", "10.00")], coluna=False)
    assert relatorio.documentos[0].apropriacao.status == "apropriacao_nao_informada"


# ---- SPEC 04B · estágios do crédito: 100 apurado, 60 apropriado, 20 utilizado e saldo oficial de 40 ----

def credito_100_60_20_40(apropriado_sap, *, coluna=True):
    k = chave(FORNECEDOR_A, 7)
    return montar(creditos=[fato(k, "CREDITO_APURADO", "100.00"), fato(k, "CREDITO_APROPRIADO", "60.00"),
                            fato(k, "CREDITO_UTILIZADO", "20.00"), fato(k, "CREDITO_SALDO", "40.00")],
                  linhas=[linha_sap("E-1", k, "ENTRADA", "100.00", apropriado_sap)], coluna=coluna)


@pytest.mark.parametrize("coluna", [False, True], ids=["coluna_ausente", "coluna_sem_valor"])
def test_04b_sap_so_com_apurado_concilia_apenas_o_apurado(coluna):
    doc = credito_100_60_20_40(None, coluna=coluna).documentos[0]
    assert (doc.apuracao.status, doc.apuracao.delta) == ("conciliado", Decimal("0.00"))
    assert (doc.apropriacao.status, doc.apropriacao.motivo) == ("apropriacao_nao_informada",
                                                                 "APROPRIACAO_SAP_NAO_INFORMADA")
    assert (doc.apropriacao.receita, doc.apropriacao.sap, doc.apropriacao.delta) == (Decimal("60.00"), None, None)
    assert doc.estagios["CREDITO_UTILIZADO"] == (Decimal("20.00"), "INFORMADO")
    assert doc.estagios["CREDITO_SALDO"] == (Decimal("40.00"), "INFORMADO")


@pytest.mark.parametrize(("apropriado_sap", "status", "delta"), [
    ("0.00", "apropriacao_divergente", "-60.00"),  # zero informado não é ausência
    ("58.00", "apropriacao_divergente", "-2.00"),
    ("60.00", "apropriacao_conciliada", "0.00"),
])
def test_04b_apropriado_do_sap_so_muda_a_comparacao_da_apropriacao(apropriado_sap, status, delta):
    relatorio = credito_100_60_20_40(apropriado_sap)
    doc = relatorio.documentos[0]
    assert (doc.apropriacao.status, doc.apropriacao.sap, doc.apropriacao.delta) == (
        status, Decimal(apropriado_sap), Decimal(delta))
    assert (doc.apuracao.status, doc.apuracao.delta) == ("conciliado", Decimal("0.00"))
    # O saldo é o fato da Receita, nunca apurado - apropriado do SAP (que daria 100,00, 42,00 e 40,00).
    assert doc.estagios["CREDITO_SALDO"] == (Decimal("40.00"), "INFORMADO")
    assert valor(relatorio, "saldo", "credito_saldo")["valor"] == "40.00"


def test_entrada_embaralhada_produz_a_mesma_saida():
    base = rel()
    receita = {nome: (None if f is None else feed(nome, f.facts)) for nome, f in base.receita.items()}
    facts = {nome: list(f.facts) for nome, f in receita.items() if f is not None}
    linhas = [linha.model_dump(mode="json", exclude_none=True) for linha in base.lote.lote.linhas]
    rng = random.Random(5)
    for values in facts.values():
        rng.shuffle(values)
    rng.shuffle(linhas)
    outro = construir(base_cnpj="00123456", pa="2026-08", corte=CORTE,
                      receita={nome: feed(nome, values) for nome, values in facts.items()},
                      cobertura_receita=COMPLETA, lote=lote_de(linhas))
    for visao in ("creditos", "debitos", "saldo", "conciliacao"):
        assert resumo(outro, visao, Filtros())["indicadores"] == resumo(base, visao, Filtros())["indicadores"]
        assert documentos(outro, visao, Filtros(), None, 1, 100)["itens"] == documentos(
            base, visao, Filtros(), None, 1, 100)["itens"]


# ---- paridade com o motor de débitos (ADR 011) ----

@pytest.mark.parametrize(("base", "pa"), [("00123456", "2026-08"), ("00123456", "2026-09"), ("00999999", "2026-08")])
def test_paridade_com_o_motor_de_debitos(base, pa):
    relatorio = rel(base=base, pa=pa)
    saidas = [doc for doc in relatorio.documentos if doc.operacao == "saida"]
    rfb, sap = [], []
    for doc in saidas:
        for registro in doc.registros:
            fact = registro.facts["DEBITO_APURADO"]
            rfb.append({"pa": pa, "natureza": "DEBITO", "modelo": str(registro.modelo), "origem": str(registro.origem),
                        "chave": doc.chave, "metrica": "DEBITO_APURADO", "itemId": f"R-{doc.chave[-8:]}",
                        "valor": f"{fact.amount:f}"})
        for _, linha in doc.linhas:
            sap.append({"pa": pa, "natureza": "DEBITO", "modelo": "55", "origem": "0", "chave": doc.chave,
                        "metrica": "DEBITO_APURADO", "itemId": linha.itemId, "valor": f"{linha.valorCbs:f}"})
    cobertura = relatorio.cobertura
    entrada = {
        "manifesto": {"escopo": {"ambiente": "demo", "baseCnpj": base, "pa": pa}, "corte": "2026-09-05T12:00:00Z",
                      "layout": "sap-rel-1", "regraVersao": "paridade", "agregacao": {
                          "DEBITO_APURADO": "N1_ITENS_DISTINTOS"}},
        "rfb": rfb, "sap": sap,
        "cobertura": {"rfb": {"comprovada": cobertura["receita"]["SAIDA"].situacao == "COMPLETA"},
                      "sap": {"comprovada": cobertura["sap"]["SAIDA"].situacao == "COMPLETA"}},
    }
    execucao = motor_debitos.executar(entrada)
    motor = {linha.identidade.chave: linha for linha in execucao.resultados}
    assert set(motor) == {doc.chave for doc in saidas}
    for doc in saidas:
        esperado = motor[doc.chave]
        assert doc.apuracao.status == esperado.status.value.lower()
        assert (None if doc.apuracao.delta is None else f"{doc.apuracao.delta:f}") == esperado.delta


# ---- SPEC 05I · E6: parceiro pela chave (diretiva do usuário, NAO_APROVADA), procedência e lote ----

def chave_modelo(emitente: str, nnf: int, modelo: str = "55") -> str:
    return "35" + "2701" + emitente + modelo + "001" + f"{nnf:09d}" + "1" + f"{70000000 + nnf:08d}" + "0"


def _doc(relatorio, chave_doc, operacao):
    return next(d for d in relatorio.documentos if d.chave == chave_doc and d.operacao == operacao)


def test_parceiro_entrada_derivado_da_chave_sem_sap():
    k = chave_modelo(FORNECEDOR_B, 501)
    doc = _doc(montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")]), k, "entrada")
    assert doc.parceiro is not None
    assert (doc.parceiro.papel, doc.parceiro.cnpj, doc.parceiro.origem) == ("FORNECEDOR", FORNECEDOR_B,
                                                                              "DERIVADO_DA_CHAVE")
    assert doc.parceiro_motivo is None


def test_sap_vence_a_chave():
    k = chave_modelo(FORNECEDOR_B, 502)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")],
                       linhas=[linha_sap("E-502", k, "ENTRADA", "10.00", parceiro=FORNECEDOR_A)])
    doc = _doc(relatorio, k, "entrada")
    assert (doc.parceiro.cnpj, doc.parceiro.origem) == (FORNECEDOR_A, "SAP")


@pytest.mark.parametrize(("emitente", "motivo"), [
    ("00123456" + "000199", "EMITENTE_E_A_PROPRIA_EMPRESA"),
    ("000" + "12345678901", "EMITENTE_INVALIDO_NA_CHAVE"),
])
def test_emitente_proprio_ou_com_prefixo_000_nao_vira_parceiro(emitente, motivo):
    k = chave_modelo(emitente, 503)
    doc = _doc(montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")]), k, "entrada")
    assert doc.parceiro is None and doc.parceiro_motivo == motivo


def test_saida_sem_sap_nao_deriva_parceiro():
    k = chave_modelo(MATRIZ, 504)
    doc = _doc(montar(debitos=[fato(k, "DEBITO_APURADO", "10.00")]), k, "saida")
    assert doc.parceiro is None and doc.parceiro_motivo == "SAIDA_SEM_DESTINATARIO_NA_CHAVE"


def test_modelo_57_sem_regra_confirmada():
    k = chave_modelo(FORNECEDOR_B, 505, "57")
    doc = _doc(montar(creditos=[fato(k, "CREDITO_APURADO", "10.00", documento=57)]), k, "entrada")
    assert doc.parceiro is None and doc.parceiro_motivo == "MODELO_SEM_REGRA_CONFIRMADA"
    assert doc.numero is None


@pytest.mark.parametrize("ajuste", [lambda k: k[:-1], lambda k: k + "0", lambda k: k[:-1] + "X"],
                         ids=["43", "45", "letra"])
def test_chave_fora_do_formato_44_mantem_documento_sem_parceiro(ajuste):
    k = ajuste(chave_modelo(FORNECEDOR_B, 506))
    doc = _doc(montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")]), k, "entrada")
    assert doc.parceiro is None and doc.parceiro_motivo == "CHAVE_FORA_DO_FORMATO_44"
    assert doc.apuracao.receita == Decimal("10.00")


def test_documento_divergente_do_modelo_da_chave_cancela_a_derivacao():
    k = chave_modelo(FORNECEDOR_B, 507, "55")
    doc = _doc(montar(creditos=[fato(k, "CREDITO_APURADO", "10.00", documento=65)]), k, "entrada")
    assert doc.parceiro is None and doc.parceiro_motivo == "MODELO_DIVERGENTE_DA_CHAVE"


def test_parceiro_motivo_e_procedencia_saem_no_contrato_sem_ni_consumidor():
    from cbs.relatorios import EvidenciaLote, LoteRef

    k = chave_modelo(FORNECEDOR_B, 508)
    s = chave_modelo(MATRIZ, 509)
    lote = LoteRef("00000000-0000-4000-8000-0000000000d1", "c" * 64, CORTE)
    evidencia = EvidenciaLote("00000000-0000-4000-8000-0000000000d1", "d" * 64, 3, "of1.0.0.abc", CORTE, CORTE,
                              "RECEITA_FEDERAL")
    creditos = FeedReceita(feed="CREDITOS", sha256="d" * 64, schema_version="of1.0.0.abc", generated_at=CORTE,
                           facts=(fato(k, "CREDITO_APURADO", "10.00"),), evidencia=evidencia,
                           lotes={f"of1:0:55:{k}|CREDITO_APURADO": lote})
    persistida = {n: Cobertura("INCOMPLETA", ("SEM_BASELINE",), "PERSISTIDA_NO_BANCO") for n in ("ENTRADA", "SAIDA")}
    relatorio = construir(base_cnpj="00123456", pa="2026-08", corte=CORTE,
                          receita={"DEBITOS": feed("DEBITOS", [fato(s, "DEBITO_APURADO", "5.00")]),
                                   "CREDITOS": creditos},
                          cobertura_receita=persistida, lote=None)
    ctx = resumo(relatorio, "conciliacao", Filtros())["contexto"]
    # SPEC 06E: a procedência exibida é a do ambiente; demo nunca diz "Receita Federal", QAS mostra o ambiente.
    assert ctx["procedencia"]["receita"]["rotulo"] == "Simulador (demonstração)"
    assert ctx["procedencia"]["receita"]["codigo"] == "SIMULADOR"
    qas = construir(base_cnpj="00123456", pa="2026-08", corte=CORTE, receita={"DEBITOS": None, "CREDITOS": creditos},
                    cobertura_receita=persistida, lote=None, ambiente="homologacao")
    qas_ctx = resumo(qas, "conciliacao", Filtros())["contexto"]
    assert qas_ctx["procedencia"]["receita"] | {"feeds": None} == {
        "rotulo": "Receita Federal · Produção Restrita (QAS)", "codigo": "RECEITA_FEDERAL", "ambiente": "homologacao",
        "feeds": None}
    assert qas_ctx["procedencia"]["sap"]["codigo"] == "NAO_DISPONIVEL"
    assert ctx["procedencia"]["receita"]["feeds"]["CREDITOS"] == {
        "loteId": evidencia.lote_id, "sha256": "d" * 64, "versao": 3, "schemaVersion": "of1.0.0.abc",
        "capturedAt": "2026-09-05T12:00:00Z", "generatedAt": "2026-09-05T12:00:00Z"}
    assert ctx["procedencia"]["receita"]["feeds"]["DEBITOS"] is None
    assert ctx["procedencia"]["sap"] == {"rotulo": "SAP (cenário sintético)", "codigo": "SINTETICA_SOFTWARE"}
    assert ctx["cobertura"]["receita"]["entrada"] == {"situacao": "INCOMPLETA", "motivos": ["SEM_BASELINE"],
                                                      "origem": "PERSISTIDA_NO_BANCO"}
    assert ctx["cobertura"]["sap"]["saida"]["origem"] == "DECLARADA_PELO_CENARIO_SINTETICO"
    lista = documentos(relatorio, "conciliacao", Filtros(), None, 1, 10)
    saida = next(item for item in lista["itens"] if item["operacao"] == "saida")
    assert saida["parceiro"] is None and saida["parceiroMotivo"] == "SAIDA_SEM_DESTINATARIO_NA_CHAVE"
    entrada = next(item for item in lista["itens"] if item["operacao"] == "entrada")
    assert entrada["parceiroMotivo"] is None and entrada["parceiro"]["origem"] == "DERIVADO_DA_CHAVE"
    dado = detalhe(relatorio, entrada["docId"])
    assert dado["registrosReceita"][0]["lote"] == {"loteId": lote.lote_id, "sha256": "c" * 64,
                                                   "capturedAt": "2026-09-05T12:00:00Z"}
    assert dado["registrosReceita"][0]["emissao"] == "2026-08-10T09:00:00Z"
    assert dado["evidencia"]["receita"]["tipo"] == "LOTE_PERSISTIDO_NO_BANCO"
    assert dado["evidencia"]["receita"]["procedencia"] == {"rotulo": "Simulador (demonstração)", "codigo": "SIMULADOR",
                                                           "ambiente": "demo"}
    assert dado["evidencia"]["receita"]["loteId"] == evidencia.lote_id
    import json as _json
    texto = _json.dumps([ctx, lista, dado], default=str)
    assert "niConsumidor" not in texto and "attributes" not in texto and "rawRef" not in texto


# ---- SPEC 05J · F1: ordenação no servidor (valor, não texto; ausente sempre no fim) ----

def _ordenados(relatorio, visao, campo, direcao, **kwargs):
    data = documentos(relatorio, visao, Filtros(), kwargs.pop("indicador", None), 1, 100, ordenar=campo,
                      direcao=direcao, **kwargs)
    return data


def test_05j_ordenar_apurado_por_decimal_com_ausente_no_fim():
    k9, k100, ksap = chave(FORNECEDOR_A, 901), chave(FORNECEDOR_A, 902), chave(FORNECEDOR_A, 903)
    relatorio = montar(creditos=[fato(k100, "CREDITO_APURADO", "100.00"), fato(k9, "CREDITO_APURADO", "9.00")],
                       linhas=[linha_sap("E-903", ksap, "ENTRADA", "5.00", numero="903")])
    asc = _ordenados(relatorio, "creditos", "apurado", "asc")
    assert [i["estagios"].get("CREDITO_APURADO", {}).get("valor") for i in asc["itens"]] == ["9.00", "100.00", None]
    desc = _ordenados(relatorio, "creditos", "apurado", "desc")
    assert [i["estagios"].get("CREDITO_APURADO", {}).get("valor") for i in desc["itens"]] == ["100.00", "9.00", None]
    assert asc["ordenacao"] == {"campo": "apurado", "direcao": "asc"}


@pytest.mark.parametrize(("visao", "campo", "indicador"), [
    ("debitos", "receita", None), ("creditos", "extinto", None), ("saldo", "apurado", None),
    ("creditos", "contribuicao", None), ("creditos", "inexistente", None),
])
def test_05j_campo_de_outra_visao_ou_contribuicao_sem_indicador_e_invalido(visao, campo, indicador):
    with pytest.raises(FiltroInvalido):
        documentos(rel(), visao, Filtros(), indicador, 1, 10, ordenar=campo)


def test_05j_sem_ordenar_mantem_a_ordem_atual_e_desempate_estavel():
    relatorio = rel()
    base = [i["docId"] for i in documentos(relatorio, "conciliacao", Filtros(), None, 1, 100)["itens"]]
    assert base == [d.doc_id for d in relatorio.documentos]
    por_operacao = [i["docId"] for i in documentos(relatorio, "conciliacao", Filtros(), None, 1, 100,
                                                    ordenar="operacao")["itens"]]
    assert por_operacao == base  # empate total preserva a ordem atual
    desc = [i["docId"] for i in documentos(relatorio, "conciliacao", Filtros(), None, 1, 100, ordenar="operacao",
                                           direcao="desc")["itens"]]
    saidas = [d.doc_id for d in relatorio.documentos if d.operacao == "saida"]
    assert desc[:len(saidas)] == saidas


@pytest.mark.parametrize("campo", ["situacao", "nota", "chave", "parceiro", "emissao", "atualizacao", "contribuicao",
                                   "apurado", "apropriado", "a_apropriar", "saldo_credor"])
def test_05j_ordenacao_valida_entre_paginas_em_creditos(campo):
    relatorio = rel()
    indicador = "credito_apurado" if campo == "contribuicao" else None
    for direcao in ("asc", "desc"):
        inteira = documentos(relatorio, "creditos", Filtros(), indicador, 1, 100, ordenar=campo, direcao=direcao)
        paginas = []
        for pagina in range(1, inteira["total"] // 2 + 2):
            paginas += documentos(relatorio, "creditos", Filtros(), indicador, pagina, 2, ordenar=campo,
                                  direcao=direcao)["itens"]
        assert [i["docId"] for i in paginas] == [i["docId"] for i in inteira["itens"]]


def test_05j_rodape_igual_ao_kpi_por_operacao_e_totais_sinteticos():
    relatorio = rel()
    esperado = {("creditos", "entrada", "apurado"): "505.00", ("creditos", "entrada", "apropriado"): "150.00",
                ("creditos", "entrada", "a_apropriar"): "110.00", ("creditos", "entrada", "saldo_credor"): "130.00",
                ("debitos", "saida", "apurado"): "633.00", ("debitos", "saida", "saldo_devedor"): "573.00",
                ("saldo", "saida", "saldo_devedor"): "573.00", ("saldo", "entrada", "saldo_credor"): "130.00",
                ("conciliacao", "entrada", "sap"): "429.90", ("conciliacao", "saida", "sap"): "702.90",
                ("conciliacao", "entrada", "delta"): "-0.10", ("conciliacao", "saida", "delta"): "0.10"}
    for visao in ("creditos", "debitos", "saldo", "conciliacao"):
        kpis = {item["id"]: item for item in resumo(relatorio, visao, Filtros())["indicadores"]}
        data = documentos(relatorio, visao, Filtros(), None, 1, 1)
        assert len({t["operacao"] for t in data["totais"]}) == len(data["totais"])
        for total in data["totais"]:
            for coluna in total["colunas"]:
                ident = COLUNAS_VALOR[visao][coluna["id"]][total["operacao"]]
                assert coluna["valor"] == kpis[ident]["valor"]
                assert coluna["documentos"] == kpis[ident]["documentos"]
                if (visao, total["operacao"], coluna["id"]) in esperado:
                    assert coluna["valor"] == esperado[(visao, total["operacao"], coluna["id"])]


def test_05j_totais_com_indicador_e_nota_de_multiplos_registros():
    k = chave(MATRIZ, 11)
    relatorio = montar(debitos=[fato(k, "DEBITO_APURADO", "10.00"), fato(k, "DEBITO_APURADO", "5.00", origem=20)])
    conc = documentos(relatorio, "conciliacao", Filtros(), None, 1, 10)
    saida = next(t for t in conc["totais"] if t["operacao"] == "saida")
    assert saida["multiplosRegistros"] == 1
    assert next(c for c in saida["colunas"] if c["id"] == "receita")["valor"] == "15.00"
    com = documentos(rel(), "creditos", Filtros(), "credito_apropriado", 1, 2)
    (entrada,) = com["totais"]
    contrib = next(c for c in entrada["colunas"] if c["id"] == "contribuicao")
    assert contrib["valor"] == com["valorComposicao"] == "150.00"


def test_05j_item_traz_emissao_atualizacao_origens_modelos_e_serie():
    k = chave(FORNECEDOR_A, 12)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "10.00")])
    (item,) = documentos(relatorio, "creditos", Filtros(), None, 1, 10)["itens"]
    assert item["emissao"] == "2026-08-10T09:00:00Z" and item["atualizacao"] == "2026-09-05T12:00:00Z"
    assert (item["origens"], item["modelos"], item["serie"]) == ([0], [55], "001")
    assert len(item["chave"]) == 44


# ---- SPEC 05J · F2: filtros novos ----

def fato_em(chave_doc, metric, amount, emissao, **kwargs):
    base = fato(chave_doc, metric, amount, **kwargs)
    return OfficialFact(**{**base.__dict__, "attributes": {"emissao": emissao, "registro": None}})


def test_05j_filtro_origem_modelo_e_serie():
    k0, k20, ksap = chave(FORNECEDOR_A, 21), chave(FORNECEDOR_A, 22), chave(FORNECEDOR_A, 23)
    relatorio = montar(creditos=[fato(k0, "CREDITO_APURADO", "1.00"), fato(k20, "CREDITO_APURADO", "2.00", origem=20)],
                       linhas=[linha_sap("E-23", ksap, "ENTRADA", "3.00", numero="23")])
    r = filtrar(relatorio, "creditos", Filtros(origem=20))
    assert [d.chave for d in r.docs] == [k20] and r.sem_atributo["origem"] == 1
    assert [d.chave for d in filtrar(relatorio, "creditos", Filtros(modelo=55)).docs] == [k0, k20]
    assert filtrar(relatorio, "creditos", Filtros(modelo=65)).docs == ()
    assert len(filtrar(relatorio, "creditos", Filtros(serie="1")).docs) == 3
    assert filtrar(relatorio, "creditos", Filtros(serie="002")).docs == ()
    assert resumo(relatorio, "creditos", Filtros())["opcoes"] == {"origens": [0, 20], "modelos": [55],
                                                                  "series": ["001"]}


def test_05j_filtro_valor_por_coluna_com_ausente_contado():
    relatorio = rel()
    filtros = Filtros(valor_campo="apurado", valor_min=Decimal("100.00"), valor_max=Decimal("150.00"))
    r = filtrar(relatorio, "creditos", filtros)
    assert all(Decimal("100.00") <= valor_coluna_doc for valor_coluna_doc in
               (d.estagios["CREDITO_APURADO"][0] for d in r.docs))
    assert r.sem_atributo["valor"] >= 1  # documento só SAP não tem apurado: excluído e contado
    kpi = valor(relatorio, "creditos", "credito_apurado", filtros)
    lista = documentos(relatorio, "creditos", filtros, "credito_apurado", 1, 100)
    assert kpi["valor"] == lista["valorComposicao"] and kpi["documentos"] == lista["total"]


@pytest.mark.parametrize("filtros", [
    Filtros(valor_campo="apurado", valor_min=Decimal("2.00"), valor_max=Decimal("1.00")),
    Filtros(valor_min=Decimal("1.00")),
    Filtros(valor_campo="apurado"),
    Filtros(valor_campo="receita", valor_min=Decimal("1.00")),
    Filtros(emissao_de=datetime(2026, 8, 2).date(), emissao_ate=datetime(2026, 8, 1).date()),
    Filtros(serie="1234"),
])
def test_05j_filtros_incoerentes_sao_invalidos(filtros):
    with pytest.raises(FiltroInvalido):
        filtrar(rel(), "creditos", filtros)


def test_05j_emissao_no_dia_civil_de_brasilia():
    k = chave(FORNECEDOR_A, 31)
    # 01:30Z de 11/08 ainda é 10/08 em Brasília.
    relatorio = montar(creditos=[fato_em(k, "CREDITO_APURADO", "1.00", "2026-08-11T01:30:00Z")])
    dia10 = datetime(2026, 8, 10).date()
    assert len(filtrar(relatorio, "creditos", Filtros(emissao_de=dia10, emissao_ate=dia10)).docs) == 1
    assert filtrar(relatorio, "creditos", Filtros(emissao_de=datetime(2026, 8, 11).date())).docs == ()
    sem = filtrar(montar(linhas=[linha_sap("E-1", k, "ENTRADA", "1.00")]), "creditos", Filtros(emissao_de=dia10))
    assert sem.docs == () and sem.sem_atributo["emissao"] == 1
    assert resumo(relatorio, "creditos", Filtros(emissao_de=dia10))["recorte"] == "RECORTE_FILTRADO"
