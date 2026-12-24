"""Leitura e pré-validação de arquivo SAP (SPEC 03A, ADR 009). Layout sintético sap-sint-1; nada aqui é oficial.

Fluxo: a API detecta o formato (detect_format) e guarda o bruto; o worker SAP_IMPORT lê o bruto e chama parse(). O
resultado é determinístico para o mesmo bruto e as mesmas opções: linhas (original + normalizado) e inconsistências com
aba, linha e coluna, sem citar valores. Erros de arquivo (limite, segurança, cabeçalho) bloqueiam o arquivo inteiro e
nenhuma linha é registrada.

Regras do layout sintético (aprovação fiscal PENDENTE):
- competência AAAA-MM em texto; data do Excel não é convertida (pede reexportação como texto);
- chave do documento com 44 dígitos em texto; número no Excel é rejeitado (já pode ter perdido dígitos);
- valor pt-BR (milhar com ponto opcional, vírgula decimal) com no máximo duas casas; sobreprecisão bloqueia;
- sinal negativo não é convertido: a linha vai para revisão com o valor bruto preservado;
- fórmula em campo mapeado bloqueia; linhas totalmente vazias são ignoradas e contadas (regra explícita do layout).
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import unicodedata
import zipfile
import zlib
from collections.abc import Iterator
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator

from cbs.batches import Environment
from cbs.rfb_feeds import PA_PATTERN

LAYOUT_VERSION = "sap-sint-1"
MIB = 1024 * 1024
MAX_INPUT_BYTES = 25 * MIB
MAX_UNCOMPRESSED_BYTES = 150 * MIB
MAX_DATA_ROWS = 100_000
MAX_ZIP_ENTRIES = 512
MAX_COMPRESSION_RATIO = 200
RATIO_FLOOR_BYTES = MIB
MAX_CELL_CHARS = 256
MAX_ISSUES = 10_000
MAX_HEADER_LINE = 50

FIELDS = ("cnpj_base", "competencia", "chave_documento", "valor")
# Constantes do layout sintético (PRD §3.1): o cabeçalho do CSV do starter não prova que valem para o SAP real.
LAYOUT: dict[str, Any] = {
    "versao": LAYOUT_VERSION,
    "sintetico": True,
    "aprovacaoFiscal": "PENDENTE",
    "campos": list(FIELDS),
    "constantes": {
        "natureza": "DEBITO", "tipoDocumento": "55", "origemRfb": "0", "moeda": "BRL", "metrica": "DEBITO_APURADO",
    },
    "regras": {
        "competencia": "AAAA-MM em texto",
        "chaveDocumento": "44 dígitos em texto",
        "valor": "pt-BR, até 2 casas decimais, sem conversão de sinal",
        "linhasVazias": "IGNORAR_E_CONTAR",
    },
}
METRIC = LAYOUT["constantes"]["metrica"]
BLOCKING = "BLOQUEANTE"
REVIEW = "REVISAO"

ISSUE_MESSAGES: dict[str, str] = {
    "CABECALHO_AUSENTE": "Coluna mapeada não encontrada na linha de cabeçalho.",
    "CABECALHO_AMBIGUO": "Mais de uma coluna corresponde ao cabeçalho mapeado.",
    "CABECALHO_FORA_DO_ARQUIVO": "A linha de cabeçalho informada não existe no arquivo.",
    "ABA_NAO_ENCONTRADA": "A aba selecionada não existe na planilha.",
    "SEM_LINHAS_DE_DADOS": "O arquivo não tem linhas de dados depois do cabeçalho.",
    "LIMITE_LINHAS_EXCEDIDO": "O arquivo excede o limite de 100 mil linhas de dados.",
    "LIMITE_DESCOMPACTADO_EXCEDIDO": "A planilha excede o limite de 150 MiB descompactados.",
    "LIMITE_ENTRADAS_EXCEDIDO": "A planilha contém mais partes internas do que o permitido.",
    "RAZAO_COMPRESSAO_EXCEDIDA": "A planilha tem taxa de compressão acima do limite de segurança.",
    "ARQUIVO_INSEGURO": "A planilha contém construção não permitida (DTD, entidade ou criptografia).",
    "ARQUIVO_CORROMPIDO": "O arquivo não pôde ser lido; gere uma nova exportação.",
    "CSV_MALFORMADO": "Registro CSV malformado (aspas ou separador).",
    "CODIFICACAO_INVALIDA": "O arquivo não está em UTF-8.",
    "ERROS_TRUNCADOS": "Há mais inconsistências do que o relatório registra; corrija as listadas e reenvie.",
    "FORMULA_EM_CAMPO_MAPEADO": "Fórmula em campo mapeado; exporte o valor calculado como texto.",
    "VALOR_ERRO_PLANILHA": "Célula com erro da planilha em campo mapeado.",
    "CAMPO_OBRIGATORIO": "Campo obrigatório vazio.",
    "CAMPO_EXCEDE_TAMANHO": "Conteúdo da célula acima de 256 caracteres.",
    "TIPO_INVALIDO": "Tipo de célula não aceito neste campo.",
    "CNPJ_INVALIDO": "CNPJ base deve ter 8 dígitos em texto.",
    "CNPJ_NUMERICO": "CNPJ base salvo como número pode ter perdido zeros; exporte como texto.",
    "CNPJ_FORA_DO_ESCOPO": "CNPJ base da linha difere do escopo da importação.",
    "COMPETENCIA_INVALIDA": "Competência deve estar no formato AAAA-MM.",
    "COMPETENCIA_TIPO_DATA": "Competência salva como data; exporte como texto AAAA-MM.",
    "CHAVE_INVALIDA": "Chave do documento deve ter 44 dígitos.",
    "CHAVE_NUMERICA": "Chave salva como número pode ter perdido dígitos; exporte como texto.",
    "VALOR_INVALIDO": "Valor fora do formato pt-BR aceito pelo layout.",
    "VALOR_FORA_DO_LIMITE": "Valor acima do limite numérico aceito.",
    "SOBREPRECISAO": "Valor com mais de duas casas decimais; o layout não define arredondamento.",
    "SINAL_NEGATIVO": "Valor negativo exige revisão; o sinal não é convertido automaticamente.",
}

CNPJ_BASE = re.compile(r"^[0-9]{8}$")
KEY = re.compile(r"^[0-9]{44}$")
PA = re.compile(PA_PATTERN)
AMOUNT = re.compile(r"^(-)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$")
AMOUNT_CEILING = Decimal(10) ** 16
HEADER_LABEL = r"^[^\x00-\x1f\x7f]{1,64}$"
SHEET = r"^[^\x00-\x1f\x7f\\/?*\[\]:]{1,31}$"
XML_SUFFIXES = (".xml", ".rels", ".vml")
FORBIDDEN_MARKERS = (b"<!doctype", b"<!entity")


class UploadRejected(Exception):
    """Arquivo recusado antes de virar rascunho. status: 413, 415 ou 422; code do catálogo de cbs.jobs."""

    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status = status
        self.code = code


# ---------------------------------------------------------------- contexto (mapeamento escolhido pelo operador)

Label = Annotated[StrictStr, Field(pattern=HEADER_LABEL)]


class Mapping(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cnpj_base: Label
    competencia: Label
    chave_documento: Label
    valor: Label


class ImportContext(BaseModel):
    """Parte `contexto` (JSON) do multipart. O operador envia o mapeamento antes da leitura; mudar o mapeamento gera
    outro rascunho sobre o mesmo bruto."""

    model_config = ConfigDict(extra="forbid")

    environment: Environment
    baseCnpj: Annotated[StrictStr, Field(pattern=r"^[0-9A-Z]{8}$")]
    layoutVersion: Literal["sap-sint-1"]
    localidade: Literal["pt-BR"]
    mapeamento: Mapping
    separador: Literal[";", ",", "\t", "|"] | None = None
    aba: Annotated[StrictStr, Field(pattern=SHEET)] | None = None
    linhaCabecalho: Annotated[StrictInt, Field(ge=1, le=MAX_HEADER_LINE)] = 1

    @model_validator(mode="after")
    def _distinct_columns(self) -> ImportContext:
        labels = [_fold(value) for value in self.mapeamento.model_dump().values()]
        if len(set(labels)) != len(labels):
            raise ValueError("mapeamento repete coluna")
        return self

    def options(self, fmt: str) -> dict[str, Any]:
        """Opções que entram no optionsSha256 (calculado pela persistência). Exige campos coerentes com o formato."""
        if fmt == "CSV" and (self.separador is None or self.aba is not None):
            raise UploadRejected(422, "CONTEXTO_INVALIDO")
        if fmt == "XLSX" and (self.aba is None or self.separador is not None):
            raise UploadRejected(422, "CONTEXTO_INVALIDO")
        options: dict[str, Any] = {
            "formato": fmt, "localidade": self.localidade, "mapeamento": self.mapeamento.model_dump(),
            "linhaCabecalho": self.linhaCabecalho,
        }
        options["separador" if fmt == "CSV" else "aba"] = self.separador if fmt == "CSV" else self.aba
        return options


class ParseOptions(BaseModel):
    """Opções gravadas no rascunho e relidas pelo worker (validação estrita: nada além do que a API gravou)."""

    model_config = ConfigDict(extra="forbid")

    formato: Literal["CSV", "XLSX"]
    localidade: Literal["pt-BR"]
    mapeamento: Mapping
    linhaCabecalho: Annotated[StrictInt, Field(ge=1, le=MAX_HEADER_LINE)]
    separador: Literal[";", ",", "\t", "|"] | None = None
    aba: Annotated[StrictStr, Field(pattern=SHEET)] | None = None


def _fold(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().casefold()


# ---------------------------------------------------------------- detecção na API (barata, antes de gravar o bruto)

@dataclass(frozen=True)
class Limits:
    input_bytes: int = MAX_INPUT_BYTES
    uncompressed_bytes: int = MAX_UNCOMPRESSED_BYTES
    data_rows: int = MAX_DATA_ROWS
    zip_entries: int = MAX_ZIP_ENTRIES
    ratio: int = MAX_COMPRESSION_RATIO
    ratio_floor: int = RATIO_FLOOR_BYTES
    issues: int = MAX_ISSUES


DEFAULT_LIMITS = Limits()


def _extension(filename: str | None) -> str:
    name = (filename or "").rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def detect_format(filename: str | None, data: bytes, limits: Limits = DEFAULT_LIMITS) -> str:
    """CSV ou XLSX pelo conteúdo, conferido com a extensão. XLS/XLSM/XLSB/desconhecido = 415; limites = 413."""
    if len(data) > limits.input_bytes:
        raise UploadRejected(413, "ARQUIVO_EXCEDE_LIMITE")
    if not data:
        raise UploadRejected(422, "ARQUIVO_VAZIO")
    extension = _extension(filename)
    if data.startswith(b"\xd0\xcf\x11\xe0") or extension not in ("csv", "xlsx"):
        # OLE/CFB: XLS antigo ou pacote criptografado. Extensões xls, xlsm, xlsb e outras ficam de fora.
        raise UploadRejected(415, "FORMATO_NAO_SUPORTADO")
    if data.startswith(b"PK\x03\x04"):
        if extension != "xlsx":
            raise UploadRejected(415, "FORMATO_NAO_SUPORTADO")
        _inspect_package(data, limits)
        return "XLSX"
    if extension != "csv" or b"\x00" in data:
        raise UploadRejected(415, "FORMATO_NAO_SUPORTADO")
    try:
        data.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise UploadRejected(422, "CODIFICACAO_INVALIDA") from error
    return "CSV"


def _inspect_package(data: bytes, limits: Limits) -> None:
    """Diretório do ZIP: legível, sem macro, dentro do limite declarado. O limite real é medido no worker."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            entries = package.infolist()
            names = {entry.filename for entry in entries}
            if len(entries) > limits.zip_entries:
                raise UploadRejected(413, "ARQUIVO_DESCOMPACTADO_EXCEDE_LIMITE")
            if sum(entry.file_size for entry in entries) > limits.uncompressed_bytes:
                raise UploadRejected(413, "ARQUIVO_DESCOMPACTADO_EXCEDE_LIMITE")
            if "[Content_Types].xml" not in names or "xl/workbook.xml" not in names:
                raise UploadRejected(422, "ARQUIVO_CORROMPIDO")
            content_types = package.read("[Content_Types].xml") if package.getinfo(
                "[Content_Types].xml").file_size <= MIB else b""
    except zipfile.BadZipFile as error:
        raise UploadRejected(422, "ARQUIVO_CORROMPIDO") from error
    if any(name.lower().endswith("vbaproject.bin") for name in names) or b"macroEnabled" in content_types:
        raise UploadRejected(415, "FORMATO_NAO_SUPORTADO")
    if b"spreadsheetml.sheet.main+xml" not in content_types:
        raise UploadRejected(415, "FORMATO_NAO_SUPORTADO")


