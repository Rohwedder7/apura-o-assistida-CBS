"""Dicionário de métricas fiscais dos relatórios (SPEC 04E · S0). Módulo puro e imutável.

Única fonte de id, nome, significado, campo oficial, fórmula, granularidade, período, limitação, teste e aprovação
fiscal de cada indicador. `cbs.relatorios` deriva `ROTULOS` e `INDICADORES` daqui; a persistência nunca conhece estas
regras (recebe só enums de medida, dimensão, filtro, ordenação e corte).

Regras gerais (premissas `NAO_APROVADA` pelo Fiscal, ADR 014, salvo a decisão registrada no saldo líquido):
- Todo total é calculado pela aplicação (o retorno da Receita é por documento): "calculado pela aplicação".
- Ausência x zero (ADR 013 D9): opcional omitido em registro existente = 0,00 `OMITIDO_ZERO`; sem registro = ausente.
- Pai e filho (`filhos`) nunca são somados entre si; entrada nunca é somada com saída (`somaveis`).
- Apropriado ≠ saldo credor disponível ≠ a apropriar; "liberado" não existe no retorno oficial (`TERMOS_SEM_CAMPO`).
"""
from dataclasses import dataclass, fields
from types import MappingProxyType
from typing import Literal

Situacao = Literal["IMPLEMENTADA", "PLANEJADA"]
# Versão do motor de indicadores: entra na chave do cache da Receita e na memória de cálculo do saldo líquido.
MOTOR_VERSAO = "05l-f2.1"
Fonte = Literal["RECEITA", "SAP", "APLICACAO"]
Operacao = Literal["entrada", "saida", "ambas"]
Sinal = Literal["NAO_SE_APLICA", "POSITIVO_A_PAGAR", "DIFERENCA_SAP_MENOS_RECEITA"]

# Campos que nunca podem ficar vazios (o teste de completude e o __post_init__ conferem os mesmos).
CAMPOS_OBRIGATORIOS = ("id", "nome", "significado", "campo_oficial", "formula", "granularidade", "periodo",
                       "limitacao", "teste", "aprovacao_fiscal", "situacao", "operacao", "fonte", "grupo", "sinal")

SOMA_CAMPO = "Soma do campo nos documentos do recorte com registro da Receita"
GRANULARIDADE_DOCUMENTO = "Documento (chave de acesso) por natureza e PA; soma calculada pela aplicação"
PERIODO_PA = "PA (YYYY-MM) da apuração, na versão vigente no corte de conhecimento"
LIMITACAO_RECEITA = ("Retorno da Receita é por documento, sem total oficial de período; registro com origem ≠ 0 ou "
                     "mais de um registro por chave entra com ressalva; documento em conflito de versão fica fora")
LIMITACAO_SAP = ("Layout SAP sap-rel-1 sintético, sem homologação; soma N:1 por chave não aprovada; documento "
                 "ambíguo fica fora")
TESTE_DOMINIO = "tests/test_relatorios_dominio.py"
TESTE_GOLDEN = "tests/test_relatorios_golden.py"
TESTE_DICIONARIO = "tests/test_relatorios_metricas.py"
TESTE_SALDO = "tests/test_relatorios_saldo_liquido.py"

# Termos que o usuário pode procurar e que NÃO têm campo no retorno oficial (api-rfb, schemas 1.5).
TERMOS_SEM_CAMPO = MappingProxyType({
    "liberado": ("Não há campo 'liberado' no retorno oficial. Não confundir com 'apropriado' (cbs.apropriacao."
                 "apropriado) nem com o saldo credor disponível (naoUtilizado.saldoCredor)."),
})


@dataclass(frozen=True)
class Metrica:
    id: str
    nome: str
    significado: str
    campo_oficial: str  # caminho no retorno oficial da Receita, no layout SAP ou expressão da aplicação
    formula: str
    granularidade: str
    periodo: str
    limitacao: str
    teste: str  # arquivo de teste (relativo a apps/api) que cobre a métrica
    situacao: Situacao
    operacao: Operacao
    fonte: Fonte
    grupo: str
    visoes: tuple[str, ...] = ()
    metrica_eav: str | None = None  # RfbFactVersion.metric (só fonte RECEITA)
    coluna_tipada: str | None = None  # coluna de RfbDebitoVersao/RfbCreditoVersao (só fonte RECEITA)
    filhos: tuple[str, ...] = ()  # componentes de um subtotal: nunca somados com o pai
    sinal: Sinal = "NAO_SE_APLICA"
    aprovacao_fiscal: Literal["NAO_APROVADA"] = "NAO_APROVADA"

    def __post_init__(self) -> None:
        for nome in CAMPOS_OBRIGATORIOS:
            if not getattr(self, nome):
                raise ValueError("métrica com campo obrigatório vazio")
        if self.aprovacao_fiscal != "NAO_APROVADA":
            raise ValueError("aprovação fiscal só muda por decisão registrada")
        if self.id in self.filhos or len(set(self.filhos)) != len(self.filhos):
            raise ValueError("filhos inválidos")
        if (self.fonte == "RECEITA") != (self.metrica_eav is not None and self.coluna_tipada is not None):
            raise ValueError("métrica da Receita exige métrica EAV e coluna tipada")


