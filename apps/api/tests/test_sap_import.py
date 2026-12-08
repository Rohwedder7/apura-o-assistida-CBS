"""SPEC 03A · leitura e pré-validação do layout sintético sap-sint-1 (AT-02, AT-03 e parte do AT-21).

Somente arquivos sintéticos gerados em memória (tests/sap_fixtures.py). O layout e as constantes não são oficiais.
"""
import io
import zipfile

import pytest

from cbs.sap_import import (
    BLOCKING,
    ISSUE_MESSAGES,
    LAYOUT,
    REVIEW,
    ImportContext,
    Limits,
    ParseOptions,
    UploadRejected,
    detect_format,
    parse,
)
from tests.sap_fixtures import BASE, HEADER, KEY_A, KEY_B, MAPPING, ROWS, csv_bytes, rewrite_zip, xlsx_bytes

CSV_OPTIONS = ParseOptions(formato="CSV", localidade="pt-BR", mapeamento=MAPPING, linhaCabecalho=1, separador=";")
XLSX_OPTIONS = ParseOptions(formato="XLSX", localidade="pt-BR", mapeamento=MAPPING, linhaCabecalho=1, aba="Saidas")


def normalized(result):
    return [(r.line, r.status, r.cnpjBase, r.pa, r.documentKey, r.amount, r.metric) for r in result.rows]


def positions(result):
    return [(i.code, i.severity, i.sheet, i.line, i.column, i.field) for i in result.issues]


# ------------------------------------------------------------------ AT-02 · equivalência CSV × XLSX

def test_at02_csv_and_xlsx_with_same_rows_produce_same_canonical_values():
    from_csv = parse(csv_bytes(), CSV_OPTIONS, BASE)
    from_xlsx = parse(xlsx_bytes(), XLSX_OPTIONS, BASE)
    expected = [
        (2, "APTA", BASE, "2027-01", KEY_A, "1234.56", "DEBITO_APURADO"),
        (3, "APTA", BASE, "2027-01", KEY_B, "377.90", "DEBITO_APURADO"),
    ]
    assert normalized(from_csv) == expected
    assert normalized(from_xlsx) == expected
    assert from_csv.issues == [] and from_xlsx.issues == []
    # Valores originais preservados como texto; a chave com zeros à esquerda fica integral.
    assert from_csv.rows[0].original == from_xlsx.rows[0].original == {
        "cnpj_base": BASE, "competencia": "2027-01", "chave_documento": KEY_A, "valor": "1.234,56",
    }
    assert from_xlsx.rows[0].sheet == "Saidas" and from_csv.rows[0].sheet is None


def test_at02_layout_and_locale_are_identifiable_and_marked_pending():
    assert LAYOUT["versao"] == "sap-sint-1" and LAYOUT["sintetico"] is True
    assert LAYOUT["aprovacaoFiscal"] == "PENDENTE"
    assert LAYOUT["constantes"] == {
        "natureza": "DEBITO", "tipoDocumento": "55", "origemRfb": "0", "moeda": "BRL", "metrica": "DEBITO_APURADO",
    }
    context = ImportContext(environment="demo", baseCnpj=BASE, layoutVersion="sap-sint-1", localidade="pt-BR",
                            mapeamento=MAPPING, separador=";")
    assert context.options("CSV") == {"formato": "CSV", "localidade": "pt-BR", "mapeamento": MAPPING,
                                      "linhaCabecalho": 1, "separador": ";"}


def test_at02_csv_without_bom_quoted_newline_and_other_separator_keep_the_same_values():
    rows = [[BASE, "2027-01", KEY_A, '"1.234,56"']]
    data = csv_bytes(rows=rows, header=[*HEADER[:3], "cbs_valor"], separator=",", bom=False)
    options = CSV_OPTIONS.model_copy(update={"separador": ","})
    assert normalized(parse(data, options, BASE))[0][2:6] == (BASE, "2027-01", KEY_A, "1234.56")
    multiline = "cnpj_base;obs;competencia;chave;cbs_valor\r\n" + f'{BASE};"linha\r\nquebrada";2027-02;{KEY_B};10,00\r\n'
    multiline += f"{BASE};;2027-03;{KEY_A};1,5\r\n"
    result = parse(multiline.encode(), CSV_OPTIONS, BASE)
    assert [(r.line, r.pa, r.amount) for r in result.rows] == [(2, "2027-02", "10.00"), (4, "2027-03", "1.50")]


