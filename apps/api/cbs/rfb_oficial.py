"""Parser puro dos quatro arquivos no formato oficial da Receita (SPEC 02D-2, ADR 013).

(feed, bytes, tíquete, raiz) → OfficialBatch com sha256, bytes, revisão do schema, geradoEm, contagem e fatos; ou
FeedError(code, path) com um JSON Pointer seguro. Sem rede, sem banco, sem relógio.

- Schemas oficiais 1.0.0 copiados byte a byte em contracts/schemas/rfb/oficial e fixados por SHA-256 aqui e no
  manifesto; divergência = SCHEMA_REVISAO_ADULTERADA. Draft 2020-12 com FormatChecker (date-time exige
  rfc3339-validator) e números lidos como Decimal no documento e no schema. Nenhuma $ref remota é resolvida.
- O `pattern` do jsonschema usa re.search e `\\d` casa dígitos Unicode: ni, niConsumidor, numeroDARF, PA e NIs de
  14 posições são revalidados com [0-9] e fullmatch.
- Identidade (D8): documento "of1:{origem}:{documento}:{chave}"; financeiro "of1:{tipo}:{numeroDARF}:{sequencial}",
  combinada com PA (AAAA-MM) e métrica. Identidade repetida no arquivo = quarentena.
- Omissão de zeros (D9): só débitos e créditos, onde a página do feed a declara; opcional omitido vira 0.00 com
  valueSource=OMITIDO_ZERO. Pagamentos e recolhimentos não omitem valores.
- originAt (D10): `atualizacao` em débitos/créditos; `geradoEm` no financeiro. atualizacao > geradoEm = quarentena.
- niConsumidor é o titular da credencial (possivelmente procurador): validado, nunca define escopo.
- `ni` de topo com 14 dígitos ASCII (CNPJ completo, observado em QAS) é normalizado em memória para a raiz antes
  do schema; só é aceito se a raiz for a consultada (ADR 013, lacuna do `ni`).
"""
import hashlib
import json
import os
import re
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError, best_match
from referencing import Registry
from referencing.exceptions import NoSuchResource

OFFICIAL_REVISION = "1.0.0"
CONSULTED_AT = "2026-12-17"
SCHEMA_FILES: dict[str, str] = {
    "DEBITOS": "debito-retorno.schema.json",
    "CREDITOS": "credito-retorno.schema.json",
    "PAGAMENTOS": "pagamento-retorno.schema.json",
    "RECOLHIMENTOS": "recolhimento-retorno.schema.json",
}
# Fixados no código: o manifesto sozinho não basta para aceitar outra revisão. SPEC 02G: débito e crédito
# republicados em 11/12/2026 (tabela de domínio 5.1) com a mesma revisão 1.0.0; o prefixo do hash no schemaVersion
# distingue os lotes validados pelo schema anterior (b7e342c316e7 / e5520bbdb1ea).
SCHEMA_SHA256: dict[str, str] = {
    "DEBITOS": "29bcfeed8a6855ec4a6a50872c1d4adb1db27496ec3bf7c4b9ccce37755fe9e0",
    "CREDITOS": "1cf0d457858464007f53099713c4414945aeb828aaf7a0d8ef6dc59f8f06e419",
    "PAGAMENTOS": "7988a96e7b64805dbe2e7a1fdce51e8d47a3834b03bc0b65117f3f5d9362769f",
    "RECOLHIMENTOS": "09466e7610913dcdb23d0c93eff7ea116578377e3f397d57db71a225c7805866",
}
VERSION_PREFIX = f"rfb-{OFFICIAL_REVISION}"
# D13: limite local de fatos por lote (uma transação na persistência).
MAX_FACTS = 20_000
CENT = Decimal("0.01")
NUMERIC_LIMIT = Decimal(10) ** 16
LOCAL_PA = re.compile(r"20[2-9][0-9]-(0[1-9]|1[0-2])")
OFFICIAL_PA = re.compile(r"(0[1-9]|1[0-2])/([0-9]{4})")
NI = re.compile(r"[0-9]{8}")
NI_CONSUMIDOR = re.compile(r"[0-9]{11}|[0-9]{14}")
NI_14 = re.compile(r"[0-9]{14}")
DARF = re.compile(r"[0-9]{17}")
SAFE_SEGMENT = re.compile(r"[A-Za-z0-9_]{1,64}")
MAX_POINTER = 256