# ---------------------------------------------------------------- resultado

@dataclass(frozen=True)
class Issue:
    code: str
    severity: str
    sheet: str | None = None
    line: int | None = None
    column: str | None = None
    field: str | None = None


@dataclass
class Row:
    ordinal: int
    sheet: str | None
    line: int
    status: str
    original: dict[str, str]
    cnpjBase: str | None = None
    pa: str | None = None
    documentKey: str | None = None
    amount: str | None = None
    metric: str = METRIC
    # Só no layout sap-nfe-1 (SPEC 03C); nulos ficam fora do hash e do payload, que no sap-sint-1 não mudam.
    empresaCodigo: str | None = None
    operacao: str | None = None
    cfop: str | None = None
    numeroNf: str | None = None
    valorTotal: str | None = None

    def nfe_values(self) -> dict[str, str]:
        return {name: value for name in NFE_ROW_FIELDS if (value := getattr(self, name)) is not None}

    def staged(self) -> dict[str, Any]:
        base = {name: value for name, value in asdict(self).items() if name not in NFE_ROW_FIELDS}
        return {**base, **self.nfe_values()}


NFE_ROW_FIELDS = ("empresaCodigo", "operacao", "cfop", "numeroNf", "valorTotal")


@dataclass
class ParseResult:
    rows: list[Row] = field(default_factory=list)
    issues: list[Issue] = field(default_factory=list)
    ignored: dict[str, int] = field(default_factory=dict)

    def staging_sha256(self) -> str:
        """Hash do conteúdo de staging (linhas, inconsistências e ignoradas): o mesmo bruto e opções dão o mesmo valor."""
        body = {
            "rows": [row.staged() for row in self.rows],
            "issues": [asdict(issue) for issue in self.issues],
            "ignored": dict(sorted(self.ignored.items())),
        }
        text = json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(text.encode("utf-8")).hexdigest()


