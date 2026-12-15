"""SPEC 06D · rfb-worker em modo real contra o stub sintético da Receita (harness/rfb_stub_worker.py).

Sem rede: transporte em memória, cofre falso em memória, persistência falsa (FakeSyncStore). Cobre: teste de conexão,
token reutilizado pela consulta, recusa de token sem prender cota, confirmação vencida sem HTTP, timeout no POST com
um único POST, host de download fora da lista sem GET ao objeto e retomada pelo mesmo tíquete após reinício.
SPEC 06F: ambiente, caminhos e hosts de download vêm da configuração no banco (fake), resolvidos por job.
"""
import asyncio
import importlib.util
import logging
from datetime import timedelta
from pathlib import Path

from sync_fakes import FakeSyncStore

from cbs.cofre import SegredoAusente
from cbs.rawstore import RawStore
from cbs.rfb import build_rfb
from cbs.rfb_feeds import FeedCatalog, default_schema_dir
from cbs.syncs import SyncCreateIn
from cbs.worker import REAL_WORKER_KINDS, SyncWorker

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("rfb_stub_worker", ROOT / "harness" / "rfb_stub_worker.py")
stub_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stub_module)
ReceitaStub, OBJECT_HOST = stub_module.ReceitaStub, stub_module.OBJECT_HOST

CLIENT_ID = "cliente-sintetico-06d"
SECRET = "segredo-sintetico-canario-06d"
REF = stub_module.credential_ref(CLIENT_ID)
REJECTED_ID = "recusar-cliente-sintetico"
REJECTED_REF = stub_module.credential_ref(REJECTED_ID)
# SPEC 06F: o seed da configuração deixa a Produção Restrita (homologacao) ativa e nenhum host autorizado.
AMBIENTE = "homologacao"
ENV = {
    "CBS_RFB_MODE": "real", "CBS_RFB_REAL_ENABLED": "true", "CBS_RFB_TOKEN_AUTH": "basic",
    "CBS_RFB_DOWNLOAD_MAX_BYTES": str(20 * 1024 * 1024),
}


class Vault:
    def __init__(self):
        self.pairs = {REF: (CLIENT_ID, SECRET), REJECTED_REF: (REJECTED_ID, SECRET)}
        self.reads = 0

    async def ler(self, ref):
        self.reads += 1
        if ref not in self.pairs:
            raise SegredoAusente()
        return self.pairs[ref]


class Reservations:
    def __init__(self):
        self.count = 0

    async def reserve_rfb_token(self, environment, credential_ref, holder):
        self.count += 1
        return f"00000000-0000-4000-8000-{self.count:012d}"

    async def resolve_rfb_token(self, reservation_id, outcome, holder):
        return None


def run(coroutine):
    return asyncio.run(coroutine)


def make_worker(store, stub, tmp_path, vault=None):
    components = build_rfb(ENV, reservations=Reservations(), holder="rfb-1",
                           credentials=(vault or Vault()).ler, transport=stub.api_transport(),
                           object_transport=stub.object_transport(), resolver=stub.resolve, config_source=store)
    return SyncWorker(store, components.client, "rfb-1", jitter=lambda: 0.0, downloader=components.downloader,
                      catalog=FeedCatalog.load(default_schema_dir()), raw_store=RawStore(tmp_path),
                      environment=components.environment, kinds=REAL_WORKER_KINDS, real=components.real)


def authorize_host(store, environment=AMBIENTE, host=OBJECT_HOST):
    """SPEC 06F: host autorizado por um ADMIN vira versão nova da configuração (não mais variável de ambiente)."""
    hosts = [*store.config_versions[-1][f"{environment}DownloadHosts"], host]
    store.add_config(**{f"{environment}DownloadHosts": hosts}, change="HOST_AUTORIZADO",
                     subjectEnvironment=environment, subjectHost=host)


def create(store, root="99900001", feed="DEBITOS", ref=REF, key="chave-06d", environment=AMBIENTE):
    return run(store.create_sync(SyncCreateIn(environment=environment, credentialRef=ref, baseCnpj=root, feed=feed,
                                              idempotencyKey=key)))


