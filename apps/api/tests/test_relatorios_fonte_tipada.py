"""SPEC 04E · S3: leitura tipada dos relatórios (`CBS_RELATORIOS_LEITURA = eav | tipado | paridade`).

A persistência é um fake em memória: o cenário da 05H passa pelo parser e vira, ao mesmo tempo, fatos EAV (snapshot)
e o histórico tipado que o próprio parser emite (`historico`), duas codificações independentes do mesmo arquivo.
A vigência real (02F/02H) contra o PostgreSQL está em `apps/persistence/test/rfbAggregate.db.test.mjs`. Somente dados
sintéticos; nada de rede ou Receita.
"""
import asyncio
import json
import logging
import os
import subprocess
import sys
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError
from relatorios_cenario import BancoFake
from test_auth_companies import Client, register
from test_relatorios_api import FIXTURES, ReadOnlyStore

from cbs import auth
from cbs.main import app
from cbs.persistence import Persistence, get_persistence
from cbs.relatorios import resumo
from cbs.relatorios_api import FontesRelatorio, get_fontes
from cbs.relatorios_fontes import (
    MOTOR_VERSAO,
    CacheReceita,
    FonteIndisponivel,
    FonteReceitaBanco,
    FonteReceitaTipada,
    HistoricoPendente,
    chave_cache,
    comparar_receita,
    modo_leitura,
    montar_relatorio,
)
from cbs.rfb_historico_leitura import Agregacao, PaginaTipada
from cbs.rfb_snapshot import Cabeca, SnapshotPagina

API = Path(__file__).resolve().parents[1]
BASE = "/api/v1/relatorios"
VISOES = ("creditos", "debitos", "saldo", "conciliacao")
ESCOPOS = (("00123456", "2026-08"), ("00123456", "2026-09"), ("00999999", "2026-08"))


def sincrono(coro):
    return asyncio.run(coro)


@pytest.fixture
def cliente(monkeypatch):
    async def no_network(*_args, **_kwargs):
        raise AssertionError("transporte de rede chamado em relatório local")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    store = ReadOnlyStore()
    estado = {"leitura": "eav"}
    app.dependency_overrides[get_persistence] = lambda: store
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(store, FIXTURES, cache=CacheReceita(),
                                                                    leitura=estado["leitura"])
    auth.limiter.failures.clear()
    http = Client()
    assert register(http).status_code == 201
    http.store, http.estado = store, estado
    yield http
    app.dependency_overrides.clear()


def chamar(http, leitura, path, base="00123456", pa="2026-08", **params):
    http.estado["leitura"] = leitura
    query = {"environment": "demo", "baseCnpj": base, "pa": pa, **params}
    return http.call("GET", f"{BASE}{path}", params=query)


# ---- paridade no cenário golden da 05H (todas as visões, lista inteira e detalhe) ----

def test_tipado_igual_ao_eav_no_cenario_05h_em_resumo_lista_e_detalhe(cliente):
    for base, pa in ESCOPOS:
        for visao in VISOES:
            eav = chamar(cliente, "eav", "/resumo", base, pa, visao=visao)
            tipado = chamar(cliente, "tipado", "/resumo", base, pa, visao=visao)
            assert eav.status_code == tipado.status_code == 200, tipado.text
            assert tipado.json() == eav.json(), (base, pa, visao)
            lista_eav = chamar(cliente, "eav", "/documentos", base, pa, visao=visao, tamanho=100).json()
            lista_tipada = chamar(cliente, "tipado", "/documentos", base, pa, visao=visao, tamanho=100).json()
            assert lista_tipada == lista_eav, (base, pa, visao)
        for item in lista_eav["itens"]:
            detalhe_eav = chamar(cliente, "eav", f"/documentos/{item['docId']}", base, pa).json()
            detalhe_tipado = chamar(cliente, "tipado", f"/documentos/{item['docId']}", base, pa).json()
            assert detalhe_tipado == detalhe_eav, (base, pa, item["docId"])
    # O tipado leu pela agregação e pela lista, nunca pelo snapshot EAV.
    cliente.store.banco.chamadas.clear()
    chamar(cliente, "tipado", "/resumo", visao="debitos")
    assert "snapshot" not in cliente.store.banco.chamadas
    assert {"aggregate", "rows"} <= set(cliente.store.banco.chamadas)


