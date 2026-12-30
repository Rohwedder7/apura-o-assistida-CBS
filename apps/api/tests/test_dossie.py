"""SPEC 05B-1 · planilha da execução (módulo puro): caso A-E, tipos de célula, fórmula, tratativa, situação e conferência.

Os valores esperados são os do caso A-E do PRD §4.1, os mesmos de test_conciliacao_rotas.py. Somente dados sintéticos.
"""
import io
from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID

import fixtures_motor as fx
import openpyxl
import pytest

from cbs.conciliacao import comando_run
from cbs.conciliacao_runs import FindingOut, RunOut
from cbs.dossie import ConferenciaDivergente, Dossie, conferir, montar
from cbs.fechamentos import FechamentoOut, Ressalva, RevisaoOut
from cbs.motor_debitos import Entrada, Status, executar

AGORA = datetime(2027, 2, 12, 9, 30, tzinfo=UTC)
RUN = "00000000-0000-4000-8000-0000000000e1"
NAO = "Não informado"
TRATATIVA = ("Proposta por", "Justificativa", "Evidência", "Aceita por", "Parecer", "Aceita em")


def dossie(entrada: dict | None = None, **revisao) -> Dossie:
    dados = Entrada.model_validate(entrada or fx.entrada())
    corpo = comando_run(dados, executar(dados), None)
    run = RunOut.model_validate({**corpo, "id": RUN, "rfbItems": corpo["itemCounts"]["rfb"],
                                 "sapItems": corpo["itemCounts"]["sap"], "createdAt": "2027-02-10T12:00:01Z"})
    itens = [FindingOut.model_validate({"id": str(UUID(int=item["ordinal"])), **item}) for item in corpo["findings"]]
    return Dossie(run=run, resultados=itens, gerado_por="Pessoa Um", gerado_em=AGORA, revisao=RevisaoOut(**{
        "runId": RUN, "hashResultado": run.resultHash, "aprovacaoFiscal": "NAO_APROVADA", "situacao": "ABERTA",
        "relatorioParcial": False, "podeFechar": False, "versao": "b" * 64, "bloqueios": [], "ressalvas": [],
        "fechamento": None, **revisao}))


def ressalva(ordinal: int = 2, **campos) -> Ressalva:
    return Ressalva(**{
        "resultadoId": UUID(int=ordinal), "ordinal": ordinal, "chave": fx.KEYS["B"], "status": "DIVERGENTE", "rfb": "80.00",
        "sap": "80.10", "delta": "0.10", "propostaPor": "Pessoa Um", "justificativa": "Arredondamento", "evidencia": "Chamado 1",
        "aceitaPor": "Pessoa Dois", "parecer": "Conferido", "aceitaEm": "2027-02-11T12:00:00Z", **campos})


def trocar(origem: Dossie, ordinal: int, **campos) -> Dossie:
    return replace(origem, resultados=[item.model_copy(update=campos) if item.ordinal == ordinal else item
                                       for item in origem.resultados])


def abrir(origem: Dossie):
    return openpyxl.load_workbook(io.BytesIO(montar(origem)))


def linhas(livro, aba: str) -> list[dict]:
    """Linhas da aba com a célula do openpyxl (valor e tipo) por coluna."""
    cabecalho, *corpo = livro[aba].iter_rows()
    return [{titulo.value: celula for titulo, celula in zip(cabecalho, linha, strict=True)} for linha in corpo]


def contexto(livro) -> dict:
    return {linha["Campo"].value: linha["Valor"].value for linha in linhas(livro, "Contexto")}


