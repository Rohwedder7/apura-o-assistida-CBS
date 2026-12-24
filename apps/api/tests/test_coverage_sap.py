"""SPEC 03B · lado SAP da cobertura (classificador puro). Somente dados sintéticos; nenhum banco, nenhuma rede.

O SAP nunca é COMPLETA nesta fase (a abrangência declarada não é verificada); filiais parciais mantêm a marca PARCIAL
mesmo com lote válido (AT-04, segundo critério da SPEC 03B); o combinado nunca é COMPLETA.
"""
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from cbs.coverage import CoverageEvidence, assess, classify_sap, effective_sap_chain

T0 = datetime(2027, 2, 1, 12, 0, tzinfo=UTC)
PA = "2027-01"
COMPLETE_DECL = {
    "seq": 1, "state": "COMPLETA", "reasons": ["BASELINE_REVISADO"], "batchId": "00000000-0000-4000-8000-00000000000a",
    "baselineRef": "baseline-sint-01", "reviewer": "revisor-sintetico", "validFrom": T0.isoformat(), "validTo": None,
    "rulesVersion": "cobertura-02c.1",
}
RFB_BATCH = {"id": "00000000-0000-4000-8000-00000000000a", "version": 1, "sha256": "a" * 64,
             "capturedAt": T0.isoformat(), "generatedAt": T0.isoformat(), "recordCount": 1, "hasDeclaration": True}


def lot(version, mode="SUBSTITUI", branches="TODAS", layout="sap-sint-1", competencias=(PA,), facts=2,
        amount="1612.46", minutes=0):
    return {"id": f"00000000-0000-4000-8000-{version:012d}", "version": version, "layoutVersion": layout, "mode": mode,
            "promotedAt": (T0 + timedelta(minutes=minutes)).isoformat(), "competencias": list(competencias),
            "branches": branches, "verified": False, "facts": facts, "amount": amount}


def evidence(lots=(), promoted=None, truncated=False, metric="DEBITO_APURADO", feed="DEBITOS", complete_rfb=True):
    return CoverageEvidence.model_validate({
        "environment": "demo", "baseCnpj": "00123456", "feed": feed, "pa": PA, "metric": metric,
        "cutoff": (T0 + timedelta(hours=1)).isoformat(), "asOf": (T0 + timedelta(hours=1)).isoformat(),
        "batches": [RFB_BATCH], "declaration": COMPLETE_DECL if complete_rfb else None, "gaps": [], "versions": [],
        "truncated": False,
        "sap": {"promoted": len(lots) if promoted is None else promoted, "lots": list(lots), "truncated": truncated},
    })


def outcome(ev):
    result = classify_sap(ev)
    return result.situacao, result.motivos


def test_no_promoted_lot_is_sap_not_imported_without_03b_pending():
    assert outcome(evidence()) == ("INDETERMINADA", ["SAP_NAO_IMPORTADO"])


def test_pa_outside_every_lot_is_out_of_sap_scope():
    assert outcome(evidence(promoted=2)) == ("INDETERMINADA", ["PA_FORA_DA_ABRANGENCIA_SAP"])


def test_all_branches_is_never_complete_because_scope_is_not_verified():
    assert outcome(evidence([lot(1)])) == ("INDETERMINADA", ["ABRANGENCIA_NAO_VERIFICADA"])


def test_partial_branches_keep_partial_mark_even_for_a_valid_lot():
    assert outcome(evidence([lot(1, branches="PARCIAIS")])) == (
        "PARCIAL", ["FILIAIS_PARCIAIS", "ABRANGENCIA_NAO_VERIFICADA"])


def test_partial_branch_mark_follows_the_effective_chain():
    # Complemento parcial sobre base integral: a marca parcial vale (o complemento faz parte da cadeia).
    chain = [lot(2, mode="COMPLEMENTA", branches="PARCIAIS", minutes=2), lot(1, minutes=1)]
    assert outcome(evidence(chain))[0] == "PARCIAL"
    # Substituição integral posterior encerra a cadeia: o lote parcial antigo deixa de valer.
    replaced = [lot(3, minutes=3), *chain]
    assert outcome(evidence(replaced)) == ("INDETERMINADA", ["ABRANGENCIA_NAO_VERIFICADA"])


