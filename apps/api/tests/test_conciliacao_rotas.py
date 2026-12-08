"""SPEC 04A-2a · run persistido do motor de débitos e rotas /api/v1/conciliacoes (ADR 012).

AT-09/AT-10/AT-21 continuam pendentes: isto é evidência de software sobre a fixture sintética A–E (regra N:1 e
cobertura injetadas), não aprovação fiscal. AT-14 (repetição do mesmo manifesto e corte posterior) é reexercitado aqui
sem mudar o status do registro.

Persistência em memória (FakeRunStore espelha apps/persistence/src/reconciliation.ts: idempotência por runKey,
RUN_CONFLICT, keyset por ordinal). Concorrência, atomicidade e guardas do banco ficam em
apps/persistence/test/reconciliation.db.test.mjs. Somente dados sintéticos.
"""
import asyncio
import base64
import copy
import json
import random
import threading
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import fixtures_motor as fx
import httpx
import pytest
from test_auth_companies import Client, register
from test_auth_companies import FakeStore as AuthFakeStore

from cbs import auth
from cbs.conciliacao_runs import FindingDetailOut, FindingPage, RunOut, RunRegistration
from cbs.main import app
from cbs.motor_debitos import executar
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, get_persistence

URL = "/api/v1/conciliacoes"
ENVELOPE = {"code", "message", "correlationId", "retryable"}
SCOPE = {"environment": "demo", "baseCnpj": fx.BASE}
TOKEN = "local-demo-test-token-0000000000"
API_DIR = Path(__file__).resolve().parents[1]


