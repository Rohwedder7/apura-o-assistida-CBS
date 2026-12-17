"""Relatórios e conciliação de CBS por documento (SPEC 05H, ADR 014). Módulo puro: sem rede, banco ou relógio.

Entrada: fatos oficiais da Receita do PA (débitos = SAIDA, créditos = ENTRADA; SPEC 05I: lidos do banco com lote e
procedência), cobertura da Receita por natureza (persistida no banco ou injetada em teste) e o lote SAP `sap-rel-1`. Saída: um documento por (matriz, PA, natureza, chave), com situação da apuração,
situação da apropriação (só ENTRADA), número e parceiro com a origem do dado, e indicadores somados pela aplicação.

Regras (premissas NAO_APROVADA pelo Fiscal, ADR 014):
- Identidade (matriz, PA, natureza, métrica, chave). `docId = sha256("raiz|pa|natureza|chave")[:32]`.
- N:1: itemIds distintos do SAP são somados por chave, com as linhas visíveis. itemId repetido = AMBIGUO.
- Delta = SAP − Receita em Decimal, tolerância 0,00. Ausência só vira SO_SAP/SO_RECEITA com as duas fontes COMPLETA na
  natureza; senão COBERTURA_PENDENTE com o lado observado.
- Ausência x zero (ADR 013 D9): opcional omitido em registro existente = 0,00 OMITIDO_ZERO; sem registro ou sem linha
  = None ("Não informado"); indicador sem nenhum documento com valor = None, nunca 0,00.
- Todo total é calculado pela aplicação (o retorno da Receita é por documento). Nunca soma estágios entre si nem
  compensa crédito com débito: não há indicador líquido.
- Filtro e composição existem num só lugar (`filtrar` e `composicao`); resumo e lista usam as mesmas funções.

`motor_debitos` não é generalizado (mudaria hash e testes); a paridade de débitos é coberta por teste.
"""
import hashlib
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from cbs.coverage import iso_z
from cbs.motor_debitos import Status
from cbs.rfb_oficial import DOCUMENT_METRICS, OfficialFact
from cbs.sap_relatorio import LinhaSap, LoteSapCarregado

ZERO = Decimal("0.00")
TOLERANCIA = ZERO
Operacao = Literal["entrada", "saida"]
Visao = Literal["creditos", "debitos", "saldo", "conciliacao"]
VISOES: tuple[str, ...] = ("creditos", "debitos", "saldo", "conciliacao")
NATUREZA = {"entrada": "ENTRADA", "saida": "SAIDA"}
FEED = {"entrada": "CREDITOS", "saida": "DEBITOS"}
METRICA_APURADO = {"entrada": "CREDITO_APURADO", "saida": "DEBITO_APURADO"}
OPERACAO_FORCADA = {"creditos": "entrada", "debitos": "saida"}
SITUACOES_APURACAO = ("conciliado", "divergente", "so_receita", "so_sap", "cobertura_pendente", "ambiguo",
                      "nao_comparavel")
SITUACOES_APROPRIACAO = ("apropriacao_conciliada", "apropriacao_divergente", "apropriacao_nao_informada")
SITUACOES = (*SITUACOES_APURACAO, *SITUACOES_APROPRIACAO)
MODELOS_COM_NUMERO = {"55", "65"}  # NF-e e NFC-e (D7); 57 e outros aguardam o Fiscal (SPEC 05I)
SAP_ORIGEM = "DECLARADA_PELO_CENARIO_SINTETICO"
PROCEDENCIA_SAP = {"rotulo": "SAP (cenário sintético)", "codigo": "SINTETICA_SOFTWARE"}
# SPEC 06E (ADR 017): a procedência exibida vem do AMBIENTE do lote. `demo` é sempre o simulador (nunca "Receita
# Federal", mesmo que o lote tenha RECEITA_FEDERAL gravado); os ambientes reais mostram qual ambiente da Receita.
AMBIENTE_DEMO = "demo"
PROCEDENCIA_RECEITA = {
    "demo": ("SIMULADOR", "Simulador (demonstração)"),
    "homologacao": ("RECEITA_FEDERAL", "Receita Federal · Produção Restrita (QAS)"),
    "producao": ("RECEITA_FEDERAL", "Receita Federal · Produção"),
}
# Ambiente real: não há SAP sintético nem conciliação com SAP nesta fase (só o lado Receita).
PROCEDENCIA_SAP_INDISPONIVEL = {"rotulo": "SAP não disponível", "codigo": "NAO_DISPONIVEL"}
SAP_ORIGEM_INDISPONIVEL = "SEM_FONTE_SAP"


class FiltroInvalido(ValueError):
    """Filtro, operação, situação ou indicador incompatível com a visão. Nunca citar o valor recebido."""


def _txt(value: Decimal | None) -> str | None:
    if value is None:
        return None
    quantized = value.quantize(Decimal("0.01"))
    return f"{ZERO if quantized.is_zero() else quantized:f}"


def _sem_zeros(numero: str) -> str:
    return numero.lstrip("0") or "0"


# ---- entradas ----

@dataclass(frozen=True)
class Cobertura:
    situacao: str  # COMPLETA | INCOMPLETA | NAO_IMPORTADA
    motivos: tuple[str, ...]
    # SPEC 05I: PERSISTIDA_NO_BANCO (Receita lida do banco) | DECLARADA_PELO_CENARIO_SINTETICO (SAP e testes).
    origem: str = "DECLARADA_PELO_CENARIO_SINTETICO"


