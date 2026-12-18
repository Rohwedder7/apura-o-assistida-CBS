import asyncio
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from cbs import auth
from cbs.main import app, fixtures_dir
from cbs.reconcile import Status, reconcile


def get(path: str) -> httpx.Response:
    async def request():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.get(path)
    return asyncio.run(request())


def test_demo_dashboard_has_exact_amounts():
    # SPEC 06A: a política central lê a sessão pela persistência (fake), então o teste abre uma sessão de verdade.
    from test_auth_companies import Client, FakeStore, register

    from cbs.persistence import get_persistence

    fake = FakeStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    try:
        client = Client()
        assert register(client).status_code == 201
        body = client.call("GET", "/api/demo/dashboard").json()
    finally:
        app.dependency_overrides.clear()
    assert body["ambiente"] == "demo"
    assert body["totalReceita"] == "2123.45"
    assert body["totalSap"] == "2193.35"
    assert body["cnpjBase"] == "00123456"
    assert body["contagem"]["conciliado"] == 2
    assert body["contagem"]["so_sap"] == body["contagem"]["so_receita"] == 1
    assert [row["delta"] for row in body["linhas"] if row["status"] == "divergente"] == ["0.10"]


def test_incomplete_coverage_prevents_unilateral_absence():
    [row] = reconcile([], [("doc", Decimal("0.00"))], complete=False)
    assert row.status == Status.COBERTURA_PENDENTE
    assert row.delta is None


def test_duplicate_amounts_are_not_silently_summed():
    with pytest.raises(ValueError, match="Chave repetida"):
        reconcile([("doc", Decimal("0.00"))] * 2, [], complete=True)


def test_configured_fixtures_ignore_shallow_container_layout():
    # Na imagem Docker o módulo fica em /app/cbs/main.py, sem parents[3].
    assert fixtures_dir(Path("/app/cbs/main.py"), "/app/fixtures") == Path("/app/fixtures")


def test_unconfigured_persistence_is_not_ready(monkeypatch):
    monkeypatch.delenv("CBS_PERSISTENCE_URL", raising=False)
    assert get("/api/ready").status_code == 503
