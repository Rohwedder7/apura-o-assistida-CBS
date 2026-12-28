"""SPEC 02H-S2 · parser emite o histórico tipado; worker faz escrita dupla com a flag. Somente dados sintéticos.

Os documentos são montados aqui com identificadores fictícios (CNPJs e chaves `SINT-*`); nenhuma página ou exemplo
oficial é copiado.
"""
import asyncio
import json
import logging
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from sync_fakes import FakeSyncStore
from test_sync_worker import (
    FIXTURE,
    BadObjectSimulator,
    complete_worker,
    create,
    drive_to_concluded,
    simulator,
    state,
)

from cbs.batches import HistoricoIn, SourceBatchIn
from cbs.rfb_oficial import HISTORICO_DESTINO, SCHEMA_FILES, OfficialCatalog, default_official_dir
from cbs.worker import HISTORICO_FLAG, historico_tipado_ligado

TICKET = "tq-sintetico-02h"
ROOT = "00123456"
GERADO = "2026-08-27T14:48:05.123456-03:00"
CATALOG = OfficialCatalog.load(default_official_dir())


def run(coroutine):
    return asyncio.run(coroutine)


def schema_leaves(node: Any, defs: dict[str, Any], path: str = "") -> set[str]:
    """Caminhos (sem índice) de toda propriedade folha do schema, resolvendo $ref local e oneOf."""
    if "$ref" in node:
        return schema_leaves(defs[node["$ref"].removeprefix("#/$defs/")], defs, path)
    if "oneOf" in node:
        return set().union(*(schema_leaves(branch, defs, path) for branch in node["oneOf"]))
    if node.get("type") == "object":
        return set().union(*(schema_leaves(child, defs, f"{path}/{name}")
                             for name, child in node.get("properties", {}).items()))
    if node.get("type") == "array":
        return schema_leaves(node["items"], defs, path)
    return {path}


@pytest.mark.parametrize("feed", list(SCHEMA_FILES))
def test_every_property_of_the_current_schema_has_a_destination(feed):
    """Falha se a Receita acrescentar (ou retirar) uma propriedade: todo campo do arquivo precisa de destino."""
    schema = json.loads((default_official_dir() / SCHEMA_FILES[feed]).read_text(encoding="utf-8"))
    assert schema_leaves(schema, schema.get("$defs", {})) == set(HISTORICO_DESTINO[feed])


def debit_document(**overrides) -> dict[str, Any]:
    full = {"excedente": 1.01, "apurado": 70.0, "inexigivel": 2.02, "suspenso": 3.03, "pgtoAntecipado": 4.04,
            "extinto": 0, "saldoDevedor": 59.9}
    return {
        "tiqueteSolicitacao": TICKET, "ni": ROOT, "niConsumidor": "01234567890", "geradoEm": GERADO,
        "apuracao": [{"pa": "06/2026", "debitos": [
            {"origem": 0, "documento": 55, "chave": "SINT-02H-D1", "emissao": "2026-06-03T04:53:58Z",
             "registro": "2026-08-13T21:19:16Z", "atualizacao": "2026-08-13T21:19:16.123456Z", "cbs": full},
            {"origem": 20, "documento": 98, "chave": "SINT-02H-D2", "emissao": "2026-06-03T04:53:58Z",
             "registro": "2026-08-13T21:19:16Z", "atualizacao": "2026-08-13T21:19:16Z",
             "cbs": {"apurado": 10, "saldoDevedor": 0.0}},
        ]}],
        **overrides,
    }


def parse(feed: str, document: dict[str, Any]):
    return CATALOG.parse(feed, json.dumps(document).encode(), TICKET, ROOT)


