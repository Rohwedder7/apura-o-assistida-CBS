"""SPEC 05H · E1: contrato SAP `sap-rel-1` e fontes sintéticas dos relatórios. Somente dados sintéticos.

As chaves e CNPJs de teste são montados pela regra do cenário (nunca digitados), como texto.
"""
import json
import shutil
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import ValidationError

from cbs.relatorios_fontes import (
    CenarioSintetico,
    FonteIndisponivel,
    FonteReceitaSintetica,
    FonteSapSintetica,
    fixtures_relatorios_dir,
)
from cbs.sap_relatorio import LoteSap, ler_lote_sap

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "fixtures" / "relatorios"
FORNECEDOR_A = "99900002" + "000100"
CLIENTE = "99900003" + "000100"
MATRIZ = "00123456" + "000100"


def chave(emitente: str, nnf: int) -> str:
    return "35" + "2701" + emitente + "55" + "001" + f"{nnf:09d}" + "1" + f"{70000000 + nnf:08d}" + "0"


def lote(**overrides) -> dict:
    data = {
        "layout": "sap-rel-1", "baseCnpj": "00123456", "pa": "2026-08", "corte": "2026-09-05T12:00:00Z",
        "colunaApropriacao": {"significado": "CREDITO_APROPRIADO_CBS", "homologacao": "SINTETICA"},
        "abrangencia": {"ENTRADA": "COMPLETA", "SAIDA": "COMPLETA"},
        "linhas": [
            {"itemId": "E1-1", "chaveAcesso": chave(FORNECEDOR_A, 1), "numeroNf": "1", "tipoOperacao": "ENTRADA",
             "cnpjParceiro": FORNECEDOR_A, "valorCbs": "100.00", "creditoApropriado": "58.00"},
            {"itemId": "S1-1", "chaveAcesso": chave(MATRIZ, 2), "numeroNf": "2", "tipoOperacao": "SAIDA",
             "cnpjParceiro": CLIENTE, "valorCbs": "70.00"},
        ],
    }
    data.update(overrides)
    return data


def bytes_of(data: dict) -> bytes:
    return json.dumps(data).encode("utf-8")


# ---- contrato SAP ----

def test_lote_valido_preserva_texto_e_decimal():
    carregado = ler_lote_sap(bytes_of(lote()))
    entrada, saida = carregado.lote.linhas
    assert isinstance(entrada.chaveAcesso, str) and len(entrada.chaveAcesso) == 44
    assert isinstance(entrada.cnpjParceiro, str)
    assert entrada.valorCbs == Decimal("100.00") and isinstance(entrada.valorCbs, Decimal)
    assert entrada.creditoApropriado == Decimal("58.00")
    assert saida.creditoApropriado is None
    assert len(carregado.sha256) == 64


def test_ausente_e_diferente_de_zero_informado():
    data = lote()
    data["linhas"][0]["creditoApropriado"] = "0.00"
    linha = ler_lote_sap(bytes_of(data)).lote.linhas[0]
    assert linha.creditoApropriado == Decimal("0.00")
    del data["linhas"][0]["creditoApropriado"]
    assert ler_lote_sap(bytes_of(data)).lote.linhas[0].creditoApropriado is None


