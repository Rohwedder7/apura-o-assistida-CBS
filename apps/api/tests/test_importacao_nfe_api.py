"""SPEC 03C F3 · envio do arquivo modelo por /api/v1/importacoes: escopo, código SAP, prévia e erros. Dados sintéticos."""
import asyncio
import json

import pytest
from sap_fixtures import BASE, CODIGO, chave_nfe, csv_bytes, modelo_preenchido, nota
from test_acesso_empresa import RAIZ_A, RAIZ_B, ambiente, usuario  # noqa: F401 (fixture)
from test_importacoes_api import URL, XLSX_TYPE, assert_envelope, client, previa, raw_root, run_worker, store  # noqa: F401

from cbs import importacoes
from cbs.persistence import PersistenceError

CONTEXTO = {"environment": "demo", "baseCnpj": BASE, "layoutVersion": "sap-nfe-1"}


@pytest.fixture
def com_codigo(client, store):  # noqa: F811
    """Matriz e filial cadastradas; o código é da raiz."""
    asyncio.run(store.create_company(BASE + "000100", "Matriz sintética"))
    asyncio.run(store.create_company(BASE + "000200", "Filial sintética"))
    store.codigos_sap[BASE] = CODIGO
    return client


def enviar(http, dados=None, nome="modelo-importacao-sap-nfe.xlsx", **contexto):
    dados = modelo_preenchido([nota("123")]) if dados is None else dados
    return http.call("POST", URL, files={"arquivo": (nome, dados, XLSX_TYPE)},
                     data={"contexto": json.dumps({**CONTEXTO, **contexto})})


def test_modelo_preenchido_valida_e_separa_saida_de_entrada(com_codigo, store, raw_root):  # noqa: F811
    dados = modelo_preenchido([
        nota("1", total="100,00", cbs="0,90"), nota("2", chave=chave_nfe("2", BASE + "000200"), cbs="1,10"),
        nota("3", "Entrada", cbs="50,00"), nota("4", periodo="11/2026", cbs="2,00")])
    resposta = enviar(com_codigo, dados)
    assert resposta.status_code == 202, resposta.text
    corpo = resposta.json()
    assert (corpo["layoutVersion"], corpo["formato"], corpo["situacao"]) == ("sap-nfe-1", "XLSX", "PROCESSANDO")
    opcoes = store.drafts[corpo["importId"]]["options"]
    assert opcoes == {"formato": "XLSX", "localidade": "pt-BR", "aba": "NFe", "linhaCabecalho": 1,
                      "codigoEmpresa": CODIGO}
    assert run_worker(store, raw_root) == "validado"
    vista = previa(com_codigo, corpo["importId"]).json()
    assert vista["situacao"] == "VALIDADO"
    assert vista["layout"] == {"versao": "sap-nfe-1", "sintetico": True, "aprovacaoFiscal": "PENDENTE"}
    assert vista["podeConfirmar"] is False, "a confirmação deste layout é da F4"
    assert vista["totais"] == [
        {"competencia": "2026-11", "metrica": "DEBITO_APURADO", "valor": "2.00", "linhas": 1},
        {"competencia": "2026-12", "metrica": "CBS_ENTRADA_INFORMADA", "valor": "50.00", "linhas": 1},
        {"competencia": "2026-12", "metrica": "DEBITO_APURADO", "valor": "2.00", "linhas": 2}]
    assert vista["amostra"][0]["normalizado"] == {
        "cnpjBase": BASE, "competencia": "2026-12", "chaveDocumento": chave_nfe("1"), "valor": "0.90",
        "empresaCodigo": CODIGO, "operacao": "SAIDA", "cfop": "5102", "numeroNf": "1", "valorTotal": "100.00"}
    assert store.lots == []


def test_reenvio_identico_e_o_mesmo_import_e_troca_de_codigo_gera_outro(com_codigo, store):  # noqa: F811
    dados = modelo_preenchido([nota("123")])
    primeiro, repetido = enviar(com_codigo, dados).json(), enviar(com_codigo, dados).json()
    assert repetido["importId"] == primeiro["importId"] and repetido["reused"] is True
    store.codigos_sap[BASE] = "0009"
    assert enviar(com_codigo, dados).json()["importId"] != primeiro["importId"]


def test_codigo_desconhecido_e_de_outra_raiz_tem_a_mesma_resposta(com_codigo, store, raw_root):  # noqa: F811
    asyncio.run(store.create_company("99900001000100", "Outra sintética"))
    store.codigos_sap["99900001"] = "0002"
    respostas = []
    for codigo in ("0002", "ZZZZ"):
        importacao = enviar(com_codigo, modelo_preenchido([nota("123", empresa=codigo)])).json()["importId"]
        assert run_worker(store, raw_root) == "bloqueado"
        respostas.append(previa(com_codigo, importacao).json()["erros"])
    assert respostas[0] == respostas[1]
    [erro] = respostas[0]["itens"]
    assert (erro["codigo"], erro["aba"], erro["linha"], erro["coluna"]) == ("EMPRESA_DESCONHECIDA", "NFe", 2, "A")
    assert "0002" not in erro["mensagem"]


