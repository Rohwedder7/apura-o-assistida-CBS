"""Exportação dos relatórios em CSV e XLSX (SPEC 05J · F3; SPEC 04E · S6). Módulo puro: sem rede, banco ou relógio.

O arquivo é o mesmo conjunto da tela: mesmos filtros, indicador e ordenação (`linhas_do_relatorio`), sem paginação e
sem truncamento (acima de `LIMITE_EXPORTACAO` documentos a exportação é recusada inteira). Todas as colunas da visão.

SPEC 04E · S6 (`exportar_continuo`): na leitura tipada, ordenada pela chave de acesso (ou sem ordenação escolhida), os
documentos chegam um a um pelo cursor da lista tipada (`Percurso`), passam pelo MESMO predicado (`aceita`) e pela mesma
linha, e o arquivo é escrito em disco temporário (memória limitada, sem teto de documentos). Nada é entregue antes do
fim: a conferência Σ lista = agregação acontece no fim do percurso e qualquer falha descarta o arquivo inteiro. Na
visão "saldo" o contexto traz o saldo líquido do período (`cbs.relatorios_saldo`).
SPEC 06H · F1: o predicado, a montagem e a escrita das linhas (e o fechamento do arquivo) rodam numa thread, em lotes
de `LOTE_LINHAS` documentos, um lote por vez; o event loop só segue o cursor e continua atendendo as outras rotas.
Dinheiro sai como texto decimal com vírgula; ausente = "Não informado", nunca 0. Texto livre que comece (inclusive
após espaços) por `=`, `+`, `-`, `@`, tabulação, CR ou variantes de largura total recebe `'` na frente (injeção de
fórmula); o dinheiro validado segue caminho próprio e não é alterado (−2,00 continua "-2,00").

CSV: UTF-8 com BOM, separador `;`, CRLF, contexto repetido em colunas de cada linha. XLSX: aba "Documentos" e aba
"Contexto", toda célula como texto (chave, CNPJ e dinheiro nunca viram número).
"""
import asyncio
import csv
import io
import tempfile
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import IO, Any

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell

from cbs.coverage import iso_z
from cbs.relatorios import (
    COLUNAS_VALOR,
    INDICADORES,
    ROTULO_COLUNA,
    SEM_ATRIBUTO,
    Documento,
    FiltroInvalido,
    Filtros,
    Percurso,
    Relatorio,
    aceita,
    atualizacao_doc,
    contexto,
    emissao_doc,
    indicador_da_visao,
    linhas_do_relatorio,
    serie_doc,
    validar_filtros,
    valor_coluna,
)
from cbs.relatorios_saldo import Acumulador, saldo_liquido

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
# Arquivo em memória até este tamanho; acima, o temporário vai para o disco (memória limitada em qualquer volume).
MEMORIA_ARQUIVO = 8 * 1024 * 1024
ORDENACOES_CONTINUAS = (None, "chave")  # ordens que o cursor da lista tipada entrega sem ordenar em memória
LOTE_LINHAS = 500  # SPEC 06H: documentos filtrados, montados e escritos por vez fora do event loop
# SPEC 05K: origem do parceiro; divergência entre níveis vai junto ("Recolhimento (diverge: SAP 99…)").
ORIGEM_PARCEIRO_ROTULO = {"RECOLHIMENTO": "Recolhimento (niFornecedor)", "SAP": "SAP",
                          "DERIVADO_DA_CHAVE": "Derivado da chave"}
SINAL_ROTULO = {"A_PAGAR": "A pagar (não é valor a recolher)", "SALDO_CREDOR_LIQUIDO": "Saldo credor líquido",
                "ZERO": "Zero"}
LIQUIDO_MOTIVO = {"SEM_DADO_DEBITOS": "sem documento de débito com valor",
                  "SEM_DADO_CREDITOS": "sem documento de crédito com valor",
                  "SEM_DADO_NOS_DOIS_FEEDS": "sem documento com valor nos dois feeds"}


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
        None if doc.parceiro is None else ORIGEM_PARCEIRO_ROTULO.get(doc.parceiro.origem, doc.parceiro.origem),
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
    if filtros.grupo_fornecedor:
        partes.append("fornecedor não identificado" if filtros.grupo_fornecedor == "NAO_IDENTIFICADO"
                      else f"fornecedor {filtros.grupo_fornecedor}")
    if filtros.idade_faixa:
        partes.append("sem idade" if filtros.idade_faixa == "SEM_IDADE"
                      else f"idade {filtros.idade_faixa.replace('_mais', ' dias ou mais').replace('_', ' a ')} dias"
                      .replace("mais dias", "mais"))
    if filtros.estagio_apropriacao:  # SPEC 05M
        partes.append({"SEM": "sem apropriação", "PARCIAL": "apropriação parcial", "TOTAL": "apropriação total",
                       "NAO_INFORMADO": "apropriação não informada"}[filtros.estagio_apropriacao])
    if filtros.somente_positivo:
        partes.append("somente valores positivos no indicador")
    if filtros.valor_campo:
        faixa = [f"≥ {texto_celula(Dinheiro(filtros.valor_min))}" if filtros.valor_min is not None else "",
                 f"≤ {texto_celula(Dinheiro(filtros.valor_max))}" if filtros.valor_max is not None else ""]
        partes.append(f"{ROTULO_COLUNA[filtros.valor_campo].lower()} {' e '.join(p for p in faixa if p)}")
    return "; ".join(partes) or "Sem filtros (período completo)"


