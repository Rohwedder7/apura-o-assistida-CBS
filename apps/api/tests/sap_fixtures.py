"""Geradores de arquivos SAP sintéticos (SPEC 03A). Nenhum arquivo ou dado real; tudo é montado em memória."""
import io
import zipfile

import openpyxl

BASE = "00123456"
# Chave sintética de 44 dígitos com zeros à esquerda (perderia dígitos se fosse número no Excel).
KEY_A = "00270100123456000100550010000001231000001234"
KEY_B = "35270100123456000100550010000001241000001234"
HEADER = ["cnpj_base", "competencia", "chave", "cbs_valor"]
MAPPING = {"cnpj_base": "cnpj_base", "competencia": "competencia", "chave_documento": "chave", "valor": "cbs_valor"}
ROWS = [[BASE, "2027-01", KEY_A, "1.234,56"], [BASE, "2027-01", KEY_B, "377,90"]]


def csv_bytes(rows=ROWS, header=HEADER, separator=";", bom=True, preamble=()):
    lines = [*preamble, separator.join(header), *(separator.join(row) for row in rows)]
    text = "\r\n".join(lines) + "\r\n"
    return ("\ufeff" if bom else "").encode() + text.encode("utf-8")


def xlsx_bytes(rows=ROWS, header=HEADER, sheet="Saidas", extra_sheets=(), preamble=()):
    """Células de texto viram string; números e fórmulas (texto iniciado por =) seguem o tipo do openpyxl."""
    workbook = openpyxl.Workbook()
    worksheet = workbook.active
    worksheet.title = sheet
    for line in preamble:
        worksheet.append(list(line))
    worksheet.append(header)
    for row in rows:
        worksheet.append(row)
    for name in extra_sheets:
        workbook.create_sheet(name).append(["outra"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def rewrite_zip(data, replace=None, add=None, drop=()):
    """Copia o pacote XLSX trocando, acrescentando ou removendo partes (para os casos de segurança)."""
    replace, add = replace or {}, add or {}
    source = zipfile.ZipFile(io.BytesIO(data))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as target:
        for info in source.infolist():
            if info.filename in drop:
                continue
            content = source.read(info.filename)
            if info.filename in replace:
                value = replace[info.filename]
                content = value(content) if callable(value) else value
            target.writestr(info.filename, content)
        for name, content in add.items():
            target.writestr(name, content)
    return buffer.getvalue()