def test_debit_history_keeps_every_field_null_for_omitted_and_zero_for_informed():
    batch = parse("DEBITOS", debit_document())
    historico = HistoricoIn.model_validate(batch.historico)
    wire = historico.model_dump(mode="json")
    assert {k: wire[k] for k in ("tiqueteSolicitacao", "ni", "niInformado", "niConsumidor", "geradoEm")} == {
        "tiqueteSolicitacao": TICKET, "ni": ROOT, "niInformado": ROOT, "niConsumidor": "01234567890",
        "geradoEm": GERADO,
    }
    first, second = wire["registros"]
    assert first == {
        "ordinal": 1, "pa": "2026-06", "origem": 0, "documento": 55, "chave": "SINT-02H-D1",
        "emissao": "2026-06-03T04:53:58Z", "registro": "2026-08-13T21:19:16Z",
        "atualizacao": "2026-08-13T21:19:16.123456Z", "sourcePointer": "/apuracao/0/debitos/0",
        "valores": {"apurado": "70.00", "saldoDevedor": "59.90", "extinto": "0.00", "excedente": "1.01",
                    "inexigivel": "2.02", "suspenso": "3.03", "pgtoAntecipado": "4.04"},
    }
    # Omitido = null (nunca zero); zero informado = "0.00"; obrigatório zero continua "0.00".
    assert second["valores"] == {"apurado": "10.00", "saldoDevedor": "0.00", "extinto": None, "excedente": None,
                                 "inexigivel": None, "suspenso": None, "pgtoAntecipado": None}
    # Paridade local: o par (fato EAV, histórico) bate métrica a métrica.
    omitted = {(fact.item_key, fact.metric) for fact in batch.facts if fact.value_source == "OMITIDO_ZERO"}
    assert omitted == {("of1:20:98:SINT-02H-D2", metric) for metric in (
        "DEBITO_EXTINTO", "DEBITO_EXCEDENTE", "DEBITO_INEXIGIVEL", "DEBITO_SUSPENSO", "DEBITO_PGTO_ANTECIPADO")}


def test_credit_history_flattens_the_appropriation_tree():
    document = {
        "tiqueteSolicitacao": TICKET, "ni": ROOT, "niConsumidor": "01234567000199", "geradoEm": GERADO,
        "apuracao": [{"pa": "07/2026", "creditos": [{
            "origem": 52, "documento": 55, "chave": "SINT-02H-C1", "emissao": "2026-07-01T00:00:00Z",
            "registro": "2026-07-02T00:00:00Z", "atualizacao": "2026-07-03T00:00:00Z",
            "cbs": {"excedente": 1, "apurado": 20, "apropriacao": {
                "inapropriavel": 2, "suspenso": 3, "prescrito": 4, "aApropriar": 5, "apropriado": 6,
                "utilizacao": {"inutilizavel": 7, "utilizado": 8, "restabelecido": 9,
                               "naoUtilizado": {"saldoCredor": 10, "pedidoRessarcimento": 0}}}},
        }]}],
    }
    wire = HistoricoIn.model_validate(parse("CREDITOS", document).historico).model_dump(mode="json")
    assert wire["niConsumidor"] == "01234567000199"
    assert wire["registros"][0]["valores"] == {
        "apurado": "20.00", "aApropriar": "5.00", "apropriado": "6.00", "utilizado": "8.00", "saldoCredor": "10.00",
        "excedente": "1.00", "inapropriavel": "2.00", "suspenso": "3.00", "prescrito": "4.00",
        "inutilizavel": "7.00", "restabelecido": "9.00", "pedidoRessarcimento": "0.00",
    }


def payments_document() -> dict[str, Any]:
    return {
        "tiqueteSolicitacao": TICKET, "ni": ROOT, "niConsumidor": "01234567890", "geradoEm": GERADO,
        "apuracao": [{"dataArrecadacao": "2026-08-20", "pagamentos": [
            {"numeroDARF": "09990000000000001", "tipo": 1, "niAdquirente": "00012345000199", "composicao": [
                {"sequencial": 1, "pa": "08/2026", "vencimento": "2026-09-20T00:00:00-03:00",
                 "niContribuinte": "00098765000100", "chaveDFE": "SINT-DFE-1", "principal": 100, "multa": 0,
                 "juros": 3, "total": 103}]},
            {"numeroDARF": "09990000000000002", "tipo": 2, "niContribuinte": "00012345000199", "composicao": [
                {"sequencial": 1, "pa": "08/2026", "vencimento": "2026-09-20", "principal": 50, "multa": 1,
                 "juros": 0.5, "total": 51.5}]},
        ]}],
    }


