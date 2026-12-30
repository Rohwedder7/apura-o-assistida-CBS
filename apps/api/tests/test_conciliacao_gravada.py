"""SPEC 04A-2b.1 · conciliação dos dados gravados até a linha de origem (ADR 012, adendo).

Persistência em memória que espelha a evidência de cobertura, os fatos RFB no corte, os fatos do lote SAP e a resolução
do ponteiro no escopo. A prova no banco fica em apps/persistence/test/reconciliation.db.test.mjs e rfbReads.db.test.mjs.
Premissas sem aprovação fiscal (NAO_APROVADA). Somente dados sintéticos.
"""
import asyncio
import copy
import hashlib
import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx
import pytest
from fixtures_motor import chave
from test_auth_companies import Client, register
from test_conciliacao_rotas import ApiStore, assert_error, body, post

from cbs import auth
from cbs.conciliacao_runs import FindingDetailOut
from cbs.coverage import select_visible
from cbs.main import app
from cbs.persistence import Conflict, NotFound, Persistence, get_persistence
from cbs.sap_drafts import SapFactPage
from cbs.syncs import RfbFactPage

URL = "/api/v1/conciliacoes/dados-gravados"
RAIZ, OUTRA, PA = "00123456", "00999999", "2027-01"
AGORA = datetime(2027, 3, 1, 12, 0, tzinfo=UTC)
CORTE = "2027-02-10T12:00:00Z"
ANTES, DEPOIS = "2027-02-05T10:00:00.000Z", "2027-02-20T10:00:00.000Z"
LOTE_RFB = "00000000-0000-4000-8000-0000000000b1"


def instante(texto: str) -> datetime:
    return datetime.fromisoformat(texto)


def corpo(**campos) -> dict:
    return {"environment": "demo", "baseCnpj": RAIZ, "pa": PA, "corte": CORTE, **campos}


