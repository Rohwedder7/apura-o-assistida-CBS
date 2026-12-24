"""Arquivo modelo da importação SAP por nota (SPEC 03C, ADR 021). Módulo puro: sem rede, banco ou relógio.

Dono único dos nomes e da ordem das colunas da planilha que o usuário preenche: a leitura do layout (F3) usa
`NOMES_COLUNAS` e `ABA_DADOS` daqui. A aba de dados sai só com o cabeçalho; o formato texto é da COLUNA, então vale para
toda linha preenchida sem gravar linhas vazias no arquivo (o leitor contaria cada uma como ignorada).

Os exemplos são fictícios e ficam só na aba de instruções: raízes sintéticas do repositório com DV de CNPJ inválido.
"""
import io
from functools import cache
from typing import NamedTuple

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

ABA_DADOS = "NFe"
ABA_INSTRUCOES = "Instruções"
NOME_ARQUIVO = "modelo-importacao-sap-nfe.xlsx"
MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
TEXTO = "@"  # formato "Texto" do Excel: preserva zeros à esquerda e os 44 dígitos da chave


class Coluna(NamedTuple):
    nome: str
    largura: int
    formato: str


COLUNAS = (
    Coluna("Empresa", 12, "Código de 4 caracteres da empresa (matriz) no SAP. O mesmo código vale para todas as "
                          "filiais. Mantenha os zeros à esquerda."),
    Coluna("Período", 12, "Mês e ano informados pelo SAP, no formato MM/AAAA. Pode ser diferente do mês de emissão da "
                          "nota."),
    Coluna("Número NFe", 14, "Número da nota, de 1 a 9 dígitos, sem a série. Precisa ser o mesmo número que está "
                             "dentro da chave de acesso."),
    Coluna("Chave de Acesso", 50, "Os 44 dígitos da chave da NF-e (modelo 55), sem espaços nem pontos. É o campo usado "
                                  "para conciliar com a Receita."),
    Coluna("Operação", 12, "Escreva Saída ou Entrada, na visão da sua empresa."),
    Coluna("CFOP", 10, "4 dígitos, sem ponto. Começa com 1, 2 ou 3 na Entrada e com 5, 6 ou 7 na Saída."),
    Coluna("Valor Total da Nota", 22, "Valor em reais com vírgula e 2 casas decimais, sem R$ e sem sinal negativo."),
    Coluna("Valor CBS", 16, "Valor da CBS da nota inteira, com vírgula e 2 casas decimais, sem R$ e sem sinal "
                            "negativo."),
)
NOMES_COLUNAS = tuple(coluna.nome for coluna in COLUNAS)

REGRAS = (
    "Preencha a aba NFe a partir da linha 2. Não mude o nome, a ordem nem a quantidade de colunas.",
    "Uma linha por nota, e não por item. A mesma chave não pode se repetir na mesma operação.",
    "Transferência entre filiais: a mesma chave pode aparecer uma vez como Saída e uma vez como Entrada.",
    "Cada arquivo traz notas de uma só empresa (matriz e filiais).",
    "Devolução: informe valor positivo, com a operação e o CFOP da própria nota de devolução.",
    "Não inclua notas canceladas.",
    "Só NF-e modelo 55. Outros modelos de documento não são aceitos.",
    "Ao colar do SAP, use Colar valores para manter o formato texto. Chave que vira número perde dígitos.",
    "Nesta fase, use só dados fictícios.",
)


def _chave_exemplo(cnpj: str, numero: str) -> str:
    """Chave fictícia coerente: UF, AAMM, CNPJ, modelo 55, série, número, emissão, código e DV (módulo 11)."""
    base = f"352612{cnpj}55001{numero.zfill(9)}112345678"
    soma = sum(int(digito) * (2 + posicao % 8) for posicao, digito in enumerate(reversed(base)))
    resto = soma % 11
    return f"{base}{0 if resto < 2 else 11 - resto}"


_EMPRESA_FICTICIA = "00123456000100"
_FORNECEDOR_FICTICIO = "00654321000199"
EXEMPLOS = (
    ("0001", "12/2026", "123", _chave_exemplo(_EMPRESA_FICTICIA, "123"), "Saída", "5102", "1000,00", "9,00"),
    ("0001", "12/2026", "4567", _chave_exemplo(_FORNECEDOR_FICTICIO, "4567"), "Entrada", "1102", "500,00", "4,50"),
    # Devolução de venda: entrada, com valor positivo.
    ("0001", "12/2026", "124", _chave_exemplo(_EMPRESA_FICTICIA, "124"), "Entrada", "1202", "200,00", "1,80"),
)

_NEGRITO = Font(bold=True)
_QUEBRA = Alignment(wrap_text=True, vertical="top")


def _linha(aba: Worksheet, numero: int, valores: tuple[str, ...], *, negrito: bool = False, quebra: bool = False) -> None:
    for indice, valor in enumerate(valores, start=1):
        celula = aba.cell(row=numero, column=indice, value=valor)
        celula.number_format = TEXTO
        if negrito:
            celula.font = _NEGRITO
        if quebra:
            celula.alignment = _QUEBRA


def _aba_dados(aba: Worksheet) -> None:
    aba.title = ABA_DADOS
    for indice, coluna in enumerate(COLUNAS, start=1):
        dimensao = aba.column_dimensions[get_column_letter(indice)]
        dimensao.width = coluna.largura
        dimensao.number_format = TEXTO
    _linha(aba, 1, NOMES_COLUNAS, negrito=True)
    aba.freeze_panes = "A2"


def _aba_instrucoes(aba: Worksheet) -> None:
    for letra, largura in zip("ABCDEFGH", (24, 70, 14, 50, 12, 10, 22, 16), strict=True):
        aba.column_dimensions[letra].width = largura
    _linha(aba, 1, ("Como preencher a aba NFe",), negrito=True)
    _linha(aba, 3, ("Coluna", "Como preencher"), negrito=True)
    numero = 4
    for coluna in COLUNAS:
        _linha(aba, numero, (coluna.nome, coluna.formato), quebra=True)
        numero += 1
    numero += 1
    _linha(aba, numero, ("Regras do arquivo",), negrito=True)
    for indice, regra in enumerate(REGRAS, start=1):
        _linha(aba, numero + indice, (f"Regra {indice}", regra), quebra=True)
    numero += len(REGRAS) + 2
    _linha(aba, numero, ("Exemplos (dados fictícios: venda, compra e devolução de venda)",), negrito=True)
    _linha(aba, numero + 1, NOMES_COLUNAS, negrito=True)
    for indice, exemplo in enumerate(EXEMPLOS, start=2):
        _linha(aba, numero + indice, exemplo)


@cache
def gerar_modelo() -> bytes:
    """O mesmo arquivo para todos: não depende de empresa, usuário nem ambiente, então é montado uma vez por processo."""
    pasta = Workbook()
    dados = pasta.active
    _aba_dados(dados)
    _aba_instrucoes(pasta.create_sheet(ABA_INSTRUCOES))
    destino = io.BytesIO()
    pasta.save(destino)
    return destino.getvalue()
