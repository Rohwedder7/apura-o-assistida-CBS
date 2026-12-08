"""SPEC 03A · API pública /api/v1/importacoes (envio multipart, prévia e erros). Somente dados sintéticos.

AT-02 (equivalência CSV/XLSX) e AT-03 (rejeição com posição e confirmação impedida) pela API, com a persistência em
memória (tests/sap_fakes.py espelha o serviço TypeScript) e o worker real (cbs.sap_worker) sobre o bruto gravado.
Nenhum dado SAP real; nada promove SapImport nem altera cobertura.
"""
import asyncio
import json
import re
import stat
import uuid

import pytest
from sap_fakes import FakeSapStore
from sap_fixtures import BASE, HEADER, KEY_A, KEY_B, MAPPING, ROWS, csv_bytes, xlsx_bytes
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth, importacoes
from cbs.main import app
from cbs.persistence import PersistenceError, get_persistence
from cbs.rawstore import SapRawStore
from cbs.sap_worker import SapWorker

URL = "/api/v1/importacoes"
UUID_RE = re.compile(r"^[0-9a-f-]{36}$")
ENVELOPE = {"code", "message", "correlationId", "retryable"}
MARKER = "MARCADOR-SINTETICO-03A"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class ApiStore(AuthFakeStore, FakeSapStore):
    pass


@pytest.fixture
def raw_root(tmp_path):
    root = tmp_path / "sap"
    root.mkdir()
    return root


@pytest.fixture
def store(raw_root):
    fake = ApiStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    app.dependency_overrides[importacoes.get_sap_raw_store] = lambda: SapRawStore(raw_root)
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    from test_auth_companies import Client, register

    http = Client()
    assert register(http).status_code == 201
    return http


def context(fmt="CSV", **overrides):
    data = {"environment": "demo", "baseCnpj": BASE, "layoutVersion": "sap-sint-1", "localidade": "pt-BR",
            "mapeamento": dict(MAPPING), "linhaCabecalho": 1}
    data.update({"separador": ";"} if fmt == "CSV" else {"aba": "Saidas"})
    data.update(overrides)
    return {key: value for key, value in data.items() if value is not None}


def upload(http, data=None, name="saidas.csv", ctx=None, content_type="text/csv", headers=None):
    files = {"arquivo": (name, csv_bytes() if data is None else data, content_type)}
    form = {"contexto": json.dumps(context() if ctx is None else ctx)}
    return http.call("POST", URL, files=files, data=form, headers=headers or {})


def upload_xlsx(http, data=None, ctx=None):
    return upload(http, xlsx_bytes() if data is None else data, "saidas.xlsx", context("XLSX") if ctx is None else ctx,
                  XLSX_TYPE)


def assert_envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) == ENVELOPE, data
    assert data["code"] == code
    assert isinstance(data["message"], str) and data["message"]
    assert response.headers["x-correlation-id"] == data["correlationId"]
    assert MARKER not in response.text
    return data


def run_worker(store, raw_root):
    worker = SapWorker(store, SapRawStore(raw_root), "sap-worker-teste")
    return asyncio.run(worker.run_once())


def previa(http, import_id, **params):
    query = {"environment": "demo", "baseCnpj": BASE, **params}
    return http.call("GET", f"{URL}/{import_id}/previa", params=query)