class GravadosStore(ApiStore):
    """Dados por (ambiente, raiz). `sincronizados`: escopos com solicitação à Receita."""

    def __init__(self) -> None:
        super().__init__()
        self.sincronizados = {("demo", RAIZ), ("demo", OUTRA)}
        self.rfb: list[dict[str, Any]] = []
        self.sap: list[dict[str, Any]] = []
        self.declaracao: dict[str, Any] | None = None
        self.truncada: set[str] = set()
        self.evidencia_extra: dict[str, Any] = {}
        self.leituras: list[str] = []

    def fato_rfb(self, numero: int = 1, valor: str = "100.00", *, raiz: str = RAIZ, conhecido: str = ANTES,
                 origem_em: str = "2027-02-01T00:00:00.000Z", origem: int | None = 0, documento: int | None = 55,
                 chave_doc: str | None = None, metrica: str = "DEBITO_APURADO", pa: str = PA) -> dict[str, Any]:
        documento_chave = chave_doc if chave_doc is not None else chave(numero)
        item_key = f"of1:{origem}:{documento}:{documento_chave}"
        anteriores = [f for f in self.rfb if (f["baseCnpj"], f["itemKey"], f["metric"]) == (raiz, item_key, metrica)]
        fato = {
            "id": str(uuid4()), "environment": "demo", "baseCnpj": raiz, "batchId": LOTE_RFB, "ordinal": len(self.rfb) + 1,
            "feed": "DEBITOS", "pa": pa, "metric": metrica, "amount": valor, "valueSource": "INFORMADO",
            "itemKey": item_key, "origem": origem, "documento": documento, "documentKey": documento_chave,
            "sourcePointer": f"/apuracao/0/debitos/{len(self.rfb)}/cbs/apurado", "versionSeq": len(anteriores) + 1,
            "originAt": origem_em, "originSource": "GERADO_EM", "knownAt": conhecido,
            "contentHash": hashlib.sha256(f"{item_key}|{metrica}|{valor}".encode()).hexdigest(),
        }
        self.rfb.append(fato)
        return fato

    def lote_sap(self, *linhas: tuple[int, str], modo: str = "SUBSTITUI", em: str = ANTES, raiz: str = RAIZ,
                 layout: str = "sap-sint-1", metrica: str = "DEBITO_APURADO", pa: str = PA) -> str:
        lote = {"id": str(uuid4()), "environment": "demo", "baseCnpj": raiz, "layoutVersion": layout, "mode": modo,
                "promotedAt": em, "competencias": [pa],
                "version": 1 + sum((x["baseCnpj"], x["layoutVersion"]) == (raiz, layout) for x in self.sap)}
        lote["facts"] = [{"ordinal": n, "sheet": "Saidas", "line": n + 1, "cnpjBase": raiz, "pa": pa,
                          "documentKey": chave(numero), "metric": metrica, "amount": valor}
                         for n, (numero, valor) in enumerate(linhas, start=1)]
        self.sap.append(lote)
        return lote["id"]

    def _rfb(self, environment: str, raiz: str, pa: str, corte: datetime) -> list[dict[str, Any]]:
        return [f for f in self.rfb if (f["environment"], f["baseCnpj"], f["pa"]) == (environment, raiz, pa)
                and instante(f["knownAt"]) <= corte]

    async def coverage_evidence(self, environment, base_cnpj, pa, metric, cutoff=None):
        self.leituras.append("coverage_evidence")
        self._runs_check()
        if (environment, base_cnpj) not in self.sincronizados:
            raise NotFound()
        if cutoff > AGORA:
            raise Conflict("CUTOFF_IN_FUTURE")
        versoes = [f for f in self._rfb(environment, base_cnpj, pa, cutoff) if f["metric"] == metric]
        lotes = [x for x in self.sap if (x["environment"], x["baseCnpj"]) == (environment, base_cnpj)
                 and instante(x["promotedAt"]) <= cutoff]
        campos = ("itemKey", "pa", "metric", "amount", "originAt", "originSource", "knownAt", "contentHash",
                  "versionSeq", "batchId")
        contam = {x["id"]: [f for f in x["facts"] if (f["pa"], f["metric"]) == (pa, metric)] for x in lotes}
        return {
            "environment": environment, "baseCnpj": base_cnpj, "feed": "DEBITOS", "pa": pa, "metric": metric,
            "cutoff": cutoff.isoformat(), "asOf": cutoff.isoformat(),
            "batches": [{"id": LOTE_RFB, "version": 1, "sha256": "b" * 64, "capturedAt": ANTES, "generatedAt": ANTES,
                         "recordCount": len(versoes), "hasDeclaration": True}] if versoes else [],
            "declaration": self.declaracao, "gaps": [],
            "versions": [{campo: f[campo] for campo in campos} for f in versoes], "truncated": "rfb" in self.truncada,
            "sap": {"promoted": len(lotes), "truncated": "sap" in self.truncada, "lots": [
                {"id": x["id"], "version": x["version"], "layoutVersion": x["layoutVersion"], "mode": x["mode"],
                 "promotedAt": x["promotedAt"], "competencias": x["competencias"], "branches": "TODAS",
                 "verified": False, "facts": len(contam[x["id"]]),
                 "amount": f"{sum((Decimal(f['amount']) for f in contam[x['id']]), Decimal(0)):.2f}"}
                for x in lotes if pa in x["competencias"]]},
            **self.evidencia_extra,
        }

    async def list_rfb_facts(self, environment, base_cnpj, feed, pa, after=None, limit=100, cutoff=None):
        self.leituras.append("list_rfb_facts")
        assert cutoff is not None and limit <= 500
        grupos: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for fato in self._rfb(environment, base_cnpj, pa, cutoff):
            grupos.setdefault((fato["itemKey"], fato["metric"]), []).append(fato)
        vigentes = []
        for _, versoes in sorted(grupos.items()):
            novo = max(instante(f["originAt"]) for f in versoes)
            empate = [f for f in versoes if instante(f["originAt"]) == novo]
            vigente = min(empate, key=lambda f: f["versionSeq"])
            vigentes.append({**vigente, "conflitoVersao": len({f["contentHash"] for f in empate}) > 1})
        inicio = 0 if after is None else 1 + next(n for n, f in enumerate(vigentes) if f["id"] == after)
        pagina = vigentes[inicio:inicio + limit]
        return RfbFactPage.model_validate({
            "facts": pagina, "nextAfter": pagina[-1]["id"] if len(vigentes) > inicio + limit else None})

    async def list_sap_lot_facts(self, lot_id, environment, base_cnpj, after_ordinal=0, limit=100):
        self.leituras.append("list_sap_lot_facts")
        assert limit <= 500
        lote = next((x for x in self.sap if (x["id"], x["environment"], x["baseCnpj"]) == (
            str(lot_id), environment, base_cnpj)), None)
        if lote is None:
            raise NotFound()
        fatos = [f for f in lote["facts"] if f["ordinal"] > after_ordinal]
        pagina = fatos[:limit]
        return SapFactPage.model_validate({
            "items": pagina, "nextAfter": pagina[-1]["ordinal"] if len(fatos) > limit else None})

    async def get_reconciliation_finding(self, finding_id, environment, base_cnpj):
        """Espelha a resolução do ponteiro no escopo: o que não está na raiz e no ambiente não resolve."""
        item = await super().get_reconciliation_finding(finding_id, environment, base_cnpj)
        if item.run.evidenceKind != "DADOS_GRAVADOS":
            return item
        sap = [{"itemId": f"sap:{x['id']}:{f['ordinal']}", "importId": x["id"], "ordinal": f["ordinal"],
                "sheet": f["sheet"], "line": f["line"]}
               for x in self.sap if (x["environment"], x["baseCnpj"]) == (environment, base_cnpj) for f in x["facts"]]
        rfb = [{"itemId": f"rfb:{f['id']}", "batchId": f["batchId"], "ordinal": f["ordinal"],
                "sourcePointer": f["sourcePointer"]}
               for f in self.rfb if (f["environment"], f["baseCnpj"]) == (environment, base_cnpj)]
        usados = {parte.itemId for parte in [*item.composicao.rfb, *item.composicao.sap]}
        return FindingDetailOut.model_validate({**item.model_dump(), "ponteiros": {
            "sap": [p for p in sap if p["itemId"] in usados], "rfb": [p for p in rfb if p["itemId"] in usados]}})


