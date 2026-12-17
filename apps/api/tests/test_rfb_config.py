"""SPEC 06F (ADR 018) · ambiente e endereços da Receita configurados no banco. Somente dados sintéticos.

O banco guarda só CAMINHOS; a origem `https://api.receitafederal.gov.br` é constante no código. Toda configuração
aceita resolve token e API para esse host; qualquer tentativa de trocar host, porta, usuário, consulta, fragmento ou
de escapar do caminho é recusada na validação (API), na leitura do snapshot (worker) e na montagem da URL, sem nenhuma
requisição. Persistência e Receita são falsas em memória (stub sintético).
"""
import asyncio
import importlib.util
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from sync_fakes import FakeSyncStore

from cbs import rfb_config
from cbs.persistence import PersistenceError
from cbs.rawstore import RawStore
from cbs.rfb import RealRfb, RfbConfigError, build_rfb
from cbs.rfb_feeds import FeedCatalog, default_schema_dir
from cbs.syncs import SyncCreateIn
from cbs.worker import REAL_WORKER_KINDS, SyncWorker

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("rfb_stub_worker", ROOT / "harness" / "rfb_stub_worker.py")
stub_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stub_module)
ReceitaStub, OBJECT_HOST = stub_module.ReceitaStub, stub_module.OBJECT_HOST

HOST = "api.receitafederal.gov.br"
CLIENT_ID = "cliente-sintetico-06f"
REF = stub_module.credential_ref(CLIENT_ID)
ENV = {"CBS_RFB_MODE": "real", "CBS_RFB_REAL_ENABLED": "true", "CBS_RFB_TOKEN_AUTH": "basic"}

MALICIOUS = [
    "//evil.example/token", "/token@evil.example", "@evil.example/token", "https://evil.example/token",
    "https://api.receitafederal.gov.br/token", "/a/../token", "/../token", "/x%2ftoken", "/x%2Ftoken", "\\token",
    "/x\\token", "/token\r\nHost: evil", "/token\n", "/token?x=1", "/token#x", "/Token", " /token", "/token ",
    "/a/b/c/d/token", "", "token", "/", "/:443/token", "/x:y/token", "/%74oken", "/ｔoken",
]
MALICIOUS_API = [
    "//evil.example/prr-apuracao-cbs/v2", "/prr-apuracao-cbs/v2@evil.example", "https://evil.example/apuracao-cbs/v2",
    "/prr-apuracao-cbs/v2/../x", "/prr-apuracao-cbs/v2%2f", "/prr-apuracao-cbs/v2\\", "/prr-apuracao-cbs/v2\r\n",
    "/prr-apuracao-cbs/v2?x", "/prr-apuracao-cbs/v2#x", "/prr-apuracao-cbs/v0", "/prr-apuracao-cbs/v100",
    "/prr-apuracao-cbs/v2/", "/apuracao-cbs/v2", "/prr-apuracao-cbs/v2\n", "/prr-apuracao-cbs/v٢",
]


def test_accepted_paths_always_resolve_to_the_receita_host():
    for environment, api in (("homologacao", "/prr-apuracao-cbs/v2"), ("homologacao", "/prr-apuracao-cbs/v31"),
                             ("producao", "/apuracao-cbs/v2"), ("producao", "/apuracao-cbs/v9")):
        url = rfb_config.api_base_url(environment, api)
        parts = urlsplit(url)
        assert (parts.scheme, parts.hostname, parts.port, parts.path) == ("https", HOST, None, api)
    for token in ("/token", "/oauth2/token", "/a-b/c1/d2/token"):
        parts = urlsplit(rfb_config.token_url(token))
        assert (parts.scheme, parts.netloc, parts.path, parts.query, parts.fragment) == ("https", HOST, token, "", "")


@pytest.mark.parametrize("value", MALICIOUS)
def test_malicious_token_path_is_refused(value):
    assert not rfb_config.valid_token_path(value)
    with pytest.raises(rfb_config.ConfigInvalida):
        rfb_config.token_url(value)


@pytest.mark.parametrize("value", MALICIOUS_API)
def test_malicious_api_path_is_refused(value):
    assert not rfb_config.valid_api_path("homologacao", value)
    with pytest.raises(rfb_config.ConfigInvalida):
        rfb_config.api_base_url("homologacao", value)


