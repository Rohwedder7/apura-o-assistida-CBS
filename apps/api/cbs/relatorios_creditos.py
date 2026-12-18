"""Créditos por fornecedor, por idade e evolução por PA (SPEC 05K). Módulo puro: sem rede, banco ou relógio.

Regras NAO_APROVADA pelo Fiscal (revisáveis; o Fiscal aceitou seguir as recomendações):
- Só entradas com algum valor > 0 (`elegivel`); documento em conflito não tem registro e fica fora. Agregação sobre os
  MESMOS documentos do relatório (`filtrar`, leituras eav e tipado), com os filtros atuais da visão Créditos.
- Grupo = CNPJ de 14 posições do fornecedor identificado (recolhimento -> SAP -> chave) ou NAO_IDENTIFICADO; sem nome.
- % de apropriação = Σ apropriado ÷ Σ apurado dos mesmos documentos (apurado 0 = None, "Não informado"); participação =
  a apropriar do grupo ÷ total a apropriar do recorte; percentuais com 2 casas e ROUND_HALF_UP.
- Disponível = saldo credor; pendente = a apropriar; suspenso, inapropriável, prescrito e inutilizável são devolvidos
  separados e nunca somados entre si. Σ grupos (todas as páginas) = totais; Σ faixas + sem idade = total da base.
- Idade = corte do contexto − menor emissão em dias civis de Brasília; sem emissão ou após o corte = "Sem idade".
- Nunca presume inadimplência: idade e pendência são fatos do retorno da Receita, não juízo sobre o fornecedor.
"""
import os
from collections import defaultdict
from collections.abc import Iterable, Mapping
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from itertools import pairwise
from typing import Any

from cbs.coverage import iso_z
from cbs.relatorios import (
    INDICADORES,
    LIMITES_IDADE_PADRAO,
    MEDIDAS_GRUPO,
    NAO_IDENTIFICADO,
    SEM_IDADE,
    ZERO,
    Documento,
    FiltroInvalido,
    Filtros,
    Relatorio,
    elegivel,
    faixa_do_documento,
    faixas,
    filtrar,
    grupo_fornecedor,
)
from cbs.relatorios_saldo import cobertura_receita

__all__ = ["evolucao", "faixas", "fornecedores", "idade", "limites_idade"]

AGING_ENV = "CBS_AGING_FAIXAS"
CEM = Decimal(100)
CENTAVO = Decimal("0.01")
ORDENACOES_FORNECEDOR = {
    "a_apropriar": "aApropriar", "saldo_credor": "saldoCredor", "apurado": "apurado", "apropriado": "apropriado",
    "percentual": "percentualApropriacao", "documentos": "documentos", "cnpj": "grupo",
}
BASES_IDADE = {"saldo_credor": "CREDITO_SALDO", "a_apropriar": "CREDITO_A_APROPRIAR"}
REGRAS = {
    "identificacao": "RECOLHIMENTO > SAP > DERIVADO_DA_CHAVE",
    "percentualApropriacao": "Σ apropriado ÷ Σ apurado dos mesmos documentos × 100",
    "participacaoPendencias": "a apropriar do grupo ÷ total a apropriar do recorte × 100",
    "arredondamento": "2 casas, ROUND_HALF_UP",
    "elegibilidade": "Entradas com algum valor > 0; documento em conflito fora",
    "aprovacaoFiscal": "NAO_APROVADA",
}


def limites_idade(env: Mapping[str, str] | None = None) -> tuple[int, ...]:
    """`CBS_AGING_FAIXAS` (padrão 15,30,60,90): inteiros positivos estritamente crescentes. Inválida = ValueError
    (o boot da API falha em vez de adivinhar as faixas)."""
    texto = (os.environ if env is None else env).get(AGING_ENV)
    if texto is None:
        return LIMITES_IDADE_PADRAO
    partes = [parte.strip() for parte in texto.split(",")]
    if not partes or len(partes) > 12 or not all(parte.isdigit() and len(parte) <= 5 for parte in partes):
        raise ValueError(f"{AGING_ENV} aceita inteiros positivos crescentes separados por vírgula")
    limites = tuple(int(parte) for parte in partes)
    if limites[0] < 1 or any(b <= a for a, b in pairwise(limites)):
        raise ValueError(f"{AGING_ENV} aceita inteiros positivos crescentes separados por vírgula")
    return limites


