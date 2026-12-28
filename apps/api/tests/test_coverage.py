"""SPEC 02C · AT-08 e AT-14 (camada de fatos) · classificador puro de cobertura e visão temporal.

Fixtures sintéticas em memória: nenhuma Receita, nenhum banco. A visão "conhecida no corte" escolhe, por chave de fato,
a versão de maior originAt entre as conhecidas até o corte (knownAt <= corte); empate com conteúdo divergente é
conflito sem vencedor. Sem baseline revisado a cobertura RFB nunca é COMPLETA.
"""
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from cbs.coverage import (
    RULES_VERSION,
    CoverageEvidence,
    Declaration,
    assess,
    classify_rfb,
    diff_visible,
    evidence_hash,
    ingestion_declaration,
    iso_z,
    select_visible,
)

T0 = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
BATCH_A = "00000000-0000-4000-8000-00000000000a"
BATCH_B = "00000000-0000-4000-8000-00000000000b"


def at(minutes: int) -> str:
    return (T0 + timedelta(minutes=minutes)).isoformat()


def version(key="K1", amount="10.00", origin=0, known=0, seq=1, batch=BATCH_A, content=None, source="GERADO_EM"):
    return {
        "itemKey": key, "pa": "2026-11", "metric": "DEBITO_APURADO", "amount": amount,
        "originAt": at(origin), "originSource": source, "knownAt": at(known),
        "contentHash": content or (f"{key}{amount}".encode().hex() * 64)[:64], "versionSeq": seq, "batchId": batch,
    }


def declaration(seq=1, state="INDETERMINADA", reasons=("SEM_BASELINE",), batch=BATCH_A, baseline=None,
                reviewer=None, valid_from=0, valid_to=None):
    return {
        "seq": seq, "state": state, "reasons": list(reasons), "batchId": batch, "baselineRef": baseline,
        "reviewer": reviewer, "validFrom": at(valid_from), "validTo": None if valid_to is None else at(valid_to),
        "rulesVersion": RULES_VERSION,
    }


def batch(batch_id=BATCH_A, version_no=1, captured=0, declared=True):
    return {"id": batch_id, "version": version_no, "sha256": "a" * 64, "capturedAt": at(captured),
            "generatedAt": at(captured - 1), "recordCount": 1, "hasDeclaration": declared}


NO_SAP = {"promoted": 0, "lots": [], "truncated": False}


def evidence(cut=60, batches=None, decl=None, gaps=None, versions=None, truncated=False, sap=None):
    return CoverageEvidence.model_validate({
        "environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS", "pa": "2026-11", "metric": "DEBITO_APURADO",
        "cutoff": at(cut), "asOf": at(cut), "batches": batches if batches is not None else [batch()],
        "declaration": decl, "gaps": gaps or [], "versions": versions or [], "truncated": truncated,
        "sap": NO_SAP if sap is None else sap,
    })


def test_at08_first_file_without_baseline_is_indeterminate():
    """AT-08: primeiro arquivo, sem baseline revisado: INDETERMINADA e nunca COMPLETA."""
    result = classify_rfb(evidence(decl=declaration(), versions=[version()]))
    assert result.situacao == "INDETERMINADA"
    assert "SEM_BASELINE" in result.motivos
    report = assess(evidence(decl=declaration(), versions=[version()]))
    assert report.combinado.situacao == "INDETERMINADA"
    assert report.bloqueio.fechamentoCompleto is True


def test_no_promoted_batch_is_indeterminate():
    result = classify_rfb(evidence(batches=[], decl=None))
    assert (result.situacao, result.motivos) == ("INDETERMINADA", ["SEM_LOTE_PROMOVIDO"])


def test_legacy_sint1_batch_without_facts_is_indeterminate():
    """Lote promovido antes da 02C (sint-1): sem PA/métrica, sem declaração; nunca reclassificado."""
    result = classify_rfb(evidence(batches=[batch(declared=False)], decl=None))
    assert result.situacao == "INDETERMINADA"
    assert result.motivos == ["LOTE_SEM_PA_METRICA"]


def test_truncated_evidence_is_indeterminate():
    result = classify_rfb(evidence(decl=declaration(state="COMPLETA", reasons=("BASELINE_REVISADO",),
                                                    baseline="baseline-sint-01", reviewer="revisor-sintetico"),
                                   truncated=True))
    assert result.situacao == "INDETERMINADA" and "EVIDENCIA_TRUNCADA" in result.motivos


