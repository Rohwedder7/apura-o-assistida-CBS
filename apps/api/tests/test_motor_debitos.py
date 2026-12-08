"""Motor puro de débitos (SPEC 04A-1, ADR 011). Somente dados sintéticos; evidência de software, não aprovação fiscal."""
import random
from decimal import Decimal

import pytest
from fixtures_motor import KEYS, entrada, identidade, item
from pydantic import ValidationError

from cbs import reconcile
from cbs.motor_debitos import Status, executar


def por_chave(resultado):
    letra_de = {value: letra for letra, value in KEYS.items()}
    return {letra_de[linha.identidade.chave]: linha for linha in resultado.resultados}


def test_caso_a_e_do_prd_fecha_a_ponte():
    resultado = executar(entrada())
    linhas = por_chave(resultado)

    assert {letra: linha.status for letra, linha in linhas.items()} == {
        "A": Status.CONCILIADO,
        "B": Status.DIVERGENTE,
        "C": Status.SO_SAP,
        "D": Status.SO_RECEITA,
        "E": Status.CONCILIADO,
    }
    assert (linhas["A"].sap, linhas["A"].rfb, linhas["A"].delta) == ("100.00", "100.00", "0.00")
    assert [parte.itemId for parte in linhas["A"].composicao.sap] == ["sap-A-1", "sap-A-2"]
    assert [parte.valor for parte in linhas["A"].composicao.sap] == ["60.00", "40.00"]
    assert (linhas["B"].sap, linhas["B"].rfb, linhas["B"].delta) == ("80.10", "80.00", "0.10")
    assert (linhas["C"].sap, linhas["C"].rfb, linhas["C"].delta) == ("35.00", None, None)
    assert (linhas["D"].sap, linhas["D"].rfb, linhas["D"].delta) == (None, "50.00", None)
    assert linhas["C"].efeitoPonte == "35.00" and linhas["D"].efeitoPonte == "-50.00"

    contagens = resultado.contagens
    assert (contagens.grupos, contagens.pares, contagens.conciliados, contagens.divergentes, contagens.unilaterais) == (
        5, 3, 2, 1, 2,
    )
    ponte = resultado.ponte
    assert (ponte.totalSap, ponte.totalRfb, ponte.diferencaTotais) == ("235.10", "250.00", "-14.90")
    assert (ponte.somaDeltasPares, ponte.somaSoSap, ponte.somaSoReceita) == ("0.10", "35.00", "-50.00")
    assert ponte.ponteCalculada == "-14.90" and ponte.fecha is True
    assert ponte.naoElegiveis == []
    assert len(resultado.hash) == 64


def test_resultados_ordenados_pela_identidade():
    linhas = executar(entrada()).resultados
    assert [linha.identidade.chave for linha in linhas] == sorted(KEYS.values())


def test_mesmo_hash_com_entrada_embaralhada():
    base = executar(entrada())
    for semente in range(5):
        dados = entrada()
        random.Random(semente).shuffle(dados["rfb"])
        random.Random(semente + 100).shuffle(dados["sap"])
        outro = executar(dados)
        assert outro.hash == base.hash
        assert outro.model_dump() == base.model_dump()


def test_tolerancia_injetada_classifica_dentro_da_tolerancia():
    dados = entrada()
    dados["manifesto"]["tolerancia"] = "0.10"
    resultado = executar(dados)
    linha = por_chave(resultado)["B"]
    assert linha.status == Status.DENTRO_DA_TOLERANCIA and linha.delta == "0.10"
    assert resultado.contagens.dentroDaTolerancia == 1 and resultado.contagens.divergentes == 0
    assert resultado.ponte.somaDeltasPares == "0.10" and resultado.ponte.fecha is True


def test_tolerancia_padrao_e_zero():
    dados = entrada()
    del dados["manifesto"]["tolerancia"]
    resultado = executar(dados)
    assert resultado.manifesto.tolerancia == "0.00"
    assert por_chave(resultado)["B"].status == Status.DIVERGENTE
    assert resultado.hash == executar(entrada()).hash


def test_item_repetido_em_a_fica_ambiguo_sem_soma_e_a_ponte_fecha():
    dados = entrada()
    dados["sap"].append(item("A", "sap-A-1", "60.00"))
    resultado = executar(dados)
    linha = por_chave(resultado)["A"]
    assert linha.status == Status.AMBIGUO and linha.motivo == "ITEM_REPETIDO"
    assert (linha.sap, linha.delta, linha.efeitoPonte) == (None, None, None)
    assert linha.rfb == "100.00"
    assert [parte.itemId for parte in linha.composicao.sap] == ["sap-A-1", "sap-A-1", "sap-A-2"]

    ponte = resultado.ponte
    assert (ponte.totalSap, ponte.totalRfb, ponte.diferencaTotais) == ("135.10", "150.00", "-14.90")
    assert ponte.ponteCalculada == "-14.90" and ponte.fecha is True
    assert [bloco.status for bloco in ponte.naoElegiveis] == [Status.AMBIGUO]
    assert ponte.naoElegiveis[0].grupos == 1
    assert resultado.contagens.pares == 2 and resultado.contagens.conciliados == 1


