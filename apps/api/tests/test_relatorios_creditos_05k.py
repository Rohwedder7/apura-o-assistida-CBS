"""SPEC 05K: créditos por seção, fornecedor, idade e evolução. Somente dados sintéticos (CNPJ 99900xxx, raiz 00123456).

Regras NAO_APROVADA (revisáveis): identificação recolhimento -> SAP -> chave; divergência entre níveis vale o superior
com alternativas; divergência dentro do nível = "Não identificado" sem descer; só entradas com valor > 0; documento em
conflito fora; Σ grupos = total; Σ faixas + sem idade = total; % = Σ apropriado ÷ Σ apurado (2 casas, HALF_UP).
"""
import logging
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from test_relatorios_api import envelope, sem_eco
from test_relatorios_dominio import (
    COMPLETA,
    CORTE,
    FORNECEDOR_A,
    FORNECEDOR_B,
    chave,
    fato,
    feed,
    linha_sap,
    lote_de,
)
from test_relatorios_fonte_tipada import chamar
from test_relatorios_saldo_liquido import cliente  # noqa: F401 - fixture reutilizada

from cbs.relatorios import FiltroInvalido, Filtros, Vinculos, construir, documentos, resumo
from cbs.relatorios_creditos import evolucao, faixas, fornecedores, idade, limites_idade
from cbs.relatorios_fontes import MOTOR_VERSAO
from cbs.rfb_oficial import OfficialFact

FORNECEDOR_C = "99900005" + "000100"
FORNECEDOR_D = "99900006" + "000100"


def cred(k, apurado, *, apropriado="0.00", a_apropriar="0.00", saldo="0.00", emissao="2026-08-10T09:00:00Z", **extra):
    valores = {"CREDITO_APURADO": apurado, "CREDITO_APROPRIADO": apropriado, "CREDITO_A_APROPRIAR": a_apropriar,
               "CREDITO_SALDO": saldo, **extra}
    return [OfficialFact(**{**fato(k, metrica, valor).__dict__, "attributes": {"emissao": emissao, "registro": None}})
            for metrica, valor in valores.items()]


def montar(creditos=(), linhas=(), vinculos=None, debitos=(), conflitos=frozenset(), corte=CORTE):
    receita = {"DEBITOS": feed("DEBITOS", debitos), "CREDITOS": feed("CREDITOS", creditos)}
    if conflitos:
        receita["CREDITOS"] = type(receita["CREDITOS"])(**{**receita["CREDITOS"].__dict__,
                                                            "conflitos": frozenset(conflitos)})
    return construir(base_cnpj="00123456", pa="2026-08", corte=corte, receita=receita, cobertura_receita=COMPLETA,
                     lote=lote_de(list(linhas)) if linhas else None, vinculos=vinculos)


def vinc(mapa, situacao="COMPLETA"):
    return Vinculos(fornecedores={k: frozenset(v) for k, v in mapa.items()}, situacao=situacao)


def doc(rel, k):
    return next(d for d in rel.documentos if d.chave == k and d.operacao == "entrada")


K1, K2, K3, K4 = (chave(FORNECEDOR_A, n) for n in (301, 302, 303, 304))


# ---- S1 · somente positivos ----

def test_somente_positivo_remove_zero_e_omitido_e_rodape_e_a_soma():
    rel = montar(cred(K1, "10.00", saldo="4.00") + cred(K2, "5.00", saldo="0.00")
                 + [fato(K3, "CREDITO_APURADO", "3.00"), fato(K3, "CREDITO_SALDO", "0.00", source="OMITIDO_ZERO")])
    todos = documentos(rel, "creditos", Filtros(), "credito_saldo", 1, 10)
    assert todos["total"] == 3, "sem o filtro, zero e omitido entram na composição"
    positivos = documentos(rel, "creditos", Filtros(somente_positivo=True), "credito_saldo", 1, 10)
    assert [item["chave"] for item in positivos["itens"]] == [K1]
    assert positivos["valorComposicao"] == "4.00"
    rodape = next(c for c in positivos["totais"][0]["colunas"] if c["id"] == "contribuicao")
    assert (rodape["valor"], rodape["documentos"]) == ("4.00", 1)


