"""SPEC 05B-1 · GET /api/v1/conciliacoes/{run_id}/exportacao: arquivo, tratativa, situação, acesso, conferência e auditoria.

A persistência é o fake do fechamento (test_fechamentos_api.py). Tipos de célula e conferência ficam em test_dossie.py.
Somente dados sintéticos.
"""
import copy
import io
import json
import logging
import uuid
from decimal import Decimal

import fixtures_motor as fx
import openpyxl
import pytest
import test_fechamentos_api as base
from test_auth_companies import Client
from test_conciliacao_rotas import assert_error, results

from cbs.persistence import NotFound, PersistenceError

store, client, pessoa = base.store, base.client, base.pessoa
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MODELO = "/api/v1/conciliacoes/{run_id}/exportacao"
NAO = "Não informado"


def exportar(http, run_id, **params):
    return http.call("GET", f"/api/v1/conciliacoes/{run_id}/exportacao", params={**base.ESCOPO, **params})


def abrir(resposta):
    assert resposta.status_code == 200, resposta.text
    return openpyxl.load_workbook(io.BytesIO(resposta.content))


def linhas(livro, aba):
    cabecalho, *corpo = livro[aba].iter_rows(values_only=True)
    return [dict(zip(cabecalho, linha, strict=True)) for linha in corpo]


def contexto(livro):
    return {linha["Campo"]: linha["Valor"] for linha in linhas(livro, "Contexto")}


def tratativas(livro):
    return [linha["Tratativa"] for linha in linhas(livro, "Resultados")]


def exportacoes(store):
    return [evento for evento in store.auditoria if evento["acao"] == "EXPORTACAO"]


def sem_arquivo(resposta, status, codigo):
    assert_error(resposta, status, codigo)
    assert "content-disposition" not in resposta.headers


# ---- Arquivo ----


