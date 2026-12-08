"""SPEC 03B · AT-04 (idempotência SAP) · confirmação pública do lote SAP e leitura dos lotes.

Rotas: /api/v1/importacoes/{id}/confirmacoes e /api/v1/lotes-sap.

Persistência em memória (tests/sap_fakes.py espelha apps/persistence/src/sapLots.ts) e worker real sobre o bruto
gravado. A concorrência real (dois POST simultâneos, locks 727006/727003) é coberta contra PostgreSQL em
apps/persistence/test/sap-promocao.db.test.mjs. Somente dados sintéticos.
"""
import asyncio
import json
import logging
import re

import pytest
from sap_fakes import FakeSapStore
from sap_fixtures import BASE, KEY_A, KEY_B, MAPPING, ROWS, csv_bytes
from test_auth_companies import Client, register
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth, importacoes
from cbs.main import app
from cbs.persistence import Conflict, PersistenceError, get_persistence
from cbs.rawstore import SapRawStore
from cbs.sap_worker import SapWorker

URL = "/api/v1/importacoes"
LOTS = "/api/v1/lotes-sap"
ENVELOPE = {"code", "message", "correlationId", "retryable"}
KEY_C = "35270100123456000100550010000001251000001234"
IDEMPOTENCY = "confirmacao-sintetica-0001"
FILE_NAME = "saidas-marcador-03b.csv"
SCOPE = {"environment": "demo", "baseCnpj": BASE}
LOT_FIELDS = {"loteId", "importId", "versao", "anteriorId", "modo", "layoutVersion", "arquivoSha256", "opcoesSha256",
              "versaoPrevia", "confirmadoEm", "fatos", "chavesRepetidas", "controles", "abrangencia"}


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
    http = Client()
    assert register(http).status_code == 201
    return http


def upload(http, data=None, mapping=None):
    ctx = {"environment": "demo", "baseCnpj": BASE, "layoutVersion": "sap-sint-1", "localidade": "pt-BR",
           "mapeamento": mapping or dict(MAPPING), "linhaCabecalho": 1, "separador": ";"}
    files = {"arquivo": (FILE_NAME, csv_bytes() if data is None else data, "text/csv")}
    response = http.call("POST", URL, files=files, data={"contexto": json.dumps(ctx)})
    assert response.status_code == 202, response.text
    return response.json()


def process(store, raw_root):
    return asyncio.run(SapWorker(store, SapRawStore(raw_root), "sap-worker-teste").run_once())


def validated(http, store, raw_root, data=None, mapping=None):
    """Envia, processa e devolve a prévia VALIDADA (com versaoPrevia)."""
    created = upload(http, data, mapping)
    assert process(store, raw_root) == "validado"
    view = http.call("GET", f"{URL}/{created['importId']}/previa", params=SCOPE).json()
    assert view["situacao"] == "VALIDADO" and view["podeConfirmar"] is True
    return view


def body_from(view, base=None, mode="SUBSTITUI", branches="TODAS", competencias=None, **overrides):
    data = {
        "versaoPrevia": view["versaoPrevia"], "baseVersao": base, "modo": mode,
        "controles": {"linhas": view["contagens"]["aptas"], "totais": [
            {key: total[key] for key in ("competencia", "metrica", "valor", "linhas")} for total in view["totais"]]},
        "abrangencia": {"competencias": competencias or sorted({t["competencia"] for t in view["totais"]}),
                        "filiais": branches},
    }
    data.update(overrides)
    return data


def confirm(http, import_id, body, key=IDEMPOTENCY, params=None):
    headers = {} if key is None else {"Idempotency-Key": key}
    return http.call("POST", f"{URL}/{import_id}/confirmacoes", params=params or SCOPE, json=body, headers=headers)


def assert_envelope(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) == ENVELOPE and data["code"] == code and data["message"]
    assert response.headers["x-correlation-id"] == data["correlationId"]
    assert_no_secrets(response.text)
    return data


def assert_no_secrets(text):
    for secret in (IDEMPOTENCY, FILE_NAME, "rawRef", "sap/demo", "options", "keySha256", "requestSha256"):
        assert secret not in text


def corrected_rows():
    return [ROWS[0], [BASE, "2027-01", KEY_B, "400,00"]]


# ---------------------------------------------------------------- confirmação