class FileProblem(Exception):
    def __init__(self, code: str, sheet: str | None = None, line: int | None = None, column: str | None = None,
                 field_name: str | None = None):
        super().__init__(code)
        self.issue = Issue(code, BLOCKING, sheet, line, column, field_name)


# ---------------------------------------------------------------- células

@dataclass(frozen=True)
class Cell:
    kind: str  # text | number | date | bool | formula | error | empty
    raw: str = ""
    number: int | float | None = None


EMPTY = Cell("empty")


def _text_cell(value: str) -> Cell:
    if value == "":
        return EMPTY
    if value.lstrip().startswith("="):
        return Cell("formula", value)
    return Cell("text", value)


def _blank(cell: Cell) -> bool:
    return cell.kind == "empty" or (cell.kind == "text" and not cell.raw.strip())


def _csv_lines(data: bytes, separator: str) -> Iterator[tuple[int, list[Cell]]]:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise FileProblem("CODIFICACAO_INVALIDA") from error
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=separator, strict=True)
    previous = 0
    while True:
        try:
            record = next(reader)
        except StopIteration:
            return
        except csv.Error as error:
            raise FileProblem("CSV_MALFORMADO", line=reader.line_num or None) from error
        start, previous = previous + 1, reader.line_num
        yield start, [_text_cell(value) for value in record]


