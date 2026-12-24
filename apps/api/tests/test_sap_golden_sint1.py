"""SPEC 03C F3 · golden do sap-sint-1: o staging já gravado (hash e payload) não pode mudar com o layout sap-nfe-1.

Os valores foram medidos no commit ad1e7f2, antes de qualquer mudança no parser. Um valor diferente aqui faria a
retentativa de um job antigo falhar com STAGING_DIVERGENTE. Não atualize os números para fazer o teste passar.
"""
import hashlib

from sap_fixtures import BASE, KEY_A, KEY_B, MAPPING, csv_bytes, xlsx_bytes

from cbs.jobs import canonical_json
from cbs.sap_drafts import issue_payload, row_payload
from cbs.sap_import import ImportContext, ParseOptions, parse

ROWS = [
    [BASE, "2027-01", KEY_A, "1.234,56"],
    [BASE, "2027-02", KEY_B, "-10,00"],       # revisão
    [BASE, "2027-13", "123", "1,005"],        # rejeitada em três campos
    ["99999999", "", KEY_A, "=1+1"],
    ["", "", "", ""],                         # vazia, contada
]
STAGING = {
    "CSV": "611e514fb03440d16b75ab65af96f50a0d6487a0f2b74dcc405e47d6c81dd35a",
    "XLSX": "d73dd6eb4bd66a23d43a26021c88ad529eed77d448554d0ce103396ce8e37095",
}
PAYLOAD = {
    "CSV": "13d8e5d0a2d2182c8fadab6dd3f756201565b33c4351e4e033ceeda6cddaab6c",
    "XLSX": "c814d02952cbfa53974442bacac5fbc9ddb1272157179f93247a5a7075f11528",
}
OPCOES = {
    "CSV": "08d7d0ccd374150ad5d9c5aa535eea69c438ec5aff41334e6eb5ae1d96d12c6d",
    "XLSX": "8d3185162a4d57643cf0779512386b387eb4b3f930c82839ed1bc4312ea9f02f",
}
CAMPOS_LINHA = {"ordinal", "sheet", "line", "status", "original", "cnpjBase", "pa", "documentKey", "amount", "metric"}


def _sha(value) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def _medir(fmt: str):
    extra = {"separador": ";"} if fmt == "CSV" else {"aba": "Saidas"}
    contexto = ImportContext.model_validate({
        "environment": "demo", "baseCnpj": BASE, "layoutVersion": "sap-sint-1", "localidade": "pt-BR",
        "mapeamento": MAPPING, **extra})
    opcoes = contexto.options(fmt)
    dados = csv_bytes(rows=ROWS) if fmt == "CSV" else xlsx_bytes(rows=ROWS)
    resultado = parse(dados, ParseOptions.model_validate(opcoes), BASE)
    linhas = [row_payload(row) for row in resultado.rows]
    problemas = [issue_payload(n, issue) for n, issue in enumerate(resultado.issues, start=1)]
    return resultado.staging_sha256(), _sha({"linhas": linhas, "problemas": problemas}), _sha(opcoes), linhas


def test_golden_staging_payload_e_opcoes_do_sap_sint_1():
    for fmt in ("CSV", "XLSX"):
        staging, payload, opcoes, linhas = _medir(fmt)
        assert len(linhas) == 4
        assert all(set(linha) == CAMPOS_LINHA for linha in linhas), "campo novo só vai no payload quando tem valor"
        assert (staging, payload, opcoes) == (STAGING[fmt], PAYLOAD[fmt], OPCOES[fmt]), fmt
