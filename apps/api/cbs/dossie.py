"""Planilha de uma execução da conciliação (SPEC 05B-1 e 05B-2). Módulo puro: sem rede, banco ou relógio.

- Abas "Resultados" (uma linha por documento e métrica), "Itens" (a composição de cada um) e "Contexto" (o que identifica a
  execução, a cobertura, a ponte e o fechamento).
- `montar` confere antes de escrever: linhas, situações e somas comparáveis precisam ser as da execução. A soma segue a ponte
  (só os status elegíveis): resultado ambíguo pode ter valor de um lado e fica fora dela.
- Com `situacao`, a execução inteira é conferida antes e só então filtrada: o arquivo traz os resultados daquela situação, com
  os itens e aceites deles, e o Contexto separa os totais do arquivo dos totais da execução. Situação fora da ponte: "Não somado".
- Dinheiro é célula numérica com duas casas, gravada com os dígitos do valor decimal, sem passar por float. Acima de 15 dígitos
  o Excel arredondaria: vai como texto. Chave e identificadores são texto. Ausente é "Não informado", nunca 0.
- Só aparece o aceite válido, que vem pronto em `RevisaoOut.ressalvas` (na execução fechada, a revisão congelada). Análise e
  proposta pendente ficam fora. "Não se aplica": o resultado não é uma diferença, e o fechamento não pede aceite para ele.
- Nada aqui muda valor, status ou hash. O arquivo não é aprovação fiscal.
"""
import io
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

from cbs.conciliacao_runs import FindingOut, RunOut
from cbs.coverage import iso_z
from cbs.fechamentos import Ressalva, RevisaoOut
from cbs.motor_debitos import ELEGIVEIS, ZERO, Status
from cbs.relatorios_exportacao import AMBIENTE_ROTULO, Celula, Dinheiro, texto_celula

DIFERENCAS = ELEGIVEIS - {Status.CONCILIADO}
MAX_DIGITOS = 15
FORMATO_DINHEIRO = "#,##0.00"
LARGURA = 20  # em caracteres: com a largura padrão, o Excel mostraria #### no lugar de um valor grande

STATUS_ROTULO = {
    Status.CONCILIADO: "Conciliado", Status.DIVERGENTE: "Divergente", Status.DENTRO_DA_TOLERANCIA: "Dentro da tolerância",
    Status.SO_RECEITA: "Só Receita", Status.SO_SAP: "Só SAP", Status.AMBIGUO: "Ambíguo",
    Status.COBERTURA_PENDENTE: "Cobertura pendente", Status.NAO_COMPARAVEL: "Não comparável",
}
MOTIVO_ROTULO = {
    "COBERTURA_NAO_COMPROVADA": "Cobertura não comprovada", "ITEM_REPETIDO": "Item repetido na evidência",
    "MULTIPLOS_FATOS_RFB": "Mais de um registro da Receita para o mesmo documento",
    "MULTIPLOS_ITENS_SEM_REGRA_N1": "Mais de um item do SAP sem regra de agregação",
    "METRICA_SEM_EQUIVALENCIA": "Métrica sem equivalência", "NATUREZA_SEM_EQUIVALENCIA": "Natureza sem equivalência",
    "CHAVE_FORA_DO_FORMATO_44": "Chave da Receita fora do formato de 44 dígitos",
}
LADO_ROTULO = {"RFB": "Receita", "SAP": "SAP"}
EVIDENCIA_ROTULO = {"SINTETICA_SOFTWARE": "Sintética, de software", "DADOS_GRAVADOS": "Dados gravados"}
COBERTURA_ROTULO = {"INJETADA": "Injetada junto com a evidência sintética", "DERIVADA": "Derivada dos dados gravados"}
SITUACAO_ROTULO = {"ABERTA": "Aberta", "FECHADA": "Fechada", "FECHADA_COM_RESSALVAS": "Fechada com ressalvas"}

COLUNAS_RESULTADOS = (
    "Ordinal", "Situação", "Motivo", "Lado observado", "Chave", "PA", "Natureza", "Modelo", "Origem", "Métrica", "Receita", "SAP",
    "SAP − Receita", "Efeito na ponte", "Tratativa", "Proposta por", "Justificativa", "Evidência", "Aceita por", "Parecer",
    "Aceita em")
COLUNAS_ITENS = ("Ordinal", "Chave", "Lado", "Item", "Valor")

Valor = Celula | int


class ConferenciaDivergente(Exception):
    """O que foi lido não fecha com a execução: não há arquivo."""