@pytest.fixture
def store():
    fake = GravadosStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    http = Client()
    assert register(http).status_code == 201
    return http


def criar(http, **campos):
    return http.call("POST", URL, json=corpo(**campos))


def itens(http, run_id, raiz=RAIZ):
    resposta = http.call("GET", f"/api/v1/conciliacoes/{run_id}/resultados",
                         params={"environment": "demo", "baseCnpj": raiz, "limit": 500})
    assert resposta.status_code == 200, resposta.text
    return resposta.json()["itens"]


def detalhe(http, finding_id, raiz=RAIZ):
    return http.call("GET", f"/api/v1/resultados/{finding_id}", params={"environment": "demo", "baseCnpj": raiz})


# ---- A1 · par igual concilia, par diferente diverge ----


def test_a1_par_igual_concilia_par_diferente_diverge_e_a_ponte_fecha(client, store):
    store.fato_rfb(1, "100.00")
    store.fato_rfb(2, "80.00")
    store.fato_rfb(1, "7.00", metrica="DEBITO_SALDO")  # fora da comparação, declarado no ADR 012
    lote = store.lote_sap((1, "100.00"), (2, "80.10"))
    resposta = criar(client)
    assert resposta.status_code == 201, resposta.text
    dados = resposta.json()
    assert dados["created"] is True and dados["aprovacaoFiscal"] == "NAO_APROVADA"
    assert dados["evidencia"] == {"tipo": "DADOS_GRAVADOS", "coberturaOrigem": "DERIVADA", "rfb": 2, "sap": 2}
    assert dados["manifesto"]["corte"] == CORTE and dados["manifesto"]["layout"] == "sap-sint-1"
    assert dados["manifesto"]["tolerancia"] == "0.00" and dados["manifesto"]["agregacao"] == {}
    assert (dados["ponte"]["somaDeltasPares"], dados["ponte"]["diferencaTotais"], dados["ponte"]["fecha"]) == (
        "0.10", "0.10", True)
    primeiro, segundo = itens(client, dados["runId"])
    assert (primeiro["status"], primeiro["delta"]) == ("CONCILIADO", "0.00")
    assert (segundo["status"], segundo["rfb"], segundo["sap"], segundo["delta"]) == (
        "DIVERGENTE", "80.00", "80.10", "0.10")
    assert primeiro["identidade"] == {"pa": PA, "natureza": "DEBITO", "modelo": "55", "origem": "0",
                                      "chave": chave(1), "metrica": "DEBITO_APURADO"}
    assert primeiro["composicao"]["sap"] == [{"itemId": f"sap:{lote}:1", "valor": "100.00"}]


# ---- A2 · lado único e origem diferente de zero ----


def test_a2_lado_unico_e_cobertura_pendente_com_lado_observado(client, store):
    store.fato_rfb(1, "50.00")
    store.lote_sap((2, "35.00"))
    dados = criar(client).json()
    assert [(i["status"], i["ladoObservado"], i["rfb"], i["sap"], i["delta"]) for i in itens(client, dados["runId"])] == [
        ("COBERTURA_PENDENTE", "RFB", "50.00", None, None), ("COBERTURA_PENDENTE", "SAP", None, "35.00", None)]