def test_somente_positivo_exige_indicador():
    with pytest.raises(FiltroInvalido):
        documentos(montar(cred(K1, "1.00")), "creditos", Filtros(somente_positivo=True), None, 1, 10)


def test_restricoes_um_indicador_por_vez_sem_soma():
    rel = montar(cred(K1, "10.00", CREDITO_SUSPENSO="2.00", CREDITO_PRESCRITO="3.00"))
    ids = {i["id"]: i for i in resumo(rel, "creditos", Filtros())["indicadores"]}
    for ident in ("credito_suspenso", "credito_inapropriavel", "credito_prescrito", "credito_inutilizavel"):
        assert ident in ids
    assert not any(i["id"].startswith("credito_indisponivel") or i["id"] == "credito_restricoes" for i in ids.values())
    assert ids["credito_suspenso"]["valor"] == "2.00" and ids["credito_prescrito"]["valor"] == "3.00"


# ---- S2 · identificação do fornecedor ----

def test_precedencia_recolhimento_sap_chave_e_divergencia_entre_niveis():
    linhas = [linha_sap("E-1", K1, "ENTRADA", "10.00", numero="301", parceiro=FORNECEDOR_B),
              linha_sap("E-2", K2, "ENTRADA", "10.00", numero="302", parceiro=FORNECEDOR_A)]
    rel = montar(cred(K1, "10.00") + cred(K2, "10.00") + cred(K3, "10.00"), linhas,
                 vinc({K1: [FORNECEDOR_C], K3: [FORNECEDOR_A]}))
    d1 = doc(rel, K1)
    assert (d1.parceiro.cnpj, d1.parceiro.origem) == (FORNECEDOR_C, "RECOLHIMENTO")
    # Alternativas: SAP (B) e a chave (emitente A) divergem do recolhimento.
    assert d1.parceiro.divergencias == (("SAP", FORNECEDOR_B), ("DERIVADO_DA_CHAVE", FORNECEDOR_A))
    d2 = doc(rel, K2)
    assert (d2.parceiro.cnpj, d2.parceiro.origem, d2.parceiro.divergencias) == (FORNECEDOR_A, "SAP", ())
    d3 = doc(rel, K3)
    assert (d3.parceiro.cnpj, d3.parceiro.origem, d3.parceiro.divergencias) == (FORNECEDOR_A, "RECOLHIMENTO", ())


def test_divergencia_dentro_do_nivel_nao_identifica_e_nao_desce():
    linhas = [linha_sap("E-1", K1, "ENTRADA", "10.00", numero="301", parceiro=FORNECEDOR_A),
              linha_sap("E-2", K2, "ENTRADA", "5.00", numero="302", parceiro=FORNECEDOR_A),
              linha_sap("E-3", K2, "ENTRADA", "5.00", numero="302", parceiro=FORNECEDOR_B)]
    rel = montar(cred(K1, "10.00") + cred(K2, "10.00"), linhas, vinc({K1: [FORNECEDOR_C, FORNECEDOR_D]}))
    d1 = doc(rel, K1)
    assert d1.parceiro is None and d1.parceiro_motivo == "RECOLHIMENTO_FORNECEDORES_DIVERGENTES"
    d2 = doc(rel, K2)
    assert d2.parceiro is None and d2.parceiro_motivo == "SAP_PARCEIROS_DIVERGENTES", "não desce para a chave"


def test_modelo_57_sem_chave_e_recolhimento_identifica_qualquer_modelo():
    k57 = K4[:20] + "57" + K4[22:]
    rel = montar([fato(k57, "CREDITO_APURADO", "8.00", documento=57)])
    d = doc(rel, k57)
    assert d.parceiro is None and d.parceiro_motivo == "MODELO_SEM_REGRA_CONFIRMADA"
    com = montar([fato(k57, "CREDITO_APURADO", "8.00", documento=57)], vinculos=vinc({k57: [FORNECEDOR_C]}))
    assert doc(com, k57).parceiro.origem == "RECOLHIMENTO"


