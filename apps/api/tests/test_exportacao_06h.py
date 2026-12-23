"""SPEC 06H · F1: exportação contínua sem 504 nem bloqueio do event loop. Somente dados sintéticos (cenário 05H fake).

- Uma exportação contínua por vez no processo: a segunda recebe 429 EXPORTACAO_EM_ANDAMENTO antes de ler dados ou
  gravar auditoria; a vaga volta em sucesso e em erro.
- Montagem e escrita das linhas fora da thread do event loop; o arquivo continua inteiro e igual ao da leitura em
  memória.
"""
import asyncio
import csv
import io
import threading
from datetime import UTC, datetime

from test_relatorios_api import ReadOnlyStore
from test_relatorios_fonte_tipada import chamar
from test_relatorios_saldo_liquido import cliente  # noqa: F401 - fixture reutilizada

from cbs import relatorios_api, relatorios_exportacao
from cbs.main import app
from cbs.relatorios import Filtros
from cbs.relatorios_api import FontesRelatorio, get_fontes
from cbs.relatorios_exportacao import exportar, exportar_continuo
from cbs.relatorios_fontes import CacheReceita, FonteReceitaTipada, montar_relatorio

AGORA = datetime(2026, 12, 18, 12, tzinfo=UTC)


def _linhas(conteudo: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(conteudo.decode("utf-8-sig")), delimiter=";"))


class SemLeitura(FontesRelatorio):
    """Fonte tipada que falha se alguém tentar ler: prova que o 429 sai antes de qualquer leitura."""

    def __init__(self):
        self.leitura = "tipado"

    async def percurso(self, *_args, **_kwargs):
        raise AssertionError("exportação recusada leu dados")

    async def relatorio(self, *_args, **_kwargs):
        raise AssertionError("exportação recusada leu dados")


def test_segunda_exportacao_continua_recebe_429_sem_ler_nem_auditar(cliente):  # noqa: F811
    vaga = relatorios_api.VAGA_EXPORTACAO
    assert vaga.tentar(), "vaga livre no início"
    try:
        app.dependency_overrides[get_fontes] = lambda: SemLeitura()
        antes = len(cliente.store.auditoria)
        for formato in ("csv", "xlsx"):
            resposta = chamar(cliente, "tipado", "/exportacao", visao="debitos", formato=formato)
            assert resposta.status_code == 429, resposta.text
            corpo = resposta.json()
            assert corpo["code"] == "EXPORTACAO_EM_ANDAMENTO" and "exportação" in corpo["message"].lower()
            assert corpo["retryable"] is True and resposta.headers["x-correlation-id"]
        assert len(cliente.store.auditoria) == antes, "recusa não grava auditoria de exportação"
    finally:
        vaga.liberar()


def test_vaga_volta_depois_de_sucesso_e_de_erro(cliente):  # noqa: F811
    vaga = relatorios_api.VAGA_EXPORTACAO
    ok = chamar(cliente, "tipado", "/exportacao", visao="conciliacao", formato="csv")
    assert ok.status_code == 200 and not vaga.ocupada
    original = cliente.store.banco.rfb_history_aggregate

    async def agregacao_errada(*args, **kwargs):
        resposta = await original(*args, **kwargs)
        return resposta.model_copy(update={"total": {**resposta.total, "DEBITO_APURADO": "1.00"}}) \
            if args[3] == "DEBITOS" else resposta

    cliente.store.banco.rfb_history_aggregate = agregacao_errada
    falha = chamar(cliente, "tipado", "/exportacao", visao="debitos", formato="csv")
    assert falha.status_code == 503 and not vaga.ocupada
    cliente.store.banco.rfb_history_aggregate = original
    de_novo = chamar(cliente, "tipado", "/exportacao", visao="conciliacao", formato="xlsx")
    assert de_novo.status_code == 200 and not vaga.ocupada


def test_exportacao_em_memoria_nao_disputa_a_vaga(cliente):  # noqa: F811
    """A vaga é só da exportação contínua (sem teto); a leitura em memória já tem o teto de 50 mil documentos."""
    vaga = relatorios_api.VAGA_EXPORTACAO
    assert vaga.tentar()
    try:
        assert chamar(cliente, "eav", "/exportacao", visao="conciliacao", formato="csv").status_code == 200
        ordenada = chamar(cliente, "tipado", "/exportacao", visao="conciliacao", formato="csv", ordenar="delta")
        assert ordenada.status_code == 200
    finally:
        vaga.liberar()


def test_linhas_montadas_e_escritas_fora_da_thread_do_event_loop(monkeypatch):
    store = ReadOnlyStore()
    fonte = FonteReceitaTipada(store, cache=CacheReceita(), limite=2)
    threads: dict[str, set[int]] = {"linha": set(), "escrita": set(), "contexto": set()}
    linha_original = relatorios_exportacao._linha
    escrita_original = relatorios_exportacao.Escritor.linha
    finalizar_original = relatorios_exportacao.Escritor.finalizar

    def linha_espia(*args, **kwargs):
        threads["linha"].add(threading.get_ident())
        return linha_original(*args, **kwargs)

    def escrita_espia(self, *args, **kwargs):
        threads["escrita"].add(threading.get_ident())
        return escrita_original(self, *args, **kwargs)

    def finalizar_espia(self, *args, **kwargs):
        threads["contexto"].add(threading.get_ident())
        return finalizar_original(self, *args, **kwargs)

    monkeypatch.setattr(relatorios_exportacao, "_linha", linha_espia)
    monkeypatch.setattr(relatorios_exportacao.Escritor, "linha", escrita_espia)
    monkeypatch.setattr(relatorios_exportacao.Escritor, "finalizar", finalizar_espia)

    async def rodar():
        laco = threading.get_ident()
        percurso = await fonte.percorrer("00123456", "2026-08", "demo", None, None)
        arquivo, n = await exportar_continuo(percurso, "conciliacao", Filtros(), None, "chave", "asc", "csv", AGORA)
        return laco, arquivo, n

    laco, arquivo, n = asyncio.run(rodar())
    assert n >= 1 and all(threads.values()), threads
    assert laco not in threads["linha"] | threads["escrita"] | threads["contexto"], "trabalho na thread do event loop"
    referencia = asyncio.run(FonteReceitaTipada(store, cache=CacheReceita()).carregar("00123456", "2026-08"))
    rel = montar_relatorio("00123456", "2026-08", referencia, None, None)
    em_memoria, m = exportar(rel, "conciliacao", Filtros(), None, "chave", "asc", "csv", AGORA)
    conteudo = arquivo.read()
    arquivo.close()
    assert m == n and _linhas(conteudo) == _linhas(em_memoria)
