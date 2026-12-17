"""Orçamento de 2 tokens/h esgotado e limite de 4 falhas seguidas no worker (dados sintéticos, sem Receita).

- O horário de liberação (nextEligibleAt do banco) chega ao worker em TokenError.next_eligible_at, sem pedido de token.
- Abertura cuja liberação passa dos 15 min da confirmação: encerrada no 1º claim (RFB_TOKEN_COTA_ENCERRADA, liberaEm).
- Dentro do prazo: o job volta à fila para o horário (adiarAte), sem contar falha nem tentativa, e depois abre.
- Sem horário: igual a antes (fail retentável), agora contando falha seguida; a 4ª encerra.
"""
import asyncio
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sync_fakes import FakeSyncStore
from test_rfb_token import Clock, FakeVault, provider, token_server
from test_sync_worker import FIXTURE

from cbs.jobs import public_error
from cbs.persistence import TokenBudgetExhausted
from cbs.rfb import SIMULATED_BASE_URL, RfbClient, SimulatedTokenProvider, TokenError
from cbs.rfb_simulator import load_simulator
from cbs.sincronizacoes import erro_publico, libera_texto
from cbs.syncs import SyncCreateIn
from cbs.worker import SyncWorker


def run(coroutine):
    return asyncio.run(coroutine)


class ExhaustedReservations:
    """Orçamento esgotado com o horário de liberação informado pelo banco."""

    def __init__(self, release: datetime | None) -> None:
        self.release = release

    async def reserve_rfb_token(self, environment: str, credential_ref: str, holder: str) -> str:
        raise TokenBudgetExhausted(self.release)

    async def resolve_rfb_token(self, *args: object, **kwargs: object) -> None:  # pragma: no cover
        raise AssertionError("nenhuma reserva deveria ser resolvida")


class ScriptedTokens:
    """Falha com os erros da lista e depois entrega o token simulado; conta as chamadas."""

    def __init__(self, *errors: TokenError) -> None:
        self.errors = list(errors)
        self.calls = 0

    async def token(self, credential_ref: str | None = None) -> str:
        self.calls += 1
        if self.errors:
            raise self.errors.pop(0)
        return SimulatedTokenProvider.BEARER


def budget(release: datetime | None) -> TokenError:
    return TokenError("RFB_TOKEN_COTA_ESGOTADA", True, next_eligible_at=release)


def setup(tokens: ScriptedTokens):
    store, sim = FakeSyncStore(), load_simulator(FIXTURE, seed="semente-sintetica")
    reg = run(store.create_sync(SyncCreateIn(environment="demo", credentialRef="cred-sintetica-01",
                                             baseCnpj="99900001", feed="DEBITOS", idempotencyKey="chave-cota")))
    worker = SyncWorker(store, RfbClient(SIMULATED_BASE_URL, sim.transport(), tokens), "w1", jitter=lambda: 0.0)
    return store, sim, reg, worker


def test_budget_exhausted_carries_release_without_token_post():
    posts: list[httpx.Request] = []
    release = datetime(2026, 12, 4, 14, 0, tzinfo=UTC)
    tokens = provider(FakeVault(), token_server(posts), ExhaustedReservations(release), Clock())
    with pytest.raises(TokenError) as refused:
        run(tokens.token())
    assert refused.value.code == "RFB_TOKEN_COTA_ESGOTADA" and refused.value.retryable is True
    assert refused.value.next_eligible_at == release
    assert posts == []