def test_previa_exposes_preview_version_only_when_finished(client, store, raw_root):
    created = upload(client)
    pending = client.call("GET", f"{URL}/{created['importId']}/previa", params=SCOPE).json()
    assert pending["versaoPrevia"] is None
    process(store, raw_root)
    view = client.call("GET", f"{URL}/{created['importId']}/previa", params=SCOPE).json()
    assert re.fullmatch(r"[0-9a-f]{64}", view["versaoPrevia"])
    assert view["versaoPrevia"] == store.drafts[created["importId"]]["stagingSha256"]


def test_confirm_promotes_validated_draft_with_exact_controls(client, store, raw_root, caplog):
    caplog.set_level(logging.DEBUG)
    view = validated(client, store, raw_root)
    response = confirm(client, view["importId"], body_from(view))
    assert response.status_code == 201, response.text
    lot = response.json()
    assert set(lot) == LOT_FIELDS | {"reused", "correlationId"}
    assert lot["versao"] == 1 and lot["anteriorId"] is None and lot["modo"] == "SUBSTITUI" and lot["reused"] is False
    assert lot["importId"] == view["importId"] and lot["versaoPrevia"] == view["versaoPrevia"]
    assert lot["arquivoSha256"] == view["arquivoSha256"] and lot["opcoesSha256"] == view["opcoesSha256"]
    assert lot["fatos"] == 2 and lot["chavesRepetidas"] == 0
    assert lot["controles"] == {"linhas": 2, "totais": [
        {"competencia": "2027-01", "metrica": "DEBITO_APURADO", "valor": "1612.46", "linhas": 2}]}
    assert lot["abrangencia"] == {"competencias": ["2027-01"], "filiais": "TODAS", "verificada": False}
    assert lot["correlationId"] == response.headers["x-correlation-id"]
    assert_no_secrets(response.text)
    assert IDEMPOTENCY not in caplog.text and FILE_NAME not in caplog.text
    # A chave chega à persistência só para virar hash lá; o corpo enviado é o contrato estrito.
    assert store.promotions[0]["idempotencyKey"] == IDEMPOTENCY and store.promotions[0]["baseVersion"] is None
    assert [fact["documentKey"] for fact in store.lot_facts[lot["loteId"]]] == [KEY_A, KEY_B]


def test_replay_with_same_key_returns_the_same_lot_with_200(client, store, raw_root):
    view = validated(client, store, raw_root)
    first = confirm(client, view["importId"], body_from(view)).json()
    replay = confirm(client, view["importId"], body_from(view))
    assert replay.status_code == 200 and replay.json()["reused"] is True
    assert replay.json()["loteId"] == first["loteId"] and len(store.lots) == 1
    # Duplo clique com outra chave e o mesmo pedido também é replay (uma única promoção por rascunho).
    other_key = confirm(client, view["importId"], body_from(view), key="confirmacao-sintetica-0002")
    assert other_key.status_code == 200 and other_key.json()["loteId"] == first["loteId"] and len(store.lots) == 1


def test_same_key_with_other_content_is_idempotency_conflict(client, store, raw_root):
    view = validated(client, store, raw_root)
    assert confirm(client, view["importId"], body_from(view)).status_code == 201
    changed = body_from(view, branches="PARCIAIS")
    assert_envelope(confirm(client, view["importId"], changed), 409, "IDEMPOTENCY_CONFLICT")
    assert_envelope(confirm(client, view["importId"], changed, key="outra-chave-0003"), 409,
                    "IMPORTACAO_JA_CONFIRMADA")
    assert len(store.lots) == 1


@pytest.mark.parametrize("key", [None, "", "com espaco", "x" * 129, "acentuação".encode()])
def test_missing_or_invalid_idempotency_key_is_rejected(client, store, raw_root, key):
    view = validated(client, store, raw_root)
    assert_envelope(confirm(client, view["importId"], body_from(view), key=key), 422,
                    "CHAVE_IDEMPOTENCIA_INVALIDA")
    assert not store.lots and not store.promotions


def test_requires_session(store, raw_root):
    response = confirm(Client(), "00000000-0000-4000-8000-000000000001", {})
    assert_envelope(response, 401, "UNAUTHENTICATED")
    assert_envelope(Client().call("GET", LOTS, params=SCOPE), 401, "UNAUTHENTICATED")


def test_unknown_draft_or_other_scope_is_404(client, store, raw_root):
    view = validated(client, store, raw_root)
    assert_envelope(confirm(client, "00000000-0000-4000-8000-000000000009", body_from(view)), 404,
                    "IMPORTACAO_NAO_ENCONTRADA")
    other = confirm(client, view["importId"], body_from(view), params={"environment": "demo", "baseCnpj": "99999999"})
    assert_envelope(other, 404, "IMPORTACAO_NAO_ENCONTRADA")
    assert not store.lots