def test_totais_do_golden_preservados_na_leitura_tipada(cliente):
    valores = {i["id"]: i["valor"] for i in chamar(cliente, "tipado", "/resumo", visao="creditos").json()["indicadores"]}
    assert (valores["credito_apurado"], valores["credito_apropriado"], valores["credito_saldo"]) == (
        "505.00", "150.00", "130.00")
    valores = {i["id"]: i["valor"] for i in chamar(cliente, "tipado", "/resumo", visao="debitos").json()["indicadores"]}
    assert (valores["debito_apurado"], valores["debito_saldo"]) == ("633.00", "573.00")


def test_paridade_devolve_o_eav_e_registra_igual(cliente, caplog):
    caplog.set_level(logging.INFO, logger="cbs.relatorios")
    eav = chamar(cliente, "eav", "/resumo", visao="debitos").json()
    paridade = chamar(cliente, "paridade", "/resumo", visao="debitos")
    assert paridade.status_code == 200 and paridade.json() == eav
    assert "relatorio_paridade resultado=IGUAL divergencias=0" in caplog.text


def test_paridade_divergente_registra_contagem_e_ids_sem_valor_cnpj_ou_chave(cliente, caplog):
    caplog.set_level(logging.INFO, logger="cbs.relatorios")
    registro = cliente.store.banco.historico[("00123456", "DEBITOS")][0]
    chave = registro["chave"]
    registro["valores"] = {**registro["valores"], "apurado": Decimal("71234.56")}
    eav = chamar(cliente, "eav", "/resumo", visao="debitos").json()
    resposta = chamar(cliente, "paridade", "/resumo", visao="debitos")
    assert resposta.status_code == 200 and resposta.json() == eav, "paridade sempre devolve o EAV"
    linhas = [r.getMessage() for r in caplog.records if "relatorio_paridade" in r.getMessage()]
    assert linhas and "resultado=DIVERGENTE" in linhas[-1] and "DEBITOS:VALOR:1" in linhas[-1]
    assert "docIds=" in linhas[-1] and "loteIds=" in linhas[-1]
    for proibido in (chave, "00123456", "71234", "1234.56", chave[6:20]):
        assert proibido not in caplog.text
    # Em `tipado`, o mesmo dado muda o total (prova de que a tela passaria a ler o histórico).
    tipado = {i["id"]: i["valor"] for i in chamar(cliente, "tipado", "/resumo", visao="debitos").json()["indicadores"]}
    assert tipado["debito_apurado"] != {i["id"]: i["valor"] for i in eav["indicadores"]}["debito_apurado"]


def test_historico_pendente_tipado_503_sem_fallback_e_paridade_200_com_registro(cliente, caplog):
    caplog.set_level(logging.INFO, logger="cbs.relatorios")
    cliente.store.banco.sem_historico.add(("00123456", "CREDITOS"))
    tipado = chamar(cliente, "tipado", "/resumo", visao="debitos")
    assert tipado.status_code == 503
    assert tipado.json()["code"] == "HISTORICO_PENDENTE" and set(tipado.json()) == {
        "code", "message", "correlationId", "retryable"}
    assert chamar(cliente, "tipado", "/documentos", visao="creditos").status_code == 503
    assert chamar(cliente, "tipado", "/exportacao", visao="creditos", formato="csv").json()["code"] == (
        "HISTORICO_PENDENTE")
    paridade = chamar(cliente, "paridade", "/resumo", visao="debitos")
    assert paridade.status_code == 200
    assert "detalhe=*:HISTORICO_PENDENTE:1" in caplog.text
    assert "relatorio_fonte resultado=HISTORICO_PENDENTE" in caplog.text


# ---- 02F e 02H na forma dos dados: versão vigente e documento em conflito ----

PA = "2026-06"
CORTE = datetime(2026, 12, 17, 12, 0, 0, 123456, tzinfo=UTC)
CAPT = datetime(2026, 9, 5, 12, tzinfo=UTC)
LOTE = "00000000-0000-4000-8000-00000000e001"
LOTE_VELHO = "00000000-0000-4000-8000-00000000e002"
ATUAL = datetime(2026, 8, 20, 10, tzinfo=UTC)
DEBITOS = (("apurado", "DEBITO_APURADO"), ("saldoDevedor", "DEBITO_SALDO"), ("extinto", "DEBITO_EXTINTO"),
           ("excedente", "DEBITO_EXCEDENTE"), ("inexigivel", "DEBITO_INEXIGIVEL"), ("suspenso", "DEBITO_SUSPENSO"),
           ("pgtoAntecipado", "DEBITO_PGTO_ANTECIPADO"))


