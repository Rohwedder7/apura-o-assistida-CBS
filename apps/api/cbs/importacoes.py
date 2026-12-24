"""Caso de uso público da leitura SAP (SPEC 03A, ADR 009): /api/v1/importacoes.

POST recebe multipart com exatamente duas partes, `arquivo` (CSV UTF-8 ou XLSX) e `contexto` (JSON com escopo, layout,
localidade, mapeamento escolhido pelo operador e aba ou separador). A API confere limites e formato, grava o bruto no
volume privado SAP (endereçado pelo sha256) e registra o rascunho + job SAP_IMPORT na persistência; a leitura completa
é feita pelo worker (cbs.sap_worker). Mesmo bruto e mesmo contexto devolvem o mesmo importId; outro mapeamento sobre o
mesmo bruto gera outro rascunho. GET /{id}/previa e /{id}/erros leem só o staging finalizado.

GET /modelo (SPEC 03C, ADR 021) devolve a planilha modelo do layout por nota, igual para qualquer sessão. O envio dessa
planilha usa o mesmo POST com contexto {environment, baseCnpj, layoutVersion: "sap-nfe-1"}, sem mapeamento e só XLSX; o
código SAP da raiz é copiado do cadastro para as opções do rascunho. A confirmação é a mesma rota abaixo; a persistência
recusa (409 CODIGO_SAP_ALTERADO) o rascunho cujo código não é mais o da raiz.

POST /{id}/confirmacoes (SPEC 03B, ADR 010) promove um rascunho VALIDADO a lote SAP versionado. Exige Idempotency-Key
e corpo estrito {versaoPrevia, baseVersao, modo, controles, abrangencia}: a API confere estado, versão da prévia,
controles exatos (linhas aptas e totais por competência e métrica) e abrangência; a persistência TypeScript executa a
promoção numa transação com locks, replay idempotente, base otimista (baseVersao) e complemento disjunto.

Autorização por empresa (06A, ADR 020): escopo conferido antes do bruto. Fora deste escopo (pendente): layout SAP real, verificação de abrangência por filial e
aprovação fiscal. Nenhuma resposta expõe rawRef, caminho, opções internas, nome do arquivo ou a Idempotency-Key; erros
saem pelo envelope de /api/v1/ com códigos do catálogo de cbs.jobs.
"""
import asyncio
import re
from collections.abc import AsyncGenerator
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    TypeAdapter,
    ValidationError,
    model_serializer,
)
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from cbs import access
from cbs.auth import CurrentUser
from cbs.batches import Environment
from cbs.envelope import correlation_of, error_response
from cbs.jobs import public_error
from cbs.persistence import Conflict, NotFound, Persistence, get_persistence
from cbs.rawstore import RawStoreError, SapRawStore, build_sap_raw_store
from cbs.sap_drafts import (
    Branches,
    PromotionMode,
    SapControls,
    SapControlTotal,
    SapCoverageIn,
    SapDraftCreateIn,
    SapDraftOut,
    SapIssueOut,
    SapLotOut,
    SapPromotionIn,
)
from cbs.sap_import import (
    DEFAULT_LIMITS,
    LAYOUT_VERSION,
    MAX_INPUT_BYTES,
    MIB,
    NFE_ROW_FIELDS,
    ImportContext,
    Limits,
    UploadRejected,
    detect_format,
)
from cbs.sap_modelo import MEDIA_TYPE, NOME_ARQUIVO, gerar_modelo
from cbs.sap_nfe import LAYOUT_NFE, NfeContext, mensagem, opcoes_nfe
from cbs.syncs import ErroPublico, JobResumo

__all__ = ["Limits", "RawStoreError", "get_sap_raw_store", "router"]

router = APIRouter(prefix="/api/v1/importacoes")
Store = Annotated[Persistence, Depends(get_persistence)]
SUPPORTED_ENVIRONMENT = "demo"
# Corpo multipart: arquivo (25 MiB) + contexto + delimitadores. O nginx aceita 26m; o arquivo em si é limitado a 25 MiB.
MAX_REQUEST_BYTES = MAX_INPUT_BYTES + MIB
MAX_CONTEXT_BYTES = 16 * 1024
LIMITS = DEFAULT_LIMITS
CONTEXTO: TypeAdapter[ImportContext | NfeContext] = TypeAdapter(
    Annotated[ImportContext | NfeContext, Field(discriminator="layoutVersion")])
