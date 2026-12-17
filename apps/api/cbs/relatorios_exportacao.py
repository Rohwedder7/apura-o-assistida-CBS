"""Exportação dos relatórios em CSV e XLSX (SPEC 05J · F3). Módulo puro: sem rede, banco ou relógio.

O arquivo é o mesmo conjunto da tela: mesmos filtros, indicador e ordenação (`linhas_do_relatorio`), sem paginação e
sem truncamento (acima de `LIMITE_EXPORTACAO` documentos a exportação é recusada inteira). Todas as colunas da visão.
Dinheiro sai como texto decimal com vírgula; ausente = "Não informado", nunca 0. Texto livre que comece (inclusive
após espaços) por `=`, `+`, `-`, `@`, tabulação, CR ou variantes de largura total recebe `'` na frente (injeção de
fórmula); o dinheiro validado segue caminho próprio e não é alterado (−2,00 continua "-2,00").

CSV: UTF-8 com BOM, separador `;`, CRLF, contexto repetido em colunas de cada linha. XLSX: aba "Documentos" e aba
"Contexto", toda célula como texto (chave, CNPJ e dinheiro nunca viram número).
"""
import csv
import io
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from openpyxl import Workbook

from cbs.coverage import iso_z
from cbs.relatorios import (
    COLUNAS_VALOR,
    INDICADORES,
    ROTULO_COLUNA,
    Documento,
    Filtros,
    Relatorio,
    atualizacao_doc,
    contexto,
    emissao_doc,
    linhas_do_relatorio,
    serie_doc,
    valor_coluna,
)

LIMITE_EXPORTACAO = 50_000
NAO_INFORMADO = "Não informado"
FORMATOS = {
    "csv": ("text/csv; charset=utf-8", "csv"),
    "xlsx": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"),
}
# Primeiro caractere (após espaços) que planilhas interpretam como fórmula ou comando.
PERIGOSOS = ("=", "+", "-", "@", "\t", "\r", "＝", "＋", "－", "＠", "﹢", "﹣", "−")
SITUACAO_ROTULO = {
    "conciliado": "Conciliado", "divergente": "Divergente", "so_receita": "Só Receita", "so_sap": "Só SAP",
    "cobertura_pendente": "Cobertura pendente", "ambiguo": "Ambíguo", "nao_comparavel": "Não comparável",
    "apropriacao_conciliada": "Apropriação conciliada", "apropriacao_divergente": "Apropriação divergente",
    "apropriacao_nao_informada": "Apropriação SAP não informada",
}
VISAO_ROTULO = {"creditos": "Créditos", "debitos": "Débitos", "saldo": "Saldo da apuração",
                "conciliacao": "Conciliação Receita × SAP"}
AMBIENTE_ROTULO = {"demo": "Demonstração", "homologacao": "Produção Restrita (QAS)", "producao": "Produção"}
COBERTURA_ROTULO = {"COMPLETA": "Completa", "INCOMPLETA": "Incompleta", "NAO_IMPORTADA": "Não importada"}


class ExportacaoAcimaDoLimite(Exception):
    """Mais documentos que o limite declarado: nunca exportar parte."""


@dataclass(frozen=True)
class Dinheiro:
    """Valor monetário validado: segue o caminho próprio (sem neutralização) e sai com vírgula decimal."""

    valor: Decimal


Celula = str | Dinheiro | None


def neutralizar(texto: str) -> str:
    """Prefixa `'` em texto que uma planilha leria como fórmula (inclusive após espaços)."""
    if texto.startswith(PERIGOSOS) or texto.lstrip().startswith(PERIGOSOS):
        return "'" + texto
    return texto


def texto_celula(celula: Celula) -> str:
    if celula is None:
        return NAO_INFORMADO
    if isinstance(celula, Dinheiro):
        quantizado = celula.valor.quantize(Decimal("0.01"))
        return f"{Decimal('0.00') if quantizado.is_zero() else quantizado:f}".replace(".", ",")
    return neutralizar(celula)