@pytest.mark.parametrize("mutate", [
    pytest.param(lambda d: d["linhas"][1].update(creditoApropriado="1.00"), id="apropriado-em-saida"),
    pytest.param(lambda d: d.update(colunaApropriacao=None), id="apropriado-sem-coluna"),
    pytest.param(lambda d: d["linhas"][0].update(valorCbs=100.0), id="dinheiro-binario"),
    pytest.param(lambda d: d["linhas"][0].update(valorCbs="100.001"), id="tres-casas"),
    pytest.param(lambda d: d["linhas"][0].update(chaveAcesso=d["linhas"][0]["chaveAcesso"][:43]), id="chave-43"),
    pytest.param(lambda d: d["linhas"][0].update(chaveAcesso=int(d["linhas"][0]["chaveAcesso"])), id="chave-numero"),
    pytest.param(lambda d: d["linhas"][0].update(numeroNf="0000000001"), id="nf-10-digitos"),
    pytest.param(lambda d: d["linhas"][0].update(cnpjParceiro="99.900.002/0001-00"), id="cnpj-mascarado"),
    pytest.param(lambda d: d["linhas"][0].update(tipoOperacao="DEBITO"), id="operacao-invalida"),
    pytest.param(lambda d: d["linhas"][0].update(extra="x"), id="campo-extra"),
    pytest.param(lambda d: d.update(layout="sap-sint-1"), id="layout"),
    pytest.param(lambda d: d.update(pa="08/2026"), id="pa-oficial"),
    pytest.param(lambda d: d.update(corte="2026-09-05T12:00:00"), id="corte-sem-fuso"),
    pytest.param(lambda d: d["linhas"][1].update(itemId="E1-1"), id="itemid-em-documentos-distintos"),
])
def test_lote_invalido_e_recusado(mutate):
    data = lote()
    mutate(data)
    with pytest.raises(ValidationError):
        ler_lote_sap(bytes_of(data))


def test_itemid_repetido_no_mesmo_documento_e_aceito():
    data = lote()
    data["linhas"].append(dict(data["linhas"][0]))
    assert len(ler_lote_sap(bytes_of(data)).lote.linhas) == 3


def test_lote_json_invalido_e_recusado():
    with pytest.raises(ValueError):
        ler_lote_sap(b"{")


def test_modelo_e_frozen():
    modelo = LoteSap.model_validate(lote())
    with pytest.raises(ValidationError):
        modelo.pa = "2026-09"


# ---- fontes sintéticas ----

def test_fixtures_passam_pelo_parser_oficial_sem_alterar_schemas():
    receita = FonteReceitaSintetica(FIXTURES).carregar("00123456", "2026-08")
    assert receita is not None
    creditos = receita.feeds["CREDITOS"]
    debitos = receita.feeds["DEBITOS"]
    assert creditos is not None and debitos is not None
    assert creditos.schema_version.startswith("rfb-1.0.0.") and len(creditos.sha256) == 64
    assert {fact.pa for fact in [*creditos.facts, *debitos.facts]} == {"2026-08"}
    keys = {fact.document_key for fact in creditos.facts}
    assert len(keys) == 6 and all(isinstance(key, str) and len(key) == 44 for key in keys)
    e103 = [f for f in creditos.facts if f.document_key == chave(FORNECEDOR_A, 103)]
    apropriado = next(f for f in e103 if f.metric == "CREDITO_APROPRIADO")
    assert apropriado.amount == Decimal("0.00") and apropriado.value_source == "OMITIDO_ZERO"


def test_pa_sem_creditos_da_receita_nao_inventa_fatos():
    receita = FonteReceitaSintetica(FIXTURES).carregar("00123456", "2026-09")
    assert receita is not None
    assert receita.feeds["CREDITOS"] is not None and receita.feeds["CREDITOS"].facts == ()
    assert [f.amount for f in receita.feeds["DEBITOS"].facts if f.metric == "DEBITO_APURADO"] == [Decimal("50.00")]


def test_matriz_sem_arquivo_de_creditos_tem_feed_ausente():
    receita = FonteReceitaSintetica(FIXTURES).carregar("00999999", "2026-08")
    assert receita is not None and receita.feeds["CREDITOS"] is None


def test_cenario_declara_escopos_e_corte_sap_sem_cobertura_da_receita():
    cenario = CenarioSintetico.carregar(FIXTURES)
    assert cenario.escopos() == {"00123456": ["2026-08", "2026-09"], "00999999": ["2026-08"]}
    periodo = cenario.periodo("00123456", "2026-09")
    assert periodo is not None and periodo.corte.isoformat() == "2026-10-05T12:00:00+00:00"
    # SPEC 05I: a cobertura da Receita vem do banco; o cenário não a declara mais.
    raw = json.loads((FIXTURES / "cenario.json").read_text(encoding="utf-8"))
    assert "coberturaReceita" not in json.dumps(raw)
    assert cenario.periodo("00123456", "2026-12") is None