@dataclass(frozen=True)
class Dossie:
    run: RunOut
    resultados: list[FindingOut]
    revisao: RevisaoOut
    gerado_por: str
    gerado_em: datetime
    situacao: Status | None = None

    def filtrados(self) -> list[FindingOut]:
        return [item for item in self.resultados if self.situacao in (None, item.status)]


def quantidade_de_diferencas(run: RunOut) -> int:
    """Resultados que pedem justificativa, pelas contagens gravadas na execução."""
    return sum(run.contagens.porStatus.get(status, 0) for status in DIFERENCAS)


def _soma(valores: Iterable[str | None]) -> Decimal:
    return sum((Decimal(valor) for valor in valores if valor is not None), ZERO)


def conferir(dossie: Dossie) -> None:
    run, resultados, revisao = dossie.run, dossie.resultados, dossie.revisao
    comparaveis = [item for item in resultados if item.status in ELEGIVEIS]
    diferencas = {item.id for item in resultados if item.status in DIFERENCAS}
    if not (
        [item.ordinal for item in resultados] == list(range(1, run.findingCount + 1))
        and Counter(item.status for item in resultados) == Counter(run.contagens.porStatus)
        and _soma(item.sap for item in comparaveis) == Decimal(run.ponte.totalSap)
        and _soma(item.rfb for item in comparaveis) == Decimal(run.ponte.totalRfb)
        and revisao.hashResultado == run.resultHash
        and {str(ressalva.resultadoId) for ressalva in revisao.ressalvas} <= diferencas
    ):
        raise ConferenciaDivergente


def _dinheiro(valor: str | None) -> Dinheiro | None:
    return None if valor is None else Dinheiro(Decimal(valor))


def _linha(item: FindingOut, aceite: Ressalva | None) -> list[Valor]:
    if aceite is not None:
        tratativa: list[Valor] = ["Aceita", aceite.propostaPor, aceite.justificativa, aceite.evidencia, aceite.aceitaPor,
                                  aceite.parecer, iso_z(aceite.aceitaEm)]
    else:
        tratativa = ["Sem aceite" if item.status in DIFERENCAS else "Não se aplica", *[None] * 6]
    return [
        item.ordinal, STATUS_ROTULO[item.status], MOTIVO_ROTULO.get(item.motivo or "", item.motivo),
        LADO_ROTULO.get(item.ladoObservado or ""), item.chave, item.pa, item.natureza, item.modelo, item.origem, item.metrica,
        _dinheiro(item.rfb), _dinheiro(item.sap), _dinheiro(item.delta), _dinheiro(item.efeitoPonte), *tratativa]


def _itens(resultados: list[FindingOut]) -> Iterator[list[Valor]]:
    for item in resultados:
        for lado, partes in (("RFB", item.composicao.rfb), ("SAP", item.composicao.sap)):
            for parte in partes:
                yield [item.ordinal, item.chave, LADO_ROTULO[lado], parte.itemId, _dinheiro(parte.valor)]


def _sim(valor: bool) -> str:
    return "Sim" if valor else "Não"


def _somado(situacao: Status, valores: list[str | None]) -> Valor:
    """Soma do filtro como na tela: fora da ponte não se soma; sem nenhum valor é ausência, e não zero."""
    if situacao not in ELEGIVEIS:
        return "Não somado"
    return Dinheiro(_soma(valores)) if any(valor is not None for valor in valores) else None


def _totais_do_arquivo(situacao: Status, itens: list[FindingOut]) -> list[list[Valor]]:
    return [["Neste arquivo · " + campo, valor] for campo, valor in (
        ("Resultados", len(itens)),
        ("Itens da Receita", sum(len(item.composicao.rfb) for item in itens)),
        ("Itens do SAP", sum(len(item.composicao.sap) for item in itens)),
        ("Receita", _somado(situacao, [item.rfb for item in itens])),
        ("SAP", _somado(situacao, [item.sap for item in itens])),
        ("Efeito na ponte", _somado(situacao, [item.efeitoPonte for item in itens])))]


def _totais_da_execucao(run: RunOut) -> list[list[Valor]]:
    ponte = run.ponte
    return [
        ["Resultados", run.findingCount],
        *(["Resultados · " + rotulo, run.contagens.porStatus.get(status, 0)] for status, rotulo in STATUS_ROTULO.items()),
        ["Itens da Receita", run.rfbItems], ["Itens do SAP", run.sapItems],
        ["Total SAP comparável", _dinheiro(ponte.totalSap)], ["Total Receita comparável", _dinheiro(ponte.totalRfb)],
        ["Diferença (SAP − Receita)", _dinheiro(ponte.diferencaTotais)], ["Diferenças dos pares", _dinheiro(ponte.somaDeltasPares)],
        ["Só no SAP", _dinheiro(ponte.somaSoSap)], ["Só na Receita", _dinheiro(ponte.somaSoReceita)],
        ["Ponte fecha", _sim(ponte.fecha)],
    ]