def test_only_demo_environment(client, store, raw_root):
    view = validated(client, store, raw_root)
    response = confirm(client, view["importId"], body_from(view), params={"environment": "producao", "baseCnpj": BASE})
    assert_envelope(response, 422, "AMBIENTE_NAO_SUPORTADO")


def test_processing_draft_cannot_be_confirmed(client, store, raw_root):
    created = upload(client)
    body = {"versaoPrevia": "0" * 64, "baseVersao": None, "modo": "SUBSTITUI",
            "controles": {"linhas": 2, "totais": [
                {"competencia": "2027-01", "metrica": "DEBITO_APURADO", "valor": "1612.46", "linhas": 2}]},
            "abrangencia": {"competencias": ["2027-01"], "filiais": "TODAS"}}
    assert_envelope(confirm(client, created["importId"], body), 409, "IMPORTACAO_EM_PROCESSAMENTO")
    assert not store.promotions


def test_blocked_draft_cannot_be_confirmed(client, store, raw_root):
    created = upload(client, csv_bytes(rows=[[BASE, "2027-01", KEY_A, "abc"]]))
    assert process(store, raw_root) == "bloqueado"
    view = client.call("GET", f"{URL}/{created['importId']}/previa", params=SCOPE).json()
    assert view["podeConfirmar"] is False
    body = {"versaoPrevia": view["versaoPrevia"], "baseVersao": None, "modo": "SUBSTITUI",
            "controles": {"linhas": 1, "totais": [
                {"competencia": "2027-01", "metrica": "DEBITO_APURADO", "valor": "1.00", "linhas": 1}]},
            "abrangencia": {"competencias": ["2027-01"], "filiais": "TODAS"}}
    assert_envelope(confirm(client, created["importId"], body), 422, "IMPORTACAO_BLOQUEADA")
    assert not store.promotions and not store.lots


def test_stale_preview_version_is_409(client, store, raw_root):
    view = validated(client, store, raw_root)
    assert_envelope(confirm(client, view["importId"], body_from(view, versaoPrevia="f" * 64)), 409,
                    "PREVIA_DESATUALIZADA")
    assert not store.promotions


@pytest.mark.parametrize("change", [
    lambda body: body["controles"].update(linhas=3),
    lambda body: body["controles"]["totais"][0].update(valor="1612.47"),
    lambda body: body["controles"]["totais"][0].update(linhas=1),
    lambda body: body["controles"]["totais"][0].update(competencia="2027-02"),
    lambda body: body["controles"]["totais"].append(dict(body["controles"]["totais"][0])),
])
def test_controls_must_match_the_preview_exactly(client, store, raw_root, change):
    view = validated(client, store, raw_root)
    body = body_from(view)
    change(body)
    if body["controles"]["totais"][0]["competencia"] == "2027-02":
        body["abrangencia"]["competencias"] = ["2027-02"]
    assert_envelope(confirm(client, view["importId"], body), 422, "CONTROLES_DIVERGENTES")
    assert not store.promotions and not store.lots


@pytest.mark.parametrize("competencias", [["2027-02"], ["2027-01", "2027-01"]])
def test_scope_must_cover_every_period_of_the_totals(client, store, raw_root, competencias):
    view = validated(client, store, raw_root)
    assert_envelope(confirm(client, view["importId"], body_from(view, competencias=competencias)), 422,
                    "ABRANGENCIA_INVALIDA")
    assert not store.promotions


@pytest.mark.parametrize("change", [
    {"extra": 1}, {"modo": "MESCLA"}, {"baseVersao": 0}, {"versaoPrevia": "XYZ"},
    {"abrangencia": {"competencias": ["2027-01"], "filiais": "ALGUMAS"}},
    {"abrangencia": {"competencias": [], "filiais": "TODAS"}},
    {"controles": {"linhas": 2, "totais": []}},
])
def test_strict_body(client, store, raw_root, change):
    view = validated(client, store, raw_root)
    response = confirm(client, view["importId"], {**body_from(view), **change})
    assert_envelope(response, 422, "INVALID")
    assert not store.promotions