def test_api_paths_are_paired_with_the_environment():
    assert rfb_config.valid_api_path("homologacao", "/prr-apuracao-cbs/v2")
    assert not rfb_config.valid_api_path("producao", "/prr-apuracao-cbs/v2"), "prr- nunca em produção"
    assert not rfb_config.valid_api_path("homologacao", "/apuracao-cbs/v2"), "produção nunca em QAS"
    assert not rfb_config.valid_api_path("demo", "/apuracao-cbs/v2")


@pytest.mark.parametrize("host", [
    "objetos.receita.example", "a.b.c", "storage-1.exemplo.com.br",
])
def test_valid_download_hosts(host):
    assert rfb_config.valid_download_host(host)


@pytest.mark.parametrize("host", [
    "*.exemplo.com", "exemplo", "10.0.0.1", "[::1]", "host.exemplo.com:443", "HOST.exemplo.com", "x.invalid",
    "x.local", "x.internal", "x.localhost", "localhost", "a..b", "-a.b", "a.b-", "user@a.b", "a.b/", "a.b\n", "",
    "a" * 250 + ".com", "objetos.simulado.invalid", "8.8.8.8",
])
def test_invalid_download_hosts(host):
    assert not rfb_config.valid_download_host(host)


def snapshot(**overrides):
    data = {
        "version": 1, "activeEnvironment": "homologacao",
        "homologacaoApiPath": "/prr-apuracao-cbs/v2", "homologacaoTokenPath": "/token",
        "producaoApiPath": "/apuracao-cbs/v2", "producaoTokenPath": "/token",
        "homologacaoDownloadHosts": [], "producaoDownloadHosts": [], "change": "SEED", "actorUserId": None,
        "subjectEnvironment": None, "subjectHost": None, "createdAt": "2026-12-15T12:00:00Z",
    }
    data.update(overrides)
    return data


def test_parse_snapshot_and_defaults():
    config = rfb_config.parse_config(snapshot())
    assert config.version == 1 and config.active_environment == "homologacao"
    assert config.ambientes["producao"].api_path == "/apuracao-cbs/v2"
    assert config.ambientes["homologacao"].download_hosts == frozenset()
    assert rfb_config.DEFAULT_PATHS == {
        "homologacao": ("/prr-apuracao-cbs/v2", "/token"), "producao": ("/apuracao-cbs/v2", "/token")}


@pytest.mark.parametrize("field, value", [
    ("homologacaoTokenPath", "//evil.example/token"), ("producaoTokenPath", "https://evil.example/token"),
    ("homologacaoApiPath", "/apuracao-cbs/v2"), ("producaoApiPath", "/prr-apuracao-cbs/v2"),
    ("producaoApiPath", "/apuracao-cbs/v2/../../x"), ("activeEnvironment", "demo"), ("version", 0),
    ("version", "1"), ("version", True), ("homologacaoDownloadHosts", ["10.0.0.1"]),
    ("producaoDownloadHosts", ["x.invalid"]), ("producaoDownloadHosts", "a.b"),
    ("homologacaoDownloadHosts", ["a.b", "a.b"]), ("change", "QUALQUER"),
])
def test_tampered_snapshot_is_refused(field, value):
    with pytest.raises(rfb_config.ConfigInvalida):
        rfb_config.parse_config(snapshot(**{field: value}))


def test_snapshot_with_extra_url_field_is_refused():
    with pytest.raises(rfb_config.ConfigInvalida):
        rfb_config.parse_config(snapshot(tokenUrl="https://evil.example/token"))


# ---- Worker: configuração lida do banco a cada passo ----

def run(coroutine):
    return asyncio.run(coroutine)


class Vault:
    async def ler(self, ref):
        return CLIENT_ID, "segredo-sintetico-06f"


class Reservations:
    def __init__(self):
        self.count = 0

    async def reserve_rfb_token(self, environment, credential_ref, holder):
        self.count += 1
        return f"00000000-0000-4000-8000-{self.count:012d}"

    async def resolve_rfb_token(self, reservation_id, outcome, holder, **http):
        return None


