"""SPEC 05I · E5: `FonteReceitaBanco` (Receita lida do banco pela persistência), cobertura persistida e cache.

A persistência é um fake em memória (ou o cliente real sobre `httpx.MockTransport`); nada de rede, Receita ou
arquivo. Somente dados sintéticos (chaves SINT-REL-*, raízes 77xxxxxx).
"""
import asyncio
import functools
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest

from cbs.persistence import Persistence, PersistenceError
from cbs.relatorios_fontes import CacheReceita, FonteIndisponivel, FonteReceitaBanco
from cbs.rfb_snapshot import Cabeca, Escopos, SnapshotPagina

BASE = "77000001"
PA = "2026-08"
LOTE_D1 = "00000000-0000-4000-8000-00000000d001"
LOTE_D2 = "00000000-0000-4000-8000-00000000d002"
LOTE_C1 = "00000000-0000-4000-8000-00000000c001"
CAPT = datetime(2026, 9, 5, 12, tzinfo=UTC)
CORTE_HEAD = datetime(2026, 12, 9, 10, 0, 0, 123456, tzinfo=UTC)
NI = "NI-SENTINELA-05I-11122233"


def sincrono(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        return asyncio.run(fn(*args, **kwargs))
    return wrapper


def head_feed(lote: str, versao: int = 1, cobertura: dict | None | str = "padrao", fatos: bool = True) -> dict:
    if cobertura == "padrao":
        cobertura = {"seq": versao, "state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "validFrom": CAPT}
    return {"loteId": lote, "sha256": "a" * 63 + str(versao), "versao": versao, "schemaVersion": "of1.0.0.abc",
            "capturedAt": CAPT, "generatedAt": CAPT, "procedencia": "RECEITA_FEDERAL", "temFatosNoPa": fatos,
            "cobertura": cobertura}


def fato(n: int, feed: str = "DEBITOS", lote: str = LOTE_D1, amount: str = "10.00", metric: str | None = None) -> dict:
    metric = metric or ("DEBITO_APURADO" if feed == "DEBITOS" else "CREDITO_APURADO")
    chave = f"SINT-REL-{n:04d}"
    return {
        "id": f"00000000-0000-4000-8000-{n:012d}", "feed": feed, "pa": PA, "metric": metric, "amount": amount,
        "valueSource": "INFORMADO", "itemKey": f"of1:0:55:{chave}", "origem": 0, "documento": 55, "documentKey": chave,
        "ordinal": n, "sourcePointer": f"/apuracao/0/{feed.lower()}/{n}/cbs/apurado", "versionSeq": 1, "originAt": CAPT,
        "originSource": "ATUALIZADO_EM", "knownAt": CAPT, "emissao": "2026-08-10T09:00:00Z", "registro": None,
        "loteId": lote, "loteSha256": "b" * 64, "loteVersao": 1, "schemaVersion": "of1.0.0.abc", "loteCapturedAt": CAPT,
        "loteGeneratedAt": CAPT, "procedencia": "RECEITA_FEDERAL", "conflitoVersao": False,
    }


class FakeStore:
    def __init__(self, feeds: dict[str, dict] | None = None, facts: dict[str, list[dict]] | None = None, page: int = 2):
        self.feeds = {"DEBITOS": head_feed(LOTE_D1), "CREDITOS": head_feed(LOTE_C1)} if feeds is None else feeds
        self.facts = facts if facts is not None else {"DEBITOS": [fato(1), fato(2, amount="20.50"), fato(3)],
                                                      "CREDITOS": [fato(4, "CREDITOS", LOTE_C1, "7.25")]}
        self.page = page
        self.calls: list[tuple[str, Any]] = []
        self.infinite = False
        self.fail: Exception | None = None

    async def rfb_snapshot_head(self, environment, base_cnpj, pa, cutoff=None):
        self.calls.append(("head", (environment, base_cnpj, pa)))
        if self.fail:
            raise self.fail
        return Cabeca.model_validate({"corteConhecimento": CORTE_HEAD, "feeds": self.feeds})

    async def rfb_snapshot(self, environment, base_cnpj, pa, feed, after=None, limit=1000, cutoff=None):
        assert cutoff == CORTE_HEAD, "o snapshot lê no corte devolvido pelo cabeça"
        self.calls.append(("snapshot", (feed, after, limit)))
        rows = self.facts.get(feed, [])
        start = 0 if after is None else next(i for i, r in enumerate(rows) if r["id"] == after) + 1
        chunk = rows[start:start + self.page]
        more = self.infinite or start + self.page < len(rows)
        return SnapshotPagina.model_validate({"facts": chunk if chunk or not self.infinite else rows[:1],
                                              "nextAfter": (chunk or rows)[-1]["id"] if more else None})

    async def rfb_scopes(self, environment):
        self.calls.append(("scopes", environment))
        return Escopos.model_validate({"scopes": [{"baseCnpj": BASE, "pas": ["2026-08", "2026-09"]}], "truncated": False})


def fonte(store, **kwargs) -> FonteReceitaBanco:
    return FonteReceitaBanco(store, cache=CacheReceita(), **kwargs)


@sincrono
async def test_mapeia_fatos_oficiais_com_decimal_lote_e_so_emissao_registro():
    carregada = await fonte(FakeStore()).carregar(BASE, PA)
    assert carregada is not None
    debitos = carregada.feeds["DEBITOS"]
    assert debitos is not None
    assert [f.document_key for f in debitos.facts] == ["SINT-REL-0001", "SINT-REL-0002", "SINT-REL-0003"]
    segundo = debitos.facts[1]
    assert segundo.amount == Decimal("20.50") and isinstance(segundo.amount, Decimal)
    assert segundo.item_key == "of1:0:55:SINT-REL-0002" and segundo.origem == 0 and segundo.documento == 55
    assert dict(segundo.attributes) == {"emissao": "2026-08-10T09:00:00Z"}
    assert debitos.evidencia is not None
    assert (debitos.evidencia.lote_id, debitos.evidencia.procedencia, debitos.evidencia.versao) == (
        LOTE_D1, "RECEITA_FEDERAL", 1)
    assert debitos.sha256 == "a" * 63 + "1" and debitos.schema_version == "of1.0.0.abc"
    lote = debitos.lotes["of1:0:55:SINT-REL-0002|DEBITO_APURADO"]
    assert (lote.lote_id, lote.sha256, lote.captured_at) == (LOTE_D1, "b" * 64, CAPT)
    creditos = carregada.feeds["CREDITOS"]
    assert creditos is not None and creditos.facts[0].amount == Decimal("7.25")
    assert carregada.conhecido_em == CAPT


@sincrono
async def test_cobertura_indeterminada_vira_incompleta_com_motivos_persistidos_e_sem_declaracao():
    store = FakeStore(feeds={"DEBITOS": head_feed(LOTE_D1),
                             "CREDITOS": head_feed(LOTE_C1, cobertura=None)})
    carregada = await fonte(store).carregar(BASE, PA)
    assert carregada is not None
    saida, entrada = carregada.cobertura["SAIDA"], carregada.cobertura["ENTRADA"]
    assert (saida.situacao, saida.motivos, saida.origem) == ("INCOMPLETA", ("SEM_BASELINE",), "PERSISTIDA_NO_BANCO")
    assert (entrada.situacao, entrada.motivos) == ("INCOMPLETA", ("SEM_DECLARACAO",))


@sincrono
async def test_cobertura_completa_persistida_vira_completa_e_feed_sem_lote_fica_none():
    completa = {"seq": 3, "state": "COMPLETA", "reasons": ["BASELINE_REVISADO"], "validFrom": CAPT}
    store = FakeStore(feeds={"DEBITOS": head_feed(LOTE_D1, cobertura=completa)}, facts={"DEBITOS": [fato(1)]})
    carregada = await fonte(store).carregar(BASE, PA)
    assert carregada is not None
    assert carregada.feeds["CREDITOS"] is None
    assert (carregada.cobertura["SAIDA"].situacao, carregada.cobertura["SAIDA"].motivos) == ("COMPLETA", ())
    assert (carregada.cobertura["ENTRADA"].situacao, carregada.cobertura["ENTRADA"].motivos) == (
        "INCOMPLETA", ("SEM_DECLARACAO",))
    assert ("snapshot", ("CREDITOS", None, 1000)) not in store.calls


@sincrono
async def test_escopo_sem_lote_ou_sem_fato_no_pa_devolve_none():
    assert await fonte(FakeStore(feeds={})).carregar(BASE, PA) is None
    sem_fatos = FakeStore(feeds={"DEBITOS": head_feed(LOTE_D1, fatos=False), "CREDITOS": head_feed(LOTE_C1, fatos=False)})
    assert await fonte(sem_fatos).carregar(BASE, PA) is None
    assert not [call for call in sem_fatos.calls if call[0] == "snapshot"]


@sincrono
async def test_paginacao_completa_e_teto_de_paginas_vira_indisponivel():
    store = FakeStore(page=1)
    carregada = await fonte(store, max_paginas=3).carregar(BASE, PA)
    assert carregada is not None and len(carregada.feeds["DEBITOS"].facts) == 3
    infinito = FakeStore(page=1)
    infinito.infinite = True
    with pytest.raises(FonteIndisponivel):
        await fonte(infinito, max_paginas=3).carregar(BASE, PA)


@sincrono
async def test_cache_acerta_com_mesmo_cabeca_e_erra_quando_o_cabeca_muda():
    store = FakeStore()
    origem = fonte(store)
    primeira = await origem.carregar(BASE, PA)
    snapshots = sum(1 for call in store.calls if call[0] == "snapshot")
    segunda = await origem.carregar(BASE, PA)
    assert segunda is primeira
    assert sum(1 for call in store.calls if call[0] == "snapshot") == snapshots
    assert sum(1 for call in store.calls if call[0] == "head") == 2, "o cabeça é relido a cada pedido"
    store.feeds = {**store.feeds, "DEBITOS": head_feed(LOTE_D2, versao=2)}
    terceira = await origem.carregar(BASE, PA)
    assert terceira is not primeira
    assert sum(1 for call in store.calls if call[0] == "snapshot") > snapshots


@sincrono
async def test_cache_limitado_por_entradas():
    cache = CacheReceita(entradas=8)
    for n in range(10):
        cache.guardar(("k", n), object())
    assert len(cache) == 8 and cache.obter(("k", 0)) is None and cache.obter(("k", 9)) is not None


@pytest.mark.parametrize("erro", [PersistenceError("indisponível"), ValueError("json")])
@sincrono
async def test_falha_da_persistencia_vira_fonte_indisponivel_sem_cache(erro):
    store = FakeStore()
    origem = fonte(store)
    await origem.carregar(BASE, PA)
    store.fail = erro
    with pytest.raises(FonteIndisponivel):
        await origem.carregar(BASE, PA)


def _persistencia(handler) -> Persistence:
    return Persistence(origin="http://persistence.invalid", token="t", transport=httpx.MockTransport(handler))


@pytest.mark.parametrize("corpo", [b"{", b'{"feeds": {"DEBITOS": {"loteId": 1}}}', b'{"feeds": {}, "extra": 1}'])
@sincrono
async def test_json_malformado_ou_fora_do_contrato_vira_fonte_indisponivel(corpo):
    origem = FonteReceitaBanco(_persistencia(lambda _request: httpx.Response(200, content=corpo)), cache=CacheReceita())
    with pytest.raises(FonteIndisponivel):
        await origem.carregar(BASE, PA)


@sincrono
async def test_rede_indisponivel_vira_fonte_indisponivel():
    def handler(request):
        raise httpx.ConnectError("sem rota", request=request)

    with pytest.raises(FonteIndisponivel):
        await FonteReceitaBanco(_persistencia(handler), cache=CacheReceita()).carregar(BASE, PA)


@sincrono
async def test_cliente_real_monta_consulta_com_escopo_e_nunca_le_attributes():
    vistos: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        vistos.append(request)
        if request.url.path.endswith("/rfb-snapshot/head"):
            return httpx.Response(200, json={"corteConhecimento": "2026-12-09T10:00:00.123456Z", "feeds": {"DEBITOS": {**head_feed(LOTE_D1), "capturedAt": CAPT.isoformat(),
                                                                   "generatedAt": CAPT.isoformat(),
                                                                   "cobertura": None}}})
        row = {**fato(1), "originAt": CAPT.isoformat(), "knownAt": CAPT.isoformat(),
               "loteCapturedAt": CAPT.isoformat(), "loteGeneratedAt": CAPT.isoformat()}
        return httpx.Response(200, json={"facts": [row], "nextAfter": None})

    carregada = await FonteReceitaBanco(_persistencia(handler), cache=CacheReceita()).carregar(BASE, PA)
    assert carregada is not None and len(carregada.feeds["DEBITOS"].facts) == 1
    snapshot = next(r for r in vistos if r.url.path.endswith("/rfb-snapshot"))
    assert dict(snapshot.url.params) == {"environment": "demo", "baseCnpj": BASE, "pa": PA, "feed": "DEBITOS",
                                         "corteConhecimento": "2026-12-09T10:00:00.123456Z", "limit": "1000"}
    assert NI not in str(carregada)


@sincrono
async def test_fato_com_attributes_crus_e_recusado_pelo_contrato():
    with pytest.raises(ValueError):
        SnapshotPagina.model_validate({"facts": [{**fato(1), "attributes": {"niAdquirente": NI}}], "nextAfter": None})


@sincrono
async def test_02f_conflito_de_versao_tira_o_documento_inteiro_dos_fatos_e_o_marca():
    # Documento 2 com duas métricas; só uma em conflito: nenhum valor do documento pode ser usado.
    store = FakeStore(facts={"DEBITOS": [fato(1), {**fato(2, amount="20.50"), "conflitoVersao": True},
                                         {**fato(2, metric="DEBITO_SALDO", amount="5.00"),
                                          "id": "00000000-0000-4000-8000-000000000099"}, fato(3)]})
    carregada = await fonte(store).carregar(BASE, PA)
    assert carregada is not None
    debitos = carregada.feeds["DEBITOS"]
    assert debitos is not None
    assert [f.document_key for f in debitos.facts] == ["SINT-REL-0001", "SINT-REL-0003"]
    assert debitos.conflitos == frozenset({"SINT-REL-0002"})
    assert not [chave for chave in debitos.lotes if "SINT-REL-0002" in chave]
    assert carregada.feeds["CREDITOS"].conflitos == frozenset()


@sincrono
async def test_02f_fato_sem_campo_de_conflito_e_recusado_pelo_contrato():
    linha = fato(1)
    del linha["conflitoVersao"]
    with pytest.raises(ValueError):
        SnapshotPagina.model_validate({"facts": [linha], "nextAfter": None})


@sincrono
async def test_02f_snapshot_falha_depois_do_cabeca_vira_indisponivel_sem_total_parcial():
    store = FakeStore(page=1)

    async def falha_no_meio(environment, base_cnpj, pa, feed, after=None, limit=1000, cutoff=None):
        if after is not None:
            raise PersistenceError("indisponível")
        return await FakeStore.rfb_snapshot(store, environment, base_cnpj, pa, feed, after, limit, cutoff)

    store.rfb_snapshot = falha_no_meio
    cache = CacheReceita()
    with pytest.raises(FonteIndisponivel):
        await FonteReceitaBanco(store, cache=cache).carregar(BASE, PA)
    assert len(cache) == 0, "nada parcial fica em cache"


@sincrono
async def test_escopos_do_banco_e_truncado_vira_indisponivel():
    store = FakeStore()
    assert await fonte(store).escopos() == {BASE: ["2026-08", "2026-09"]}

    async def truncado(environment):
        return Escopos.model_validate({"scopes": [], "truncated": True})

    store.rfb_scopes = truncado
    with pytest.raises(FonteIndisponivel):
        await fonte(store).escopos()