def test_saida_nunca_usa_recolhimento_e_sem_vinculo_a_saida_e_identica():
    k_saida = chave("00123456000100", 401)
    debito = [fato(k_saida, "DEBITO_APURADO", "5.00"), fato(k_saida, "DEBITO_SALDO", "5.00")]
    sem = montar(cred(K1, "10.00"), debitos=debito)
    com = montar(cred(K1, "10.00"), debitos=debito, vinculos=vinc({k_saida: [FORNECEDOR_C]}))
    assert next(d for d in com.documentos if d.operacao == "saida").parceiro is None
    a = documentos(sem, "conciliacao", Filtros(), None, 1, 10)["itens"]
    b = documentos(montar(cred(K1, "10.00"), debitos=debito, vinculos=vinc({})), "conciliacao", Filtros(), None, 1, 10)
    assert a == b["itens"]
    assert "divergencias" not in a[0]["parceiro"], "divergencias só quando houver"


# ---- S2 · por fornecedor ----

def _cenario():
    linhas = [linha_sap("E-2", K2, "ENTRADA", "10.00", numero="302", parceiro=FORNECEDOR_B)]
    creditos = (cred(K1, "100.00", apropriado="60.00", a_apropriar="40.00", saldo="40.00")
                + cred(K2, "50.00", apropriado="0.00", a_apropriar="50.00", saldo="0.00")
                + cred(K3, "0.00")  # sem valor > 0: fora dos grupos
                + cred(K4, "30.00", apropriado="30.00", saldo="30.00"))
    return montar(creditos, linhas, vinc({K1: [FORNECEDOR_C], K4: [FORNECEDOR_C, FORNECEDOR_D]}))


def test_grupos_por_cnpj_totais_percentuais_e_participacao():
    dados = fornecedores(_cenario(), Filtros())
    grupos = {g["grupo"]: g for g in dados["grupos"]}
    assert set(grupos) == {FORNECEDOR_C, FORNECEDOR_B, "NAO_IDENTIFICADO"}
    c = grupos[FORNECEDOR_C]
    assert (c["apurado"], c["apropriado"], c["aApropriar"], c["saldoCredor"], c["documentos"]) == (
        "100.00", "60.00", "40.00", "40.00", 1)
    assert c["percentualApropriacao"] == "60.00" and c["origens"] == ["RECOLHIMENTO"]
    assert c["participacaoPendencias"] == "44.44", "40 ÷ 90, HALF_UP"
    assert grupos[FORNECEDOR_B]["participacaoPendencias"] == "55.56"
    nao = grupos["NAO_IDENTIFICADO"]
    assert nao["motivos"] == {"RECOLHIMENTO_FORNECEDORES_DIVERGENTES": 1} and nao["origens"] == []
    assert nao["participacaoPendencias"] is None or nao["participacaoPendencias"] == "0.00"
    assert dados["totais"]["documentos"] == 3 and dados["totais"]["aApropriar"] == "90.00"
    assert dados["identificacao"] == {"recolhimentos": "COMPLETA"}
    assert [g["grupo"] for g in dados["grupos"]] == [FORNECEDOR_B, FORNECEDOR_C, "NAO_IDENTIFICADO"], \
        "padrão: a apropriar desc, desempate CNPJ"


def test_soma_dos_grupos_de_todas_as_paginas_igual_ao_resumo():
    rel = _cenario()
    paginas = [fornecedores(rel, Filtros(), pagina=p, tamanho=1) for p in (1, 2, 3)]
    assert paginas[0]["totalPaginas"] == 3 and paginas[0]["total"] == 3
    grupos = [g for p in paginas for g in p["grupos"]]
    indicadores = {i["id"]: i["valor"] for i in resumo(rel, "creditos", Filtros())["indicadores"]}
    for campo, ident in (("apurado", "credito_apurado"), ("apropriado", "credito_apropriado"),
                         ("aApropriar", "credito_a_apropriar"), ("saldoCredor", "credito_saldo")):
        soma = sum((Decimal(g[campo]) for g in grupos if g[campo] is not None), Decimal("0.00"))
        assert f"{soma:.2f}" == indicadores[ident] == paginas[0]["totais"][campo], campo