def make_worker(store, stub, tmp_path):
    components = build_rfb(ENV, reservations=Reservations(), holder="rfb-1", credentials=Vault().ler,
                           transport=stub.api_transport(), object_transport=stub.object_transport(),
                           resolver=stub.resolve, config_source=store)
    assert isinstance(components.real, RealRfb)
    return SyncWorker(store, components.client, "rfb-1", jitter=lambda: 0.0, downloader=components.downloader,
                      catalog=FeedCatalog.load(default_schema_dir()), raw_store=RawStore(tmp_path),
                      environment=components.environment, kinds=REAL_WORKER_KINDS, real=components.real)


def create(store, environment="homologacao", key="chave-06f", version=None, root="99900001"):
    """Job nascido na versão `version` (nulo = 1). A versão é posta direto no job do fake (sem a conferência da
    criação) para simular jobs pendentes de versões anteriores: é o que o claim da persistência devolve ao worker."""
    registration = run(store.create_sync(SyncCreateIn(environment=environment, credentialRef=REF, baseCnpj=root,
                                                      feed="DEBITOS", idempotencyKey=key)))
    store.jobs[registration.jobId]["configVersion"] = version
    return registration


def test_api_records_the_config_version_when_the_job_is_created():
    store = FakeSyncStore()
    registration = run(store.create_sync(SyncCreateIn(environment="homologacao", credentialRef=REF,
                                                      baseCnpj="99900001", feed="DEBITOS", idempotencyKey="v-1",
                                                      configVersion=1)))
    assert store.jobs[registration.jobId]["configVersion"] == 1


@pytest.mark.parametrize("field, value", [
    ("homologacaoTokenPath", "//evil.example/token"), ("homologacaoApiPath", "https://evil.example/x"),
    ("homologacaoApiPath", "/prr-apuracao-cbs/v2/../../evil"), ("activeEnvironment", "demo"),
])
def test_tampered_row_in_the_database_makes_zero_requests(tmp_path, field, value):
    store, stub = FakeSyncStore(), ReceitaStub()
    store.config_versions[0][field] = value
    reg = create(store)
    assert run(make_worker(store, stub, tmp_path).run_once()) == "config_indisponivel"
    job = store.jobs[reg.jobId]
    assert job["errorCode"] == "RFB_CONFIG_INDISPONIVEL" and job["state"] == "QUEUED" and job["retryable"] is True
    assert stub.token_posts == stub.open_posts == 0 and stub.prefixes == []