# (caminho relativo ao registro, métrica, obrigatório). A ordem fixa define o ordinal dos fatos.
DOCUMENT_METRICS: dict[str, tuple[tuple[tuple[str, ...], str, bool], ...]] = {
    "DEBITOS": (
        (("cbs", "apurado"), "DEBITO_APURADO", True),
        (("cbs", "saldoDevedor"), "DEBITO_SALDO", True),
        (("cbs", "extinto"), "DEBITO_EXTINTO", False),
        (("cbs", "excedente"), "DEBITO_EXCEDENTE", False),
        (("cbs", "inexigivel"), "DEBITO_INEXIGIVEL", False),
        (("cbs", "suspenso"), "DEBITO_SUSPENSO", False),
        (("cbs", "pgtoAntecipado"), "DEBITO_PGTO_ANTECIPADO", False),
    ),
    "CREDITOS": (
        (("cbs", "apurado"), "CREDITO_APURADO", True),
        (("cbs", "apropriacao", "aApropriar"), "CREDITO_A_APROPRIAR", False),
        (("cbs", "apropriacao", "apropriado"), "CREDITO_APROPRIADO", False),
        (("cbs", "apropriacao", "utilizacao", "utilizado"), "CREDITO_UTILIZADO", False),
        (("cbs", "apropriacao", "utilizacao", "naoUtilizado", "saldoCredor"), "CREDITO_SALDO", True),
        (("cbs", "excedente"), "CREDITO_EXCEDENTE", False),
        (("cbs", "apropriacao", "inapropriavel"), "CREDITO_INAPROPRIAVEL", False),
        (("cbs", "apropriacao", "suspenso"), "CREDITO_SUSPENSO", False),
        (("cbs", "apropriacao", "prescrito"), "CREDITO_PRESCRITO", False),
        (("cbs", "apropriacao", "utilizacao", "inutilizavel"), "CREDITO_INUTILIZAVEL", False),
        (("cbs", "apropriacao", "utilizacao", "restabelecido"), "CREDITO_RESTABELECIDO", False),
        (("cbs", "apropriacao", "utilizacao", "naoUtilizado", "pedidoRessarcimento"), "CREDITO_PEDIDO_RESSARCIMENTO",
         False),
    ),
}
FINANCIAL_METRICS: dict[str, tuple[tuple[str, str], ...]] = {
    "PAGAMENTOS": (("principal", "PAGAMENTO_PRINCIPAL"), ("multa", "PAGAMENTO_MULTA"), ("juros", "PAGAMENTO_JUROS"),
                   ("total", "PAGAMENTO_TOTAL")),
    "RECOLHIMENTOS": (("principal", "RECOLHIMENTO_PRINCIPAL"), ("multa", "RECOLHIMENTO_MULTA"),
                      ("juros", "RECOLHIMENTO_JUROS"), ("total", "RECOLHIMENTO_TOTAL")),
}
OFFICIAL_METRICS: dict[str, tuple[str, ...]] = {
    **{feed: tuple(metric for _, metric, _ in rules) for feed, rules in DOCUMENT_METRICS.items()},
    **{feed: tuple(metric for _, metric in rules) for feed, rules in FINANCIAL_METRICS.items()},
}
PERSPECTIVES = {"PAGAMENTOS": "CONTRIBUINTE", "RECOLHIMENTOS": "ADQUIRENTE"}
ATTRIBUTE_KEYS = ("emissao", "registro", "dataArrecadacao", "vencimento", "chaveDFE", "niAdquirente",
                  "niContribuinte", "niFornecedor")


class FeedError(Exception):
    """Recusa do arquivo. `path` é um JSON Pointer seguro (só índices e nomes do schema) ou None."""

    def __init__(self, code: str, *, retryable: bool = False, quarantine: bool = False, path: str | None = None):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        self.quarantine = quarantine
        # Erro na raiz do documento não tem segmento: sem caminho (rejectionPath nulo).
        self.path = path or None


class _DuplicateKey(ValueError):
    pass


