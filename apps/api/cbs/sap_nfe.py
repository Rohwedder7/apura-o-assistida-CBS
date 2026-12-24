"""Leitura da planilha modelo por nota, layout sap-nfe-1 (SPEC 03C F3, ADR 021). Só dados sintéticos nesta fase.

Uma linha por nota. Os nomes e a ordem das colunas são os de cbs.sap_modelo, o mesmo módulo que gera o arquivo; aqui só
existe a ligação de cada posição com o campo interno. Segurança do pacote, limites e tipos de célula vêm de
cbs.sap_import. Toda inconsistência deste layout bloqueia (não há revisão) e nenhuma mensagem cita valor de célula.

O código SAP da raiz chega pronto nas opções do rascunho (cópia feita pela API no envio), então a leitura não consulta
cadastro. Código inexistente e código de outra raiz dão o mesmo EMPRESA_DESCONHECIDA.

A Saída usa DEBITO_APURADO; a Entrada usa CBS_ENTRADA_INFORMADA, que nunca soma em débito. Linha com operação inválida
fica rejeitada e com métrica própria, para não parecer débito.
"""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictStr

from cbs.batches import Environment
from cbs.sap_import import (
    BLOCKING,
    DEFAULT_LIMITS,
    EMPTY,
    ISSUE_MESSAGES,
    KEY,
    PA,
    Cell,
    FileProblem,
    Issue,
    Limits,
    ParseResult,
    Row,
    _amount_cell,
    _blank,
    _column_label,
    _count,
    _fold,
    _Outcome,
    _refused_cell,
    _xlsx_lines,
)
from cbs.sap_modelo import ABA_DADOS, NOMES_COLUNAS

LAYOUT_NFE = "sap-nfe-1"
METRICA_SAIDA = "DEBITO_APURADO"
METRICA_ENTRADA = "CBS_ENTRADA_INFORMADA"
METRICA_INDEFINIDA = "OPERACAO_INVALIDA"
METRICA = {"SAIDA": METRICA_SAIDA, "ENTRADA": METRICA_ENTRADA}
# Campo interno de cada coluna do modelo, na mesma ordem (strict: mudar o modelo sem mudar aqui falha na importação).
CAMPOS = ("empresa", "competencia", "numero_nf", "chave_documento", "operacao", "cfop", "valor_total", "valor")
COLUNA_DO_CAMPO = dict(zip(CAMPOS, NOMES_COLUNAS, strict=True))

CODIGO = re.compile(r"^[0-9A-Za-z]{4}$")
PERIODO = re.compile(r"^([0-9]{2})/([0-9]{4})$")
NUMERO_NF = re.compile(r"^[0-9]{1,9}$")
CFOP = re.compile(r"^[123567][0-9]{3}$")
OPERACOES = {"saida": "SAIDA", "entrada": "ENTRADA"}
MODELO_NFE = "55"
MAX_ERROS_CABECALHO = 50

