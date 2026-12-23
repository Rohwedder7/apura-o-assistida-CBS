"""SPEC 06H · teto honesto, F4 e F5 dos relatórios. Somente dados sintéticos (cenário 05H em memória); sem rede."""
import asyncio
from dataclasses import replace
from datetime import timedelta

import httpx
import pytest
from test_relatorios_api import FIXTURES, ReadOnlyStore
from test_relatorios_fonte_tipada import chamar
from test_relatorios_saldo_liquido import cliente  # noqa: F401 - fixture reutilizada

from cbs import relatorios_api, relatorios_fontes
from cbs.jobs import public_error
from cbs.main import app
from cbs.relatorios import Vinculos
from cbs.relatorios_api import FontesRelatorio, get_fontes
from cbs.relatorios_fontes import CacheReceita, chave_relatorio

ROTAS = (
    ("/resumo", {"visao": "saldo"}), ("/documentos", {"visao": "debitos"}), ("/creditos/fornecedores", {}),
    ("/creditos/idade", {}), ("/debitos/composicao", {}), ("/dashboard/serie", {"janela": 6}),
    ("/dashboard/fornecedores", {"janela": 6}), ("/dashboard/conciliacao", {"janela": 6}),
    ("/posicao", {"paDe": "2026-08", "paAte": "2026-08"}), ("/creditos/evolucao", {"paDe": "2026-08", "paAte": "2026-08"}),
    ("/exportacao", {"visao": "debitos", "formato": "csv", "ordenar": "apurado"}),
)


def _teto(monkeypatch) -> None:
    """Uma página de um registro por feed: o cenário 05H passa do teto nas duas leituras."""
    for classe in (relatorios_fontes.FonteReceitaBanco, relatorios_fontes.FonteReceitaTipada):
        original = classe.__init__

        def init(self, store, cache=None, _original=original, **_kwargs):
            _original(self, store, cache=cache, max_paginas=1, limite=1)

        monkeypatch.setattr(classe, "__init__", init)


@pytest.mark.parametrize("leitura", ["eav", "tipado", "paridade"])
def test_acima_do_teto_tem_codigo_proprio_nao_repetivel_em_toda_rota(cliente, monkeypatch, leitura):  # noqa: F811
    _teto(monkeypatch)
    for rota, params in ROTAS:
        resposta: httpx.Response = chamar(cliente, leitura, rota, **params)
        corpo = resposta.json()
        assert (resposta.status_code, corpo["code"], corpo["retryable"]) == (
            422, "RELATORIO_ACIMA_DO_TETO", False), (leitura, rota, corpo)
        assert "ente novamente" not in corpo["message"] and "00123456" not in resposta.text


def test_mensagem_do_teto_em_pt_br():
    erro = public_error("RELATORIO_ACIMA_DO_TETO", None)
    assert erro.code == "RELATORIO_ACIMA_DO_TETO" and "mais documentos" in erro.message and not erro.retryable


# ---- F4 e F5: cache compartilhado entre requisições, como no processo real ----

LEITURAS = ("snapshot", "rows", "aggregate")
BASE_CNPJ, PA = "00123456", "2026-08"


@pytest.fixture
def aquecido(cliente):  # noqa: F811
    receita, montados = CacheReceita(), CacheReceita()
    app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(
        cliente.store, FIXTURES, cache=receita, leitura=cliente.estado["leitura"], relatorios=montados)
    cliente.montados = montados
    return cliente


def _lidas(http) -> int:
    return sum(http.store.banco.chamadas.count(nome) for nome in LEITURAS)


def _avancar(http) -> None:
    """O relógio do banco anda entre duas requisições (o cabeça continua o mesmo)."""
    http.store.banco.corte += timedelta(seconds=3)


@pytest.mark.parametrize("leitura", ["eav", "tipado"])
def test_f5_dashboards_e_posicao_reaproveitam_a_leitura_com_o_relogio_andando(aquecido, leitura):
    chamar(aquecido, leitura, "/resumo", visao="saldo")
    for rota, params in (("/dashboard/serie", {"janela": 6}), ("/dashboard/fornecedores", {"janela": 6}),
                         ("/posicao", {"paDe": PA, "paAte": PA})):
        _avancar(aquecido)
        primeira = chamar(aquecido, leitura, rota, **params)
        antes = _lidas(aquecido)
        _avancar(aquecido)
        segunda = chamar(aquecido, leitura, rota, **params)
        assert primeira.status_code == segunda.status_code == 200
        assert _lidas(aquecido) == antes, f"{rota} leu a Receita de novo só porque o relógio andou"
        corte = ("contexto", "corteConhecimento") if "dashboard" in rota else ("contexto", "corte")
        a, b = primeira.json(), segunda.json()
        assert a[corte[0]][corte[1]] != b[corte[0]][corte[1]], "o corte mostrado é o da leitura atual"
    antes = _lidas(aquecido)
    assert chamar(aquecido, leitura, "/resumo", visao="saldo").status_code == 200
    assert _lidas(aquecido) == antes, "os dashboards não expulsam o /resumo"