def test_a2_receita_completa_nao_basta_porque_o_sap_nunca_e_completa(client, store):
    store.declaracao = {"seq": 1, "state": "COMPLETA", "reasons": ["BASELINE_REVISADO"], "batchId": LOTE_RFB,
                        "baselineRef": "base-sintetica", "reviewer": "revisora-sintetica", "validFrom": ANTES,
                        "validTo": None, "rulesVersion": "cobertura-02c.1"}
    store.fato_rfb(1, "50.00")
    dados = criar(client).json()
    assert dados["manifesto"]["layout"] == "SEM_LOTE_SAP"
    assert [i["status"] for i in itens(client, dados["runId"])] == ["COBERTURA_PENDENTE"]
    # SPEC 04D-3: a execução vai à persistência como não comprovada, então nunca pode ser fechada.
    assert store.sent[0]["coberturaComprovada"] is False


def test_origem_diferente_de_zero_forma_grupo_proprio_e_fica_pendente(client, store):
    store.fato_rfb(1, "100.00")
    store.fato_rfb(1, "30.00", origem=20)
    store.lote_sap((1, "100.00"))
    linhas = itens(client, criar(client).json()["runId"])
    assert [(i["identidade"]["origem"], i["status"]) for i in linhas] == [
        ("0", "CONCILIADO"), ("20", "COBERTURA_PENDENTE")]


# ---- A3 · duas linhas SAP na mesma identidade ----


def test_a3_duas_linhas_sap_na_mesma_identidade_sao_ambiguas_sem_soma(client, store):
    store.fato_rfb(1, "100.00")
    store.lote_sap((1, "60.00"), (1, "40.00"))
    [linha] = itens(client, criar(client).json()["runId"])
    assert (linha["status"], linha["motivo"], linha["sap"], linha["delta"]) == (
        "AMBIGUO", "MULTIPLOS_ITENS_SEM_REGRA_N1", None, None)
    assert sorted(parte["valor"] for parte in linha["composicao"]["sap"]) == ["40.00", "60.00"]


# ---- A4 · detalhe até a linha de origem ----


def test_a4_detalhe_aponta_lote_aba_linha_e_ponteiro_json(client, store):
    fato = store.fato_rfb(1, "100.00")
    lote = store.lote_sap((1, "100.00"))
    [linha] = itens(client, criar(client).json()["runId"])
    resposta = detalhe(client, linha["id"])
    assert resposta.status_code == 200, resposta.text
    dados = resposta.json()
    assert dados["rastreabilidade"] == "PONTEIRO_PERSISTIDO" and dados["evidencia"]["tipo"] == "DADOS_GRAVADOS"
    assert dados["linhasSap"] == [{"itemId": f"sap:{lote}:1", "valor": "100.00", "importId": lote, "ordinal": 1,
                                   "sheet": "Saidas", "line": 2}]
    assert dados["linhasRfb"] == [{"itemId": f"rfb:{fato['id']}", "valor": "100.00", "batchId": LOTE_RFB, "ordinal": 1,
                                   "sourcePointer": "/apuracao/0/debitos/0/cbs/apurado"}]


def test_run_gravado_sem_ponteiros_na_resposta_interna_e_503(client, store, monkeypatch):
    store.fato_rfb(1)
    [linha] = itens(client, criar(client).json()["runId"])
    monkeypatch.setattr(GravadosStore, "get_reconciliation_finding", ApiStore.get_reconciliation_finding)
    assert_error(detalhe(client, linha["id"]), 503, "SERVICE_UNAVAILABLE")


# ---- A5 · corte ----


def test_a5_versao_e_lote_posteriores_ao_corte_nao_entram(client, store):
    store.fato_rfb(1, "100.00")
    store.fato_rfb(1, "999.00", conhecido=DEPOIS, origem_em="2027-02-19T00:00:00.000Z")
    store.lote_sap((1, "100.00"))
    store.lote_sap((1, "888.00"), em=DEPOIS)
    [antes] = itens(client, criar(client).json()["runId"])
    assert (antes["status"], antes["rfb"], antes["sap"]) == ("CONCILIADO", "100.00", "100.00")
    [depois] = itens(client, criar(client, corte="2027-02-25T00:00:00Z").json()["runId"])
    assert (depois["status"], depois["rfb"], depois["sap"], depois["delta"]) == (
        "DIVERGENTE", "999.00", "888.00", "-111.00")