def _txt(valor: Decimal | None) -> str | None:
    if valor is None:
        return None
    quantizado = valor.quantize(CENTAVO, rounding=ROUND_HALF_UP)
    return f"{ZERO if quantizado.is_zero() else quantizado:f}"


def _percentual(numerador: Decimal | None, denominador: Decimal | None) -> str | None:
    if numerador is None or denominador is None or denominador == ZERO:
        return None
    return _txt(numerador * CEM / denominador)


class _Soma:
    """Σ por medida sobre documentos; None quando nenhum documento informa a medida (ausência nunca vira zero)."""

    def __init__(self) -> None:
        self.valores: dict[str, Decimal | None] = {campo: None for campo, _ in MEDIDAS_GRUPO}
        self.documentos = 0

    def adicionar(self, doc: Documento) -> None:
        self.documentos += 1
        for campo, metrica in MEDIDAS_GRUPO:
            estagio = doc.estagios.get(metrica)
            if estagio is not None:
                self.valores[campo] = (self.valores[campo] or ZERO) + estagio[0]

    def saida(self, total_a_apropriar: Decimal | None) -> dict[str, Any]:
        return {
            "documentos": self.documentos, **{campo: _txt(valor) for campo, valor in self.valores.items()},
            "percentualApropriacao": _percentual(self.valores["apropriado"], self.valores["apurado"]),
            "participacaoPendencias": _percentual(self.valores["aApropriar"], total_a_apropriar),
        }


def _recorte_creditos(relatorio: Relatorio, filtros: Filtros) -> list[Documento]:
    return [doc for doc in filtrar(relatorio, "creditos", filtros).docs if elegivel(doc)]


def _ordenar(grupos: list[dict[str, Any]], ordenar: str, direcao: str) -> list[dict[str, Any]]:
    campo = ORDENACOES_FORNECEDOR[ordenar]
    base = sorted(grupos, key=lambda g: g["grupo"])  # desempate pelo CNPJ (estável nas duas direções)
    if campo == "grupo":
        return base if direcao == "asc" else list(reversed(base))

    def chave(grupo: dict[str, Any]) -> Decimal | int:
        valor = grupo[campo]
        return valor if isinstance(valor, int) else Decimal(valor)

    com = [g for g in base if g[campo] is not None]
    sem = [g for g in base if g[campo] is None]
    com.sort(key=chave, reverse=direcao == "desc")
    return com + sem