def test_regra_n1_desligada_deixa_varios_itens_ambiguos():
    dados = entrada()
    dados["manifesto"]["agregacao"] = {}
    resultado = executar(dados)
    linha = por_chave(resultado)["A"]
    assert linha.status == Status.AMBIGUO and linha.motivo == "MULTIPLOS_ITENS_SEM_REGRA_N1"
    assert (linha.sap, linha.delta) == (None, None)
    assert resultado.ponte.fecha is True and resultado.ponte.diferencaTotais == "-14.90"


def test_regra_n1_ausente_e_o_padrao():
    dados = entrada()
    del dados["manifesto"]["agregacao"]
    resultado = executar(dados)
    assert resultado.manifesto.agregacao == {}
    assert por_chave(resultado)["A"].status == Status.AMBIGUO


def test_regra_n1_nao_soma_varios_fatos_rfb():
    dados = entrada()
    dados["rfb"].append(item("E", "rfb-E-2", "1.00"))
    linha = por_chave(executar(dados))["E"]
    assert linha.status == Status.AMBIGUO and linha.motivo == "MULTIPLOS_FATOS_RFB"
    assert linha.rfb is None and linha.sap == "20.00"


def test_sem_cobertura_em_c_e_d_fica_pendente_fora_da_ponte():
    dados = entrada()
    for lado in ("rfb", "sap"):
        dados["cobertura"][lado]["grupos"] = [
            {"identidade": identidade("C"), "comprovada": False},
            {"identidade": identidade("D"), "comprovada": False},
        ]
    resultado = executar(dados)
    linhas = por_chave(resultado)
    assert linhas["C"].status == Status.COBERTURA_PENDENTE and linhas["C"].ladoObservado == "SAP"
    assert linhas["D"].status == Status.COBERTURA_PENDENTE and linhas["D"].ladoObservado == "RFB"
    assert all(linhas[letra].delta is None and linhas[letra].efeitoPonte is None for letra in "CD")
    assert linhas["A"].status == Status.CONCILIADO and linhas["B"].status == Status.DIVERGENTE

    ponte = resultado.ponte
    assert (ponte.totalSap, ponte.totalRfb, ponte.diferencaTotais) == ("200.10", "200.00", "0.10")
    assert (ponte.somaSoSap, ponte.somaSoReceita, ponte.fecha) == ("0.00", "0.00", True)
    assert [bloco.status for bloco in ponte.naoElegiveis] == [Status.COBERTURA_PENDENTE]
    assert (ponte.naoElegiveis[0].somaItensSap, ponte.naoElegiveis[0].somaItensRfb) == ("35.00", "50.00")


def test_cobertura_de_um_so_lado_nao_prova_unilateral():
    dados = entrada()
    dados["cobertura"]["rfb"]["comprovada"] = False
    linhas = por_chave(executar(dados))
    assert linhas["C"].status == Status.COBERTURA_PENDENTE
    assert linhas["D"].status == Status.COBERTURA_PENDENTE
    assert linhas["B"].status == Status.DIVERGENTE


def test_cobertura_grupo_comprovado_sobrepoe_padrao_do_lado():
    dados = entrada()
    for lado in ("rfb", "sap"):
        dados["cobertura"][lado] = {"comprovada": False, "grupos": [{"identidade": identidade("C"), "comprovada": True}]}
    linhas = por_chave(executar(dados))
    assert linhas["C"].status == Status.SO_SAP
    assert linhas["D"].status == Status.COBERTURA_PENDENTE


def test_cobertura_repetida_para_o_mesmo_grupo_e_rejeitada():
    dados = entrada()
    dados["cobertura"]["sap"]["grupos"] = [
        {"identidade": identidade("C"), "comprovada": True},
        {"identidade": identidade("C"), "comprovada": False},
    ]
    with pytest.raises(ValidationError):
        executar(dados)


def test_metrica_diferente_de_debito_apurado_nao_e_comparavel():
    dados = entrada()
    dados["sap"].append(item("E", "sap-E-cred", "5.00", metrica="CREDITO_APURADO"))
    dados["rfb"].append(item("E", "rfb-E-cred", "5.00", metrica="CREDITO_APURADO"))
    resultado = executar(dados)
    credito = [linha for linha in resultado.resultados if linha.identidade.metrica == "CREDITO_APURADO"]
    assert len(credito) == 1
    assert credito[0].status == Status.NAO_COMPARAVEL and credito[0].motivo == "METRICA_SEM_EQUIVALENCIA"
    assert (credito[0].sap, credito[0].rfb, credito[0].delta) == ("5.00", "5.00", None)
    assert resultado.ponte.totalSap == "235.10" and resultado.ponte.fecha is True
    assert [bloco.status for bloco in resultado.ponte.naoElegiveis] == [Status.NAO_COMPARAVEL]


