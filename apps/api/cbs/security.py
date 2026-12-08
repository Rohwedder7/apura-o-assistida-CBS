"""Hash de senha, tokens de sessão e validação de CNPJ. Somente biblioteca padrão."""
import base64
import hashlib
import hmac
import re
import secrets

_N, _R, _P = 2**14, 8, 1
_CNPJ_SHAPE = re.compile(r"^[0-9A-Z]{12}[0-9]{2}$")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${_N}${_R}${_P}${base64.b64encode(salt).decode()}${base64.b64encode(digest).decode()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt, digest = stored.split("$")
        if scheme != "scrypt":
            return False
        expected = base64.b64decode(digest)
        actual = hashlib.scrypt(
            password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p), dklen=len(expected)
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


# Hash válido de uma senha descartável: compara contra ele quando o usuário não existe,
# para que a resposta leve o mesmo tempo e não revele quais e-mails estão cadastrados.
DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def normalize_cnpj(value: str) -> str:
    return re.sub(r"[.\-/\s]", "", value).upper()


def _check_digit(chars: str) -> int:
    weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2][-len(chars):]
    remainder = sum((ord(c) - 48) * w for c, w in zip(chars, weights, strict=True)) % 11
    return 0 if remainder < 2 else 11 - remainder


def valid_cnpj(value: str) -> bool:
    """Valida CNPJ numérico ou alfanumérico (valor do caractere = código ASCII − 48)."""
    if not _CNPJ_SHAPE.match(value) or len(set(value)) == 1:
        return False
    first = _check_digit(value[:12])
    return value[12] == str(first) and value[13] == str(_check_digit(value[:12] + str(first)))