@dataclass(frozen=True)
class OfficialFact:
    ordinal: int
    item_key: str
    pa: str
    metric: str
    amount: Decimal
    value_source: str  # INFORMADO | OMITIDO_ZERO
    origin_at: datetime
    origin_source: str  # ATUALIZADO_EM | GERADO_EM
    source_pointer: str
    origem: int | None = None
    documento: int | None = None
    document_key: str | None = None
    tipo: int | None = None
    numero_darf: str | None = None
    sequencial: int | None = None
    perspective: str | None = None
    attributes: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class OfficialBatch:
    feed: str
    sha256: str
    raw_bytes: int
    schema_version: str
    generated_at: datetime
    record_count: int
    facts: tuple[OfficialFact, ...]


def pointer(parts: tuple[Any, ...] | list[Any]) -> str:
    """JSON Pointer só com índices e nomes seguros; segmento desconhecido vira '-' (nunca ecoa a entrada)."""
    segments = []
    for part in parts:
        if type(part) is int:
            segments.append(str(part))
        elif isinstance(part, str) and SAFE_SEGMENT.fullmatch(part):
            segments.append(part)
        else:
            segments.append("-")
    text = "/" + "/".join(segments) if segments else ""
    return text[:MAX_POINTER]


def _object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise _DuplicateKey()
        result[key] = value
    return result


def _no_constant(_name: str) -> Any:
    raise ValueError("NaN e Infinity não são JSON")


def _no_remote(uri: str) -> Any:
    raise NoSuchResource(ref=uri)


def _refs(node: Any) -> Iterator[Any]:
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref":
                yield value
            yield from _refs(value)
    elif isinstance(node, list):
        for value in node:
            yield from _refs(value)


def _strings(node: Any) -> Iterator[tuple[tuple[Any, ...], str]]:
    stack: list[tuple[tuple[Any, ...], Any]] = [((), node)]
    while stack:
        path, value = stack.pop()
        if isinstance(value, str):
            yield path, value
        elif isinstance(value, dict):
            for key, item in value.items():
                yield path, key
                stack.append(((*path, key), item))
        elif isinstance(value, list):
            stack.extend(((*path, index), item) for index, item in enumerate(value))


def default_official_dir() -> Path:
    container = Path("/app/contracts/schemas/rfb/oficial")
    if container.exists():
        return container
    return Path(__file__).resolve().parents[3] / "contracts" / "schemas" / "rfb" / "oficial"


def _instant(value: str, at: tuple[Any, ...]) -> datetime:
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as error:
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at)) from error
    if parsed.tzinfo is None:
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
    return parsed


def _amount(value: Any, at: tuple[Any, ...]) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (int, Decimal)):
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
    amount = Decimal(value)
    try:
        if not amount.is_finite() or amount != amount.quantize(CENT) or abs(amount) >= NUMERIC_LIMIT:
            raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
        quantized = amount.quantize(CENT)
    except InvalidOperation as error:
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at)) from error
    return Decimal("0.00") if quantized.is_zero() else quantized


def _pa(value: str, at: tuple[Any, ...]) -> str:
    match = OFFICIAL_PA.fullmatch(value)
    if not match:
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
    normalized = f"{match.group(2)}-{match.group(1)}"
    if not LOCAL_PA.fullmatch(normalized):
        # Restrição local (CHECK do banco): PA fora de 2020..2099 não é armazenável.
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
    return normalized


def _digits(pattern: re.Pattern[str], value: Any, at: tuple[Any, ...]) -> str:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
    return value


