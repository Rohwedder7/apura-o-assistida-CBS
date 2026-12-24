"""SPEC 03C · F1: arquivo modelo da importação SAP (GET /api/v1/importacoes/modelo). Somente dados sintéticos."""
import io

import openpyxl
import pytest
from test_auth_companies import Client, FakeStore, register

from cbs import access, auth, sap_modelo
from cbs.main import app
from cbs.persistence import get_persistence
from cbs.sap_import import DEFAULT_LIMITS, _xlsx_lines, detect_format

URL = "/api/v1/importacoes/modelo"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
COLUNAS = ["Empresa", "Período", "Número NFe", "Chave de Acesso", "Operação", "CFOP", "Valor Total da Nota", "Valor CBS"]


@pytest.fixture
def client():
    store = FakeStore()
    app.dependency_overrides[get_persistence] = lambda: store
    auth.limiter.failures.clear()
    http = Client()
    assert register(http).status_code == 201
    yield http
    app.dependency_overrides.clear()


@pytest.fixture
def modelo():
    return openpyxl.load_workbook(io.BytesIO(sap_modelo.gerar_modelo()))


def test_aba_nfe_tem_as_oito_colunas_em_ordem_e_nenhuma_linha_de_dados(modelo):
    assert modelo.sheetnames == ["NFe", "Instruções"]
    assert modelo.active.title == "NFe"
    assert [[cell.value for cell in row] for row in modelo["NFe"].iter_rows()] == [COLUNAS]
    assert list(sap_modelo.NOMES_COLUNAS) == COLUNAS


def test_colunas_da_aba_nfe_sao_texto_no_cabecalho_e_nas_linhas_de_preenchimento(modelo):
    """O estilo é da coluna: vale para toda linha nova sem criar linhas vazias no arquivo."""
    aba = modelo["NFe"]
    for celula in aba[1]:
        assert celula.number_format == "@", celula.coordinate
        assert aba.column_dimensions[celula.column_letter].number_format == "@", celula.column_letter


def test_modelo_passa_na_deteccao_de_formato_e_no_leitor_do_worker():
    dados = sap_modelo.gerar_modelo()
    assert detect_format(sap_modelo.NOME_ARQUIVO, dados) == "XLSX"
    linhas = list(_xlsx_lines(dados, sap_modelo.ABA_DADOS, DEFAULT_LIMITS))
    assert [(numero, [celula.raw for celula in celulas]) for numero, celulas in linhas] == [(1, COLUNAS)]


def test_instrucoes_explicam_cada_coluna_e_as_regras_decididas(modelo):
    celulas = [str(c.value) for linha in modelo["Instruções"].iter_rows() for c in linha if c.value is not None]
    texto = " ".join(celulas)
    for nome in COLUNAS:
        assert celulas.count(nome) == 2, nome  # tabela de formato e cabeçalho dos exemplos
    for trecho in ("matriz", "filiais", "MM/AAAA", "44 dígitos", "Uma linha por nota", "modelo 55", "canceladas",
                   "evolução", "valor positivo", "fictícios"):
        assert trecho in texto, trecho
    assert all(c.data_type != "f" for linha in modelo["Instruções"].iter_rows() for c in linha)


def _dv_cnpj_valido(cnpj: str) -> bool:
    corpo = cnpj[:12]
    for _ in range(2):
        resto = sum(int(d) * (2 + i % 8) for i, d in enumerate(reversed(corpo))) % 11
        corpo += str(0 if resto < 2 else 11 - resto)
    return corpo == cnpj


def test_exemplos_sao_sinteticos_e_coerentes_com_as_regras():
    assert len(sap_modelo.EXEMPLOS) == 3
    for exemplo in sap_modelo.EXEMPLOS:
        empresa, periodo, numero, chave, operacao, cfop, total, cbs = exemplo
        assert all(isinstance(valor, str) for valor in exemplo)
        assert len(empresa) == 4 and periodo == "12/2026"
        assert len(chave) == 44 and chave.isdigit() and chave[20:22] == "55"
        assert int(chave[25:34]) == int(numero)
        assert chave[6:14] in ("00123456", "00654321")  # raízes fictícias
        assert not _dv_cnpj_valido(chave[6:20]), "exemplo não pode ser um CNPJ possível"
        assert cfop[0] in ("123" if operacao == "Entrada" else "567")
        assert all(len(valor.split(",")[1]) == 2 and not valor.startswith("-") for valor in (total, cbs))


def test_rota_devolve_o_arquivo_para_qualquer_sessao(client):
    assert access.POLICY[("GET", URL)] == "SESSAO"
    resposta = client.call("GET", URL)
    assert resposta.status_code == 200
    assert resposta.headers["content-type"] == XLSX_TYPE
    assert resposta.headers["content-disposition"] == 'attachment; filename="modelo-importacao-sap-nfe.xlsx"'
    assert resposta.headers["cache-control"] == "no-store"
    assert resposta.headers["x-content-type-options"] == "nosniff"
    assert openpyxl.load_workbook(io.BytesIO(resposta.content)).sheetnames == ["NFe", "Instruções"]


def test_rota_sem_sessao_e_401(client):
    resposta = Client().call("GET", URL)
    assert resposta.status_code == 401
    assert set(resposta.json()) == {"code", "message", "correlationId", "retryable"}
