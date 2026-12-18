"""Caixa, composição dos débitos, APIs e histórico do documento (SPEC 05L). Módulo puro: sem rede, banco ou relógio.

Fronteira: a persistência entrega vigência, filtro, soma, contagem e paginação; aqui ficam os rótulos, a contraparte, o
"fecha" de cada linha, o agrupamento das versões e as alterações. Regras NAO_APROVADA (revisáveis):
- Caixa: uma linha por composição de DARF vigente; valores INFORMADOS (o total nunca é recalculado); a linha que não
  fecha (principal + multa + juros ≠ total) entra como veio e é sinalizada. Pagamentos e recolhimentos nunca são somados
  entre si nem com o débito extinto (uma perspectiva por resposta).
- Contraparte: pagamento RAD = adquirente do DARF; recolhimento = fornecedor da composição; PCONT = nenhuma (nunca o NI do
  próprio contribuinte). Vencimento RAD (date-time) exibido no dia civil de Brasília.
- Composição dos débitos: Σ de cada campo por origem e modelo, sem fórmula entre colunas; campo que nenhum registro
  informa = None; documento em conflito fora; Σ grupos = indicador do /resumo (visão Débitos, sem filtro).
- Histórico: reentregas idênticas (mesmo registro, mesma atualização e mesmo vetor, None ≠ "0.00") viram um item com
  vários arquivos; alterações campo a campo contra o item anterior do mesmo registro.
Sem DARF: nenhuma emissão nem histórico de emissão de guia; `numeroDarf` só identifica a linha paga.
"""
import calendar
from collections import OrderedDict
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from cbs.coverage import iso_z
from cbs.relatorios import FUSO_BRASILIA, METRICA_POR_ROTULO, ZERO, FiltroInvalido, Relatorio
from cbs.rfb_historico_leitura import EstadoFeeds, LinhaCaixaBruta, PaginaCaixa, VersaoRegistro
from cbs.rfb_oficial import DOCUMENT_METRICS, HISTORICO_COLUNA

PERSPECTIVAS = {"pagamentos": "PAGAMENTOS", "recolhimentos": "RECOLHIMENTOS"}
ROTULO_PERSPECTIVA = {"pagamentos": "Pagamentos", "recolhimentos": "Recolhimentos"}
BASES_DATA = ("pa", "arrecadacao", "vencimento")
ORDENACOES_CAIXA = ("arrecadacao", "vencimento", "pa", "numeroDarf", "principal", "total")
MAX_MESES = 12
REGRAS_CAIXA = {
    "valores": "INFORMADOS_PELA_RECEITA",
    "fecha": "principal + multa + juros = total (a linha que não fecha entra como informada)",
    "perspectivas": "PAGAMENTOS_E_RECOLHIMENTOS_NUNCA_SOMADOS",
    "debitoExtinto": "NAO_SOMADO_AO_CAIXA",
    "vigencia": "MAIOR_GERADO_EM_DEPOIS_MENOR_CONHECIDO_EM; EMPATE_DIVERGENTE_FORA",
    "vencimentoRad": "DIA_CIVIL_DE_BRASILIA",
    "aprovacaoFiscal": "NAO_APROVADA",
}
ROTULO_FEED = {"DEBITOS": "Débitos", "CREDITOS": "Créditos", "PAGAMENTOS": "Pagamentos", "RECOLHIMENTOS": "Recolhimentos"}
ROTULO_CONSULTA = {
    "SOLICITADA": "Solicitada", "ABRINDO": "Abrindo", "COTA_ESGOTADA": "Cota esgotada",
    "ABERTURA_INCERTA": "Abertura incerta", "PENDENTE": "Pendente na Receita", "EM_PROCESSAMENTO": "Em processamento",
    "CONCLUIDA": "Concluída", "ERRO": "Erro", "EXPIRADA": "Expirada", "DONE": "Concluída", "PENDING": "Pendente",
}
# Campos do débito na ordem da composição (sem fórmula entre eles).
CAMPOS_DEBITO = ("DEBITO_APURADO", "DEBITO_EXCEDENTE", "DEBITO_INEXIGIVEL", "DEBITO_SUSPENSO", "DEBITO_PGTO_ANTECIPADO",
                 "DEBITO_EXTINTO", "DEBITO_SALDO")