def test_denominador_zero_e_nulo_e_documento_em_conflito_fica_fora():
    k5 = chave(FORNECEDOR_A, 305)
    rel = montar(cred(K1, "0.00", a_apropriar="5.00"), conflitos={k5})
    dados = fornecedores(rel, Filtros())
    assert dados["grupos"][0]["percentualApropriacao"] is None, "apurado 0 = Não informado"
    assert dados["totais"]["documentos"] == 1
    sem_pendencia = fornecedores(montar(cred(K1, "10.00", saldo="10.00")), Filtros())
    assert sem_pendencia["grupos"][0]["participacaoPendencias"] is None


def test_ordenacao_e_filtro_de_grupo_na_lista():
    rel = _cenario()
    por_cnpj = fornecedores(rel, Filtros(), ordenar="cnpj", direcao="asc")
    assert [g["grupo"] for g in por_cnpj["grupos"]] == [FORNECEDOR_B, FORNECEDOR_C, "NAO_IDENTIFICADO"]
    por_percentual = fornecedores(rel, Filtros(), ordenar="percentual", direcao="desc")
    assert [g["percentualApropriacao"] for g in por_percentual["grupos"]] == ["100.00", "60.00", "0.00"]
    lista = documentos(rel, "creditos", Filtros(grupo_fornecedor=FORNECEDOR_C), None, 1, 10)
    assert [i["chave"] for i in lista["itens"]] == [K1]
    nao = documentos(rel, "creditos", Filtros(grupo_fornecedor="NAO_IDENTIFICADO"), None, 1, 10)
    assert [i["chave"] for i in nao["itens"]] == [K4], "K3 sem valor > 0 não pertence a grupo algum"
    with pytest.raises(FiltroInvalido):
        documentos(rel, "debitos", Filtros(grupo_fornecedor=FORNECEDOR_C), None, 1, 10)
    with pytest.raises(FiltroInvalido):
        fornecedores(rel, Filtros(), ordenar="nome")


# ---- S3 · idade ----

def _idade_rel(emissoes, corte=CORTE):
    creditos = []
    for n, emissao in enumerate(emissoes, start=1):
        creditos += cred(chave(FORNECEDOR_A, 500 + n), f"{n}.00", saldo=f"{n}.00", a_apropriar="1.00", emissao=emissao)
    return montar(creditos, corte=corte)


def test_limites_das_faixas_em_dias_civis_de_brasilia():
    corte = datetime(2026, 9, 30, 15, tzinfo=UTC)  # 30/09 12:00 em Brasília
    dias = [0, 15, 16, 30, 31, 60, 61, 90, 91]
    emissoes = [f"{(datetime(2026, 9, 30, 12, tzinfo=UTC).date().toordinal() - d)}" for d in dias]
    emissoes = [datetime.fromordinal(int(o)).strftime("%Y-%m-%dT12:00:00-03:00") for o in emissoes]
    dados = idade(_idade_rel(emissoes, corte), Filtros(), (15, 30, 60, 90))
    assert [f["id"] for f in dados["faixas"]] == ["0_15", "16_30", "31_60", "61_90", "91_mais"]
    base = dados["bases"]["saldo_credor"]
    por_faixa = {f["id"]: f["documentos"] for f in base["faixas"]}
    assert por_faixa == {"0_15": 2, "16_30": 2, "31_60": 2, "61_90": 2, "91_mais": 1}
    assert dados["dataBase"] == "EMISSAO" and dados["referencia"] == "2026-09-30T15:00:00Z"


def test_emissao_futura_ausente_e_virada_de_dia():
    corte = datetime(2026, 9, 1, 2, 30, tzinfo=UTC)  # 31/08 23:30 em Brasília
    rel = _idade_rel(["2026-09-01T03:00:00Z",  # depois do corte: sem idade
                      "2026-08-31T02:59:00Z",  # 30/08 23:59 em Brasília: 1 dia
                      "2026-08-31T03:00:00Z"],  # 31/08 00:00 em Brasília: 0 dia
                     corte)
    rel_sem = montar([fato(chave(FORNECEDOR_A, 599), "CREDITO_APURADO", "2.00"),
                      fato(chave(FORNECEDOR_A, 599), "CREDITO_SALDO", "2.00")])
    rel_sem = type(rel_sem)(**{**rel_sem.__dict__, "documentos": tuple(
        type(d)(**{**d.__dict__, "registros": tuple(type(r)(**{**r.__dict__, "emissao": None}) for r in d.registros)})
        for d in rel_sem.documentos)})
    base = idade(rel, Filtros(), (15, 30, 60, 90))["bases"]["saldo_credor"]
    assert base["semIdade"]["documentos"] == 1 and base["faixas"][0]["documentos"] == 2
    assert idade(rel_sem, Filtros(), (15, 30, 60, 90))["bases"]["saldo_credor"]["semIdade"] == {
        "valor": "2.00", "documentos": 1}