def _xlsx_cell(cell: Any) -> Cell:
    value = getattr(cell, "value", None)
    kind = getattr(cell, "data_type", "n")
    if value is None:
        return EMPTY
    if kind == "f":
        return Cell("formula", str(value))
    if kind == "e":
        return Cell("error", str(value))
    if isinstance(value, bool):
        return Cell("bool", "VERDADEIRO" if value else "FALSO")
    if isinstance(value, (datetime, date, time)):
        return Cell("date", value.isoformat())
    if isinstance(value, (int, float)):
        return Cell("number", repr(value), value)
    if isinstance(value, str):
        return _text_cell(value)
    return Cell("error", type(value).__name__)


def _check_package(data: bytes, limits: Limits) -> None:
    """Descompacta cada parte em blocos, medindo o volume real (não o declarado), a razão e marcadores de DTD."""
    total = 0
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            entries = package.infolist()
            if len(entries) > limits.zip_entries:
                raise FileProblem("LIMITE_ENTRADAS_EXCEDIDO")
            for entry in entries:
                if entry.flag_bits & 0x1:
                    raise FileProblem("ARQUIVO_INSEGURO")
                scan = entry.filename.lower().endswith(XML_SUFFIXES)
                size, tail = 0, b""
                with package.open(entry) as stream:
                    while chunk := stream.read(64 * 1024):
                        size += len(chunk)
                        total += len(chunk)
                        if total > limits.uncompressed_bytes:
                            raise FileProblem("LIMITE_DESCOMPACTADO_EXCEDIDO")
                        if size > limits.ratio_floor and size > limits.ratio * max(entry.compress_size, 1):
                            raise FileProblem("RAZAO_COMPRESSAO_EXCEDIDA")
                        if scan:
                            window = (tail + chunk).lower()
                            if any(marker in window for marker in FORBIDDEN_MARKERS):
                                raise FileProblem("ARQUIVO_INSEGURO")
                            tail = window[-16:]
    except (zipfile.BadZipFile, zlib.error, EOFError, OSError, NotImplementedError) as error:
        raise FileProblem("ARQUIVO_CORROMPIDO") from error