def fornecedores(relatorio: Relatorio, filtros: Filtros, ordenar: str | None = None, direcao: str = "desc",
                 pagina: int = 1, tamanho: int = 25) -> dict[str, Any]:
    """Grupos por fornecedor do recorte inteiro, ordenados e paginados; `totais` do recorte inteiro."""
    ordenar = ordenar or "a_apropriar"
    if ordenar not in ORDENACOES_FORNECEDOR or direcao not in ("asc", "desc") or pagina < 1 or tamanho < 1:
        raise FiltroInvalido()
    docs = _recorte_creditos(relatorio, filtros)
    total = _Soma()
    por_grupo: dict[str, list[Documento]] = defaultdict(list)
    for doc in docs:
        total.adicionar(doc)
        por_grupo[grupo_fornecedor(doc)].append(doc)
    total_a_apropriar = total.valores["aApropriar"]
    grupos: list[dict[str, Any]] = []
    for grupo, membros in por_grupo.items():
        soma = _Soma()
        motivos: dict[str, int] = defaultdict(int)
        for doc in membros:
            soma.adicionar(doc)
            if doc.parceiro is None:
                motivos[doc.parceiro_motivo or "SEM_MOTIVO"] += 1
        grupos.append({
            "grupo": grupo,
            "origens": sorted({doc.parceiro.origem for doc in membros if doc.parceiro is not None}),
            "divergentes": sum(1 for doc in membros if doc.parceiro is not None and doc.parceiro.divergencias),
            "motivos": dict(sorted(motivos.items())), **soma.saida(total_a_apropriar),
        })
    ordenados = _ordenar(grupos, ordenar, direcao)
    paginas = max(1, -(-len(ordenados) // tamanho))
    inicio = (pagina - 1) * tamanho
    return {
        "total": len(ordenados), "pagina": pagina, "tamanho": tamanho, "totalPaginas": paginas,
        "ordenacao": {"campo": ordenar, "direcao": direcao},
        "identificacao": {"recolhimentos": relatorio.vinculos.situacao},
        "totais": total.saida(total_a_apropriar), "grupos": ordenados[inicio:inicio + tamanho],
        "naoIdentificado": NAO_IDENTIFICADO, "regras": dict(REGRAS),
    }


def idade(relatorio: Relatorio, filtros: Filtros, limites: tuple[int, ...]) -> dict[str, Any]:
    """Faixas de idade por base (saldo credor e a apropriar); só documentos com valor > 0 na base."""
    docs = [doc for doc in filtrar(relatorio, "creditos", filtros).docs if doc.operacao == "entrada"]
    definicao = faixas(limites)
    bases: dict[str, Any] = {}
    for nome, metrica in BASES_IDADE.items():
        valores: dict[str, Decimal] = {}
        contagem: dict[str, int] = defaultdict(int)
        for doc in docs:
            estagio = doc.estagios.get(metrica)
            if estagio is None or estagio[0] <= ZERO:
                continue
            faixa = faixa_do_documento(doc, relatorio.corte, limites)
            valores[faixa] = valores.get(faixa, ZERO) + estagio[0]
            contagem[faixa] += 1
        total = sum(valores.values(), ZERO) if valores else None
        bases[nome] = {
            "indicador": next(i.id for i in INDICADORES.values() if i.metrica == metrica),
            "total": _txt(total), "documentos": sum(contagem.values()),
            "faixas": [{"id": ident, "de": de, "ate": ate, "valor": _txt(valores.get(ident)),
                        "documentos": contagem[ident]} for ident, de, ate in definicao],
            "semIdade": {"valor": _txt(valores.get(SEM_IDADE)), "documentos": contagem[SEM_IDADE]},
        }
    return {
        "dataBase": "EMISSAO", "referencia": iso_z(relatorio.corte), "fuso": "America/Sao_Paulo",
        "faixas": [{"id": ident, "de": de, "ate": ate} for ident, de, ate in definicao], "bases": bases,
        "origemCalculo": "CALCULADO_PELA_APLICACAO", "aprovacaoFiscal": "NAO_APROVADA",
    }


def _linha_evolucao(pa: str, relatorio: Relatorio | None) -> dict[str, Any]:
    if relatorio is None:
        return {"pa": pa, "situacao": "sem_dados", "apurado": None, "apropriado": None, "aApropriar": None,
                "saldoCredor": None, "percentualApropriacao": None, "documentos": 0, "cobertura": None}
    soma = _Soma()
    for doc in relatorio.documentos:
        if doc.operacao == "entrada" and doc.registros:
            soma.adicionar(doc)
    cobertura = cobertura_receita(relatorio)
    return {"pa": pa, "situacao": "com_dados", "apurado": _txt(soma.valores["apurado"]),
            "apropriado": _txt(soma.valores["apropriado"]), "aApropriar": _txt(soma.valores["aApropriar"]),
            "saldoCredor": _txt(soma.valores["saldoCredor"]),
            "percentualApropriacao": _percentual(soma.valores["apropriado"], soma.valores["apurado"]),
            "documentos": soma.documentos, "cobertura": {"situacao": cobertura["entrada"]["situacao"],
                                                          "motivos": cobertura["entrada"]["motivos"]}}


def evolucao(itens: Iterable[tuple[str, Relatorio | None]], corte: datetime, ambiente: str) -> dict[str, Any]:
    """Uma linha por PA no MESMO corte de conhecimento; sem total entre PAs (cada PA é um estoque próprio)."""
    linhas = [_linha_evolucao(pa, rel) for pa, rel in itens]
    return {
        "corte": iso_z(corte), "ambiente": ambiente, "pas": linhas,
        "limitacoes": ["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS"],
        "origemCalculo": "CALCULADO_PELA_APLICACAO", "aprovacaoFiscal": "NAO_APROVADA",
        "regras": {"percentualApropriacao": REGRAS["percentualApropriacao"], "arredondamento": REGRAS["arredondamento"]},
    }