def test_soma_das_faixas_mais_sem_idade_e_o_total_e_bate_com_o_resumo():
    rel = _idade_rel(["2026-08-30T12:00:00Z", "2026-06-01T12:00:00Z", "2026-09-06T12:00:00Z"])
    dados = idade(rel, Filtros(), (15, 30, 60, 90))
    indicadores = {i["id"]: i["valor"] for i in resumo(rel, "creditos", Filtros())["indicadores"]}
    for nome, ident in (("saldo_credor", "credito_saldo"), ("a_apropriar", "credito_a_apropriar")):
        base = dados["bases"][nome]
        soma = sum((Decimal(f["valor"]) for f in base["faixas"] if f["valor"] is not None), Decimal("0.00"))
        soma += Decimal(base["semIdade"]["valor"] or "0.00")
        assert f"{soma:.2f}" == base["total"] == indicadores[ident]
    lista = documentos(rel, "creditos", Filtros(idade_faixa="SEM_IDADE", somente_positivo=True), "credito_saldo", 1, 10)
    assert lista["total"] == dados["bases"]["saldo_credor"]["semIdade"]["documentos"] == 1
    with pytest.raises(FiltroInvalido):
        documentos(rel, "creditos", Filtros(idade_faixa="7_8"), None, 1, 10)


def test_faixas_configuraveis_validas_no_boot():
    assert limites_idade({}) == (15, 30, 60, 90)
    assert limites_idade({"CBS_AGING_FAIXAS": "10, 20"}) == (10, 20)
    for invalido in ("30,15", "15,15", "0,10", "a,b", "", "15,-1"):
        with pytest.raises(ValueError):
            limites_idade({"CBS_AGING_FAIXAS": invalido})
    assert [f[0] for f in faixas((10, 20))] == ["0_10", "11_20", "21_mais"]


def test_faixa_invalida_impede_o_boot(monkeypatch):
    import importlib

    from cbs import main
    monkeypatch.setenv("CBS_AGING_FAIXAS", "60,30")
    with pytest.raises(ValueError):
        importlib.reload(main)
    monkeypatch.delenv("CBS_AGING_FAIXAS")
    importlib.reload(main)


def test_faixas_declaradas_nos_compose():
    from pathlib import Path
    raiz = Path(__file__).resolve().parents[3]
    for nome in ("compose.yaml", "compose.rfb-stub.yaml", "compose.rfb-real.yaml", "compose.cofre.yaml"):
        assert "CBS_AGING_FAIXAS" in (raiz / nome).read_text(encoding="utf-8"), nome


# ---- S3 · evolução ----

def test_evolucao_por_pa_sem_total_e_mesmo_corte():
    jul = montar(cred(K1, "10.00", apropriado="5.00", a_apropriar="5.00", saldo="5.00"))
    dados = evolucao([("2026-07", jul), ("2026-08", None)], CORTE, "demo")
    assert "total" not in dados and [p["pa"] for p in dados["pas"]] == ["2026-07", "2026-08"]
    julho = dados["pas"][0]
    assert (julho["apurado"], julho["apropriado"], julho["aApropriar"], julho["saldoCredor"],
            julho["percentualApropriacao"]) == ("10.00", "5.00", "5.00", "5.00", "50.00")
    assert dados["pas"][1]["situacao"] == "sem_dados" and dados["pas"][1]["apurado"] is None
    assert "SEM_TOTAL_ENTRE_PAS" in dados["limitacoes"] and dados["aprovacaoFiscal"] == "NAO_APROVADA"


def test_motor_versao_subiu():
    assert MOTOR_VERSAO.startswith(("05k", "05l")), "subiu na 05K (e de novo na 05L)"


# ---- API ----