_COLAR_TEXTO = "Formate a coluna como Texto e cole de novo com Colar valores."
_MODELO = "Baixe o arquivo modelo e mantenha o nome e a ordem das 8 colunas."
_VALOR = "Use vírgula e até 2 casas decimais, como 1.234,56."
MENSAGENS: dict[str, str] = {
    "ABA_NAO_ENCONTRADA": "A aba NFe não existe no arquivo. Baixe o modelo e preencha a aba NFe sem mudar o nome dela.",
    "CABECALHO_FORA_DO_ARQUIVO": f"A aba NFe está vazia. {_MODELO}",
    "SEM_LINHAS_DE_DADOS": "A aba NFe não tem nenhuma nota. Preencha a partir da linha 2 e envie de novo.",
    "COLUNA_AUSENTE": f"Falta esta coluna do modelo, ou o nome dela foi alterado. {_MODELO}",
    "COLUNA_EXTRA": f"Há conteúdo numa coluna que não existe no modelo. Apague a coluna. {_MODELO}",
    "COLUNA_FORA_DE_ORDEM": f"Esta coluna está fora da posição do modelo. {_MODELO}",
    "FORMULA_EM_CAMPO_MAPEADO": "A célula tem fórmula. Copie a coluna e use Colar valores no lugar.",
    "VALOR_ERRO_PLANILHA": "A célula tem um erro do Excel. Corrija a origem e cole o valor de novo.",
    "CAMPO_OBRIGATORIO": "A célula está vazia. Preencha todas as colunas da nota.",
    "CAMPO_EXCEDE_TAMANHO": "A célula tem mais de 256 caracteres. Confira se o conteúdo é o desta coluna.",
    "TIPO_INVALIDO": f"O tipo desta célula não é aceito. {_COLAR_TEXTO}",
    "EMPRESA_NUMERICA": f"O código da empresa está como número e pode ter perdido zeros. {_COLAR_TEXTO}",
    "EMPRESA_INVALIDA": "O código da empresa deve ter 4 letras ou números, com os zeros à esquerda.",
    "EMPRESA_DESCONHECIDA": (
        "Este código não é o da empresa escolhida no envio. Confira o código SAP em Empresas e deixe no arquivo só as "
        "notas dela."),
    "PERIODO_TIPO_DATA": (
        "O período está como data do Excel. Formate a coluna como Texto e digite MM/AAAA, como 12/2026."),
    "PERIODO_INVALIDO": "O período deve ser um texto no formato MM/AAAA, como 12/2026.",
    "NUMERO_NF_INVALIDO": "O número da NFe deve ter de 1 a 9 dígitos, sem série, ponto ou letra.",
    "NUMERO_NF_DIVERGENTE": (
        "O número da NFe é diferente do número que está dentro da chave de acesso. Confira os dois no SAP."),
    "CHAVE_NUMERICA": f"A chave está como número e já perdeu dígitos. {_COLAR_TEXTO}",
    "CHAVE_INVALIDA": "A chave de acesso deve ter 44 dígitos, sem espaços nem pontos.",
    "CHAVE_MODELO_INVALIDO": "A chave não é de NF-e modelo 55. Retire a linha: outros documentos não são aceitos.",
    "CHAVE_REPETIDA": (
        "Esta chave já apareceu antes no arquivo com a mesma operação. Deixe uma linha por nota, com o valor total."),
    "OPERACAO_INVALIDA": "A operação deve ser Saída ou Entrada.",
    "CFOP_INVALIDO": "O CFOP deve ter 4 dígitos, sem ponto, e começar com 1, 2, 3, 5, 6 ou 7.",
    "CFOP_DIVERGE_OPERACAO": (
        "O CFOP não combina com a operação. Entrada usa CFOP iniciado por 1, 2 ou 3; Saída, por 5, 6 ou 7."),
    "VALOR_INVALIDO": f"O valor não está no formato aceito. {_VALOR}",
    "SOBREPRECISAO": f"O valor tem mais de 2 casas decimais e não é arredondado. {_VALOR}",
    "VALOR_NEGATIVO": "O valor não pode ser negativo. Devolução entra com valor positivo e com a operação própria.",
}


def mensagem(codigo: str, layout: str) -> str:
    """Texto público de uma inconsistência; o mesmo código pode pedir outra correção em cada layout."""
    proprias = MENSAGENS if layout == LAYOUT_NFE else {}
    return proprias.get(codigo) or ISSUE_MESSAGES.get(codigo, "Inconsistência no arquivo.")


# ---------------------------------------------------------------- contexto e opções


class NfeContext(BaseModel):
    """Parte `contexto` do envio. Não há mapeamento nem aba: tudo o mais é do modelo ou do servidor."""

    model_config = ConfigDict(extra="forbid")

    environment: Environment
    baseCnpj: Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{8}$")]
    layoutVersion: Literal["sap-nfe-1"]


class NfeOptions(BaseModel):
    """Opções gravadas no rascunho e relidas pelo worker."""

    model_config = ConfigDict(extra="forbid")

    formato: Literal["XLSX"]
    localidade: Literal["pt-BR"]
    aba: Literal["NFe"]
    linhaCabecalho: Literal[1]
    codigoEmpresa: Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{4}$")]


def opcoes_nfe(codigo_empresa: str) -> dict[str, Any]:
    return {"formato": "XLSX", "localidade": "pt-BR", "aba": ABA_DADOS, "linhaCabecalho": 1,
            "codigoEmpresa": codigo_empresa}


# ---------------------------------------------------------------- validação por campo


def _sem_acento(texto: str) -> str:
    decomposto = unicodedata.normalize("NFD", texto.strip())
    return "".join(letra for letra in decomposto if not unicodedata.combining(letra)).casefold()


