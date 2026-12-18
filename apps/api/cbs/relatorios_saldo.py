"""Saldo líquido (SPEC 04E · S4) e posição por competência (S5). Módulo puro: sem rede, banco ou relógio.

Decisão do Fiscal adotada em 2026-12-17 (revisável; `aprovacaoFiscal = NAO_APROVADA`):
- saldo líquido = Σ saldoDevedor (documentos de débito) − Σ naoUtilizado.saldoCredor (documentos de crédito), sobre os
  MESMOS documentos do relatório (mesma versão vigente e mesmo corte). Pagamentos, extinto e DARF não são descontados
  de novo; pedidoRessarcimento fica fora; documento em conflito de versão sai inteiro; sem DARF.
- Positivo = a pagar; negativo = saldo credor líquido. Não é valor a recolher.
- Cobertura incompleta: o líquido é mostrado quando há dado nos dois feeds, com aviso e memória de cálculo; fica
  `indisponivel` (com motivo) só quando um feed não tem documento algum com valor; nunca um lado sozinho como total e
  ausência nunca vira zero.
- O líquido é do PERÍODO inteiro: os filtros da tabela não se aplicam a ele.

Posição por competência: para cada PA, estoque (saldo devedor, saldo credor e saldo líquido no corte) e movimento
(débito e crédito apurados no PA), lado a lado e nunca somados entre si nem entre PAs; sem linha de total.
"""
from collections.abc import Iterable
from datetime import datetime
from decimal import Decimal
from typing import Any

from cbs.coverage import iso_z
from cbs.relatorios import INDICADORES, NATUREZA, Documento, Relatorio, procedencia_receita
from cbs.relatorios_metricas import METRICAS, MOTOR_VERSAO

ID = "saldo_liquido"
ROTULO = METRICAS[ID].nome
PARCELA = {"saida": "debito_saldo", "entrada": "credito_saldo"}
MOVIMENTO = {"saida": "debito_apurado", "entrada": "credito_apurado"}
CAMPOS_OFICIAIS = [INDICADORES["debito_saldo"].campo, INDICADORES["credito_saldo"].campo]
MAX_PAS_POSICAO = 12
ZERO = Decimal("0.00")


def _txt(valor: Decimal | None) -> str | None:
    if valor is None:
        return None
    quantizado = valor.quantize(Decimal("0.01"))
    return f"{ZERO if quantizado.is_zero() else quantizado:f}"


def _sinal(valor: Decimal | None) -> str | None:
    if valor is None:
        return None
    return "A_PAGAR" if valor > 0 else "SALDO_CREDOR_LIQUIDO" if valor < 0 else "ZERO"


class Acumulador:
    """Acumula documento a documento (memória constante): serve ao relatório inteiro e à exportação contínua."""

    def __init__(self) -> None:
        self.somas = {"saida": ZERO, "entrada": ZERO}
        self.incluidos = {"saida": 0, "entrada": 0}
        self.movimento: dict[str, Decimal | None] = {"saida": None, "entrada": None}
        self.fora = {"conflito": 0, "semValor": 0, "ambiguo": 0}
        self.ressalva = False

    def adicionar(self, doc: Documento) -> None:
        apurado = INDICADORES[MOVIMENTO[doc.operacao]].valor(doc)
        if apurado is not None:
            self.movimento[doc.operacao] = (self.movimento[doc.operacao] or ZERO) + apurado
        valor = INDICADORES[PARCELA[doc.operacao]].valor(doc)
        if valor is not None:
            self.somas[doc.operacao] += valor
            self.incluidos[doc.operacao] += 1
            self.ressalva = self.ressalva or doc.ressalva_receita
        elif doc.apuracao.motivo == "CONFLITO_VERSAO":
            self.fora["conflito"] += 1
        elif doc.apuracao.status == "ambiguo":
            self.fora["ambiguo"] += 1
        else:
            self.fora["semValor"] += 1

    def parcela(self, operacao: str) -> Decimal | None:
        """Σ da parcela; None quando nenhum documento da operação tem valor (ausência nunca vira zero)."""
        return self.somas[operacao] if self.incluidos[operacao] else None

    def valor(self) -> tuple[Decimal | None, str | None]:
        debitos, creditos = self.incluidos["saida"], self.incluidos["entrada"]
        if not debitos and not creditos:
            return None, "SEM_DADO_NOS_DOIS_FEEDS"
        if not debitos:
            return None, "SEM_DADO_DEBITOS"
        if not creditos:
            return None, "SEM_DADO_CREDITOS"
        return self.somas["saida"] - self.somas["entrada"], None

    def resultado(self, relatorio: Relatorio) -> dict[str, Any]:
        valor, motivo = self.valor()
        cobertura = cobertura_receita(relatorio)
        return {
            "id": ID, "rotulo": ROTULO, "valor": _txt(valor),
            "situacao": "indisponivel" if valor is None else "disponivel", "motivo": motivo, "sinal": _sinal(valor),
            "avisos": [] if cobertura["situacao"] == "COMPLETA" else ["COBERTURA_INCOMPLETA"],
            "ressalvas": ["INCLUI_REGISTROS_SEM_REGRA"] if self.ressalva else [],
            "origemCalculo": "CALCULADO_PELA_APLICACAO", "valorARecolher": False,
            "memoriaCalculo": self.memoria(relatorio, cobertura),
        }

    def memoria(self, relatorio: Relatorio, cobertura: dict[str, Any]) -> dict[str, Any]:
        item = METRICAS[ID]
        return {
            "indicadorId": ID, "formula": item.formula, "camposOficiais": list(CAMPOS_OFICIAIS),
            "escopo": {"ambiente": relatorio.ambiente, "pa": relatorio.pa, "abrangencia": "PERIODO_COMPLETO"},
            "corte": iso_z(relatorio.corte), "versaoDoMotor": MOTOR_VERSAO, "cobertura": cobertura,
            "documentosIncluidos": {"debitos": self.incluidos["saida"], "creditos": self.incluidos["entrada"]},
            "documentosFora": dict(self.fora),
            "parcelas": [{"medida": PARCELA[op], "valor": _txt(self.parcela(op))} for op in ("saida", "entrada")],
            "rotulo": ROTULO, "aprovacaoFiscal": item.aprovacao_fiscal, "limitacao": item.limitacao,
        }


