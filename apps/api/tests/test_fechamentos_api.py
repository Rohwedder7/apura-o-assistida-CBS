"""SPEC 04D-3 (ADR 023) · fechamento de uma execução: bloqueios, ressalvas, registro único, relatório parcial e acesso.

A persistência é um fake em memória que espelha apps/persistence/src/fechamentos.ts. Travas, envios simultâneos, imutabilidade
e guardas do banco ficam em apps/persistence/test/fechamentos.db.test.mjs. Somente dados sintéticos.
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
from test_conciliacao_rotas import assert_error, body, post, results
from test_tratativas_api import SENHA, TratativaStore

from cbs import auth
from cbs.main import app
from cbs.persistence import Conflict, NotFound, Persistence, PersistenceError, get_persistence

ESCOPO = {"environment": "demo", "baseCnpj": fx.BASE}
EXCECOES = ("DIVERGENTE", "DENTRO_DA_TOLERANCIA", "SO_RECEITA", "SO_SAP")
SEM_COMPARACAO = ("COBERTURA_PENDENTE", "AMBIGUO", "NAO_COMPARAVEL")
MOTIVO = "Diferenças conferidas na nota sintética"
SEM_LADO = {"comprovada": False, "grupos": []}
COM_LADO = {"comprovada": True, "grupos": []}


class FechamentoStore(TratativaStore):
    """Mesma semântica do serviço: cobertura gravada uma vez, última revisão de cada documento e um fechamento por run."""

    def __init__(self) -> None:
        super().__init__()
        self.estrito = True
        self.coberturas: dict[str, bool] = {}
        self.fechamentos: dict[str, dict[str, Any]] = {}
        self.fechados: list[dict[str, Any]] = []
        self.falha_fechamento: Exception | None = None

    async def create_reconciliation_run(self, body, correlation_id=None):
        run = await super().create_reconciliation_run(body, correlation_id)
        self.coberturas.setdefault(run.id, body["coberturaComprovada"])
        return run

    def _aceite(self, eventos, revisao):
        proposta, aceite = eventos[revisao - 2: revisao]
        return {"propostaPor": proposta["autorNome"], "justificativa": proposta["motivo"], "evidencia": proposta["evidencia"],
                "aceitaPor": aceite["autorNome"], "parecer": aceite["motivo"], "aceitaEm": aceite["ocorridoEm"],
                **{campo: aceite[campo] for campo in ("rfb", "sap", "delta")}}

    async def get_fechamento(self, run_id, environment, base_cnpj):
        run = self._run(run_id, environment, base_cnpj)
        fechamento = self.fechamentos.get(run["id"])
        congeladas = {r["findingId"]: r["revisao"] for r in fechamento["ressalvas"]} if fechamento else {}
        itens = self.findings[run["id"]]
        excecoes = []
        for item in [i for i in itens if i["status"] in EXCECOES][:201]:
            lido = await self.get_tratativa(item["id"], environment, base_cnpj)
            eventos = lido["eventos"]
            revisao = congeladas.get(item["id"], len(eventos))
            aceita = bool(revisao) and eventos[revisao - 1]["situacao"] == "ACEITA"
            excecoes.append({
                "findingId": item["id"], "casoId": lido["casoId"], "revisao": revisao,
                **{campo: item[campo] for campo in ("ordinal", "chave", "status", "rfb", "sap", "delta")},
                "aceite": self._aceite(eventos, revisao) if aceita else None})
        return {
            "runId": run["id"], "resultHash": run["resultHash"], "coberturaComprovada": self.coberturas.get(run["id"]),
            "coberturaPendente": sum(i["status"] == "COBERTURA_PENDENTE" for i in itens),
            "semComparacao": sum(i["status"] in SEM_COMPARACAO for i in itens),
            "totalExcecoes": sum(i["status"] in EXCECOES for i in itens), "excecoes": excecoes,
            "fechamento": None if fechamento is None else {
                campo: fechamento[campo] for campo in ("situacao", "motivo", "autorNome", "fechadoEm")}}

    async def create_fechamento(self, run_id, fechamento):
        self.fechados.append(copy.deepcopy(fechamento))
        if self.falha_fechamento:
            raise self.falha_fechamento
        run = self._run(run_id, fechamento["environment"], fechamento["baseCnpj"])
        if run["id"] in self.fechamentos:
            raise Conflict("EXECUCAO_JA_FECHADA")
        self.fechamentos[run["id"]] = {**fechamento, "fechadoEm": "2027-02-11T09:30:00.123456Z"}
        return await self.get_fechamento(run_id, fechamento["environment"], fechamento["baseCnpj"])


@pytest.fixture
def store():
    fake = FechamentoStore()
    app.dependency_overrides[get_persistence] = lambda: fake
    auth.limiter.failures.clear()
    yield fake
    app.dependency_overrides.clear()


@pytest.fixture
def client(store):
    http = Client()
    assert register(http).status_code == 201
    return http


@pytest.fixture
def pessoa(client, store):
    def criar(nome: str, papel: str | None = "OPERACAO") -> Client:
        email = f"{nome.lower()}@exemplo.test"
        criado = client.call("POST", "/api/users", json={"name": nome, "email": email, "password": SENHA, "role": "OPERADOR"})
        assert criado.status_code == 201, criado.text
        store.vinculos[criado.json()["id"]] = {} if papel is None else {fx.BASE: papel}
        http = Client()
        assert http.call("POST", "/api/auth/login", json={"email": email, "password": SENHA}).status_code == 200
        return http

    return criar


def executar(http, **overrides) -> str:
    resposta = post(http, body(**overrides))
    assert resposta.status_code in (200, 201), resposta.text
    return resposta.json()["runId"]


def itens(http, run_id) -> list[dict[str, Any]]:
    return results(http, run_id, limit=500).json()["itens"]


def ler(http, run_id, **params):
    return http.call("GET", f"/api/v1/conciliacoes/{run_id}/revisoes", params={**ESCOPO, **params})


def fechar(http, run_id, versao=None, params=None, **overrides):
    versao = versao or ler(http, run_id).json().get("versao", "0" * 64)
    return http.call("POST", f"/api/v1/conciliacoes/{run_id}/revisoes", params={**ESCOPO, **(params or {})},
                     json={"motivo": MOTIVO, "versaoEsperada": versao, **overrides})


def registrar(http, resultado_id, tipo, motivo, evidencia=None):
    caso = http.call("GET", f"/api/v1/resultados/{resultado_id}/caso", params=ESCOPO).json()
    resposta = http.call("POST", f"/api/v1/casos/{caso['casoId']}/eventos", params=ESCOPO, json={
        "resultadoId": resultado_id, "revisaoEsperada": caso["revisao"], "tipo": tipo, "motivo": motivo, "evidencia": evidencia})
    assert resposta.status_code == 201, resposta.text


def aceitar(autora, revisora, *resultados):
    for resultado in resultados:
        registrar(autora, resultado["id"], "PROPOSTA", "Arredondamento do emissor", "Chamado 1")
        registrar(revisora, resultado["id"], "ACEITE", "Conferido")


def codigos(dados) -> dict[str, int | None]:
    return {b["codigo"]: b["quantidade"] for b in dados["bloqueios"]}


def so_conciliados() -> dict[str, Any]:
    """Só os documentos A e E do caso A-E, que conciliam."""
    entrada = fx.entrada()
    chaves = {fx.KEYS["A"], fx.KEYS["E"]}
    return {lado: [i for i in entrada[lado] if i["chave"] in chaves] for lado in ("rfb", "sap")}


# ---- Leitura e pendências ----


def test_caso_a_e_comeca_aberto_com_tres_pendencias(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana)
    resposta = ler(ana, run_id)
    assert resposta.status_code == 200, resposta.text
    dados = resposta.json()
    assert dados == {
        "runId": run_id, "hashResultado": store.runs[run_id]["resultHash"], "aprovacaoFiscal": "NAO_APROVADA",
        "situacao": "ABERTA", "relatorioParcial": False, "podeFechar": False, "versao": dados["versao"],
        "bloqueios": [{"codigo": "PENDENCIAS_SEM_ACEITE", "quantidade": 3}], "ressalvas": [], "fechamento": None}
    assert len(dados["versao"]) == 64
    assert ler(ana, run_id).json() == dados
    recusa = fechar(ana, run_id)
    assert_error(recusa, 409, "FECHAMENTO_BLOQUEADO")
    assert store.fechados == [] and store.fechamentos == {}


def test_aceitar_as_diferencas_libera_e_fecha_com_ressalvas(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = executar(ana)
    calculo = (copy.deepcopy(store.runs), copy.deepcopy(store.findings))
    b, c, d = itens(ana, run_id)[1:4]
    aceitar(ana, bruno, b, c)
    # Uma proposta ainda sem aceite continua pendente.
    registrar(ana, d["id"], "PROPOSTA", "Cancelada", "Chamado 2")
    parcial = ler(ana, run_id).json()
    assert codigos(parcial) == {"PENDENCIAS_SEM_ACEITE": 1} and len(parcial["ressalvas"]) == 2
    registrar(bruno, d["id"], "ACEITE", "Conferido")
    pronto = ler(ana, run_id).json()
    assert (pronto["bloqueios"], pronto["podeFechar"], pronto["situacao"]) == ([], True, "ABERTA")
    assert pronto["versao"] != parcial["versao"]

    resposta = fechar(ana, run_id, motivo="  Conferido\npelo Fiscal  ")
    assert resposta.status_code == 201, resposta.text
    dados = resposta.json()
    assert (dados["situacao"], dados["podeFechar"], dados["bloqueios"]) == ("FECHADA_COM_RESSALVAS", False, [])
    assert dados["fechamento"] == {"motivo": "Conferido\npelo Fiscal", "autorNome": "Ana",
                                   "fechadoEm": "2027-02-11T09:30:00.123456Z"}
    assert dados["aprovacaoFiscal"] == "NAO_APROVADA"
    assert [(r["rfb"], r["sap"], r["delta"]) for r in dados["ressalvas"]] == [
        ("80.00", "80.10", "0.10"), (None, "35.00", None), ("50.00", None, None)]
    assert dados["ressalvas"][0] == {
        "resultadoId": b["id"], "ordinal": 2, "chave": fx.KEYS["B"], "status": "DIVERGENTE", "rfb": "80.00", "sap": "80.10",
        "delta": "0.10", "propostaPor": "Ana", "justificativa": "Arredondamento do emissor", "evidencia": "Chamado 1",
        "aceitaPor": "Bruno", "parecer": "Conferido", "aceitaEm": dados["ressalvas"][0]["aceitaEm"]}
    assert ler(bruno, run_id).json() == dados
    assert (store.runs, store.findings) == calculo, "valor, status e hashes do run intactos"

    autor = ana.call("GET", "/api/auth/me").json()["id"]
    [enviado] = store.fechados
    casos = {i: caso for i, caso in ((r["findingId"], r["casoId"]) for r in enviado["ressalvas"])}
    assert enviado == {
        "environment": "demo", "baseCnpj": fx.BASE, "resultHash": store.runs[run_id]["resultHash"],
        "situacao": "FECHADA_COM_RESSALVAS", "motivo": "Conferido\npelo Fiscal", "autorId": autor, "autorNome": "Ana",
        "ressalvas": [{"findingId": i["id"], "casoId": casos[i["id"]], "revisao": 2} for i in (b, c, d)]}
    assert set(casos.values()) == set(store.casos)
    assert "autorId" not in json.dumps(dados) and autor not in json.dumps(dados)


def test_reabrir_depois_nao_muda_o_fechamento(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = executar(ana)
    b, c, d = itens(ana, run_id)[1:4]
    aceitar(ana, bruno, b, c, d)
    fechado = fechar(ana, run_id).json()
    registrar(ana, b["id"], "REABERTURA", "Chegou outra nota")
    assert ler(ana, run_id).json() == fechado
    # Outra execução do mesmo documento segue aberta e vê a tratativa reaberta.
    outra = executar(ana, manifesto={**fx.entrada()["manifesto"], "corte": "2027-03-10T12:00:00Z"})
    assert outra != run_id
    assert codigos(ler(ana, outra).json()) == {"PENDENCIAS_SEM_ACEITE": 1}
    assert ler(ana, run_id).json() == fechado


def test_tudo_conciliado_fecha_sem_ressalva(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    antes = ler(ana, run_id).json()
    assert (antes["podeFechar"], antes["bloqueios"], antes["ressalvas"]) == (True, [], [])
    dados = fechar(ana, run_id).json()
    assert (dados["situacao"], dados["ressalvas"]) == ("FECHADA", [])
    assert store.fechados[0]["situacao"] == "FECHADA" and store.fechados[0]["ressalvas"] == []


# ---- Cobertura e relatório parcial ----


@pytest.mark.parametrize("cobertura", [
    {"rfb": SEM_LADO, "sap": COM_LADO}, {"rfb": COM_LADO, "sap": SEM_LADO},
    {"rfb": COM_LADO, "sap": {"comprovada": True, "grupos": [{"identidade": fx.identidade("A"), "comprovada": False}]}},
], ids=["receita", "sap", "grupo"])
def test_cobertura_nao_comprovada_bloqueia_mesmo_com_tudo_conciliado(client, store, pessoa, cobertura):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados(), cobertura=cobertura)
    dados = ler(ana, run_id).json()
    assert (dados["relatorioParcial"], dados["podeFechar"]) == (True, False)
    assert codigos(dados) == {"COBERTURA_INSUFICIENTE": None}
    assert_error(fechar(ana, run_id), 409, "FECHAMENTO_BLOQUEADO")
    assert store.fechados == []


def test_cobertura_insuficiente_bloqueia_tambem_a_ressalva(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    entrada = fx.entrada()
    chave = fx.KEYS["B"]
    run_id = executar(ana, rfb=[i for i in entrada["rfb"] if i["chave"] == chave],
                      sap=[i for i in entrada["sap"] if i["chave"] == chave], cobertura={"rfb": COM_LADO, "sap": SEM_LADO})
    aceitar(ana, bruno, itens(ana, run_id)[0])
    dados = ler(ana, run_id).json()
    assert codigos(dados) == {"COBERTURA_INSUFICIENTE": None} and len(dados["ressalvas"]) == 1
    assert_error(fechar(ana, run_id), 409, "FECHAMENTO_BLOQUEADO")
    assert store.fechados == []


def test_cobertura_pendente_e_sem_comparacao_e_relatorio_parcial(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, cobertura={"rfb": SEM_LADO, "sap": SEM_LADO})
    dados = ler(ana, run_id).json()
    assert dados["relatorioParcial"] is True
    assert codigos(dados) == {"COBERTURA_INSUFICIENTE": None, "RESULTADOS_SEM_COMPARACAO": 2, "PENDENCIAS_SEM_ACEITE": 1}


@pytest.mark.parametrize(("status", "parcial"), [("COBERTURA_PENDENTE", True), ("AMBIGUO", False), ("NAO_COMPARAVEL", False)])
def test_resultado_sem_comparacao_bloqueia(client, store, pessoa, status, parcial):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    store.findings[run_id][0]["status"] = status
    dados = ler(ana, run_id).json()
    assert codigos(dados) == {"RESULTADOS_SEM_COMPARACAO": 1}
    assert (dados["relatorioParcial"], dados["podeFechar"]) == (parcial, False)
    assert_error(fechar(ana, run_id), 409, "FECHAMENTO_BLOQUEADO")


def test_run_anterior_sem_cobertura_registrada_bloqueia_ate_executar_de_novo(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    store.coberturas.clear()
    dados = ler(ana, run_id).json()
    assert codigos(dados) == {"COBERTURA_NAO_REGISTRADA": None} and dados["relatorioParcial"] is True
    assert_error(fechar(ana, run_id), 409, "FECHAMENTO_BLOQUEADO")
    assert executar(ana, **so_conciliados()) == run_id, "a mesma evidência devolve a mesma execução"
    assert ler(ana, run_id).json()["podeFechar"] is True


# ---- Valores do aceite e limite ----


@pytest.mark.parametrize(("letra", "trocados", "bloqueia"), [
    ("B", {"sap": "80.20", "delta": "0.20"}, True), ("B", {"rfb": None}, True), ("B", {"delta": None}, True),
    # C só existe no SAP: ausência na Receita não é zero.
    ("C", {"rfb": "0.00"}, True), ("B", {"delta": "00.10"}, False), ("B", {}, False),
], ids=str)
def test_aceite_com_outros_valores_nao_vale(client, store, pessoa, letra, trocados, bloqueia):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    primeira = executar(ana)
    b, c, d = itens(ana, primeira)[1:4]
    aceitar(ana, bruno, b, c, d)
    outra = executar(ana, manifesto={**fx.entrada()["manifesto"], "corte": "2027-03-10T12:00:00Z"})
    caso = next(caso for caso in store.casos.values() if caso["identidade"]["chave"] == fx.KEYS[letra])
    caso["eventos"][-1].update(trocados)
    dados = ler(ana, outra).json()
    assert codigos(dados) == ({"PENDENCIAS_SEM_ACEITE": 1} if bloqueia else {})
    assert len(dados["ressalvas"]) == (2 if bloqueia else 3)
    resposta = fechar(ana, outra)
    assert resposta.status_code == (409 if bloqueia else 201)


@pytest.mark.parametrize(("total", "bloqueios"), [
    (200, {"PENDENCIAS_SEM_ACEITE": 199}), (201, {"LIMITE_RESSALVAS": 201})])
def test_limite_de_200_ressalvas(client, store, pessoa, total, bloqueios):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = executar(ana)
    b = itens(ana, run_id)[1]
    aceitar(ana, bruno, b)
    modelo = store.findings[run_id][1]
    store.findings[run_id] = [modelo, *({**modelo, "id": str(uuid.uuid4()), "ordinal": n, "chave": f"{n:044d}"}
                                        for n in range(3, total + 2))]
    assert codigos(ler(ana, run_id).json()) == bloqueios
    assert_error(fechar(ana, run_id), 409, "FECHAMENTO_BLOQUEADO")


# ---- Conflito ----


def test_tratativa_que_mudou_depois_da_leitura_e_conflito(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = executar(ana)
    b, c, d = itens(ana, run_id)[1:4]
    aceitar(ana, bruno, b, c, d)
    vista = ler(ana, run_id).json()["versao"]
    registrar(bruno, b["id"], "REABERTURA", "Chegou outra nota")
    recusa = fechar(ana, run_id, versao=vista)
    assert_error(recusa, 409, "FECHAMENTO_CONFLITANTE")
    assert recusa.json()["message"] == "A tratativa mudou depois que você abriu esta tela. Recarregue e confira."
    # Reaberta, reproposta e aceita: os valores são os mesmos, mas é outra revisão.
    aceitar(ana, bruno, b)
    assert_error(fechar(ana, run_id, versao=vista), 409, "FECHAMENTO_CONFLITANTE")
    assert store.fechados == []
    assert fechar(ana, run_id).status_code == 201


def test_recusas_da_persistencia_no_envio(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    for codigo in ("FECHAMENTO_CONFLITANTE", "EXECUCAO_JA_FECHADA"):
        store.falha_fechamento = Conflict(codigo)
        assert_error(fechar(ana, run_id), 409, codigo)
    for falha in (Conflict("OUTRO"), PersistenceError("detalhe interno")):
        store.falha_fechamento = falha
        resposta = fechar(ana, run_id)
        assert_error(resposta, 503, "SERVICE_UNAVAILABLE")
        assert "detalhe" not in resposta.text and MOTIVO not in resposta.text


def test_execucao_fechada_nao_fecha_de_novo(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    vista = ler(ana, run_id).json()["versao"]
    assert fechar(ana, run_id, versao=vista).status_code == 201
    recusa = fechar(ana, run_id, versao=vista)
    assert_error(recusa, 409, "EXECUCAO_JA_FECHADA")
    assert recusa.json()["message"] == "Esta execução já foi fechada."
    assert len(store.fechados) == 1


# ---- Acesso, escopo e corpo ----


def test_fecha_so_quem_tem_operacao_concedida(client, store, pessoa):
    run_id = executar(client, **so_conciliados())
    livre, leitora = pessoa("Livre", None), pessoa("Leitora", "LEITURA")
    for http in (livre, leitora):
        dados = ler(http, run_id).json()
        assert (dados["podeFechar"], dados["bloqueios"], dados["situacao"]) == (False, [], "ABERTA")
    recusa = fechar(livre, run_id)
    assert_error(recusa, 403, "FECHAMENTO_SEM_VINCULO")
    assert recusa.json()["message"] == "Para fechar, é preciso ter acesso de Operação concedido nesta empresa."
    assert_error(fechar(leitora, run_id), 403, "FORBIDDEN")
    assert store.fechados == []


def test_execucao_inexistente_ou_de_outro_escopo_e_o_mesmo_404(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    store.vinculos[ana.call("GET", "/api/auth/me").json()["id"]]["00999999"] = "OPERACAO"
    outra = {"baseCnpj": "00999999"}
    respostas = [ler(ana, run_id, **outra), ler(ana, uuid.uuid4()), fechar(ana, run_id, versao="0" * 64, params=outra),
                 fechar(ana, uuid.uuid4())]
    for resposta in respostas:
        assert_error(resposta, 404, "CONCILIACAO_NAO_ENCONTRADA")
        assert resposta.json()["message"] == respostas[0].json()["message"]
    assert store.fechados == []


def test_so_demonstracao_e_com_sessao(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    for resposta in (ler(ana, run_id, environment="homologacao"),
                     fechar(ana, run_id, params={"environment": "producao"})):
        assert_error(resposta, 422, "AMBIENTE_NAO_SUPORTADO")
    anonimo = Client()
    assert_error(ler(anonimo, run_id), 401, "UNAUTHENTICATED")
    assert_error(fechar(anonimo, run_id, versao="0" * 64), 401, "UNAUTHENTICATED")
    alheia = ana.call("POST", f"/api/v1/conciliacoes/{run_id}/revisoes", params=ESCOPO,
                      json={"motivo": MOTIVO, "versaoEsperada": "0" * 64}, headers={"Origin": "https://outra.example"})
    assert_error(alheia, 403, "FORBIDDEN")
    assert store.fechados == []


@pytest.mark.parametrize("invalido", [
    {"motivo": ""}, {"motivo": " \n "}, {"motivo": "a" * 501}, {"motivo": None}, {"motivo": 1}, {"motivo": "a\x00b"},
    {"versaoEsperada": None}, {"versaoEsperada": "0" * 63}, {"versaoEsperada": "G" * 64}, {"autorId": str(uuid.uuid4())},
    {"situacao": "FECHADA"}, {"ressalvas": []},
], ids=lambda v: str(v)[:40])
def test_corpo_invalido_e_422_sem_gravar(client, store, pessoa, invalido):
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    assert_error(fechar(ana, run_id, **invalido), 422, "INVALID")
    assert store.fechados == []


def test_motivo_conta_caracteres_e_nao_vai_a_log(client, store, pessoa, caplog):
    caplog.set_level(logging.DEBUG)
    ana = pessoa("Ana")
    run_id = executar(ana, **so_conciliados())
    store.falha_fechamento = PersistenceError("fora")
    segredo = "motivo-que-nao-pode-ir-a-log"
    assert fechar(ana, run_id, motivo=segredo).status_code == 503
    store.falha_fechamento = None
    texto = "\U0001f9fe" * 500
    assert fechar(ana, run_id, motivo=texto).json()["fechamento"]["motivo"] == texto
    assert segredo not in caplog.text and texto not in caplog.text


# ---- Contrato com a persistência ----


@pytest.mark.parametrize("estragar", [
    lambda d: d.pop("coberturaComprovada"), lambda d: d.update(coberturaComprovada="true"),
    lambda d: d["excecoes"][0].update(delta=0.1), lambda d: d.update(resultHash="x"), lambda d: d.update(runId=str(uuid.uuid4())),
    lambda d: d["excecoes"].pop(),
], ids=["sem cobertura", "cobertura em texto", "valor numérico", "hash", "outro run", "exceção a menos"])
def test_resposta_fora_do_contrato_e_503(client, store, pessoa, monkeypatch, estragar):
    ana = pessoa("Ana")
    run_id = executar(ana)
    original = store.get_fechamento

    async def torto(*args):
        dados = await original(*args)
        estragar(dados)
        return dados

    monkeypatch.setattr(store, "get_fechamento", torto)
    assert_error(ler(ana, run_id), 503, "SERVICE_UNAVAILABLE")


def test_cliente_da_persistencia_usa_as_rotas_internas():
    pedidos: list[httpx.Request] = []

    def responder(request: httpx.Request) -> httpx.Response:
        pedidos.append(request)
        if request.url.params.get("baseCnpj") == "00999999":
            return httpx.Response(404, json={"code": "NOT_FOUND"})
        return httpx.Response(409 if request.method == "POST" else 200, json={"code": "EXECUCAO_JA_FECHADA"})

    loja = Persistence("http://persistencia", "t" * 32, transport=httpx.MockTransport(responder))
    run_id = uuid.uuid4()
    asyncio.run(loja.get_fechamento(run_id, "demo", fx.BASE))
    with pytest.raises(NotFound):
        asyncio.run(loja.get_fechamento(run_id, "demo", "00999999"))
    with pytest.raises(Conflict) as conflito:
        asyncio.run(loja.create_fechamento(run_id, {"motivo": MOTIVO}))
    assert conflito.value.code == "EXECUCAO_JA_FECHADA"
    caminho = f"/internal/v1/reconciliation-runs/{run_id}/fechamento"
    assert [(p.method, p.url.path) for p in pedidos] == [("GET", caminho), ("GET", caminho), ("POST", caminho)]
    assert dict(pedidos[0].url.params) == ESCOPO and json.loads(pedidos[2].content) == {"motivo": MOTIVO}