BASE_URL = "/api/v1/relatorios/creditos"


def _get(http, rota, leitura="eav", **params):
    return chamar(http, leitura, f"/creditos/{rota}", **params)


def test_api_fornecedores_eav_igual_tipado_e_soma_igual_ao_resumo(cliente):  # noqa: F811
    cliente.store.banco.vinculos = {"35270199900002000100550010000001011700001010": [FORNECEDOR_C]}
    cliente.store.banco.vinculos_cobertura = {"lotesOficiais": 1, "semHistorico": 0}
    eav = _get(cliente, "fornecedores")
    tipado = _get(cliente, "fornecedores", "tipado")
    assert eav.status_code == tipado.status_code == 200, eav.text
    assert eav.json() == tipado.json()
    corpo = eav.json()
    assert corpo["identificacao"] == {"recolhimentos": "COMPLETA"}
    assert corpo["contexto"]["aprovacaoFiscal"] == "NAO_APROVADA"
    resumo_ = chamar(cliente, "eav", "/resumo", visao="creditos").json()
    indicadores = {i["id"]: i["valor"] for i in resumo_["indicadores"]}
    assert corpo["totais"]["aApropriar"] == indicadores["credito_a_apropriar"]
    assert corpo["totais"]["saldoCredor"] == indicadores["credito_saldo"]
    # O vínculo é lido no corte de conhecimento do cabeça, nunca no corte SAP do cenário.
    assert cliente.store.banco.cortes_vinculos[-1] == cliente.store.banco.corte
    grupo = next(g for g in corpo["grupos"] if g["grupo"] == FORNECEDOR_C)
    assert grupo["divergentes"] == 1 and grupo["origens"] == ["RECOLHIMENTO"]
    lista = chamar(cliente, "eav", "/documentos", visao="creditos", grupoFornecedor=FORNECEDOR_C).json()
    assert lista["total"] == grupo["documentos"]
    parceiro = lista["itens"][0]["parceiro"]
    assert parceiro["origem"] == "RECOLHIMENTO"
    assert parceiro["divergencias"] == [{"origem": "SAP", "cnpj": FORNECEDOR_A},
                                        {"origem": "DERIVADO_DA_CHAVE", "cnpj": FORNECEDOR_A}]


def test_api_historico_de_recolhimentos_pendente_e_sem_lote(cliente):  # noqa: F811
    assert _get(cliente, "fornecedores").json()["identificacao"] == {"recolhimentos": "SEM_LOTE"}
    cliente.store.banco.vinculos_cobertura = {"lotesOficiais": 2, "semHistorico": 1}
    assert _get(cliente, "fornecedores").json()["identificacao"] == {"recolhimentos": "PENDENTE_HISTORICO"}


def test_api_falha_dos_vinculos_e_503_e_historico_pendente_em_tipado(cliente):  # noqa: F811
    async def quebra(*_args, **_kwargs):
        raise RuntimeError("persistência fora")

    original = cliente.store.banco.rfb_supplier_links
    cliente.store.banco.rfb_supplier_links = quebra
    envelope(_get(cliente, "fornecedores"), 503, "SERVICE_UNAVAILABLE")
    cliente.store.banco.rfb_supplier_links = original
    cliente.store.banco.sem_historico.add(("00123456", "CREDITOS"))
    envelope(_get(cliente, "fornecedores", "tipado"), 503, "HISTORICO_PENDENTE")
    envelope(_get(cliente, "idade", "tipado"), 503, "HISTORICO_PENDENTE")


def test_api_idade_e_evolucao(cliente):  # noqa: F811
    corpo = _get(cliente, "idade").json()
    assert corpo["dataBase"] == "EMISSAO" and set(corpo["bases"]) == {"saldo_credor", "a_apropriar"}
    resumo_ = chamar(cliente, "eav", "/resumo", visao="creditos").json()
    indicadores = {i["id"]: i["valor"] for i in resumo_["indicadores"]}
    assert corpo["bases"]["a_apropriar"]["total"] == indicadores["credito_a_apropriar"]
    evo = cliente.call("GET", f"{BASE_URL}/evolucao", params={
        "environment": "demo", "baseCnpj": "00123456", "paDe": "2026-01", "paAte": "2026-12"})
    assert evo.status_code == 200, evo.text
    pas = evo.json()["pas"]
    assert [p["pa"] for p in pas] == ["2026-08", "2026-09"] and pas[0]["apurado"] == "505.00"
    treze = cliente.call("GET", f"{BASE_URL}/evolucao", params={
        "environment": "demo", "baseCnpj": "00123456", "paDe": "2025-12", "paAte": "2026-12"})
    assert treze.status_code == 422
    invertido = cliente.call("GET", f"{BASE_URL}/evolucao", params={
        "environment": "demo", "baseCnpj": "00123456", "paDe": "2026-09", "paAte": "2026-08"})
    assert invertido.status_code == 422