def test_natureza_fora_de_debito_nao_e_comparavel():
    dados = entrada()
    outro = item("E", "sap-E-x", "5.00")
    outro["natureza"] = "CREDITO"
    dados["sap"].append(outro)
    linhas = [linha for linha in executar(dados).resultados if linha.identidade.natureza == "CREDITO"]
    assert linhas[0].status == Status.NAO_COMPARAVEL and linhas[0].motivo == "NATUREZA_SEM_EQUIVALENCIA"


@pytest.mark.parametrize("valor", ["10.001", 10.0, 10, "NaN", "Infinity", "1,00", "", Decimal("NaN"), Decimal("1.005")])
def test_valor_invalido_e_rejeitado(valor):
    dados = entrada()
    dados["sap"][0]["valor"] = valor
    with pytest.raises(ValidationError):
        executar(dados)


@pytest.mark.parametrize("campo", ["tolerancia"])
def test_tolerancia_invalida_e_rejeitada(campo):
    for valor in ["-0.01", "0.001", 0.1]:
        dados = entrada()
        dados["manifesto"][campo] = valor
        with pytest.raises(ValidationError):
            executar(dados)


@pytest.mark.parametrize("corte", ["2027-02-10T12:00:00", "2027-02-10", 1_800_000_000])
def test_corte_sem_timezone_e_rejeitado(corte):
    dados = entrada()
    dados["manifesto"]["corte"] = corte
    with pytest.raises(ValidationError):
        executar(dados)


def test_corte_com_outro_fuso_normaliza_para_utc():
    dados = entrada()
    dados["manifesto"]["corte"] = "2027-02-10T09:00:00-03:00"
    resultado = executar(dados)
    assert resultado.manifesto.corte == "2027-02-10T12:00:00Z"
    assert resultado.hash == executar(entrada()).hash


@pytest.mark.parametrize(
    ("campo", "valor"),
    [("chave", "123"), ("chave", 3527010012345600010055001), ("itemId", ""), ("pa", "2027-13"), ("natureza", "DEB")],
)
def test_identidade_invalida_e_rejeitada(campo, valor):
    dados = entrada()
    dados["rfb"][0][campo] = valor
    with pytest.raises(ValidationError):
        executar(dados)


def test_item_fora_do_pa_do_escopo_e_rejeitado():
    dados = entrada()
    dados["sap"][0]["pa"] = "2027-02"
    with pytest.raises(ValidationError, match="fora do PA"):
        executar(dados)


def test_mesmo_item_id_em_identidades_diferentes_e_rejeitado():
    dados = entrada()
    dados["sap"][2]["itemId"] = "sap-A-1"
    with pytest.raises(ValidationError, match="mais de uma identidade"):
        executar(dados)


def test_campo_extra_e_rejeitado():
    dados = entrada()
    dados["manifesto"]["runId"] = "run-1"
    with pytest.raises(ValidationError):
        executar(dados)


@pytest.mark.parametrize(
    "mudanca",
    [
        lambda d: d["sap"][2].update(valor="80.11"),
        lambda d: d["sap"][2].update(itemId="sap-B-9"),
        lambda d: d["manifesto"].update(regraVersao="debito-normal-v2"),
        lambda d: d["manifesto"].update(layout="sap-sint-2"),
        lambda d: d["manifesto"].update(corte="2027-02-10T12:00:01Z"),
        lambda d: d["manifesto"].update(tolerancia="0.01"),
        lambda d: d["manifesto"].update(agregacao={}),
    ],
)
def test_mudar_item_ou_manifesto_muda_o_hash(mudanca):
    dados = entrada()
    mudanca(dados)
    assert executar(dados).hash != executar(entrada()).hash


def test_decimal_equivalente_normaliza_valor_e_hash():
    dados = entrada()
    dados["rfb"][0]["valor"] = Decimal("1E+2")
    resultado = executar(dados)
    assert por_chave(resultado)["A"].rfb == "100.00"
    assert resultado.hash == executar(entrada()).hash

    texto = entrada()
    texto["rfb"][0]["valor"] = "100"
    assert executar(texto).hash == executar(entrada()).hash


def test_zero_conhecido_nao_vira_ausencia():
    dados = entrada()
    dados["sap"].append(item("D", "sap-D-1", "0.00"))
    linha = por_chave(executar(dados))["D"]
    assert linha.status == Status.DIVERGENTE
    assert (linha.sap, linha.rfb, linha.delta) == ("0.00", "50.00", "-50.00")


def test_saida_sem_run_id_nem_instante_de_execucao():
    dump = executar(entrada()).model_dump()
    assert set(dump) == {"manifesto", "resultados", "contagens", "ponte", "hash"}
    assert "runId" not in str(dump)


def test_reconcile_legado_continua_rejeitando_chave_repetida():
    with pytest.raises(ValueError, match="Chave repetida"):
        reconcile.reconcile([("k", Decimal("1.00")), ("k", Decimal("2.00"))], [], complete=True)
