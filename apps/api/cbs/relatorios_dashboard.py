"""Dashboards (SPEC 05M). Módulo puro: sem rede, banco ou relógio. Todo número sai daqui em `Decimal` (texto com 2
casas); a web não soma dinheiro.

Regras NAO_APROVADA pelo Fiscal (revisáveis):
- KPI = indicador: cada valor da série é `INDICADORES[id].valor` somado sobre os documentos do PA (a mesma função do
  /resumo e do rodapé de /documentos); ausência = None, nunca 0,00. Movimento e estoque nunca somados; sem total entre PAs.
- Comparação com o mês de calendário anterior: delta só com os dois valores; percentual = delta ÷ |anterior| × 100
  (2 casas, HALF_UP), None com anterior zero ou ausente.
- Estágio da apropriação (`cbs.relatorios.estagio_apropriacao`): SEM, PARCIAL, TOTAL, NAO_INFORMADO; conflito fora.
- Fornecedores: grupos da 05K (só créditos elegíveis); Σ ranking + outros = total; concentração = Σ topN ÷ total × 100.
- Conciliação: % conciliado = conciliado ÷ (conciliado + divergente + só Receita + só SAP), por quantidade de documentos;
  pendente, ambíguo e não comparável à parte. Fora da demonstração (ou sem lote SAP no PA) = SEM_SAP, sem contagens.
"""
from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from cbs.coverage import iso_z
from cbs.relatorios import (
    AMBIENTE_DEMO,
    INDICADORES,
    SITUACOES_APURACAO,
    ZERO,
    Documento,
    Relatorio,
    elegivel,
    estagio_apropriacao,
    faixa_do_documento,
    faixas,
    grupo_fornecedor,
)
from cbs.relatorios_creditos import _Soma
from cbs.relatorios_saldo import Acumulador, cobertura_receita

__all__ = ["conciliacao_painel", "estagio_apropriacao", "fornecedores_painel", "janela_pas", "serie"]

JANELAS = (6, 12)
TOPS = (10, 20)
BASES = {"saldo_credor": "CREDITO_SALDO", "a_apropriar": "CREDITO_A_APROPRIAR"}
MAX_POR_FORNECEDOR = 20
CEM = Decimal(100)
CENTAVO = Decimal("0.01")
CREDITO = {"apurado": "credito_apurado", "apropriado": "credito_apropriado", "aApropriar": "credito_a_apropriar",
           "saldoCredor": "credito_saldo", "suspenso": "credito_suspenso", "inapropriavel": "credito_inapropriavel",
           "prescrito": "credito_prescrito", "inutilizavel": "credito_inutilizavel"}
DEBITO = {"apurado": "debito_apurado", "extinto": "debito_extinto", "suspenso": "debito_suspenso",
          "saldo": "debito_saldo", "excedente": "debito_excedente", "inexigivel": "debito_inexigivel",
          "pgtoAntecipado": "debito_pgto_antecipado"}
COMPARADOS = ("debito_apurado", "debito_extinto", "debito_suspenso", "debito_saldo", "credito_apurado",
              "credito_apropriado", "credito_a_apropriar", "credito_saldo", "saldo_liquido")
ESTAGIO_CAMPO = {"SEM": "sem", "PARCIAL": "parcial", "TOTAL": "total", "NAO_INFORMADO": "naoInformado"}
LIMITACOES = ["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS", "MOVIMENTO_E_ESTOQUE_NUNCA_SOMADOS",
              "PAGAMENTOS_NUNCA_SOMADOS_AO_EXTINTO", "SEM_SALDO_EXIGIVEL", "SEM_SAP_REAL"]