@dataclass(frozen=True)
class LoteRef:
    """Lote persistido de onde veio a versão vigente de um fato (SPEC 05I)."""

    lote_id: str
    sha256: str
    captured_at: datetime


@dataclass(frozen=True)
class EvidenciaLote:
    """Lote-cabeça do feed no banco e sua procedência persistida (SPEC 05I, ADR 015)."""

    lote_id: str
    sha256: str
    versao: int
    schema_version: str
    captured_at: datetime
    generated_at: datetime
    procedencia: str  # RECEITA_FEDERAL


@dataclass(frozen=True)
class FeedReceita:
    feed: str
    sha256: str
    schema_version: str
    generated_at: datetime
    facts: tuple[OfficialFact, ...]
    # SPEC 05I: presentes quando a fonte é o banco; `lotes` indexado por "itemKey|métrica".
    evidencia: EvidenciaLote | None = None
    lotes: Mapping[str, LoteRef] = field(default_factory=dict)
    # SPEC 02F (ADR 008): chaves de documento com conflito de versão (empate de originAt com conteúdo divergente).
    # Os fatos desses documentos não chegam em `facts`; o documento sai AMBIGUO/CONFLITO_VERSAO, sem valor.
    conflitos: frozenset[str] = frozenset()


# ---- documento ----

@dataclass(frozen=True)
class Registro:
    origem: int
    modelo: int
    emissao: str | None
    registro: str | None
    atualizacao: datetime
    facts: Mapping[str, OfficialFact]
    lote: "LoteRef | None" = None  # SPEC 05I: lote persistido mais recente entre os fatos do registro


@dataclass(frozen=True)
class Numero:
    valor: str
    origem: str  # SAP | DERIVADO_DA_CHAVE


@dataclass(frozen=True)
class Parceiro:
    papel: str  # FORNECEDOR | CLIENTE
    cnpj: str
    origem: str  # SAP | DERIVADO_DA_CHAVE


@dataclass(frozen=True)
class Situacao:
    status: str
    motivo: str | None = None
    ladoObservado: str | None = None
    receita: Decimal | None = None
    sap: Decimal | None = None
    delta: Decimal | None = None


@dataclass(frozen=True)
class Documento:
    doc_id: str
    operacao: Operacao
    chave: str
    registros: tuple[Registro, ...]
    linhas: tuple[tuple[int, LinhaSap], ...]
    numero: Numero | None
    parceiro: Parceiro | None
    apuracao: Situacao
    apropriacao: Situacao | None
    estagios: Mapping[str, tuple[Decimal, str]]  # métrica -> (valor somado, INFORMADO | OMITIDO_ZERO)
    ressalva_receita: bool  # mais de um registro ou origem diferente de 0
    parceiro_motivo: str | None = None  # SPEC 05I: por que não há parceiro (nunca cita o valor)


@dataclass(frozen=True)
class Relatorio:
    base_cnpj: str
    pa: str
    corte: datetime
    receita: Mapping[str, FeedReceita | None]
    lote: LoteSapCarregado | None
    cobertura: Mapping[str, Mapping[str, Cobertura]]  # {"receita"|"sap": {"ENTRADA"|"SAIDA": Cobertura}}
    documentos: tuple[Documento, ...] = field(default_factory=tuple)
    ambiente: str = AMBIENTE_DEMO  # SPEC 06E: demo | homologacao | producao

    def completa(self, operacao: str) -> tuple[bool, bool]:
        natureza = NATUREZA[operacao]
        return (self.cobertura["receita"][natureza].situacao == "COMPLETA",
                self.cobertura["sap"][natureza].situacao == "COMPLETA")


def doc_id(base_cnpj: str, pa: str, natureza: str, chave: str) -> str:
    return hashlib.sha256(f"{base_cnpj}|{pa}|{natureza}|{chave}".encode()).hexdigest()[:32]


def _soma(values: Iterable[Decimal]) -> Decimal:
    return sum(values, ZERO)


def _registros(facts: Iterable[OfficialFact]) -> dict[str, dict[tuple[int, int], list[OfficialFact]]]:
    grupos: dict[str, dict[tuple[int, int], list[OfficialFact]]] = defaultdict(lambda: defaultdict(list))
    for fact in facts:
        if fact.document_key is None or fact.origem is None or fact.documento is None:
            continue
        grupos[fact.document_key][(fact.origem, fact.documento)].append(fact)
    return grupos


def _registro(origem: int, modelo: int, facts: list[OfficialFact], lotes: Mapping[str, "LoteRef"]) -> Registro:
    first = facts[0]
    refs = [ref for fact in facts if (ref := lotes.get(f"{fact.item_key}|{fact.metric}")) is not None]
    lote = max(refs, key=lambda ref: (ref.captured_at, ref.lote_id)) if refs else None
    return Registro(origem=origem, modelo=modelo, emissao=first.attributes.get("emissao"),
                    registro=first.attributes.get("registro"), atualizacao=first.origin_at,
                    facts={fact.metric: fact for fact in facts}, lote=lote)


def _estagios(operacao: str, registros: tuple[Registro, ...]) -> dict[str, tuple[Decimal, str]]:
    estagios: dict[str, tuple[Decimal, str]] = {}
    if not registros:
        return estagios
    for _path, metric, _required in DOCUMENT_METRICS[FEED[operacao]]:
        facts = [registro.facts[metric] for registro in registros if metric in registro.facts]
        if not facts:
            continue
        origem = "INFORMADO" if any(f.value_source == "INFORMADO" for f in facts) else "OMITIDO_ZERO"
        estagios[metric] = (_soma(f.amount for f in facts), origem)
    return estagios