def _receita(ident: str, nome: str, grupo: str, metrica_eav: str, coluna: str, campo: str, significado: str,
             visoes: tuple[str, ...]) -> Metrica:
    operacao: Operacao = "entrada" if metrica_eav.startswith("CREDITO_") else "saida"
    return Metrica(
        id=ident, nome=nome, significado=significado, campo_oficial=campo, formula=SOMA_CAMPO,
        granularidade=GRANULARIDADE_DOCUMENTO, periodo=PERIODO_PA, limitacao=LIMITACAO_RECEITA, teste=TESTE_GOLDEN,
        situacao="IMPLEMENTADA", operacao=operacao, fonte="RECEITA", grupo=grupo, visoes=visoes,
        metrica_eav=metrica_eav, coluna_tipada=coluna,
    )


_APROPRIACAO = "cbs.apropriacao"
_UTILIZACAO = f"{_APROPRIACAO}.utilizacao"
_NAO_UTILIZADO = f"{_UTILIZACAO}.naoUtilizado"

_LISTA: tuple[Metrica, ...] = (
    # ---- créditos (ENTRADA, feed CREDITOS); ordem = ordem da visão "creditos" ----
    _receita("credito_apurado", "Crédito apurado", "apuracao", "CREDITO_APURADO", "apurado", "cbs.apurado",
             "CBS de crédito apurada pela Receita no documento de entrada", ("creditos", "conciliacao")),
    _receita("credito_excedente", "Excedente", "apuracao", "CREDITO_EXCEDENTE", "excedente", "cbs.excedente",
             "Parcela de crédito apurado excedente informada pela Receita", ("creditos",)),
    _receita("credito_apropriado", "Apropriado pela Receita", "apropriacao", "CREDITO_APROPRIADO", "apropriado",
             f"{_APROPRIACAO}.apropriado",
             "Crédito que a Receita registra como apropriado. Não é saldo disponível nem valor a apropriar",
             ("creditos", "conciliacao")),
    _receita("credito_a_apropriar", "A apropriar", "apropriacao", "CREDITO_A_APROPRIAR", "aApropriar",
             f"{_APROPRIACAO}.aApropriar", "Crédito ainda não apropriado segundo a Receita", ("creditos",)),
    _receita("credito_suspenso", "Suspenso", "apropriacao", "CREDITO_SUSPENSO", "suspenso",
             f"{_APROPRIACAO}.suspenso", "Crédito com apropriação suspensa", ("creditos",)),
    _receita("credito_inapropriavel", "Inapropriável", "apropriacao", "CREDITO_INAPROPRIAVEL", "inapropriavel",
             f"{_APROPRIACAO}.inapropriavel", "Crédito que não pode ser apropriado", ("creditos",)),
    _receita("credito_prescrito", "Prescrito", "apropriacao", "CREDITO_PRESCRITO", "prescrito",
             f"{_APROPRIACAO}.prescrito", "Crédito prescrito", ("creditos",)),
    _receita("credito_utilizado", "Utilizado", "utilizacao", "CREDITO_UTILIZADO", "utilizado",
             f"{_UTILIZACAO}.utilizado", "Crédito apropriado já utilizado", ("creditos",)),
    _receita("credito_inutilizavel", "Inutilizável", "utilizacao", "CREDITO_INUTILIZAVEL", "inutilizavel",
             f"{_UTILIZACAO}.inutilizavel", "Crédito apropriado que não pode ser utilizado", ("creditos",)),
    _receita("credito_restabelecido", "Restabelecido", "utilizacao", "CREDITO_RESTABELECIDO", "restabelecido",
             f"{_UTILIZACAO}.restabelecido", "Crédito restabelecido", ("creditos",)),
    _receita("credito_saldo", "Saldo disponível para utilização (saldo credor)", "nao_utilizado", "CREDITO_SALDO",
             "saldoCredor", f"{_NAO_UTILIZADO}.saldoCredor",
             "Saldo credor não utilizado e disponível para utilização. Não é o apropriado", ("creditos", "saldo")),
    _receita("credito_pedido_ressarcimento", "Pedido de ressarcimento", "nao_utilizado",
             "CREDITO_PEDIDO_RESSARCIMENTO", "pedidoRessarcimento", f"{_NAO_UTILIZADO}.pedidoRessarcimento",
             "Crédito não utilizado objeto de pedido de ressarcimento (fora do saldo líquido)", ("creditos",)),
    # ---- débitos (SAIDA, feed DEBITOS); ordem = ordem da visão "debitos" ----
    _receita("debito_apurado", "Débito apurado", "debito", "DEBITO_APURADO", "apurado", "cbs.apurado",
             "CBS de débito apurada pela Receita no documento de saída", ("debitos", "conciliacao")),
    _receita("debito_extinto", "Extinto", "debito", "DEBITO_EXTINTO", "extinto", "cbs.extinto",
             "Débito extinto (pagamentos e compensações já refletidos pela Receita)", ("debitos",)),
    _receita("debito_suspenso", "Suspenso", "debito", "DEBITO_SUSPENSO", "suspenso", "cbs.suspenso",
             "Débito com exigibilidade suspensa", ("debitos",)),
    _receita("debito_saldo", "Saldo devedor", "debito", "DEBITO_SALDO", "saldoDevedor", "cbs.saldoDevedor",
             "Saldo devedor do documento após extinções, segundo a Receita", ("debitos", "saldo")),
    _receita("debito_excedente", "Excedente", "debito", "DEBITO_EXCEDENTE", "excedente", "cbs.excedente",
             "Parcela de débito excedente informada pela Receita", ("debitos",)),
    _receita("debito_inexigivel", "Inexigível", "debito", "DEBITO_INEXIGIVEL", "inexigivel", "cbs.inexigivel",
             "Débito inexigível", ("debitos",)),
    _receita("debito_pgto_antecipado", "Pagamento antecipado", "debito", "DEBITO_PGTO_ANTECIPADO", "pgtoAntecipado",
             "cbs.pgtoAntecipado", "Pagamento antecipado vinculado ao débito", ("debitos",)),
    # ---- conciliação Receita × SAP (calculada em Python sobre o SAP sintético) ----
    *(item for op, nome in (("entrada", "entradas"), ("saida", "saídas")) for item in (
        Metrica(
            id=f"{op}_sap_cbs", nome=f"CBS no SAP ({nome})", significado=f"CBS informada pelo SAP nas {nome}",
            campo_oficial="valorCbs", formula="Soma N:1 de valorCbs por chave; documentos ambíguos não entram",
            granularidade=GRANULARIDADE_DOCUMENTO, periodo="PA do lote SAP, no corte declarado pelo cenário",
            limitacao=LIMITACAO_SAP, teste=TESTE_DOMINIO, situacao="IMPLEMENTADA", operacao=op, fonte="SAP",
            grupo="sap", visoes=("conciliacao",),
        ),
        Metrica(
            id=f"{op}_delta", nome=f"Diferença SAP − Receita ({nome})",
            significado=f"Diferença entre o SAP e o apurado pela Receita nas {nome}",
            campo_oficial="valorCbs − cbs.apurado",
            formula="Soma de (SAP − Receita) dos documentos conciliados ou divergentes",
            granularidade=GRANULARIDADE_DOCUMENTO, periodo=PERIODO_PA, limitacao=f"{LIMITACAO_SAP}; tolerância 0,00",
            teste=TESTE_DOMINIO, situacao="IMPLEMENTADA", operacao=op, fonte="APLICACAO", grupo="diferenca",
            visoes=("conciliacao",), sinal="DIFERENCA_SAP_MENOS_RECEITA",
        ),
    )),
    Metrica(
        id="apropriacao_sap", nome="Crédito apropriado no SAP", significado="Crédito apropriado informado pelo SAP",
        campo_oficial="creditoApropriado",
        formula="Soma de creditoApropriado quando todas as linhas do documento informam o valor",
        granularidade=GRANULARIDADE_DOCUMENTO, periodo="PA do lote SAP, no corte declarado pelo cenário",
        limitacao=f"{LIMITACAO_SAP}; coluna de apropriação sem layout homologado", teste=TESTE_DOMINIO,
        situacao="IMPLEMENTADA", operacao="entrada", fonte="SAP", grupo="sap", visoes=("conciliacao",),
    ),
    Metrica(
        id="apropriacao_delta", nome="Diferença de apropriação (SAP − Receita)",
        significado="Diferença entre o apropriado no SAP e o apropriado pela Receita",
        campo_oficial="creditoApropriado − cbs.apropriacao.apropriado",
        formula="Soma de (SAP − apropriado pela Receita) dos documentos com apropriação conciliada ou divergente",
        granularidade=GRANULARIDADE_DOCUMENTO, periodo=PERIODO_PA, limitacao=f"{LIMITACAO_SAP}; tolerância 0,00",
        teste=TESTE_DOMINIO, situacao="IMPLEMENTADA", operacao="entrada", fonte="APLICACAO", grupo="diferenca",
        visoes=("conciliacao",), sinal="DIFERENCA_SAP_MENOS_RECEITA",
    ),
    # ---- líquidas (SPEC 04E · S4/S5): calculadas em `cbs.relatorios_saldo`, fora de INDICADORES (nunca somadas com
    # as parcelas nem entre PAs) ----
    Metrica(
        id="saldo_liquido", nome="Saldo líquido do período",
        significado=("Posição líquida do PA: positivo = a pagar; negativo = saldo credor líquido. Decisão do Fiscal "
                     "adotada em 2026-12-17, revisável. Cobertura incompleta: mostrado com aviso e memória de cálculo "
                     "quando há dado nos dois feeds; indisponivel (com motivo) se um feed estiver inteiramente sem "
                     "dado; nunca um lado sozinho como total"),
        campo_oficial=f"cbs.saldoDevedor − {_NAO_UTILIZADO}.saldoCredor",
        formula=("Σ saldoDevedor (débitos) − Σ naoUtilizado.saldoCredor (créditos), mesma versão vigente e mesmo "
                 "corte; documento em conflito sai inteiro"),
        granularidade="PA inteiro (débitos e créditos do escopo), calculado pela aplicação",
        periodo=PERIODO_PA,
        limitacao=("Pagamentos, extinto e DARF não são descontados de novo; pedidoRessarcimento fica fora; sem DARF; "
                   "não é valor a recolher; regra revisável pelo Fiscal; aprovação fiscal NAO_APROVADA"),
        teste=TESTE_SALDO, situacao="IMPLEMENTADA", operacao="ambas", fonte="APLICACAO", grupo="liquido",
        filhos=("debito_saldo", "credito_saldo"), sinal="POSITIVO_A_PAGAR",
    ),
    Metrica(
        id="posicao_competencia", nome="Posição por competência",
        significado=("Para cada PA: estoque (saldo devedor, saldo credor e saldo líquido no corte) e movimento "
                     "(débito e crédito apurados no PA), lado a lado, nunca somados entre si nem entre PAs"),
        campo_oficial="saldo_liquido por PA; cbs.apurado (movimento)",
        formula="Para cada PA do intervalo: saldo_liquido no mesmo corte (sem acumular PAs)",
        granularidade="PA", periodo="Intervalo de até 12 PAs, todos no mesmo corte de conhecimento",
        limitacao=("Mesma limitação do saldo líquido; a cobertura da Receita é declarada por feed (FeedCoverage), sem "
                   "PA: a mesma situação vale para todos os PAs; aprovação fiscal NAO_APROVADA"),
        teste=TESTE_SALDO, situacao="IMPLEMENTADA", operacao="ambas", fonte="APLICACAO", grupo="liquido",
        filhos=("saldo_liquido",), sinal="POSITIVO_A_PAGAR",
    ),
)