@pytest.mark.parametrize("leitura", ["eav", "tipado"])
def test_f4_resposta_aquecida_igual_a_fria_em_toda_rota(aquecido, leitura):
    rotas = [(rota, params) for rota, params in ROTAS if rota != "/exportacao"]
    quentes = [chamar(aquecido, leitura, rota, **params).json() for rota, params in rotas * 2][len(rotas):]
    for (rota, params), quente in zip(rotas, quentes, strict=True):
        app.dependency_overrides[get_fontes] = lambda: FontesRelatorio(
            aquecido.store, FIXTURES, cache=CacheReceita(), leitura=leitura)
        assert chamar(aquecido, leitura, rota, **params).json() == quente, rota


def test_f4_saldo_liquido_golden_igual_frio_e_aquecido_nas_duas_leituras(aquecido):
    for leitura in ("eav", "tipado", "eav", "tipado"):
        dados = chamar(aquecido, leitura, "/resumo", visao="saldo").json()
        assert dados["saldoLiquido"]["valor"] == "443.00", leitura


def test_f4_monta_uma_vez_e_fora_do_event_loop(aquecido, monkeypatch):
    threads: list[tuple[str, bool]] = []

    def espiar(nome, funcao):
        def chamada(*args, **kwargs):
            try:
                asyncio.get_running_loop()
                no_loop = True
            except RuntimeError:
                no_loop = False
            threads.append((nome, no_loop))
            return funcao(*args, **kwargs)
        return chamada

    monkeypatch.setattr(relatorios_api, "montar_relatorio", espiar("montar", relatorios_api.montar_relatorio))
    monkeypatch.setattr(relatorios_api, "resumo", espiar("resumo", relatorios_api.resumo))
    monkeypatch.setattr(relatorios_api, "documentos", espiar("documentos", relatorios_api.documentos))
    monkeypatch.setattr(relatorios_fontes, "_registros_tipados",
                        espiar("registros", relatorios_fontes._registros_tipados))
    monkeypatch.setattr(relatorios_fontes, "_conferir_soma", espiar("soma", relatorios_fontes._conferir_soma))
    for rota in ("/resumo", "/documentos", "/resumo"):
        assert chamar(aquecido, "tipado", rota, visao="debitos").status_code == 200
    nomes = [nome for nome, _ in threads]
    assert nomes.count("montar") == 1 and nomes.count("registros") == 2 and nomes.count("resumo") == 2
    assert not [nome for nome, no_loop in threads if no_loop], "montagem pesada no event loop"


def test_f4_requisicoes_simultaneas_do_mesmo_escopo_leem_uma_vez():
    store = ReadOnlyStore()
    receita, montados = CacheReceita(), CacheReceita()

    async def duas():
        fontes = [FontesRelatorio(store, FIXTURES, cache=receita, leitura="tipado", relatorios=montados)
                  for _ in range(3)]
        return await asyncio.gather(*(f.relatorio(BASE_CNPJ, PA) for f in fontes))

    um, dois, tres = asyncio.run(duas())
    assert um is dois is tres
    assert store.banco.chamadas.count("aggregate") == 2, "uma leitura por feed"