def _numero(operacao: str, chave: str, registros: tuple[Registro, ...], linhas: list[LinhaSap]) -> Numero | None:
    informados = {linha.numeroNf for linha in linhas if linha.numeroNf is not None}
    if len(informados) == 1:
        return Numero(_sem_zeros(informados.pop()), "SAP")
    if len(informados) > 1 or len(chave) != 44 or not chave.isdigit():
        return None
    modelo_chave = chave[20:22]
    if modelo_chave not in MODELOS_COM_NUMERO:
        return None
    if registros and any(str(registro.modelo) != modelo_chave for registro in registros):
        return None
    return Numero(_sem_zeros(chave[25:34]), "DERIVADO_DA_CHAVE")


def _parceiro(operacao: str, chave: str, base_cnpj: str, registros: tuple[Registro, ...],
              linhas: list[LinhaSap]) -> tuple[Parceiro | None, str | None]:
    """Precedência (SPEC 05I, diretiva do usuário; NAO_APROVADA pelo Fiscal): Receita (os schemas 12/13 não trazem
    parceiro), depois SAP, depois o emitente da chave de acesso, só na ENTRADA. Devolve (parceiro, motivo da ausência)."""
    papel = "FORNECEDOR" if operacao == "entrada" else "CLIENTE"
    informados = {linha.cnpjParceiro for linha in linhas if linha.cnpjParceiro is not None}
    if len(informados) == 1:
        return Parceiro(papel, informados.pop(), "SAP"), None
    if len(informados) > 1:
        return None, "SAP_PARCEIROS_DIVERGENTES"
    if operacao != "entrada":
        # A chave só traz o emitente, que na saída é a própria empresa: nunca rotular a empresa como cliente.
        return None, "SAIDA_SEM_DESTINATARIO_NA_CHAVE"
    if len(chave) != 44 or not chave.isdigit():
        return None, "CHAVE_FORA_DO_FORMATO_44"
    modelo_chave = chave[20:22]
    if modelo_chave not in MODELOS_COM_NUMERO:
        return None, "MODELO_SEM_REGRA_CONFIRMADA"
    if registros and any(str(registro.modelo) != modelo_chave for registro in registros):
        return None, "MODELO_DIVERGENTE_DA_CHAVE"
    emitente = chave[6:20]
    if emitente.startswith("000"):
        return None, "EMITENTE_INVALIDO_NA_CHAVE"
    if emitente[:8] == base_cnpj:
        return None, "EMITENTE_E_A_PROPRIA_EMPRESA"
    return Parceiro(papel, emitente, "DERIVADO_DA_CHAVE"), None


def _pendencia(receita_ok: bool, lado: str, **valores: Decimal | None) -> Situacao:
    motivo = "COBERTURA_RECEITA_INCOMPLETA" if not receita_ok else "COBERTURA_SAP_INCOMPLETA"
    return Situacao(Status.COBERTURA_PENDENTE.value.lower(), motivo, lado, **valores)


def _apuracao(operacao: str, registros: tuple[Registro, ...], linhas: list[LinhaSap],
              cobertura: tuple[bool, bool], conflito: bool = False) -> Situacao:
    if conflito:
        # SPEC 02F: versão vigente indefinida na Receita; nenhum lado entra em total (sem valor, nunca zero).
        return Situacao(Status.AMBIGUO.value.lower(), "CONFLITO_VERSAO")
    metrica = METRICA_APURADO[operacao]
    unico = registros[0].facts[metrica].amount if len(registros) == 1 and metrica in registros[0].facts else None
    ids = [linha.itemId for linha in linhas]
    if len(set(ids)) != len(ids):
        return Situacao(Status.AMBIGUO.value.lower(), "SAP_ITEM_REPETIDO", receita=unico)
    numeros = {linha.numeroNf for linha in linhas}
    parceiros = {linha.cnpjParceiro for linha in linhas}
    if len(numeros) > 1 or len(parceiros) > 1:
        return Situacao(Status.AMBIGUO.value.lower(), "SAP_ATRIBUTOS_DIVERGENTES", receita=unico)
    sap = _soma(linha.valorCbs for linha in linhas) if linhas else None
    if len(registros) > 1:
        return Situacao(Status.AMBIGUO.value.lower(), "MULTIPLOS_FATOS_RFB", sap=sap)
    if registros and registros[0].origem != 0:
        return Situacao(Status.NAO_COMPARAVEL.value.lower(), "ORIGEM_SEM_REGRA", receita=unico, sap=sap)
    if unico is not None and sap is not None:
        delta = sap - unico
        status = Status.CONCILIADO if delta == TOLERANCIA else Status.DIVERGENTE
        return Situacao(status.value.lower(), receita=unico, sap=sap, delta=delta)
    receita_ok, sap_ok = cobertura
    if not (receita_ok and sap_ok):
        return _pendencia(receita_ok, "SAP" if sap is not None else "RECEITA", receita=unico, sap=sap)
    if sap is not None:
        return Situacao(Status.SO_SAP.value.lower(), sap=sap)
    return Situacao(Status.SO_RECEITA.value.lower(), receita=unico)


