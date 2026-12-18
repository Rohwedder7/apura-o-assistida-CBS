"""SPEC 04E · S0: dicionário de métricas fiscais (`cbs.relatorios_metricas`).

O dicionário é a única fonte de id, nome, significado, campo oficial, fórmula, granularidade, período, limitação, teste
e aprovação fiscal de cada indicador; `ROTULOS` e `INDICADORES` derivam dele sem mudar nenhum número ou rótulo.
Somente dados sintéticos; nada de rede.
"""
import dataclasses
from pathlib import Path

import pytest

from cbs import relatorios
from cbs.relatorios_metricas import (
    CAMPOS_OBRIGATORIOS,
    METRICAS,
    TERMOS_SEM_CAMPO,
    Metrica,
    ancestrais,
    metrica,
    somaveis,
)
from cbs.rfb_oficial import DOCUMENT_METRICS, HISTORICO_COLUNA

API = Path(__file__).resolve().parents[1]

CREDITOS = ("credito_apurado", "credito_excedente", "credito_apropriado", "credito_a_apropriar", "credito_suspenso",
            "credito_inapropriavel", "credito_prescrito", "credito_utilizado", "credito_inutilizavel",
            "credito_restabelecido", "credito_saldo", "credito_pedido_ressarcimento")
DEBITOS = ("debito_apurado", "debito_extinto", "debito_suspenso", "debito_saldo", "debito_excedente",
           "debito_inexigivel", "debito_pgto_antecipado")
CONCILIACAO = ("entrada_sap_cbs", "saida_sap_cbs", "entrada_delta", "saida_delta", "apropriacao_sap",
               "apropriacao_delta")
# SPEC 04E · S4/S5: implementadas em `cbs.relatorios_saldo`, mas fora de INDICADORES (nunca somadas com as parcelas).
LIQUIDAS = ("saldo_liquido", "posicao_competencia")


def test_dicionario_tem_todas_as_metricas_do_plano_e_nenhuma_a_mais():
    assert set(METRICAS) == {*CREDITOS, *DEBITOS, *CONCILIACAO, *LIQUIDAS}
    assert all(METRICAS[ident].situacao == "IMPLEMENTADA" for ident in (*CREDITOS, *DEBITOS, *CONCILIACAO, *LIQUIDAS))
    assert all(METRICAS[ident].operacao == "ambas" for ident in LIQUIDAS)


@pytest.mark.parametrize("ident", sorted(METRICAS))
def test_completude_cada_metrica_tem_todos_os_campos_preenchidos(ident):
    item = METRICAS[ident]
    assert item.id == ident
    for nome in CAMPOS_OBRIGATORIOS:
        valor = getattr(item, nome)
        assert valor is not None and valor != "", f"{ident}.{nome} vazio"
    assert item.aprovacao_fiscal == "NAO_APROVADA"
    assert isinstance(item.filhos, tuple)
    arquivo = item.teste.split("::")[0]
    assert (API / arquivo).is_file(), f"{ident}: teste declarado inexistente ({arquivo})"


def test_campos_obrigatorios_cobrem_o_plano_e_existem_na_classe():
    plano = {"id", "nome", "significado", "campo_oficial", "formula", "granularidade", "periodo", "limitacao", "teste",
             "aprovacao_fiscal", "filhos"}
    assert plano <= set(CAMPOS_OBRIGATORIOS) | {"filhos"}
    assert plano <= {campo.name for campo in dataclasses.fields(Metrica)}


def test_metrica_sem_campo_obrigatorio_e_recusada_na_construcao():
    base = METRICAS["debito_apurado"]
    for nome in CAMPOS_OBRIGATORIOS:
        with pytest.raises(ValueError):
            dataclasses.replace(base, **{nome: ""})
    with pytest.raises(ValueError):
        dataclasses.replace(base, aprovacao_fiscal="APROVADA")
    with pytest.raises(ValueError):
        dataclasses.replace(base, filhos=("debito_apurado",))  # filho de si mesma


def test_dicionario_e_imutavel():
    with pytest.raises(TypeError):
        METRICAS["debito_apurado"] = METRICAS["debito_saldo"]  # type: ignore[index]
    with pytest.raises(dataclasses.FrozenInstanceError):
        METRICAS["debito_apurado"].nome = "outro"  # type: ignore[misc]


def test_campo_oficial_e_coluna_tipada_batem_com_o_parser_da_receita():
    for feed, regras in DOCUMENT_METRICS.items():
        for caminho, metrica_eav, _obrigatoria in regras:
            item = next(m for m in METRICAS.values() if m.metrica_eav == metrica_eav)
            assert item.campo_oficial == ".".join(caminho), item.id
            assert item.coluna_tipada == HISTORICO_COLUNA[metrica_eav], item.id
            assert item.operacao == ("saida" if feed == "DEBITOS" else "entrada")
            assert item.fonte == "RECEITA"