def test_at02_header_offset_and_blank_lines_are_ignored_only_by_explicit_rule_and_counted():
    data = csv_bytes(rows=[ROWS[0], ["", "", "", ""], ROWS[1]], preamble=["Relatório sintético", ""])
    result = parse(data, CSV_OPTIONS.model_copy(update={"linhaCabecalho": 3}), BASE)
    assert [r.line for r in result.rows] == [4, 6]
    assert result.ignored == {"ANTES_DO_CABECALHO": 2, "LINHA_VAZIA": 1}
    sheet = xlsx_bytes(rows=[ROWS[0], [None, None, None, None], ROWS[1]], preamble=[["Relatório"]])
    from_xlsx = parse(sheet, XLSX_OPTIONS.model_copy(update={"linhaCabecalho": 2}), BASE)
    assert [r.line for r in from_xlsx.rows] == [3, 5] and from_xlsx.ignored == {"ANTES_DO_CABECALHO": 1,
                                                                                 "LINHA_VAZIA": 1}


def test_at02_xlsx_numeric_amount_is_exact_or_flagged():
    rows = [[BASE, "2027-01", KEY_A, 1234.56], [BASE, "2027-01", KEY_B, 12.345]]
    result = parse(xlsx_bytes(rows=rows), XLSX_OPTIONS, BASE)
    assert result.rows[0].amount == "1234.56" and result.rows[0].status == "APTA"
    assert result.rows[1].status == "REJEITADA" and positions(result) == [
        ("SOBREPRECISAO", BLOCKING, "Saidas", 3, "D", "valor"),
    ]


def test_staging_hash_is_deterministic_for_same_raw_and_options():
    assert parse(csv_bytes(), CSV_OPTIONS, BASE).staging_sha256() == parse(csv_bytes(), CSV_OPTIONS, BASE).staging_sha256()
    other = CSV_OPTIONS.model_copy(update={"mapeamento": CSV_OPTIONS.mapeamento.model_copy(update={"valor": "chave"})})
    assert parse(csv_bytes(), other, BASE).staging_sha256() != parse(csv_bytes(), CSV_OPTIONS, BASE).staging_sha256()


# ------------------------------------------------------------------ AT-03 · rejeição com posição e causa

def test_at03_formula_in_mapped_column_blocks_with_sheet_line_and_column():
    rows = [[BASE, "2027-01", KEY_A, "=1000+234.56"], [BASE, "2027-01", KEY_B, "1,00", "=A1"]]
    result = parse(xlsx_bytes(rows=rows), XLSX_OPTIONS, BASE)
    assert positions(result) == [("FORMULA_EM_CAMPO_MAPEADO", BLOCKING, "Saidas", 2, "D", "valor")]
    assert [r.status for r in result.rows] == ["REJEITADA", "APTA"], "fórmula fora do mapeamento não bloqueia"
    assert result.rows[0].amount is None and result.rows[0].original["valor"] == "=1000+234.56"
    csv_formula = parse(csv_bytes(rows=[[BASE, "2027-01", KEY_A, "=SOMA(D1)"]]), CSV_OPTIONS, BASE)
    assert positions(csv_formula) == [("FORMULA_EM_CAMPO_MAPEADO", BLOCKING, None, 2, "4", "valor")]


def test_at03_numeric_or_damaged_keys_and_numeric_cnpj_are_rejected_with_position():
    rows = [
        [BASE, "2027-01", 3.527010012345601e43, "1,00"],
        [BASE, "2027-01", KEY_A[:-1], "1,00"],
        [123456, "2027-01", KEY_B, "1,00"],
        [BASE, "2027-01", "3,527E+43", "1,00"],
    ]
    result = parse(xlsx_bytes(rows=rows), XLSX_OPTIONS, BASE)
    assert positions(result) == [
        ("CHAVE_NUMERICA", BLOCKING, "Saidas", 2, "C", "chave_documento"),
        ("CHAVE_INVALIDA", BLOCKING, "Saidas", 3, "C", "chave_documento"),
        ("CNPJ_NUMERICO", BLOCKING, "Saidas", 4, "A", "cnpj_base"),
        ("CHAVE_INVALIDA", BLOCKING, "Saidas", 5, "C", "chave_documento"),
    ]
    assert all(r.status == "REJEITADA" for r in result.rows)