def _apropriacao(apuracao: Situacao, registros: tuple[Registro, ...], linhas: list[LinhaSap],
                 lote: LoteSapCarregado | None, corte: datetime, cobertura: tuple[bool, bool]) -> Situacao:
    receita = None
    if len(registros) == 1 and "CREDITO_APROPRIADO" in registros[0].facts:
        receita = registros[0].facts["CREDITO_APROPRIADO"].amount
    if apuracao.status == "ambiguo":
        return Situacao("ambiguo", apuracao.motivo)
    if apuracao.motivo == "ORIGEM_SEM_REGRA":
        return Situacao("nao_comparavel", "ORIGEM_SEM_REGRA", receita=receita)
    informados = [linha.creditoApropriado for linha in linhas if linha.creditoApropriado is not None]
    if not linhas or lote is None or lote.lote.colunaApropriacao is None or not informados:
        return Situacao("apropriacao_nao_informada", "APROPRIACAO_SAP_NAO_INFORMADA", receita=receita)
    if len(informados) != len(linhas):
        return Situacao("apropriacao_nao_informada", "APROPRIACAO_PARCIAL_NAS_LINHAS", receita=receita)
    sap = _soma(informados)
    if lote.lote.corte != corte:
        return Situacao("nao_comparavel", "CORTE_DIFERENTE", receita=receita, sap=sap)
    if not registros:
        receita_ok, sap_ok = cobertura
        if not (receita_ok and sap_ok):
            return _pendencia(receita_ok, "SAP", sap=sap)
        return Situacao("so_sap", sap=sap)
    if receita is None:  # defesa: registro sem o estágio (o parser sempre o emite)
        return Situacao("apropriacao_nao_informada", "APROPRIACAO_SAP_NAO_INFORMADA")
    delta = sap - receita
    status = "apropriacao_conciliada" if delta == ZERO else "apropriacao_divergente"
    return Situacao(status, receita=receita, sap=sap, delta=delta)


def _ordem(doc: Documento) -> tuple[int, int, str]:
    numero = int(doc.numero.valor) if doc.numero is not None else 10**10
    return (0 if doc.operacao == "entrada" else 1, numero, doc.chave)


def construir(*, base_cnpj: str, pa: str, corte: datetime, receita: Mapping[str, FeedReceita | None] | None,
              cobertura_receita: Mapping[str, Cobertura], lote: LoteSapCarregado | None,
              ambiente: str = AMBIENTE_DEMO) -> Relatorio:
    if ambiente not in PROCEDENCIA_RECEITA or (ambiente != AMBIENTE_DEMO and lote is not None):
        raise ValueError("ambiente desconhecido ou SAP sintético fora da demonstração")
    receita = dict(receita or {"DEBITOS": None, "CREDITOS": None})
    sap_cobertura: dict[str, Cobertura] = {}
    for natureza in ("ENTRADA", "SAIDA"):
        if ambiente != AMBIENTE_DEMO:
            sap_cobertura[natureza] = Cobertura("NAO_IMPORTADA", ("SAP_NAO_DISPONIVEL",), SAP_ORIGEM_INDISPONIVEL)
        elif lote is None:
            sap_cobertura[natureza] = Cobertura("NAO_IMPORTADA", ("SAP_NAO_IMPORTADO",), SAP_ORIGEM)
        elif getattr(lote.lote.abrangencia, natureza) == "COMPLETA":
            sap_cobertura[natureza] = Cobertura("COMPLETA", (), SAP_ORIGEM)
        else:
            sap_cobertura[natureza] = Cobertura("INCOMPLETA", ("SAP_ABRANGENCIA_INCOMPLETA",), SAP_ORIGEM)
    relatorio = Relatorio(base_cnpj=base_cnpj, pa=pa, corte=corte, receita=receita, lote=lote,
                          cobertura={"receita": dict(cobertura_receita), "sap": sap_cobertura}, ambiente=ambiente)
    linhas_por_doc: dict[tuple[str, str], list[tuple[int, LinhaSap]]] = defaultdict(list)
    if lote is not None:
        for index, linha in enumerate(lote.lote.linhas):
            operacao = "entrada" if linha.tipoOperacao == "ENTRADA" else "saida"
            linhas_por_doc[(operacao, linha.chaveAcesso)].append((index, linha))
    docs: list[Documento] = []
    for operacao in ("entrada", "saida"):
        feed = receita.get(FEED[operacao])
        grupos = _registros(feed.facts if feed is not None else ())
        lotes = feed.lotes if feed is not None else {}
        conflitos = feed.conflitos if feed is not None else frozenset()
        chaves = set(grupos) | set(conflitos) | {k for (op, k) in linhas_por_doc if op == operacao}
        cobertura = relatorio.completa(operacao)
        for chave in chaves:
            registros = () if chave in conflitos else tuple(
                _registro(origem, modelo, facts, lotes)
                for (origem, modelo), facts in sorted(grupos.get(chave, {}).items()))
            ordenadas = tuple(sorted(linhas_por_doc.get((operacao, chave), []),
                                     key=lambda par: (par[1].itemId, par[1].valorCbs, par[0])))
            linhas = [linha for _, linha in ordenadas]
            parceiro, parceiro_motivo = _parceiro(operacao, chave, base_cnpj, registros, linhas)
            apuracao = _apuracao(operacao, registros, linhas, cobertura, chave in conflitos)
            apropriacao = (_apropriacao(apuracao, registros, linhas, lote, corte, cobertura)
                           if operacao == "entrada" else None)
            docs.append(Documento(
                doc_id=doc_id(base_cnpj, pa, NATUREZA[operacao], chave), operacao=operacao, chave=chave,
                registros=registros, linhas=ordenadas, numero=_numero(operacao, chave, registros, linhas),
                parceiro=parceiro, apuracao=apuracao, apropriacao=apropriacao,
                estagios=_estagios(operacao, registros),
                ressalva_receita=len(registros) > 1 or any(r.origem != 0 for r in registros),
                parceiro_motivo=parceiro_motivo,
            ))
    return Relatorio(**{**relatorio.__dict__, "documentos": tuple(sorted(docs, key=_ordem))})


