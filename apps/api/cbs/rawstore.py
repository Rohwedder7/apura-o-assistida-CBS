"""Armazenamento privado e content-addressed dos brutos (Receita e, desde a SPEC 03A, arquivos SAP).

PrivateStore concentra o diretório 0700, a gravação atômica (temporário + fsync + replace, arquivo 0600), o reuso por
hash e a verificação do hash na leitura. Cada subclasse define só o formato da referência relativa.
"""
import hashlib
import os
import re
import uuid
from dataclasses import dataclass
from pathlib import Path

ENVIRONMENTS = frozenset({"demo", "homologacao", "producao"})
FEEDS = frozenset({"DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"})
BASE = re.compile(r"^[0-9A-Z]{8}$")
SHA = re.compile(r"^[0-9a-f]{64}$")
REF = re.compile(
    r"^rfb/(demo|homologacao|producao)/([0-9A-Z]{8})/"
    r"(debitos|creditos|pagamentos|recolhimentos)/([0-9a-f]{64})\.json$",
)
SAP_FORMATS = {"CSV": "csv", "XLSX": "xlsx"}
SAP_REF = re.compile(r"^sap/(demo|homologacao|producao)/([0-9A-Z]{8})/([0-9a-f]{64})\.(csv|xlsx)$")


class RawStoreError(RuntimeError):
    pass


class RawMissing(RawStoreError):
    """SPEC 02H-S3/S4: o bruto referenciado não existe (ou não é arquivo regular) no volume privado."""


class RawHashMismatch(RawStoreError):
    """SPEC 02H-S3/S4: o conteúdo do bruto não tem o sha256 do seu nome (adulterado ou corrompido)."""


@dataclass(frozen=True)
class StoredRaw:
    ref: str
    sha256: str
    size: int
    reused: bool


class PrivateStore:
    """Base comum: raiz privada, gravação atômica e leitura com verificação do hash contido no nome."""

    PATTERN: re.Pattern[str]

    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()
        if not self.root.is_dir() or self.root.is_symlink():
            raise RawStoreError("Diretório privado do bruto inexistente ou inválido")
        try:
            self.root.chmod(0o700)
        except OSError as error:
            raise RawStoreError("Não foi possível tornar o diretório do bruto privado") from error

    def _target(self, reference: str) -> Path:
        if not isinstance(reference, str) or not self.PATTERN.fullmatch(reference):
            raise RawStoreError("Referência interna inválida")
        target = (self.root / reference).resolve()
        if self.root not in target.parents:
            raise RawStoreError("Referência escapa do diretório privado")
        return target

    def _directory(self, path: Path) -> None:
        relative = path.relative_to(self.root)
        current = self.root
        for part in relative.parts:
            current = current / part
            if current.exists() and not current.is_dir():
                raise RawStoreError("Componente do caminho do bruto não é diretório")
            current.mkdir(mode=0o700, exist_ok=True)
            current.chmod(0o700)

    def _put(self, reference: str, digest: str, data: bytes) -> StoredRaw:
        target = self._target(reference)
        self._directory(target.parent)
        if target.exists():
            try:
                previous = target.read_bytes()
                if hashlib.sha256(previous).hexdigest() == digest:
                    target.chmod(0o600)
                    return StoredRaw(reference, digest, len(data), True)
            except OSError as error:
                raise RawStoreError("Não foi possível verificar o bruto existente") from error
        # Nome único: com PID estável em contêiner, temporário órfão ou envio simultâneo não bloqueiam a gravação.
        temporary = target.with_name(f".{target.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp")
        try:
            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, target)
            target.chmod(0o600)
        except OSError as error:
            temporary.unlink(missing_ok=True)
            raise RawStoreError("Não foi possível gravar o bruto") from error
        return StoredRaw(reference, digest, len(data), False)

    def read(self, reference: str) -> bytes:
        target = self._target(reference)
        if not target.is_file() or target.is_symlink():
            raise RawMissing("Bruto inexistente")
        data = target.read_bytes()
        expected = target.name.split(".", 1)[0]
        if hashlib.sha256(data).hexdigest() != expected:
            raise RawHashMismatch("Hash do bruto divergente")
        return data


class RawStore(PrivateStore):
    """Bruto da Receita: rfb/{ambiente}/{raiz}/{feed}/{sha256}.json."""

    PATTERN = REF

    @staticmethod
    def ref(environment: str, base_cnpj: str, feed: str, digest: str) -> str:
        if environment not in ENVIRONMENTS or not BASE.fullmatch(base_cnpj) or feed not in FEEDS:
            raise RawStoreError("Escopo inválido para o bruto")
        if not SHA.fullmatch(digest):
            raise RawStoreError("Hash do bruto inválido")
        return f"rfb/{environment}/{base_cnpj}/{feed.lower()}/{digest}.json"

    def put(self, environment: str, base_cnpj: str, feed: str, data: bytes) -> StoredRaw:
        digest = hashlib.sha256(data).hexdigest()
        return self._put(self.ref(environment, base_cnpj, feed, digest), digest, data)


class SapRawStore(PrivateStore):
    """Bruto SAP (SPEC 03A): sap/{ambiente}/{raiz}/{sha256}.{csv|xlsx}, em volume próprio (CBS_SAP_RAW_DIR)."""

    PATTERN = SAP_REF

    @staticmethod
    def ref(environment: str, base_cnpj: str, fmt: str, digest: str) -> str:
        if environment not in ENVIRONMENTS or not BASE.fullmatch(base_cnpj) or fmt not in SAP_FORMATS:
            raise RawStoreError("Escopo inválido para o bruto SAP")
        if not SHA.fullmatch(digest):
            raise RawStoreError("Hash do bruto inválido")
        return f"sap/{environment}/{base_cnpj}/{digest}.{SAP_FORMATS[fmt]}"

    def put(self, environment: str, base_cnpj: str, fmt: str, data: bytes) -> StoredRaw:
        digest = hashlib.sha256(data).hexdigest()
        return self._put(self.ref(environment, base_cnpj, fmt, digest), digest, data)


def build_raw_store(env: dict[str, str] | None = None) -> RawStore:
    value = (os.environ if env is None else env).get("CBS_RAW_DIR")
    if not value:
        raise RawStoreError("CBS_RAW_DIR não configurado")
    return RawStore(value)


def build_sap_raw_store(env: dict[str, str] | None = None) -> SapRawStore:
    value = (os.environ if env is None else env).get("CBS_SAP_RAW_DIR")
    if not value:
        raise RawStoreError("CBS_SAP_RAW_DIR não configurado")
    return SapRawStore(value)
