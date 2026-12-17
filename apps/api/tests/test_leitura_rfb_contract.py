"""SPEC 02E · contrato FastAPI → serviço de persistência para as leituras RFB. Somente dados sintéticos.

O transporte HTTP é httpx.MockTransport; nenhum PostgreSQL ou Receita é acessado.
"""
import asyncio

import httpx
import pytest
from pydantic import ValidationError

from cbs.persistence import CursorNotFound, NotFound, Persistence

TOKEN = "local-demo-test-token-0000000000"
JOB_ID = "00000000-0000-4000-8000-0000000000cc"
LOT_ID = "00000000-0000-4000-8000-0000000000ee"
FACT_ID = "00000000-0000-4000-8000-0000000000ff"


def store(handler):
    seen: list[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return Persistence("http://persistencia.invalid", TOKEN, transport=httpx.MockTransport(recording)), seen


def run(coroutine):
    return asyncio.run(coroutine)


def fact(**overrides):
    row = {
        "id": FACT_ID, "batchId": LOT_ID, "ordinal": 1, "feed": "DEBITOS", "pa": "2026-11", "metric": "DEBITO_APURADO",
        "amount": "10.00", "valueSource": None, "itemKey": "K1", "origem": None, "documento": None, "documentKey": None,
        "tipo": None, "numeroDarf": None, "sequencial": None, "perspective": None, "sourcePointer": None,
        "versionSeq": 1, "originAt": "2026-12-01T12:00:00.000Z", "originSource": "GERADO_EM",
        "knownAt": "2026-12-01T12:00:01.000Z",
    }
    row.update(overrides)
    return row


def test_list_syncs_path_and_params():
    persistence, seen = store(lambda _r: httpx.Response(200, json={"items": [], "nextAfter": None}))
    page = run(persistence.list_syncs("demo", "99900001", feed="DEBITOS", after=JOB_ID, limit=7))
    assert page.items == [] and page.nextAfter is None
    [request] = seen
    assert request.method == "GET" and request.url.path == "/internal/v1/syncs"
    assert dict(request.url.params) == {"environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS",
                                        "after": JOB_ID, "limit": "7"}
    persistence, seen = store(lambda _r: httpx.Response(200, json={"items": [], "nextAfter": None}))
    run(persistence.list_syncs("demo", "99900001"))
    assert dict(seen[0].url.params) == {"environment": "demo", "baseCnpj": "99900001", "limit": "50"}


def test_lot_facts_and_latest_facts_paths_and_params():
    persistence, seen = store(lambda _r: httpx.Response(200, json={"facts": [fact()], "nextAfterOrdinal": None}))
    page = run(persistence.list_rfb_lot_facts(LOT_ID, "demo", "99900001", after_ordinal=3, limit=9))
    assert page.facts[0].amount == "10.00"
    assert seen[0].url.path == f"/internal/v1/source-batches/{LOT_ID}/facts"
    assert dict(seen[0].url.params) == {"environment": "demo", "baseCnpj": "99900001", "afterOrdinal": "3",
                                        "limit": "9"}
    persistence, seen = store(lambda _r: httpx.Response(200, json={"facts": [fact(conflitoVersao=True)],
                                                                    "nextAfter": FACT_ID}))
    page = run(persistence.list_rfb_facts("demo", "99900001", "DEBITOS", "2026-11", after=FACT_ID, limit=2))
    assert page.nextAfter == FACT_ID
    assert page.facts[0].conflitoVersao is True
    assert seen[0].url.path == "/internal/v1/rfb-facts"
    assert dict(seen[0].url.params) == {"environment": "demo", "baseCnpj": "99900001", "feed": "DEBITOS",
                                        "pa": "2026-11", "after": FACT_ID, "limit": "2"}


def test_not_found_and_cursor_not_found():
    persistence, _ = store(lambda _r: httpx.Response(404, json={"code": "NOT_FOUND"}))
    with pytest.raises(NotFound) as caught:
        run(persistence.list_rfb_lot_facts(LOT_ID, "demo", "99900001"))
    assert not isinstance(caught.value, CursorNotFound)
    persistence, _ = store(lambda _r: httpx.Response(404, json={"code": "CURSOR_NOT_FOUND"}))
    with pytest.raises(CursorNotFound):
        run(persistence.list_syncs("demo", "99900001", after=JOB_ID))
    with pytest.raises(CursorNotFound):
        run(persistence.list_rfb_facts("demo", "99900001", "DEBITOS", "2026-11", after=FACT_ID))


@pytest.mark.parametrize("amount", [10.0, 10, "10.0", "1e3", "10.001"])
def test_numeric_or_malformed_amount_is_rejected(amount):
    persistence, _ = store(lambda _r: httpx.Response(200, json={"facts": [fact(amount=amount, conflitoVersao=False)],
                                                                    "nextAfter": None}))
    with pytest.raises(ValidationError):
        run(persistence.list_rfb_facts("demo", "99900001", "DEBITOS", "2026-11"))


def test_02h_latest_facts_require_conflict_flag():
    """SPEC 02H-S0: rfb-facts sem conflitoVersao (persistência antiga) não passa no contrato."""
    persistence, _ = store(lambda _r: httpx.Response(200, json={"facts": [fact()], "nextAfter": None}))
    with pytest.raises(ValidationError):
        run(persistence.list_rfb_facts("demo", "99900001", "DEBITOS", "2026-11"))
