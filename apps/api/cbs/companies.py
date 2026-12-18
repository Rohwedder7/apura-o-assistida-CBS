"""Cadastro de empresas e consulta/revogação das chaves de API legadas (SPEC 06D: sem cadastro novo)."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from cbs import access
from cbs.auth import AdminUser, CurrentUser
from cbs.persistence import Conflict, NotFound, Persistence, get_persistence
from cbs.security import normalize_cnpj, valid_cnpj

router = APIRouter(prefix="/api/companies")
Store = Annotated[Persistence, Depends(get_persistence)]


class CompanyIn(BaseModel):
    cnpj: str
    legalName: str = Field(min_length=1, max_length=160)

    @field_validator("cnpj")
    @classmethod
    def check_cnpj(cls, value: str) -> str:
        normalized = normalize_cnpj(value)
        if not valid_cnpj(normalized):
            raise ValueError("CNPJ inválido. Confira os dígitos verificadores")
        return normalized

    @field_validator("legalName")
    @classmethod
    def trimmed(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Informe a razão social")
        return value


class CompanyOut(BaseModel):
    id: str
    cnpj: str
    legalName: str
    createdAt: datetime
    activeKeys: int


class ApiKeyOut(BaseModel):
    """Nunca inclui o segredo: apenas os últimos quatro caracteres para identificação."""

    id: str
    label: str
    environment: Literal["homologacao", "producao"]
    lastFour: str
    createdAt: datetime
    revokedAt: datetime | None = None


@router.get("", response_model=list[CompanyOut])
async def list_companies(user: CurrentUser, store: Store):
    """SPEC 06A: só as empresas cujas raízes têm vínculo com o usuário (ADMIN inclusive)."""
    return [company for company in await store.list_companies()
            if access.papel(user, str(company.get("cnpj", ""))[:8]) is not None]


@router.post("", status_code=201, response_model=CompanyOut)
async def create_company(body: CompanyIn, admin: AdminUser, store: Store):
    """SPEC 06A (ADR 020 D8): quem cria recebe OPERACAO na raiz, na mesma transação da empresa."""
    try:
        return await store.create_company(body.cnpj, body.legalName, grant_to_user_id=admin.id)
    except Conflict as error:
        raise HTTPException(409, "Já existe uma empresa com este CNPJ") from error


@router.get("/{company_id}/api-keys", response_model=list[ApiKeyOut])
async def list_api_keys(company_id: UUID, _admin: AdminUser, store: Store):
    try:
        return await store.list_api_keys(str(company_id))
    except NotFound as error:
        raise HTTPException(404, "Empresa não encontrada") from error


# SPEC 06D: cadastro de chave nova removido; a credencial da Receita vai para o cofre (/api/v1/rfb/...).


@router.delete("/{company_id}/api-keys/{key_id}", status_code=204)
async def revoke_api_key(company_id: UUID, key_id: UUID, _admin: AdminUser, store: Store):
    try:
        await store.revoke_api_key(str(company_id), str(key_id))
    except NotFound as error:
        raise HTTPException(404, "Chave não encontrada ou já revogada") from error