def _filtro_e_totais(dossie: Dossie) -> list[list[Valor]]:
    execucao = _totais_da_execucao(dossie.run)
    if dossie.situacao is None:
        return [["Filtros", "Nenhum"], *execucao]
    return [["Filtros", "Situação: " + STATUS_ROTULO[dossie.situacao]],
            *_totais_do_arquivo(dossie.situacao, dossie.filtrados()),
            *([f"Execução inteira · {campo}", valor] for campo, valor in execucao)]


def _contexto(dossie: Dossie) -> list[list[Valor]]:
    run, revisao, fechamento = dossie.run, dossie.revisao, dossie.revisao.fechamento
    return [
        ["Ambiente", AMBIENTE_ROTULO[run.environment]], ["Matriz (raiz do CNPJ)", run.baseCnpj], ["Período de apuração", run.pa],
        ["Corte", iso_z(run.corte)], ["Execução", run.id], ["Registrada em", iso_z(run.createdAt)],
        ["Tipo de evidência", EVIDENCIA_ROTULO[run.evidenceKind]], ["Origem da cobertura", COBERTURA_ROTULO[run.coverageOrigin]],
        ["Relatório parcial", _sim(revisao.relatorioParcial)],
        ["Layout", run.layout], ["Regra", run.regraVersao], ["Tolerância", _dinheiro(run.tolerancia)],
        ["Agregação", "; ".join(f"{metrica}: {regra}" for metrica, regra in run.agregacao.items()) or "Nenhuma"],
        ["Hash do resultado", run.resultHash], ["Hash da entrada", run.inputSha256], ["Chave da execução", run.runKeySha256],
        *_filtro_e_totais(dossie),
        ["Situação do fechamento", SITUACAO_ROTULO[revisao.situacao]],
        ["Motivo do fechamento", fechamento and fechamento.motivo], ["Fechada por", fechamento and fechamento.autorNome],
        ["Fechada em", fechamento and iso_z(fechamento.fechadoEm)],
        ["Versão das tratativas", revisao.versao],
        ["Justificativas neste arquivo", "Só as aceitas para os mesmos valores. Análises e propostas sem aceite não são exportadas."],
        ["Aprovação fiscal", "Não aprovada"], ["Gerado em", iso_z(dossie.gerado_em)], ["Gerado por", dossie.gerado_por],
    ]


def _celula(folha: Any, valor: Valor) -> WriteOnlyCell:
    """O tipo é sempre explícito: o openpyxl leria "=1+1" como fórmula e arredondaria um Decimal ao gravar."""
    tipo, formato = "s", "@"
    if isinstance(valor, int):
        texto, tipo, formato = str(valor), "n", "0"
    else:
        texto = ILLEGAL_CHARACTERS_RE.sub("\ufffd", texto_celula(valor))
        if isinstance(valor, Dinheiro) and sum(map(str.isdigit, texto.lstrip("-0,"))) <= MAX_DIGITOS:
            texto, tipo, formato = texto.replace(",", "."), "n", FORMATO_DINHEIRO
    celula = WriteOnlyCell(folha, value=texto)
    celula.data_type, celula.number_format = tipo, formato
    return celula


def _aba(livro: Workbook, nome: str, cabecalho: Iterable[str], linhas: Iterable[Iterable[Valor]]) -> None:
    folha = livro.create_sheet(nome)
    folha.sheet_format.defaultColWidth = LARGURA
    folha.freeze_panes = "A2"
    for linha in (cabecalho, *linhas):
        folha.append([_celula(folha, valor) for valor in linha])


def montar(dossie: Dossie) -> bytes:
    """Arquivo inteiro, ou `ConferenciaDivergente`."""
    conferir(dossie)
    resultados = dossie.filtrados()
    aceites = {str(ressalva.resultadoId): ressalva for ressalva in dossie.revisao.ressalvas}
    livro = Workbook(write_only=True)
    _aba(livro, "Resultados", COLUNAS_RESULTADOS, (_linha(item, aceites.get(item.id)) for item in resultados))
    _aba(livro, "Itens", COLUNAS_ITENS, _itens(resultados))
    _aba(livro, "Contexto", ("Campo", "Valor"), _contexto(dossie))
    saida = io.BytesIO()
    livro.save(saida)
    return saida.getvalue()