def _saldo_contexto(saldo: dict[str, Any]) -> list[tuple[str, str]]:
    memoria = saldo["memoriaCalculo"]
    valor = (texto_celula(Dinheiro(Decimal(saldo["valor"]))) if saldo["valor"] is not None
             else f"Indisponível ({LIQUIDO_MOTIVO.get(saldo['motivo'], 'motivo não reconhecido')})")
    fora = memoria["documentosFora"]
    incluidos = memoria["documentosIncluidos"]
    documentos = (f"{incluidos['debitos']} de débito e {incluidos['creditos']} de crédito incluídos; fora: "
                  f"{fora['conflito']} em conflito, {fora['semValor']} sem valor, {fora['ambiguo']} ambíguos")
    return [
        (saldo["rotulo"], valor),
        ("Saldo líquido · sinal", SINAL_ROTULO.get(saldo["sinal"] or "", "Não se aplica")),
        ("Saldo líquido · fórmula", memoria["formula"]),
        ("Saldo líquido · cobertura", COBERTURA_ROTULO.get(memoria["cobertura"]["situacao"], "Não reconhecida")),
        ("Saldo líquido · documentos", documentos),
    ]


def _contexto(relatorio: Relatorio, visao: str, filtros: Filtros, indicador: str | None, ordenar: str | None,
              direcao: str, gerado_em: datetime, saldo: dict[str, Any] | None = None) -> list[tuple[str, str]]:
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
        *(_saldo_contexto(saldo) if saldo is not None else ()),
        ("Cálculo", "Calculado pela aplicação"), ("Aprovação fiscal", "Não aprovada"),
        ("Procedência Receita", ctx["procedencia"]["receita"]["rotulo"]),
        ("Procedência SAP", ctx["procedencia"]["sap"]["rotulo"]),
        ("Gerado em", iso_z(gerado_em)),
    ]


class Escritor:
    """Escreve o arquivo inteiro num temporário (memória até `MEMORIA_ARQUIVO`, depois disco) e só então o entrega.

    CSV: corpo primeiro (o contexto, que repete em cada linha, só é conhecido no fim do percurso), depois cabeçalho +
    contexto + corpo no arquivo final. XLSX: modo de escrita contínua do openpyxl, toda célula como texto."""

    def __init__(self, formato: str, cabecalho: list[str]):
        self.formato, self.cabecalho, self.documentos = formato, cabecalho, 0
        if formato == "csv":
            # Fechado em `finalizar` ou `descartar` (vive o percurso inteiro; não cabe num `with`).
            self._corpo: Any = tempfile.SpooledTemporaryFile(  # noqa: SIM115
                max_size=MEMORIA_ARQUIVO, mode="w+", newline="", encoding="utf-8")
            self._csv = csv.writer(self._corpo, delimiter=";", lineterminator="\r\n")
        else:
            self._livro = Workbook(write_only=True)
            self._docs = self._livro.create_sheet("Documentos")
            self._texto(self._docs, cabecalho)

    @staticmethod
    def _texto(folha: Any, valores: list[str]) -> None:
        celulas = []
        for valor in valores:
            celula = WriteOnlyCell(folha, value=valor)
            celula.data_type = "s"  # sempre texto: chave, CNPJ e dinheiro nunca viram número nem fórmula
            celula.number_format = "@"
            celulas.append(celula)
        folha.append(celulas)

    def linha(self, celulas: list[Celula]) -> None:
        textos = [texto_celula(c) for c in celulas]
        if self.formato == "csv":
            self._csv.writerow(textos)
        else:
            self._texto(self._docs, textos)
        self.documentos += 1

    def finalizar(self, ctx: list[tuple[str, str]]) -> IO[bytes]:
        saida: Any = tempfile.SpooledTemporaryFile(max_size=MEMORIA_ARQUIVO, mode="w+b")  # noqa: SIM115 - devolvido
        if self.formato == "csv":
            texto = io.TextIOWrapper(saida, encoding="utf-8-sig", newline="")
            writer = csv.writer(texto, delimiter=";", lineterminator="\r\n")
            writer.writerow([neutralizar(nome) for nome, _ in ctx] + self.cabecalho)
            fixos = [neutralizar(valor) for _, valor in ctx]
            self._corpo.seek(0)
            for linha in csv.reader(self._corpo, delimiter=";"):
                writer.writerow(fixos + linha)
            texto.flush()
            texto.detach()
            self._corpo.close()
        else:
            aba = self._livro.create_sheet("Contexto")
            self._texto(aba, ["Campo", "Valor"])
            for nome, valor in ctx:
                self._texto(aba, [neutralizar(nome), neutralizar(valor)])
            self._livro.save(saida)
        saida.seek(0)
        return saida

    def descartar(self) -> None:
        if self.formato == "csv":
            self._corpo.close()