def test_body_without_base_version_field_is_invalid(client, store, raw_root):
    view = validated(client, store, raw_root)
    body = body_from(view)
    del body["baseVersao"]
    assert_envelope(confirm(client, view["importId"], body), 422, "INVALID")


def test_persistence_unavailable_is_503(client, store, raw_root):
    view = validated(client, store, raw_root)
    store.fail_next["promote"] = [PersistenceError("indisponível")]
    assert_envelope(confirm(client, view["importId"], body_from(view)), 503, "SERVICE_UNAVAILABLE")
    assert not store.lots


# ---------------------------------------------------------------- versões, correção e complemento


def test_correction_creates_new_version_linked_and_keeps_old_recoverable(client, store, raw_root):
    first_view = validated(client, store, raw_root)
    first = confirm(client, first_view["importId"], body_from(first_view)).json()
    corrected = validated(client, store, raw_root, csv_bytes(rows=corrected_rows()))
    stale = confirm(client, corrected["importId"], body_from(corrected), key="correcao-0001")
    assert_envelope(stale, 409, "BASE_DESATUALIZADA")
    second = confirm(client, corrected["importId"], body_from(corrected, base=1), key="correcao-0002")
    assert second.status_code == 201, second.text
    lot = second.json()
    assert lot["versao"] == 2 and lot["anteriorId"] == first["loteId"] and lot["modo"] == "SUBSTITUI"
    assert lot["controles"]["totais"][0]["valor"] == "1634.56" != first["controles"]["totais"][0]["valor"]
    listing = client.call("GET", LOTS, params=SCOPE).json()
    assert [item["versao"] for item in listing["itens"]] == [1, 2] and listing["versaoAtual"] == 2
    old = client.call("GET", f"{LOTS}/{first['loteId']}", params=SCOPE)
    assert old.status_code == 200 and old.json() == {key: first[key] for key in LOT_FIELDS}
    old_facts = client.call("GET", f"{LOTS}/{first['loteId']}/fatos", params=SCOPE).json()
    assert [(f["chaveDocumento"], f["valor"]) for f in old_facts["itens"]] == [(KEY_A, "1234.56"), (KEY_B, "377.90")]
    assert old_facts["itens"][0] == {"ordinal": 1, "aba": None, "linha": 2, "cnpjBase": BASE, "competencia": "2027-01",
                                     "chaveDocumento": KEY_A, "metrica": "DEBITO_APURADO", "valor": "1234.56"}
    assert_no_secrets(client.call("GET", LOTS, params=SCOPE).text)


def test_same_raw_with_other_mapping_is_conservatively_rejected(client, store, raw_root):
    header = ["cnpj_base", "competencia", "chave", "cbs_valor", "valor_alternativo"]
    data = csv_bytes(rows=[[*row, "1,00"] for row in ROWS], header=header)
    original = validated(client, store, raw_root, data)
    assert confirm(client, original["importId"], body_from(original)).status_code == 201
    remapped = validated(client, store, raw_root, data, {**MAPPING, "valor": "valor_alternativo"})
    assert remapped["arquivoSha256"] == original["arquivoSha256"] and remapped["importId"] != original["importId"]
    response = confirm(client, remapped["importId"], body_from(remapped, base=1), key="remapeado-0001")
    assert_envelope(response, 409, "BRUTO_JA_PROMOVIDO")
    assert len(store.lots) == 1


def test_disjoint_complement_appends_and_overlap_is_rejected(client, store, raw_root):
    base_view = validated(client, store, raw_root)
    base = confirm(client, base_view["importId"], body_from(base_view)).json()
    overlap = validated(client, store, raw_root, csv_bytes(rows=[[BASE, "2027-01", KEY_A, "1,00"]]))
    assert_envelope(confirm(client, overlap["importId"], body_from(overlap, base=1, mode="COMPLEMENTA"),
                            key="complemento-0001"), 409, "SOBREPOSICAO_COMPLEMENTO")
    disjoint = validated(client, store, raw_root, csv_bytes(rows=[[BASE, "2027-01", KEY_C, "10,00"]]))
    response = confirm(client, disjoint["importId"], body_from(disjoint, base=1, mode="COMPLEMENTA",
                                                                branches="PARCIAIS"), key="complemento-0002")
    assert response.status_code == 201, response.text
    lot = response.json()
    assert (lot["versao"], lot["anteriorId"], lot["modo"], lot["fatos"]) == (2, base["loteId"], "COMPLEMENTA", 1)
    assert lot["abrangencia"]["filiais"] == "PARCIAIS"