def test_persistence_config_down_makes_zero_requests(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    reg = create(store)
    store.config_down = True
    assert run(make_worker(store, stub, tmp_path).run_once()) == "config_indisponivel"
    assert store.jobs[reg.jobId]["errorCode"] == "RFB_CONFIG_INDISPONIVEL"
    assert stub.token_posts == stub.open_posts == 0


def test_pending_production_job_uses_production_path_while_qas_is_active(tmp_path):
    """Com QAS ativo, um job `producao` pendente usa /apuracao-cbs/v2 e grava `producao`."""
    store, stub = FakeSyncStore(), ReceitaStub()
    assert store.config_versions[-1]["activeEnvironment"] == "homologacao"
    store.add_config(activeEnvironment="producao", change="AMBIENTE")
    prod = create(store, environment="producao", key="prod-1", version=2)
    store.add_config(activeEnvironment="homologacao", change="AMBIENTE")
    worker = make_worker(store, stub, tmp_path)
    assert run(worker.run_once()) == "aberta"
    assert stub.prefixes == ["producao"]
    assert store.requests[prod.requestId]["environment"] == "producao"


def test_switch_creates_version_and_next_query_uses_it_without_restart(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    create(store, key="qas-1", version=1)
    assert run(worker.run_once()) == "aberta"
    store.add_config(activeEnvironment="producao", change="AMBIENTE")
    create(store, environment="producao", key="prod-1", version=2, root="99900002")
    assert run(worker.run_once()) == "aberta"
    assert stub.prefixes == ["prr", "producao"], "mesmo processo, sem reiniciar"


def test_new_api_version_applies_only_to_new_jobs(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    old = create(store, key="v2", version=1)
    store.add_config(homologacaoApiPath="/prr-apuracao-cbs/v3", change="ENDERECOS", subjectEnvironment="homologacao")
    new = create(store, key="v3", version=2, root="99900002")
    assert run(worker.run_once()) == "aberta"
    assert run(worker.run_once()) == "aberta"
    assert stub.paths[:2] == ["/prr-apuracao-cbs/v2/debitos/99900001", "/prr-apuracao-cbs/v3/debitos/99900002"]
    assert store.requests[old.requestId]["state"] == store.requests[new.requestId]["state"] == "PENDENTE"


def test_token_cache_is_per_environment_token_path_and_reference(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    create(store, key="a", version=1)
    store.add_config(homologacaoTokenPath="/oauth2/token", change="ENDERECOS", subjectEnvironment="homologacao")
    create(store, key="b", version=2, root="99900002")
    run(worker.run_once())
    run(worker.run_once())
    assert stub.token_paths == ["/token", "/oauth2/token"]


def test_host_list_is_always_the_current_one(tmp_path):
    """O host autorizado depois que o job nasceu vale para ele: a lista de hosts é sempre a vigente."""
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    reg = create(store, version=1)
    assert run(worker.run_once()) == "aberta"
    store.advance(30)
    assert run(worker.run_once()) == "consultada"
    store.advance(60)
    assert run(worker.run_once()) == "concluida"
    assert run(worker.run_once()) == "aguarda_host"
    assert stub.object_gets == 0
    store.add_config(homologacaoDownloadHosts=[OBJECT_HOST], change="HOST_AUTORIZADO",
                     subjectEnvironment="homologacao", subjectHost=OBJECT_HOST)
    store.jobs[reg.jobId]["nextAttemptAt"] = store.now  # a persistência acorda o job na mesma transação
    assert run(worker.run_once()) == "baixada"
    [batch] = store.batches.values()
    assert batch.environment == "homologacao"


def test_worker_claims_both_real_environments_never_demo(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    run(store.create_sync(SyncCreateIn(environment="demo", credentialRef=REF, baseCnpj="99900003", feed="DEBITOS",
                                       idempotencyKey="demo-1")))
    assert run(worker.run_once()) is None
    assert {claim[1] for claim in store.claim_environments} == {"homologacao", "producao"}


@pytest.mark.parametrize("variable", ["CBS_RFB_AMBIENTE", "CBS_RFB_DOWNLOAD_HOSTS"])
def test_deployment_variables_that_moved_to_the_database_fail_at_startup(variable):
    with pytest.raises(RfbConfigError) as raised:
        build_rfb({**ENV, variable: "valor-sintetico-06f"}, reservations=Reservations(), holder="rfb-1",
                  credentials=Vault().ler, config_source=FakeSyncStore())
    assert variable in str(raised.value) and "valor-sintetico-06f" not in str(raised.value)


def test_persistence_error_class_is_reused():
    assert issubclass(rfb_config.ConfigInvalida, ValueError)
    assert PersistenceError is not None


# ---- SPEC 06F-0 · regressões da linha de base (worker real resolvido por job, sem HTTP sem configuração) ----

def test_tampered_job_version_makes_zero_requests(tmp_path):
    """A versão em que o job nasceu também é revalidada: linha adulterada = zero requisições."""
    store, stub = FakeSyncStore(), ReceitaStub()
    store.add_config(homologacaoTokenPath="/oauth2/token", change="ENDERECOS", subjectEnvironment="homologacao")
    store.add_config(activeEnvironment="producao", change="AMBIENTE")
    store.config_versions[1]["homologacaoTokenPath"] = "//evil.example/token"
    reg = create(store, version=2)
    assert run(make_worker(store, stub, tmp_path).run_once()) == "config_indisponivel"
    assert store.jobs[reg.jobId]["errorCode"] == "RFB_CONFIG_INDISPONIVEL"
    assert store.config_reads == [None, 2]
    assert stub.token_posts == stub.open_posts == 0 and stub.paths == []


def test_persistence_answering_another_version_makes_zero_requests(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    store.add_config(activeEnvironment="producao", change="AMBIENTE")
    store.add_config(activeEnvironment="homologacao", change="AMBIENTE")

    async def another_version(version):
        return {**store.config_versions[0], "version": 3}  # /versions/2 respondendo a v3, válida em si

    store.rfb_config_version = another_version
    reg = create(store, version=2)
    assert run(make_worker(store, stub, tmp_path).run_once()) == "config_indisponivel"
    assert store.jobs[reg.jobId]["errorCode"] == "RFB_CONFIG_INDISPONIVEL"
    assert stub.token_posts == stub.open_posts == 0


@pytest.mark.parametrize("version", [0, -1, 99])
def test_job_version_outside_the_table_makes_zero_requests(tmp_path, version):
    store, stub = FakeSyncStore(), ReceitaStub()
    store.add_config(activeEnvironment="producao", change="AMBIENTE")
    reg = create(store, version=version)
    assert run(make_worker(store, stub, tmp_path).run_once()) == "config_indisponivel"
    assert store.jobs[reg.jobId]["errorCode"] == "RFB_CONFIG_INDISPONIVEL"
    assert stub.token_posts == stub.open_posts == 0


def test_connection_test_without_config_makes_zero_requests(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    teste = store.add_token_test(REF, environment="homologacao")
    store.config_down = True
    assert run(make_worker(store, stub, tmp_path).run_once()) == "config_indisponivel"
    job = store.jobs[teste]
    assert job["errorCode"] == "RFB_CONFIG_INDISPONIVEL" and job["state"] == "FAILED", "teste tem uma tentativa só"
    assert stub.token_posts == 0


def test_config_comes_back_and_the_same_job_proceeds_without_restart(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    reg = create(store)
    store.config_down = True
    assert run(worker.run_once()) == "config_indisponivel"
    store.config_down = False
    store.jobs[reg.jobId]["nextAttemptAt"] = store.now
    assert run(worker.run_once()) == "aberta"
    assert stub.prefixes == ["prr"] and store.requests[reg.requestId]["environment"] == "homologacao"


def test_real_worker_alternates_environments(tmp_path):
    """Dois jobs de QAS mais antigos não seguram o de produção: o claim alterna os ambientes."""
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    create(store, key="qas-1")
    create(store, key="qas-2", root="99900002")
    store.advance(1)
    create(store, environment="producao", key="prod-1", root="99900003")
    assert run(worker.run_once()) == "aberta"
    assert run(worker.run_once()) == "aberta"
    assert stub.prefixes == ["prr", "producao"]
    assert worker.claim_environments == ("homologacao", "producao")


def test_build_worker_wires_the_per_job_resolver_and_never_claims_demo(tmp_path, monkeypatch):
    """Regressão (06F-0): build_worker passava `components.client` (None no real) e o claim sem ambiente pegava demo."""
    from cbs.worker import build_worker

    monkeypatch.setenv("CBS_RAW_DIR", str(tmp_path))
    store, stub = FakeSyncStore(), ReceitaStub()
    components = build_rfb(ENV, reservations=Reservations(), holder="rfb-1", credentials=Vault().ler,
                           transport=stub.api_transport(), object_transport=stub.object_transport(),
                           resolver=stub.resolve, config_source=store)
    worker = build_worker(store, components, "rfb-1")
    assert worker.kinds == REAL_WORKER_KINDS
    demo = run(store.create_sync(SyncCreateIn(environment="demo", credentialRef=REF, baseCnpj="99900009",
                                              feed="DEBITOS", idempotencyKey="demo-1")))
    reg = create(store)
    assert run(worker.run_once()) == "aberta"
    assert run(worker.run_once()) is None
    assert store.requests[reg.requestId]["state"] == "PENDENTE"
    assert store.jobs[demo.jobId]["state"] == "QUEUED" and store.jobs[demo.jobId]["attempts"] == 0
    assert None not in {environment for _kinds, environment in store.claim_environments}
    assert stub.prefixes == ["prr"]


def test_real_worker_refuses_to_serve_demo():
    store = FakeSyncStore()
    components = build_rfb(ENV, reservations=Reservations(), holder="rfb-1", credentials=Vault().ler,
                           config_source=store)
    with pytest.raises(ValueError):
        SyncWorker(store, None, "rfb-1", environment="demo", real=components.real)
    with pytest.raises(ValueError):
        SyncWorker(store, None, "rfb-1")


def test_serve_survives_unexpected_errors_without_logging_their_message(caplog):
    """Exceção inesperada não derruba o loop; só o tipo vai ao log (a mensagem poderia trazer URL ou dado fiscal)."""
    from cbs.worker import serve

    stop = asyncio.Event()

    class Flaky:
        calls = 0

        async def run_once(self):
            self.calls += 1
            if self.calls == 1:
                raise RuntimeError("https://api.receitafederal.gov.br/apuracao-cbs/v2/debitos/99900001")
            if self.calls == 2:
                raise PersistenceError("Persistência indisponível")
            stop.set()

    worker = Flaky()
    caplog.set_level("INFO")
    run(serve(worker, 0.0, stop))
    assert worker.calls == 3
    assert "erro_inesperado" in caplog.text and "RuntimeError" in caplog.text
    assert "receitafederal" not in caplog.text and "99900001" not in caplog.text


# ---- Contrato Python da leitura da configuração (rota da persistência é da 06F-1) ----

def persistence_with(handler):
    import httpx

    from cbs.persistence import Persistence

    return Persistence("http://persistence.test", "token-servico-sintetico", transport=httpx.MockTransport(handler))


def test_persistence_client_reads_current_and_version_snapshots():
    import httpx

    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.headers.get("authorization")))
        return httpx.Response(200, json=snapshot(version=2 if request.url.path.endswith("/2") else 3))

    store = persistence_with(handler)
    assert rfb_config.parse_config(run(store.rfb_config_current())).version == 3
    assert rfb_config.parse_config(run(store.rfb_config_version(2))).version == 2
    assert seen == [("GET", "/internal/v1/rfb-config/current", "Bearer token-servico-sintetico"),
                    ("GET", "/internal/v1/rfb-config/versions/2", "Bearer token-servico-sintetico")]


@pytest.mark.parametrize("status, body", [(503, {"code": "X"}), (200, ["lista"]), (200, None), (404, {})])
def test_persistence_client_unexpected_config_answers_are_persistence_errors(status, body):
    import httpx

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=body)

    store = persistence_with(handler)
    with pytest.raises(PersistenceError):
        run(store.rfb_config_current())
    with pytest.raises(PersistenceError):
        run(store.rfb_config_version(1))


@pytest.mark.parametrize("version", [0, -1, True, "2", 2.0, 2_147_483_648])
def test_persistence_client_refuses_invalid_version_without_http(version):
    calls = []
    store = persistence_with(lambda request: calls.append(request))
    with pytest.raises(ValueError):
        run(store.rfb_config_version(version))
    assert calls == []


# ---- SPEC 06F-2 · caminhos por ambiente, hosts autorizados e credencial por ambiente no worker ----

def test_production_edit_v2_to_v3_applies_only_to_new_production_jobs_while_qas_is_active(tmp_path):
    """Com QAS ativo, o job PRD pendente segue /apuracao-cbs/v2; depois de editar PRD para v3, o antigo segue v2 e o
    novo usa v3. Os dois gravam `producao`."""
    store, stub = FakeSyncStore(), ReceitaStub()
    store.add_config(activeEnvironment="producao", change="AMBIENTE", subjectEnvironment="producao")
    old = create(store, environment="producao", key="prd-v2", version=2)
    store.add_config(activeEnvironment="homologacao", change="AMBIENTE", subjectEnvironment="homologacao")
    edited = run(store.rfb_config_set_paths(3, "producao", "/apuracao-cbs/v3", "/token", rfb_config_admin()))
    assert edited["version"] == 4 and edited["activeEnvironment"] == "homologacao"
    new = create(store, environment="producao", key="prd-v3", version=4, root="99900002")
    worker = make_worker(store, stub, tmp_path)
    assert run(worker.run_once()) == "aberta"
    assert run(worker.run_once()) == "aberta"
    assert stub.paths[:2] == ["/apuracao-cbs/v2/debitos/99900001", "/apuracao-cbs/v3/debitos/99900002"]
    assert store.requests[old.requestId]["environment"] == store.requests[new.requestId]["environment"] == "producao"


def rfb_config_admin():
    from sync_fakes import SYNTHETIC_ADMIN
    return SYNTHETIC_ADMIN


def _to_host_wait(store, worker):
    assert run(worker.run_once()) == "aberta"
    store.advance(30)
    assert run(worker.run_once()) == "consultada"
    store.advance(60)
    assert run(worker.run_once()) == "concluida"
    assert run(worker.run_once()) == "aguarda_host"


def test_authorizing_the_host_wakes_only_the_same_environment_and_host_and_revoking_stops_downloads(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    reg = create(store, version=1)
    _to_host_wait(store, worker)
    other = create(store, environment="producao", key="prd-host", root="99900002")
    store.requests[other.requestId].update(state="CONCLUIDA", downloadHost=OBJECT_HOST)
    store.jobs[other.jobId].update(errorCode="RFB_HOST_DOWNLOAD_NAO_CONFIRMADO",
                                   nextAttemptAt=store.now + __import__("datetime").timedelta(seconds=900))
    waiting_until = store.jobs[reg.jobId]["nextAttemptAt"]
    assert waiting_until > store.now
    version = store.config_versions[-1]["version"]
    with pytest.raises(Exception) as refused:
        run(store.rfb_config_authorize_host(version, "homologacao", "nunca-visto.sintetico.example", rfb_config_admin()))
    assert getattr(refused.value, "code", None) == "HOST_NOT_OBSERVED"
    run(store.rfb_config_authorize_host(version, "homologacao", OBJECT_HOST, rfb_config_admin()))
    assert store.jobs[reg.jobId]["nextAttemptAt"] == store.now, "acordado na mesma escrita"
    assert store.jobs[other.jobId]["nextAttemptAt"] > store.now, "outro ambiente continua esperando"
    # Revogado antes do passo de download: volta a não baixar (lista vigente, zero GET ao objeto).
    run(store.rfb_config_revoke_host(version + 1, "homologacao", OBJECT_HOST, rfb_config_admin()))
    assert run(worker.run_once()) == "aguarda_host"
    assert stub.object_gets == 0


def test_revoked_credential_makes_zero_requests_even_with_a_cached_token(tmp_path):
    """A referência deixou de estar ATIVA no ambiente do job: nenhum HTTP, nem com token em cache."""
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    reg = create(store, version=1)
    assert run(worker.run_once()) == "aberta"
    tokens, requests = stub.token_posts, len(stub.paths)
    store.unusable_credentials.add(("homologacao", REF))
    store.advance(30)
    assert run(worker.run_once()) == "sem_token"
    assert (stub.token_posts, len(stub.paths)) == (tokens, requests), "token em cache não foi usado"
    job = store.jobs[reg.jobId]
    assert job["errorCode"] == "RFB_CREDENCIAL_INDISPONIVEL" and job["state"] == "FAILED"
    assert store.usable_checks[-1] == ("homologacao", REF)


def test_revoked_credential_before_opening_is_a_local_rejection_without_http(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    reg = create(store, version=1)
    store.unusable_credentials.add(("homologacao", REF))
    assert run(make_worker(store, stub, tmp_path).run_once()) == "sem_token"
    assert store.requests[reg.requestId]["state"] == "ERRO"
    assert store.requests[reg.requestId]["errorCode"] == "RFB_CREDENCIAL_INDISPONIVEL"
    assert stub.token_posts == stub.open_posts == 0 and store.reservations == []


def test_production_revoked_with_the_same_reference_active_in_qas_never_asks_for_a_production_token(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    store.unusable_credentials.add(("producao", REF))
    prd = create(store, environment="producao", key="prd-revogada")
    worker = make_worker(store, stub, tmp_path)
    assert run(worker.run_once()) == "sem_token"
    assert stub.token_posts == 0 and stub.prefixes == []
    assert store.requests[prd.requestId]["errorCode"] == "RFB_CREDENCIAL_INDISPONIVEL"
    create(store, key="qas-ativa", root="99900002")
    assert run(worker.run_once()) == "aberta"
    assert stub.prefixes == ["prr"], "a QAS com a mesma referência segue funcionando"


def test_credential_check_down_is_retryable_and_makes_zero_requests(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    reg = create(store, version=1)
    store.credential_check_down = True
    assert run(make_worker(store, stub, tmp_path).run_once()) == "sem_token"
    job = store.jobs[reg.jobId]
    assert job["state"] == "QUEUED" and job["retryable"] is True and job["errorCode"] == "SERVICE_UNAVAILABLE"
    assert store.requests[reg.requestId]["state"] == "SOLICITADA"
    assert stub.token_posts == stub.open_posts == 0


def test_connection_test_with_revoked_credential_or_check_down_makes_zero_requests(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    revoked = store.add_token_test(REF, environment="homologacao")
    store.unusable_credentials.add(("homologacao", REF))
    assert run(worker.run_once()) == "teste_falhou"
    assert store.jobs[revoked]["result"] == {"codigo": "RFB_CREDENCIAL_INDISPONIVEL"}
    store.unusable_credentials.clear()
    down = store.add_token_test(REF, environment="homologacao")
    store.credential_check_down = True
    assert run(worker.run_once()) == "teste_adiado"
    assert store.jobs[down]["errorCode"] == "SERVICE_UNAVAILABLE"
    assert stub.token_posts == 0


def test_persistence_client_06f2_routes_and_codes():
    """Contrato Python das rotas internas da 06F-2: corpo enviado, 422 com código estável e `usable` estrito."""
    import json

    import httpx

    from cbs.persistence import Conflict, Rejected

    seen = []
    answers = {
        "/internal/v1/rfb-config/paths": httpx.Response(422, json={"code": "PATH_INVALID", "correlationId": "c"}),
        "/internal/v1/rfb-config/hosts/authorize": httpx.Response(409, json={"code": "HOST_LIMIT"}),
        "/internal/v1/rfb-config/hosts/revoke": httpx.Response(200, json=snapshot(version=2)),
        "/internal/v1/rfb-credentials/usable": httpx.Response(200, json={"usable": "sim"}),
    }

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, json.loads(request.content) if request.content else
                     dict(request.url.params)))
        return answers[request.url.path]

    store = persistence_with(handler)
    admin = "00000000-0000-4000-8000-00000000ad01"
    with pytest.raises(Rejected) as rejected:
        run(store.rfb_config_set_paths(1, "producao", "/apuracao-cbs/v3", "/token", admin))
    assert rejected.value.code == "PATH_INVALID"
    with pytest.raises(Conflict) as conflict:
        run(store.rfb_config_authorize_host(1, "homologacao", "objetos.sintetico.example", admin))
    assert conflict.value.code == "HOST_LIMIT"
    assert run(store.rfb_config_revoke_host(1, "homologacao", "objetos.sintetico.example", admin))["version"] == 2
    with pytest.raises(PersistenceError):
        run(store.rfb_credential_usable("producao", REF))
    assert seen == [
        ("POST", "/internal/v1/rfb-config/paths", {"expectedVersion": 1, "environment": "producao",
                                                   "actorUserId": admin, "apiPath": "/apuracao-cbs/v3",
                                                   "tokenPath": "/token"}),
        ("POST", "/internal/v1/rfb-config/hosts/authorize", {"expectedVersion": 1, "environment": "homologacao",
                                                             "actorUserId": admin,
                                                             "host": "objetos.sintetico.example"}),
        ("POST", "/internal/v1/rfb-config/hosts/revoke", {"expectedVersion": 1, "environment": "homologacao",
                                                          "actorUserId": admin, "host": "objetos.sintetico.example"}),
        ("GET", "/internal/v1/rfb-credentials/usable", {"environment": "producao", "credentialRef": REF}),
    ]
    calls = []
    offline = persistence_with(lambda request: calls.append(request))
    for call in (lambda: offline.rfb_credential_usable("demo", REF),
                 lambda: offline.rfb_config_set_paths(0, "producao", "/apuracao-cbs/v3", "/token", admin),
                 lambda: offline.rfb_config_history(None, 51), lambda: offline.active_rfb_credential(admin, "demo")):
        with pytest.raises(ValueError):
            run(call())
    assert calls == []