def test_effective_chain_stops_at_first_replacement():
    lots = evidence([lot(1), lot(2, mode="COMPLEMENTA"), lot(3), lot(4, mode="COMPLEMENTA")]).sap.lots
    assert [item.version for item in effective_sap_chain(lots)] == [4, 3]


def test_truncated_sap_evidence_is_indeterminate():
    assert outcome(evidence([lot(1)], truncated=True)) == ("INDETERMINADA", ["EVIDENCIA_SAP_TRUNCADA"])


def test_multiple_layouts_are_indeterminate():
    lots = [lot(1), lot(1, layout="sap-sint-2") | {"id": "00000000-0000-4000-8000-0000000000f1"}]
    assert outcome(evidence(lots)) == ("INDETERMINADA", ["LAYOUTS_SAP_MULTIPLOS"])


def test_metric_outside_the_sap_layout_is_indeterminate():
    ev = evidence([lot(1)], metric="CREDITO_APROPRIADO", feed="CREDITOS")
    assert outcome(ev) == ("INDETERMINADA", ["METRICA_FORA_DO_LAYOUT_SAP"])


def test_combined_never_complete_even_with_complete_rfb_and_sap_lot():
    for lots in ([lot(1)], [lot(1, branches="PARCIAIS")]):
        report = assess(evidence(lots))
        assert report.rfb.situacao == "COMPLETA"
        assert report.sap.situacao != "COMPLETA" and report.combinado.situacao != "COMPLETA"
        assert report.bloqueio.fechamentoCompleto is True
        assert "03B_PENDENTE" not in report.combinado.motivos


def test_combined_is_the_worst_side_and_merges_reasons():
    report = assess(evidence([lot(1, branches="PARCIAIS")]))
    assert report.combinado.situacao == "PARCIAL"
    assert report.combinado.motivos == ["BASELINE_REVISADO", "FILIAIS_PARCIAIS", "ABRANGENCIA_NAO_VERIFICADA"]


def test_sap_evidence_lists_only_the_effective_chain():
    lots = [lot(3, mode="COMPLEMENTA", facts=1, amount="377.90", minutes=3), lot(2, minutes=2),
            lot(1, amount="9.99", minutes=1)]
    evidencia = assess(evidence(lots)).sap.evidencia
    assert evidencia.promovidos == 3 and evidencia.truncada is False
    # A versão 1 foi substituída pela 2: continua recuperável em /lotes-sap, mas não vale no corte.
    assert [(item.versao, item.modo, item.fatos, item.valor) for item in evidencia.lotes] == [
        (3, "COMPLEMENTA", 1, "377.90"), (2, "SUBSTITUI", 2, "1612.46")]
    assert evidencia.lotes[0].confirmadoEm.endswith("Z") and evidencia.lotes[0].filiais == "TODAS"


@pytest.mark.parametrize("change", [
    {"verified": True}, {"competencias": ["2027-02"]}, {"mode": "OUTRO"}, {"branches": "ALGUMAS"},
    {"amount": 1.5}, {"promotedAt": (T0 + timedelta(hours=2)).isoformat()}, {"extra": 1},
])
def test_malformed_sap_evidence_is_rejected(change):
    with pytest.raises(ValidationError):
        evidence([lot(1) | change])


def test_more_lots_than_promoted_is_rejected():
    with pytest.raises(ValidationError):
        evidence([lot(1)], promoted=0)


def test_sap_section_is_required():
    data = evidence().model_dump(mode="json")
    del data["sap"]
    with pytest.raises(ValidationError):
        CoverageEvidence.model_validate(data)


@pytest.mark.parametrize("branches", ["TODAS", "PARCIAIS"])
def test_lote_so_de_entradas_nao_cobre_o_debito(branches):
    """SPEC 03C F4: no sap-nfe-1 a Entrada usa métrica própria; sem nenhuma Saída, o débito não tem cobertura."""
    so_entradas = lot(1, layout="sap-nfe-1", branches=branches, facts=0, amount="0.00")
    assert outcome(evidence([so_entradas])) == ("INDETERMINADA", ["SAP_SEM_SAIDAS_NO_PERIODO"])
    com_saida = [lot(2, layout="sap-nfe-1", mode="COMPLEMENTA", facts=0, amount="0.00"), lot(1, layout="sap-nfe-1")]
    assert outcome(evidence(com_saida)) == ("INDETERMINADA", ["ABRANGENCIA_NAO_VERIFICADA"])