def _xlsx_lines(data: bytes, sheet_name: str, limits: Limits) -> Iterator[tuple[int, list[Cell]]]:
    _check_package(data, limits)
    # Importação tardia: o openpyxl usa o defusedxml (instalado) para todo XML; data_only=False expõe as fórmulas.
    import openpyxl
    from openpyxl.utils.exceptions import InvalidFileException

    try:
        workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    except (InvalidFileException, zipfile.BadZipFile, KeyError, ValueError, TypeError, OSError) as error:
        raise FileProblem("ARQUIVO_CORROMPIDO") from error
    except Exception as error:  # defusedxml (DTDForbidden, EntitiesForbidden...) e XML inválido
        raise FileProblem("ARQUIVO_INSEGURO" if type(error).__module__.startswith("defusedxml") else
                          "ARQUIVO_CORROMPIDO") from error
    try:
        if sheet_name not in workbook.sheetnames:
            raise FileProblem("ABA_NAO_ENCONTRADA", sheet=None)
        worksheet = workbook[sheet_name]
        if not hasattr(worksheet, "iter_rows"):
            raise FileProblem("ABA_NAO_ENCONTRADA", sheet=None)
        worksheet.reset_dimensions()
        try:
            for line, cells in enumerate(worksheet.iter_rows(), start=1):
                yield line, [_xlsx_cell(cell) for cell in cells]
        except FileProblem:
            raise
        except Exception as error:
            module = type(error).__module__
            raise FileProblem("ARQUIVO_INSEGURO" if module.startswith("defusedxml") else "ARQUIVO_CORROMPIDO",
                              sheet=sheet_name) from error
    finally:
        workbook.close()


def _column_label(fmt: str, index: int) -> str:
    if fmt == "XLSX":
        from openpyxl.utils import get_column_letter

        return get_column_letter(index + 1)
    return str(index + 1)


# ---------------------------------------------------------------- validação por campo

@dataclass
class _Outcome:
    original: str | None
    value: str | None
    issue: tuple[str, str] | None = None  # (code, severity)


def _amount_text(raw: str) -> _Outcome:
    match = AMOUNT.fullmatch(raw.strip())
    if not match:
        return _Outcome(raw, None, ("VALOR_INVALIDO", BLOCKING))
    sign, integer, decimals = match.groups()
    if decimals is not None and len(decimals) > 2:
        return _Outcome(raw, None, ("SOBREPRECISAO", BLOCKING))
    value = Decimal(f"{integer.replace('.', '')}.{decimals or '0'}")
    return _amount_checked(raw, -value if sign else value, negative=bool(sign))