def test_rad_and_pcont_keep_darf_level_and_composition_nis_apart():
    wire = HistoricoIn.model_validate(parse("PAGAMENTOS", payments_document()).historico).model_dump(mode="json")
    rad, pcont = wire["registros"]
    assert {k: rad[k] for k in ("ordinal", "dataArrecadacao", "numeroDarf", "tipo", "niAdquirente",
                                "niContribuinte", "sourcePointer")} == {
        "ordinal": 1, "dataArrecadacao": "2026-08-20", "numeroDarf": "09990000000000001", "tipo": 1,
        "niAdquirente": "00012345000199", "niContribuinte": None, "sourcePointer": "/apuracao/0/pagamentos/0"}
    assert rad["composicao"] == [{
        "ordinal": 1, "sequencial": 1, "pa": "2026-08", "vencimento": "2026-09-20T00:00:00-03:00",
        "niContribuinte": "00098765000100", "niFornecedor": None, "chaveDfe": "SINT-DFE-1", "principal": "100.00",
        "multa": "0.00", "juros": "3.00", "total": "103.00", "sourcePointer": "/apuracao/0/pagamentos/0/composicao/0"}]
    assert (pcont["niAdquirente"], pcont["niContribuinte"]) == (None, "00012345000199")
    assert pcont["composicao"][0]["niContribuinte"] is None, "o NI do DARF PCONT não desce à composição"
    assert pcont["composicao"][0]["ordinal"] == 2 and pcont["composicao"][0]["vencimento"] == "2026-09-20"
    assert pcont["composicao"][0]["juros"] == "0.50"


def test_collection_keeps_supplier_and_optional_dfe_key():
    document = payments_document()
    document["apuracao"][0]["pagamentos"] = [{"numeroDARF": "09990000000000003", "tipo": 1, "composicao": [
        {"sequencial": 1, "pa": "08/2026", "vencimento": "2026-09-20", "niFornecedor": "00055566000177",
         "principal": 1, "multa": 0, "juros": 0, "total": 1}]}]
    wire = HistoricoIn.model_validate(parse("RECOLHIMENTOS", document).historico).model_dump(mode="json")
    [darf] = wire["registros"]
    assert (darf["niAdquirente"], darf["niContribuinte"]) == (None, None)
    assert darf["composicao"][0]["niFornecedor"] == "00055566000177"
    assert darf["composicao"][0]["chaveDfe"] is None


def test_leading_zero_root_and_full_cnpj_ni_are_kept_as_text():
    batch = parse("DEBITOS", debit_document(ni=f"{ROOT}000199"))
    wire = HistoricoIn.model_validate(batch.historico).model_dump(mode="json")
    assert (wire["ni"], wire["niInformado"]) == ("00123456", "00123456000199")
    assert isinstance(wire["ni"], str) and wire["ni"].startswith("00")


def test_history_model_is_strict_and_hides_the_consumer_ni():
    historico = HistoricoIn.model_validate(parse("DEBITOS", debit_document()).historico)
    assert "01234567890" not in repr(historico), "niConsumidor (possivelmente CPF) fora de repr/log"
    data = historico.model_dump()
    with pytest.raises(ValidationError):
        HistoricoIn.model_validate({**data, "niInformado": "99999999"})
    with pytest.raises(ValidationError):
        HistoricoIn.model_validate({**data, "extra": 1})
    registro = data["registros"][0]
    with pytest.raises(ValidationError):
        HistoricoIn.model_validate({**data, "registros": [{**registro, "valores": {
            **registro["valores"], "apurado": 1.5}}]})


def batch_in(feed: str, historico: dict[str, Any] | None) -> SourceBatchIn:
    parsed = parse(feed, debit_document())
    from cbs.worker import BatchItemIn  # mesmo construtor de itens do worker

    items = [BatchItemIn(
        ordinal=fact.ordinal, key=fact.item_key, amount=fact.amount, pa=fact.pa, metric=fact.metric,
        originAt=fact.origin_at, originSource=fact.origin_source, origem=fact.origem, documento=fact.documento,
        documentKey=fact.document_key, sourcePointer=fact.source_pointer, valueSource=fact.value_source,
        attributes=dict(fact.attributes)) for fact in parsed.facts]
    return SourceBatchIn(
        requestId="00000000-0000-4000-8000-000000000001", environment="demo", baseCnpj=ROOT, origin=f"RFB_{feed}",
        sha256=parsed.sha256, schemaVersion=parsed.schema_version, generatedAt=parsed.generated_at,
        recordCount=parsed.record_count, items=items,
        coverage={"state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "rulesVersion": "r1", "baselineRef": None,
                  "reviewer": None, "basedOnSeq": None},
        historico=historico)