# ---- indicadores ----

ROTULOS: dict[str, tuple[str, str, str, str]] = {
    # métrica: (id, rótulo, grupo, campo)
    "CREDITO_APURADO": ("credito_apurado", "Crédito apurado", "apuracao", "cbs.apurado"),
    "CREDITO_EXCEDENTE": ("credito_excedente", "Excedente", "apuracao", "cbs.excedente"),
    "CREDITO_APROPRIADO": ("credito_apropriado", "Apropriado pela Receita", "apropriacao",
                           "cbs.apropriacao.apropriado"),
    "CREDITO_A_APROPRIAR": ("credito_a_apropriar", "A apropriar", "apropriacao", "cbs.apropriacao.aApropriar"),
    "CREDITO_SUSPENSO": ("credito_suspenso", "Suspenso", "apropriacao", "cbs.apropriacao.suspenso"),
    "CREDITO_INAPROPRIAVEL": ("credito_inapropriavel", "Inapropriável", "apropriacao",
                              "cbs.apropriacao.inapropriavel"),
    "CREDITO_PRESCRITO": ("credito_prescrito", "Prescrito", "apropriacao", "cbs.apropriacao.prescrito"),
    "CREDITO_UTILIZADO": ("credito_utilizado", "Utilizado", "utilizacao", "cbs.apropriacao.utilizacao.utilizado"),
    "CREDITO_INUTILIZAVEL": ("credito_inutilizavel", "Inutilizável", "utilizacao",
                             "cbs.apropriacao.utilizacao.inutilizavel"),
    "CREDITO_RESTABELECIDO": ("credito_restabelecido", "Restabelecido", "utilizacao",
                              "cbs.apropriacao.utilizacao.restabelecido"),
    "CREDITO_SALDO": ("credito_saldo", "Saldo disponível para utilização (saldo credor)", "nao_utilizado",
                      "cbs.apropriacao.utilizacao.naoUtilizado.saldoCredor"),
    "CREDITO_PEDIDO_RESSARCIMENTO": ("credito_pedido_ressarcimento", "Pedido de ressarcimento", "nao_utilizado",
                                     "cbs.apropriacao.utilizacao.naoUtilizado.pedidoRessarcimento"),
    "DEBITO_APURADO": ("debito_apurado", "Débito apurado", "debito", "cbs.apurado"),
    "DEBITO_EXTINTO": ("debito_extinto", "Extinto", "debito", "cbs.extinto"),
    "DEBITO_SUSPENSO": ("debito_suspenso", "Suspenso", "debito", "cbs.suspenso"),
    "DEBITO_SALDO": ("debito_saldo", "Saldo devedor", "debito", "cbs.saldoDevedor"),
    "DEBITO_EXCEDENTE": ("debito_excedente", "Excedente", "debito", "cbs.excedente"),
    "DEBITO_INEXIGIVEL": ("debito_inexigivel", "Inexigível", "debito", "cbs.inexigivel"),
    "DEBITO_PGTO_ANTECIPADO": ("debito_pgto_antecipado", "Pagamento antecipado", "debito", "cbs.pgtoAntecipado"),
}
ORDEM_CREDITOS = ("CREDITO_APURADO", "CREDITO_EXCEDENTE", "CREDITO_APROPRIADO", "CREDITO_A_APROPRIAR",
                  "CREDITO_SUSPENSO", "CREDITO_INAPROPRIAVEL", "CREDITO_PRESCRITO", "CREDITO_UTILIZADO",
                  "CREDITO_INUTILIZAVEL", "CREDITO_RESTABELECIDO", "CREDITO_SALDO", "CREDITO_PEDIDO_RESSARCIMENTO")
ORDEM_DEBITOS = ("DEBITO_APURADO", "DEBITO_EXTINTO", "DEBITO_SUSPENSO", "DEBITO_SALDO", "DEBITO_EXCEDENTE",
                 "DEBITO_INEXIGIVEL", "DEBITO_PGTO_ANTECIPADO")
METRICA_POR_ROTULO = {metric: values[1] for metric, values in ROTULOS.items()}
GRUPO_POR_METRICA = {metric: values[2] for metric, values in ROTULOS.items()}
CAMPO_POR_METRICA = {metric: values[3] for metric, values in ROTULOS.items()}


@dataclass(frozen=True)
class Indicador:
    id: str
    rotulo: str
    grupo: str
    operacao: Operacao
    fonte: str  # RECEITA | SAP | APLICACAO
    campo: str
    formula: str
    visoes: tuple[str, ...]
    valor: Callable[[Documento], Decimal | None]
    metrica: str | None = None


def _receita(metric: str) -> Callable[[Documento], Decimal | None]:
    def valor(doc: Documento) -> Decimal | None:
        estagio = doc.estagios.get(metric)
        return None if estagio is None else estagio[0]
    return valor


def _par(situacao: str, lado: Literal["sap", "delta"], statuses: tuple[str, ...]):
    def valor(doc: Documento) -> Decimal | None:
        item = doc.apuracao if situacao == "apuracao" else doc.apropriacao
        if item is None or (statuses and item.status not in statuses):
            return None
        return getattr(item, lado)
    return valor


def _so(operacao: str, inner: Callable[[Documento], Decimal | None]) -> Callable[[Documento], Decimal | None]:
    return lambda doc: inner(doc) if doc.operacao == operacao else None