def _amount_number(raw: str, number: float) -> _Outcome:  # int também (Decimal exato)
    try:
        value = Decimal(number) if isinstance(number, int) else Decimal(repr(number))
    except InvalidOperation:
        return _Outcome(raw, None, ("VALOR_INVALIDO", BLOCKING))
    if not value.is_finite():
        return _Outcome(raw, None, ("VALOR_INVALIDO", BLOCKING))
    if value.as_tuple().exponent < -2 and value != value.quantize(Decimal("0.01")):
        return _Outcome(raw, None, ("SOBREPRECISAO", BLOCKING))
    return _amount_checked(raw, value, negative=value < 0)


def _amount_checked(raw: str, value: Decimal, negative: bool) -> _Outcome:
    if abs(value) >= AMOUNT_CEILING:
        return _Outcome(raw, None, ("VALOR_FORA_DO_LIMITE", BLOCKING))
    text = f"{value.quantize(Decimal('0.01')):.2f}"
    if text == "-0.00":
        text = "0.00"
    if negative:
        return _Outcome(raw, text, ("SINAL_NEGATIVO", REVIEW))
    return _Outcome(raw, text)


def _refused_cell(cell: Cell) -> _Outcome | None:
    """Recusas que não dependem do campo (fórmula, tamanho, erro da planilha, vazio, booleano). None = siga."""
    if cell.kind == "formula":
        return _Outcome(cell.raw if len(cell.raw) <= MAX_CELL_CHARS else None, None,
                        ("FORMULA_EM_CAMPO_MAPEADO", BLOCKING))
    if len(cell.raw) > MAX_CELL_CHARS:
        return _Outcome(None, None, ("CAMPO_EXCEDE_TAMANHO", BLOCKING))
    if cell.kind == "error":
        return _Outcome(cell.raw, None, ("VALOR_ERRO_PLANILHA", BLOCKING))
    if _blank(cell):
        return _Outcome(cell.raw or None, None, ("CAMPO_OBRIGATORIO", BLOCKING))
    if cell.kind == "bool":
        return _Outcome(cell.raw, None, ("TIPO_INVALIDO", BLOCKING))
    return None


def _amount_cell(cell: Cell) -> _Outcome:
    if cell.kind == "number" and cell.number is not None:
        return _amount_number(cell.raw, cell.number)
    if cell.kind != "text":
        return _Outcome(cell.raw, None, ("TIPO_INVALIDO", BLOCKING))
    return _amount_text(cell.raw)


def _validate(name: str, cell: Cell, base_cnpj: str) -> _Outcome:
    refused = _refused_cell(cell)
    if refused is not None:
        return refused
    text = cell.raw.strip()
    if name == "cnpj_base":
        if cell.kind == "number":
            return _Outcome(cell.raw, None, ("CNPJ_NUMERICO", BLOCKING))
        if cell.kind != "text" or not CNPJ_BASE.fullmatch(text):
            return _Outcome(cell.raw, None, ("CNPJ_INVALIDO", BLOCKING))
        if text != base_cnpj:
            return _Outcome(cell.raw, None, ("CNPJ_FORA_DO_ESCOPO", BLOCKING))
        return _Outcome(cell.raw, text)
    if name == "competencia":
        if cell.kind == "date":
            return _Outcome(cell.raw, None, ("COMPETENCIA_TIPO_DATA", BLOCKING))
        if cell.kind != "text" or not PA.fullmatch(text):
            return _Outcome(cell.raw, None, ("COMPETENCIA_INVALIDA", BLOCKING))
        return _Outcome(cell.raw, text)
    if name == "chave_documento":
        if cell.kind == "number":
            return _Outcome(cell.raw, None, ("CHAVE_NUMERICA", BLOCKING))
        if cell.kind != "text" or not KEY.fullmatch(text):
            return _Outcome(cell.raw, None, ("CHAVE_INVALIDA", BLOCKING))
        return _Outcome(cell.raw, text)
    return _amount_cell(cell)