def test_f4_vinculos_e_lote_sap_novos_nunca_devolvem_o_relatorio_antigo(aquecido):
    lista = chamar(aquecido, "tipado", "/documentos", visao="creditos", tamanho=100).json()["itens"]
    alvo = lista[0]["chave"]
    aquecido.store.banco.vinculos = {alvo: ["11222333000181"]}
    aquecido.store.banco.vinculos_cobertura = {"lotesOficiais": 1, "semHistorico": 0}
    depois = {i["chave"]: i for i in chamar(aquecido, "tipado", "/documentos", visao="creditos", tamanho=100).json()["itens"]}
    assert depois[alvo]["parceiro"]["origem"] == "RECOLHIMENTO"

    async def ler():
        fontes = FontesRelatorio(aquecido.store, FIXTURES, cache=CacheReceita(), leitura="tipado")
        return await fontes._receita.carregar(BASE_CNPJ, PA), fontes._lado_sap(BASE_CNPJ, PA)

    receita, (corte, lote) = asyncio.run(ler())
    vinculos = Vinculos({alvo: frozenset({"11222333000181"})}, "COMPLETA")
    base = chave_relatorio(receita, lote, corte, vinculos)
    assert base == chave_relatorio(receita, lote, corte, Vinculos(dict(vinculos.fornecedores), "COMPLETA"))
    diferentes = {
        base, chave_relatorio(receita, None, corte, vinculos), chave_relatorio(receita, lote, None, vinculos),
        chave_relatorio(receita, lote.model_copy(update={"sha256": "f" * 64}), corte, vinculos),
        chave_relatorio(receita, lote, corte, None), chave_relatorio(receita, lote, corte, Vinculos()),
        chave_relatorio(receita, lote, corte, Vinculos(vinculos.fornecedores, "PENDENTE_HISTORICO")),
        chave_relatorio(receita, lote, corte, Vinculos({alvo: frozenset({"99888777000161"})}, "COMPLETA")),
        chave_relatorio(replace(receita, chave=("outra",)), lote, corte, vinculos),
    }
    assert len(diferentes) == 9
    assert chave_relatorio(replace(receita, chave=None), lote, corte, vinculos) is None


def test_f4_paridade_compara_sempre_e_nunca_guarda_relatorio(aquecido, caplog):
    caplog.set_level("INFO", logger="cbs.relatorios")
    for _ in range(2):
        assert chamar(aquecido, "paridade", "/resumo", visao="debitos").status_code == 200
    assert caplog.text.count("relatorio_paridade resultado=IGUAL") == 2
    assert len(aquecido.montados) == 0


def test_indicadores_do_resumo_e_do_dashboard_iguais_a_funcao_do_indicador():
    """`Indicador.valor` é a definição; as somas numa passada têm de dar o mesmo em todo indicador e escopo."""
    from relatorios_cenario import ESCOPOS, relatorio_cenario

    from cbs import relatorios_dashboard
    from cbs.relatorios import INDICADORES, ORDEM_VISAO, Filtros, resumo

    vistos = set()
    for base, pa in ESCOPOS.values():
        rel = relatorio_cenario(base, pa)
        for visao in ORDEM_VISAO:
            for item in resumo(rel, visao, Filtros())["indicadores"]:
                indicador = INDICADORES[item["id"]]
                docs = [d for d in rel.documentos if d.operacao == indicador.operacao]
                pares = [(d, v) for d in docs if (v := indicador.valor(d)) is not None]
                soma = f"{sum(v for _, v in pares):.2f}" if pares else None
                assert (item["valor"], item["documentos"], item["semValor"]) == (soma, len(pares), len(docs) - len(pares))
                if indicador.metrica is not None:
                    assert item["omitidosZero"] == sum(d.estagios[indicador.metrica][1] == "OMITIDO_ZERO" for d, _ in pares)
                    assert item["ressalvas"] == (["INCLUI_REGISTROS_SEM_REGRA"] if any(
                        d.ressalva_receita for d, _ in pares) else [])
                else:
                    assert item["ressalvas"] == (["AGREGACAO_N1_NAO_APROVADA"] if any(
                        len(d.linhas) > 1 for d, _ in pares) else [])
                direto = relatorios_dashboard._indicador(rel.documentos, item["id"])
                assert (None if direto is None else f"{direto:.2f}") == soma
                vistos.add(item["id"])
    assert vistos == set(INDICADORES)


def test_f4_cache_limitado_pelo_total_de_documentos():
    cache = CacheReceita(entradas=10, documentos=100)
    for nome, quantidade in (("a", 40), ("b", 40), ("c", 30)):
        cache.guardar(nome, nome, quantidade)
    assert (cache.obter("a"), cache.obter("b"), cache.obter("c"), cache.documentos) == (None, "b", "c", 70)
    cache.guardar("grande", "grande", 101)
    assert cache.obter("grande") is None and cache.documentos == 70, "acima do limite sozinho: não guarda nem expulsa"
    cache.guardar("b", "b2", 10)
    assert (cache.obter("b"), cache.documentos, len(cache)) == ("b2", 40, 2)
