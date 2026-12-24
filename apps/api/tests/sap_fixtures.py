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


# ---- Layout sap-nfe-1 (SPEC 03C F3): o arquivo sai do próprio modelo que o usuário baixa. ----

CODIGO = "0001"


def chave_nfe(numero, cnpj=BASE + "000100", modelo="55"):
    """Chave sintética coerente com o número da nota; o DV fica zerado de propósito (o layout não o confere)."""
    return f"352612{cnpj}{modelo}001{str(numero).zfill(9)}1123456780"


def nota(numero="123", operacao="Saída", /, **campos):
    """Uma linha válida do modelo, na ordem das colunas. `campos` troca valores pelo nome curto."""
    linha = {"empresa": CODIGO, "periodo": "12/2026", "numero": numero, "chave": chave_nfe(numero),
             "operacao": operacao, "cfop": "5102" if operacao == "Saída" else "1102", "total": "1.000,00",
             "cbs": "9,00", **campos}
    return list(linha.values())


def modelo_preenchido(linhas, cabecalho=None, aba=None):
    """Abre o arquivo de gerar_modelo(), preenche a partir da linha 2 e salva, como faria o usuário no Excel."""
    from cbs.sap_modelo import ABA_DADOS, gerar_modelo

    pasta = openpyxl.load_workbook(io.BytesIO(gerar_modelo()))
    folha = pasta[ABA_DADOS]
    if cabecalho is not None:
        folha.delete_rows(1)
        folha.insert_rows(1)
        for indice, nome in enumerate(cabecalho, start=1):
            folha.cell(row=1, column=indice, value=nome)
    for numero, linha in enumerate(linhas, start=2):
        for indice, valor in enumerate(linha, start=1):
            if valor is not None:
                folha.cell(row=numero, column=indice, value=valor)
    if aba is not None:
        folha.title = aba
    destino = io.BytesIO()
    pasta.save(destino)
    return destino.getvalue()