def test_at03_field_rules_scope_period_and_required():
    rows = [
        ["99999999", "2027-01", KEY_A, "1,00"],
        [BASE, "01/2027", KEY_A, "1,00"],
        [BASE, "2027-13", KEY_A, "1,00"],
        [BASE, "2027-01", KEY_A, ""],
        [BASE, "2027-01", KEY_A, "1.23,00"],
        [BASE, "2027-01", KEY_A, "R$ 1,00"],
        [BASE, "2027-01", KEY_A, "99.999.999.999.999.999,00"],
    ]
    codes = [i.code for i in parse(csv_bytes(rows=rows), CSV_OPTIONS, BASE).issues]
    assert codes == ["CNPJ_FORA_DO_ESCOPO", "COMPETENCIA_INVALIDA", "COMPETENCIA_INVALIDA", "CAMPO_OBRIGATORIO",
                     "VALOR_INVALIDO", "VALOR_INVALIDO", "VALOR_FORA_DO_LIMITE"]
    from datetime import datetime

    dated = parse(xlsx_bytes(rows=[[BASE, datetime(2027, 1, 1), KEY_A, "1,00"]]), XLSX_OPTIONS, BASE)
    assert positions(dated) == [("COMPETENCIA_TIPO_DATA", BLOCKING, "Saidas", 2, "B", "competencia")]


def test_at03_long_cell_is_not_stored_and_issues_never_carry_values():
    long_key = "9" * 300
    result = parse(csv_bytes(rows=[[BASE, "2027-01", long_key, "1,00"]]), CSV_OPTIONS, BASE)
    assert positions(result) == [("CAMPO_EXCEDE_TAMANHO", BLOCKING, None, 2, "3", "chave_documento")]
    assert "chave_documento" not in result.rows[0].original
    for issue in result.issues:
        assert set(vars(issue)) == {"code", "severity", "sheet", "line", "column", "field"}
    assert set(ISSUE_MESSAGES) >= {i.code for i in result.issues}


@pytest.mark.parametrize("header, code, column", [
    (["cnpj_base", "competencia", "cbs_valor"], "CABECALHO_AUSENTE", None),
    (["cnpj_base", "competencia", "chave", "cbs_valor", "CHAVE"], "CABECALHO_AMBIGUO", "5"),
    (["cnpj_base", "competencia", "chave", "cbs_valor", " chave "], "CABECALHO_AMBIGUO", "5"),
])
def test_at03_missing_or_ambiguous_header_blocks_the_whole_file(header, code, column):
    result = parse(csv_bytes(rows=[[BASE, "2027-01", KEY_A, "1,00", "x"]], header=header), CSV_OPTIONS, BASE)
    assert result.rows == []
    assert positions(result) == [(code, BLOCKING, None, 1, column, "chave_documento")]


def test_at03_header_line_beyond_file_and_unknown_sheet_block():
    result = parse(csv_bytes(), CSV_OPTIONS.model_copy(update={"linhaCabecalho": 40}), BASE)
    assert positions(result) == [("CABECALHO_FORA_DO_ARQUIVO", BLOCKING, None, 40, None, None)]
    missing = parse(xlsx_bytes(), XLSX_OPTIONS.model_copy(update={"aba": "Entradas"}), BASE)
    assert [i.code for i in missing.issues] == ["ABA_NAO_ENCONTRADA"] and missing.rows == []
    chosen = parse(xlsx_bytes(sheet="Outra", extra_sheets=["Saidas"]), XLSX_OPTIONS, BASE)
    assert [i.code for i in chosen.issues] == ["CABECALHO_AUSENTE"], "lê só a aba selecionada"