class EstadoDesconhecido(ValueError):
    """Estado de consulta fora do dicionário: nunca exibir um rótulo inventado."""


def _txt(valor: Decimal | None) -> str | None:
    return None if valor is None else f"{valor.quantize(Decimal('0.01')):f}"


def _somar_meses(dia: date, meses: int) -> date:
    indice = dia.year * 12 + dia.month - 1 + meses
    ano, mes = divmod(indice, 12)
    # Dia além do fim do mês cai no último dia (31/01 + 1 mês = 28 ou 29/02).
    return date(ano, mes + 1, min(dia.day, calendar.monthrange(ano, mes + 1)[1]))


def intervalo(base: str, pa: str | None, de: str | None, ate: str | None) -> tuple[str, str]:
    """Intervalo da base (PA `AAAA-MM` ou data `AAAA-MM-DD`), de <= ate e no máximo 12 meses. Incoerente = FiltroInvalido.

    `base=pa` aceita `pa` (um PA) ou `de`/`ate` em PA; as bases de data exigem `de`/`ate` em data."""
    if base not in BASES_DATA:
        raise FiltroInvalido()
    if base == "pa":
        if pa is not None:
            if de is not None or ate is not None:
                raise FiltroInvalido()
            return pa, pa
        if de is None or ate is None or len(de) != 7 or len(ate) != 7 or de > ate:
            raise FiltroInvalido()
        meses = (int(ate[:4]) - int(de[:4])) * 12 + int(ate[5:]) - int(de[5:]) + 1
        if meses > MAX_MESES:
            raise FiltroInvalido()
        return de, ate
    if pa is not None or de is None or ate is None or len(de) != 10 or len(ate) != 10:
        raise FiltroInvalido()
    try:
        inicio, fim = date.fromisoformat(de), date.fromisoformat(ate)
    except ValueError:
        raise FiltroInvalido() from None
    if fim < inicio or fim >= _somar_meses(inicio, MAX_MESES):
        raise FiltroInvalido()
    return de, ate


def _contraparte(perspectiva: str, linha: LinhaCaixaBruta) -> str | None:
    if perspectiva == "recolhimentos":
        return linha.niFornecedor
    return linha.niAdquirente if linha.tipo == 1 else None


def _vencimento(linha: LinhaCaixaBruta) -> str:
    if linha.vencimentoData is not None:
        return linha.vencimentoData
    if linha.vencimentoEm is None:
        raise ValueError("linha sem vencimento")
    return linha.vencimentoEm.astimezone(FUSO_BRASILIA).date().isoformat()


def linha_caixa(perspectiva: str, linha: LinhaCaixaBruta) -> dict[str, Any]:
    principal, multa, juros, total = (Decimal(v) for v in (linha.principal, linha.multa, linha.juros, linha.total))
    return {
        "numeroDarf": linha.numeroDarf, "tipo": linha.tipo, "sequencial": linha.sequencial,
        "dataArrecadacao": linha.dataArrecadacao, "vencimento": _vencimento(linha), "pa": linha.pa,
        "contraparte": _contraparte(perspectiva, linha), "chaveDfe": linha.chaveDfe,
        "principal": linha.principal, "multa": linha.multa, "juros": linha.juros, "total": linha.total,
        "fecha": principal + multa + juros == total,
    }


