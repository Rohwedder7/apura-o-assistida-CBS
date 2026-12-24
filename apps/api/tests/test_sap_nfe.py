"""SPEC 03C F3 · leitura do layout sap-nfe-1 (uma linha por nota). Somente dados sintéticos gerados do modelo."""
import re
from datetime import datetime

import pytest
from sap_fixtures import BASE, CODIGO, chave_nfe, modelo_preenchido, nota

from cbs.coverage import SAP_LAYOUT_METRICS
from cbs.sap_import import BLOCKING, ISSUE_MESSAGES, Limits
from cbs.sap_modelo import EXEMPLOS, NOMES_COLUNAS
from cbs.sap_nfe import LAYOUT_NFE, METRICA_ENTRADA, METRICA_SAIDA, NfeOptions, mensagem, opcoes_nfe, parse_nfe

OPCOES = NfeOptions.model_validate(opcoes_nfe(CODIGO))
FILIAL_2 = BASE + "000200"


def ler(linhas, **kwargs):
    return parse_nfe(modelo_preenchido(linhas, **kwargs), OPCOES, BASE)


def problemas(resultado):
    return [(i.code, i.line, i.column, i.field) for i in resultado.issues]


def test_arquivo_com_varias_filiais_saida_e_entrada_fica_apto_e_separa_as_metricas():
    transferencia = chave_nfe("77")
    resultado = ler([
        nota("123", total="1.234,56", cbs="11,10"),
        nota("124", chave=chave_nfe("124", FILIAL_2), periodo="11/2026", cbs="0,00"),
        nota("77", chave=transferencia),
        nota("77", "Entrada", chave=transferencia),        # mesma chave na outra operação: transferência
        nota("000000900", "Entrada", chave=chave_nfe("900", "00654321000199"), cfop="1202"),
    ])
    assert resultado.issues == []
    assert {linha.status for linha in resultado.rows} == {"APTA"}
    primeira = resultado.rows[0]
    assert (primeira.sheet, primeira.line, primeira.cnpjBase, primeira.pa) == ("NFe", 2, BASE, "2026-12")
    assert (primeira.empresaCodigo, primeira.operacao, primeira.cfop, primeira.numeroNf, primeira.valorTotal,
            primeira.amount) == (CODIGO, "SAIDA", "5102", "123", "1234.56", "11.10")
    assert primeira.original == {
        "empresa": CODIGO, "competencia": "12/2026", "numero_nf": "123", "chave_documento": chave_nfe("123"),
        "operacao": "Saída", "cfop": "5102", "valor_total": "1.234,56", "valor": "11,10"}
    assert [linha.metric for linha in resultado.rows] == [METRICA_SAIDA] * 3 + [METRICA_ENTRADA] * 2
    assert (METRICA_SAIDA, METRICA_ENTRADA) == ("DEBITO_APURADO", "CBS_ENTRADA_INFORMADA")
    assert resultado.rows[1].pa == "2026-11" and resultado.rows[4].numeroNf == "900"


def test_exemplos_do_proprio_modelo_sao_aceitos():
    resultado = ler([list(exemplo) for exemplo in EXEMPLOS])
    assert resultado.issues == [] and len(resultado.rows) == 3


def test_entrada_nunca_entra_na_cobertura_de_debito():
    assert SAP_LAYOUT_METRICS[LAYOUT_NFE] == {"DEBITO_APURADO"}