def test_a5_substitui_descarta_o_lote_anterior_e_complementa_soma_documentos(client, store):
    store.lote_sap((1, "1.00"), (2, "2.00"))
    base = store.lote_sap((3, "3.00"), em="2027-02-06T10:00:00.000Z")
    extra = store.lote_sap((4, "4.00"), modo="COMPLEMENTA", em="2027-02-07T10:00:00.000Z")
    linhas = itens(client, criar(client).json()["runId"])
    assert [linha["composicao"]["sap"][0]["itemId"] for linha in linhas] == [f"sap:{base}:1", f"sap:{extra}:1"]


def test_leitura_pagina_ate_o_fim_dos_dois_lados(client, store):
    for numero in range(1, 602):
        store.fato_rfb(numero, "1.00")
    store.lote_sap(*[(numero, "1.00") for numero in range(1, 602)])
    dados = criar(client).json()
    assert dados["contagens"]["conciliados"] == 601
    assert store.leituras.count("list_rfb_facts") == 2 and store.leituras.count("list_sap_lot_facts") == 2


# ---- A6 · repetição ----


def test_a6_mesmo_corte_e_dados_devolvem_o_mesmo_run(client, store):
    store.fato_rfb(1)
    store.lote_sap((1, "100.00"))
    primeiro = criar(client).json()
    # Outro fuso e fração abaixo do milissegundo (granularidade do relógio do banco): mesmo corte.
    for corte in (CORTE, "2027-02-10T09:00:00-03:00", "2027-02-10T12:00:00.000400Z"):
        repetido = criar(client, corte=corte)
        assert repetido.status_code == 200, repetido.text
        assert repetido.json()["runId"] == primeiro["runId"] and repetido.json()["created"] is False
    assert len(store.runs) == 1


# ---- SPEC 04A-2b.5 · chave da Receita fora de 44 dígitos ----

CHAVES_FORA = {
    "curta": "SINTETICA-NFE-0002", "43": "1" * 43, "45": "1" * 45, "100": "1" * 100, "espaco": " NFE 0002 ",
    "unicode": "é-ção-\U0001f9fe", "quebra": "1" * 20 + "\n" + "1" * 23, "44-e-quebra": "1" * 44 + "\n",
}


@pytest.mark.parametrize("fora", CHAVES_FORA.values(), ids=CHAVES_FORA)
def test_chave_fora_de_44_vira_grupo_nao_comparavel_com_valor_e_origem(client, store, fora):
    store.fato_rfb(1, "100.00")
    fato = store.fato_rfb(2, "30.00", chave_doc=fora)
    store.lote_sap((1, "100.10"))
    resposta = criar(client)
    assert resposta.status_code == 201, resposta.text
    dados = resposta.json()
    assert dados["aprovacaoFiscal"] == "NAO_APROVADA" and dados["manifesto"]["regraVersao"] == "debito-apurado-gravado-v1"
    assert dados["evidencia"]["rfb"] == 2 and dados["totalGrupos"] == 2
    assert dados["contagens"]["porStatus"]["NAO_COMPARAVEL"] == 1 and dados["contagens"]["porStatus"]["DIVERGENTE"] == 1
    ponte = dados["ponte"]
    assert (ponte["totalRfb"], ponte["totalSap"], ponte["diferencaTotais"], ponte["fecha"]) == (
        "100.00", "100.10", "0.10", True)
    assert ponte["naoElegiveis"] == [{"status": "NAO_COMPARAVEL", "grupos": 1, "itensSap": 0, "itensRfb": 1,
                                      "somaItensSap": "0.00", "somaItensRfb": "30.00"}]
    [linha] = [i for i in itens(client, dados["runId"]) if i["identidade"]["chave"] == fora]
    assert (linha["status"], linha["motivo"], linha["rfb"], linha["sap"], linha["delta"]) == (
        "NAO_COMPARAVEL", "CHAVE_FORA_DO_FORMATO_44", "30.00", None, None)
    resultado = detalhe(client, linha["id"])
    assert resultado.status_code == 200, resultado.text
    assert resultado.json()["identidade"]["chave"] == fora
    assert resultado.json()["linhasRfb"] == [{
        "itemId": f"rfb:{fato['id']}", "valor": "30.00", "batchId": LOTE_RFB, "ordinal": 2,
        "sourcePointer": "/apuracao/0/debitos/1/cbs/apurado"}]
    repetida = criar(client)
    assert (repetida.status_code, repetida.json()["runId"], repetida.json()["created"]) == (200, dados["runId"], False)