# ---------------------------------------------------------------- leitura completa

def _header(cells: list[Cell], mapping: Mapping, fmt: str, sheet: str | None, line: int) -> dict[str, int]:
    labels = [_fold(cell.raw) if cell.kind == "text" else None for cell in cells]
    columns: dict[str, int] = {}
    for name, label in mapping.model_dump().items():
        matches = [index for index, value in enumerate(labels) if value == _fold(label)]
        if not matches:
            raise FileProblem("CABECALHO_AUSENTE", sheet=sheet, line=line, field_name=name)
        if len(matches) > 1:
            raise FileProblem("CABECALHO_AMBIGUO", sheet=sheet, line=line, column=_column_label(fmt, matches[1]),
                              field_name=name)
        columns[name] = matches[0]
    return columns


def parse(data: bytes, options: ParseOptions, base_cnpj: str, limits: Limits = DEFAULT_LIMITS) -> ParseResult:
    """Lê o bruto inteiro em streaming e valida linha a linha. Determinístico; não lança para conteúdo inválido."""
    result = ParseResult()
    fmt = options.formato
    sheet = options.aba if fmt == "XLSX" else None
    try:
        if len(data) > limits.input_bytes:
            raise FileProblem("ARQUIVO_CORROMPIDO")
        lines = (_xlsx_lines(data, options.aba or "", limits) if fmt == "XLSX"
                 else _csv_lines(data, options.separador or ";"))
        _read(lines, options, base_cnpj, limits, fmt, sheet, result)
    except FileProblem as problem:
        # Problema de arquivo bloqueia tudo: nenhuma linha é registrada, só o motivo com a posição conhecida.
        return ParseResult(issues=[problem.issue], ignored=result.ignored)
    return result


def _read(lines: Iterator[tuple[int, list[Cell]]], options: ParseOptions, base_cnpj: str, limits: Limits, fmt: str,
          sheet: str | None, result: ParseResult) -> None:
    columns: dict[str, int] | None = None
    truncated = False
    for line, cells in lines:
        if columns is None:
            if line < options.linhaCabecalho:
                _count(result.ignored, "ANTES_DO_CABECALHO")
                continue
            columns = _header(cells, options.mapeamento, fmt, sheet, line)
            continue
        if all(_blank(cell) for cell in cells):
            _count(result.ignored, "LINHA_VAZIA")
            continue
        if len(result.rows) >= limits.data_rows:
            raise FileProblem("LIMITE_LINHAS_EXCEDIDO", sheet=sheet, line=line)
        row = Row(ordinal=len(result.rows) + 1, sheet=sheet, line=line, status="APTA", original={})
        severities: set[str] = set()
        values: dict[str, str | None] = {}
        for name in FIELDS:
            index = columns[name]
            cell = cells[index] if index < len(cells) else EMPTY
            outcome = _validate(name, cell, base_cnpj)
            if outcome.original is not None:
                row.original[name] = outcome.original
            values[name] = outcome.value
            if outcome.issue is not None:
                code, severity = outcome.issue
                severities.add(severity)
                if len(result.issues) < limits.issues:
                    result.issues.append(Issue(code, severity, sheet, line, _column_label(fmt, index), name))
                else:
                    truncated = True
        row.cnpjBase, row.pa = values["cnpj_base"], values["competencia"]
        row.documentKey, row.amount = values["chave_documento"], values["valor"]
        row.status = "REJEITADA" if BLOCKING in severities else "REVISAO" if REVIEW in severities else "APTA"
        result.rows.append(row)
    if columns is None:
        raise FileProblem("CABECALHO_FORA_DO_ARQUIVO", sheet=sheet, line=options.linhaCabecalho)
    if not result.rows:
        # Só cabeçalho (ou só linhas vazias): nada a validar não é "validado".
        result.issues.append(Issue("SEM_LINHAS_DE_DADOS", BLOCKING, sheet))
    if truncated:
        result.issues.append(Issue("ERROS_TRUNCADOS", BLOCKING, sheet))


def _count(counter: dict[str, int], reason: str) -> None:
    counter[reason] = counter.get(reason, 0) + 1
