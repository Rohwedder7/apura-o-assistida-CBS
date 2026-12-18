"""Autenticação local por sessão em cookie HttpOnly e gestão de usuários."""
import asyncio
import os
import time
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import AfterValidator, BaseModel, Field, field_validator

from cbs.persistence import Conflict, Persistence, get_persistence
from cbs.security import DUMMY_HASH, hash_password, new_session_token, token_digest, verify_password

COOKIE = "cbs_session"
SESSION_HOURS = 8
MAX_FAILURES, FAILURE_WINDOW = 8, 15 * 60

router = APIRouter(prefix="/api")
Store = Annotated[Persistence, Depends(get_persistence)]
Role = Literal["ADMIN", "OPERADOR"]


class LoginLimiter:
    """Limita tentativas por e-mail em memória. Suficiente para o modo local de um processo."""

    def __init__(self) -> None:
        self.failures: dict[str, deque[float]] = defaultdict(deque)

    def _recent(self, key: str) -> deque[float]:
        queue = self.failures[key]
        while queue and time.monotonic() - queue[0] > FAILURE_WINDOW:
            queue.popleft()
        return queue

    def blocked(self, key: str) -> bool:
        return len(self._recent(key)) >= MAX_FAILURES

    def fail(self, key: str) -> None:
        self._recent(key).append(time.monotonic())

    def clear(self, key: str) -> None:
        self.failures.pop(key, None)


limiter = LoginLimiter()


def _normalize_email(value: str) -> str:
    value = value.strip().lower()
    local, _, domain = value.partition("@")
    if not local or "." not in domain or " " in value or len(value) > 254 or "@" in domain:
        raise ValueError("Informe um e-mail válido")
    return value


Email = Annotated[str, AfterValidator(_normalize_email)]


class LoginIn(BaseModel):
    email: Email
    password: str = Field(min_length=1, max_length=128)


class NewUserIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: Email
    password: str = Field(min_length=10, max_length=128)

    @field_validator("name")
    @classmethod
    def trimmed(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Informe o nome")
        return value


class CreateUserIn(NewUserIn):
    role: Role = "OPERADOR"


Papel = Literal["OPERACAO", "LEITURA"]


class Acesso(BaseModel):
    """SPEC 06A (ADR 020): vínculo do usuário com uma raiz (8 caracteres) e o papel nela."""

    baseCnpj: str = Field(pattern=r"^[0-9A-Z]{8}$")
    papel: Papel


class UserOut(BaseModel):
    id: str
    email: str
    name: str
    role: Role
    active: bool
    acessos: list[Acesso] = []


def public_user(raw: dict[str, Any]) -> UserOut:
    data = {key: raw[key] for key in UserOut.model_fields if key != "acessos"}
    return UserOut(**data, acessos=raw.get("acessos") or [])


LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "[::1]", "::1"})


def _loopback(host: str | None) -> bool:
    if not host:
        return False
    name = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]", 1)[0] + "]"
    return name.lower() in LOOPBACK_HOSTS or host.lower() in LOOPBACK_HOSTS


def cookie_secure(request: Request) -> bool:
    """SPEC 06A (ADR 020 D9): Secure com CBS_COOKIE_SECURE=1 ou Host fora do loopback; "0" desliga explicitamente."""
    configured = os.getenv("CBS_COOKIE_SECURE")
    if configured == "1":
        return True
    if configured == "0":
        return False
    return not _loopback(request.headers.get("host"))


def _start_session_cookie(request: Request, response: Response, token: str) -> None:
    response.set_cookie(
        COOKIE, token, max_age=SESSION_HOURS * 3600, httponly=True, samesite="strict",
        secure=cookie_secure(request), path="/",
    )


async def _open_session(request: Request, store: Persistence, response: Response, user_id: str) -> None:
    token = new_session_token()
    expires = datetime.now(UTC) + timedelta(hours=SESSION_HOURS)
    await store.create_session(user_id, token_digest(token), expires.isoformat())
    _start_session_cookie(request, response, token)


async def current_user(request: Request, store: Store) -> UserOut:
    """Sessão + vínculos lidos da persistência uma vez por requisição (a dependência global de cbs.access lê primeiro
    e guarda em request.state; nada sobrevive à requisição, então revogar vale na seguinte)."""
    cached = getattr(request.state, "cbs_user", None)
    if isinstance(cached, UserOut):
        return cached
    token = request.cookies.get(COOKIE)
    raw = await store.session_user(token_digest(token)) if token else None
    if raw is None:
        raise HTTPException(401, "Sessão ausente ou expirada")
    user = public_user(raw)
    request.state.cbs_user = user
    return user


async def require_admin(user: Annotated[UserOut, Depends(current_user)]) -> UserOut:
    if user.role != "ADMIN":
        raise HTTPException(403, "Apenas administradores podem executar esta ação")
    return user


CurrentUser = Annotated[UserOut, Depends(current_user)]
AdminUser = Annotated[UserOut, Depends(require_admin)]


@router.get("/auth/bootstrap")
async def bootstrap(store: Store):
    """Informa se o cadastro do primeiro administrador está aberto (nenhum usuário existe)."""
    return {"registrationOpen": await store.user_count() == 0}


@router.post("/auth/register", status_code=201, response_model=UserOut)
async def register_first_admin(body: NewUserIn, request: Request, response: Response, store: Store):
    """Cria o primeiro administrador. Depois disso, usuários só são criados por um administrador."""
    closed = HTTPException(403, "O cadastro inicial já foi concluído. Peça a um administrador para criar seu acesso.")
    if await store.user_count() > 0:
        raise closed
    try:
        raw = await store.create_user({
            "email": body.email, "name": body.name, "role": "ADMIN", "bootstrapOnly": True,
            "passwordHash": await asyncio.to_thread(hash_password, body.password),
        })
    except Conflict as error:
        raise closed from error
    await _open_session(request, store, response, raw["id"])
    return public_user(raw)


@router.post("/auth/login", response_model=UserOut)
async def login(body: LoginIn, request: Request, response: Response, store: Store):
    if limiter.blocked(body.email):
        raise HTTPException(429, "Muitas tentativas. Aguarde alguns minutos e tente novamente.")
    raw = await store.user_by_email(body.email)
    valid = await asyncio.to_thread(verify_password, body.password, raw["passwordHash"] if raw else DUMMY_HASH)
    if raw is None or not valid or not raw["active"]:
        limiter.fail(body.email)
        raise HTTPException(401, "E-mail ou senha incorretos")
    limiter.clear(body.email)
    await _open_session(request, store, response, raw["id"])
    return public_user(raw)


@router.post("/auth/logout", status_code=204)
async def logout(request: Request, response: Response, store: Store):
    token = request.cookies.get(COOKIE)
    if token:
        await store.delete_session(token_digest(token))
    response.delete_cookie(COOKIE, path="/")
    response.status_code = 204


@router.get("/auth/me", response_model=UserOut)
async def me(user: CurrentUser):
    return user


@router.get("/users", response_model=list[UserOut])
async def list_users(_admin: AdminUser, store: Store):
    return [public_user(raw) for raw in await store.list_users()]


@router.post("/users", status_code=201, response_model=UserOut)
async def create_user(body: CreateUserIn, _admin: AdminUser, store: Store):
    try:
        raw = await store.create_user({
            "email": body.email, "name": body.name, "role": body.role,
            "passwordHash": await asyncio.to_thread(hash_password, body.password),
        })
    except Conflict as error:
        raise HTTPException(409, "Já existe um usuário com este e-mail") from error
    return public_user(raw)