LAYOUTS_SINTETICOS = frozenset({LAYOUT_VERSION, LAYOUT_NFE})  # nenhum layout tem aprovação para dado real
RAIZ_NUMERICA = re.compile(r"^[0-9]{8}$")
BaseCnpjQuery = Annotated[str, Query(alias="baseCnpj", pattern=r"^[0-9A-Z]{8}$")]
Situacao = Literal["PROCESSANDO", "VALIDADO", "BLOQUEADO", "FALHOU"]


def get_sap_raw_store() -> SapRawStore:
    """Volume privado SAP (CBS_SAP_RAW_DIR). Ausente ou inválido = RawStoreError (503 no envelope)."""
    return build_sap_raw_store()


class _TooLarge(Exception):
    pass


class _InMemoryParser(MultiPartParser):
    # O arquivo nunca vai para disco temporário fora do volume privado: o limite do corpo cabe na memória.
    spool_max_size = MAX_INPUT_BYTES + MIB


# ---------------------------------------------------------------- contrato público


class ImportacaoCriada(BaseModel):
    importId: str
    jobId: str
    situacao: Situacao
    reused: bool
    layoutVersion: str
    formato: Literal["CSV", "XLSX"]
    arquivoSha256: str
    opcoesSha256: str
    correlationId: str


class LayoutInfo(BaseModel):
    versao: str
    sintetico: bool
    aprovacaoFiscal: Literal["PENDENTE"]


class Contagens(BaseModel):
    linhas: int
    aptas: int
    revisao: int
    rejeitadas: int
    inconsistencias: int
    bloqueantes: int
    ignoradas: dict[str, int]


class Total(BaseModel):
    competencia: str
    metrica: str
    valor: str
    linhas: int