class OfficialCatalog:
    def __init__(self, directory: Path, validators: dict[str, Draft202012Validator]):
        self.directory = directory
        self._validators = validators

    @classmethod
    def load(cls, directory: str | Path) -> "OfficialCatalog":
        directory = Path(directory)
        try:
            manifest = json.loads((directory / "MANIFEST.json").read_bytes())
            entries = manifest["feeds"]
            if [entry.get("feed") for entry in entries] != list(SCHEMA_FILES):
                raise FeedError("SCHEMA_REVISAO_ADULTERADA")
            validators: dict[str, Draft202012Validator] = {}
            registry: Registry = Registry(retrieve=_no_remote)
            for entry in entries:
                feed = entry["feed"]
                body = (directory / SCHEMA_FILES[feed]).read_bytes()
                digest = hashlib.sha256(body).hexdigest()
                if (
                    entry.get("arquivo") != SCHEMA_FILES[feed] or entry.get("revisao") != OFFICIAL_REVISION
                    or entry.get("sha256") != SCHEMA_SHA256[feed] or digest != SCHEMA_SHA256[feed]
                ):
                    raise FeedError("SCHEMA_REVISAO_ADULTERADA")
                schema = json.loads(body, parse_float=Decimal)
                if any(not isinstance(ref, str) or not ref.startswith("#") for ref in _refs(schema)):
                    raise FeedError("SCHEMA_REVISAO_ADULTERADA")
                Draft202012Validator.check_schema(schema)
                validators[feed] = Draft202012Validator(
                    schema, registry=registry, format_checker=Draft202012Validator.FORMAT_CHECKER,
                )
            return cls(directory, validators)
        except FeedError:
            raise
        except (OSError, UnicodeError, KeyError, TypeError, ValueError, SchemaError) as error:
            raise FeedError("SCHEMA_REVISAO_ADULTERADA") from error

    @staticmethod
    def schema_version(feed: str) -> str:
        if feed not in SCHEMA_SHA256:
            raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL")
        return f"{VERSION_PREFIX}.{SCHEMA_SHA256[feed][:12]}"

    def parse(self, feed: str, data: bytes, ticket: str, base_cnpj: str) -> OfficialBatch:
        if feed not in self._validators:
            raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL")
        document = _decode(data)
        for at, text in _strings(document):
            if "\x00" in text:
                raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
        _normalize_ni(document)
        errors = list(self._validators[feed].iter_errors(document))
        if errors:
            worst = best_match(errors)
            raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(tuple(worst.absolute_path)))
        _digits(NI, document["ni"], ("ni",))
        _digits(NI_CONSUMIDOR, document["niConsumidor"], ("niConsumidor",))
        generated_at = _instant(document["geradoEm"], ("geradoEm",))
        if feed in DOCUMENT_METRICS:
            records, facts = _document_facts(feed, document, generated_at)
        else:
            records, facts = _financial_facts(feed, document, generated_at)
        if len(facts) > MAX_FACTS:
            raise FeedError("ARQUIVO_LOTE_ACIMA_DO_LIMITE", quarantine=True)
        if document["tiqueteSolicitacao"] != ticket:
            raise FeedError("ARQUIVO_TICKET_DIVERGENTE", quarantine=True, path="/tiqueteSolicitacao")
        if document["ni"] != base_cnpj:
            raise FeedError("ARQUIVO_ESCOPO_DIVERGENTE", quarantine=True, path="/ni")
        identities: set[tuple[str, str, str]] = set()
        for fact in facts:
            identity = (fact.item_key, fact.pa, fact.metric)
            if identity in identities:
                raise FeedError("ARQUIVO_FATO_DUPLICADO", quarantine=True, path=fact.source_pointer)
            identities.add(identity)
        return OfficialBatch(
            feed=feed, sha256=hashlib.sha256(data).hexdigest(), raw_bytes=len(data),
            schema_version=self.schema_version(feed), generated_at=generated_at, record_count=records,
            facts=tuple(facts),
        )


def _normalize_ni(document: Any) -> None:
    """ADR 013 (lacuna do `ni`): a QAS devolveu o CNPJ completo onde o schema 1.0.0 exige a raiz (^\\d{8}$).

    Só `ni` de topo com exatamente 14 dígitos ASCII vira a raiz (8 primeiros), em memória e antes do schema; o
    bruto, o sha256 e o schema fixado não mudam. Raiz diferente da consultada cai na checagem de escopo adiante
    (ARQUIVO_ESCOPO_DIVERGENTE /ni). Qualquer outra forma segue para o schema e é recusada como antes.
    niConsumidor não é tocado.
    """
    if isinstance(document, dict):
        ni = document.get("ni")
        if isinstance(ni, str) and NI_14.fullmatch(ni):
            document["ni"] = ni[:8]


def _decode(data: bytes) -> Any:
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as error:
        raise FeedError("ARQUIVO_CODIFICACAO_INVALIDA") from error
    if text.startswith("﻿"):
        raise FeedError("ARQUIVO_CODIFICACAO_INVALIDA")
    try:
        return json.loads(text, parse_float=Decimal, parse_constant=_no_constant, object_pairs_hook=_object)
    except _DuplicateKey as error:
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True) from error
    except json.JSONDecodeError as error:
        retryable = error.pos >= max(len(text) - 16, 0) or "unterminated" in error.msg.lower()
        raise FeedError("ARQUIVO_TRUNCADO" if retryable else "ARQUIVO_SCHEMA_INCOMPATIVEL",
                        retryable=retryable, quarantine=not retryable) from error
    except ValueError as error:
        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True) from error


