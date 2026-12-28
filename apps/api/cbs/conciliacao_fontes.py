"""Entrada do motor de débitos a partir dos dados gravados (SPEC 04A-2b.1, ADR 012 · adendo).

Lê, no corte pedido, a evidência de cobertura, os fatos vigentes da Receita (RfbFactVersion) e os fatos dos lotes SAP
que valem no período (cadeia de cbs.coverage) e monta a `Entrada` do motor. O corte e o escopo são aplicados pela
persistência; aqui se decide cobertura e recusa. Nada é truncado nem descartado em silêncio: o que não pode ser
comparado vira `Recusa`, e leituras que não batem com a evidência viram indisponibilidade (503), sempre sem gravar.

Premissas provisórias, sem aprovação do Fiscal (NAO_APROVADA):
- só DEBITO_APURADO dos dois lados; as demais métricas ficam fora da comparação;
- modelo SAP = posições 21 e 22 da chave; modelo da Receita = `documento`; origem SAP = "0". Origem da Receita
  diferente de 0 forma grupo próprio e fica COBERTURA_PENDENTE (diverge do ADR 014 D4);
- N:1 desligada, tolerância 0,00 e lado comprovado só com situação COMPLETA (o SAP nunca é);
- chave da Receita fora de 44 dígitos segue como veio e o motor a deixa NAO_COMPARAVEL, qualquer que seja a origem
  (04A-2b.5). Só registro sem chave recusa o run inteiro.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError, field_validator

from cbs.batches import BaseCnpj, Environment
from cbs.conciliacao_runs import MAX_ITEMS_PER_SIDE
from cbs.coverage import CoverageEvidence, SapLotEvidence, Visibility, assess, effective_sap_chain, select_visible
from cbs.motor_debitos import METRICA_COMPARAVEL, NATUREZA_COMPARAVEL, Corte, Entrada, Pa
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError
from cbs.rfb_feeds import FEED_OF_METRIC
from cbs.sap_drafts import SapFactOut
from cbs.syncs import RfbFactOut

REGRA_VERSAO = "debito-apurado-gravado-v1"
SEM_LOTE_SAP = "SEM_LOTE_SAP"
ORIGEM_NORMAL = "0"
PAGINA = 500


class DadosGravadosIn(BaseModel):
    """Escopo e corte. O corte desce ao milissegundo, a precisão do relógio do banco nos dois lados."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    environment: Environment
    baseCnpj: BaseCnpj
    pa: Pa
    corte: Corte

    @field_validator("corte")
    @classmethod
    def _milissegundos(cls, value: datetime) -> datetime:
        return value.replace(microsecond=value.microsecond // 1000 * 1000)


class Recusa(Exception):
    """422 com código estável; nada foi gravado. `quantidade` só quando o código a informa."""

    def __init__(self, code: str, quantidade: int | None = None):
        super().__init__(code)
        self.code, self.quantidade = code, quantidade


@dataclass(frozen=True)
class Leitura:
    escopo: DadosGravadosIn
    layout: str
    rfb: list[RfbFactOut]
    sap: list[tuple[str, SapFactOut]]  # (importId, fato)
    comprovada: dict[str, bool]


def _incoerente() -> PersistenceError:
    return PersistenceError("Leitura divergente da evidência de cobertura")


async def _evidencia(store: Persistence, escopo: DadosGravadosIn) -> CoverageEvidence:
    try:
        raw = await store.coverage_evidence(escopo.environment, escopo.baseCnpj, escopo.pa, METRICA_COMPARAVEL,
                                            escopo.corte)
    except NotFound:
        raise Recusa("SEM_DADOS") from None  # escopo sem solicitação à Receita
    except Conflict as error:
        if error.code == "CUTOFF_IN_FUTURE":
            raise Recusa("CORTE_NO_FUTURO") from None
        raise PersistenceError("Evidência de cobertura recusada") from None
    try:
        evidencia = CoverageEvidence.model_validate(raw)
    except ValidationError:
        raise _incoerente() from None
    if (evidencia.environment, evidencia.baseCnpj, evidencia.pa, evidencia.metric, evidencia.cutoff) != (
            escopo.environment, escopo.baseCnpj, escopo.pa, METRICA_COMPARAVEL, escopo.corte):
        raise _incoerente()
    return evidencia


def _conferir(evidencia: CoverageEvidence, visao: Visibility, cadeia: list[SapLotEvidence]) -> None:
    """Recusas que dispensam ler os fatos. Truncada vem primeiro: evidência parcial não sustenta as demais."""
    if evidencia.truncated or evidencia.sap.truncated:
        raise Recusa("EVIDENCIA_TRUNCADA")
    if len({lote.layoutVersion for lote in cadeia}) > 1:
        raise Recusa("LAYOUTS_SAP_MULTIPLOS")
    if visao.conflicts:
        raise Recusa("CONFLITO_VERSAO")
    itens_sap = sum(lote.facts for lote in cadeia)
    if max(len(visao.visible), itens_sap) > MAX_ITEMS_PER_SIDE:
        raise Recusa("ACIMA_DO_LIMITE")
    if not visao.visible and not itens_sap:
        raise Recusa("SEM_DADOS")


async def _fatos_rfb(store: Persistence, escopo: DadosGravadosIn, visao: Visibility) -> list[RfbFactOut]:
    """Fatos vigentes no corte; precisam ser exatamente as versões que a evidência elegeu."""
    fatos: list[RfbFactOut] = []
    apos: str | None = None
    while True:
        pagina = await store.list_rfb_facts(escopo.environment, escopo.baseCnpj, FEED_OF_METRIC[METRICA_COMPARAVEL],
                                            escopo.pa, after=apos, limit=PAGINA, cutoff=escopo.corte)
        fatos.extend(fato for fato in pagina.facts if fato.metric == METRICA_COMPARAVEL)
        apos = pagina.nextAfter
        if apos is None:
            break
    lidos = sorted((fato.itemKey, fato.versionSeq, fato.batchId) for fato in fatos)
    if lidos != sorted((versao.itemKey, versao.versionSeq, versao.batchId) for versao in visao.visible.values()):
        raise _incoerente()
    return fatos


async def _fatos_sap(store: Persistence, escopo: DadosGravadosIn, lote: SapLotEvidence) -> list[SapFactOut]:
    """Fatos do lote no período e na métrica; precisam ser tantos quantos a evidência contou."""
    fatos: list[SapFactOut] = []
    apos: int | None = 0
    while apos is not None and len(fatos) < lote.facts:
        pagina = await store.list_sap_lot_facts(lote.id, escopo.environment, escopo.baseCnpj, after_ordinal=apos,
                                                limit=PAGINA)
        fatos.extend(fato for fato in pagina.items if (fato.pa, fato.metric) == (escopo.pa, METRICA_COMPARAVEL))
        apos = pagina.nextAfter
    if len(fatos) != lote.facts or any(fato.cnpjBase != escopo.baseCnpj for fato in fatos):
        raise _incoerente()
    return fatos


async def ler(store: Persistence, escopo: DadosGravadosIn) -> Leitura:
    evidencia = await _evidencia(store, escopo)
    visao = select_visible(evidencia.versions, evidencia.cutoff)
    cadeia = effective_sap_chain(evidencia.sap.lots)
    _conferir(evidencia, visao, cadeia)
    rfb = await _fatos_rfb(store, escopo, visao)
    sem_chave = sum(1 for fato in rfb if fato.documentKey is None)
    if sem_chave:
        raise Recusa("CHAVE_NAO_COMPARAVEL", sem_chave)
    sap = [(lote.id, fato) for lote in cadeia for fato in await _fatos_sap(store, escopo, lote)]
    cobertura = assess(evidencia)
    return Leitura(
        escopo=escopo, layout=cadeia[0].layoutVersion if cadeia else SEM_LOTE_SAP, rfb=rfb, sap=sap,
        comprovada={"rfb": cobertura.rfb.situacao == "COMPLETA", "sap": cobertura.sap.situacao == "COMPLETA"},
    )


def montar(leitura: Leitura) -> Entrada:
    """Entrada do motor. O itemId é o ponteiro: `rfb:{factVersionId}` e `sap:{importId}:{ordinal}`."""
    escopo = leitura.escopo

    def item(item_id: str, modelo: str, origem: str, chave: str | None, valor: Any) -> dict[str, Any]:
        return {"itemId": item_id, "pa": escopo.pa, "natureza": NATUREZA_COMPARAVEL, "modelo": modelo,
                "origem": origem, "chave": chave, "metrica": METRICA_COMPARAVEL, "valor": valor}

    return Entrada.model_validate({
        "manifesto": {
            "escopo": {"ambiente": escopo.environment, "baseCnpj": escopo.baseCnpj, "pa": escopo.pa},
            "corte": escopo.corte, "layout": leitura.layout, "regraVersao": REGRA_VERSAO,
        },
        "rfb": [item(f"rfb:{fato.id}", str(fato.documento), str(fato.origem), fato.documentKey, fato.amount)
                for fato in leitura.rfb],
        "sap": [item(f"sap:{lote}:{fato.ordinal}", fato.documentKey[20:22], ORIGEM_NORMAL, fato.documentKey,
                     fato.amount) for lote, fato in leitura.sap],
        "cobertura": {lado: {"comprovada": comprovada} for lado, comprovada in leitura.comprovada.items()},
    })