class AtributosNota(BaseModel):
    """SPEC 03C: só no layout sap-nfe-1 e só quando a célula é válida."""

    empresaCodigo: str | None = None
    operacao: Literal["SAIDA", "ENTRADA"] | None = None
    cfop: str | None = None
    numeroNf: str | None = None
    valorTotal: str | None = None

    @model_serializer(mode="wrap")
    def _sem_campos_de_outro_layout(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        """A resposta do sap-sint-1 continua com os campos de antes."""
        return {nome: valor for nome, valor in handler(self).items() if valor is not None or nome not in NFE_ROW_FIELDS}


class Normalizado(AtributosNota):
    cnpjBase: str | None
    competencia: str | None
    chaveDocumento: str | None
    valor: str | None


class LinhaAmostra(BaseModel):
    ordinal: int
    aba: str | None
    linha: int
    situacao: Literal["APTA", "REVISAO", "REJEITADA"]
    original: dict[str, str]
    normalizado: Normalizado
    metrica: str


class Inconsistencia(BaseModel):
    ordinal: int
    codigo: str
    mensagem: str
    severidade: Literal["BLOQUEANTE", "REVISAO"]
    aba: str | None
    linha: int | None
    coluna: str | None
    campo: str | None


class PaginaErros(BaseModel):
    itens: list[Inconsistencia]
    proximo: int | None


class Previa(BaseModel):
    importId: str
    situacao: Situacao
    terminal: bool
    podeConfirmar: bool
    layout: LayoutInfo
    formato: Literal["CSV", "XLSX"]
    arquivoSha256: str
    opcoesSha256: str
    contagens: Contagens | None
    totais: list[Total]
    amostra: list[LinhaAmostra]
    erros: PaginaErros
    job: JobResumo
    erro: ErroPublico | None
    recebidoEm: datetime
    concluidoEm: datetime | None
    # SPEC 03B: impressão do staging finalizado; a confirmação deve repetir este valor (409 se a prévia mudou).
    versaoPrevia: str | None
    # SPEC 03C F4: lote gravado a partir deste envio; enquanto existir, não há o que confirmar.
    loteId: str | None
    correlationId: str


def situacao(view: SapDraftOut) -> Situacao:
    if view.state != "RECEBIDO":
        return view.state
    return "FALHOU" if view.job.state in ("FAILED", "CANCELLED") else "PROCESSANDO"


def _issue(item: SapIssueOut, layout: str) -> Inconsistencia:
    return Inconsistencia(
        ordinal=item.ordinal, codigo=item.code, mensagem=mensagem(item.code, layout),
        severidade=item.severity, aba=item.sheet, linha=item.line, coluna=item.column, campo=item.field,
    )


# ---------------------------------------------------------------- envio


async def _bounded(request: Request) -> AsyncGenerator[bytes, None]:
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_REQUEST_BYTES:
            raise _TooLarge
        yield chunk


def _declared_too_large(request: Request) -> bool:
    value = request.headers.get("content-length")
    if value is None:
        return False
    return not value.isdigit() or int(value) > MAX_REQUEST_BYTES


async def _read_parts(request: Request) -> tuple[UploadFile, str]:
    """Exatamente `arquivo` (um arquivo) e `contexto` (um campo). UploadRejected/ValueError para o resto."""
    parser = _InMemoryParser(request.headers, _bounded(request), max_files=1, max_fields=1,
                             max_part_size=MAX_CONTEXT_BYTES)
    form = await parser.parse()
    try:
        items = form.multi_items()
        names = [name for name, _ in items]
        upload, context = form.get("arquivo"), form.get("contexto")
        if "contexto" not in names or not isinstance(context, str):
            raise UploadRejected(422, "CONTEXTO_INVALIDO")
        if sorted(names) != ["arquivo", "contexto"] or not isinstance(upload, UploadFile):
            raise UploadRejected(422, "INVALID")
    except UploadRejected:
        await form.close()
        raise
    return upload, context


async def _opcoes_nfe(store: Persistence, base_cnpj: str) -> dict[str, object]:
    """Opções do sap-nfe-1 com o código SAP da raiz neste momento: o worker não consulta cadastro e a releitura do
    mesmo rascunho é determinística. Código novo = opções novas = outro rascunho."""
    if not RAIZ_NUMERICA.fullmatch(base_cnpj):
        raise UploadRejected(422, "RAIZ_NAO_SUPORTADA_SAP")
    codigo = next((company.get("sapCode") for company in await store.list_companies()
                   if str(company.get("cnpj", ""))[:8] == base_cnpj), None)
    if not codigo:
        raise UploadRejected(422, "EMPRESA_SEM_CODIGO_SAP")
    return opcoes_nfe(codigo)


def _formato(filename: str | None, data: bytes, por_nota: bool) -> str:
    try:
        fmt = detect_format(filename, data, LIMITS)
    except UploadRejected as rejected:
        if por_nota and rejected.code in ("FORMATO_NAO_SUPORTADO", "CODIFICACAO_INVALIDA"):
            raise UploadRejected(415, "PLANILHA_NAO_SUPORTADA") from rejected
        raise
    if por_nota and fmt != "XLSX":
        raise UploadRejected(415, "PLANILHA_NAO_SUPORTADA")
    return fmt


@router.post("", status_code=202, response_model=ImportacaoCriada)
async def importar(
    request: Request, user: CurrentUser, store: Store,
    raw_store: Annotated[SapRawStore, Depends(get_sap_raw_store)],
):
    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        return error_response(request, 415, "FORMATO_NAO_SUPORTADO")
    if _declared_too_large(request):
        return error_response(request, 413, "ARQUIVO_EXCEDE_LIMITE")
    try:
        upload, raw_context = await _read_parts(request)
    except _TooLarge:
        return error_response(request, 413, "ARQUIVO_EXCEDE_LIMITE")
    except MultiPartException:
        return error_response(request, 422, "INVALID")
    except UploadRejected as rejected:
        return error_response(request, rejected.status, rejected.code)
    try:
        data = await upload.read()
        filename = upload.filename
    finally:
        await upload.close()
    try:
        context = CONTEXTO.validate_json(raw_context)
    except ValidationError:
        return error_response(request, 422, "CONTEXTO_INVALIDO")
    if context.environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    # SPEC 06A: escopo do contexto conferido antes de gravar o bruto no volume privado.
    await access.exigir(request, store, user, context.baseCnpj, context.environment, escrita=True)
    try:
        fmt = _formato(filename, data, isinstance(context, NfeContext))
        options = (await _opcoes_nfe(store, context.baseCnpj) if isinstance(context, NfeContext)
                   else context.options(fmt))
    except UploadRejected as rejected:
        return error_response(request, rejected.status, rejected.code)
    try:
        stored = await asyncio.to_thread(raw_store.put, context.environment, context.baseCnpj, fmt, data)
    except RawStoreError:
        return error_response(request, 503, "SERVICE_UNAVAILABLE")
    correlation = correlation_of(request)
    command = SapDraftCreateIn(
        environment=context.environment, baseCnpj=context.baseCnpj, layoutVersion=context.layoutVersion,
        rawSha256=stored.sha256, format=fmt, rawRef=stored.ref, rawBytes=stored.size, options=options,
        correlationId=correlation,
    )
    try:
        registration = await store.create_sap_draft(command, correlation_id=correlation)
    except Conflict as error:
        if error.code == "IDEMPOTENCY_CONFLICT":
            return error_response(request, 409, "IDEMPOTENCY_CONFLICT")
        return error_response(request, 500, "INTERNAL")
    current: Situacao = "PROCESSANDO"
    if not registration.created:
        view = await store.get_sap_draft(registration.draftId, context.environment, context.baseCnpj,
                                         correlation_id=correlation)
        current = situacao(view)
    return ImportacaoCriada(
        importId=registration.draftId, jobId=registration.jobId, situacao=current, reused=not registration.created,
        layoutVersion=context.layoutVersion, formato=fmt, arquivoSha256=stored.sha256,
        opcoesSha256=registration.optionsSha256, correlationId=correlation,
    )


# ---------------------------------------------------------------- prévia e erros


async def _view(request: Request, store: Persistence, import_id: UUID, environment: str,
                base_cnpj: str) -> SapDraftOut | JSONResponse:
    if environment != SUPPORTED_ENVIRONMENT:
        return error_response(request, 422, "AMBIENTE_NAO_SUPORTADO")
    try:
        return await store.get_sap_draft(import_id, environment, base_cnpj, correlation_id=correlation_of(request))
    except NotFound:
        return error_response(request, 404, "IMPORTACAO_NAO_ENCONTRADA")


async def _errors(store: Persistence, view: SapDraftOut, after: int, limit: int) -> PaginaErros:
    if view.state == "RECEBIDO":
        # Staging parcial nunca é exposto: só o resultado finalizado pela persistência.
        return PaginaErros(itens=[], proximo=None)
    page = await store.list_sap_draft_issues(view.id, view.environment, view.baseCnpj, limit=limit,
                                             after_ordinal=after)
    return PaginaErros(itens=[_issue(item, view.layoutVersion) for item in page.items], proximo=page.nextAfter)


@router.get("/modelo", response_class=Response)
async def modelo(request: Request, _user: CurrentUser):
    """SPEC 03C: planilha modelo para preencher. Declarada antes das rotas /{import_id}; não lê nem grava dado."""
    return Response(gerar_modelo(), media_type=MEDIA_TYPE, headers={
        "Content-Disposition": f'attachment; filename="{NOME_ARQUIVO}"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "X-Correlation-Id": correlation_of(request),
    })


@router.get("/{import_id}/previa", response_model=Previa)
async def previa(
    request: Request, import_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    limite: Annotated[int, Query(ge=1, le=100)] = 20,
):
    view = await _view(request, store, import_id, environment, base_cnpj)
    if isinstance(view, JSONResponse):
        return view
    correlation = correlation_of(request)
    current = situacao(view)
    contagens, totais, amostra = None, [], []
    if view.state != "RECEBIDO":
        contagens = Contagens(
            linhas=view.rowCount or 0, aptas=view.acceptedCount or 0, revisao=view.reviewCount or 0,
            rejeitadas=view.rejectedCount or 0, inconsistencias=view.issueCount or 0,
            bloqueantes=view.blockingCount or 0, ignoradas=view.ignored or {},
        )
        totais = [Total(competencia=t.pa, metrica=t.metric, valor=t.amount, linhas=t.rows) for t in view.totals or []]
        rows = await store.list_sap_draft_rows(view.id, view.environment, view.baseCnpj, limit=limite)
        amostra = [
            LinhaAmostra(
                ordinal=row.ordinal, aba=row.sheet, linha=row.line, situacao=row.status, original=row.original,
                normalizado=Normalizado(cnpjBase=row.cnpjBase, competencia=row.pa, chaveDocumento=row.documentKey,
                                        valor=row.amount, empresaCodigo=row.empresaCodigo, operacao=row.operacao,
                                        cfop=row.cfop, numeroNf=row.numeroNf, valorTotal=row.valorTotal),
                metrica=row.metric,
            )
            for row in rows.items
        ]
    erro = None
    if current == "FALHOU":
        public = public_error(view.job.errorCode or "INTERNAL", correlation)
        erro = ErroPublico(code=public.code, message=public.message, retryable=False)
    return Previa(
        importId=view.id, situacao=current, terminal=current != "PROCESSANDO",
        podeConfirmar=current == "VALIDADO" and view.lotId is None,
        layout=LayoutInfo(versao=view.layoutVersion, sintetico=view.layoutVersion in LAYOUTS_SINTETICOS,
                          aprovacaoFiscal="PENDENTE"),
        formato=view.format, arquivoSha256=view.rawSha256, opcoesSha256=view.optionsSha256, contagens=contagens,
        totais=totais, amostra=amostra, erros=await _errors(store, view, 0, limite),
        job=JobResumo(state=view.job.state, attempts=view.job.attempts), erro=erro, recebidoEm=view.createdAt,
        concluidoEm=view.finishedAt, versaoPrevia=view.stagingSha256 if view.state != "RECEBIDO" else None,
        loteId=view.lotId, correlationId=correlation,
    )


@router.get("/{import_id}/erros", response_model=PaginaErros)
async def erros(
    request: Request, import_id: UUID, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    apos: Annotated[int, Query(ge=0, le=10_001)] = 0, limite: Annotated[int, Query(ge=1, le=500)] = 100,
):
    view = await _view(request, store, import_id, environment, base_cnpj)
    if isinstance(view, JSONResponse):
        return view
    return await _errors(store, view, apos, limite)


# ---------------------------------------------------------------- confirmação (SPEC 03B, ADR 010)

IDEMPOTENCY_KEY = re.compile(r"^[!-~]{1,128}$")
PA_PATTERN = r"^20[2-9][0-9]-(0[1-9]|1[0-2])$"
# Código da persistência -> (status, código público). Recusas de negócio chegam como Conflict(code).
PROMOTION_ERRORS: dict[str, tuple[int, str]] = {
    "IDEMPOTENCY_CONFLICT": (409, "IDEMPOTENCY_CONFLICT"),
    "DRAFT_ALREADY_PROMOTED": (409, "IMPORTACAO_JA_CONFIRMADA"),
    "RAW_ALREADY_PROMOTED": (409, "BRUTO_JA_PROMOVIDO"),
    "PREVIEW_STALE": (409, "PREVIA_DESATUALIZADA"),
    "COMPANY_CODE_CHANGED": (409, "CODIGO_SAP_ALTERADO"),
    "BASE_STALE": (409, "BASE_DESATUALIZADA"),
    "COMPLEMENT_OVERLAP": (409, "SOBREPOSICAO_COMPLEMENTO"),
    "COMPLEMENT_WITHOUT_BASE": (422, "COMPLEMENTO_SEM_BASE"),
    "DRAFT_NOT_VALIDATED": (422, "IMPORTACAO_BLOQUEADA"),
    "CONTROLS_MISMATCH": (422, "CONTROLES_DIVERGENTES"),
    "COVERAGE_MISMATCH": (422, "ABRANGENCIA_INVALIDA"),
}


class _PublicStrict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class TotalControle(_PublicStrict):
    competencia: Annotated[str, Field(pattern=PA_PATTERN)]
    metrica: Annotated[str, Field(pattern=r"^[A-Z_]{1,32}$")]
    valor: Annotated[str, Field(pattern=r"^[0-9]{1,16}\.[0-9]{2}$")]
    linhas: Annotated[int, Field(ge=1, le=100_000)]


class Controles(_PublicStrict):
    linhas: Annotated[int, Field(ge=1, le=100_000)]
    totais: Annotated[list[TotalControle], Field(min_length=1, max_length=2400)]


class Abrangencia(_PublicStrict):
    competencias: Annotated[list[Annotated[str, Field(pattern=PA_PATTERN)]], Field(min_length=1, max_length=24)]
    filiais: Branches


class ConfirmacaoIn(_PublicStrict):
    versaoPrevia: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    baseVersao: Annotated[int, Field(ge=1, le=2_147_483_647)] | None
    modo: PromotionMode
    controles: Controles
    abrangencia: Abrangencia


class AbrangenciaOut(BaseModel):
    competencias: list[str]
    filiais: Branches
    verificada: Literal[False]


class LoteSap(BaseModel):
    loteId: str
    importId: str
    versao: int
    anteriorId: str | None
    modo: PromotionMode
    layoutVersion: str
    arquivoSha256: str
    opcoesSha256: str
    versaoPrevia: str
    confirmadoEm: datetime
    fatos: int
    chavesRepetidas: int
    controles: Controles
    abrangencia: AbrangenciaOut


class ConfirmacaoOut(LoteSap):
    reused: bool
    correlationId: str


def lote_sap(lot: SapLotOut) -> LoteSap:
    return LoteSap(
        loteId=lot.id, importId=lot.draftId, versao=lot.version, anteriorId=lot.previousId, modo=lot.mode,
        layoutVersion=lot.layoutVersion, arquivoSha256=lot.sha256, opcoesSha256=lot.optionsSha256,
        versaoPrevia=lot.stagingSha256, confirmadoEm=lot.promotedAt, fatos=lot.factCount,
        chavesRepetidas=lot.repeatedKeys,
        controles=Controles(linhas=lot.controls.rows, totais=[
            TotalControle(competencia=t.pa, metrica=t.metric, valor=t.amount, linhas=t.rows)
            for t in lot.controls.totals]),
        abrangencia=AbrangenciaOut(competencias=lot.coverage.competencias, filiais=lot.coverage.branches,
                                   verificada=False),
    )


def _total_key(competencia: str, metrica: str, valor: str, linhas: int) -> tuple[str, str, str, int]:
    return competencia, metrica, f"{Decimal(valor):.2f}", linhas


def _precheck(view: SapDraftOut, body: ConfirmacaoIn) -> tuple[int, str] | None:
    """Verificações de política na API (a persistência repete as que dependem do estado sob lock)."""
    current = situacao(view)
    if current == "PROCESSANDO":
        return 409, "IMPORTACAO_EM_PROCESSAMENTO"
    if current != "VALIDADO":
        return 422, "IMPORTACAO_BLOQUEADA"
    if body.versaoPrevia != view.stagingSha256:
        return 409, "PREVIA_DESATUALIZADA"
    if body.modo == "COMPLEMENTA" and body.baseVersao is None:
        return 422, "COMPLEMENTO_SEM_BASE"
    declared = [_total_key(t.competencia, t.metrica, t.valor, t.linhas) for t in body.controles.totais]
    if len({(c, m) for c, m, _, _ in declared}) != len(declared):
        return 422, "CONTROLES_DIVERGENTES"
    stored = {_total_key(t.pa, t.metric, t.amount, t.rows) for t in view.totals or []}
    if body.controles.linhas != view.acceptedCount or set(declared) != stored:
        return 422, "CONTROLES_DIVERGENTES"
    competencias = body.abrangencia.competencias
    if len(set(competencias)) != len(competencias) or not {c for c, _, _, _ in declared} <= set(competencias):
        return 422, "ABRANGENCIA_INVALIDA"
    return None


@router.post("/{import_id}/confirmacoes", status_code=201, response_model=ConfirmacaoOut)
async def confirmar(
    request: Request, response: Response, import_id: UUID, body: ConfirmacaoIn, _user: CurrentUser, store: Store,
    environment: Annotated[Environment, Query()], base_cnpj: BaseCnpjQuery,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    if idempotency_key is None or not IDEMPOTENCY_KEY.fullmatch(idempotency_key):
        return error_response(request, 422, "CHAVE_IDEMPOTENCIA_INVALIDA")
    view = await _view(request, store, import_id, environment, base_cnpj)
    if isinstance(view, JSONResponse):
        return view
    rejection = _precheck(view, body)
    if rejection is not None:
        return error_response(request, *rejection)
    correlation = correlation_of(request)
    command = SapPromotionIn(
        environment=view.environment, baseCnpj=view.baseCnpj, idempotencyKey=idempotency_key,
        stagingSha256=body.versaoPrevia, baseVersion=body.baseVersao, mode=body.modo,
        controls=SapControls(rows=body.controles.linhas, totals=[
            SapControlTotal(pa=t.competencia, metric=t.metrica, amount=t.valor, rows=t.linhas)
            for t in body.controles.totais]),
        coverage=SapCoverageIn(competencias=body.abrangencia.competencias, branches=body.abrangencia.filiais),
        correlationId=correlation,
    )
    try:
        lot = await store.promote_sap_draft(view.id, command, correlation_id=correlation)
    except NotFound:
        return error_response(request, 404, "IMPORTACAO_NAO_ENCONTRADA")
    except Conflict as error:
        status, code = PROMOTION_ERRORS.get(error.code, (500, "INTERNAL"))
        return error_response(request, status, code)
    response.status_code = 201 if lot.created else 200
    return ConfirmacaoOut(**lote_sap(lot).model_dump(), reused=not lot.created, correlationId=correlation)

