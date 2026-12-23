"""SPEC 06D · rfb-worker em modo real contra o stub sintético da Receita (harness/rfb_stub_worker.py).

Sem rede: transporte em memória, cofre falso em memória, persistência falsa (FakeSyncStore). Cobre: teste de conexão,
token reutilizado pela consulta, recusa de token sem prender cota, confirmação vencida sem HTTP, timeout no POST com
um único POST, host de download fora da lista sem GET ao objeto e retomada pelo mesmo tíquete após reinício.
SPEC 06F: ambiente, caminhos e hosts de download vêm da configuração no banco (fake), resolvidos por job.
"""
import asyncio
import hashlib
import importlib.util
import json
import logging
import re
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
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

    async def resolve_rfb_token(self, reservation_id, outcome, holder, **http):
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
    # SPEC 06G: houve pedido de token nesta execução, então o OK leva o status.
    assert store.jobs[teste]["result"] == {"codigo": "OK", "httpStatus": 200}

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


@pytest.mark.parametrize("feed", ["PAGAMENTOS", "RECOLHIMENTOS"])
def test_06i_financial_feeds_use_their_own_path_and_land_in_homologacao(tmp_path, caplog, feed):
    """SPEC 06I: ciclo real contra o stub (caminho próprio do feed, lote em QAS, nada sensível em log)."""
    caplog.set_level(logging.INFO)
    store, stub = FakeSyncStore(), ReceitaStub()
    reg, outcome = download_with(store, stub, tmp_path, feed=feed)
    assert outcome == "baixada"
    assert stub.paths[0] == f"/prr-apuracao-cbs/v2/{feed.lower()}/99900001"
    assert set(stub.prefixes) == {"prr"} and stub.open_posts == 1
    [batch] = store.batches.values()
    assert batch.environment == "homologacao" and batch.origin == f"RFB_{feed}" and batch.items
    ticket = store.requests[reg.requestId]["ticket"]
    for text in ("99900001", ticket, "99900002000100", "99900003000100", "SIMULADA-NFE-", SECRET, CLIENT_ID,
                 "assinatura="):
        assert text not in caplog.text, "identificador em log"


def test_real_worker_never_claims_demo_jobs(tmp_path):
    """Regressão H3: claim sem ambiente na persistência = qualquer ambiente; o worker real pede só QAS e PRD."""
    store, stub = FakeSyncStore(), ReceitaStub()
    demo = create(store, key="demo-1", environment="demo")
    assert run(make_worker(store, stub, tmp_path).run_once()) is None
    assert store.jobs[demo.jobId]["state"] == "QUEUED" and store.jobs[demo.jobId]["attempts"] == 0
    assert [environment for _kinds, environment in store.claim_environments] == ["homologacao", "producao"]
    assert stub.token_posts == 0 and stub.prefixes == []


class CnpjNiStub(ReceitaStub):
    """QAS observada (ADR 013): o arquivo traz `ni` com o CNPJ de 14 dígitos em vez da raiz de 8."""

    def __init__(self, ni: str):
        super().__init__()
        self.ni = ni
        self.served: list[bytes] = []

    async def _object(self, request):
        response = await super()._object(request)
        if response.status_code != 200:
            return response
        body = response.content.replace(b'"ni": "99900001"', f'"ni": "{self.ni}"'.encode(), 1)
        assert body != response.content
        self.served.append(body)
        return httpx.Response(200, content=body)


def download_with(store, stub, tmp_path, feed="DEBITOS"):
    reg = create(store, feed=feed)
    authorize_host(store)
    worker = make_worker(store, stub, tmp_path)
    assert run(worker.run_once()) == "aberta"
    store.advance(30)
    assert run(worker.run_once()) == "consultada"
    store.advance(60)
    assert run(worker.run_once()) == "concluida"
    return reg, run(worker.run_once())


def test_ni_with_14_digits_of_the_root_is_ingested_and_raw_is_untouched(tmp_path):
    store, stub = FakeSyncStore(), CnpjNiStub("99900001000191")
    _, outcome = download_with(store, stub, tmp_path)
    assert outcome == "baixada"
    [batch] = store.batches.values()
    [served] = stub.served
    assert batch.sha256 == hashlib.sha256(served).hexdigest(), "hash do bruto recebido, não do normalizado"
    stored = list(Path(tmp_path).rglob(f"*{batch.sha256}*"))
    assert stored and all(path.read_bytes() == served for path in stored if path.is_file())


@pytest.mark.parametrize("feed", ["DEBITOS", "PAGAMENTOS", "RECOLHIMENTOS"])
def test_ni_with_14_digits_of_another_root_is_rejected_as_scope_divergence(tmp_path, feed):
    store, stub = FakeSyncStore(), CnpjNiStub("99900002000191")
    reg, outcome = download_with(store, stub, tmp_path, feed=feed)
    assert outcome == "arquivo_rejeitado"
    request = store.requests[reg.requestId]
    assert store.jobs[reg.jobId]["errorCode"] == "ARQUIVO_ESCOPO_DIVERGENTE"
    assert request["rejectionPath"] == "/ni"
    assert request["rejectedSha256"] == hashlib.sha256(stub.served[0]).hexdigest()
    assert not store.batches


class ApuracaoStub(ReceitaStub):
    """Mesmo arquivo do stub com a `apuracao` alterada (variações do contrato que o QAS pode devolver)."""

    def __init__(self, change):
        super().__init__()
        self.change = change

    async def _object(self, request):
        document = json.loads((await super()._object(request)).content, parse_float=str)
        self.change(document)
        # Decimais de volta ao literal exato (parse_float=str guarda o texto).
        text = re.sub(r'"(\d+\.\d{2})"', r"\1", json.dumps(document, ensure_ascii=False))
        return httpx.Response(200, content=text.encode())


def _due(index, value):
    def change(document):
        document["apuracao"][0]["pagamentos"][index]["composicao"][0]["vencimento"] = value
    return change


def _type_2(document):
    document["apuracao"][0]["pagamentos"][0]["tipo"] = 2


@pytest.mark.parametrize("feed, change", [
    ("PAGAMENTOS", _due(0, "2026-11-20")),            # RAD só com data (decisão 3 da 06I: recusa mantida)
    ("PAGAMENTOS", _due(1, "2026-11-20T00:00:00Z")),  # PCONT com data e hora
    ("RECOLHIMENTOS", _type_2),
], ids=["rad-date", "pcont-date-time", "recolhimento-tipo-2"])
def test_06i_contract_variants_are_quarantined_in_the_real_flow(tmp_path, feed, change):
    store = FakeSyncStore()
    reg, outcome = download_with(store, ApuracaoStub(change), tmp_path, feed=feed)
    assert outcome == "arquivo_rejeitado" and not store.batches
    assert store.jobs[reg.jobId]["errorCode"] == "ARQUIVO_SCHEMA_INCOMPATIVEL"
    assert store.requests[reg.requestId]["rejectedSha256"], "o bruto recusado fica guardado"


@pytest.mark.parametrize("feed", ["PAGAMENTOS", "RECOLHIMENTOS"])
def test_06i_empty_file_is_a_batch_without_items(tmp_path, feed):
    store = FakeSyncStore()
    _, outcome = download_with(store, ApuracaoStub(lambda document: document.update(apuracao=[])), tmp_path, feed=feed)
    assert outcome == "baixada"
    [batch] = store.batches.values()
    assert batch.environment == "homologacao" and list(batch.items) == []