def cobertura_receita(relatorio: Relatorio) -> dict[str, Any]:
    lados = {op: relatorio.cobertura["receita"][NATUREZA[op]] for op in ("entrada", "saida")}
    return {
        "situacao": "COMPLETA" if all(c.situacao == "COMPLETA" for c in lados.values()) else "INCOMPLETA",
        **{op: {"situacao": c.situacao, "motivos": list(c.motivos)} for op, c in lados.items()},
    }


def saldo_liquido(documentos: Iterable[Documento], relatorio: Relatorio) -> dict[str, Any]:
    """Saldo líquido do período sobre todos os documentos do relatório (nunca o recorte filtrado da tabela)."""
    acumulador = Acumulador()
    for doc in documentos:
        acumulador.adicionar(doc)
    return acumulador.resultado(relatorio)


def _linha(pa: str, relatorio: Relatorio | None) -> dict[str, Any]:
    if relatorio is None:
        return {"pa": pa, "situacao": "sem_dados",
                "estoque": {"debitoSaldo": None, "creditoSaldo": None, "saldoLiquido": {
                    "valor": None, "situacao": "indisponivel", "motivo": "SEM_DADO_NOS_DOIS_FEEDS", "sinal": None}},
                "movimento": {"debitoApurado": None, "creditoApurado": None},
                "cobertura": None, "memoriaCalculo": None}
    acumulador = Acumulador()
    for doc in relatorio.documentos:
        acumulador.adicionar(doc)
    liquido = acumulador.resultado(relatorio)
    return {
        "pa": pa, "situacao": "com_dados",
        "estoque": {"debitoSaldo": _txt(acumulador.parcela("saida")),
                    "creditoSaldo": _txt(acumulador.parcela("entrada")),
                    "saldoLiquido": {k: liquido[k] for k in ("valor", "situacao", "motivo", "sinal")}},
        "movimento": {"debitoApurado": _txt(acumulador.movimento["saida"]),
                      "creditoApurado": _txt(acumulador.movimento["entrada"])},
        "cobertura": liquido["memoriaCalculo"]["cobertura"], "memoriaCalculo": liquido["memoriaCalculo"],
    }


def posicao(itens: Iterable[tuple[str, Relatorio | None]], corte: datetime, ambiente: str) -> dict[str, Any]:
    """Posição por competência: uma linha por PA no MESMO corte; sem total (estoque e movimento nunca somados)."""
    linhas = [_linha(pa, rel) for pa, rel in itens]
    if any(rel_corte is not None and rel_corte != iso_z(corte)
           for rel_corte in (linha["memoriaCalculo"] and linha["memoriaCalculo"]["corte"] for linha in linhas)):
        raise ValueError("posição com PAs em cortes diferentes")
    return {
        "corte": iso_z(corte), "pas": linhas, "procedencia": procedencia_receita(ambiente),
        "limitacoes": ["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS"],
        "regras": {"estoqueEMovimento": "NUNCA_SOMADOS", "entrePAs": "SEM_ACUMULO", "paiEFilho": "SEM_DUPLA_CONTAGEM"},
        "origemCalculo": "CALCULADO_PELA_APLICACAO", "aprovacaoFiscal": "NAO_APROVADA",
        "formula": METRICAS["posicao_competencia"].formula, "limitacao": METRICAS["posicao_competencia"].limitacao,
    }