def head() -> dict:
    return {"loteId": LOTE, "sha256": "a" * 64, "versao": 2, "schemaVersion": "rfb-1.0.0.29bcfeed8a68",
            "capturedAt": CAPT, "generatedAt": CAPT, "procedencia": "RECEITA_FEDERAL", "temFatosNoPa": True,
            "cobertura": {"seq": 2, "state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "validFrom": CAPT}}


def vigente(n: int, chave: str, valores: dict, conflito: bool = False, lote: str = LOTE) -> dict:
    return {"n": n, "chave": chave, "valores": {coluna: valores.get(coluna) for coluna, _ in DEBITOS},
            "conflito": conflito, "lote": lote}


class Cenario0204:
    """K1: versão de 2026-08-20 (100,00) vence a de 2026-08-13 (80,00), que chegou depois (02F). K2: empate divergente
    na mesma atualizacao (02H). K3: extinto omitido (0,00 OMITIDO_ZERO)."""

    def __init__(self, divergir: bool = False, soma_errada: bool = False):
        self.registros = [
            vigente(1, "SINT-04E-K1", {"apurado": "100.00", "saldoDevedor": "100.00"}),
            vigente(2, "SINT-04E-K2", {"apurado": "90.00", "saldoDevedor": "90.00"}, conflito=True),
            vigente(3, "SINT-04E-K3", {"apurado": "7.00", "saldoDevedor": "7.00", "extinto": "1.00"}),
        ]
        self.divergir, self.soma_errada = divergir, soma_errada

    async def rfb_snapshot_head(self, environment, base_cnpj, pa, cutoff=None):
        return Cabeca.model_validate({"corteConhecimento": CORTE, "feeds": {"DEBITOS": head()}})

    async def rfb_snapshot(self, environment, base_cnpj, pa, feed, after=None, limit=1000, cutoff=None):
        fatos = []
        for r in self.registros:
            for coluna, metrica in DEBITOS:
                valor = r["valores"][coluna]
                fatos.append({
                    "id": f"00000000-0000-4000-8000-{r['n'] * 100 + len(fatos):012d}", "feed": "DEBITOS", "pa": PA,
                    "metric": metrica, "amount": valor or "0.00",
                    "valueSource": "OMITIDO_ZERO" if valor is None else "INFORMADO",
                    "itemKey": f"of1:0:55:{r['chave']}", "origem": 0, "documento": 55, "documentKey": r["chave"],
                    "ordinal": len(fatos) + 1, "sourcePointer": f"/apuracao/0/debitos/{r['n'] - 1}/cbs/{coluna}",
                    "versionSeq": 1, "originAt": ATUAL, "originSource": "ATUALIZADO_EM", "knownAt": CAPT,
                    "emissao": "2026-06-03T01:53:58-03:00", "registro": "2026-08-13T21:19:16Z", "loteId": r["lote"],
                    "loteSha256": "b" * 64, "loteVersao": 2, "schemaVersion": "rfb-1.0.0.29bcfeed8a68",
                    "loteCapturedAt": CAPT, "loteGeneratedAt": CAPT, "procedencia": "RECEITA_FEDERAL",
                    "conflitoVersao": r["conflito"] and metrica == "DEBITO_APURADO",
                })
        return SnapshotPagina.model_validate({"facts": fatos, "nextAfter": None})

    def _linhas(self) -> list[dict]:
        linhas = []
        for r in self.registros:
            valores = dict(r["valores"])
            if self.divergir and r["chave"] == "SINT-04E-K1":
                valores["apurado"] = "80.00"  # versão antiga: o tipado leu a versão errada
            linhas.append({
                "itemKey": f"of1:0:55:{r['chave']}", "pa": PA, "origem": 0, "documento": 55, "chave": r["chave"],
                "emissao": "2026-06-03T04:53:58.000000Z", "registro": "2026-08-13T21:19:16.000000Z",
                "atualizacao": ATUAL, "knownAt": CAPT, "sourcePointer": f"/apuracao/0/debitos/{r['n'] - 1}",
                "loteId": r["lote"], "loteSha256": "b" * 64, "loteVersao": 2, "loteCapturedAt": CAPT,
                "escritaPor": "INGESTAO", "valores": valores, "conflitoVersao": r["conflito"],
                "documentoEmConflito": r["conflito"],
            })
        return linhas

    async def rfb_history_aggregate(self, environment, base_cnpj, pa, feed, medidas, cutoff=None, dimensao=None,
                                    filtros=None):
        assert cutoff == CORTE, "a agregação lê no corte do cabeça"
        validas = [linha for linha in self._linhas() if not linha["conflitoVersao"]]
        total, informados, sem = {}, {}, {}
        for coluna, metrica in DEBITOS:
            vals = [Decimal(v) for linha in validas if (v := linha["valores"][coluna]) is not None]
            soma = sum(vals, Decimal("0.00")) + (Decimal("1.00") if self.soma_errada and metrica == "DEBITO_APURADO"
                                                 else 0)
            total[metrica] = f"{soma:.2f}" if vals else None
            informados[metrica], sem[metrica] = len(vals), len(validas) - len(vals)
        return Agregacao.model_validate({
            "corte": CORTE, "total": total, "informados": informados, "semValor": sem, "registros": len(validas),
            "documentos": len(validas), "conflitos": {"registros": 1, "documentos": 1},
            "lotes": [{"loteId": LOTE, "versao": 2, "escritaPor": "INGESTAO", "registros": len(validas)}],
            "cobertura": {"lotesOficiais": 2, "semHistorico": 0, "loteIdsSemHistorico": []},
        })

    async def rfb_history_rows(self, environment, base_cnpj, pa, feed, conflito="MARCAR", cutoff=None, cursor=None,
                               limit=1000, ordenar=None, direcao=None, filtros=None):
        assert cutoff == CORTE and conflito == "MARCAR"
        linhas = self._linhas()
        if cursor is None:
            return PaginaTipada.model_validate({"corte": CORTE, "registros": linhas[:2], "nextCursor": "c2"})
        return PaginaTipada.model_validate({"corte": CORTE, "registros": linhas[2:], "nextCursor": None})


def _relatorio(receita):
    return montar_relatorio("97000001", PA, receita, None, CORTE)


def test_02f_02h_mesma_versao_vigente_e_mesmo_conflito_nos_dois_caminhos():
    store = Cenario0204()
    eav = sincrono(FonteReceitaBanco(store, cache=CacheReceita()).carregar("97000001", PA))
    tipado = sincrono(FonteReceitaTipada(store, cache=CacheReceita()).carregar("97000001", PA))
    assert comparar_receita("97000001", PA, eav, tipado) == []
    assert tipado.feeds["DEBITOS"].conflitos == frozenset({"SINT-04E-K2"})
    rel_eav, rel_tipado = _relatorio(eav), _relatorio(tipado)
    for rel in (rel_eav, rel_tipado):
        valores = {i["id"]: i["valor"] for i in resumo(rel, "debitos", _filtros())["indicadores"]}
        assert valores["debito_apurado"] == "107.00", "100,00 (versão nova) + 7,00; nunca 80,00; K2 fora"
        assert valores["debito_extinto"] == "1.00"
        k2 = next(d for d in rel.documentos if d.chave == "SINT-04E-K2")
        assert (k2.apuracao.status, k2.apuracao.motivo) == ("ambiguo", "CONFLITO_VERSAO")
        k1 = next(d for d in rel.documentos if d.chave == "SINT-04E-K1")
        assert k1.estagios["DEBITO_EXTINTO"] == (Decimal("0.00"), "OMITIDO_ZERO")
    assert resumo(rel_eav, "debitos", _filtros()) == resumo(rel_tipado, "debitos", _filtros())
    fato = next(f for f in tipado.feeds["DEBITOS"].facts if f.metric == "DEBITO_SALDO")
    assert fato.source_pointer == "/apuracao/0/debitos/0/cbs/saldoDevedor" and isinstance(fato.amount, Decimal)


def _filtros():
    from cbs.relatorios import Filtros
    return Filtros()


def test_divergencia_de_versao_e_detectada_com_ids_sem_valor():
    store = Cenario0204(divergir=True)
    eav = sincrono(FonteReceitaBanco(store, cache=CacheReceita()).carregar("97000001", PA))
    tipado = sincrono(FonteReceitaTipada(store, cache=CacheReceita()).carregar("97000001", PA))
    [divergencia] = comparar_receita("97000001", PA, eav, tipado)
    assert (divergencia.feed, divergencia.tipo, divergencia.quantidade) == ("DEBITOS", "VALOR", 1)
    assert len(divergencia.doc_ids) == 1 and len(divergencia.doc_ids[0]) == 32
    assert divergencia.lote_ids == (LOTE,)
    assert "80.00" not in repr(divergencia) and "Decimal" not in repr(divergencia) and "SINT" not in repr(divergencia)


def test_soma_da_lista_diferente_da_agregacao_vira_indisponivel_sem_total_parcial():
    with pytest.raises(FonteIndisponivel):
        sincrono(FonteReceitaTipada(Cenario0204(soma_errada=True), cache=CacheReceita()).carregar("97000001", PA))


def test_teto_de_paginas_tipado_vira_indisponivel():
    with pytest.raises(FonteIndisponivel):
        sincrono(FonteReceitaTipada(Cenario0204(), cache=CacheReceita(), max_paginas=1).carregar("97000001", PA))


def test_pendente_e_subclasse_de_indisponivel():
    assert issubclass(HistoricoPendente, FonteIndisponivel)


# ---- modo de leitura, boot e cache ----

def test_modo_de_leitura_padrao_eav_e_valor_invalido_recusado():
    assert modo_leitura({}) == "eav"
    assert modo_leitura({"CBS_RELATORIOS_LEITURA": " Tipado "}) == "tipado"
    assert modo_leitura({"CBS_RELATORIOS_LEITURA": "paridade"}) == "paridade"
    for invalido in ("", "sql", "eav;tipado", "TIPADOS"):
        with pytest.raises(ValueError):
            modo_leitura({"CBS_RELATORIOS_LEITURA": invalido})


def test_api_nao_sobe_com_modo_invalido_e_sobe_com_valido():
    env = {**os.environ, "CBS_RELATORIOS_LEITURA": "invalido"}
    falha = subprocess.run([sys.executable, "-c", "import cbs.main"], cwd=API, env=env, capture_output=True,
                           text=True, timeout=60, check=False)
    assert falha.returncode != 0 and "CBS_RELATORIOS_LEITURA" in falha.stderr
    env["CBS_RELATORIOS_LEITURA"] = "paridade"
    assert subprocess.run([sys.executable, "-c", "import cbs.main"], cwd=API, env=env, capture_output=True,
                          timeout=60, check=False).returncode == 0


def test_compose_declara_a_chave_em_todo_servico_api():
    raiz = API.parents[1]
    for nome in ("compose.yaml", "compose.rfb-stub.yaml", "compose.rfb-real.yaml", "compose.cofre.yaml"):
        texto = (raiz / nome).read_text(encoding="utf8")
        assert "CBS_RELATORIOS_LEITURA: ${CBS_RELATORIOS_LEITURA:-eav}" in texto, nome


def test_cache_separa_fonte_e_versao_do_motor():
    store = Cenario0204()
    cache = CacheReceita()
    cabeca = sincrono(store.rfb_snapshot_head("demo", "97000001", PA))
    assert chave_cache("eav", "demo", "97000001", PA, cabeca)[:2] == (MOTOR_VERSAO, "eav")
    assert chave_cache("eav", "demo", "97000001", PA, cabeca) != chave_cache("tipado", "demo", "97000001", PA, cabeca)
    eav = sincrono(FonteReceitaBanco(store, cache=cache).carregar("97000001", PA))
    store.divergir = True
    tipado = sincrono(FonteReceitaTipada(store, cache=cache).carregar("97000001", PA))
    assert eav is not tipado and len(cache) == 2, "o tipado nunca reaproveita o resultado do EAV"


# ---- cliente da persistência: especificação fechada e resposta estrita ----

def test_cliente_envia_so_enums_e_recusa_campo_inesperado():
    corpos: list[dict] = []
    resposta_agregacao = {"corte": "2026-12-17T12:00:00.123456Z", "total": {"DEBITO_APURADO": "1.00"},
                          "informados": {"DEBITO_APURADO": 1}, "semValor": {"DEBITO_APURADO": 0}, "registros": 1,
                          "documentos": 1, "conflitos": {"registros": 0, "documentos": 0}, "lotes": [],
                          "cobertura": {"lotesOficiais": 1, "semHistorico": 0, "loteIdsSemHistorico": []}}
    extra = {"valor": None}

    def handler(request: httpx.Request) -> httpx.Response:
        corpos.append(json.loads(request.content))
        assert request.method == "POST" and not request.url.query
        if request.url.path.endswith("/aggregate"):
            return httpx.Response(200, json={**resposta_agregacao, **extra})
        return httpx.Response(200, json={"corte": "2026-12-17T12:00:00.123456Z", "registros": [],
                                         "nextCursor": None, "niConsumidor": "01234567890"})

    store = Persistence("http://persistence.invalid", "token-sintetico", transport=httpx.MockTransport(handler))
    extra.clear()
    agregacao = sincrono(store.rfb_history_aggregate("demo", "97000001", PA, "DEBITOS", ("DEBITO_APURADO",),
                                                     cutoff=CORTE))
    assert agregacao.valor("DEBITO_APURADO") == Decimal("1.00")
    assert corpos[0] == {"environment": "demo", "baseCnpj": "97000001", "feed": "DEBITOS", "pa": PA,
                         "conflito": "EXCLUIR_DOCUMENTO", "medidas": ["DEBITO_APURADO"],
                         "corteConhecimento": "2026-12-17T12:00:00.123456Z"}
    with pytest.raises(ValidationError):
        sincrono(store.rfb_history_rows("demo", "97000001", PA, "DEBITOS", cutoff=CORTE))
    assert corpos[1]["conflito"] == "MARCAR" and corpos[1]["limit"] == 1000
    extra["niConsumidor"] = "01234567890"
    with pytest.raises(ValidationError):
        sincrono(store.rfb_history_aggregate("demo", "97000001", PA, "DEBITOS", ("DEBITO_APURADO",)))


def test_fake_do_cenario_cobre_os_dois_feeds():
    banco = BancoFake()
    assert banco.historico[("00123456", "DEBITOS")] and banco.historico[("00123456", "CREDITOS")]


# ---- SPEC 06H · a escrita EAV trunca originAt em milissegundos (Date do JavaScript); o tipado guarda microssegundos ----

def _comparar_com_atualizacao(eav: datetime, tipado: datetime) -> list[tuple[str, str]]:
    from dataclasses import replace

    store = Cenario0204()
    lado_eav = sincrono(FonteReceitaBanco(store, cache=CacheReceita()).carregar("97000001", PA))
    lado_tipado = sincrono(FonteReceitaTipada(store, cache=CacheReceita()).carregar("97000001", PA))

    def com(carregada, instante):
        feed = carregada.feeds["DEBITOS"]
        return replace(carregada, feeds={**carregada.feeds, "DEBITOS": replace(
            feed, facts=tuple(replace(fato, origin_at=instante) for fato in feed.facts))})

    antes = lado_tipado.feeds["DEBITOS"].facts[0].origin_at
    divergencias = comparar_receita("97000001", PA, com(lado_eav, eav), com(lado_tipado, tipado))
    assert lado_tipado.feeds["DEBITOS"].facts[0].origin_at == antes, "a comparação não altera a leitura"
    return [(d.feed, d.tipo) for d in divergencias]


@pytest.mark.parametrize(("eav_us", "tipado_us"), [(123_000, 123_600), (123_000, 123_999), (0, 1), (999_000, 999_999)])
def test_paridade_ignora_diferenca_abaixo_de_um_milissegundo(eav_us, tipado_us):
    base = ATUAL.replace(microsecond=0)
    assert _comparar_com_atualizacao(base.replace(microsecond=eav_us), base.replace(microsecond=tipado_us)) == []


@pytest.mark.parametrize(("eav_us", "tipado_us"), [(123_000, 124_000), (122_000, 123_600), (124_000, 123_600)])
def test_paridade_acusa_diferenca_de_um_milissegundo_ou_mais(eav_us, tipado_us):
    # (124,000 × 123,600): a EAV trunca, nunca arredonda; um valor arredondado seria divergência de verdade.
    base = ATUAL.replace(microsecond=0)
    assert _comparar_com_atualizacao(base.replace(microsecond=eav_us), base.replace(microsecond=tipado_us)) == [
        ("DEBITOS", "ATRIBUTO")]