def test_token_test_ok_then_query_reuses_token_and_reaches_promotion_only_after_host_is_allowed(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    teste = store.add_token_test(REF, environment=AMBIENTE)
    assert run(worker.run_once()) == "teste_ok"
    assert store.jobs[teste]["result"] == {"codigo": "OK"}

    reg = create(store)
    assert run(worker.run_once()) == "aberta"
    assert stub.token_posts == 1, "a consulta reusa o token do teste de conexão"
    ticket = store.requests[reg.requestId]["ticket"]
    store.advance(30)
    assert run(worker.run_once()) == "consultada"
    store.advance(60)
    assert run(worker.run_once()) == "concluida"

    assert run(worker.run_once()) == "aguarda_host"
    request, job = store.requests[reg.requestId], store.jobs[reg.jobId]
    assert request["downloadHost"] == OBJECT_HOST
    assert job["errorCode"] == "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO" and job["state"] == "QUEUED"
    assert job["nextAttemptAt"] - store.now == timedelta(seconds=900)
    assert stub.link_gets == 1 and stub.object_gets == 0

    store.advance(900)
    assert run(worker.run_once()) == "aguarda_host"
    assert stub.link_gets == 1, "host conhecido e fora da lista: nenhuma nova chamada à Receita"

    # Host autorizado na configuração e reinício: pede link novo, baixa, promove em homologacao (QAS).
    authorize_host(store)
    restarted = make_worker(store, ReceitaStub(), tmp_path)
    store.advance(900)
    assert run(restarted.run_once()) == "baixada"
    [batch] = store.batches.values()
    assert batch.environment == "homologacao" and batch.origin == "RFB_DEBITOS"
    assert set(stub.prefixes) == {"prr"}, "Produção Restrita usa só o prefixo prr-"
    assert store.requests[reg.requestId]["ticket"] == ticket
    for text in (SECRET, CLIENT_ID, "assinatura=stub", "stub-token-"):
        assert text not in caplog.text


def test_restart_resumes_by_the_same_ticket_without_new_post(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    reg = create(store)
    assert run(make_worker(store, stub, tmp_path).run_once()) == "aberta"
    ticket = store.requests[reg.requestId]["ticket"]
    other = ReceitaStub()
    store.advance(30)
    restarted = make_worker(store, other, tmp_path)
    assert run(restarted.run_once()) == "consultada"
    store.advance(60)
    assert run(restarted.run_once()) == "concluida"
    assert other.open_posts == 0 and stub.open_posts == 1
    assert store.requests[reg.requestId]["ticket"] == ticket


def test_token_401_rejects_locally_without_holding_quota_and_test_shows_status(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    teste = store.add_token_test(REJECTED_REF, environment=AMBIENTE)
    assert run(worker.run_once()) == "teste_falhou"
    assert store.jobs[teste]["result"] == {"codigo": "RFB_TOKEN_RECUSADO", "httpStatus": 401,
                                           "erroOauth": "invalid_client"}
    store.advance(3601)
    reg = create(store, ref=REJECTED_REF)
    assert run(worker.run_once()) == "sem_token"
    request = store.requests[reg.requestId]
    assert request["state"] == "ERRO" and request["errorCode"] == "RFB_TOKEN_RECUSADO"
    assert store.reservations == [] and stub.open_posts == 0
    create(store, ref=REJECTED_REF, key="outra-1")
    create(store, ref=REJECTED_REF, key="outra-2")


def test_expired_confirmation_makes_zero_requests(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    reg = create(store)
    teste = store.add_token_test(REF, environment=AMBIENTE)
    store.advance(15 * 60 + 1)
    assert run(worker.run_once()) in ("confirmacao_expirada", "teste_expirado")
    assert run(worker.run_once()) in ("confirmacao_expirada", "teste_expirado")
    assert store.requests[reg.requestId]["errorCode"] == "CONFIRMACAO_EXPIRADA"
    assert store.jobs[teste]["result"] == {"codigo": "CONFIRMACAO_EXPIRADA"}
    assert stub.token_posts == stub.open_posts == 0


def test_timeout_on_open_is_uncertain_with_a_single_post(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    reg = create(store, root="99900077")
    assert run(worker.run_once()) == "abertura_incerta"
    store.advance(3600)
    assert run(worker.run_once()) is None
    assert stub.open_posts == 1
    assert store.requests[reg.requestId]["state"] == "ABERTURA_INCERTA"


def test_missing_secret_rejects_locally(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    vault = Vault()
    vault.pairs.clear()
    worker = make_worker(store, stub, tmp_path, vault=vault)
    reg = create(store)
    assert run(worker.run_once()) == "sem_token"
    assert store.requests[reg.requestId]["errorCode"] == "RFB_CREDENCIAL_INDISPONIVEL"
    assert stub.token_posts == 0


def test_demo_worker_never_claims_real_jobs(tmp_path):
    store, stub = FakeSyncStore(), ReceitaStub()
    create(store)
    create(store, key="prod-1", environment="producao")
    simulated = build_rfb({"CBS_RFB_MODE": "simulado", "CBS_RFB_SIM_SEED": "semente-sintetica"})
    demo = SyncWorker(store, simulated.client, "w-demo", environment=simulated.environment)
    assert run(demo.run_once()) is None
    assert {environment for _kinds, environment in store.claim_environments} == {"demo"}
    assert stub.token_posts == 0


def test_one_worker_serves_both_real_environments_each_with_its_own_path(tmp_path):
    """SPEC 06F: o mesmo processo atende QAS e PRD; o caminho e o ambiente gravado são os do job."""
    store, stub = FakeSyncStore(), ReceitaStub()
    worker = make_worker(store, stub, tmp_path)
    qas = create(store, key="qas-1")
    prod = create(store, key="prod-1", environment="producao")
    assert run(worker.run_once()) == "aberta"
    assert run(worker.run_once()) == "aberta"
    assert stub.prefixes == ["prr", "producao"]
    assert [path.rsplit("/", 2)[0] for path in stub.paths] == ["/prr-apuracao-cbs/v2", "/apuracao-cbs/v2"]
    assert store.requests[qas.requestId]["environment"] == "homologacao"
    assert store.requests[prod.requestId]["environment"] == "producao"


def test_real_worker_never_claims_demo_jobs(tmp_path):
    """Regressão H3: claim sem ambiente na persistência = qualquer ambiente; o worker real pede só QAS e PRD."""
    store, stub = FakeSyncStore(), ReceitaStub()
    demo = create(store, key="demo-1", environment="demo")
    assert run(make_worker(store, stub, tmp_path).run_once()) is None
    assert store.jobs[demo.jobId]["state"] == "QUEUED" and store.jobs[demo.jobId]["attempts"] == 0
    assert [environment for _kinds, environment in store.claim_environments] == ["homologacao", "producao"]
    assert stub.token_posts == 0 and stub.prefixes == []