# Uma falha por regra: campo trocado na nota da linha 2 -> (código, coluna, campo).
REGRAS = [
    ({"empresa": 1}, "EMPRESA_NUMERICA", "A", "empresa"),
    ({"empresa": "001"}, "EMPRESA_INVALIDA", "A", "empresa"),
    ({"empresa": "0002"}, "EMPRESA_DESCONHECIDA", "A", "empresa"),
    ({"periodo": datetime(2026, 12, 1)}, "PERIODO_TIPO_DATA", "B", "competencia"),
    ({"periodo": "2026-12"}, "PERIODO_INVALIDO", "B", "competencia"),
    ({"periodo": "13/2026"}, "PERIODO_INVALIDO", "B", "competencia"),
    ({"periodo": 122026}, "PERIODO_INVALIDO", "B", "competencia"),
    ({"numero": "1234567890"}, "NUMERO_NF_INVALIDO", "C", "numero_nf"),
    ({"numero": "12A"}, "NUMERO_NF_INVALIDO", "C", "numero_nf"),
    ({"numero": "124", "chave": chave_nfe("123")}, "NUMERO_NF_DIVERGENTE", "C", "numero_nf"),
    ({"chave": int(chave_nfe("123"))}, "CHAVE_NUMERICA", "D", "chave_documento"),
    ({"chave": "123"}, "CHAVE_INVALIDA", "D", "chave_documento"),
    ({"chave": chave_nfe("123", modelo="65")}, "CHAVE_MODELO_INVALIDO", "D", "chave_documento"),
    ({"operacao": "Venda"}, "OPERACAO_INVALIDA", "E", "operacao"),
    ({"cfop": "510"}, "CFOP_INVALIDO", "F", "cfop"),
    ({"cfop": "4102"}, "CFOP_INVALIDO", "F", "cfop"),
    ({"cfop": "1102"}, "CFOP_DIVERGE_OPERACAO", "F", "cfop"),
    ({"total": "-1,00"}, "VALOR_NEGATIVO", "G", "valor_total"),
    ({"total": "10,005"}, "SOBREPRECISAO", "G", "valor_total"),
    ({"cbs": "-9,00"}, "VALOR_NEGATIVO", "H", "valor"),
    ({"cbs": "9.00"}, "VALOR_INVALIDO", "H", "valor"),
    ({"cbs": "=1+1"}, "FORMULA_EM_CAMPO_MAPEADO", "H", "valor"),
    ({"cbs": None}, "CAMPO_OBRIGATORIO", "H", "valor"),
    ({"cbs": True}, "TIPO_INVALIDO", "H", "valor"),
]


@pytest.mark.parametrize(("campos", "codigo", "coluna", "campo"), REGRAS)
def test_cada_regra_bloqueia_com_aba_linha_e_coluna(campos, codigo, coluna, campo):
    resultado = ler([nota("123", **campos), nota("500")])
    assert problemas(resultado) == [(codigo, 2, coluna, campo)]
    problema = resultado.issues[0]
    assert (problema.sheet, problema.severity) == ("NFe", BLOCKING)
    assert [linha.status for linha in resultado.rows] == ["REJEITADA", "APTA"]


def test_cfop_de_saida_em_nota_de_entrada_tambem_diverge():
    assert problemas(ler([nota("1", "Entrada", cfop="5102")])) == [("CFOP_DIVERGE_OPERACAO", 2, "F", "cfop")]


def test_operacao_invalida_nao_e_tratada_como_debito():
    linha = ler([nota("123", operacao="Venda", cfop="5102")]).rows[0]
    assert linha.operacao is None and linha.metric not in (METRICA_SAIDA, METRICA_ENTRADA)


def test_mesma_chave_na_mesma_operacao_bloqueia_a_repeticao():
    resultado = ler([nota("123"), nota("124"), nota("123", cbs="1,00")])
    assert problemas(resultado) == [("CHAVE_REPETIDA", 4, "D", "chave_documento")]
    assert [linha.status for linha in resultado.rows] == ["APTA", "APTA", "REJEITADA"]


def test_grafia_da_operacao_e_numeros_inteiros_sem_perda_sao_aceitos():
    """Inteiro em Número NFe, CFOP e valores não perde dígito; caixa e acento de Saída não mudam o sentido."""
    resultado = ler([nota("123", numero=123, chave=chave_nfe("123"), operacao="SAIDA", cfop=5102, total=1000, cbs=9.5)])
    assert resultado.issues == []
    linha = resultado.rows[0]
    assert (linha.numeroNf, linha.operacao, linha.cfop, linha.valorTotal, linha.amount) == (
        "123", "SAIDA", "5102", "1000.00", "9.50")