def test_payload_without_history_is_the_previous_body_and_with_history_adds_only_the_field():
    parsed = parse("DEBITOS", debit_document())
    without = batch_in("DEBITOS", None).payload()
    with_history = batch_in("DEBITOS", parsed.historico).payload()
    assert "historico" not in without
    assert {key: value for key, value in with_history.items() if key != "historico"} == without
    assert with_history["historico"]["registros"][1]["valores"]["extinto"] is None
    with pytest.raises(ValidationError):
        batch_in("DEBITOS", parse("PAGAMENTOS", payments_document()).historico)  # forma de DARF no feed de débito


def test_flag_parsing_is_closed():
    assert historico_tipado_ligado({}) is True
    assert historico_tipado_ligado({HISTORICO_FLAG: "on"}) is True
    assert historico_tipado_ligado({HISTORICO_FLAG: " OFF "}) is False
    with pytest.raises(ValueError, match=HISTORICO_FLAG):
        historico_tipado_ligado({HISTORICO_FLAG: "talvez"})


def _promote(tmp_path: Path, historico_tipado: bool):
    tmp_path.mkdir()
    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    w.historico_tipado = historico_tipado
    drive_to_concluded(store, sim, w)
    assert run(w.run_once()) == "baixada"
    [batch] = store.batches.values()
    return batch


class RelogioFixo(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 12, 4, 13, 0, tzinfo=UTC).astimezone(tz)


def test_worker_dual_write_sends_history_and_flag_off_reproduces_the_current_body(tmp_path, caplog, monkeypatch):
    # O simulador grava geradoEm com o relógio do processo: sem fixá-lo, a virada do segundo muda o arquivo (e o sha256).
    # O download confere a validade do link com o próprio relógio, por isso os dois módulos usam o mesmo instante.
    for modulo in ("cbs.rfb_simulator", "cbs.rfb_download"):
        monkeypatch.setattr(f"{modulo}.datetime", RelogioFixo)
    caplog.set_level(logging.DEBUG)
    on = _promote(tmp_path / "on", True)
    off = _promote(tmp_path / "off", False)
    assert on.historico is not None and off.historico is None
    assert "historico" not in off.payload()
    # Mesmo arquivo do simulador: fora o histórico e o id da solicitação, o corpo é idêntico.
    def body(batch):
        return {key: value for key, value in batch.payload().items() if key not in ("historico", "requestId")}

    assert on.generatedAt == RelogioFixo.now(UTC)
    assert body(on) == body(off)
    assert on.historico.registros and on.historico.niConsumidor not in caplog.text


def test_schema_rejection_carries_the_schema_version_for_the_drift(tmp_path):
    store = FakeSyncStore()
    sim = BadObjectSimulator(json.loads(FIXTURE.read_text(encoding="utf-8")), seed="semente-sintetica")
    w = complete_worker(store, sim, tmp_path)
    reg = create(store)
    for _ in range(6):
        if run(w.run_once()) == "arquivo_rejeitado":
            break
        store.advance(300)
    assert state(store, reg)["errorCode"] == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    rejected = [t for t in store.transitions if t.outcome == "DOWNLOAD_REJECTED"]
    assert [t.schemaVersion for t in rejected] == [CATALOG.schema_version("DEBITOS")]


def test_history_divergence_is_a_non_retryable_rejection(tmp_path):
    from cbs.persistence import Rejected

    store, sim = FakeSyncStore(), simulator()
    w = complete_worker(store, sim, tmp_path)
    reg = drive_to_concluded(store, sim, w)

    async def divergent(*_args, **_kwargs):
        raise Rejected("HISTORICO_DIVERGENTE")

    store.register_source_batch = divergent
    assert run(w.run_once()) == "arquivo_rejeitado"
    assert state(store, reg)["errorCode"] == "ARQUIVO_HISTORICO_DIVERGENTE"
    assert store.batches == {}
    assert [t.schemaVersion for t in store.transitions if t.outcome == "DOWNLOAD_REJECTED"] == [None]
    assert Decimal("0.00") == Decimal(0)
