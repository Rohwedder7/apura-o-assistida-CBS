"""SPEC 05J · F3: exportação CSV/XLSX (módulo puro). Somente dados sintéticos."""
import csv
import io
from datetime import UTC, datetime
from decimal import Decimal

import openpyxl
import pytest
from test_relatorios_dominio import FORNECEDOR_A, chave, fato, linha_sap, montar, rel

from cbs.relatorios import Filtros
from cbs.relatorios_exportacao import Dinheiro, exportar, neutralizar, texto_celula

AGORA = datetime(2026, 12, 17, 12, tzinfo=UTC)


@pytest.mark.parametrize("texto", ["=1+1", "+1", "-1", "@SOMA(A1)", "\t=1", "\r=1", "  =1", " \t+x", "＝A1",
                                   "＋1", "－1", "＠1", "−1"])
def test_texto_perigoso_recebe_apostrofo(texto):
    assert neutralizar(texto) == "'" + texto


@pytest.mark.parametrize("texto", ["Conciliado", "101", "35270199900002000100550010000001011700000100", "a=b"])
def test_texto_comum_nao_muda(texto):
    assert neutralizar(texto) == texto


def test_dinheiro_segue_caminho_proprio_com_virgula_e_sinal():
    assert texto_celula(Dinheiro(Decimal("-2.00"))) == "-2,00"
    assert texto_celula(Dinheiro(Decimal("-0.00"))) == "0,00"
    assert texto_celula(Dinheiro(Decimal("1234.5"))) == "1234,50"
    assert texto_celula(None) == "Não informado"


def _ler_csv(conteudo: bytes):
    return list(csv.reader(io.StringIO(conteudo.decode("utf-8-sig"), newline=""), delimiter=";"))


def test_injecao_na_chave_e_neutralizada_em_csv_e_xlsx():
    maliciosa = "=HYPERLINK(\"x\")"
    relatorio = montar(creditos=[fato(maliciosa, "CREDITO_APURADO", "10.00")])
    conteudo, n = exportar(relatorio, "creditos", Filtros(), None, None, "asc", "csv", AGORA)
    linhas = _ler_csv(conteudo)
    assert n == 1 and linhas[1][linhas[0].index("Chave de acesso")] == "'" + maliciosa
    conteudo, _ = exportar(relatorio, "creditos", Filtros(), None, None, "asc", "xlsx", AGORA)
    folha = openpyxl.load_workbook(io.BytesIO(conteudo))["Documentos"]
    valores = [c for row in folha.iter_rows() for c in row]
    assert all(c.data_type == "s" for c in valores)
    assert "'" + maliciosa in [c.value for c in valores]


def test_csv_bom_separador_crlf_e_contexto_repetido():
    conteudo, n = exportar(rel(), "conciliacao", Filtros(), None, "delta", "desc", "csv", AGORA)
    assert conteudo.startswith(b"\xef\xbb\xbf") and b"\r\n" in conteudo
    linhas = _ler_csv(conteudo)
    assert len(linhas) - 1 == n == 12
    cab = linhas[0]
    assert cab[:3] == ["Ambiente", "Matriz (raiz do CNPJ)", "Período de apuração"]
    assert {linha[cab.index("Ordenação")] for linha in linhas[1:]} == {"SAP − Receita (decrescente)"}
    chaves = [linha[cab.index("Chave de acesso")] for linha in linhas[1:]]
    assert all(len(c) == 44 and c.isdigit() for c in chaves)


def test_exportacao_respeita_filtro_e_indicador_como_a_lista():
    k = chave(FORNECEDOR_A, 41)
    relatorio = montar(creditos=[fato(k, "CREDITO_APURADO", "9.00")],
                       linhas=[linha_sap("E-42", chave(FORNECEDOR_A, 42), "ENTRADA", "1.00", numero="42")])
    _, n = exportar(relatorio, "creditos", Filtros(), "credito_apurado", None, "asc", "csv", AGORA)
    assert n == 1
    _, todos = exportar(relatorio, "creditos", Filtros(), None, None, "asc", "csv", AGORA)
    assert todos == 2