def test_api_negativos_sem_eco_e_sem_dado_em_log(cliente, caplog):  # noqa: F811
    caplog.set_level(logging.INFO)
    hostil = "99999999999999"
    resposta = _get(cliente, "fornecedores", ordenar="nome'--")
    assert resposta.status_code == 422
    sem_eco(resposta, ["nome'--"])
    assert _get(cliente, "fornecedores", base="00000000").status_code == 404
    lista = chamar(cliente, "eav", "/documentos", visao="creditos", grupoFornecedor=hostil)
    assert lista.status_code == 200 and lista.json()["total"] == 0
    assert chamar(cliente, "eav", "/documentos", visao="creditos", grupoFornecedor="abc").status_code == 422
    assert chamar(cliente, "eav", "/documentos", visao="creditos", somentePositivo="true").status_code == 422
    assert chamar(cliente, "eav", "/documentos", visao="creditos", idadeFaixa="1_2").status_code == 422
    texto = caplog.text
    for proibido in (hostil, FORNECEDOR_A, "00123456", "505.00", "110.00"):
        assert proibido not in texto, proibido


def test_api_ambiente_real_com_vinculo_e_exportacao_desligada(cliente):  # noqa: F811
    resposta = cliente.call("GET", f"{BASE_URL}/fornecedores", params={
        "environment": "homologacao", "baseCnpj": "00123456", "pa": "2026-08"})
    assert resposta.status_code in (200, 404)  # vinculado lê (sem lotes reais = 404)
    exportacao = cliente.call("GET", "/api/v1/relatorios/exportacao", params={
        "environment": "homologacao", "baseCnpj": "00123456", "pa": "2026-08", "visao": "creditos", "formato": "csv",
        "grupoFornecedor": FORNECEDOR_C})
    assert exportacao.status_code == 403 and exportacao.json()["code"] == "EXPORTACAO_REAL_DESLIGADA"


def test_api_sem_sessao_401(cliente):  # noqa: F811
    from test_auth_companies import Client
    anonimo = Client()  # sem cookie de sessão
    escopo = {"environment": "demo", "baseCnpj": "00123456"}
    for rota, params in (("fornecedores", {"pa": "2026-08"}), ("idade", {"pa": "2026-08"}),
                         ("evolucao", {"paDe": "2026-08", "paAte": "2026-09"})):
        resposta = anonimo.call("GET", f"{BASE_URL}/{rota}", params={**escopo, **params})
        assert resposta.status_code == 401, rota
    assert "links" not in cliente.store.banco.chamadas, "nada é lido sem sessão"


def test_api_exportacao_com_grupo_e_idade(cliente):  # noqa: F811
    cliente.store.banco.vinculos = {"35270199900002000100550010000001011700001010": [FORNECEDOR_C]}
    for leitura in ("eav", "tipado"):
        r = chamar(cliente, leitura, "/exportacao", visao="creditos", formato="csv", grupoFornecedor=FORNECEDOR_C)
        assert r.status_code == 200, r.text
        linhas = r.content.decode("utf-8-sig").strip().split("\r\n")
        assert len(linhas) == 2 and "Recolhimento" in linhas[1]
        r = chamar(cliente, leitura, "/exportacao", visao="creditos", formato="csv", idadeFaixa="16_30",
                   indicador="credito_a_apropriar", somentePositivo="true")
        assert r.status_code == 200, r.text
        assert len(r.content.decode("utf-8-sig").strip().split("\r\n")) == 3  # 101 (40,00) e 104 (70,00)