def exportar(relatorio: Relatorio, visao: str, filtros: Filtros, indicador: str | None, ordenar: str | None,
             direcao: str, formato: str, gerado_em: datetime) -> tuple[bytes, int]:
    """Arquivo inteiro e a contagem de documentos. `FiltroInvalido` e `ExportacaoAcimaDoLimite` sobem ao chamador."""
    _recorte, escolhido, linhas = linhas_do_relatorio(relatorio, visao, filtros, indicador, ordenar, direcao)
    if len(linhas) > LIMITE_EXPORTACAO:
        raise ExportacaoAcimaDoLimite()
    com_indicador = escolhido is not None
    escritor = Escritor(formato, _colunas(visao, com_indicador))
    for doc, valor in linhas:
        escritor.linha(_linha(visao, doc, valor, com_indicador))
    saldo = saldo_liquido(relatorio.documentos, relatorio) if visao == "saldo" else None
    ctx = _contexto(relatorio, visao, filtros, None if escolhido is None else escolhido.id, ordenar, direcao,
                    gerado_em, saldo)
    with escritor.finalizar(ctx) as arquivo:
        return arquivo.read(), len(linhas)


async def exportar_continuo(percurso: Percurso, visao: str, filtros: Filtros, indicador: str | None,
                            ordenar: str | None, direcao: str, formato: str,
                            gerado_em: datetime) -> tuple[IO[bytes], int]:
    """SPEC 04E · S6: mesmo conjunto e mesmas linhas de `exportar`, sem teto e com memória limitada. Só para as ordens
    que o cursor entrega (`ORDENACOES_CONTINUAS`); sem ordenação escolhida, a ordem é a da chave de acesso (crescente).
    Devolve o arquivo (posicionado no início; o chamador fecha) e a contagem."""
    if ordenar not in ORDENACOES_CONTINUAS or percurso.direcao != (direcao if ordenar else "asc"):
        raise ValueError("ordenação fora do percurso contínuo")
    operacao = validar_filtros(visao, filtros)
    escolhido = indicador_da_visao(visao, indicador, operacao)
    if filtros.somente_positivo and escolhido is None:
        raise FiltroInvalido()  # SPEC 05K: "somente positivos" exige indicador (mesma regra da lista)
    com_indicador = escolhido is not None
    escritor = Escritor(formato, _colunas(visao, com_indicador))
    relatorio = percurso.relatorio
    acumulador = Acumulador()
    sem = dict.fromkeys(SEM_ATRIBUTO, 0)

    def escrever(lote: list[Documento]) -> None:
        """Numa thread; um lote por vez (o `await` abaixo serializa), então escritor e acumuladores não disputam."""
        for doc in lote:
            acumulador.adicionar(doc)  # o saldo líquido é do período inteiro: antes dos filtros da tabela
            if not aceita(visao, filtros, operacao, doc, sem, relatorio.corte):
                continue
            valor = None if escolhido is None else escolhido.valor(doc)
            if escolhido is not None and (valor is None or (filtros.somente_positivo and valor <= 0)):
                continue
            escritor.linha(_linha(visao, doc, valor, com_indicador))

    pendentes: list[Documento] = []
    try:
        async for doc in percurso.documentos():
            pendentes.append(doc)
            if len(pendentes) >= LOTE_LINHAS:
                lote, pendentes = pendentes, []
                await asyncio.to_thread(escrever, lote)
        await asyncio.to_thread(escrever, pendentes)
        saldo = acumulador.resultado(relatorio) if visao == "saldo" else None
        ctx = _contexto(relatorio, visao, filtros, None if escolhido is None else escolhido.id, "chave",
                        percurso.direcao, gerado_em, saldo)
        return await asyncio.to_thread(escritor.finalizar, ctx), escritor.documentos
    except BaseException:
        escritor.descartar()
        raise
