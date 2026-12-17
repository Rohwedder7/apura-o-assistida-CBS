"""SPEC 06G · `GET /api/v1/rfb/consultas/{job_id}/auditoria` e os campos novos em `/eventos` e no teste de conexão.

Somente dados sintéticos; persistência e cofre falsos em memória (fixtures da API de credenciais).
"""
import uuid

import pytest
import test_rfb_credenciais_api as credenciais
from test_auth_companies import Client
from test_rfb_credenciais_api import envelope, operator_client

from cbs.persistence import NotFound, PersistenceError

bao, store, admin, company = credenciais.bao, credenciais.store, credenciais.admin, credenciais.company

JOB = "00000000-0000-4000-8000-0000000006a1"
ROOT = "11222333"
MARKERS = (ROOT, "11.222.333", "tq-marcador-06g", "https://api.receitafederal.gov.br", "token-marcador-06g")


def url(company_id, job=JOB):
    return f"/api/v1/rfb/consultas/{job}/auditoria?companyId={company_id}"


def row(**extra):
    base = {
        "id": 1, "ocorridoEm": "2026-12-16T12:00:00Z", "correlationId": "corr-06g-1", "origem": "worker",
        "tipo": "CONSULTA_ESTADO", "ambiente": "homologacao", "versaoConfig": 1, "jobId": JOB, "empresaId": None,
        "atorId": None, "codigo": "ABERTURA_INCERTA", "resultado": "FALHA", "duracaoMs": None, "httpStatus": 500,
        "motivo": "HTTP_INESPERADO", "associacao": "CONSULTA",
    }
    return {**base, **extra}


@pytest.fixture
def audit(store):
    calls = []
    data = {
        "job": {"id": JOB, "environment": "homologacao", "feed": "DEBITOS", "state": "ABERTURA_INCERTA", "attempts": 1,
                "correlationId": "corr-06g-1", "openedAt": "2026-12-16T11:59:00Z"},
        "items": [row()], "truncated": False,
    }

    async def rfb_audit(job_id, base_cnpj):
        calls.append((str(job_id), base_cnpj))
        if data.get("down"):
            raise PersistenceError("fora")
        if data.get("missing"):
            raise NotFound()
        return data

    store.rfb_audit = rfb_audit
    return calls, data


def test_admin_reads_the_trail_with_http_status_and_reason(admin, company, audit):
    calls, _data = audit
    response = admin.call("GET", url(company))
    assert response.status_code == 200, response.text
    body = response.json()
    assert calls == [(JOB, ROOT)], "escopo = raiz da empresa"
    assert body["jobId"] == JOB and body["ambiente"] == "homologacao" and body["situacao"] == "ABERTURA_INCERTA"
    assert body["tentativas"] == 1 and body["truncado"] is False and body["correlationId"] == "corr-06g-1"
    assert body["correlationIdRequisicao"]
    [evento] = body["eventos"]
    assert evento["httpStatus"] == 500 and evento["motivo"] == "HTTP_INESPERADO" and evento["associacao"] == "CONSULTA"
    assert set(evento) == {"id", "ocorridoEm", "origem", "tipo", "codigo", "resultado", "duracaoMs", "httpStatus",
                           "motivo", "versaoConfig", "correlationId", "atorId", "associacao"}
    for marker in MARKERS:
        assert marker not in response.text


def test_does_not_filter_by_active_environment(admin, company, audit, store):
    _calls, data = audit
    data["job"]["environment"] = "producao"
    data["items"] = [row(ambiente="producao")]
    response = admin.call("GET", url(company))
    assert response.status_code == 200, response.text
    assert response.json()["ambiente"] == "producao" and len(response.json()["eventos"]) == 1


def test_items_are_chronological_legacy_and_old_rows_without_status(admin, company, audit):
    _calls, data = audit
    data["items"] = [row(id=3), row(id=1, httpStatus=None, motivo=None),
                     row(id=2, tipo="TOKEN_DESFECHO", codigo="ISSUED", resultado="SUCESSO", jobId=None,
                         httpStatus=None, motivo=None, associacao="PROTOCOLO")]
    data["truncated"] = True
    body = admin.call("GET", url(company)).json()
    assert [item["id"] for item in body["eventos"]] == [1, 2, 3]
    assert body["eventos"][0]["httpStatus"] is None and body["eventos"][1]["associacao"] == "PROTOCOLO"
    assert body["truncado"] is True