def _document_facts(feed: str, document: dict[str, Any], generated_at: datetime) -> tuple[int, list[OfficialFact]]:
    group_name = "debitos" if feed == "DEBITOS" else "creditos"
    facts: list[OfficialFact] = []
    records = 0
    for g, group in enumerate(document["apuracao"]):
        pa = _pa(group["pa"], ("apuracao", g, "pa"))
        for r, record in enumerate(group[group_name]):
            records += 1
            base = ("apuracao", g, group_name, r)
            updated_at = _instant(record["atualizacao"], (*base, "atualizacao"))
            _instant(record["emissao"], (*base, "emissao"))
            _instant(record["registro"], (*base, "registro"))
            if updated_at > generated_at:
                raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer((*base, "atualizacao")))
            item_key = f"of1:{record['origem']}:{record['documento']}:{record['chave']}"
            attributes = {"emissao": record["emissao"], "registro": record["registro"]}
            for path, metric, required in DOCUMENT_METRICS[feed]:
                node: Any = record
                for step in path:
                    node = node.get(step) if isinstance(node, dict) else None
                at = (*base, *path)
                if node is None:
                    if required:  # o schema já exige; defesa contra schema adulterado
                        raise FeedError("ARQUIVO_SCHEMA_INCOMPATIVEL", quarantine=True, path=pointer(at))
                    amount, source = Decimal("0.00"), "OMITIDO_ZERO"
                else:
                    amount, source = _amount(node, at), "INFORMADO"
                facts.append(OfficialFact(
                    ordinal=len(facts) + 1, item_key=item_key, pa=pa, metric=metric, amount=amount,
                    value_source=source, origin_at=updated_at, origin_source="ATUALIZADO_EM",
                    source_pointer=pointer(at), origem=record["origem"], documento=record["documento"],
                    document_key=record["chave"], attributes=dict(attributes),
                ))
    return records, facts


def _financial_facts(feed: str, document: dict[str, Any], generated_at: datetime) -> tuple[int, list[OfficialFact]]:
    facts: list[OfficialFact] = []
    records = 0
    for g, group in enumerate(document["apuracao"]):
        for p, payment in enumerate(group["pagamentos"]):
            base = ("apuracao", g, "pagamentos", p)
            darf = _digits(DARF, payment["numeroDARF"], (*base, "numeroDARF"))
            header: dict[str, str] = {"dataArrecadacao": group["dataArrecadacao"]}
            for name in ("niAdquirente", "niContribuinte"):
                if name in payment:
                    header[name] = _digits(NI_14, payment[name], (*base, name))
            for c, item in enumerate(payment["composicao"]):
                records += 1
                at = (*base, "composicao", c)
                pa = _pa(item["pa"], (*at, "pa"))
                attributes = {**header, "vencimento": item["vencimento"]}
                for name in ("niContribuinte", "niFornecedor"):
                    if name in item:
                        attributes[name] = _digits(NI_14, item[name], (*at, name))
                if "chaveDFE" in item:
                    attributes["chaveDFE"] = item["chaveDFE"]
                item_key = f"of1:{payment['tipo']}:{darf}:{item['sequencial']}"
                for name, metric in FINANCIAL_METRICS[feed]:
                    facts.append(OfficialFact(
                        ordinal=len(facts) + 1, item_key=item_key, pa=pa, metric=metric,
                        amount=_amount(item[name], (*at, name)), value_source="INFORMADO",
                        origin_at=generated_at, origin_source="GERADO_EM", source_pointer=pointer((*at, name)),
                        tipo=payment["tipo"], numero_darf=darf, sequencial=item["sequencial"],
                        perspective=PERSPECTIVES[feed], attributes=dict(attributes),
                    ))
    return records, facts


def build_official_catalog(env: Mapping[str, str] | None = None) -> OfficialCatalog:
    values = os.environ if env is None else env
    directory = values.get("CBS_RFB_OFFICIAL_SCHEMA_DIR") or default_official_dir()
    return OfficialCatalog.load(directory)