def test_chave_fora_de_44_prevalece_sobre_origem_diferente_de_zero(client, store):
    store.fato_rfb(chave_doc="CURTA", valor="30.00", origem=20)
    store.fato_rfb(2, "5.00", origem=20)
    linhas = itens(client, criar(client).json()["runId"])
    assert {i["identidade"]["chave"]: (i["status"], i["motivo"]) for i in linhas} == {
        "CURTA": ("NAO_COMPARAVEL", "CHAVE_FORA_DO_FORMATO_44"),
        chave(2): ("COBERTURA_PENDENTE", "COBERTURA_NAO_COMPROVADA")}


def test_chave_fora_de_44_de_outra_raiz_nao_entra_e_o_detalhe_e_404(client, store):
    store.fato_rfb(chave_doc="CURTA-MINHA", valor="30.00")
    store.fato_rfb(chave_doc="CURTA-ALHEIA", valor="555.00", raiz=OUTRA)
    [linha] = itens(client, criar(client).json()["runId"])
    assert (linha["identidade"]["chave"], linha["rfb"]) == ("CURTA-MINHA", "30.00")
    assert_error(detalhe(client, linha["id"], OUTRA), 404, "RESULTADO_NAO_ENCONTRADO")


# ---- A7 · recusas sem gravar ----


def _sem_chave(store):
    """Só a chave nula recusa o run; a chave fora de 44 dígitos do mesmo período não entra na quantidade."""
    store.fato_rfb(1)
    for numero in (2, 3):
        store.fato_rfb(numero)["documentKey"] = None
    store.fato_rfb(4, chave_doc="SINTETICA-NFE-0002")
    store.fato_rfb(5, chave_doc="1" * 43)
    store.lote_sap((1, "100.00"))


def _so_sem_chave(store):
    store.fato_rfb(1)["documentKey"] = None


def _conflito(store):
    store.fato_rfb(1, "100.00")
    store.fato_rfb(1, "101.00")


def _layouts(store):
    store.lote_sap((1, "1.00"))
    store.lote_sap((2, "1.00"), layout="sap-nfe-1")


def _truncada_rfb(store):
    store.fato_rfb(1)
    store.truncada = {"rfb"}


def _truncada_sap(store):
    store.lote_sap((1, "1.00"))
    store.truncada = {"sap"}


def _limite_sap(store):
    store.lote_sap(*[(numero, "1.00") for numero in range(1, 5002)])


def _limite_rfb(store):
    for numero in range(1, 5002):
        store.fato_rfb(numero, "1.00")


def _nada(_store):
    pass


def _so_outra_metrica(store):
    store.fato_rfb(1, metrica="DEBITO_SALDO")
    store.lote_sap((1, "1.00"), metrica="CBS_ENTRADA_INFORMADA", layout="sap-nfe-1")


def _sem_solicitacao(store):
    store.sincronizados.clear()
    store.lote_sap((1, "1.00"))


@pytest.mark.parametrize(("preparar", "campos", "codigo", "extra"), [
    (_sem_chave, {}, "CHAVE_NAO_COMPARAVEL", {"quantidade": 2}),
    (_so_sem_chave, {}, "CHAVE_NAO_COMPARAVEL", {"quantidade": 1}),
    (_conflito, {}, "CONFLITO_VERSAO", {}),
    (_layouts, {}, "LAYOUTS_SAP_MULTIPLOS", {}),
    (_truncada_rfb, {}, "EVIDENCIA_TRUNCADA", {}),
    (_truncada_sap, {}, "EVIDENCIA_TRUNCADA", {}),
    (_limite_sap, {}, "ACIMA_DO_LIMITE", {}),
    (_limite_rfb, {}, "ACIMA_DO_LIMITE", {}),
    (_nada, {}, "SEM_DADOS", {}),
    (_so_outra_metrica, {}, "SEM_DADOS", {}),
    (_sem_solicitacao, {}, "SEM_DADOS", {}),
    (_nada, {"corte": "2027-03-02T00:00:00Z"}, "CORTE_NO_FUTURO", {}),
    (_nada, {"environment": "homologacao"}, "AMBIENTE_NAO_SUPORTADO", {}),
])
def test_a7_recusas_sem_gravar(client, store, preparar, campos, codigo, extra):
    preparar(store)
    resposta = criar(client, **campos)
    assert resposta.status_code == 422, resposta.text
    dados = resposta.json()
    assert dados["code"] == codigo and dados["retryable"] is False
    assert {k: v for k, v in dados.items() if k not in {"code", "message", "correlationId", "retryable"}} == extra
    assert dados["message"] and chave(1) not in resposta.text
    assert store.sent == [] and store.runs == {}