class FakeRunStore(Persistence):
    """Mesma semântica das rotas internas: (env, raiz, runKey) único; mesmo resultHash = replay; outro = RUN_CONFLICT."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.runs: dict[str, dict[str, Any]] = {}
        self.findings: dict[str, list[dict[str, Any]]] = {}
        self.sent: list[dict[str, Any]] = []
        self.runs_down = False

    def _runs_check(self) -> None:
        if self.runs_down:
            raise PersistenceError("detalhe-interno-que-nao-pode-vazar")

    async def create_reconciliation_run(self, body: dict[str, Any], correlation_id: str | None = None):
        self._runs_check()
        self.sent.append(copy.deepcopy(body))
        assert body["findingCount"] == len(body["findings"])
        for run in self.runs.values():
            if (run["environment"], run["baseCnpj"], run["runKeySha256"]) == (
                    body["environment"], body["baseCnpj"], body["runKeySha256"]):
                if run["resultHash"] != body["resultHash"]:
                    raise Conflict("RUN_CONFLICT")
                return RunRegistration.model_validate({**run, "created": False})
        run_id = str(uuid4())
        run = {key: value for key, value in body.items() if key not in {"findings", "itemCounts", "correlationId"}}
        run.update(id=run_id, rfbItems=body["itemCounts"]["rfb"], sapItems=body["itemCounts"]["sap"],
                   createdAt="2027-02-10T12:00:01.000000Z")
        self.runs[run_id] = run
        self.findings[run_id] = [{"id": str(uuid4()), **item} for item in copy.deepcopy(body["findings"])]
        return RunRegistration.model_validate({**run, "created": True})

    def _run(self, run_id: Any, environment: str, base_cnpj: str) -> dict[str, Any]:
        run = self.runs.get(str(run_id))
        if run is None or (run["environment"], run["baseCnpj"]) != (environment, base_cnpj):
            raise NotFound()
        return run

    async def get_reconciliation_run(self, run_id, environment, base_cnpj):
        self._runs_check()
        return RunOut.model_validate(self._run(run_id, environment, base_cnpj))

    async def list_reconciliation_findings(self, run_id, environment, base_cnpj, after_ordinal=0, limit=100):
        self._runs_check()
        run = self._run(run_id, environment, base_cnpj)
        rows = [item for item in self.findings[run["id"]] if item["ordinal"] > after_ordinal][: limit + 1]
        page = rows[:limit]
        return FindingPage.model_validate({
            "items": page, "nextAfterOrdinal": page[-1]["ordinal"] if len(rows) > limit else None})


    async def get_reconciliation_finding(self, finding_id, environment, base_cnpj):
        """Espelha GET /internal/v1/reconciliation-findings/:id: JOIN no run pelo escopo; 404 igual para os dois casos."""
        self._runs_check()
        for run_id, items in self.findings.items():
            for item in items:
                if item["id"] == str(finding_id):
                    run = self._run(run_id, environment, base_cnpj)
                    return FindingDetailOut.model_validate({**item, "runId": run_id, "run": {
                        "resultHash": run["resultHash"], "evidenceKind": run["evidenceKind"],
                        "coverageOrigin": run["coverageOrigin"], "rfbItems": run["rfbItems"],
                        "sapItems": run["sapItems"], "createdAt": run["createdAt"]}})
        raise NotFound()


class ApiStore(AuthFakeStore, FakeRunStore):
    pass


@pytest.fixture
def store():
    fake = ApiStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    http = Client()
    assert register(http).status_code == 201
    return http


def body(**overrides) -> dict:
    data = {"evidenciaTipo": "SINTETICA_SOFTWARE", **fx.entrada()}
    data.update(overrides)
    return data


def post(http, payload):
    return http.call("POST", URL, json=payload)


def results(http, run_id, **params):
    return http.call("GET", f"{URL}/{run_id}/resultados", params={**SCOPE, **params})


def assert_error(response, status, code):
    assert response.status_code == status, response.text
    data = response.json()
    assert set(data) == ENVELOPE and data["code"] == code, data
    assert response.headers["x-correlation-id"] == data["correlationId"]


def all_items(http, run_id, limit=2):
    items, cursor, pages = [], None, 0
    while True:
        params = {"limit": limit} | ({"cursor": cursor} if cursor else {})
        response = results(http, run_id, **params)
        assert response.status_code == 200, response.text
        page = response.json()
        items.extend(page["itens"])
        pages += 1
        cursor = page["proximoCursor"]
        if cursor is None:
            return items, pages


def _cursor(payload: dict) -> str:
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


# ---- Caso A–E ponta a ponta ----


def test_ae_creates_run_with_motor_hash_and_fiscal_flags(client, store):
    expected = executar(fx.entrada())
    response = post(client, body())
    assert response.status_code == 201, response.text
    data = response.json()
    assert data["created"] is True
    assert data["hashResultado"] == expected.hash
    assert data["aprovacaoFiscal"] == "NAO_APROVADA"
    assert data["evidencia"] == {"tipo": "SINTETICA_SOFTWARE", "coberturaOrigem": "INJETADA", "rfb": 4, "sap": 5}
    assert data["manifesto"] == expected.manifesto.model_dump(mode="json")
    assert data["contagens"] == expected.contagens.model_dump(mode="json")
    assert data["contagens"]["grupos"] == 5 and data["contagens"]["pares"] == 3
    assert data["contagens"]["conciliados"] == 2 and data["contagens"]["divergentes"] == 1
    assert data["contagens"]["unilaterais"] == 2
    assert data["ponte"]["ponteCalculada"] == "-14.90" and data["ponte"]["fecha"] is True
    assert data["totalGrupos"] == 5
    assert len(data["chaveExecucao"]) == 64 and len(data["entradaSha256"]) == 64
    # A FastAPI manda o run inteiro, já calculado; o TypeScript só persiste e confere a estrutura.
    sent = store.sent[0]
    assert sent["evidenceKind"] == "SINTETICA_SOFTWARE" and sent["coverageOrigin"] == "INJETADA"
    assert sent["resultHash"] == expected.hash and sent["findingCount"] == 5
    assert [item["ordinal"] for item in sent["findings"]] == [1, 2, 3, 4, 5]
    assert sent["findings"][0]["chave"] == fx.KEYS["A"] and isinstance(sent["findings"][0]["chave"], str)


def test_ae_results_page_with_same_rows_as_the_motor(client):
    expected = executar(fx.entrada())
    run_id = post(client, body()).json()["runId"]
    items, pages = all_items(client, run_id, limit=2)
    assert pages == 3
    assert [item["ordinal"] for item in items] == [1, 2, 3, 4, 5]
    for item, linha in zip(items, expected.resultados, strict=True):
        assert item["identidade"] == linha.identidade.model_dump(mode="json")
        assert item["status"] == linha.status.value
        assert (item["rfb"], item["sap"], item["delta"], item["efeitoPonte"]) == (
            linha.rfb, linha.sap, linha.delta, linha.efeitoPonte)
        assert item["composicao"] == linha.composicao.model_dump(mode="json")
    a = items[0]
    assert a["status"] == "CONCILIADO" and a["sap"] == "100.00" and a["identidade"]["chave"] == fx.KEYS["A"]
    assert [parte["itemId"] for parte in a["composicao"]["sap"]] == ["sap-A-1", "sap-A-2"]
    b = items[1]
    assert (b["status"], b["delta"]) == ("DIVERGENTE", "0.10")
    d = items[3]
    assert (d["status"], d["sap"], d["delta"], d["efeitoPonte"]) == ("SO_RECEITA", None, None, "-50.00")


def test_results_summary_matches_creation_and_reports_total(client):
    created = post(client, body()).json()
    page = results(client, created["runId"], limit=500).json()
    assert page["itens"] and page["proximoCursor"] is None
    for field in ("runId", "hashResultado", "aprovacaoFiscal", "evidencia", "manifesto", "contagens", "ponte",
                  "totalGrupos", "chaveExecucao", "entradaSha256"):
        assert page[field] == created[field], field


def test_replay_shuffled_input_is_same_run_200(client, store):
    first = post(client, body()).json()
    shuffled = body()
    rng = random.Random(4)
    rng.shuffle(shuffled["rfb"])
    rng.shuffle(shuffled["sap"])
    shuffled["manifesto"]["corte"] = "2027-02-10T09:00:00-03:00"
    again = post(client, shuffled)
    assert again.status_code == 200, again.text
    data = again.json()
    assert data["created"] is False
    assert (data["runId"], data["chaveExecucao"], data["hashResultado"]) == (
        first["runId"], first["chaveExecucao"], first["hashResultado"])
    assert len(store.runs) == 1


def test_coverage_groups_order_does_not_change_the_run_key(client):
    grupos = [{"identidade": fx.identidade(letra), "comprovada": True} for letra in "CD"]
    one = body(cobertura={"rfb": {"comprovada": False, "grupos": grupos}, "sap": {"comprovada": True, "grupos": []}})
    other = copy.deepcopy(one)
    other["cobertura"]["rfb"]["grupos"].reverse()
    first = post(client, one).json()
    second = post(client, other)
    assert second.status_code == 200 and second.json()["runId"] == first["runId"]


def test_same_run_key_with_different_result_is_409_run_conflict(client, store):
    first = post(client, body()).json()
    run = store.runs[first["runId"]]
    run["resultHash"] = "0" * 64  # simula motor que mudou sem trocar regraVersao
    response = post(client, body())
    assert_error(response, 409, "RUN_CONFLICT")
    assert len(store.runs) == 1


def test_at14_later_cutoff_with_extra_item_is_new_run_and_first_keeps_hash(client):
    """AT-14: corte posterior com atualização tardia = novo run; o primeiro continua com o mesmo hash."""
    first = post(client, body()).json()
    later = body()
    later["manifesto"]["corte"] = "2027-03-10T12:00:00Z"
    later["sap"].append(fx.item("D", "sap-D-1", "50.00"))
    second = post(client, later)
    assert second.status_code == 201, second.text
    data = second.json()
    assert data["runId"] != first["runId"] and data["chaveExecucao"] != first["chaveExecucao"]
    assert data["hashResultado"] == executar({k: v for k, v in later.items() if k != "evidenciaTipo"}).hash
    assert data["hashResultado"] != first["hashResultado"]
    again = results(client, first["runId"], limit=500).json()
    assert again["hashResultado"] == first["hashResultado"]
    assert [item["status"] for item in again["itens"]][3] == "SO_RECEITA"


def test_negative_values_are_compared_as_received_and_persisted(client):
    """D4: sinal/estorno não tem regra (AT-21 pendente). O motor compara o valor como veio; nada é invertido."""
    payload = body()
    payload["sap"] = [fx.item("A", "sap-A-1", "-10.00"), fx.item("C", "sap-C-1", "-5.00")]
    payload["rfb"] = [fx.item("A", "rfb-A-1", "-10.00"), fx.item("B", "rfb-B-1", "-3.00")]
    data = post(client, payload).json()
    items = results(client, data["runId"], limit=10).json()["itens"]
    assert [(i["status"], i["rfb"], i["sap"], i["delta"], i["efeitoPonte"]) for i in items] == [
        ("CONCILIADO", "-10.00", "-10.00", "0.00", "0.00"),
        ("SO_RECEITA", "-3.00", None, None, "3.00"),
        ("SO_SAP", None, "-5.00", None, "-5.00"),
    ]
    assert data["ponte"]["fecha"] is True


def test_empty_input_creates_run_with_zero_groups(client):
    data = post(client, body(rfb=[], sap=[])).json()
    assert data["totalGrupos"] == 0 and data["contagens"]["grupos"] == 0
    page = results(client, data["runId"]).json()
    assert page["itens"] == [] and page["proximoCursor"] is None


# ---- Negativos da criação ----


@pytest.mark.parametrize("ambiente", ["homologacao", "producao"])
def test_other_environment_is_refused(client, store, ambiente):
    payload = body()
    payload["manifesto"]["escopo"]["ambiente"] = ambiente
    assert_error(post(client, payload), 422, "AMBIENTE_NAO_SUPORTADO")
    assert store.sent == []


def _mutations():
    def extra_field(p): p["extra"] = 1
    def extra_in_item(p): p["sap"][0]["sinal"] = "+"
    def wrong_kind(p): p["evidenciaTipo"] = "REAL"
    def missing_kind(p): p.pop("evidenciaTipo")
    def float_value(p): p["sap"][0]["valor"] = 60.0
    def int_value(p): p["sap"][0]["valor"] = 60
    def numeric_cnpj(p): p["manifesto"]["escopo"]["baseCnpj"] = 123456
    def numeric_key(p): p["sap"][0]["chave"] = int(fx.KEYS["A"])
    def pa_outside(p): p["sap"][0]["pa"] = "2027-02"
    def same_item_two_identities(p): p["sap"][2]["itemId"] = "sap-A-1"
    def cutoff_without_tz(p): p["manifesto"]["corte"] = "2027-02-10T12:00:00"
    def three_decimals(p): p["rfb"][0]["valor"] = "100.001"
    def comma_decimal(p): p["rfb"][0]["valor"] = "100,00"
    def too_many_items(p): p["sap"] = [fx.item("A", f"sap-{n}", "1.00") for n in range(5001)]
    def too_many_groups(p):
        p["cobertura"]["rfb"]["grupos"] = [
            {"identidade": {**fx.identidade("A"), "chave": f"{n:044d}"}, "comprovada": True} for n in range(5001)]
    return [extra_field, extra_in_item, wrong_kind, missing_kind, float_value, int_value, numeric_cnpj, numeric_key,
            pa_outside, same_item_two_identities, cutoff_without_tz, three_decimals, comma_decimal, too_many_items,
            too_many_groups]


@pytest.mark.parametrize("mutate", _mutations(), ids=lambda f: f.__name__)
def test_invalid_body_is_422_without_echo_and_nothing_sent(client, store, mutate):
    payload = body()
    mutate(payload)
    response = post(client, payload)
    assert_error(response, 422, "INVALID")
    assert fx.KEYS["A"] not in response.text and "REAL" not in response.text
    assert store.sent == []


def test_requires_session(store):
    response = Client().call("POST", URL, json=body())
    assert_error(response, 401, "UNAUTHENTICATED")
    assert store.sent == []


def test_cross_origin_post_is_refused(client, store):
    response = client.call("POST", URL, json=body(), headers={"origin": "http://evil.test"})
    assert_error(response, 403, "FORBIDDEN")
    assert store.sent == []


def test_persistence_down_is_503_without_detail(client, store):
    store.runs_down = True
    response = post(client, body())
    assert_error(response, 503, "SERVICE_UNAVAILABLE")
    assert "detalhe-interno" not in response.text
    store.runs_down = False
    run_id = post(client, body()).json()["runId"]
    store.runs_down = True
    response = results(client, run_id)
    assert_error(response, 503, "SERVICE_UNAVAILABLE")
    assert "detalhe-interno" not in response.text


# ---- Negativos da leitura ----


def test_unknown_run_or_other_scope_is_404(client):
    assert_error(results(client, str(uuid4())), 404, "CONCILIACAO_NAO_ENCONTRADA")
    run_id = post(client, body()).json()["runId"]
    other = client.call("GET", f"{URL}/{run_id}/resultados", params={"environment": "demo", "baseCnpj": "00999999"})
    assert_error(other, 404, "CONCILIACAO_NAO_ENCONTRADA")


def test_read_in_other_environment_is_refused(client):
    run_id = post(client, body()).json()["runId"]
    response = client.call("GET", f"{URL}/{run_id}/resultados", params={"environment": "producao", "baseCnpj": fx.BASE})
    assert_error(response, 422, "AMBIENTE_NAO_SUPORTADO")


@pytest.mark.parametrize("limit", [0, 501, -1, "x"])
def test_limit_out_of_range_is_422(client, limit):
    run_id = post(client, body()).json()["runId"]
    assert_error(results(client, run_id, limit=limit), 422, "INVALID")


def test_cursor_tampered_other_run_or_other_hash_is_400(client):
    first = post(client, body()).json()
    second_body = body()
    second_body["manifesto"]["corte"] = "2027-03-10T12:00:00Z"
    second = post(client, second_body).json()
    cursor = results(client, first["runId"], limit=2).json()["proximoCursor"]
    decoded = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    assert set(decoded) == {"v", "r", "o", "h"} and decoded["o"] == 2 and decoded["r"] == first["runId"]
    # Cursor válido funciona; o mesmo cursor em outro run é recusado.
    assert results(client, first["runId"], limit=2, cursor=cursor).status_code == 200
    assert_error(results(client, second["runId"], limit=2, cursor=cursor), 400, "CURSOR_INVALID")
    bad = [
        "nao-e-base64!", cursor + "A", cursor[:-2], "",
        _cursor({**decoded, "h": "0" * 16}),
        _cursor({**decoded, "v": 2}),
        _cursor({**decoded, "o": 0}),
        _cursor({**decoded, "o": 5}),
        _cursor({**decoded, "o": "2"}),
        _cursor({**decoded, "o": True}),
        _cursor({**decoded, "extra": 1}),
        _cursor({k: v for k, v in decoded.items() if k != "h"}),
        base64.urlsafe_b64encode(b"[1,2]").rstrip(b"=").decode(),
        base64.urlsafe_b64encode(json.dumps(decoded).encode()).decode(),  # padding e espaços: não canônico
    ]
    for value in bad:
        assert_error(results(client, first["runId"], limit=2, cursor=value), 400, "CURSOR_INVALID")


def test_read_requires_session(client):
    run_id = post(client, body()).json()["runId"]
    assert_error(Client().call("GET", f"{URL}/{run_id}/resultados", params=SCOPE), 401, "UNAUTHENTICATED")


# ---- SPEC 04A-2b · id público e detalhe GET /api/v1/resultados/{id} ----

DETAIL_URL = "/api/v1/resultados"
FORBIDDEN_KEYS = {"rawRef", "arquivo", "opcoes", "nomeArquivo", "manifestSha256", "inputSha256", "runKeySha256",
                  "entradaSha256", "chaveExecucao", "composicao", "run"}
DETAIL_KEYS = {"id", "runId", "aprovacaoFiscal", "evidencia", "hashResultado", "criadoEm", "ordinal", "identidade",
               "status", "motivo", "ladoObservado", "rfb", "sap", "delta", "efeitoPonte", "linhasRfb", "linhasSap",
               "rastreabilidade"}


def detail(http, finding_id, **params):
    return http.call("GET", f"{DETAIL_URL}/{finding_id}", params={**SCOPE, **params})


def _keys(value: Any) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {key for item in value.values() for key in _keys(item)}
    if isinstance(value, list):
        return {key for item in value for key in _keys(item)}
    return set()


def test_results_page_items_carry_public_uuid_id(client):
    run_id = post(client, body()).json()["runId"]
    items, _ = all_items(client, run_id, limit=2)
    ids = [item["id"] for item in items]
    assert all(str(UUID(value)) == value for value in ids) and len(set(ids)) == 5
    assert run_id not in ids


def test_detail_of_each_result_matches_the_page_with_lines_and_flags(client, store):
    created = post(client, body()).json()
    items, _ = all_items(client, created["runId"], limit=500)
    run = store.runs[created["runId"]]
    for item in items:
        response = detail(client, item["id"])
        assert response.status_code == 200, response.text
        assert response.headers["x-correlation-id"]
        data = response.json()
        assert set(data) == DETAIL_KEYS
        assert not _keys(data) & FORBIDDEN_KEYS, _keys(data) & FORBIDDEN_KEYS
        for secret in (run["manifestSha256"], run["inputSha256"], run["runKeySha256"]):
            assert secret not in response.text
        assert (data["id"], data["runId"], data["aprovacaoFiscal"]) == (item["id"], created["runId"], "NAO_APROVADA")
        assert data["evidencia"] == created["evidencia"]
        assert (data["hashResultado"], data["criadoEm"]) == (created["hashResultado"], created["criadoEm"])
        for field in ("ordinal", "identidade", "status", "motivo", "ladoObservado", "rfb", "sap", "delta",
                      "efeitoPonte"):
            assert data[field] == item[field], field
        assert (data["linhasRfb"], data["linhasSap"]) == (item["composicao"]["rfb"], item["composicao"]["sap"])
        assert data["rastreabilidade"] == "ITEM_ID_INJETADO"
    a = detail(client, items[0]["id"]).json()
    assert a["linhasSap"] == [{"itemId": "sap-A-1", "valor": "60.00"}, {"itemId": "sap-A-2", "valor": "40.00"}]
    assert a["identidade"]["chave"] == fx.KEYS["A"] and isinstance(a["identidade"]["chave"], str)
    so_sap = detail(client, next(i["id"] for i in items if i["status"] == "SO_SAP")).json()
    assert (so_sap["rfb"], so_sap["linhasRfb"], so_sap["sap"], so_sap["delta"]) == (None, [], "35.00", None)
    assert so_sap["linhasSap"] == [{"itemId": "sap-C-1", "valor": "35.00"}]


def test_detail_unknown_id_and_other_scope_are_identical_404(client):
    run_id = post(client, body()).json()["runId"]
    finding_id = results(client, run_id).json()["itens"][0]["id"]
    missing = detail(client, str(uuid4()))
    crossed = detail(client, finding_id, baseCnpj="00999999")
    run_as_result = detail(client, run_id)
    for response in (missing, crossed, run_as_result):
        assert_error(response, 404, "RESULTADO_NAO_ENCONTRADO")
    assert {k: v for k, v in missing.json().items() if k != "correlationId"} == {
        k: v for k, v in crossed.json().items() if k != "correlationId"}
    assert fx.KEYS["A"] not in crossed.text and finding_id not in crossed.text


@pytest.mark.parametrize("ambiente", ["homologacao", "producao"])
def test_detail_other_environment_is_refused(client, store, ambiente):
    run_id = post(client, body()).json()["runId"]
    finding_id = results(client, run_id).json()["itens"][0]["id"]
    assert_error(detail(client, finding_id, environment=ambiente), 422, "AMBIENTE_NAO_SUPORTADO")


@pytest.mark.parametrize("params", [
    {"path": "nao-e-uuid"},
    {"path": "1"},
    {"query": {}},
    {"query": {"environment": "demo"}},
    {"query": {"baseCnpj": fx.BASE}},
    {"query": {"environment": "demo", "baseCnpj": "123"}},
], ids=["texto", "numero", "sem-query", "sem-raiz", "sem-ambiente", "raiz-curta"])
def test_detail_invalid_id_or_query_is_422(client, params):
    run_id = post(client, body()).json()["runId"]
    finding_id = params.get("path") or results(client, run_id).json()["itens"][0]["id"]
    query = params.get("query", SCOPE)
    assert_error(client.call("GET", f"{DETAIL_URL}/{finding_id}", params=query), 422, "INVALID")


def test_detail_requires_session(client):
    run_id = post(client, body()).json()["runId"]
    finding_id = results(client, run_id).json()["itens"][0]["id"]
    assert_error(Client().call("GET", f"{DETAIL_URL}/{finding_id}", params=SCOPE), 401, "UNAUTHENTICATED")


def test_detail_persistence_down_is_503_without_detail(client, store):
    run_id = post(client, body()).json()["runId"]
    finding_id = results(client, run_id).json()["itens"][0]["id"]
    store.runs_down = True
    response = detail(client, finding_id)
    assert_error(response, 503, "SERVICE_UNAVAILABLE")
    assert "detalhe-interno" not in response.text


def test_detail_is_read_only(client):
    run_id = post(client, body()).json()["runId"]
    finding_id = results(client, run_id).json()["itens"][0]["id"]
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert_error(client.call(method, f"{DETAIL_URL}/{finding_id}", params=SCOPE), 405, "METHOD_NOT_ALLOWED")


def test_motor_and_hashes_run_off_the_event_loop(client, store, monkeypatch):
    """A execução do motor e o hash canônico (até 10000 grupos) não bloqueiam o loop: rodam no threadpool."""
    from cbs import conciliacao

    threads: dict[str, int] = {}
    original_executar, original_create = conciliacao.executar, store.create_reconciliation_run

    def spy_executar(entrada):
        threads["motor"] = threading.get_ident()
        return original_executar(entrada)

    async def spy_create(command, correlation_id=None):
        threads["loop"] = threading.get_ident()
        return await original_create(command, correlation_id=correlation_id)

    monkeypatch.setattr(conciliacao, "executar", spy_executar)
    monkeypatch.setattr(store, "create_reconciliation_run", spy_create)
    assert post(client, body()).status_code == 201
    assert set(threads) == {"motor", "loop"} and threads["motor"] != threads["loop"]


def test_client_reads_finding_detail_with_scope_params():
    finding_id = str(uuid4())
    run_id = str(uuid4())
    payload = {
        "id": finding_id, "runId": run_id, "ordinal": 1, "pa": fx.PA, "natureza": "DEBITO", "modelo": "55",
        "origem": "0", "chave": fx.KEYS["A"], "metrica": "DEBITO_APURADO", "status": "CONCILIADO", "motivo": None,
        "ladoObservado": None, "rfb": "100.00", "sap": "100.00", "delta": "0.00", "efeitoPonte": "0.00",
        "composicao": {"rfb": [{"itemId": "rfb-A-1", "valor": "100.00"}], "sap": []},
        "run": {"resultHash": "a" * 64, "evidenceKind": "SINTETICA_SOFTWARE", "coverageOrigin": "INJETADA",
                "rfbItems": 4, "sapItems": 5, "createdAt": "2027-02-10T12:00:01.000000Z"},
        "manifestSha256": "b" * 64,  # campo inesperado vindo do serviço: ignorado, nunca repassado
    }
    recorder = Recorder(200, payload)
    out = asyncio.run(recorder.store().get_reconciliation_finding(finding_id, "demo", fx.BASE))
    assert (out.id, out.runId, out.run.resultHash) == (finding_id, run_id, "a" * 64)
    assert "manifestSha256" not in out.model_dump()
    request = recorder.requests[0]
    assert request.method == "GET" and request.url.path == f"/internal/v1/reconciliation-findings/{finding_id}"
    assert dict(request.url.params) == {"environment": "demo", "baseCnpj": fx.BASE}
    with pytest.raises(NotFound):
        asyncio.run(Recorder(404, {"code": "NOT_FOUND"}).store().get_reconciliation_finding(finding_id, "demo", fx.BASE))


# ---- Fronteira: a FastAPI não acessa banco e não liga a cobertura real ----


def test_conciliacao_modules_do_not_touch_database_or_real_coverage():
    for name in ("conciliacao.py", "conciliacao_runs.py"):
        source = (API_DIR / "cbs" / name).read_text(encoding="utf8")
        for forbidden in ("prisma", "Prisma", "psycopg", "asyncpg", "sqlalchemy", "pg8000", "postgresql://"):
            assert forbidden not in source, (name, forbidden)
        assert "assess" not in source and "cbs.coverage import" not in source.replace("from cbs.coverage import iso_z",
                                                                                         ""), name


# ---- Contrato FastAPI -> persistência (transporte simulado) ----


class Recorder:
    def __init__(self, status=200, payload=None):
        self.status, self.payload, self.requests = status, payload if payload is not None else {}, []

    def __call__(self, request):
        self.requests.append(request)
        return httpx.Response(self.status, json=self.payload)

    def store(self):
        return Persistence("http://persistence.test", TOKEN, transport=httpx.MockTransport(self))


def _run_payload(**overrides):
    created = asyncio.run(_create_in_fake())
    data = {**created.model_dump(mode="json"), **overrides}
    data.pop("created", None)
    return data


async def _create_in_fake():
    from cbs.conciliacao import comando_run
    fake = FakeRunStore("http://fake", "fake")
    entrada = executar(fx.entrada())
    from cbs.conciliacao import ConciliacaoIn
    cmd = comando_run(ConciliacaoIn.model_validate(body()), entrada, "corr-1")
    return await fake.create_reconciliation_run(cmd)


def test_client_posts_run_and_maps_status():
    from cbs.conciliacao import ConciliacaoIn, comando_run
    payload = _run_payload()
    recorder = Recorder(201, {**payload, "created": True})
    cmd = comando_run(ConciliacaoIn.model_validate(body()), executar(fx.entrada()), "corr-1")
    result = asyncio.run(recorder.store().create_reconciliation_run(cmd, correlation_id="corr-1"))
    assert result.created is True and result.resultHash == executar(fx.entrada()).hash
    request = recorder.requests[0]
    assert request.method == "POST" and request.url.path == "/internal/v1/reconciliation-runs"
    assert request.headers["x-correlation-id"] == "corr-1"
    sent = json.loads(request.content)
    assert sent == cmd and sent["correlationId"] == "corr-1"
    assert all(isinstance(item["chave"], str) for item in sent["findings"])
    assert all(value is None or isinstance(value, str)
               for item in sent["findings"] for value in (item["rfb"], item["sap"], item["delta"], item["efeitoPonte"]))


def test_client_reads_run_and_findings_with_scope_params():
    payload = _run_payload()
    recorder = Recorder(200, payload)
    run_id = payload["id"]
    out = asyncio.run(recorder.store().get_reconciliation_run(run_id, "demo", fx.BASE))
    assert out.id == run_id
    assert recorder.requests[0].url.path == f"/internal/v1/reconciliation-runs/{run_id}"
    assert dict(recorder.requests[0].url.params) == {"environment": "demo", "baseCnpj": fx.BASE}
    page = Recorder(200, {"items": [], "nextAfterOrdinal": None})
    asyncio.run(page.store().list_reconciliation_findings(run_id, "demo", fx.BASE, after_ordinal=2, limit=2))
    assert page.requests[0].url.path == f"/internal/v1/reconciliation-runs/{run_id}/findings"
    assert dict(page.requests[0].url.params) == {"environment": "demo", "baseCnpj": fx.BASE, "afterOrdinal": "2",
                                                 "limit": "2"}


@pytest.mark.parametrize("status,payload,error", [
    (409, {"code": "RUN_CONFLICT"}, Conflict),
    (404, {"code": "NOT_FOUND"}, NotFound),
    (400, {"code": "INVALID"}, PersistenceError),
    (500, {"code": "INTERNAL"}, PersistenceError),
])
def test_client_maps_errors(status, payload, error):
    from cbs.conciliacao import ConciliacaoIn, comando_run
    cmd = comando_run(ConciliacaoIn.model_validate(body()), executar(fx.entrada()), None)
    with pytest.raises(error) as raised:
        asyncio.run(Recorder(status, payload).store().create_reconciliation_run(cmd))
    if error is Conflict:
        assert raised.value.code == "RUN_CONFLICT"


def test_worst_case_command_fits_the_persistence_body_limit():
    """5000 itens por lado, campos no tamanho máximo, um grupo por item: o corpo interno cabe nos 16 MiB do TS."""
    from cbs.conciliacao import ConciliacaoIn, comando_run

    entrada = ConciliacaoIn.model_validate(body(**fx.pior_caso()))
    cmd = comando_run(entrada, executar(entrada), "c" * 64)
    assert cmd["findingCount"] == 10000
    assert len(json.dumps(cmd, separators=(",", ":")).encode()) < 16 * 1024 * 1024


def test_shared_vector_with_typescript_is_the_current_command():
    """apps/persistence/test/fixtures/reconciliation-run-ae.json é o corpo que os testes TS gravam no PostgreSQL."""
    from cbs.conciliacao import ConciliacaoIn, comando_run
    vector = API_DIR.parent / "persistence" / "test" / "fixtures" / "reconciliation-run-ae.json"
    cmd = comando_run(ConciliacaoIn.model_validate(body()), executar(fx.entrada()), None)
    assert json.loads(vector.read_text(encoding="utf8")) == cmd


def test_command_has_no_correlation_when_absent_and_hashes_are_hex():
    from cbs.conciliacao import ConciliacaoIn, comando_run
    cmd = comando_run(ConciliacaoIn.model_validate(body()), executar(fx.entrada()), None)
    assert "correlationId" not in cmd
    for field in ("manifestSha256", "inputSha256", "runKeySha256", "resultHash"):
        assert len(cmd[field]) == 64 and set(cmd[field]) <= set("0123456789abcdef")
    assert cmd["corte"] == "2027-02-10T12:00:00Z" and cmd["tolerancia"] == "0.00"
    assert cmd["itemCounts"] == {"rfb": 4, "sap": 5}