REGRAS = {
    "kpi": "Σ do indicador nos documentos do PA (mesma função do /resumo)",
    "comparacao": "mês de calendário anterior; percentual = delta ÷ |anterior| × 100; base zero = não informado",
    "estagioApropriacao": "NAO_INFORMADO sem apurado ou apropriado; SEM apropriado ≤ 0; PARCIAL 0 < apropriado < apurado;"
                          " TOTAL apropriado ≥ apurado",
    "arredondamento": "2 casas, ROUND_HALF_UP",
    "aprovacaoFiscal": "NAO_APROVADA",
}


def janela_pas(pa: str, janela: int) -> list[str]:
    """Meses de calendário (`AAAA-MM`) terminando em `pa`, do mais antigo ao mais novo."""
    if janela not in JANELAS:
        raise ValueError("janela inválida")
    indice = int(pa[:4]) * 12 + int(pa[5:7]) - 1
    return [f"{i // 12:04d}-{i % 12 + 1:02d}" for i in range(indice - janela + 1, indice + 1)]


def mes_anterior(pa: str) -> str:
    indice = int(pa[:4]) * 12 + int(pa[5:7]) - 2
    return f"{indice // 12:04d}-{indice % 12 + 1:02d}"


def _txt(valor: Decimal | None) -> str | None:
    if valor is None:
        return None
    quantizado = valor.quantize(CENTAVO, rounding=ROUND_HALF_UP)
    return f"{ZERO if quantizado.is_zero() else quantizado:f}"


def _percentual(numerador: Decimal | None, denominador: Decimal | None) -> str | None:
    if numerador is None or denominador is None or denominador == ZERO:
        return None
    return _txt(numerador * CEM / denominador)


def _indicador(docs: Iterable[Documento], ident: str) -> Decimal | None:
    """Σ do indicador. O da Receita (`valor` = estágio da métrica na operação dele) é lido direto, sem uma chamada por
    documento (SPEC 06H)."""
    item = INDICADORES[ident]
    if item.metrica is None:
        valores = [valor for doc in docs if (valor := item.valor(doc)) is not None]
    else:
        valores = [estagio[0] for doc in docs
                   if doc.operacao == item.operacao and (estagio := doc.estagios.get(item.metrica)) is not None]
    return sum(valores, ZERO) if valores else None


# ---- série por PA ----

def _linha_serie(pa: str, rel: Relatorio | None) -> dict[str, Any]:
    if rel is None:
        return {"pa": pa, "situacao": "sem_dados", "cobertura": None,
                "credito": {**dict.fromkeys(CREDITO), "percentualApropriacao": None},
                "debito": dict.fromkeys(DEBITO),
                "saldoLiquido": {"valor": None, "situacao": "indisponivel", "motivo": "SEM_DADO_NOS_DOIS_FEEDS",
                                 "sinal": None},
                "apropriacao": dict.fromkeys(ESTAGIO_CAMPO.values(), None)}
    docs = rel.documentos
    credito = {campo: _indicador(docs, ident) for campo, ident in CREDITO.items()}
    debito = {campo: _indicador(docs, ident) for campo, ident in DEBITO.items()}
    acumulador = Acumulador()
    for doc in docs:
        acumulador.adicionar(doc)
    liquido = acumulador.resultado(rel)
    estagios = dict.fromkeys(ESTAGIO_CAMPO.values(), 0)
    for doc in docs:
        if (estagio := estagio_apropriacao(doc)) is not None:
            estagios[ESTAGIO_CAMPO[estagio]] += 1
    cobertura = cobertura_receita(rel)
    return {
        "pa": pa, "situacao": "com_dados", "cobertura": cobertura,
        "credito": {**{campo: _txt(valor) for campo, valor in credito.items()},
                    "percentualApropriacao": _percentual(credito["apropriado"], credito["apurado"])},
        "debito": {campo: _txt(valor) for campo, valor in debito.items()},
        "saldoLiquido": {k: liquido[k] for k in ("valor", "situacao", "motivo", "sinal")},
        "apropriacao": estagios,
    }