@pytest.mark.parametrize("campos", [
    {"corte": None}, {"corte": "2027-02-10T12:00:00"}, {"corte": 1}, {"pa": "2027-13"}, {"baseCnpj": 123456},
    {"evidenciaTipo": "DADOS_GRAVADOS"}, {"itemId": "sap:x:1"},
])
def test_corpo_invalido_e_422_sem_ler_dados(client, store, campos):
    assert_error(criar(client, **campos), 422, "INVALID")
    assert store.leituras == [] and store.sent == []


def test_corte_e_obrigatorio(client, store):
    sem = corpo()
    del sem["corte"]
    assert_error(client.call("POST", URL, json=sem), 422, "INVALID")
    assert store.leituras == []


# ---- A8 · Multi-Tenancy ----


def _restrita(store, papel):
    raiz = "11222333"
    store.companies["c-1"] = {"id": "c-1", "cnpj": raiz + "000100", "legalName": "Sintética",
                              "createdAt": "2026-12-18T00:00:00Z"}
    store.estrito = True
    [usuario] = store.users
    store.vinculos[usuario] = {raiz: papel} if papel else {}
    store.sincronizados.add(("demo", raiz))
    store.fato_rfb(1, raiz=raiz)
    store.fato_rfb(chave_doc="CURTA", raiz=raiz)  # 04A-2b.5: chave fora de 44 não abre atalho no acesso
    return raiz


@pytest.mark.parametrize(("papel", "status", "codigo"), [(None, 404, "NOT_FOUND"), ("LEITURA", 403, "FORBIDDEN")])
def test_a8_raiz_sem_vinculo_ou_so_leitura_e_recusada_antes_de_ler(client, store, papel, status, codigo):
    raiz = _restrita(store, papel)
    assert_error(criar(client, baseCnpj=raiz), status, codigo)
    assert store.leituras == [] and store.sent == []


def test_a8_operacao_na_raiz_concilia(client, store):
    raiz = _restrita(store, "OPERACAO")
    assert criar(client, baseCnpj=raiz).status_code == 201


def test_a8_dados_de_outra_raiz_nunca_entram(client, store):
    store.fato_rfb(1, "100.00")
    store.fato_rfb(1, "555.00", raiz=OUTRA)
    store.lote_sap((1, "100.00"))
    store.lote_sap((1, "555.00"), (2, "1.00"), raiz=OUTRA)
    dados = criar(client).json()
    [linha] = itens(client, dados["runId"])
    assert (linha["status"], linha["rfb"], linha["sap"]) == ("CONCILIADO", "100.00", "100.00")
    assert detalhe(client, linha["id"], OUTRA).status_code == 404


def test_a8_ponteiro_de_outro_escopo_nao_resolve(client, store):
    store.fato_rfb(1)
    store.lote_sap((1, "100.00"))
    alheio_rfb = store.fato_rfb(1, raiz=OUTRA)
    alheio_sap = store.lote_sap((1, "100.00"), raiz=OUTRA)
    dados = criar(client).json()
    # Ponteiro forjado direto na composição gravada (a API pública não aceita itemId).
    [gravado] = store.findings[dados["runId"]]
    gravado["composicao"] = {"sap": [{"itemId": f"sap:{alheio_sap}:1", "valor": "100.00"}],
                             "rfb": [{"itemId": f"rfb:{alheio_rfb['id']}", "valor": "100.00"}]}
    resposta = detalhe(client, gravado["id"]).json()
    assert resposta["linhasSap"] == [{"itemId": f"sap:{alheio_sap}:1", "valor": "100.00", "importId": None,
                                      "ordinal": None, "sheet": None, "line": None}]
    assert resposta["linhasRfb"] == [{"itemId": f"rfb:{alheio_rfb['id']}", "valor": "100.00", "batchId": None,
                                      "ordinal": None, "sourcePointer": None}]


# ---- A9 · fluxo sintético intacto ----


def test_a9_post_sintetico_nao_produz_dados_gravados(client, store):
    for campos in ({"evidenciaTipo": "DADOS_GRAVADOS"}, {"coberturaOrigem": "DERIVADA"}):
        assert_error(post(client, body(**campos)), 422, "INVALID")
    assert store.sent == []
    criado = post(client, body()).json()
    assert criado["evidencia"] == {"tipo": "SINTETICA_SOFTWARE", "coberturaOrigem": "INJETADA", "rfb": 4, "sap": 5}
    dados = detalhe(client, itens(client, criado["runId"])[0]["id"]).json()
    assert dados["rastreabilidade"] == "ITEM_ID_INJETADO"
    assert {tuple(linha) for linha in dados["linhasSap"] + dados["linhasRfb"]} == {("itemId", "valor")}