def test_complement_requires_an_existing_base(client, store, raw_root):
    view = validated(client, store, raw_root)
    assert_envelope(confirm(client, view["importId"], body_from(view, mode="COMPLEMENTA")), 422,
                    "COMPLEMENTO_SEM_BASE")
    store.register_legacy_sap("demo", BASE, "sap-sint-1", "e" * 64)
    # Lote legado (01A) ocupa a versão mas não é base de complemento.
    assert_envelope(confirm(client, view["importId"], body_from(view, base=1, mode="COMPLEMENTA")), 422,
                    "COMPLEMENTO_SEM_BASE")
    assert all(lot["draftId"] is None for lot in store.lots)


@pytest.mark.parametrize("code,status,public", [
    ("PREVIEW_STALE", 409, "PREVIA_DESATUALIZADA"), ("DRAFT_NOT_VALIDATED", 422, "IMPORTACAO_BLOQUEADA"),
    ("CONTROLS_MISMATCH", 422, "CONTROLES_DIVERGENTES"), ("COVERAGE_MISMATCH", 422, "ABRANGENCIA_INVALIDA"),
    ("COMPLEMENT_WITHOUT_BASE", 422, "COMPLEMENTO_SEM_BASE"), ("BASE_STALE", 409, "BASE_DESATUALIZADA"),
    ("OUTRO_CODIGO", 500, "INTERNAL"),
])
def test_persistence_rejections_map_to_public_codes(client, store, raw_root, code, status, public):
    view = validated(client, store, raw_root)
    store.fail_next["promote"] = [Conflict(code)]
    assert_envelope(confirm(client, view["importId"], body_from(view)), status, public)


# ---------------------------------------------------------------- leitura dos lotes


def test_lots_listing_filters_and_paginates(client, store, raw_root):
    assert client.call("GET", LOTS, params=SCOPE).json() == {"itens": [], "versaoAtual": None, "proximo": None}
    first = validated(client, store, raw_root)
    confirm(client, first["importId"], body_from(first))
    second = validated(client, store, raw_root, csv_bytes(rows=corrected_rows()))
    confirm(client, second["importId"], body_from(second, base=1), key="correcao-0003")
    page = client.call("GET", LOTS, params={**SCOPE, "limite": 1}).json()
    assert [item["versao"] for item in page["itens"]] == [1] and page["proximo"] == 1
    rest = client.call("GET", LOTS, params={**SCOPE, "limite": 1, "apos": 1}).json()
    assert [item["versao"] for item in rest["itens"]] == [2] and rest["proximo"] is None
    assert client.call("GET", LOTS, params={**SCOPE, "competencia": "2027-02"}).json()["itens"] == []
    assert client.call("GET", LOTS, params={"environment": "demo", "baseCnpj": "99999999"}).json()["itens"] == []


def test_lot_not_found_and_invalid_queries(client, store, raw_root):
    missing = "00000000-0000-4000-8000-000000000009"
    assert_envelope(client.call("GET", f"{LOTS}/{missing}", params=SCOPE), 404, "LOTE_SAP_NAO_ENCONTRADO")
    assert_envelope(client.call("GET", f"{LOTS}/{missing}/fatos", params=SCOPE), 404, "LOTE_SAP_NAO_ENCONTRADO")
    assert_envelope(client.call("GET", LOTS, params={"environment": "producao", "baseCnpj": BASE}), 422,
                    "AMBIENTE_NAO_SUPORTADO")
    assert_envelope(client.call("GET", LOTS, params={**SCOPE, "competencia": "2027-13"}), 422, "INVALID")
    assert_envelope(client.call("GET", LOTS, params={**SCOPE, "limite": 101}), 422, "INVALID")


def test_legacy_lot_is_not_listed_but_counts_as_current_version(client, store, raw_root):
    legacy = store.register_legacy_sap("demo", BASE, "sap-sint-1", "e" * 64)
    listing = client.call("GET", LOTS, params=SCOPE).json()
    assert listing == {"itens": [], "versaoAtual": 1, "proximo": None}
    assert_envelope(client.call("GET", f"{LOTS}/{legacy['id']}", params=SCOPE), 404, "LOTE_SAP_NAO_ENCONTRADO")


def test_lots_unavailable_is_503(client, store):
    store.fail_next["lots"] = [PersistenceError("indisponível")]
    assert_envelope(client.call("GET", LOTS, params=SCOPE), 503, "SERVICE_UNAVAILABLE")