def test_at03_header_without_data_rows_blocks_instead_of_validating_an_empty_file():
    result = parse(csv_bytes(rows=[[" ", "", "", ""]]), CSV_OPTIONS, BASE)
    assert result.rows == [] and positions(result) == [("SEM_LINHAS_DE_DADOS", BLOCKING, None, None, None, None)]
    assert result.ignored == {"LINHA_VAZIA": 1}
    sheet = parse(xlsx_bytes(rows=[]), XLSX_OPTIONS, BASE)
    assert positions(sheet) == [("SEM_LINHAS_DE_DADOS", BLOCKING, "Saidas", None, None, None)]
    assert "SEM_LINHAS_DE_DADOS" in ISSUE_MESSAGES


def test_at03_row_limit_is_applied_while_reading_and_discards_rows():
    rows = [[BASE, "2027-01", KEY_A, "1,00"]] * 4
    result = parse(csv_bytes(rows=rows), CSV_OPTIONS, BASE, Limits(data_rows=3))
    assert result.rows == [] and positions(result) == [("LIMITE_LINHAS_EXCEDIDO", BLOCKING, None, 5, None, None)]
    assert parse(csv_bytes(rows=rows[:3]), CSV_OPTIONS, BASE, Limits(data_rows=3)).issues == []


def test_at03_issue_report_is_capped_and_says_so():
    rows = [[BASE, "2027-01", "x", "y"]] * 3
    result = parse(csv_bytes(rows=rows), CSV_OPTIONS, BASE, Limits(issues=4))
    assert [i.code for i in result.issues][-1] == "ERROS_TRUNCADOS" and len(result.issues) == 5
    assert [r.status for r in result.rows] == ["REJEITADA"] * 3


def test_at03_malformed_csv_and_bad_encoding_block():
    broken = f'cnpj_base;competencia;chave;cbs_valor\n{BASE};2027-01;"{KEY_A};1,00\n'.encode()
    assert [i.code for i in parse(broken, CSV_OPTIONS, BASE).issues] == ["CSV_MALFORMADO"]
    assert [i.code for i in parse("cnpj_base;x\n\xe7".encode("latin-1"), CSV_OPTIONS, BASE).issues] == [
        "CODIFICACAO_INVALIDA"]


# ------------------------------------------------------------------ AT-03 · segurança do XLSX

def _bomb(size=4 * 1024 * 1024):
    def inflate(content):
        return content.replace(b"</worksheet>", b"<!--" + b"0" * size + b"--></worksheet>")
    return rewrite_zip(xlsx_bytes(), replace={"xl/worksheets/sheet1.xml": inflate})


def test_at03_zip_bomb_is_stopped_by_real_uncompressed_size_and_ratio():
    bomb = _bomb()
    assert [i.code for i in parse(bomb, XLSX_OPTIONS, BASE, Limits(uncompressed_bytes=2 * 1024 * 1024, ratio=10**9)).issues] == [
        "LIMITE_DESCOMPACTADO_EXCEDIDO"]
    assert [i.code for i in parse(bomb, XLSX_OPTIONS, BASE, Limits(ratio=50)).issues] == ["RAZAO_COMPRESSAO_EXCEDIDA"]


def test_at03_dtd_and_external_entities_are_refused():
    def entity(content):
        return content.replace(b"<worksheet", b'<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><worksheet', 1)
    unsafe = rewrite_zip(xlsx_bytes(), replace={"xl/worksheets/sheet1.xml": entity})
    assert [i.code for i in parse(unsafe, XLSX_OPTIONS, BASE).issues] == ["ARQUIVO_INSEGURO"]


def test_at03_too_many_parts_and_corrupted_package_block():
    many = rewrite_zip(xlsx_bytes(), add={f"custom/p{i}.bin": b"x" for i in range(20)})
    assert [i.code for i in parse(many, XLSX_OPTIONS, BASE, Limits(zip_entries=10)).issues] == [
        "LIMITE_ENTRADAS_EXCEDIDO"]
    truncated = xlsx_bytes()[:-200]
    assert [i.code for i in parse(truncated, XLSX_OPTIONS, BASE).issues] == ["ARQUIVO_CORROMPIDO"]


# ------------------------------------------------------------------ AT-03 · detecção na entrada (413/415/422)