def test_caso_a_e_tem_cinco_resultados_nove_itens_e_a_diferenca_da_ponte():
    livro = abrir(dossie())
    assert livro.sheetnames == ["Resultados", "Itens", "Contexto"]
    resultados = linhas(livro, "Resultados")
    assert list(resultados[0]) == [
        "Ordinal", "Situação", "Motivo", "Lado observado", "Chave", "PA", "Natureza", "Modelo", "Origem", "Métrica", "Receita",
        "SAP", "SAP − Receita", "Efeito na ponte", "Tratativa", *TRATATIVA]
    assert [tuple(linha[c].value for c in ("Ordinal", "Situação", "Receita", "SAP", "SAP − Receita", "Efeito na ponte"))
            for linha in resultados] == [
        (1, "Conciliado", 100, 100, 0, 0), (2, "Divergente", 80, 80.10, 0.10, 0.10), (3, "Só SAP", NAO, 35, NAO, 35),
        (4, "Só Receita", 50, NAO, NAO, -50), (5, "Conciliado", 20, 20, 0, 0)]
    itens = linhas(livro, "Itens")
    assert [tuple(linha[c].value for c in ("Ordinal", "Lado", "Item", "Valor")) for linha in itens] == [
        (1, "Receita", "rfb-A-1", 100), (1, "SAP", "sap-A-1", 60), (1, "SAP", "sap-A-2", 40),
        (2, "Receita", "rfb-B-1", 80), (2, "SAP", "sap-B-1", 80.10), (3, "SAP", "sap-C-1", 35),
        (4, "Receita", "rfb-D-1", 50), (5, "Receita", "rfb-E-1", 20), (5, "SAP", "sap-E-1", 20)]
    assert [linha["Chave"].value for linha in itens[:3]] == [fx.KEYS["A"]] * 3
    ctx = contexto(livro)
    assert (ctx["Total SAP comparável"], ctx["Total Receita comparável"], ctx["Diferença (SAP − Receita)"]) == (
        235.10, 250, -14.90)
    assert (ctx["Resultados"], ctx["Itens da Receita"], ctx["Itens do SAP"], ctx["Resultados · Conciliado"],
            ctx["Resultados · Ambíguo"]) == (5, 4, 5, 2, 0)


def test_chave_e_identificadores_sao_texto():
    livro = abrir(dossie())
    for aba in ("Resultados", "Itens"):
        assert {linha["Chave"].data_type for linha in linhas(livro, aba)} == {"s"}
    primeira = linhas(livro, "Resultados")[0]
    assert primeira["Chave"].value == fx.KEYS["A"] and len(primeira["Chave"].value) == 44
    assert [(primeira[c].data_type, primeira[c].value) for c in ("PA", "Modelo", "Origem")] == [
        ("s", "2027-01"), ("s", "55"), ("s", "0")]
    assert next(linha["Valor"] for linha in linhas(livro, "Contexto") if linha["Campo"].value.startswith("Matriz")).data_type == "s"


def test_dinheiro_e_numero_com_duas_casas_e_ausente_nao_e_zero():
    _, b, c, d, _ = linhas(abrir(dossie()), "Resultados")
    assert (d["Efeito na ponte"].data_type, d["Efeito na ponte"].value, d["Efeito na ponte"].number_format) == ("n", -50, "#,##0.00")
    assert (b["SAP"].data_type, b["SAP"].value) == ("n", 80.10)
    assert [(celula.data_type, celula.value) for celula in (d["SAP"], d["SAP − Receita"], c["Receita"])] == [("s", NAO)] * 3


@pytest.mark.parametrize(("valor", "tipo", "lido"), [
    ("9999999999999.99", "n", 9999999999999.99), ("-9999999999999.99", "n", -9999999999999.99),
    ("10000000000000.00", "s", "10000000000000,00"), ("-99999999999999.99", "s", "-99999999999999,99"),
    ("-0.00", "n", 0), ("0.01", "n", 0.01)])
def test_dinheiro_acima_de_15_digitos_sai_como_texto(valor, tipo, lido):
    # `delta` não entra nas somas conferidas.
    celula = linhas(abrir(trocar(dossie(), 2, delta=valor)), "Resultados")[1]["SAP − Receita"]
    assert (celula.data_type, celula.value) == (tipo, lido)


def test_numero_e_gravado_com_os_digitos_exatos():
    """O openpyxl formataria 9999999999999.99 com 16 dígitos do float; o arquivo guarda o texto decimal."""
    import zipfile

    conteudo = montar(trocar(dossie(), 2, delta="9999999999999.99"))
    folha = zipfile.ZipFile(io.BytesIO(conteudo)).read("xl/worksheets/sheet1.xml")
    assert b"<v>9999999999999.99</v>" in folha


@pytest.mark.parametrize("perigoso", ["=1+1", "+1", "-1", "@SOMA(A1)", "  =1"])
def test_texto_nao_vira_formula(perigoso):
    origem = dossie(ressalvas=[ressalva(justificativa=perigoso, evidencia=perigoso, parecer=perigoso, propostaPor=perigoso,
                                        aceitaPor=perigoso)],
                    situacao="FECHADA_COM_RESSALVAS",
                    fechamento=FechamentoOut(motivo=perigoso, autorNome=perigoso, fechadoEm=AGORA))
    livro = abrir(replace(trocar(origem, 2, chave=perigoso), gerado_por=perigoso))
    celulas = [celula for folha in livro for linha in folha.iter_rows() for celula in linha]
    assert "f" not in {celula.data_type for celula in celulas}
    # Chave em Resultados e nos 2 itens, 5 campos do aceite, motivo e autor do fechamento, quem gerou.
    assert [celula.value for celula in celulas].count("'" + perigoso) == 11