def _valor_comparado(linha: dict[str, Any], ident: str) -> str | None:
    if ident == "saldo_liquido":
        return linha["saldoLiquido"]["valor"]
    for lado, mapa in (("credito", CREDITO), ("debito", DEBITO)):
        for campo, nome in mapa.items():
            if nome == ident:
                return linha[lado][campo]
    raise KeyError(ident)


def _comparar(atual: str | None, anterior: str | None) -> dict[str, str | None]:
    if atual is None or anterior is None:
        return {"atual": atual, "anterior": anterior, "delta": None, "percentual": None}
    delta = Decimal(atual) - Decimal(anterior)
    base = abs(Decimal(anterior))
    return {"atual": atual, "anterior": anterior, "delta": _txt(delta),
            "percentual": None if base == ZERO else _txt(delta * CEM / base)}


def serie(itens: Sequence[tuple[str, Relatorio | None]], corte: datetime, ambiente: str, pa_atual: str) -> dict[str, Any]:
    """Uma linha por PA da janela (lacuna = sem_dados) e a comparação do PA escolhido com o mês anterior."""
    linhas = [_linha_serie(pa, rel) for pa, rel in itens]
    por_pa = {linha["pa"]: linha for linha in linhas}
    atual = por_pa.get(pa_atual)
    calendario = mes_anterior(pa_atual)
    anterior = por_pa.get(calendario)
    tem_anterior = anterior is not None and anterior["situacao"] == "com_dados"
    vazio = _linha_serie(pa_atual, None)
    itens_comp = {ident: _comparar(_valor_comparado(atual or vazio, ident),
                                   _valor_comparado(anterior, ident) if tem_anterior and anterior else None)
                  for ident in COMPARADOS}
    return {
        "corte": iso_z(corte), "ambiente": ambiente, "pas": linhas,
        "comparacao": {"paAtual": pa_atual, "paAnterior": calendario if tem_anterior else None,
                       "paAnteriorCalendario": calendario, "itens": itens_comp},
        "limitacoes": list(LIMITACOES), "regras": dict(REGRAS),
        "origemCalculo": "CALCULADO_PELA_APLICACAO", "aprovacaoFiscal": "NAO_APROVADA",
    }


# ---- fornecedores ----

def _grupos(rel: Relatorio | None, metrica: str) -> dict[str, dict[str, Any]]:
    """Grupos de fornecedor dos créditos elegíveis do PA, com o valor da base (None se nenhum documento a informa)."""
    grupos: dict[str, dict[str, Any]] = {}
    if rel is None:
        return grupos
    for doc in rel.documentos:
        if not elegivel(doc):
            continue
        item = grupos.setdefault(grupo_fornecedor(doc), {"valor": None, "documentos": 0, "divergentes": 0, "docs": []})
        item["documentos"] += 1
        item["docs"].append(doc)
        if doc.parceiro is not None and doc.parceiro.divergencias:
            item["divergentes"] += 1
        estagio = doc.estagios.get(metrica)
        if estagio is not None:
            item["valor"] = (item["valor"] or ZERO) + estagio[0]
    return grupos


def _evolucao_grupo(itens: Sequence[tuple[str, Relatorio | None]], grupo: str) -> dict[str, Any]:
    pas = []
    for pa, rel in itens:
        if rel is None:
            pas.append({"pa": pa, "situacao": "sem_dados", "apurado": None, "apropriado": None, "aApropriar": None,
                        "saldoCredor": None, "percentualApropriacao": None, "documentos": 0})
            continue
        soma = _Soma()
        for doc in rel.documentos:
            if elegivel(doc) and grupo_fornecedor(doc) == grupo:
                soma.adicionar(doc)
        pas.append({"pa": pa, "situacao": "com_dados", "apurado": _txt(soma.valores["apurado"]),
                    "apropriado": _txt(soma.valores["apropriado"]), "aApropriar": _txt(soma.valores["aApropriar"]),
                    "saldoCredor": _txt(soma.valores["saldoCredor"]),
                    "percentualApropriacao": _percentual(soma.valores["apropriado"], soma.valores["apurado"]),
                    "documentos": soma.documentos})
    return {"grupo": grupo, "pas": pas}


