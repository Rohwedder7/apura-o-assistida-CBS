"""SPEC 04D-1 (ADR 022) · tratativa de um resultado da conciliação: contrato público, revisão esperada, autor da sessão,
escopo e identidade do documento entre execuções.

A persistência é um fake em memória que espelha apps/persistence/src/tratativas.ts. Envios concorrentes, imutabilidade e
guardas do banco ficam em apps/persistence/test/tratativas.db.test.mjs. Somente dados sintéticos.
"""
import asyncio
import copy
import json
import logging
import uuid
from typing import Any

import fixtures_motor as fx
import httpx
import pytest
from test_auth_companies import Client, register
from test_conciliacao_rotas import ApiStore, assert_error, body, post, results

from cbs import auth
from cbs.main import app
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, Rejected, get_persistence

ESCOPO = {"environment": "demo", "baseCnpj": fx.BASE}
IDENTIDADE = ("pa", "natureza", "modelo", "origem", "chave", "metrica")
MOTIVO = "Conferir a nota sintética"


class TratativaStore(ApiStore):
    """Mesma semântica do serviço: identidade derivada do resultado gravado, revisão = último + 1, limite de 200."""

    def __init__(self) -> None:
        super().__init__()
        self.casos: dict[str, dict[str, Any]] = {}
        self.enviados: list[dict[str, Any]] = []
        self.falha: Exception | None = None

    async def _achar(self, finding_id, environment, base_cnpj):
        item = await self.get_reconciliation_finding(finding_id, environment, base_cnpj)
        return item, {"environment": environment, "baseCnpj": base_cnpj, "evidenceKind": item.run.evidenceKind,
                      **{campo: getattr(item, campo) for campo in IDENTIDADE}}

    async def get_tratativa(self, finding_id, environment, base_cnpj):
        _, identidade = await self._achar(finding_id, environment, base_cnpj)
        caso = next((c for c in self.casos.values() if c["identidade"] == identidade), None)
        return {"identidade": identidade, "casoId": caso and caso["id"], "eventos": copy.deepcopy(caso["eventos"]) if caso else []}

    async def create_tratativa_evento(self, evento):
        self.enviados.append(copy.deepcopy(evento))
        if self.falha:
            raise self.falha
        item, identidade = await self._achar(evento["resultadoId"], evento["environment"], evento["baseCnpj"])
        caso = next((c for c in self.casos.values() if c["identidade"] == identidade), None)
        eventos = caso["eventos"] if caso else []
        if len(eventos) != evento["revisaoEsperada"]:
            raise Conflict("REVISAO_CONFLITANTE")
        if len(eventos) >= 200:
            raise Rejected("LIMITE_EVENTOS")
        if caso is None:
            self.casos[evento["casoId"]] = {"id": evento["casoId"], "identidade": identidade, "eventos": eventos}
        eventos.append({
            "revisao": len(eventos) + 1, "situacao": evento["situacao"], "motivo": evento["motivo"],
            "evidencia": evento["evidencia"], "autorNome": evento["autorNome"],
            "ocorridoEm": f"2027-02-10T12:00:{len(eventos) % 60:02d}.000000Z", "resultadoId": item.id, "runId": item.runId,
            "rfb": item.rfb, "sap": item.sap, "delta": item.delta,
        })
        return await self.get_tratativa(evento["resultadoId"], evento["environment"], evento["baseCnpj"])


@pytest.fixture
def store():
    fake = TratativaStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    http = Client()
    assert register(http).status_code == 201
    return http


def grupo_b(http, **overrides) -> dict[str, Any]:
    """Resultado do grupo B (80,00 da Receita x 80,10 do SAP) de uma execução A–E."""
    run_id = post(http, body(**overrides)).json()["runId"]
    return {**results(http, run_id, limit=500).json()["itens"][1], "runId": run_id}


def ler(http, resultado_id, **params):
    return http.call("GET", f"/api/v1/resultados/{resultado_id}/caso", params={**ESCOPO, **params})


def corpo(resultado_id, **overrides) -> dict[str, Any]:
    return {"resultadoId": resultado_id, "revisaoEsperada": 0, "situacao": "EM_ANALISE", "motivo": MOTIVO, **overrides}


def registrar(http, caso_id, resultado_id, params=None, **overrides):
    return http.call("POST", f"/api/v1/casos/{caso_id}/eventos", params={**ESCOPO, **(params or {})},
                     json=corpo(resultado_id, **overrides))


# ---- A1: registrar e reabrir ----