@pytest.mark.parametrize(("cabecalho", "esperado"), [
    ([*NOMES_COLUNAS, "Observação"], [("COLUNA_EXTRA", 1, "I", None)]),
    (NOMES_COLUNAS[:-1], [("COLUNA_AUSENTE", 1, "H", "valor")]),
    ([*NOMES_COLUNAS[:5], "Código Fiscal", *NOMES_COLUNAS[6:]],
     [("COLUNA_AUSENTE", 1, "F", "cfop"), ("COLUNA_EXTRA", 1, "F", None)]),
    ([*NOMES_COLUNAS[:6], NOMES_COLUNAS[7], NOMES_COLUNAS[6]],
     [("COLUNA_FORA_DE_ORDEM", 1, "H", "valor_total"), ("COLUNA_FORA_DE_ORDEM", 1, "G", "valor")]),
    ([*NOMES_COLUNAS, "Empresa"], [("COLUNA_EXTRA", 1, "I", None)]),
])
def test_cabecalho_diferente_do_modelo_bloqueia_o_arquivo_inteiro(cabecalho, esperado):
    resultado = ler([nota("123")], cabecalho=cabecalho)
    assert problemas(resultado) == esperado
    assert resultado.rows == []


def test_conteudo_fora_das_oito_colunas_bloqueia_a_linha():
    resultado = ler([[*nota("123"), "sobra"]])
    assert problemas(resultado) == [("COLUNA_EXTRA", 2, "I", None)]
    assert resultado.rows[0].status == "REJEITADA"


def test_aba_renomeada_e_arquivo_sem_notas_bloqueiam():
    assert problemas(ler([nota("123")], aba="Plan1")) == [("ABA_NAO_ENCONTRADA", None, None, None)]
    vazio = ler([])
    assert problemas(vazio) == [("SEM_LINHAS_DE_DADOS", None, None, None)] and vazio.rows == []


def test_limites_de_linhas_e_de_erros_valem_para_o_layout():
    dados = modelo_preenchido([nota(str(n), empresa="0002") for n in range(1, 6)])
    assert [i.code for i in parse_nfe(dados, OPCOES, BASE, Limits(data_rows=3)).issues] == ["LIMITE_LINHAS_EXCEDIDO"]
    codigos = [i.code for i in parse_nfe(dados, OPCOES, BASE, Limits(issues=2)).issues]
    assert codigos == ["EMPRESA_DESCONHECIDA", "EMPRESA_DESCONHECIDA", "ERROS_TRUNCADOS"]


def test_leitura_e_deterministica():
    dados = modelo_preenchido([nota("1"), nota("2", cbs="x")])
    assert parse_nfe(dados, OPCOES, BASE).staging_sha256() == parse_nfe(dados, OPCOES, BASE).staging_sha256()


def test_mensagens_dizem_como_corrigir_e_nao_citam_empresa_nem_valor():
    for codigo in {regra[1] for regra in REGRAS} | {"CHAVE_REPETIDA", "COLUNA_AUSENTE", "COLUNA_EXTRA",
                                                    "COLUNA_FORA_DE_ORDEM", "ABA_NAO_ENCONTRADA", "SEM_LINHAS_DE_DADOS"}:
        texto = mensagem(codigo, LAYOUT_NFE)
        assert len(texto) > 30 and "mapead" not in texto and "layout" not in texto, codigo
    # Código inexistente e código de outra raiz têm a mesma resposta: o texto não diz que ele existe noutra empresa.
    assert not re.search(r"outra empresa|pertence", mensagem("EMPRESA_DESCONHECIDA", LAYOUT_NFE))
    assert mensagem("COMPETENCIA_INVALIDA", "sap-sint-1") == ISSUE_MESSAGES["COMPETENCIA_INVALIDA"]