def fornecedores_painel(itens: Sequence[tuple[str, Relatorio | None]], pa_atual: str, base: str, top: int,
                        grupo: str | None, limites: tuple[int, ...]) -> dict[str, Any]:
    if base not in BASES or top < 1:  # a rota aceita só 10 ou 20
        raise ValueError("base ou top inválidos")
    metrica = BASES[base]
    rels = dict(itens)
    atual = rels.get(pa_atual)
    grupos = _grupos(atual, metrica)
    informados = [(nome, item) for nome, item in grupos.items() if item["valor"] is not None]
    total = sum((item["valor"] for _, item in informados), ZERO) if informados else None
    positivos = sorted(((nome, item) for nome, item in informados if item["valor"] > ZERO),
                       key=lambda par: (-par[1]["valor"], par[0]))
    escolhidos = positivos[:top]
    nomes = {nome for nome, _ in escolhidos}
    resto = [item for nome, item in grupos.items() if nome not in nomes]
    resto_informado = [item["valor"] for item in resto if item["valor"] is not None]
    ranking = [{"grupo": nome, "valor": _txt(item["valor"]), "participacao": _percentual(item["valor"], total),
                "documentos": item["documentos"], "divergentes": item["divergentes"]} for nome, item in escolhidos]
    concentracao = {f"top{n}": _percentual(sum((item["valor"] for _, item in positivos[:n]), ZERO), total)
                    if total is not None else None for n in (5, 10, 20)}
    pas = [pa for pa, _ in itens]
    por_pa = {pa: _grupos(rel, metrica) for pa, rel in itens}
    matriz = [{"grupo": nome, "valores": {pa: _txt(por_pa[pa][nome]["valor"]) if nome in por_pa[pa] else None
                                          for pa in pas}} for nome, _ in escolhidos]
    definicao = faixas(limites)
    aging = []
    for nome, item in escolhidos:
        valores: dict[str, Decimal] = {}
        for doc in item["docs"]:
            estagio = doc.estagios.get(metrica)
            if estagio is None or estagio[0] <= ZERO or atual is None:
                continue
            faixa = faixa_do_documento(doc, atual.corte, limites)
            valores[faixa] = valores.get(faixa, ZERO) + estagio[0]
        aging.append({"grupo": nome, "valores": {ident: _txt(valores.get(ident)) for ident, _de, _ate in definicao},
                      "semIdade": _txt(valores.get("SEM_IDADE"))})
    return {
        "base": base, "top": top, "total": _txt(total), "ranking": ranking,
        "outros": {"valor": _txt(sum(resto_informado, ZERO)) if resto_informado else None, "grupos": len(resto)},
        "concentracao": concentracao,
        "matriz": {"pas": pas, "linhas": matriz},
        "aging": {"dataBase": "EMISSAO", "referencia": None if atual is None else iso_z(atual.corte),
                  "faixas": [{"id": ident, "de": de, "ate": ate} for ident, de, ate in definicao], "linhas": aging},
        "evolucaoGrupo": None if grupo is None else _evolucao_grupo(itens, grupo),
        "identificacao": {"recolhimentos": "SEM_LOTE" if atual is None else atual.vinculos.situacao},
        "regras": {"ranking": "Σ da base por fornecedor; só valores > 0 no ranking; o resto em outros",
                   "concentracao": "Σ topN ÷ total da base × 100", "participacao": "valor do grupo ÷ total × 100",
                   "elegibilidade": "créditos com algum valor > 0; documento em conflito fora",
                   "arredondamento": "2 casas, ROUND_HALF_UP", "aprovacaoFiscal": "NAO_APROVADA"},
    }


# ---- conciliação ----

def _sem_sap(rel: Relatorio | None) -> bool:
    return rel is None or rel.ambiente != AMBIENTE_DEMO or rel.lote is None