SOMA_CAMPO = "Soma do campo nos documentos do recorte com registro da Receita"
_EXTRA_VISOES = {"CREDITO_APURADO": ("conciliacao",), "CREDITO_APROPRIADO": ("conciliacao",),
                 "CREDITO_SALDO": ("saldo",), "DEBITO_APURADO": ("conciliacao",), "DEBITO_SALDO": ("saldo",)}


def _indicadores() -> dict[str, Indicador]:
    result: dict[str, Indicador] = {}
    for operacao, ordem, visao in (("entrada", ORDEM_CREDITOS, "creditos"), ("saida", ORDEM_DEBITOS, "debitos")):
        for metric in ordem:
            ident, rotulo, grupo, campo = ROTULOS[metric]
            result[ident] = Indicador(ident, rotulo, grupo, operacao, "RECEITA", campo, SOMA_CAMPO,
                                      (visao, *_EXTRA_VISOES.get(metric, ())), _so(operacao, _receita(metric)), metric)
    pares = ("conciliado", "divergente")
    for operacao, nome in (("entrada", "entradas"), ("saida", "saídas")):
        result[f"{operacao}_sap_cbs"] = Indicador(
            f"{operacao}_sap_cbs", f"CBS no SAP ({nome})", "sap", operacao, "SAP", "valorCbs",
            "Soma N:1 de valorCbs por chave; documentos ambíguos não entram", ("conciliacao",),
            _so(operacao, _par("apuracao", "sap", ())))
        result[f"{operacao}_delta"] = Indicador(
            f"{operacao}_delta", f"Diferença SAP − Receita ({nome})", "diferenca", operacao, "APLICACAO",
            "valorCbs − cbs.apurado", "Soma de (SAP − Receita) dos documentos conciliados ou divergentes",
            ("conciliacao",), _so(operacao, _par("apuracao", "delta", pares)))
    result["apropriacao_sap"] = Indicador(
        "apropriacao_sap", "Crédito apropriado no SAP", "sap", "entrada", "SAP", "creditoApropriado",
        "Soma de creditoApropriado quando todas as linhas do documento informam o valor", ("conciliacao",),
        _par("apropriacao", "sap", ("apropriacao_conciliada", "apropriacao_divergente", "so_sap",
                                    "cobertura_pendente", "nao_comparavel")))
    result["apropriacao_delta"] = Indicador(
        "apropriacao_delta", "Diferença de apropriação (SAP − Receita)", "diferenca", "entrada", "APLICACAO",
        "creditoApropriado − cbs.apropriacao.apropriado",
        "Soma de (SAP − apropriado pela Receita) dos documentos com apropriação conciliada ou divergente",
        ("conciliacao",), _par("apropriacao", "delta", ("apropriacao_conciliada", "apropriacao_divergente")))
    return result


INDICADORES: dict[str, Indicador] = _indicadores()
ORDEM_VISAO: dict[str, tuple[str, ...]] = {
    "creditos": tuple(ROTULOS[m][0] for m in ORDEM_CREDITOS),
    "debitos": tuple(ROTULOS[m][0] for m in ORDEM_DEBITOS),
    "saldo": ("debito_saldo", "credito_saldo"),
    "conciliacao": ("credito_apurado", "entrada_sap_cbs", "entrada_delta", "credito_apropriado", "apropriacao_sap",
                    "apropriacao_delta", "debito_apurado", "saida_sap_cbs", "saida_delta"),
}


# ---- filtros e composição (um único lugar) ----

@dataclass(frozen=True)
class Filtros:
    operacao: Operacao | None = None
    parceiro: str | None = None
    chave: str | None = None
    nota: str | None = None
    situacao: str | None = None

    def recortado(self, visao: str) -> bool:
        return bool(self.parceiro or self.chave or self.nota or self.situacao
                    or (self.operacao and visao in ("saldo", "conciliacao")))


@dataclass(frozen=True)
class Recorte:
    docs: tuple[Documento, ...]
    sem_atributo: dict[str, int]
    operacao: str | None


def _validar(visao: str, filtros: Filtros) -> str | None:
    if visao not in VISOES:
        raise FiltroInvalido()
    forcada = OPERACAO_FORCADA.get(visao)
    if forcada and filtros.operacao and filtros.operacao != forcada:
        raise FiltroInvalido()
    operacao = forcada or filtros.operacao
    if filtros.situacao is not None:
        if filtros.situacao not in SITUACOES:
            raise FiltroInvalido()
        if filtros.situacao in SITUACOES_APROPRIACAO and operacao == "saida":
            raise FiltroInvalido()
    return operacao


def filtrar(relatorio: Relatorio, visao: str, filtros: Filtros) -> Recorte:
    operacao = _validar(visao, filtros)
    sem = {"parceiro": 0, "nota": 0}
    docs: list[Documento] = []
    for doc in relatorio.documentos:
        if operacao and doc.operacao != operacao:
            continue
        if filtros.situacao in SITUACOES_APROPRIACAO:
            if doc.apropriacao is None or doc.apropriacao.status != filtros.situacao:
                continue
        elif filtros.situacao is not None and doc.apuracao.status != filtros.situacao:
            continue
        if filtros.chave and filtros.chave.casefold() not in doc.chave.casefold():
            continue
        if filtros.parceiro:
            if doc.parceiro is None:
                sem["parceiro"] += 1
                continue
            if filtros.parceiro not in doc.parceiro.cnpj:
                continue
        if filtros.nota:
            if doc.numero is None:
                sem["nota"] += 1
                continue
            if _sem_zeros(doc.numero.valor) != _sem_zeros(filtros.nota):
                continue
        docs.append(doc)
    return Recorte(tuple(docs), sem, operacao)