def caixa(perspectiva: str, pagina: PaginaCaixa) -> dict[str, Any]:
    """Corpo da resposta (sem o contexto). Recolhimento só tem tipo 1; tipo fora da perspectiva = contrato violado."""
    if perspectiva == "recolhimentos" and any(linha.tipo != 1 for linha in pagina.linhas):
        raise ValueError("recolhimento com tipo diferente de 1")
    if (pagina.total == 0) != (pagina.totais is None):
        raise ValueError("totais incoerentes com o total de linhas")
    linhas = [linha_caixa(perspectiva, linha) for linha in pagina.linhas]
    if sum(1 for linha in linhas if not linha["fecha"]) > pagina.naoFecham:
        raise ValueError("página com mais linhas que não fecham que o total")
    return {
        "total": pagina.total, "pagina": pagina.pagina, "tamanho": pagina.tamanho,
        "totalPaginas": max(1, -(-pagina.total // pagina.tamanho)),
        "totais": None if pagina.totais is None else pagina.totais.model_dump(),
        "linhasQueNaoFecham": pagina.naoFecham, "conflitos": pagina.conflitos, "linhas": linhas,
    }


def cobertura_declarada(estado: Any) -> dict[str, Any] | None:
    """Declaração vigente da Receita: COMPLETA continua COMPLETA; qualquer outro estado = INCOMPLETA com os motivos."""
    if estado is None:
        return None
    if estado.state == "COMPLETA":
        return {"situacao": "COMPLETA", "motivos": []}
    return {"situacao": "INCOMPLETA", "motivos": list(estado.reasons) or [estado.state]}


# ---- F2a · composição dos débitos por origem e modelo ----

def composicao_debitos(relatorio: Relatorio) -> dict[str, Any]:
    grupos: dict[tuple[int, int], dict[str, Any]] = {}
    for doc in relatorio.documentos:
        if doc.operacao != "saida":
            continue
        for registro in doc.registros:
            grupo = grupos.setdefault((registro.origem, registro.modelo), {
                "docs": set(), "registros": 0, "valores": dict.fromkeys(CAMPOS_DEBITO), "omitidos": dict.fromkeys(CAMPOS_DEBITO, 0)})
            grupo["docs"].add(doc.doc_id)
            grupo["registros"] += 1
            for metrica in CAMPOS_DEBITO:
                fato = registro.facts.get(metrica)
                if fato is not None:
                    grupo["valores"][metrica] = (grupo["valores"][metrica] or ZERO) + fato.amount
                    # Mesma regra do /resumo: omitido no arquivo entra como 0,00 (OMITIDO_ZERO) e é contado à parte.
                    grupo["omitidos"][metrica] += fato.value_source == "OMITIDO_ZERO"
    totais: dict[str, Decimal | None] = dict.fromkeys(CAMPOS_DEBITO)
    for grupo in grupos.values():
        for metrica, valor in grupo["valores"].items():
            if valor is not None:
                totais[metrica] = (totais[metrica] or ZERO) + valor
    feed = relatorio.receita.get("DEBITOS")
    campo = {metrica: HISTORICO_COLUNA[metrica] for metrica in CAMPOS_DEBITO}
    return {
        "campos": [{"campo": campo[m], "rotulo": METRICA_POR_ROTULO[m]} for m in CAMPOS_DEBITO],
        "grupos": [{"origem": origem, "modelo": modelo, "documentos": len(g["docs"]), "registros": g["registros"],
                    "valores": {campo[m]: _txt(v) for m, v in g["valores"].items()},
                    "omitidosZero": {campo[m]: n for m, n in g["omitidos"].items()}}
                   for (origem, modelo), g in sorted(grupos.items())],
        "totais": {campo[m]: _txt(v) for m, v in totais.items()},
        "omitidosZero": {campo[m]: sum(g["omitidos"][m] for g in grupos.values()) for m in CAMPOS_DEBITO},
        "documentos": len({d for g in grupos.values() for d in g["docs"]}),
        "conflitos": 0 if feed is None else len(feed.conflitos),
        "regras": {"soma": "Σ de cada campo informado pela Receita, sem fórmula entre colunas",
                   "ausencia": "Campo sem fato no registro = Não informado; omitido no arquivo = 0,00 contado em omitidosZero (como no /resumo)",
                   "conflito": "Documento em conflito de versão fora", "aprovacaoFiscal": "NAO_APROVADA"},
        "origemCalculo": "CALCULADO_PELA_APLICACAO", "aprovacaoFiscal": "NAO_APROVADA",
    }


# ---- F2b · estado dos feeds ----

def estado_apis(estado: EstadoFeeds) -> list[dict[str, Any]]:
    """Quatro feeds sempre, na ordem fixa; consulta, ingestão e histórico separados (nunca um 0 no lugar de "sem")."""
    if [item.feed for item in estado.feeds] != list(ROTULO_FEED):
        raise ValueError("feeds fora da ordem do contrato")
    saida = []
    for item in estado.feeds:
        consulta = None
        if item.consulta is not None:
            rotulo = ROTULO_CONSULTA.get(item.consulta.state)
            if rotulo is None:
                raise EstadoDesconhecido()
            consulta = {"estado": item.consulta.state, "rotulo": rotulo, "em": iso_z(item.consulta.updatedAt),
                        "errorCode": item.consulta.errorCode}
        ingestao = None if item.ingestao is None else {
            "versao": item.ingestao.version, "geradoEm": iso_z(item.ingestao.generatedAt),
            "capturadoEm": iso_z(item.ingestao.capturedAt), "registros": item.ingestao.recordCount}
        saida.append({"feed": item.feed, "rotulo": ROTULO_FEED[item.feed], "cobertura": cobertura_declarada(item.cobertura),
                      "consulta": consulta, "ingestao": ingestao, "lotes": item.lotes, "semHistorico": item.semHistorico,
                      "desvios": item.desvios})
    return saida


# ---- F2c · histórico do documento ----

def _colunas(feed: str) -> list[tuple[str, str]]:
    """(coluna tipada, métrica) na ordem do arquivo oficial."""
    return [(HISTORICO_COLUNA[metrica], metrica) for _caminho, metrica, _obrig in DOCUMENT_METRICS[feed]]


def historico_documento(feed: str, versoes: Sequence[VersaoRegistro]) -> list[dict[str, Any]]:
    """Itens do histórico: reentregas idênticas agrupadas em `arquivos`; alterações contra o item anterior (mais antigo)
    do mesmo registro. Ordem da persistência preservada (registro, atualização mais nova primeiro)."""
    colunas = _colunas(feed)
    if any(set(v.valores) != {c for c, _ in colunas} for v in versoes):
        raise ValueError("vetor de valores fora do feed")
    itens: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()
    for versao in versoes:
        vetor = tuple(versao.valores[c] for c, _ in colunas)  # None ≠ "0.00": nunca só o valorHash
        chave = (versao.itemKey, versao.atualizacao, vetor)
        item = itens.get(chave)
        arquivo = {"loteId": versao.loteId, "versao": versao.loteVersao, "conhecidoEm": iso_z(versao.knownAt),
                   "escritaPor": versao.escritaPor}
        if item is None:
            itens[chave] = {
                "_registro": versao.itemKey, "_vetor": vetor, "atualizacao": iso_z(versao.atualizacao),
                "conhecidoEm": iso_z(versao.knownAt), "vigente": versao.vigente, "conflito": versao.conflito,
                "origem": versao.origem, "modelo": versao.documento, "arquivos": [arquivo],
                "valores": [{"campo": c, "rotulo": METRICA_POR_ROTULO[m], "valor": versao.valores[c]} for c, m in colunas],
            }
        else:
            item["arquivos"].append(arquivo)
            item["vigente"] = item["vigente"] or versao.vigente
            item["conflito"] = item["conflito"] or versao.conflito
    lista = list(itens.values())
    for indice, item in enumerate(lista):
        anterior = next((outro for outro in lista[indice + 1:] if outro["_registro"] == item["_registro"]), None)
        item["alteracoes"] = [] if anterior is None else [
            {"campo": c, "de": de, "para": para}
            for (c, _m), de, para in zip(colunas, anterior["_vetor"], item["_vetor"], strict=True) if de != para]
    for item in lista:
        del item["_registro"], item["_vetor"]
    return lista