def test_post_csv_returns_202_and_stores_raw_only_in_private_volume(client, store, raw_root):
    data = csv_bytes()
    response = upload(client, data)
    assert response.status_code == 202, response.text
    body = response.json()
    assert set(body) == {"importId", "jobId", "situacao", "reused", "layoutVersion", "formato", "arquivoSha256",
                         "opcoesSha256", "correlationId"}
    assert UUID_RE.match(body["importId"]) and UUID_RE.match(body["jobId"])
    assert body["situacao"] == "PROCESSANDO" and body["reused"] is False
    assert body["layoutVersion"] == "sap-sint-1" and body["formato"] == "CSV"
    assert response.headers["x-correlation-id"] == body["correlationId"]
    files = [path for path in raw_root.rglob("*") if path.is_file()]
    assert len(files) == 1 and files[0].read_bytes() == data
    assert files[0].relative_to(raw_root).as_posix() == f"sap/demo/{BASE}/{body['arquivoSha256']}.csv"
    assert stat.S_IMODE(files[0].stat().st_mode) == 0o600
    draft = store.drafts[body["importId"]]
    assert draft["optionsSha256"] == body["opcoesSha256"] and draft["state"] == "RECEBIDO"
    assert store.sap_jobs[body["jobId"]]["kind"] == "SAP_IMPORT"
    # Referência interna e caminho do volume nunca saem na resposta.
    assert "sap/demo" not in response.text and str(raw_root) not in response.text


def test_post_requires_session_and_reads_nothing_without_it(store, raw_root):
    from test_auth_companies import Client

    response = upload(Client())
    assert_envelope(response, 401, "UNAUTHENTICATED")
    assert not any(path.is_file() for path in raw_root.rglob("*")) and not store.drafts


def test_cross_origin_upload_is_refused(client, store):
    response = upload(client, headers={"Origin": "http://evil.example"})
    assert_envelope(response, 403, "FORBIDDEN")
    assert not store.drafts


def test_replay_of_same_file_and_context_returns_the_same_import(client, store, raw_root):
    first = upload(client).json()
    second = upload(client)
    assert second.status_code == 202
    replay = second.json()
    assert replay["importId"] == first["importId"] and replay["jobId"] == first["jobId"]
    assert replay["reused"] is True and replay["situacao"] == "PROCESSANDO"
    assert len(store.drafts) == 1 and len(store.sap_jobs) == 1
    assert len([path for path in raw_root.rglob("*") if path.is_file()]) == 1


def test_other_mapping_reuses_the_raw_file_but_creates_a_new_draft(client, store, raw_root):
    first = upload(client).json()
    header = ["cnpj_base", "competencia", "chave", "cbs_valor", "valor_alternativo"]
    rows = [[*row, "1,00"] for row in ROWS]
    data = csv_bytes(rows=rows, header=header)
    original = upload(client, data).json()
    remapped = upload(client, data, ctx=context(mapeamento={**MAPPING, "valor": "valor_alternativo"})).json()
    assert remapped["arquivoSha256"] == original["arquivoSha256"] != first["arquivoSha256"]
    assert remapped["importId"] != original["importId"] and remapped["opcoesSha256"] != original["opcoesSha256"]
    assert len(store.drafts) == 3
    assert len([path for path in raw_root.rglob("*") if path.is_file()]) == 2


def test_only_demo_environment_is_accepted(client, store):
    response = upload(client, ctx=context(environment="homologacao"))
    assert_envelope(response, 422, "AMBIENTE_NAO_SUPORTADO")
    assert not store.drafts


@pytest.mark.parametrize("build", [
    lambda: "não é json",
    lambda: json.dumps([1, 2]),
    lambda: json.dumps(context(extra=MARKER)),
    lambda: json.dumps(context(layoutVersion="sap-real-1")),
    lambda: json.dumps(context(localidade="en-US")),
    lambda: json.dumps(context(mapeamento={**MAPPING, "valor": "chave"})),
    lambda: json.dumps(context(separador=None)),
    lambda: json.dumps(context(aba="Saidas")),
    lambda: json.dumps(context(linhaCabecalho=0)),
    lambda: json.dumps(context(baseCnpj=MARKER)),
])
def test_invalid_context_is_422_without_echo(client, store, build):
    files = {"arquivo": ("saidas.csv", csv_bytes(), "text/csv")}
    response = client.call("POST", URL, files=files, data={"contexto": build()})
    assert_envelope(response, 422, "CONTEXTO_INVALIDO")
    assert not store.drafts