def test_apropriado_disponivel_a_apropriar_e_liberado_sao_distintos():
    apropriado, disponivel, a_apropriar = (METRICAS[i] for i in ("credito_apropriado", "credito_saldo",
                                                                  "credito_a_apropriar"))
    assert len({apropriado.campo_oficial, disponivel.campo_oficial, a_apropriar.campo_oficial}) == 3
    assert len({apropriado.nome, disponivel.nome, a_apropriar.nome}) == 3
    assert "disponível" in disponivel.nome.lower() and "disponível" not in apropriado.nome.lower()
    # "liberado" não existe no retorno oficial: nenhuma métrica usa o termo, e o dicionário diz por quê.
    assert "liberado" in TERMOS_SEM_CAMPO
    assert all("liberad" not in (m.id + m.nome).lower() for m in METRICAS.values())


def test_pai_e_filho_nunca_somados():
    liquido = METRICAS["saldo_liquido"]
    assert liquido.filhos == ("debito_saldo", "credito_saldo")
    assert "saldo_liquido" in ancestrais("debito_saldo") and "posicao_competencia" in ancestrais("debito_saldo")
    assert not somaveis(("saldo_liquido", "debito_saldo"))
    assert not somaveis(("posicao_competencia", "credito_saldo"))
    assert not somaveis(("debito_saldo", "credito_saldo")), "entrada nunca somada com saída"
    assert somaveis(("debito_saldo",))
    # Toda coluna do rodapé dos relatórios soma UM indicador por operação, e nunca um pai com um filho.
    for visao, colunas in relatorios.COLUNAS_VALOR.items():
        for coluna, por_operacao in colunas.items():
            for ident in por_operacao.values():
                assert somaveis((ident,)), (visao, coluna)
    for ident, item in METRICAS.items():
        for filho in item.filhos:
            assert filho in METRICAS and ident not in ancestrais(ident), ident


def test_sem_ciclo_na_hierarquia():
    for ident in METRICAS:
        assert ident not in ancestrais(ident)


def test_rotulos_e_indicadores_derivam_do_dicionario_sem_mudar_nada():
    for metrica_eav, (ident, rotulo, grupo, campo) in relatorios.ROTULOS.items():
        item = metrica(ident)
        assert (item.metrica_eav, item.nome, item.grupo, item.campo_oficial) == (metrica_eav, rotulo, grupo, campo)
    for ident, indicador in relatorios.INDICADORES.items():
        item = metrica(ident)
        assert (indicador.rotulo, indicador.grupo, indicador.operacao, indicador.fonte, indicador.campo,
                indicador.formula, indicador.visoes) == (item.nome, item.grupo, item.operacao, item.fonte,
                                                         item.campo_oficial, item.formula, item.visoes)
    implementadas = {i for i, m in METRICAS.items() if m.situacao == "IMPLEMENTADA" and m.operacao != "ambas"}
    assert set(relatorios.INDICADORES) == implementadas
    assert not set(LIQUIDAS) & set(relatorios.INDICADORES), "o líquido nunca entra como indicador somável"


def test_ids_rotulos_e_formulas_publicados_nao_mudaram():
    """Fixa o que a API publica hoje (05H/05J): a S0 não pode mudar rótulo, campo, fórmula nem ordem."""
    assert relatorios.ORDEM_VISAO["creditos"] == CREDITOS
    assert relatorios.ORDEM_VISAO["debitos"] == DEBITOS
    assert relatorios.ORDEM_VISAO["saldo"] == ("debito_saldo", "credito_saldo")
    assert relatorios.INDICADORES["credito_saldo"].rotulo == "Saldo disponível para utilização (saldo credor)"
    assert relatorios.INDICADORES["credito_saldo"].campo == "cbs.apropriacao.utilizacao.naoUtilizado.saldoCredor"
    assert relatorios.INDICADORES["debito_saldo"].formula == relatorios.SOMA_CAMPO
    assert relatorios.INDICADORES["entrada_delta"].campo == "valorCbs − cbs.apurado"
    assert relatorios.INDICADORES["apropriacao_sap"].visoes == ("conciliacao",)
    assert relatorios.INDICADORES["credito_apurado"].visoes == ("creditos", "conciliacao")
    assert relatorios.ORDEM_CREDITOS[0] == "CREDITO_APURADO" and relatorios.ORDEM_DEBITOS[3] == "DEBITO_SALDO"


def test_saldo_liquido_registra_a_decisao_do_fiscal_como_revisavel():
    item = METRICAS["saldo_liquido"]
    texto = f"{item.formula} {item.significado} {item.limitacao}"
    assert "saldoDevedor" in item.formula and "naoUtilizado.saldoCredor" in item.formula
    assert "pedidoRessarcimento" in texto and "indisponivel" in texto and "revisável" in texto
    assert item.sinal == "POSITIVO_A_PAGAR"
    assert all(METRICAS[i].sinal == "NAO_SE_APLICA" for i in (*CREDITOS, *DEBITOS))