def test_caractere_que_a_planilha_nao_aceita_fica_visivel_e_nao_impede_o_arquivo():
    assert contexto(abrir(replace(dossie(), gerado_por="Pessoa\x07")))["Gerado por"] == "Pessoa\ufffd"


def test_tratativa_so_do_aceite_valido():
    a, b, c, d, e = linhas(abrir(dossie(ressalvas=[ressalva()])), "Resultados")
    assert [linha["Tratativa"].value for linha in (a, b, c, d, e)] == [
        "Não se aplica", "Aceita", "Sem aceite", "Sem aceite", "Não se aplica"]
    assert [b[campo].value for campo in TRATATIVA] == [
        "Pessoa Um", "Arredondamento", "Chamado 1", "Pessoa Dois", "Conferido", "2027-02-11T12:00:00Z"]
    assert {c[campo].value for campo in TRATATIVA} == {NAO}
    sem_evidencia = linhas(abrir(dossie(ressalvas=[ressalva(evidencia=None)])), "Resultados")[1]
    assert sem_evidencia["Evidência"].value == NAO


def test_contexto_identifica_a_execucao_e_quem_gerou():
    origem = dossie()
    ctx = contexto(abrir(origem))
    run = origem.run
    esperado = {
        "Ambiente": "Demonstração", "Matriz (raiz do CNPJ)": fx.BASE, "Período de apuração": fx.PA,
        "Corte": "2027-02-10T12:00:00Z", "Execução": RUN, "Tipo de evidência": "Sintética, de software",
        "Origem da cobertura": "Injetada junto com a evidência sintética", "Relatório parcial": "Não",
        "Layout": "sap-sint-1", "Regra": "debito-normal-v1", "Tolerância": 0, "Agregação": "DEBITO_APURADO: N1_ITENS_DISTINTOS",
        "Hash do resultado": run.resultHash, "Hash da entrada": run.inputSha256, "Chave da execução": run.runKeySha256,
        "Filtros": "Nenhum", "Diferenças dos pares": 0.10, "Só no SAP": 35, "Só na Receita": -50, "Ponte fecha": "Sim",
        "Situação do fechamento": "Aberta", "Motivo do fechamento": NAO, "Fechada por": NAO, "Fechada em": NAO,
        "Versão das tratativas": "b" * 64, "Aprovação fiscal": "Não aprovada", "Gerado em": "2027-02-12T09:30:00Z",
        "Gerado por": "Pessoa Um"}
    assert {campo: ctx[campo] for campo in esperado} == esperado
    sem_regra = fx.entrada()
    sem_regra["manifesto"]["agregacao"] = {}
    assert contexto(abrir(dossie(sem_regra)))["Agregação"] == "Nenhuma"


def test_contexto_de_execucao_fechada_e_de_relatorio_parcial():
    fechada = contexto(abrir(dossie(
        ressalvas=[ressalva()], situacao="FECHADA_COM_RESSALVAS",
        fechamento=FechamentoOut(motivo="Período conferido", autorNome="Pessoa Dois", fechadoEm=AGORA))))
    assert [fechada[campo] for campo in ("Situação do fechamento", "Motivo do fechamento", "Fechada por", "Fechada em")] == [
        "Fechada com ressalvas", "Período conferido", "Pessoa Dois", "2027-02-12T09:30:00Z"]
    assert contexto(abrir(dossie(relatorioParcial=True)))["Relatório parcial"] == "Sim"


def test_soma_conferida_ignora_o_que_a_ponte_deixa_de_fora():
    """A repetido no SAP: ambíguo, com 100,00 da Receita na linha e fora dos totais."""
    entrada = fx.entrada()
    entrada["sap"].append(fx.item("A", "sap-A-1", "60.00"))
    livro = abrir(dossie(entrada))
    a = linhas(livro, "Resultados")[0]
    assert (a["Situação"].value, a["Motivo"].value, a["Receita"].value, a["SAP"].value, a["Tratativa"].value) == (
        "Ambíguo", "Item repetido na evidência", 100, NAO, "Não se aplica")
    assert (contexto(livro)["Total SAP comparável"], contexto(livro)["Total Receita comparável"]) == (135.10, 150)