def _dinheiro(valor: Decimal | None) -> Dinheiro | None:
    return None if valor is None else Dinheiro(valor)


def _colunas(visao: str, com_indicador: bool) -> list[str]:
    cabecalho = ["Situação", "Motivo", "Nota", "Origem da nota", "Chave de acesso", "Parceiro (CNPJ)",
                 "Origem do parceiro", "Operação", "Emissão", "Atualização na Receita", "Origens", "Modelos",
                 "Série (derivada da chave)", "Registros da Receita", "Linhas SAP"]
    cabecalho += [ROTULO_COLUNA[c] for c in COLUNAS_VALOR[visao]]
    if visao == "conciliacao":
        cabecalho += ["Situação da apropriação", "Apropriado pela Receita", "Apropriado no SAP",
                      "Diferença de apropriação (SAP − Receita)"]
    if com_indicador:
        cabecalho.append(ROTULO_COLUNA["contribuicao"])
    return cabecalho


def _linha(visao: str, doc: Documento, contribuicao: Decimal | None, com_indicador: bool) -> list[Celula]:
    emissao = emissao_doc(doc)
    atualizacao = atualizacao_doc(doc)
    linha: list[Celula] = [
        SITUACAO_ROTULO.get(doc.apuracao.status, doc.apuracao.status), doc.apuracao.motivo,
        None if doc.numero is None else doc.numero.valor,
        None if doc.numero is None else ("SAP" if doc.numero.origem == "SAP" else "Derivado da chave"),
        doc.chave, None if doc.parceiro is None else doc.parceiro.cnpj,
        None if doc.parceiro is None else ("SAP" if doc.parceiro.origem == "SAP" else "Derivado da chave"),
        "Entrada" if doc.operacao == "entrada" else "Saída",
        None if emissao is None else emissao[0], None if atualizacao is None else iso_z(atualizacao),
        ", ".join(str(r.origem) for r in doc.registros) or None, ", ".join(str(r.modelo) for r in doc.registros) or None,
        serie_doc(doc), str(len(doc.registros)), str(len(doc.linhas)),
    ]
    linha += [_dinheiro(valor_coluna(visao, coluna, doc)) for coluna in COLUNAS_VALOR[visao]]
    if visao == "conciliacao":
        ap = doc.apropriacao
        linha += [None if ap is None else SITUACAO_ROTULO.get(ap.status, ap.status),
                  None if ap is None else _dinheiro(ap.receita), None if ap is None else _dinheiro(ap.sap),
                  None if ap is None else _dinheiro(ap.delta)]
    if com_indicador:
        linha.append(_dinheiro(contribuicao))
    return linha


def _descrever_filtros(filtros: Filtros) -> str:
    partes = []
    for nome, valor in (("operação", filtros.operacao), ("parceiro contém", filtros.parceiro),
                        ("chave contém", filtros.chave), ("nota", filtros.nota),
                        ("situação", SITUACAO_ROTULO.get(filtros.situacao or "", filtros.situacao)),
                        ("origem", filtros.origem), ("modelo", filtros.modelo), ("série", filtros.serie),
                        ("emissão de", filtros.emissao_de), ("emissão até", filtros.emissao_ate),
                        ("atualização de", filtros.atualizacao_de), ("atualização até", filtros.atualizacao_ate)):
        if valor is not None and valor != "":
            partes.append(f"{nome} {valor}")
    if filtros.valor_campo:
        faixa = [f"≥ {texto_celula(Dinheiro(filtros.valor_min))}" if filtros.valor_min is not None else "",
                 f"≤ {texto_celula(Dinheiro(filtros.valor_max))}" if filtros.valor_max is not None else ""]
        partes.append(f"{ROTULO_COLUNA[filtros.valor_campo].lower()} {' e '.join(p for p in faixa if p)}")
    return "; ".join(partes) or "Sem filtros (período completo)"