def test_fonte_sap_por_escopo():
    sap = FonteSapSintetica(FIXTURES)
    lote_01 = sap.carregar("00123456", "2026-08")
    assert lote_01 is not None and lote_01.lote.pa == "2026-08"
    assert sap.carregar("00999999", "2026-08") is None


def test_lote_de_outro_escopo_e_fonte_indisponivel(tmp_path):
    copia = tmp_path / "relatorios"
    shutil.copytree(FIXTURES, copia)
    origem = copia / "00123456" / "sap-2026-08.json"
    data = json.loads(origem.read_text())
    data["baseCnpj"] = "00999999"
    origem.write_text(json.dumps(data))
    with pytest.raises(FonteIndisponivel):
        FonteSapSintetica(copia).carregar("00123456", "2026-08")


def test_arquivo_oficial_adulterado_e_fonte_indisponivel_nunca_total_parcial(tmp_path):
    copia = tmp_path / "relatorios"
    shutil.copytree(FIXTURES, copia)
    alvo = copia / "00123456" / "rfb-creditos.json"
    data = json.loads(alvo.read_text())
    data["apuracao"][0]["creditos"][0]["cbs"]["apurado"] = 1.001
    alvo.write_text(json.dumps(data))
    with pytest.raises(FonteIndisponivel):
        FonteReceitaSintetica(copia).carregar("00123456", "2026-08")


def test_diretorio_resolvido_de_forma_preguicosa(monkeypatch, tmp_path):
    monkeypatch.setenv("CBS_FIXTURES", str(tmp_path))
    assert fixtures_relatorios_dir() == tmp_path / "relatorios"
    monkeypatch.delenv("CBS_FIXTURES")
    assert fixtures_relatorios_dir() == FIXTURES


# ---- SPEC 05I · E2: calendário do cenário no passado (a persistência recusa ORIGIN_IN_FUTURE) ----

LIMITE_CALENDARIO = "2026-11-30T23:59:59+00:00"


def test_cenario_inteiro_no_passado_pelo_parser_oficial():
    from datetime import datetime

    from cbs.rfb_oficial import build_official_catalog

    limite = datetime.fromisoformat(LIMITE_CALENDARIO)
    catalogo = build_official_catalog()
    vistos = 0
    for path in sorted(FIXTURES.glob("*/rfb-*.json")):
        documento = json.loads(path.read_text(encoding="utf-8"))
        feed = {"rfb-debitos.json": "DEBITOS", "rfb-creditos.json": "CREDITOS",
                "rfb-recolhimentos.json": "RECOLHIMENTOS",  # SPEC 05K: recolhimentos da demonstração
                "rfb-pagamentos.json": "PAGAMENTOS"}[path.name]  # SPEC 05L: pagamentos da demonstração (Caixa)
        lote_rfb = catalogo.parse(feed, path.read_bytes(), documento["tiqueteSolicitacao"], path.parent.name)
        assert lote_rfb.generated_at <= limite
        for fato in lote_rfb.facts:
            vistos += 1
            assert fato.origin_at <= limite and fato.pa <= "2026-11"
            for nome in ("emissao", "registro", "vencimento"):
                if nome in fato.attributes:
                    assert fato.attributes[nome] <= LIMITE_CALENDARIO[:10]
    for path in sorted(FIXTURES.glob("*/sap-*.json")):
        carregado = ler_lote_sap(path.read_bytes())
        assert carregado.lote.corte <= limite and carregado.lote.pa <= "2026-11"
        assert path.name == f"sap-{carregado.lote.pa}.json"
    assert vistos > 0