def test_empty_file_preserves_previous_facts():
    """Arquivo vazio promovido depois não apaga fatos anteriores: a contagem visível se mantém."""
    batches = [batch(), batch(BATCH_B, 2, captured=10)]
    versions = [version("K1"), version("K2", "20.00")]
    visible = select_visible(evidence(batches=batches, decl=declaration(seq=2, batch=BATCH_B, valid_from=10),
                                      versions=versions).versions, T0 + timedelta(minutes=60))
    assert sorted(visible.visible) == [("K1", "2026-11", "DEBITO_APURADO"), ("K2", "2026-11", "DEBITO_APURADO")]
    report = assess(evidence(batches=batches, decl=declaration(seq=2, batch=BATCH_B, valid_from=10), versions=versions))
    assert report.rfb.abrangencia.fatosVisiveis == 2
    assert report.rfb.abrangencia.lotes == 2


def test_tardy_update_is_only_visible_after_known_at():
    """Atualização (originAt maior) chega depois: só aparece em cortes a partir do seu knownAt."""
    versions = [version(amount="10.00", origin=0, known=5, seq=1),
                version(amount="15.00", origin=20, known=30, seq=2, batch=BATCH_B)]
    before = select_visible(versions_of(versions), T0 + timedelta(minutes=29))
    after = select_visible(versions_of(versions), T0 + timedelta(minutes=30))
    key = ("K1", "2026-11", "DEBITO_APURADO")
    assert before.visible[key].amount == Decimal("10.00")
    assert after.visible[key].amount == Decimal("15.00")
    nothing = select_visible(versions_of(versions), T0 + timedelta(minutes=4))
    assert nothing.visible == {}


def test_old_file_arriving_late_never_wins():
    """Arquivo antigo (originAt menor) conhecido depois não substitui a versão mais nova."""
    versions = [version(amount="15.00", origin=20, known=5, seq=1),
                version(amount="10.00", origin=0, known=30, seq=2, batch=BATCH_B)]
    for minutes in (30, 45, 600):
        visible = select_visible(versions_of(versions), T0 + timedelta(minutes=minutes))
        assert visible.visible[("K1", "2026-11", "DEBITO_APURADO")].amount == Decimal("15.00")


def test_equal_origin_with_different_amount_is_conflict_without_winner():
    versions = [version(amount="10.00", origin=10, known=5, seq=1, content="1" * 64),
                version(amount="11.00", origin=10, known=6, seq=2, batch=BATCH_B, content="2" * 64)]
    visible = select_visible(versions_of(versions), T0 + timedelta(minutes=60))
    key = ("K1", "2026-11", "DEBITO_APURADO")
    assert key not in visible.visible
    assert visible.conflicts == [key]


def test_equal_origin_with_same_content_is_not_conflict():
    versions = [version(amount="10.00", origin=10, known=5, seq=1, content="3" * 64),
                version(amount="10.00", origin=10, known=6, seq=2, batch=BATCH_B, content="3" * 64)]
    visible = select_visible(versions_of(versions), T0 + timedelta(minutes=60))
    assert visible.conflicts == []
    assert visible.visible[("K1", "2026-11", "DEBITO_APURADO")].versionSeq == 1


def test_conflict_before_newer_version_is_resolved_by_newer_origin():
    versions = [version(amount="10.00", origin=10, known=5, seq=1, content="1" * 64),
                version(amount="11.00", origin=10, known=6, seq=2, content="2" * 64),
                version(amount="12.00", origin=11, known=7, seq=3, content="4" * 64)]
    visible = select_visible(versions_of(versions), T0 + timedelta(minutes=60))
    assert visible.conflicts == []
    assert visible.visible[("K1", "2026-11", "DEBITO_APURADO")].amount == Decimal("12.00")


def complete_declaration():
    return declaration(state="COMPLETA", reasons=("BASELINE_REVISADO",), baseline="baseline-sint-01",
                       reviewer="revisor-sintetico")


def test_baseline_without_gap_is_complete_for_rfb_only():
    report = assess(evidence(decl=complete_declaration(), versions=[version()]))
    assert report.rfb.situacao == "COMPLETA"
    assert report.sap.situacao == "INDETERMINADA"
    assert report.sap.motivos == ["SAP_NAO_IMPORTADO"]
    assert report.combinado.situacao != "COMPLETA", "combinado nunca é COMPLETA enquanto o SAP não é verificado"
    assert report.bloqueio.fechamentoCompleto is True


def test_baseline_with_known_gap_is_partial():
    gap = {"requestId": "00000000-0000-4000-8000-0000000000c1", "state": "EXPIRADA",
           "errorCode": "RFB_SITUACAO_EXPIRADA", "at": at(3)}
    result = classify_rfb(evidence(decl=complete_declaration(), versions=[version()], gaps=[gap]))
    assert (result.situacao, result.motivos) == ("PARCIAL", ["LACUNA_CONHECIDA"])