def composicao(docs: Iterable[Documento], indicador: Indicador) -> list[tuple[Documento, Decimal]]:
    return [(doc, value) for doc in docs if (value := indicador.valor(doc)) is not None]


def _indicador(relatorio: Relatorio, recorte: Recorte, indicador: Indicador) -> dict[str, Any]:
    itens = composicao(recorte.docs, indicador)
    da_operacao = [doc for doc in recorte.docs if doc.operacao == indicador.operacao]
    receita_ok, sap_ok = relatorio.completa(indicador.operacao)
    parcial = {"RECEITA": not receita_ok, "SAP": not sap_ok, "APLICACAO": not (receita_ok and sap_ok)}[indicador.fonte]
    omitidos = 0
    ressalvas: list[str] = []
    if indicador.metrica is not None:
        omitidos = sum(1 for doc, _ in itens if doc.estagios[indicador.metrica][1] == "OMITIDO_ZERO")
        if any(doc.ressalva_receita for doc, _ in itens):
            ressalvas.append("INCLUI_REGISTROS_SEM_REGRA")
    elif any(len(doc.linhas) > 1 for doc, _ in itens):
        ressalvas.append("AGREGACAO_N1_NAO_APROVADA")
    return {
        "id": indicador.id, "rotulo": indicador.rotulo, "grupo": indicador.grupo, "operacao": indicador.operacao,
        "fonte": indicador.fonte, "valor": _txt(_soma(v for _, v in itens)) if itens else None,
        "documentos": len(itens), "semValor": len(da_operacao) - len(itens), "omitidosZero": omitidos,
        "parcial": parcial, "origemCalculo": "CALCULADO_PELA_APLICACAO", "campo": indicador.campo,
        "formula": indicador.formula, "ressalvas": ressalvas,
    }


def _contagens(docs: Iterable[Documento]) -> dict[str, dict[str, int]]:
    apuracao: dict[str, int] = defaultdict(int)
    apropriacao: dict[str, int] = defaultdict(int)
    for doc in docs:
        apuracao[doc.apuracao.status] += 1
        if doc.apropriacao is not None:
            apropriacao[doc.apropriacao.status] += 1
    return {"apuracao": dict(apuracao), "apropriacao": dict(apropriacao)}


def _lote_feed(feed: FeedReceita | None) -> dict[str, Any] | None:
    if feed is None or feed.evidencia is None:
        return None
    ev = feed.evidencia
    return {"loteId": ev.lote_id, "sha256": ev.sha256, "versao": ev.versao, "schemaVersion": ev.schema_version,
            "capturedAt": iso_z(ev.captured_at), "generatedAt": iso_z(ev.generated_at)}


def procedencia_receita(ambiente: str) -> dict[str, str]:
    codigo, rotulo = PROCEDENCIA_RECEITA[ambiente]
    return {"rotulo": rotulo, "codigo": codigo, "ambiente": ambiente}


def _procedencia(relatorio: Relatorio) -> dict[str, Any]:
    return {
        "receita": {**procedencia_receita(relatorio.ambiente),
                    "feeds": {nome: _lote_feed(relatorio.receita.get(nome)) for nome in ("DEBITOS", "CREDITOS")}},
        "sap": dict(PROCEDENCIA_SAP if relatorio.ambiente == AMBIENTE_DEMO else PROCEDENCIA_SAP_INDISPONIVEL),
    }


def contexto(relatorio: Relatorio) -> dict[str, Any]:
    def lado(nome: str) -> dict[str, Any]:
        return {op: {"situacao": relatorio.cobertura[nome][NATUREZA[op]].situacao,
                     "motivos": list(relatorio.cobertura[nome][NATUREZA[op]].motivos),
                     "origem": relatorio.cobertura[nome][NATUREZA[op]].origem} for op in ("entrada", "saida")}
    return {
        "environment": relatorio.ambiente, "baseCnpj": relatorio.base_cnpj, "pa": relatorio.pa,
        "corte": iso_z(relatorio.corte),
        "evidencia": "SINTETICA_SOFTWARE" if relatorio.ambiente == AMBIENTE_DEMO else "RECEITA_SEM_SAP", "aprovacaoFiscal": "NAO_APROVADA",
        "regras": {"agregacao": "N1_ITENS_DISTINTOS", "aprovacaoAgregacao": "NAO_APROVADA", "tolerancia": "0.00"},
        # SPEC 05I: a origem da cobertura passa a ser por fonte (cada lado traz a sua).
        "cobertura": {"receita": lado("receita"), "sap": lado("sap"), "origem": "POR_FONTE"},
        "procedencia": _procedencia(relatorio),
    }


def resumo(relatorio: Relatorio, visao: str, filtros: Filtros) -> dict[str, Any]:
    recorte = filtrar(relatorio, visao, filtros)
    ids = [i for i in ORDEM_VISAO[visao] if recorte.operacao is None or INDICADORES[i].operacao == recorte.operacao]
    return {
        "contexto": contexto(relatorio), "visao": visao,
        "recorte": "RECORTE_FILTRADO" if filtros.recortado(visao) else "PERIODO_COMPLETO",
        "indicadores": [_indicador(relatorio, recorte, INDICADORES[i]) for i in ids],
        "contagens": _contagens(recorte.docs), "semAtributo": recorte.sem_atributo,
    }


# ---- documentos e detalhe ----

def _situacao(item: Situacao | None) -> dict[str, Any] | None:
    if item is None:
        return None
    return {"status": item.status, "motivo": item.motivo, "ladoObservado": item.ladoObservado,
            "receita": _txt(item.receita), "sap": _txt(item.sap), "delta": _txt(item.delta)}