def _inteiro_ou_texto(cell: Cell) -> str | None:
    """Texto, ou inteiro do Excel (sem perda: estes campos não têm zero à esquerda com significado)."""
    if cell.kind == "text" or (cell.kind == "number" and isinstance(cell.number, int)):
        return cell.raw.strip()
    return None


def _empresa(cell: Cell, codigo_empresa: str) -> tuple[str | None, str | None]:
    if cell.kind == "number":
        return None, "EMPRESA_NUMERICA"
    texto = cell.raw.strip()
    # O formato é conferido antes de `upper()`, como no cadastro do código.
    if cell.kind != "text" or not CODIGO.fullmatch(texto):
        return None, "EMPRESA_INVALIDA"
    return (codigo_empresa, None) if texto.upper() == codigo_empresa else (None, "EMPRESA_DESCONHECIDA")


def _periodo(cell: Cell) -> tuple[str | None, str | None]:
    if cell.kind == "date":
        return None, "PERIODO_TIPO_DATA"
    partes = PERIODO.fullmatch(cell.raw.strip()) if cell.kind == "text" else None
    pa = f"{partes[2]}-{partes[1]}" if partes else ""
    return (pa, None) if PA.fullmatch(pa) else (None, "PERIODO_INVALIDO")


def _chave(cell: Cell) -> tuple[str | None, str | None]:
    if cell.kind == "number":
        return None, "CHAVE_NUMERICA"
    texto = cell.raw.strip()
    if cell.kind != "text" or not KEY.fullmatch(texto):
        return None, "CHAVE_INVALIDA"
    return (texto, None) if texto[20:22] == MODELO_NFE else (None, "CHAVE_MODELO_INVALIDO")


def _validar(campo: str, cell: Cell, codigo_empresa: str) -> _Outcome:
    recusada = _refused_cell(cell)
    if recusada is not None:
        return recusada
    if campo in ("valor", "valor_total"):
        resultado = _amount_cell(cell)
        if resultado.issue is not None and resultado.issue[0] == "SINAL_NEGATIVO":
            return _Outcome(cell.raw, None, ("VALOR_NEGATIVO", BLOCKING))
        return resultado
    if campo == "empresa":
        valor, erro = _empresa(cell, codigo_empresa)
    elif campo == "competencia":
        valor, erro = _periodo(cell)
    elif campo == "chave_documento":
        valor, erro = _chave(cell)
    elif campo == "operacao":
        valor = OPERACOES.get(_sem_acento(cell.raw)) if cell.kind == "text" else None
        erro = None if valor else "OPERACAO_INVALIDA"
    else:
        padrao, codigo = (NUMERO_NF, "NUMERO_NF_INVALIDO") if campo == "numero_nf" else (CFOP, "CFOP_INVALIDO")
        texto = _inteiro_ou_texto(cell)
        valor, erro = (texto, None) if texto is not None and padrao.fullmatch(texto) else (None, codigo)
        if valor is not None and campo == "numero_nf":
            valor = str(int(valor))
    return _Outcome(cell.raw, valor, None if erro is None else (erro, BLOCKING))


# ---------------------------------------------------------------- leitura completa


def _cabecalho(cells: list[Cell]) -> list[Issue]:
    """Confere as 8 colunas por nome e posição. Vazio = cabeçalho igual ao do modelo."""
    def problema(codigo: str, indice: int, campo: str | None) -> Issue:
        return Issue(codigo, BLOCKING, ABA_DADOS, 1, _column_label("XLSX", indice), campo)

    rotulos = [_fold(cell.raw) for cell in cells]
    esperados = [_fold(nome) for nome in NOMES_COLUNAS]
    problemas = [problema("COLUNA_AUSENTE", indice, CAMPOS[indice])
                 for indice, nome in enumerate(esperados) if nome not in rotulos]
    problemas += [problema("COLUNA_EXTRA", indice, None) for indice, rotulo in enumerate(rotulos)
                  if rotulo and (rotulo not in esperados or rotulos.index(rotulo) != indice)]
    if not problemas:
        problemas = [problema("COLUNA_FORA_DE_ORDEM", rotulos.index(nome), CAMPOS[indice])
                     for indice, nome in enumerate(esperados) if rotulos.index(nome) != indice]
    return problemas[:MAX_ERROS_CABECALHO]