@pytest.mark.parametrize("estragar", [
    lambda d: replace(d, resultados=d.resultados[:-1]),
    lambda d: replace(d, resultados=[*d.resultados[:-1], d.resultados[0]]),
    lambda d: trocar(d, 1, status="DIVERGENTE"),
    lambda d: trocar(d, 2, sap="80.11"),
    lambda d: trocar(d, 2, rfb="80.01"),
    lambda d: replace(d, revisao=d.revisao.model_copy(update={"hashResultado": "0" * 64})),
    lambda d: replace(d, revisao=d.revisao.model_copy(update={"ressalvas": [ressalva(9)]})),
], ids=["linha a menos", "linha repetida", "situação", "soma SAP", "soma Receita", "outro resultado", "aceite sem diferença"])
def test_divergencia_impede_o_arquivo(estragar):
    conferir(dossie())
    with pytest.raises(ConferenciaDivergente):
        montar(estragar(dossie()))


# ---- SPEC 05B-2 · arquivo filtrado por situação ----


def filtrar(origem: Dossie, situacao: str) -> Dossie:
    return replace(origem, situacao=Status(situacao))


NOME_ARQUIVO = ("Resultados", "Itens da Receita", "Itens do SAP", "Receita", "SAP", "Efeito na ponte")


@pytest.mark.parametrize(("situacao", "rotulo", "ordinais", "arquivo"), [
    ("CONCILIADO", "Conciliado", [1, 5], (2, 2, 3, 120, 120, 0)),
    ("DIVERGENTE", "Divergente", [2], (1, 1, 1, 80, 80.10, 0.10)),
    ("SO_SAP", "Só SAP", [3], (1, 0, 1, NAO, 35, 35)),
    ("SO_RECEITA", "Só Receita", [4], (1, 1, 0, 50, NAO, -50)),
    ("AMBIGUO", "Ambíguo", [], (0, 0, 0, "Não somado", "Não somado", "Não somado")),
])
def test_at20_arquivo_filtrado_tem_so_a_situacao_e_separa_os_totais(situacao, rotulo, ordinais, arquivo):
    livro = abrir(filtrar(dossie(), situacao))
    assert [linha["Ordinal"].value for linha in linhas(livro, "Resultados")] == ordinais
    assert {linha["Situação"].value for linha in linhas(livro, "Resultados")} <= {rotulo}
    assert {linha["Ordinal"].value for linha in linhas(livro, "Itens")} == set(ordinais)
    ctx = contexto(livro)
    assert ctx["Filtros"] == f"Situação: {rotulo}"
    assert tuple(ctx[f"Neste arquivo · {nome}"] for nome in NOME_ARQUIVO) == arquivo
    # Os totais da execução continuam, com outro nome: nenhum rótulo sem dono.
    assert (ctx["Execução inteira · Resultados"], ctx["Execução inteira · Total SAP comparável"],
            ctx["Execução inteira · Total Receita comparável"], ctx["Execução inteira · Diferença (SAP − Receita)"]) == (
        5, 235.10, 250, -14.90)
    assert not {"Resultados", "Total SAP comparável", "Itens do SAP"} & set(ctx)


def test_situacao_fora_da_ponte_no_arquivo_tem_valor_na_linha_e_nao_na_soma():
    entrada = fx.entrada()
    entrada["sap"].append(fx.item("A", "sap-A-1", "60.00"))
    livro = abrir(filtrar(dossie(entrada), "AMBIGUO"))
    [a] = linhas(livro, "Resultados")
    ctx = contexto(livro)
    assert (a["Receita"].value, ctx["Neste arquivo · Resultados"], ctx["Neste arquivo · Receita"]) == (100, 1, "Não somado")


def test_at17_arquivo_filtrado_mantem_chave_texto_negativo_numerico_e_sem_formula():
    """AT-17: filtrar e exportar chave longa, comentário iniciado por sinal de fórmula e valor negativo."""
    livro = abrir(filtrar(dossie(ressalvas=[ressalva(4, justificativa="=1+1")]), "SO_RECEITA"))
    [d] = linhas(livro, "Resultados")
    assert (d["Chave"].data_type, d["Chave"].value, len(d["Chave"].value)) == ("s", fx.KEYS["D"], 44)
    assert (d["Efeito na ponte"].data_type, d["Efeito na ponte"].value) == ("n", -50)
    assert (d["Justificativa"].data_type, d["Justificativa"].value) == ("s", "'=1+1")
    efeito = next(linha["Valor"] for linha in linhas(livro, "Contexto") if linha["Campo"].value == "Neste arquivo · Efeito na ponte")
    assert (efeito.data_type, efeito.value) == ("n", -50)


def test_at20_divergencia_fora_do_filtro_tambem_impede_o_arquivo():
    """A execução inteira é conferida: o estrago está em B, e o arquivo pedido é só de D."""
    abrir(filtrar(dossie(), "SO_RECEITA"))
    with pytest.raises(ConferenciaDivergente):
        montar(filtrar(trocar(dossie(), 2, sap="80.11"), "SO_RECEITA"))