def _contagens(docs: Iterable[Documento]) -> dict[str, int]:
    contagens = dict.fromkeys(SITUACOES_APURACAO, 0)
    for doc in docs:
        contagens[doc.apuracao.status] = contagens.get(doc.apuracao.status, 0) + 1
    return contagens


def _percentual_conciliado(contagens: dict[str, int]) -> str | None:
    base = sum(contagens[s] for s in ("conciliado", "divergente", "so_receita", "so_sap"))
    return None if base == 0 else _txt(Decimal(contagens["conciliado"]) * CEM / base)


def conciliacao_painel(itens: Sequence[tuple[str, Relatorio | None]], pa_atual: str) -> dict[str, Any]:
    atual = dict(itens).get(pa_atual)
    por_pa = []
    for pa, rel in itens:
        if _sem_sap(rel):
            por_pa.append({"pa": pa, "situacao": "sem_dados" if rel is None else "com_dados", "disponivel": False,
                           "contagens": None, "percentualConciliado": None})
            continue
        contagens = _contagens(rel.documentos)
        por_pa.append({"pa": pa, "situacao": "com_dados", "disponivel": True, "contagens": contagens,
                       "percentualConciliado": _percentual_conciliado(contagens)})
    regras = {"percentualConciliado": "conciliado ÷ (conciliado + divergente + só Receita + só SAP), por documento",
              "aParte": "pendente, ambíguo e não comparável", "aprovacaoFiscal": "NAO_APROVADA"}
    if atual is None or _sem_sap(atual):
        return {"disponivel": False, "motivo": "SEM_DADOS_NO_PA" if atual is None else "SEM_SAP", "contagens": None,
                "percentualConciliado": None, "naoComparaveis": None, "valores": None, "porFornecedor": [],
                "porFornecedorTotal": 0, "porPa": por_pa, "regras": regras}
    docs = atual.documentos
    contagens = _contagens(docs)
    grupos: dict[str, dict[str, Any]] = defaultdict(lambda: {"documentos": 0, **dict.fromkeys(SITUACOES_APURACAO, 0),
                                                             "_delta": []})
    for doc in docs:
        if doc.operacao != "entrada":
            continue
        item = grupos[grupo_fornecedor(doc)]
        item["documentos"] += 1
        item[doc.apuracao.status] += 1
        if (delta := INDICADORES["entrada_delta"].valor(doc)) is not None:
            item["_delta"].append(delta)
    linhas = [{"grupo": nome, "documentos": item["documentos"],
               "contagens": {s: item[s] for s in SITUACOES_APURACAO},
               "percentualConciliado": _percentual_conciliado({s: item[s] for s in SITUACOES_APURACAO}),
               "delta": _txt(sum(item["_delta"], ZERO)) if item["_delta"] else None}
              for nome, item in grupos.items()]
    linhas.sort(key=lambda linha: (-(linha["contagens"]["divergente"] + linha["contagens"]["so_receita"]
                                     + linha["contagens"]["so_sap"]), -linha["documentos"], linha["grupo"]))
    return {
        "disponivel": True, "motivo": None, "contagens": contagens,
        "percentualConciliado": _percentual_conciliado(contagens), "naoComparaveis": contagens["nao_comparavel"],
        "valores": {
            "entrada": {"receita": _txt(_indicador(docs, "credito_apurado")),
                        "sap": _txt(_indicador(docs, "entrada_sap_cbs")), "delta": _txt(_indicador(docs, "entrada_delta"))},
            "saida": {"receita": _txt(_indicador(docs, "debito_apurado")),
                      "sap": _txt(_indicador(docs, "saida_sap_cbs")), "delta": _txt(_indicador(docs, "saida_delta"))},
        },
        "porFornecedor": linhas[:MAX_POR_FORNECEDOR], "porFornecedorTotal": len(linhas), "porPa": por_pa,
        "regras": regras,
    }