def test_exporta_a_execucao_inteira_e_nao_muda_o_calculo(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    antes = (copy.deepcopy(store.runs), copy.deepcopy(store.findings), copy.deepcopy(store.casos))
    resposta = exportar(ana, run_id)
    livro = abrir(resposta)
    assert resposta.headers["content-type"] == XLSX
    assert resposta.headers["content-disposition"] == f'attachment; filename="execucao-2027-01-{run_id[:8]}.xlsx"'
    assert resposta.headers["cache-control"] == "no-store" and resposta.headers["x-content-type-options"] == "nosniff"
    assert resposta.headers["x-correlation-id"]
    assert (len(linhas(livro, "Resultados")), len(linhas(livro, "Itens"))) == (5, 9)
    ctx = contexto(livro)
    assert [ctx[c] for c in ("Total SAP comparável", "Total Receita comparável", "Diferença (SAP − Receita)")] == [
        235.10, 250, -14.90]
    assert (ctx["Execução"], ctx["Hash do resultado"], ctx["Gerado por"]) == (
        run_id, store.runs[run_id]["resultHash"], "Ana")
    assert (store.runs, store.findings, store.casos) == antes and store.fechados == []
    autor = ana.call("GET", "/api/auth/me").json()["id"]
    assert exportacoes(store) == [{
        "userId": autor, "acao": "EXPORTACAO", "environment": "demo", "baseCnpj": fx.BASE, "recurso": MODELO,
        "formato": "xlsx", "resultado": "SUCESSO", "correlationId": resposta.headers["x-correlation-id"]}]
    assert run_id not in json.dumps(exportacoes(store))


def test_le_todas_as_paginas(client, store, pessoa, monkeypatch):
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    original, pedidos = store.list_reconciliation_findings, []

    async def de_duas(*args, after_ordinal, limit):
        pedidos.append((after_ordinal, limit))
        return await original(*args, after_ordinal=after_ordinal, limit=2)

    monkeypatch.setattr(store, "list_reconciliation_findings", de_duas)
    assert [linha["Ordinal"] for linha in linhas(abrir(exportar(ana, run_id)), "Resultados")] == [1, 2, 3, 4, 5]
    assert pedidos == [(0, 500), (2, 500), (4, 500)]


# ---- Tratativa e fechamento ----


def test_so_o_aceite_valido_aparece(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = base.executar(ana)
    b, c, d = base.itens(ana, run_id)[1:4]
    base.aceitar(ana, bruno, b)
    base.registrar(ana, c["id"], "PROPOSTA", "proposta-pendente", "chamado-pendente")
    caso = ana.call("GET", f"/api/v1/resultados/{d['id']}/caso", params=base.ESCOPO).json()["casoId"]
    analise = ana.call("POST", f"/api/v1/casos/{caso}/eventos", params=base.ESCOPO, json={
        "resultadoId": d["id"], "revisaoEsperada": 0, "tipo": "ANALISE", "situacao": "EM_ANALISE", "motivo": "anotacao-interna"})
    assert analise.status_code == 201, analise.text
    livro = abrir(exportar(ana, run_id))
    assert tratativas(livro) == ["Não se aplica", "Aceita", "Sem aceite", "Sem aceite", "Não se aplica"]
    _, linha_b, linha_c, linha_d, _ = linhas(livro, "Resultados")
    assert (linha_b["SAP − Receita"], linha_b["Proposta por"], linha_b["Justificativa"], linha_b["Evidência"],
            linha_b["Aceita por"], linha_b["Parecer"]) == (
        0.10, "Ana", "Arredondamento do emissor", "Chamado 1", "Bruno", "Conferido")
    assert (linha_c["Justificativa"], linha_d["Justificativa"]) == (NAO, NAO)
    tudo = str([list(folha.iter_rows(values_only=True)) for folha in livro])
    for fora in ("proposta-pendente", "chamado-pendente", "anotacao-interna"):
        assert fora not in tudo


def test_aceite_de_outro_valor_nao_aparece(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = base.executar(ana)
    base.aceitar(ana, bruno, base.itens(ana, run_id)[1])
    [caso] = store.casos.values()
    caso["eventos"][-1].update(sap="80.20", delta="0.20")
    livro = abrir(exportar(ana, run_id))
    assert tratativas(livro)[1] == "Sem aceite" and linhas(livro, "Resultados")[1]["Justificativa"] == NAO


def test_execucao_fechada_usa_as_revisoes_congeladas(client, store, pessoa):
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = base.executar(ana)
    b, c, d = base.itens(ana, run_id)[1:4]
    base.aceitar(ana, bruno, b, c, d)
    aberta = contexto(abrir(exportar(ana, run_id)))
    assert (aberta["Situação do fechamento"], aberta["Fechada por"]) == ("Aberta", NAO)
    assert base.fechar(ana, run_id).status_code == 201
    base.registrar(ana, b["id"], "REABERTURA", "Chegou outra nota")
    livro = abrir(exportar(ana, run_id))
    ctx = contexto(livro)
    assert [ctx[campo] for campo in ("Situação do fechamento", "Motivo do fechamento", "Fechada por", "Fechada em")] == [
        "Fechada com ressalvas", base.MOTIVO, "Ana", "2027-02-11T09:30:00.123456Z"]
    assert ctx["Versão das tratativas"] == base.ler(ana, run_id).json()["versao"]
    assert tratativas(livro)[1:4] == ["Aceita"] * 3
    assert linhas(livro, "Resultados")[1]["Justificativa"] == "Arredondamento do emissor"


def test_sem_cobertura_declara_relatorio_parcial(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = base.executar(ana, cobertura={"rfb": base.SEM_LADO, "sap": base.SEM_LADO})
    livro = abrir(exportar(ana, run_id))
    assert contexto(livro)["Relatório parcial"] == "Sim"
    c = linhas(livro, "Resultados")[2]
    assert (c["Situação"], c["Motivo"], c["Lado observado"], c["Efeito na ponte"], c["Tratativa"]) == (
        "Cobertura pendente", "Cobertura não comprovada", "SAP", NAO, "Não se aplica")


# ---- Acesso e recusas ----


def test_leitura_exporta_e_sem_vinculo_so_na_raiz_sintetica(client, store, pessoa):
    run_id = base.executar(client)
    for http in (pessoa("Leitora", "LEITURA"), pessoa("Livre", None)):
        assert len(linhas(abrir(exportar(http, run_id)), "Resultados")) == 5
    assert len(exportacoes(store)) == 2


def test_recusas_sem_arquivo_nem_registro_de_exportacao(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    store.vinculos[ana.call("GET", "/api/auth/me").json()["id"]]["00999999"] = "OPERACAO"
    sem_arquivo(exportar(Client(), run_id), 401, "UNAUTHENTICATED")
    for resposta in (exportar(ana, uuid.uuid4()), exportar(ana, run_id, baseCnpj="00999999")):
        sem_arquivo(resposta, 404, "CONCILIACAO_NAO_ENCONTRADA")
    for resposta in (exportar(ana, "nao-uuid"), exportar(ana, run_id, baseCnpj="curta")):
        sem_arquivo(resposta, 422, "INVALID")
    sem_arquivo(exportar(ana, run_id, environment="homologacao"), 422, "AMBIENTE_NAO_SUPORTADO")
    assert exportacoes(store) == []


@pytest.mark.parametrize("total", [200, 201])
def test_limite_de_200_diferencas(client, store, pessoa, monkeypatch, total):
    """Acima do limite, a recusa vem antes de ler os resultados. São diferenças só da Receita, de 1,00 cada."""
    ana = pessoa("Ana")
    rfb = [{**fx.item("D", f"rfb-{n}", "1.00"), "chave": f"{n:044d}"} for n in range(1, total + 1)]
    run_id = base.executar(ana, rfb=rfb, sap=[])
    if total == 200:
        assert contexto(abrir(exportar(ana, run_id)))["Diferença (SAP − Receita)"] == -200
        return
    monkeypatch.setattr(store, "list_reconciliation_findings", None)
    resposta = exportar(ana, run_id)
    sem_arquivo(resposta, 422, "EXPORTACAO_JUSTIFICATIVAS_ACIMA_DO_LIMITE")
    assert "200 diferenças" in resposta.json()["message"] and resposta.json()["retryable"] is False
    assert exportacoes(store) == []


def _linha_a_menos(store, run_id):
    store.findings[run_id].pop()


def _soma_diferente(store, run_id):
    store.findings[run_id][1]["sap"] = "80.11"


@pytest.mark.parametrize("estragar", [_linha_a_menos, _soma_diferente])
def test_divergencia_da_execucao_e_503_sem_arquivo(client, store, pessoa, caplog, estragar):
    caplog.set_level(logging.WARNING, logger="cbs")
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    estragar(store, run_id)
    sem_arquivo(exportar(ana, run_id), 503, "SERVICE_UNAVAILABLE")
    assert exportacoes(store) == []
    assert "CONFERENCIA_DIVERGENTE" in caplog.text
    assert run_id not in caplog.text and fx.BASE not in caplog.text and fx.KEYS["B"] not in caplog.text


def test_auditoria_nao_gravada_e_503_sem_arquivo(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    store.auditoria_fora = True
    sem_arquivo(exportar(ana, run_id), 503, "SERVICE_UNAVAILABLE")


@pytest.mark.parametrize("leitura", ["get_reconciliation_run", "list_reconciliation_findings", "get_fechamento"])
def test_persistencia_fora_e_503_sem_arquivo(client, store, pessoa, monkeypatch, leitura):
    ana = pessoa("Ana")
    run_id = base.executar(ana)

    async def fora(*_args, **_kwargs):
        raise PersistenceError("detalhe interno")

    monkeypatch.setattr(store, leitura, fora)
    resposta = exportar(ana, run_id)
    sem_arquivo(resposta, 503, "SERVICE_UNAVAILABLE")
    assert "detalhe" not in resposta.text and exportacoes(store) == []


def test_execucao_achada_sem_o_resto_e_indisponibilidade(client, store, pessoa, monkeypatch):
    """404 depois de achar a execução é persistência sem a rota, não execução inexistente."""
    ana = pessoa("Ana")
    run_id = base.executar(ana)

    async def sumiu(*_args):
        raise NotFound()

    monkeypatch.setattr(store, "get_fechamento", sumiu)
    sem_arquivo(exportar(ana, run_id), 503, "SERVICE_UNAVAILABLE")


# ---- SPEC 05B-2 · o mesmo filtro da tela no arquivo (AT-17, AT-20) ----


def test_at20_exportar_divergente_traz_so_b_com_itens_aceite_e_somas_da_tela(client, store, pessoa):
    """Regressão principal: localizar B pela situação, justificar, aceitar por outra pessoa e exportar só B."""
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = base.executar(ana)
    tela = results(ana, run_id, situacao="DIVERGENTE").json()
    [b] = tela["itens"]
    assert b["identidade"]["chave"] == fx.KEYS["B"]
    base.aceitar(ana, bruno, b)
    resposta = exportar(ana, run_id, situacao="DIVERGENTE")
    livro = abrir(resposta)
    [linha] = linhas(livro, "Resultados")
    assert (linha["Ordinal"], linha["Situação"], linha["Chave"], linha["Receita"], linha["SAP"], linha["Efeito na ponte"],
            linha["Tratativa"], linha["Justificativa"], linha["Aceita por"]) == (
        2, "Divergente", fx.KEYS["B"], 80, 80.10, 0.10, "Aceita", "Arredondamento do emissor", "Bruno")
    assert [(item["Ordinal"], item["Item"]) for item in linhas(livro, "Itens")] == [(2, "rfb-B-1"), (2, "sap-B-1")]
    ctx = contexto(livro)
    assert ctx["Filtros"] == "Situação: Divergente"
    somas = tela["filtro"]["somas"]
    assert [ctx[f"Neste arquivo · {nome}"] for nome in ("Resultados", "Receita", "SAP", "Efeito na ponte")] == [
        tela["filtro"]["grupos"], *(float(somas[lado]) for lado in ("receita", "sap", "efeitoPonte"))]
    assert resposta.headers["content-disposition"] == (
        f'attachment; filename="execucao-2027-01-{run_id[:8]}-divergente.xlsx"')
    assert len(exportacoes(store)) == 1


def _cinco_divergentes() -> dict:
    """A, B, D, E e um documento anterior a A divergem; C é só SAP e o último concilia. De dois em dois, B abre a 2ª página."""
    entrada = fx.entrada()
    antes, depois = fx.chave(0), fx.chave(9)
    trocas = {"rfb-A-1": "101.00", "rfb-E-1": "21.00"}
    rfb = [{**item, "valor": trocas.get(item["itemId"], item["valor"])} for item in entrada["rfb"]]
    return {
        "rfb": [*rfb, {**fx.item("A", "rfb-0", "10.00"), "chave": antes}, {**fx.item("A", "rfb-9", "5.00"), "chave": depois}],
        "sap": [*entrada["sap"], fx.item("D", "sap-D-1", "49.00"), {**fx.item("A", "sap-0", "9.00"), "chave": antes},
                {**fx.item("A", "sap-9", "5.00"), "chave": depois}]}


def test_at20_do_indicador_ao_registro_da_causa_e_de_volta_a_mesma_pagina(client, store, pessoa):
    """AT-20: contagem, 2ª página do filtro, item SAP de B, causa e retorno; contagem, tabela e dossiê concordam."""
    ana, bruno = pessoa("Ana"), pessoa("Bruno")
    run_id = base.executar(ana, **_cinco_divergentes())
    badge = results(ana, run_id).json()["contagens"]["porStatus"]["DIVERGENTE"]
    assert badge == 5
    filtro = {"situacao": "DIVERGENTE", "limit": 2}
    primeira = results(ana, run_id, **filtro).json()
    cursor = primeira["proximoCursor"]
    segunda = results(ana, run_id, **filtro, cursor=cursor).json()
    terceira = results(ana, run_id, **filtro, cursor=segunda["proximoCursor"]).json()
    assert terceira["proximoCursor"] is None
    tabela = [item for pagina in (primeira, segunda, terceira) for item in pagina["itens"]]
    assert len({item["id"] for item in tabela}) == len(tabela) == badge == segunda["filtro"]["grupos"]
    assert [item["identidade"]["chave"] for item in segunda["itens"]] == [fx.KEYS["B"], fx.KEYS["D"]]

    b = segunda["itens"][0]
    url = f"/api/v1/resultados/{b['id']}"
    detalhe = ana.call("GET", url, params=base.ESCOPO).json()
    assert detalhe["linhasSap"] == [{"itemId": "sap-B-1", "valor": "80.10"}] == b["composicao"]["sap"]
    valores = {"rfb": "80.00", "sap": "80.10", "delta": "0.10"}
    for lido in (b, detalhe):
        assert lido["status"] == "DIVERGENTE" and valores.items() <= lido.items()

    causa = "Arredondamento do emissor na nota sintética"
    base.registrar(ana, b["id"], "PROPOSTA", causa, "Chamado 1")
    [evento] = ana.call("GET", f"{url}/caso", params=base.ESCOPO).json()["eventos"]
    assert evento["motivo"] == causa and valores.items() <= evento.items()
    # Voltar relê o mesmo filtro e cursor: a página inteira é a mesma, e o detalhe calculado também.
    assert results(ana, run_id, **filtro, cursor=cursor).json() == segunda
    assert ana.call("GET", url, params=base.ESCOPO).json() == detalhe

    # A causa entra no dossiê depois do aceite por outra pessoa; o aceite também não muda a página.
    base.registrar(bruno, b["id"], "ACEITE", "Conferido")
    assert results(ana, run_id, **filtro, cursor=cursor).json() == segunda
    livro = abrir(exportar(ana, run_id, situacao="DIVERGENTE"))
    dossie = linhas(livro, "Resultados")
    assert [linha["Ordinal"] for linha in dossie] == [item["ordinal"] for item in tabela]
    assert contexto(livro)["Neste arquivo · Resultados"] == badge
    for linha, item in zip(dossie, tabela, strict=True):
        assert (linha["Situação"], linha["Chave"]) == ("Divergente", item["identidade"]["chave"])
        assert [Decimal(str(linha[coluna])) for coluna in ("Receita", "SAP", "SAP − Receita")] == [
            Decimal(item[campo]) for campo in ("rfb", "sap", "delta")]
        assert linha["Justificativa"] == (causa if item["id"] == b["id"] else NAO)
    assert [item["Item"] for item in linhas(livro, "Itens") if item["Ordinal"] == b["ordinal"]] == ["rfb-B-1", "sap-B-1"]


@pytest.mark.parametrize("situacao", ["CONCILIADO", "DIVERGENTE", "SO_SAP", "SO_RECEITA"])
def test_at17_leitura_filtra_e_exporta_as_mesmas_linhas(client, store, pessoa, situacao):
    run_id = base.executar(client)
    leitora = pessoa("Leitora", "LEITURA")
    tela = results(leitora, run_id, situacao=situacao, limit=500).json()
    arquivo = linhas(abrir(exportar(leitora, run_id, situacao=situacao)), "Resultados")
    assert [linha["Ordinal"] for linha in arquivo] == [item["ordinal"] for item in tela["itens"]] != []


def test_filtro_recusado_nao_gera_arquivo_nem_registro(client, store, pessoa):
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    store.vinculos[ana.call("GET", "/api/auth/me").json()["id"]]["00999999"] = "OPERACAO"
    sem_arquivo(exportar(ana, run_id, situacao="OUTRA"), 422, "INVALID")
    sem_arquivo(exportar(ana, run_id, situacao="DIVERGENTE", baseCnpj="00999999"), 404, "CONCILIACAO_NAO_ENCONTRADA")
    assert exportacoes(store) == []


def test_filtro_sem_vinculo_com_a_raiz_e_404(client, store, pessoa):
    """Raiz fora da sintética aberta: sem vínculo, nem a tela nem o arquivo respondem."""
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    fora = {"situacao": "DIVERGENTE", "baseCnpj": "00999999"}
    for resposta in (results(ana, run_id, **fora), exportar(ana, run_id, **fora)):
        assert resposta.status_code == 404 and fx.KEYS["B"] not in resposta.text
        assert "content-disposition" not in resposta.headers
    assert exportacoes(store) == []


def test_mais_de_200_diferencas_recusa_mesmo_filtrada(client, store, pessoa):
    """D4: o limite é da execução, e não das linhas do filtro (aqui, um conciliado)."""
    ana = pessoa("Ana")
    rfb = [{**fx.item("D", f"rfb-{n}", "1.00"), "chave": f"{n:044d}"} for n in range(1, 202)]
    run_id = base.executar(ana, rfb=[*rfb, fx.item("A", "rfb-A-1", "5.00")], sap=[fx.item("A", "sap-A-1", "5.00")])
    sem_arquivo(exportar(ana, run_id, situacao="CONCILIADO"), 422, "EXPORTACAO_JUSTIFICATIVAS_ACIMA_DO_LIMITE")
    assert exportacoes(store) == []


@pytest.mark.parametrize("estragar", [_linha_a_menos, _soma_diferente])
def test_at20_execucao_adulterada_e_503_mesmo_filtrada(client, store, pessoa, estragar):
    """O estrago (B ou E) está fora da situação pedida."""
    ana = pessoa("Ana")
    run_id = base.executar(ana)
    estragar(store, run_id)
    sem_arquivo(exportar(ana, run_id, situacao="SO_SAP"), 503, "SERVICE_UNAVAILABLE")
    assert exportacoes(store) == []