def test_baseline_with_conflict_is_partial():
    versions = [version(amount="10.00", origin=10, known=5, content="1" * 64),
                version(amount="11.00", origin=10, known=6, seq=2, content="2" * 64)]
    result = classify_rfb(evidence(decl=complete_declaration(), versions=versions))
    assert (result.situacao, result.motivos) == ("PARCIAL", ["CONFLITO_VERSAO"])


def test_indeterminate_declaration_with_gap_keeps_indeterminate_and_lists_gap():
    gap = {"requestId": "00000000-0000-4000-8000-0000000000c2", "state": "ERRO", "errorCode": "RFB_SITUACAO_ERRO",
           "at": at(2)}
    result = classify_rfb(evidence(decl=declaration(), versions=[version()], gaps=[gap]))
    assert result.situacao == "INDETERMINADA"
    assert result.motivos == ["SEM_BASELINE", "LACUNA_CONHECIDA"]


def test_at14_same_cut_gives_same_evidence_hash_regardless_of_order():
    """AT-14 (camada de fatos): mesmo corte e mesmas versões = mesma evidência, em qualquer ordem de chegada."""
    versions = [version("K1"), version("K2", "20.00"), version("K3", "30.00")]
    first = assess(evidence(decl=declaration(), versions=versions))
    second = assess(evidence(decl=declaration(), versions=list(reversed(versions))))
    assert first.rfb.evidencia.hash == second.rfb.evidencia.hash
    assert evidence_hash(first.rfb.evidencia.versoes) == first.rfb.evidencia.hash


def test_at14_later_cut_with_new_version_reports_changed_keys():
    """AT-14: um corte posterior com versão nova reporta exatamente as chaves alteradas."""
    versions = [version("K1", known=5), version("K2", "20.00", known=5),
                version("K2", "25.00", origin=20, known=30, seq=2, batch=BATCH_B)]
    early = select_visible(versions_of(versions), T0 + timedelta(minutes=10))
    late = select_visible(versions_of(versions), T0 + timedelta(minutes=40))
    assert diff_visible(early, late) == [("K2", "2026-11", "DEBITO_APURADO")]
    assert diff_visible(late, late) == []
    early_report = assess(evidence(cut=10, decl=declaration(), versions=versions))
    late_report = assess(evidence(cut=40, decl=declaration(), versions=versions))
    assert early_report.rfb.evidencia.hash != late_report.rfb.evidencia.hash


def test_ingestion_declaration_without_baseline_is_indeterminate():
    declared = ingestion_declaration(None)
    assert declared.state == "INDETERMINADA"
    assert declared.reasons == ["SEM_BASELINE"]
    assert declared.basedOnSeq is None and declared.baselineRef is None
    assert declared.rulesVersion == RULES_VERSION


def test_ingestion_declaration_with_reviewed_baseline_stays_indeterminate_until_chain_is_verified():
    current = Declaration.model_validate(complete_declaration())
    declared = ingestion_declaration(current)
    assert declared.state == "INDETERMINADA"
    assert declared.reasons == ["CADEIA_NAO_VERIFICADA"]
    assert declared.baselineRef == "baseline-sint-01" and declared.reviewer == "revisor-sintetico"
    assert declared.basedOnSeq == 1


@pytest.mark.parametrize("field,value", [("originAt", "2026-12-01T12:00:00"), ("amount", 10.5),
                                         ("metric", "CREDITO_SALDO"), ("pa", "2026-13")])
def test_evidence_parsing_is_strict(field, value):
    bad = version()
    bad[field] = value
    with pytest.raises(ValueError):
        evidence(decl=declaration(), versions=[bad])


@pytest.mark.parametrize("instant,expected", [
    (datetime(2026, 12, 1, 12, 0, 5, tzinfo=UTC), "2026-12-01T12:00:05Z"),
    (datetime(2026, 12, 1, 12, 0, 5, 120_000, tzinfo=UTC), "2026-12-01T12:00:05.120Z"),
    (datetime(2026, 12, 1, 12, 0, 5, 120_001, tzinfo=UTC), "2026-12-01T12:00:05.120001Z"),
    (datetime(2026, 12, 1, 22, 0, 5, tzinfo=timezone(timedelta(hours=-3))), "2026-12-02T01:00:05Z"),
])
def test_iso_z_uses_the_shortest_exact_precision_in_utc(instant, expected):
    # Horários fixos: o ramo de milissegundos não pode depender do relógio real para ser executado.
    assert iso_z(instant) == expected


def versions_of(raw):
    return evidence(versions=raw).versions