def _montar() -> MappingProxyType:
    mapa = {item.id: item for item in _LISTA}
    if len(mapa) != len(_LISTA):
        raise ValueError("id de métrica repetido")
    for item in _LISTA:
        if any(filho not in mapa for filho in item.filhos):
            raise ValueError("filho inexistente")
    return MappingProxyType(mapa)


METRICAS = _montar()
if not {campo.name for campo in fields(Metrica)} >= set(CAMPOS_OBRIGATORIOS):  # pragma: no cover - defesa
    raise ValueError("campo obrigatório fora da classe")


def metrica(ident: str) -> Metrica:
    return METRICAS[ident]


def ancestrais(ident: str) -> frozenset[str]:
    """Todas as métricas que têm `ident` como descendente (subtotais acima dela)."""
    encontrados: set[str] = set()
    fila = [ident]
    while fila:
        atual = fila.pop()
        for pai in METRICAS.values():
            if atual in pai.filhos and pai.id not in encontrados:
                encontrados.add(pai.id)
                fila.append(pai.id)
    return frozenset(encontrados)


def somaveis(ids: tuple[str, ...]) -> bool:
    """Um conjunto só pode ser somado se tiver uma única operação e nenhum par pai/filho."""
    itens = [METRICAS[i] for i in ids]
    if len({item.operacao for item in itens}) > 1 or any(item.operacao == "ambas" and len(itens) > 1 for item in itens):
        return False
    return not any(outro in ancestrais(item) for item in ids for outro in ids)