def _cruzar(valores: dict[str, str | None], vistas: set[tuple[str, str]]) -> Iterator[tuple[str, str]]:
    """Regras entre colunas, só quando os dois lados são válidos: (código, campo onde corrigir)."""
    numero, chave, operacao, cfop = (valores[c] for c in ("numero_nf", "chave_documento", "operacao", "cfop"))
    if numero and chave and int(numero) != int(chave[25:34]):
        yield "NUMERO_NF_DIVERGENTE", "numero_nf"
    if operacao and cfop and (cfop[0] in "123") != (operacao == "ENTRADA"):
        yield "CFOP_DIVERGE_OPERACAO", "cfop"
    if chave and operacao:
        if (chave, operacao) in vistas:
            yield "CHAVE_REPETIDA", "chave_documento"
        vistas.add((chave, operacao))


def parse_nfe(data: bytes, options: NfeOptions, base_cnpj: str, limits: Limits = DEFAULT_LIMITS) -> ParseResult:
    """Lê o bruto inteiro em streaming. Determinístico; não lança para conteúdo inválido (igual a sap_import.parse)."""
    result = ParseResult()
    try:
        if len(data) > limits.input_bytes:
            raise FileProblem("ARQUIVO_CORROMPIDO")
        _ler(_xlsx_lines(data, options.aba, limits), options.codigoEmpresa, base_cnpj, limits, result)
    except FileProblem as problem:
        return ParseResult(issues=[problem.issue], ignored=result.ignored)
    return result


def _ler(lines: Iterator[tuple[int, list[Cell]]], codigo_empresa: str, base_cnpj: str, limits: Limits,
         result: ParseResult) -> None:
    cabecalho = next(lines, None)
    if cabecalho is None:
        raise FileProblem("CABECALHO_FORA_DO_ARQUIVO", sheet=ABA_DADOS, line=1)
    result.issues.extend(_cabecalho(cabecalho[1]))
    if result.issues:
        return
    vistas: set[tuple[str, str]] = set()
    truncado = False
    for line, cells in lines:
        if all(_blank(cell) for cell in cells):
            _count(result.ignored, "LINHA_VAZIA")
            continue
        if len(result.rows) >= limits.data_rows:
            raise FileProblem("LIMITE_LINHAS_EXCEDIDO", sheet=ABA_DADOS, line=line)
        original: dict[str, str] = {}
        valores: dict[str, str | None] = {}
        erros: list[tuple[str, int, str | None]] = []
        for indice, campo in enumerate(CAMPOS):
            resultado = _validar(campo, cells[indice] if indice < len(cells) else EMPTY, codigo_empresa)
            if resultado.original is not None:
                original[campo] = resultado.original
            valores[campo] = resultado.value
            if resultado.issue is not None:
                erros.append((resultado.issue[0], indice, campo))
        erros += [(codigo, CAMPOS.index(campo), campo) for codigo, campo in _cruzar(valores, vistas)]
        sobra = next((i for i in range(len(CAMPOS), len(cells)) if not _blank(cells[i])), None)
        if sobra is not None:
            erros.append(("COLUNA_EXTRA", sobra, None))
        for codigo, indice, campo in erros:
            if len(result.issues) < limits.issues:
                result.issues.append(Issue(codigo, BLOCKING, ABA_DADOS, line, _column_label("XLSX", indice), campo))
            else:
                truncado = True
        operacao = valores["operacao"]
        result.rows.append(Row(
            ordinal=len(result.rows) + 1, sheet=ABA_DADOS, line=line, status="REJEITADA" if erros else "APTA",
            original=original, cnpjBase=base_cnpj if valores["empresa"] else None, pa=valores["competencia"],
            documentKey=valores["chave_documento"], amount=valores["valor"],
            metric=METRICA[operacao] if operacao else METRICA_INDEFINIDA, empresaCodigo=valores["empresa"],
            operacao=operacao, cfop=valores["cfop"], numeroNf=valores["numero_nf"], valorTotal=valores["valor_total"]))
    if not result.rows:
        result.issues.append(Issue("SEM_LINHAS_DE_DADOS", BLOCKING, ABA_DADOS))
    if truncado:
        result.issues.append(Issue("ERROS_TRUNCADOS", BLOCKING, ABA_DADOS))