def _contexto(relatorio: Relatorio, visao: str, filtros: Filtros, indicador: str | None, ordenar: str | None,
              direcao: str, gerado_em: datetime) -> list[tuple[str, str]]:
    ctx = contexto(relatorio)

    def cob(lado: str) -> str:
        return "; ".join(f"{'entradas' if op == 'entrada' else 'saídas'} "
                         f"{COBERTURA_ROTULO.get(ctx['cobertura'][lado][op]['situacao'], 'Não reconhecida')}"
                         for op in ("entrada", "saida"))

    return [
        ("Ambiente", AMBIENTE_ROTULO.get(relatorio.ambiente, relatorio.ambiente)),
        ("Matriz (raiz do CNPJ)", relatorio.base_cnpj), ("Período de apuração", relatorio.pa),
        ("Corte", ctx["corte"]), ("Visão", VISAO_ROTULO[visao]),
        ("Cobertura Receita", cob("receita")), ("Cobertura SAP", cob("sap")),
        ("Filtros", _descrever_filtros(filtros)),
        ("Indicador", INDICADORES[indicador].rotulo if indicador else "Nenhum (todos os documentos)"),
        ("Ordenação", f"{ROTULO_COLUNA[ordenar]} ({'crescente' if direcao == 'asc' else 'decrescente'})"
         if ordenar else "Ordem padrão"),
        ("Cálculo", "Calculado pela aplicação"), ("Aprovação fiscal", "Não aprovada"),
        ("Procedência Receita", ctx["procedencia"]["receita"]["rotulo"]),
        ("Procedência SAP", ctx["procedencia"]["sap"]["rotulo"]),
        ("Gerado em", iso_z(gerado_em)),
    ]


def _csv(cabecalho: list[str], linhas: Iterable[list[Celula]], ctx: list[tuple[str, str]]) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";", lineterminator="\r\n")
    writer.writerow([neutralizar(nome) for nome, _ in ctx] + cabecalho)
    fixos = [neutralizar(valor) for _, valor in ctx]
    for linha in linhas:
        writer.writerow(fixos + [texto_celula(c) for c in linha])
    return buffer.getvalue().encode("utf-8-sig")


def _xlsx(cabecalho: list[str], linhas: Iterable[list[Celula]], ctx: list[tuple[str, str]]) -> bytes:
    book = Workbook()
    docs = book.active
    docs.title = "Documentos"

    def escrever(sheet: Any, valores: list[str]) -> None:
        sheet.append(valores)
        for cell in sheet[sheet.max_row]:
            cell.data_type = "s"  # sempre texto: chave, CNPJ e dinheiro nunca viram número nem fórmula
            cell.number_format = "@"

    escrever(docs, cabecalho)
    for linha in linhas:
        escrever(docs, [texto_celula(c) for c in linha])
    aba = book.create_sheet("Contexto")
    escrever(aba, ["Campo", "Valor"])
    for nome, valor in ctx:
        escrever(aba, [neutralizar(nome), neutralizar(valor)])
    saida = io.BytesIO()
    book.save(saida)
    return saida.getvalue()


def exportar(relatorio: Relatorio, visao: str, filtros: Filtros, indicador: str | None, ordenar: str | None,
             direcao: str, formato: str, gerado_em: datetime) -> tuple[bytes, int]:
    """Arquivo inteiro e a contagem de documentos. `FiltroInvalido` e `ExportacaoAcimaDoLimite` sobem ao chamador."""
    _recorte, escolhido, linhas = linhas_do_relatorio(relatorio, visao, filtros, indicador, ordenar, direcao)
    if len(linhas) > LIMITE_EXPORTACAO:
        raise ExportacaoAcimaDoLimite()
    com_indicador = escolhido is not None
    cabecalho = _colunas(visao, com_indicador)
    corpo = [_linha(visao, doc, valor, com_indicador) for doc, valor in linhas]
    ctx = _contexto(relatorio, visao, filtros, None if escolhido is None else escolhido.id, ordenar, direcao,
                    gerado_em)
    conteudo = _csv(cabecalho, corpo, ctx) if formato == "csv" else _xlsx(cabecalho, corpo, ctx)
    return conteudo, len(linhas)