def test_raiz_sem_codigo_e_422_antes_de_gravar(com_codigo, store, raw_root):  # noqa: F811
    store.codigos_sap.clear()
    assert_envelope(enviar(com_codigo), 422, "EMPRESA_SEM_CODIGO_SAP")
    assert store.drafts == {} and list(raw_root.rglob("*")) == []


def test_raiz_alfanumerica_e_recusada_com_motivo(com_codigo, store, raw_root):  # noqa: F811
    asyncio.run(store.create_company("SIMCICLO000100", "Sintética alfanumérica"))
    store.codigos_sap["SIMCICLO"] = "0003"
    assert_envelope(enviar(com_codigo, baseCnpj="SIMCICLO"), 422, "RAIZ_NAO_SUPORTADA_SAP")
    assert store.drafts == {} and list(raw_root.rglob("*")) == []


@pytest.mark.parametrize(("nome", "dados"), [
    ("notas.csv", csv_bytes()), ("notas.csv", b"\xff\xfe"), ("notas.xls", b"\xd0\xcf\x11\xe0" + b"0" * 64)])
def test_so_xlsx(com_codigo, store, nome, dados):  # noqa: F811
    assert_envelope(enviar(com_codigo, dados, nome), 415, "PLANILHA_NAO_SUPORTADA")
    assert store.drafts == {}


@pytest.mark.parametrize("extra", [
    {"mapeamento": {}}, {"aba": "NFe"}, {"localidade": "pt-BR"}, {"codigoEmpresa": "0002"}, {"layoutVersion": "sap-nfe-2"}])
def test_contexto_so_aceita_os_tres_campos(com_codigo, store, extra):  # noqa: F811
    assert_envelope(enviar(com_codigo, **extra), 422, "CONTEXTO_INVALIDO")
    assert store.drafts == {}


def test_limite_de_25_mib_continua_413(com_codigo, store, monkeypatch):  # noqa: F811
    monkeypatch.setattr(importacoes, "LIMITS", importacoes.Limits(input_bytes=1000))
    assert_envelope(enviar(com_codigo), 413, "ARQUIVO_EXCEDE_LIMITE")
    assert store.drafts == {}


def test_persistencia_fora_ao_ler_o_codigo_e_503(com_codigo, store, raw_root):  # noqa: F811
    async def fora():
        raise PersistenceError("down")

    store.list_companies = fora
    assert_envelope(enviar(com_codigo), 503, "SERVICE_UNAVAILABLE")
    assert list(raw_root.rglob("*")) == []


def test_confirmar_o_layout_novo_e_recusado_sem_gravar_lote(com_codigo, store, raw_root):  # noqa: F811
    importacao = enviar(com_codigo).json()["importId"]
    run_worker(store, raw_root)
    vista = previa(com_codigo, importacao).json()
    resposta = com_codigo.call(
        "POST", f"{URL}/{importacao}/confirmacoes", params={"environment": "demo", "baseCnpj": BASE},
        headers={"Idempotency-Key": "chave-sintetica"},
        json={"versaoPrevia": vista["versaoPrevia"], "baseVersao": None, "modo": "SUBSTITUI",
              "controles": {"linhas": 1, "totais": vista["totais"]},
              "abrangencia": {"competencias": ["2026-12"], "filiais": "TODAS"}})
    assert_envelope(resposta, 422, "CONFIRMACAO_INDISPONIVEL")
    assert store.lots == [] and store.promotions == []


def test_leitura_403_e_raiz_sem_vinculo_404_antes_do_bruto(ambiente):  # noqa: F811
    ambiente["store"].codigos_sap = {RAIZ_A: "0001", RAIZ_B: "0002"}
    leitor, _ = usuario(ambiente, "leitor-nfe@exemplo.test", {RAIZ_A: "LEITURA"})
    assert_envelope(enviar(leitor, baseCnpj=RAIZ_A), 403, "FORBIDDEN")
    assert_envelope(enviar(leitor, baseCnpj=RAIZ_B), 404, "NOT_FOUND")
    # Raiz não cadastrada é aberta na Demonstração (ADR 020), mas nunca tem código SAP.
    assert_envelope(enviar(leitor, baseCnpj="77777777"), 422, "EMPRESA_SEM_CODIGO_SAP")
    assert ambiente["bruto"].gravacoes == 0