def test_release_after_confirmation_window_closes_on_first_claim_without_request():
    tokens = ScriptedTokens()
    store, sim, reg, worker = setup(tokens)
    tokens.errors = [budget(store.now + timedelta(minutes=40))]
    assert run(worker.run_once()) == "sem_token"
    request, job = store.requests[reg.requestId], store.jobs[reg.jobId]
    assert (request["state"], request["errorCode"]) == ("ERRO", "RFB_TOKEN_COTA_ENCERRADA")
    assert request["nextAttemptAt"] == store.now + timedelta(minutes=40)
    assert job["state"] == "FAILED" and job["errorCode"] == "RFB_TOKEN_COTA_ENCERRADA"
    assert store.reservations == [] and sim.post_count == 0 and tokens.calls == 1
    assert store.view(reg.jobId).nextAttemptAt == request["nextAttemptAt"]
    # Nada mais é reclamado.
    store.advance(3600)
    assert run(worker.run_once()) is None


def test_release_within_window_waits_without_counting_then_opens():
    tokens = ScriptedTokens()
    store, sim, reg, worker = setup(tokens)
    release = store.now + timedelta(minutes=5)
    tokens.errors = [budget(release)]
    assert run(worker.run_once()) == "sem_token"
    job = store.jobs[reg.jobId]
    assert job["state"] == "QUEUED" and job["nextAttemptAt"] == release
    assert job["attempts"] == 0 and (job["checkpoint"] or {}).get("falhas", 0) == 0
    assert store.fails[-1]["adiar_ate"] == release
    assert store.requests[reg.requestId]["state"] == "SOLICITADA"
    store.advance(60)
    assert run(worker.run_once()) is None, "antes da liberação nada é reclamado"
    store.advance(240)
    assert run(worker.run_once()) == "aberta"
    assert store.requests[reg.requestId]["state"] == "PENDENTE" and sim.post_count == 1


def test_budget_without_release_counts_and_fourth_failure_closes():
    tokens = ScriptedTokens(*[budget(None) for _ in range(4)])
    store, sim, reg, worker = setup(tokens)
    for attempt in range(1, 5):
        store.jobs[reg.jobId]["nextAttemptAt"] = store.now
        assert run(worker.run_once()) == "sem_token"
        if attempt < 4:
            assert store.jobs[reg.jobId]["state"] == "QUEUED"
    request, job = store.requests[reg.requestId], store.jobs[reg.jobId]
    assert job["state"] == "FAILED" and job["errorCode"] == "RFB_TOKEN_COTA_ESGOTADA"
    assert (request["state"], request["errorCode"]) == ("ERRO", "RFB_TENTATIVAS_ESGOTADAS")
    assert sim.post_count == 0
    store.advance(3600)
    assert run(worker.run_once()) is None, "nada continua depois da 4ª falha"


def test_public_messages():
    assert public_error("RFB_TENTATIVAS_ESGOTADAS", None).message == (
        "A consulta foi encerrada após 4 falhas seguidas. Nada mais será tentado automaticamente. Confira a auditoria "
        "antes de pedir de novo.")
    assert "será retomada" not in public_error("RFB_TOKEN_COTA_ESGOTADA", None).message
    assert public_error("RFB_TOKEN_COTA_ESGOTADA", None).message.endswith("Aguarde a liberação.")
    # 17:05 UTC = 14:05 em Brasília.
    release = datetime(2026, 12, 4, 17, 5, tzinfo=UTC)
    assert libera_texto(release) == " Peça novamente após 04/12 às 14:05 (horário de Brasília)."
    erro = erro_publico("RFB_TOKEN_COTA_ENCERRADA", "FAILED", "RFB_TOKEN_COTA_ENCERRADA", "corr-1", release)
    assert erro is not None and erro.message == (
        "O limite de 2 tokens por hora da Receita foi atingido e a consulta foi encerrada sem ser enviada. "
        "Peça novamente após 04/12 às 14:05 (horário de Brasília).")
    sem_horario = erro_publico("RFB_TOKEN_COTA_ENCERRADA", "FAILED", None, "corr-1", None)
    assert sem_horario is not None and "Peça novamente" not in sem_horario.message
    # O sufixo só vale para esse código.
    outro = erro_publico("CONFIRMACAO_EXPIRADA", "FAILED", None, "corr-1", release)
    assert outro is not None and "Peça novamente" not in outro.message