def test_sem_registro_e_aberta_com_identificador_estavel(client, store):
    resultado = grupo_b(client)
    primeira, segunda = ler(client, resultado["id"]), ler(client, resultado["id"])
    assert primeira.status_code == 200, primeira.text
    dados = primeira.json()
    assert dados == {"casoId": dados["casoId"], "situacao": "ABERTA", "revisao": 0, "eventos": []}
    assert uuid.UUID(dados["casoId"]).version == 5
    assert segunda.json() == dados
    assert store.casos == {}, "ler não cria caso"


def test_registra_e_reabre_com_autor_da_sessao_e_valores_do_resultado(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    primeiro = registrar(client, caso_id, resultado["id"])
    assert primeiro.status_code == 201, primeiro.text
    segundo = registrar(client, caso_id, resultado["id"], revisaoEsperada=1, situacao="AGUARDANDO",
                        motivo="  Pedido enviado\nao setor  ", evidencia="  Chamado 123 ")
    assert segundo.status_code == 201, segundo.text
    dados = segundo.json()
    assert ler(client, resultado["id"]).json() == dados
    assert (dados["casoId"], dados["situacao"], dados["revisao"]) == (caso_id, "AGUARDANDO", 2)
    usuario = client.call("GET", "/api/auth/me").json()
    comum = {"autorNome": usuario["name"], "resultadoId": resultado["id"], "runId": resultado["runId"], "rfb": "80.00",
             "sap": "80.10", "delta": "0.10"}
    assert dados["eventos"] == [
        {"revisao": 1, "situacao": "EM_ANALISE", "motivo": MOTIVO, "evidencia": None,
         "ocorridoEm": "2027-02-10T12:00:00Z", **comum},
        {"revisao": 2, "situacao": "AGUARDANDO", "motivo": "Pedido enviado\nao setor", "evidencia": "Chamado 123",
         "ocorridoEm": "2027-02-10T12:00:01Z", **comum},
    ]
    assert store.enviados[0]["autorId"] == usuario["id"] and "email" not in json.dumps(dados)


def test_evidencia_em_branco_vira_ausencia(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    assert registrar(client, caso_id, resultado["id"], evidencia="   ").json()["eventos"][0]["evidencia"] is None


# ---- A2: revisão esperada e limite ----


def test_segundo_envio_com_a_mesma_revisao_e_409_sem_gravar(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    assert registrar(client, caso_id, resultado["id"], motivo="primeiro").status_code == 201
    atrasado = registrar(client, caso_id, resultado["id"], motivo="segundo")
    assert_error(atrasado, 409, "REVISAO_CONFLITANTE")
    assert atrasado.json()["message"] == (
        "Outra pessoa registrou antes. Recarregue o histórico e confira antes de enviar.")
    assert atrasado.json()["retryable"] is False and "segundo" not in atrasado.text
    assert [e["motivo"] for e in ler(client, resultado["id"]).json()["eventos"]] == ["primeiro"]


def test_limite_de_registros_e_422(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    assert registrar(client, caso_id, resultado["id"]).status_code == 201
    eventos = store.casos[caso_id]["eventos"]
    eventos.extend({**eventos[0], "revisao": n} for n in range(2, 201))
    assert_error(registrar(client, caso_id, resultado["id"], revisaoEsperada=200), 422, "LIMITE_EVENTOS")
    assert len(eventos) == 200


# ---- A3: o cálculo não muda ----


def test_resultado_e_run_iguais_antes_e_depois(client, store):
    resultado = grupo_b(client)
    antes = (copy.deepcopy(store.runs), copy.deepcopy(store.findings))
    detalhe = client.call("GET", f"/api/v1/resultados/{resultado['id']}", params=ESCOPO).json()
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    assert registrar(client, caso_id, resultado["id"]).status_code == 201
    assert (store.runs, store.findings) == antes
    depois = client.call("GET", f"/api/v1/resultados/{resultado['id']}", params=ESCOPO).json()
    assert depois == detalhe
    assert (depois["status"], depois["delta"]) == ("DIVERGENTE", "0.10")
    assert "situacao" not in depois, "a situação da tratativa não entra no resultado calculado"


# ---- A5: acesso, autor e escopo ----


def test_autor_e_campos_calculados_no_corpo_sao_recusados(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    for extra in ("autorId", "autorNome", "delta", "status", "ocorridoEm", "responsavel"):
        assert_error(registrar(client, caso_id, resultado["id"], **{extra: "x"}), 422, "INVALID")
    assert store.enviados == []


@pytest.mark.parametrize("invalido", [
    {"motivo": ""}, {"motivo": "  \n "}, {"motivo": "a" * 501}, {"motivo": None}, {"motivo": 1}, {"motivo": "a\x00b"},
    {"motivo": "\ud800"}, {"motivo": "\ufeff"}, {"evidencia": "a" * 501}, {"evidencia": "a\x07b"}, {"situacao": "ABERTA"},
    {"situacao": "RESOLVIDA"}, {"revisaoEsperada": -1}, {"revisaoEsperada": "0"}, {"revisaoEsperada": 201},
    {"revisaoEsperada": True}, {"resultadoId": "x"},
], ids=str)
def test_corpo_invalido_e_422_sem_chegar_a_persistencia(client, store, invalido):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    # json.dumps manda o substituto isolado como \ud800; o httpx recusaria ao codificar.
    resposta = client.call("POST", f"/api/v1/casos/{caso_id}/eventos", params=ESCOPO,
                           content=json.dumps({**corpo(resultado["id"]), **invalido}),
                           headers={"Content-Type": "application/json"})
    assert_error(resposta, 422, "INVALID")
    assert store.enviados == []


def test_limites_contam_caracteres_e_aceitam_500(client):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    texto = "\U0001f9fe" * 500
    resposta = registrar(client, caso_id, resultado["id"], motivo=texto, evidencia=texto)
    assert resposta.status_code == 201, resposta.text
    assert resposta.json()["eventos"][0]["motivo"] == texto


def test_resultado_inexistente_ou_de_outro_escopo_e_o_mesmo_404(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    outra = {"baseCnpj": "00999999"}
    respostas = [ler(client, resultado["id"], **outra), ler(client, uuid.uuid4()),
                 registrar(client, caso_id, resultado["id"], params=outra), registrar(client, caso_id, str(uuid.uuid4()))]
    for resposta in respostas:
        assert_error(resposta, 404, "RESULTADO_NAO_ENCONTRADO")
        assert resposta.json()["message"] == respostas[0].json()["message"]
    assert store.enviados == []


def test_caso_que_nao_e_o_do_resultado_e_404(client, store):
    resultado = grupo_b(client)
    outro = results(client, resultado["runId"], limit=500).json()["itens"][0]
    for caso_id in (uuid.uuid4(), ler(client, outro["id"]).json()["casoId"]):
        assert_error(registrar(client, caso_id, resultado["id"]), 404, "CASO_NAO_ENCONTRADO")
    assert store.enviados == [], "nada chega à persistência"


def test_so_demonstracao(client):
    resultado = grupo_b(client)
    for resposta in (ler(client, resultado["id"], environment="homologacao"),
                     registrar(client, uuid.uuid4(), resultado["id"], params={"environment": "producao"})):
        assert_error(resposta, 422, "AMBIENTE_NAO_SUPORTADO")


def test_sem_sessao_401_e_origem_alheia_403(client, store):
    resultado = grupo_b(client)
    anonimo = Client()
    assert_error(ler(anonimo, resultado["id"]), 401, "UNAUTHENTICATED")
    assert_error(registrar(anonimo, uuid.uuid4(), resultado["id"]), 401, "UNAUTHENTICATED")
    alheia = client.call("POST", f"/api/v1/casos/{uuid.uuid4()}/eventos", params=ESCOPO, json=corpo(resultado["id"]),
                         headers={"Origin": "https://outra.example"})
    assert_error(alheia, 403, "FORBIDDEN")
    assert store.enviados == []


# ---- A6: a tratativa acompanha o documento ----


def test_outra_execucao_do_mesmo_documento_mostra_o_historico(client):
    primeiro = grupo_b(client)
    caso_id = ler(client, primeiro["id"]).json()["casoId"]
    registrar(client, caso_id, primeiro["id"])
    segundo = grupo_b(client, manifesto={**fx.entrada()["manifesto"], "corte": "2027-03-10T12:00:00Z"})
    assert segundo["runId"] != primeiro["runId"]
    dados = ler(client, segundo["id"]).json()
    assert (dados["casoId"], dados["revisao"]) == (caso_id, 1)
    assert dados["eventos"][0]["runId"] == primeiro["runId"]
    seguinte = registrar(client, caso_id, segundo["id"], revisaoEsperada=1).json()
    assert [e["runId"] for e in seguinte["eventos"]] == [primeiro["runId"], segundo["runId"]]


def test_cada_campo_da_identidade_muda_o_caso():
    from cbs.tratativas import IdentidadeCaso, id_do_caso

    base = {"environment": "demo", "baseCnpj": fx.BASE, "evidenceKind": "SINTETICA_SOFTWARE", "pa": "2027-01",
            "natureza": "DEBITO", "modelo": "55", "origem": "0", "chave": "1" * 44, "metrica": "DEBITO_APURADO"}
    # Vetor fixo: trocar o namespace ou a forma canônica desligaria o histórico já gravado.
    assert str(id_do_caso(IdentidadeCaso(**base))) == "51abb9e6-53f7-5aae-b8a7-903f3442ba30"
    trocas = {"baseCnpj": "00999999", "evidenceKind": "DADOS_GRAVADOS", "pa": "2027-02", "natureza": "CREDITO",
              "modelo": "57", "origem": "1", "chave": "2" * 44, "metrica": "OUTRA"}
    casos = {id_do_caso(IdentidadeCaso(**{**base, campo: valor})) for campo, valor in trocas.items()}
    assert len(casos | {id_do_caso(IdentidadeCaso(**base))}) == len(trocas) + 1


# ---- Falhas e log ----


def test_persistencia_fora_e_503_sem_detalhe(client, store):
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    for falha in (PersistenceError("detalhe-interno"), Conflict("OUTRO"), Rejected("OUTRO")):
        store.falha = falha
        resposta = registrar(client, caso_id, resultado["id"])
        assert_error(resposta, 503, "SERVICE_UNAVAILABLE")
        assert "detalhe" not in resposta.text and "OUTRO" not in resposta.text
    store.falha = NotFound()
    assert_error(registrar(client, caso_id, resultado["id"]), 404, "RESULTADO_NAO_ENCONTRADO")
    store.runs_down = True
    assert_error(ler(client, resultado["id"]), 503, "SERVICE_UNAVAILABLE")


def test_resposta_incoerente_da_persistencia_e_503(client, store, monkeypatch):
    resultado = grupo_b(client)
    atual = asyncio.run(store.get_tratativa(resultado["id"], environment="demo", base_cnpj=fx.BASE))
    incoerentes = [
        {**atual, "casoId": str(uuid.uuid4())},  # caso gravado com identificador que não é o do documento
        {**atual, "identidade": {**atual["identidade"], "chave": 1}},
        {"eventos": []},
    ]
    for resposta in incoerentes:
        async def trocada(*_args, _resposta=resposta):
            return _resposta

        monkeypatch.setattr(store, "get_tratativa", trocada)
        assert_error(ler(client, resultado["id"]), 503, "SERVICE_UNAVAILABLE")


def test_motivo_e_evidencia_nunca_vao_ao_log(client, store, caplog):
    segredo = "texto-sintetico-que-nao-pode-ir-ao-log"
    resultado = grupo_b(client)
    caso_id = ler(client, resultado["id"]).json()["casoId"]
    with caplog.at_level(logging.DEBUG):
        registrar(client, caso_id, resultado["id"], motivo=segredo, evidencia=segredo)
        registrar(client, caso_id, resultado["id"], motivo=segredo, evidencia=segredo)
        registrar(client, caso_id, resultado["id"], motivo=segredo * 20)
        store.falha = PersistenceError("fora")
        registrar(client, caso_id, resultado["id"], motivo=segredo, evidencia=segredo)
    assert len(store.enviados) == 3 and segredo not in caplog.text


def test_cliente_interno_usa_as_rotas_e_o_correlation():
    vistos: list[httpx.Request] = []

    def responder(request: httpx.Request) -> httpx.Response:
        vistos.append(request)
        return httpx.Response(201 if request.method == "POST" else 200, json={"ok": True})

    interno = Persistence("http://interno", "t" * 32, httpx.MockTransport(responder))
    resultado = uuid.uuid4()
    assert asyncio.run(interno.get_tratativa(resultado, "demo", fx.BASE)) == {"ok": True}
    assert asyncio.run(interno.create_tratativa_evento({"motivo": MOTIVO})) == {"ok": True}
    assert [(r.method, r.url.path) for r in vistos] == [
        ("GET", f"/internal/v1/reconciliation-findings/{resultado}/tratativa"),
        ("POST", "/internal/v1/tratativa-eventos")]
    assert dict(vistos[0].url.params) == ESCOPO
    assert json.loads(vistos[1].content) == {"motivo": MOTIVO}