def _item(doc: Documento) -> dict[str, Any]:
    return {
        "docId": doc.doc_id, "operacao": doc.operacao, "chave": doc.chave,
        "numero": None if doc.numero is None else {"valor": doc.numero.valor, "origem": doc.numero.origem},
        "parceiro": None if doc.parceiro is None else {"papel": doc.parceiro.papel, "cnpj": doc.parceiro.cnpj,
                                                       "origem": doc.parceiro.origem},
        "parceiroMotivo": doc.parceiro_motivo,
        "apuracao": _situacao(doc.apuracao), "apropriacao": _situacao(doc.apropriacao),
        "estagios": {metric: {"valor": _txt(value), "origemValor": origem}
                     for metric, (value, origem) in doc.estagios.items()},
        "quantidadeLinhasSap": len(doc.linhas),
    }


def indicador_da_visao(visao: str, indicador: str | None, operacao: str | None) -> Indicador | None:
    if indicador is None:
        return None
    if indicador not in ORDEM_VISAO.get(visao, ()):
        raise FiltroInvalido()
    found = INDICADORES[indicador]
    if operacao and found.operacao != operacao:
        raise FiltroInvalido()
    return found


def documentos(relatorio: Relatorio, visao: str, filtros: Filtros, indicador: str | None, pagina: int,
               tamanho: int) -> dict[str, Any]:
    recorte = filtrar(relatorio, visao, filtros)
    escolhido = indicador_da_visao(visao, indicador, recorte.operacao)
    if escolhido is None:
        linhas: list[tuple[Documento, Decimal | None]] = [(doc, None) for doc in recorte.docs]
    else:
        linhas = list(composicao(recorte.docs, escolhido))
    total = len(linhas)
    paginas = max(1, -(-total // tamanho))
    inicio = (pagina - 1) * tamanho
    itens = [{**_item(doc), "contribuicao": _txt(value)} for doc, value in linhas[inicio:inicio + tamanho]]
    soma = _txt(_soma(v for _, v in linhas if v is not None)) if escolhido is not None and linhas else None
    return {"indicador": None if escolhido is None else escolhido.id, "valorComposicao": soma, "total": total,
            "pagina": pagina, "tamanho": tamanho, "totalPaginas": paginas, "itens": itens,
            "semAtributo": recorte.sem_atributo}


def _evidencia(relatorio: Relatorio, doc: Documento) -> dict[str, Any]:
    feed = relatorio.receita.get(FEED[doc.operacao])
    lote = relatorio.lote
    receita: dict[str, Any] | None = None
    if feed is not None and feed.evidencia is not None:
        ev = feed.evidencia
        receita = {"tipo": "LOTE_PERSISTIDO_NO_BANCO", "sha256": ev.sha256, "versaoEsquema": ev.schema_version,
                   "geradoEm": iso_z(ev.generated_at), "loteId": ev.lote_id, "versao": ev.versao,
                   "capturadoEm": iso_z(ev.captured_at),
                   "procedencia": procedencia_receita(relatorio.ambiente)}
    elif feed is not None:
        receita = {"tipo": "ARQUIVO_SINTETICO_FORMATO_OFICIAL", "sha256": feed.sha256,
                   "versaoEsquema": feed.schema_version, "geradoEm": iso_z(feed.generated_at)}
    return {
        "receita": receita,
        "sap": None if lote is None else {
            "layout": lote.lote.layout, "sha256": lote.sha256, "corte": iso_z(lote.lote.corte),
            "homologacaoApropriacao": None if lote.lote.colunaApropriacao is None
            else lote.lote.colunaApropriacao.homologacao},
    }


def detalhe(relatorio: Relatorio, ident: str) -> dict[str, Any] | None:
    doc = next((d for d in relatorio.documentos if d.doc_id == ident), None)
    if doc is None:
        return None
    ordem = ORDEM_CREDITOS if doc.operacao == "entrada" else ORDEM_DEBITOS
    estagios = [
        {"metrica": metric, "rotulo": METRICA_POR_ROTULO[metric], "grupo": GRUPO_POR_METRICA[metric],
         "campo": CAMPO_POR_METRICA[metric], "valor": _txt(registro.facts[metric].amount),
         "origemValor": registro.facts[metric].value_source, "origem": registro.origem, "modelo": registro.modelo,
         "ponteiro": registro.facts[metric].source_pointer}
        for registro in doc.registros for metric in ordem if metric in registro.facts
    ]
    return {
        **_item(doc), "contexto": contexto(relatorio), "estagiosReceita": estagios,
        "registrosReceita": [{"origem": r.origem, "modelo": r.modelo, "emissao": r.emissao, "registro": r.registro,
                              "atualizacao": iso_z(r.atualizacao),
                              "lote": None if r.lote is None else {"loteId": r.lote.lote_id, "sha256": r.lote.sha256,
                                                                   "capturedAt": iso_z(r.lote.captured_at)}}
                             for r in doc.registros],
        "linhasSap": [{"itemId": linha.itemId, "numeroNf": linha.numeroNf, "cnpjParceiro": linha.cnpjParceiro,
                       "valorCbs": _txt(linha.valorCbs), "creditoApropriado": _txt(linha.creditoApropriado),
                       "referencia": f"/linhas/{index}"} for index, linha in doc.linhas],
        "somaLinhasSap": _txt(_soma(linha.valorCbs for _, linha in doc.linhas)) if doc.linhas else None,
        "evidencia": _evidencia(relatorio, doc),
    }