def test_xlsx_context_must_name_the_sheet(client, store):
    response = upload_xlsx(client, ctx=context("XLSX", aba=None, separador=";"))
    assert_envelope(response, 422, "CONTEXTO_INVALIDO")


@pytest.mark.parametrize("parts", [
    {"files": {"arquivo": ("saidas.csv", b"x", "text/csv")}},
    {"files": {"contexto": (None, json.dumps(context()))}},
    {"files": {"arquivo": ("saidas.csv", b"x", "text/csv"), "outro": ("b.csv", b"y", "text/csv")},
     "data": {"contexto": "{}"}},
])
def test_multipart_must_have_exactly_file_and_context(client, store, parts):
    response = client.call("POST", URL, **parts)
    assert response.status_code == 422, response.text
    assert response.json()["code"] in {"CONTEXTO_INVALIDO", "INVALID"}
    assert not store.drafts


@pytest.mark.parametrize("kwargs", [{"json": {"contexto": "{}"}}, {"data": {"contexto": "{}"}}])
def test_non_multipart_body_is_415(client, store, kwargs):
    response = client.call("POST", URL, **kwargs)
    assert_envelope(response, 415, "FORMATO_NAO_SUPORTADO")


@pytest.mark.parametrize(("name", "data", "status", "code"), [
    ("saidas.xls", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 64, 415, "FORMATO_NAO_SUPORTADO"),
    ("saidas.xlsm", None, 415, "FORMATO_NAO_SUPORTADO"),
    ("saidas.txt", b"a;b\n", 415, "FORMATO_NAO_SUPORTADO"),
    ("saidas.csv", b"", 422, "ARQUIVO_VAZIO"),
    ("saidas.csv", "cnpj_base;competência\n".encode("latin-1"), 422, "CODIFICACAO_INVALIDA"),
    ("saidas.xlsx", b"PK\x03\x04quebrado", 422, "ARQUIVO_CORROMPIDO"),
])
def test_unsupported_or_broken_files_are_refused_before_any_draft(client, store, raw_root, name, data, status, code):
    payload = xlsx_bytes() if data is None else data
    fmt = "XLSX" if name.endswith(("xlsx", "xlsm")) else "CSV"
    response = upload(client, payload, name, context(fmt))
    assert_envelope(response, status, code)
    assert not store.drafts and not any(path.is_file() for path in raw_root.rglob("*"))


def test_declared_length_above_limit_is_413_before_reading(client, store, monkeypatch):
    monkeypatch.setattr(importacoes, "MAX_REQUEST_BYTES", 1024)
    response = upload(client, csv_bytes(rows=ROWS * 40))
    assert_envelope(response, 413, "ARQUIVO_EXCEDE_LIMITE")
    assert not store.drafts