def test_a9_entrada_sintetica_identica_nao_toma_o_lugar_do_run_gravado(client, store):
    """Mesmo manifesto, itens e cobertura declarados pelo chamador: a chave da execução separa as evidências."""
    fato = store.fato_rfb(1)
    lote = store.lote_sap((1, "100.00"))
    identidade = {"pa": PA, "natureza": "DEBITO", "modelo": "55", "origem": "0", "chave": chave(1),
                  "metrica": "DEBITO_APURADO", "valor": "100.00"}
    gravado = criar(client).json()
    manifesto = copy.deepcopy(gravado["manifesto"])
    lado = {"comprovada": False, "grupos": []}
    sintetico = post(client, {
        "evidenciaTipo": "SINTETICA_SOFTWARE", "manifesto": manifesto, "cobertura": {"rfb": lado, "sap": lado},
        "rfb": [{"itemId": f"rfb:{fato['id']}", **identidade}], "sap": [{"itemId": f"sap:{lote}:1", **identidade}]})
    assert sintetico.status_code == 201, sintetico.text
    assert sintetico.json()["entradaSha256"] == gravado["entradaSha256"]
    assert sintetico.json()["chaveExecucao"] != gravado["chaveExecucao"]
    assert sintetico.json()["evidencia"]["tipo"] == "SINTETICA_SOFTWARE"


# ---- Falha fechada: evidência incoerente nunca vira run ----


def _malformada(store):
    store.evidencia_extra = {"batches": "x"}


def _outro_escopo(store):
    store.evidencia_extra = {"baseCnpj": OUTRA}


def _rfb_divergente(store):
    original = store.coverage_evidence

    async def depois(*args, **kwargs):
        evidencia = await original(*args, **kwargs)
        store.rfb.clear()
        return evidencia

    store.coverage_evidence = depois


def _sap_divergente(store):
    original = store.coverage_evidence

    async def depois(*args, **kwargs):
        evidencia = await original(*args, **kwargs)
        store.sap[0]["facts"].clear()
        return evidencia

    store.coverage_evidence = depois


def _sap_de_outra_raiz(store):
    store.sap[0]["facts"][0]["cnpjBase"] = OUTRA


def _conflito_desconhecido(store):
    async def conflito(*_args, **_kwargs):
        raise Conflict("OUTRO")

    store.coverage_evidence = conflito


@pytest.mark.parametrize("estragar", [_malformada, _outro_escopo, _rfb_divergente, _sap_divergente, _sap_de_outra_raiz,
                                      _conflito_desconhecido])
def test_evidencia_incoerente_e_503_sem_gravar(client, store, estragar):
    store.fato_rfb(1)
    store.lote_sap((1, "100.00"))
    estragar(store)
    assert_error(criar(client), 503, "SERVICE_UNAVAILABLE")
    assert store.sent == []


def test_fake_de_visibilidade_concorda_com_o_classificador(store):
    """O fake escolhe a mesma versão que cbs.coverage.select_visible (evita teste verde por fake errado)."""
    from cbs.coverage import FactVersion

    store.fato_rfb(1, "1.00")
    store.fato_rfb(1, "2.00", origem_em="2027-02-02T00:00:00.000Z")
    campos = set(FactVersion.model_fields)
    visivel = select_visible([FactVersion.model_validate({k: v for k, v in f.items() if k in campos})
                              for f in store.rfb], instante(CORTE)).visible
    assert [versao.versionSeq for versao in visivel.values()] == [2]


def test_cliente_envia_o_corte_so_quando_informado():
    vistos = []

    def responder(request: httpx.Request) -> httpx.Response:
        vistos.append(dict(request.url.params))
        return httpx.Response(200, content=json.dumps({"facts": [], "nextAfter": None}))

    cliente = Persistence("http://interno.test", "token", httpx.MockTransport(responder))
    asyncio.run(cliente.list_rfb_facts("demo", RAIZ, "DEBITOS", PA, cutoff=instante(CORTE)))
    asyncio.run(cliente.list_rfb_facts("demo", RAIZ, "DEBITOS", PA))
    assert vistos[0]["cutoff"] == CORTE and "cutoff" not in vistos[1]