def test_invalid_items_are_dropped_and_never_echoed(admin, company, audit):
    _calls, data = audit
    data["items"] = [
        row(id=9), row(id=8, httpStatus=99), row(id=7, httpStatus="500"), row(id=6, motivo="OUTRO"),
        row(id=5, codigo=f"x {ROOT}"), row(id=4, extra=MARKERS[2]), row(id=3, ambiente="producao"),
        row(id=2, jobId=str(uuid.uuid4())), row(id=10, ocorridoEm="2026-12-16T12:00:00"), "lixo",
    ]
    response = admin.call("GET", url(company))
    assert [item["id"] for item in response.json()["eventos"]] == [9]
    for marker in MARKERS:
        assert marker not in response.text


def test_operator_403_anonymous_401_without_reaching_persistence(admin, company, audit):
    calls, _data = audit
    envelope(operator_client(admin).call("GET", url(company)), 403, "FORBIDDEN")
    assert Client().call("GET", url(company)).status_code == 401
    assert calls == []


def test_other_company_unknown_job_and_unavailable(admin, company, audit):
    calls, data = audit
    envelope(admin.call("GET", url(str(uuid.uuid4()))), 404, "EMPRESA_NAO_ENCONTRADA")
    assert calls == []
    data["missing"] = True
    envelope(admin.call("GET", url(company)), 404, "CONSULTA_NAO_ENCONTRADA")
    data["missing"] = False
    data["down"] = True
    envelope(admin.call("GET", url(company)), 503, "SERVICE_UNAVAILABLE")
    data["down"] = False
    data["job"] = {**data["job"], "environment": "demo"}
    envelope(admin.call("GET", url(company)), 503, "SERVICE_UNAVAILABLE")


@pytest.mark.parametrize("path", [f"/api/v1/rfb/consultas/x/auditoria?companyId={uuid.uuid4()}",
                                  f"/api/v1/rfb/consultas/{JOB}/auditoria?companyId=1",
                                  f"/api/v1/rfb/consultas/{JOB}/auditoria"])
def test_invalid_parameters_are_422(admin, audit, path):
    calls, _data = audit
    envelope(admin.call("GET", path), 422, "INVALID")
    assert calls == []


def test_events_endpoint_keeps_items_with_the_new_columns(admin, store):
    def listed(**extra):
        item = row(**extra)
        del item["associacao"]  # /rfb-events não tem associação
        return item

    async def rfb_events(filters, before, limit):
        return {"items": [listed(id=5), listed(id=4, httpStatus=None, motivo=None)], "next": None}

    store.rfb_events = rfb_events
    itens = admin.call("GET", "/api/v1/rfb/eventos").json()["itens"]
    assert [(item["id"], item["httpStatus"], item["motivo"]) for item in itens] == [
        (5, 500, "HTTP_INESPERADO"), (4, None, None)]


@pytest.mark.parametrize("result, expected", [
    ({"codigo": "OK", "httpStatus": 200}, ("OK", 200, None)),
    ({"codigo": "RFB_TOKEN_INDISPONIVEL", "motivo": "TIMEOUT"}, ("FALHOU", None, "TIMEOUT")),
    ({"codigo": "RFB_TOKEN_INDISPONIVEL", "httpStatus": "502", "motivo": "texto"}, ("FALHOU", None, None)),
])
def test_connection_test_shows_http_and_reason(result, expected):
    from datetime import UTC, datetime
    from types import SimpleNamespace

    from cbs.rfb_credenciais import _teste_out

    job = SimpleNamespace(id=JOB, state="SUCCEEDED", result=result, errorCode=None,
                          createdAt=datetime(2026, 12, 16, tzinfo=UTC), finishedAt=None)
    out = _teste_out(job)
    assert (out.estado, out.httpStatus, out.motivo) == expected
