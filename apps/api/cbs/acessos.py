"""SPEC 06A (ADR 020) · `/api/v1/acessos`: vínculos por raiz (só ADMIN, política em cbs.access).

- GET → {empresas:[{baseCnpj, razoes}], vinculos:[{userId, baseCnpj, papel, concedidoEm}]}
- PUT /{userId}/{baseCnpj} {papel} → vínculo gravado com trilha na mesma transação; raiz sem empresa = 422
  RAIZ_SEM_EMPRESA; usuário inexistente = 404.
- DELETE /{userId}/{baseCnpj} → 204 (idempotente; trilha só quando havia vínculo).
Respostas montadas campo a campo; nada recebido é ecoado.
"""
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Request, Response
from pydantic import BaseModel, ConfigDict

from cbs.auth import AdminUser, Papel
from cbs.envelope import correlation_of, error_response
from cbs.persistence import NotFound, Persistence, Rejected, get_persistence

router = APIRouter(prefix="/api/v1/acessos")
Store = Annotated[Persistence, Depends(get_persistence)]
RaizPath = Annotated[str, Path(pattern=r"^[0-9A-Z]{8}$")]


class EmpresaOut(BaseModel):
    baseCnpj: str
    razoes: list[str]


class VinculoOut(BaseModel):
    userId: str
    baseCnpj: str
    papel: Papel
    concedidoEm: datetime


class AcessosOut(BaseModel):
    empresas: list[EmpresaOut]
    vinculos: list[VinculoOut]


class PapelIn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    papel: Papel


@router.get("", response_model=AcessosOut)
async def listar(request: Request, _admin: AdminUser, store: Store):
    correlation_of(request)
    data = await store.list_access()
    return AcessosOut(
        empresas=[EmpresaOut(baseCnpj=item["baseCnpj"], razoes=list(item["razoes"])) for item in data["empresas"]],
        vinculos=[VinculoOut(userId=item["userId"], baseCnpj=item["baseCnpj"], papel=item["papel"],
                             concedidoEm=item["grantedAt"]) for item in data["vinculos"]],
    )


@router.put("/{user_id}/{base_cnpj}", response_model=VinculoOut)
async def conceder(request: Request, user_id: UUID, base_cnpj: RaizPath, body: PapelIn, admin: AdminUser,
                   store: Store):
    correlation_of(request)
    try:
        saved = await store.set_access(str(user_id), base_cnpj, body.papel, admin.id)
    except NotFound:
        return error_response(request, 404, "NOT_FOUND")
    except Rejected as error:
        if error.code == "ROOT_WITHOUT_COMPANY":
            return error_response(request, 422, "RAIZ_SEM_EMPRESA")
        raise
    return VinculoOut(userId=saved["userId"], baseCnpj=saved["baseCnpj"], papel=saved["papel"],
                      concedidoEm=saved["grantedAt"])


@router.delete("/{user_id}/{base_cnpj}", status_code=204)
async def revogar(request: Request, user_id: UUID, base_cnpj: RaizPath, admin: AdminUser, store: Store):
    correlation_of(request)
    await store.revoke_access(str(user_id), base_cnpj, admin.id)
    return Response(status_code=204)