def test_streamed_body_without_length_is_cut_at_the_limit(client, store, monkeypatch):
    monkeypatch.setattr(importacoes, "MAX_REQUEST_BYTES", 2048)
    boundary = "limite-sintetico"
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"arquivo\"; filename=\"s.csv\"\r\n"
            "Content-Type: text/csv\r\n\r\n").encode()

    async def chunks():
        yield head
        for _ in range(64):
            yield b"0" * 256

    response = client.call("POST", URL, content=chunks(),
                           headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    assert_envelope(response, 413, "ARQUIVO_EXCEDE_LIMITE")


def test_file_part_above_limit_is_413(client, store, monkeypatch):
    monkeypatch.setattr(importacoes, "LIMITS", importacoes.Limits(input_bytes=64))
    response = upload(client)
    assert_envelope(response, 413, "ARQUIVO_EXCEDE_LIMITE")


def test_xlsx_declaring_too_much_uncompressed_content_is_413(client, store, monkeypatch):
    monkeypatch.setattr(importacoes, "LIMITS", importacoes.Limits(uncompressed_bytes=1024))
    response = upload_xlsx(client)
    assert_envelope(response, 413, "ARQUIVO_DESCOMPACTADO_EXCEDE_LIMITE")


def test_raw_store_or_persistence_outage_is_503(client, store, monkeypatch):
    def broken():
        raise importacoes.RawStoreError("sem volume")

    app.dependency_overrides[importacoes.get_sap_raw_store] = broken
    assert_envelope(upload(client), 503, "SERVICE_UNAVAILABLE")
    app.dependency_overrides.pop(importacoes.get_sap_raw_store)
    monkeypatch.setenv("CBS_SAP_RAW_DIR", "")
    assert_envelope(upload(client), 503, "SERVICE_UNAVAILABLE")


def test_persistence_outage_after_raw_write_is_503_and_replay_recovers(client, store):
    store.fail_next["create"] = [PersistenceError("down")]
    assert_envelope(upload(client), 503, "SERVICE_UNAVAILABLE")
    response = upload(client)
    assert response.status_code == 202 and response.json()["reused"] is False


def test_preview_while_processing_has_no_counts_and_cannot_confirm(client, store):
    created = upload(client).json()
    response = previa(client, created["importId"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["situacao"] == "PROCESSANDO" and body["terminal"] is False and body["podeConfirmar"] is False
    assert body["contagens"] is None and body["totais"] == [] and body["amostra"] == []
    assert body["erros"] == {"itens": [], "proximo": None}
    assert body["layout"] == {"versao": "sap-sint-1", "sintetico": True, "aprovacaoFiscal": "PENDENTE"}


def test_at02_csv_and_xlsx_previews_are_equivalent(client, store, raw_root):
    csv_import = upload(client).json()
    xlsx_import = upload_xlsx(client).json()
    assert run_worker(store, raw_root) == "validado"
    assert run_worker(store, raw_root) == "validado"
    views = [previa(client, item["importId"]).json() for item in (csv_import, xlsx_import)]
    for view in views:
        assert view["situacao"] == "VALIDADO" and view["terminal"] is True and view["podeConfirmar"] is True
        assert view["contagens"] == {"linhas": 2, "aptas": 2, "revisao": 0, "rejeitadas": 0, "inconsistencias": 0,
                                     "bloqueantes": 0, "ignoradas": {}}
        assert view["totais"] == [{"competencia": "2027-01", "metrica": "DEBITO_APURADO", "valor": "1612.46",
                                   "linhas": 2}]
        assert view["erros"] == {"itens": [], "proximo": None}
    normalized = [[row["normalizado"] for row in view["amostra"]] for view in views]
    assert normalized[0] == normalized[1]
    assert normalized[0][0] == {"cnpjBase": BASE, "competencia": "2027-01", "chaveDocumento": KEY_A,
                                "valor": "1234.56"}
    assert normalized[0][1]["chaveDocumento"] == KEY_B
    csv_first, xlsx_first = views[0]["amostra"][0], views[1]["amostra"][0]
    assert csv_first["original"]["valor"] == "1.234,56" == xlsx_first["original"]["valor"]
    assert csv_first["aba"] is None and xlsx_first["aba"] == "Saidas" and csv_first["linha"] == 2


def test_at03_formula_and_numeric_key_block_with_positions(client, store, raw_root):
    rows = [[BASE, "2027-01", KEY_A, "=1+1"], [BASE, "2027-01", int(KEY_B), "377,90"]]
    created = upload_xlsx(client, xlsx_bytes(rows=rows)).json()
    assert run_worker(store, raw_root) == "bloqueado"
    view = previa(client, created["importId"]).json()
    assert view["situacao"] == "BLOQUEADO" and view["podeConfirmar"] is False and view["terminal"] is True
    assert view["contagens"]["rejeitadas"] == 2 and view["contagens"]["bloqueantes"] == 2
    assert view["totais"] == []
    errors = {(item["codigo"], item["aba"], item["linha"], item["coluna"], item["campo"]) for item in view["erros"]["itens"]}
    assert errors == {("FORMULA_EM_CAMPO_MAPEADO", "Saidas", 2, "D", "valor"),
                      ("CHAVE_NUMERICA", "Saidas", 3, "C", "chave_documento")}
    for item in view["erros"]["itens"]:
        assert item["severidade"] == "BLOQUEANTE" and item["mensagem"]


def test_errors_are_paginated_in_preview_and_errors_route(client, store, raw_root):
    rows = [[BASE, "2027-13", KEY_A, "1,00"] for _ in range(5)]
    created = upload(client, csv_bytes(rows=rows)).json()
    run_worker(store, raw_root)
    first = previa(client, created["importId"], limite=2).json()
    assert [item["ordinal"] for item in first["erros"]["itens"]] == [1, 2] and first["erros"]["proximo"] == 2
    assert len(first["amostra"]) == 2
    page = client.call("GET", f"{URL}/{created['importId']}/erros",
                       params={"environment": "demo", "baseCnpj": BASE, "apos": 2, "limite": 2})
    assert page.status_code == 200, page.text
    body = page.json()
    assert [item["ordinal"] for item in body["itens"]] == [3, 4] and body["proximo"] == 4
    last = client.call("GET", f"{URL}/{created['importId']}/erros",
                       params={"environment": "demo", "baseCnpj": BASE, "apos": 4}).json()
    assert [item["ordinal"] for item in last["itens"]] == [5] and last["proximo"] is None
    assert all(item["codigo"] == "COMPETENCIA_INVALIDA" for item in body["itens"])


def test_failed_job_is_reported_without_internal_detail(client, store, raw_root):
    created = upload(client).json()
    for path in raw_root.rglob("*.csv"):
        path.unlink()
    for _ in range(5):
        run_worker(store, raw_root)
        store.advance(3600)
    view = previa(client, created["importId"]).json()
    assert view["situacao"] == "FALHOU" and view["terminal"] is True and view["podeConfirmar"] is False
    assert view["erro"]["code"] == "BRUTO_SAP_INDISPONIVEL" and view["erro"]["message"]
    assert "sap/demo" not in json.dumps(view)


@pytest.mark.parametrize("params", [{"baseCnpj": "99999999"}, {}])
def test_unknown_or_foreign_import_is_404(client, store, params):
    created = upload(client).json()
    target = created["importId"] if params else str(uuid.uuid4())
    response = client.call("GET", f"{URL}/{target}/previa", params={"environment": "demo", "baseCnpj": BASE, **params})
    assert_envelope(response, 404, "IMPORTACAO_NAO_ENCONTRADA")
    errors = client.call("GET", f"{URL}/{target}/erros", params={"environment": "demo", "baseCnpj": BASE, **params})
    assert_envelope(errors, 404, "IMPORTACAO_NAO_ENCONTRADA")


def test_preview_requires_session_and_demo_scope(store, client):
    from test_auth_companies import Client

    created = upload(client).json()
    anonymous = previa(Client(), created["importId"])
    assert_envelope(anonymous, 401, "UNAUTHENTICATED")
    other = client.call("GET", f"{URL}/{created['importId']}/previa",
                        params={"environment": "homologacao", "baseCnpj": BASE})
    assert_envelope(other, 422, "AMBIENTE_NAO_SUPORTADO")
    bad = client.call("GET", f"{URL}/nao-uuid/previa", params={"environment": "demo", "baseCnpj": BASE})
    assert_envelope(bad, 422, "INVALID")


def test_header_only_file_is_blocked_not_validated(client, store, raw_root):
    created = upload(client, csv_bytes(rows=[], header=HEADER)).json()
    assert run_worker(store, raw_root) == "bloqueado"
    view = previa(client, created["importId"]).json()
    assert view["situacao"] == "BLOQUEADO" and view["contagens"]["linhas"] == 0
    assert [item["codigo"] for item in view["erros"]["itens"]] == ["SEM_LINHAS_DE_DADOS"]