def test_at03_detection_by_content_and_extension():
    assert detect_format("saidas.csv", csv_bytes()) == "CSV"
    assert detect_format("C:\\exportacao\\saidas.XLSX", xlsx_bytes()) == "XLSX"
    cases = [
        ("saidas.xls", b"\xd0\xcf\x11\xe0" + b"0" * 100, 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.xlsx", b"\xd0\xcf\x11\xe0" + b"0" * 100, 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.xlsm", xlsx_bytes(), 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.csv", xlsx_bytes(), 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.xlsx", csv_bytes(), 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.txt", csv_bytes(), 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.csv", b"a;b\x00c", 415, "FORMATO_NAO_SUPORTADO"),
        ("saidas.csv", "a;ç".encode("latin-1"), 422, "CODIFICACAO_INVALIDA"),
        ("saidas.csv", b"", 422, "ARQUIVO_VAZIO"),
        ("saidas.xlsx", b"PK\x03\x04quebrado", 422, "ARQUIVO_CORROMPIDO"),
    ]
    for name, data, status, code in cases:
        with pytest.raises(UploadRejected) as caught:
            detect_format(name, data)
        assert (caught.value.status, caught.value.code) == (status, code), name


def test_at03_macro_package_and_size_limits_are_refused_at_entry():
    macro = rewrite_zip(xlsx_bytes(), add={"xl/vbaProject.bin": b"sintetico"})
    with pytest.raises(UploadRejected) as caught:
        detect_format("saidas.xlsx", macro)
    assert (caught.value.status, caught.value.code) == (415, "FORMATO_NAO_SUPORTADO")
    enabled = rewrite_zip(xlsx_bytes(), replace={"[Content_Types].xml": lambda c: c.replace(
        b"spreadsheetml.sheet.main+xml", b"sheet.macroEnabled.main+xml")})
    with pytest.raises(UploadRejected):
        detect_format("saidas.xlsx", enabled)
    with pytest.raises(UploadRejected) as caught:
        detect_format("saidas.csv", csv_bytes(), Limits(input_bytes=10))
    assert (caught.value.status, caught.value.code) == (413, "ARQUIVO_EXCEDE_LIMITE")
    with pytest.raises(UploadRejected) as caught:
        detect_format("saidas.xlsx", _bomb(), Limits(uncompressed_bytes=1024 * 1024))
    assert (caught.value.status, caught.value.code) == (413, "ARQUIVO_DESCOMPACTADO_EXCEDE_LIMITE")
    with zipfile.ZipFile(io.BytesIO(xlsx_bytes())) as package:
        assert "xl/vbaProject.bin" not in package.namelist()


def test_context_requires_format_specific_options_and_distinct_columns():
    base = {"environment": "demo", "baseCnpj": BASE, "layoutVersion": "sap-sint-1", "localidade": "pt-BR",
            "mapeamento": MAPPING}
    with pytest.raises(UploadRejected):
        ImportContext(**base).options("CSV")
    with pytest.raises(UploadRejected):
        ImportContext(**base, separador=";").options("XLSX")
    with pytest.raises(ValueError):
        ImportContext(**{**base, "mapeamento": {**MAPPING, "valor": "CHAVE"}}, separador=";")
    with pytest.raises(ValueError):
        ImportContext(**{**base, "layoutVersion": "sap-real"}, separador=";")


# ------------------------------------------------------------------ AT-21 (parcial) · sinal e escala

def test_at21_overprecision_blocks_and_negative_sign_goes_to_review_with_raw_preserved():
    rows = [[BASE, "2027-01", KEY_A, "1.234,567"], [BASE, "2027-01", KEY_B, "-1.234,56"]]
    for data, options, sheet, column in ((csv_bytes(rows=rows), CSV_OPTIONS, None, "4"),
                                         (xlsx_bytes(rows=rows), XLSX_OPTIONS, "Saidas", "D")):
        result = parse(data, options, BASE)
        assert positions(result) == [
            ("SOBREPRECISAO", BLOCKING, sheet, 2, column, "valor"),
            ("SINAL_NEGATIVO", REVIEW, sheet, 3, column, "valor"),
        ]
        over, negative = result.rows
        assert (over.status, over.amount, over.original["valor"]) == ("REJEITADA", None, "1.234,567")
        # Sem conversão automática: o valor normalizado conserva o sinal e a linha fica em revisão.
        assert (negative.status, negative.amount, negative.original["valor"]) == ("REVISAO", "-1234.56", "-1.234,56")
