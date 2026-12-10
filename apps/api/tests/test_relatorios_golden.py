"""SPEC 05I · E1: caracterização congelada da 05H (totais por indicador e situação por documento).

O golden foi gerado da API 05H antes de qualquer mudança da 05I, com rótulos de escopo independentes do PA
(A1/A2 = 00123456 nos dois PAs do cenário, B1 = 00999999). Somente dados sintéticos.
"""
import json
from pathlib import Path

import pytest
from relatorios_cenario import ESCOPOS, relatorio_cenario

from cbs.relatorios import VISOES, Filtros, resumo

GOLDEN = json.loads((Path(__file__).parent / "golden_relatorios_05h.json").read_text(encoding="utf-8"))


def _foto(relatorio):
    indicadores = {}
    for visao in VISOES:
        for item in resumo(relatorio, visao, Filtros())["indicadores"]:
            indicadores[f"{visao}.{item['id']}"] = [item["valor"], item["documentos"]]
    documentos = {f"{d.operacao}|{d.chave}": [d.apuracao.status, d.apuracao.motivo,
                                              None if d.apropriacao is None else d.apropriacao.status]
                  for d in relatorio.documentos}
    return {"indicadores": indicadores, "documentos": documentos}


def test_golden_registra_o_aceite_central():
    assert GOLDEN["A1"]["indicadores"]["creditos.credito_apurado"] == ["505.00", 6]


@pytest.mark.parametrize("rotulo", sorted(ESCOPOS))
def test_cenario_com_cobertura_declarada_reproduz_o_golden(rotulo):
    base, pa = ESCOPOS[rotulo]
    assert _foto(relatorio_cenario(base, pa)) == GOLDEN[rotulo]


# ---- SPEC 05I: o mesmo cenário lido do banco (cobertura persistida INDETERMINADA -> INCOMPLETA) ----

def _relatorio_do_banco(base, pa):
    import asyncio

    from relatorios_cenario import BancoFake

    from cbs.relatorios_fontes import (
        CacheReceita,
        CenarioSintetico,
        FonteReceitaBanco,
        FonteSapSintetica,
        montar_relatorio,
    )

    receita = asyncio.run(FonteReceitaBanco(BancoFake(), cache=CacheReceita()).carregar(base, pa))
    periodo = CenarioSintetico.carregar().periodo(base, pa)
    return montar_relatorio(base, pa, receita, FonteSapSintetica().carregar(base, pa), periodo.corte)


def _diferencas(rotulo):
    base, pa = ESCOPOS[rotulo]
    atual, antes = _foto(_relatorio_do_banco(base, pa)), GOLDEN[rotulo]
    indicadores = {k: (antes["indicadores"].get(k), v) for k, v in atual["indicadores"].items()
                   if antes["indicadores"].get(k) != v}
    documentos = {k: (antes["documentos"].get(k), v) for k, v in atual["documentos"].items()
                  if antes["documentos"].get(k) != v}
    return indicadores, documentos, set(antes["documentos"]) ^ set(atual["documentos"])


def test_banco_mantem_totais_e_documentos():
    for rotulo in sorted(ESCOPOS):
        indicadores, _documentos, faltando = _diferencas(rotulo)
        assert not faltando, f"{rotulo}: mesmos documentos"
        assert indicadores == {}, f"{rotulo}: totais iguais aos da 05H (505,00 apurado etc.)"


def test_diferencas_enumeradas_contra_o_golden():
    """Única diferença aceita (SPEC 05I): a Receita do banco nunca é COMPLETA (ingestão INDETERMINADA/SEM_BASELINE),
    então nota de um lado só vira cobertura_pendente e o motivo passa a citar a Receita."""
    enumeradas = {rotulo: sorted(
        (k.split("|")[0], int(k.split("|")[1][25:34]), antes[0], depois[0], antes[1], depois[1], antes[2], depois[2])
        for k, (antes, depois) in _diferencas(rotulo)[1].items()) for rotulo in sorted(ESCOPOS)}
    assert enumeradas == ESPERADO_05I


R = "COBERTURA_RECEITA_INCOMPLETA"
ESPERADO_05I = {
    "A1": [
        ("entrada", 105, "so_receita", "cobertura_pendente", None, R, "apropriacao_nao_informada",
         "apropriacao_nao_informada"),
        ("entrada", 106, "so_sap", "cobertura_pendente", None, R, "so_sap", "cobertura_pendente"),
        ("saida", 203, "so_receita", "cobertura_pendente", None, R, None, None),
        ("saida", 204, "so_sap", "cobertura_pendente", None, R, None, None),
    ],
    "A2": [],
    "B1": [("saida", 401, "cobertura_pendente", "cobertura_pendente", "COBERTURA_SAP_INCOMPLETA", R, None, None)],
}
