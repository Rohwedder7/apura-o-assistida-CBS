"""Contrato da fila de jobs trocado com o serviço de persistência (SPEC 01B, ADR 005).

O FastAPI não acessa PostgreSQL: claim, lease, relógio e hash de idempotência são do serviço TypeScript.
Aqui ficam os modelos Pydantic, o JSON canônico (mesmo vetor do TypeScript), o catálogo de erros públicos em
pt-BR e o log saneado. Payload e checkpoint aceitam só string, inteiro seguro, booleano, null, lista e objeto:
float e Decimal são rejeitados (dinheiro em payload viaja como string decimal).
"""
import hashlib
import json
import logging
import re
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    model_validator,
)

from cbs.batches import BaseCnpj, Environment, Sha256
from cbs.observability import log_event
from cbs.rfb_http import HttpStatus, Motivo

logger = logging.getLogger("cbs.jobs")

MAX_SAFE_INTEGER = 2**53 - 1
MAX_DEPTH = 32
MAX_JSON_BYTES = 64 * 1024
CORRELATION = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
CODE = re.compile(r"^[A-Z0-9_]{1,64}$")

JobKind = Literal["SYNC_FEED", "SAP_IMPORT", "RECONCILIATION", "RFB_TOKEN_TEST", "RFB_BACKFILL", "RFB_REPROCESS"]
# SPEC 02H-S3/S4: RFB_BACKFILL e RFB_REPROCESS só nascem pelas rotas do histórico (a persistência recusa no POST genérico).
EnqueueKind = Literal["SYNC_FEED", "SAP_IMPORT", "RECONCILIATION", "RFB_TOKEN_TEST"]
JobState = Literal["QUEUED", "RUNNING", "SUCCEEDED", "FAILED"]
WorkerId = Annotated[StrictStr, Field(pattern=CORRELATION.pattern)]
CorrelationId = Annotated[StrictStr, Field(pattern=CORRELATION.pattern)]
IdempotencyKey = Annotated[StrictStr, Field(pattern=r"^[!-~]{1,128}$")]
ErrorCode = Annotated[StrictStr, Field(pattern=CODE.pattern)]
Step = Annotated[StrictStr, Field(pattern=r"^[A-Z0-9_]{1,32}$")]
LeaseSeconds = Annotated[StrictInt, Field(ge=1, le=900)]
Version = Annotated[StrictInt, Field(ge=0, le=2_147_483_647)]


class CanonicalError(ValueError):
    """Valor fora do JSON canônico. A mensagem nunca cita o valor."""


def _string(value: str) -> str:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise CanonicalError("Texto com surrogate isolado") from error
    return json.dumps(value, ensure_ascii=False)


def _encode(value: Any, depth: int) -> str:
    if depth > MAX_DEPTH:
        raise CanonicalError("Aninhamento acima do limite")
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if type(value) is int:
        if abs(value) > MAX_SAFE_INTEGER:
            raise CanonicalError("Inteiro fora da faixa segura")
        return str(value)
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, list):
        return "[" + ",".join(_encode(item, depth + 1) for item in value) + "]"
    if isinstance(value, dict):
        if not all(isinstance(key, str) for key in value):
            raise CanonicalError("Chave de objeto precisa ser texto")
        encoded = {key: _string(key) for key in value}
        # Ordem por ponto de código = ordem dos bytes UTF-8 (igual ao TypeScript).
        keys = sorted(value, key=lambda key: key.encode("utf-8"))
        return "{" + ",".join(f"{encoded[key]}:{_encode(value[key], depth + 1)}" for key in keys) + "}"
    raise CanonicalError("Tipo fora do JSON canônico (float, Decimal e outros não são aceitos)")


def canonical_json(value: Any) -> str:
    return _encode(value, 0)


def job_payload_hash(payload: dict[str, Any], sync_request_id: str | UUID | None) -> str:
    """sha256(canonical({payload, syncRequestId})), igual ao serviço TypeScript."""
    envelope = {"payload": payload, "syncRequestId": None if sync_request_id is None else str(sync_request_id)}
    return hashlib.sha256(canonical_json(envelope).encode("utf-8")).hexdigest()


def _json_object(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("Esperado objeto JSON")  # noqa: TRY004 - o Pydantic só converte ValueError
    if len(canonical_json(value).encode("utf-8")) > MAX_JSON_BYTES:
        raise ValueError("Objeto JSON acima de 64 KB")
    return value


JsonObject = Annotated[dict[str, Any], BeforeValidator(_json_object)]


def _without_top_level_none(data: dict[str, Any]) -> dict[str, Any]:
    # Não usar exclude_none: ele também removeria null de dentro do payload e mudaria o hash.
    return {key: value for key, value in data.items() if value is not None}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    def payload(self) -> dict[str, Any]:
        return _without_top_level_none(self.model_dump(mode="json"))


# SPEC 06F-1: versão de RfbConfigVersion (int4 positivo, igual a rfb_config.MAX_VERSION).
ConfigVersion = Annotated[StrictInt, Field(ge=1, le=2_147_483_647)]


class JobEnqueueIn(_Strict):
    kind: EnqueueKind
    environment: Environment
    baseCnpj: BaseCnpj
    idempotencyKey: IdempotencyKey
    payload_: JsonObject = Field(alias="payload")
    syncRequestId: UUID | None = None
    correlationId: CorrelationId | None = None
    # SPEC 06F-1: versão vigente da configuração da Receita, conferida pela persistência na transação que cria o job
    # (409 CONFIG_DESATUALIZADA); fora do payloadHash.
    configVersion: ConfigVersion | None = None
    # SPEC 06F-3: ADMIN que pediu, sempre `admin.id` do servidor (nunca do corpo do navegador); só vai ao evento,
    # fora do payloadHash.
    actorUserId: UUID | None = None

    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    def payload(self) -> dict[str, Any]:
        return _without_top_level_none(self.model_dump(mode="json", by_alias=True))


class JobLease(_Strict):
    """Lease devolvido pelo claim. A versão é o token de fencing."""

    jobId: UUID
    owner: WorkerId
    version: Version

    def holder(self) -> dict[str, Any]:
        return {"leaseOwner": self.owner, "version": self.version}

    def promotion(self) -> dict[str, Any]:
        return {"jobId": str(self.jobId), "owner": self.owner, "version": self.version}


class JobClaimIn(_Strict):
    workerId: WorkerId
    kinds: list[JobKind] = Field(min_length=1, max_length=6)
    leaseSeconds: LeaseSeconds = 60
    environment: Environment | None = None
    baseCnpj: BaseCnpj | None = None

    @model_validator(mode="after")
    def _unique_kinds(self) -> "JobClaimIn":
        if len(set(self.kinds)) != len(self.kinds):
            raise ValueError("Tipo de job repetido")
        return self


class HeartbeatIn(_Strict):
    leaseSeconds: LeaseSeconds = 60


class CheckpointIn(_Strict):
    step: Step
    checkpoint: JsonObject | None = None
    stagingSha256: Sha256 | None = None


class CompleteIn(_Strict):
    result: JsonObject | None = None


class FailIn(_Strict):
    errorCode: ErrorCode
    retryable: StrictBool
    # SPEC 06G: código HTTP da última resposta e motivo (só vão ao evento JOB_ADIADO/JOB_FALHOU).
    httpStatus: HttpStatus | None = None
    motivo: Motivo | None = None
    # Só SYNC_FEED retentável: espera do orçamento de token (não conta falha nem tentativa; mínimo 30 s, teto 1 dia).
    adiarAte: AwareDatetime | None = None


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class JobOut(_Out):
    """Estado público do job. Nunca inclui payload nem checkpoint."""

    id: str
    kind: JobKind
    environment: Environment
    baseCnpj: str
    idempotencyKey: str
    payloadHash: str
    state: JobState
    version: int
    attempts: int
    maxAttempts: int
    nextAttemptAt: datetime
    leaseOwner: str | None = None
    leaseUntil: datetime | None = None
    step: str | None = None
    stagingSha256: str | None = None
    result: dict[str, Any] | None = None
    errorCode: str | None = None
    retryable: bool | None = None
    finishedAt: datetime | None = None
    correlationId: str | None = None
    syncRequestId: str | None = None
    createdAt: datetime
    updatedAt: datetime


class JobRegistration(JobOut):
    created: bool


class ClaimedJob(JobOut):
    payload: dict[str, Any]
    checkpoint: dict[str, Any] | None = None
    # SPEC 06F: versão da configuração da Receita em que o job nasceu (nulo = 1). Gravada pela persistência a partir
    # da 06F-1; a faixa é conferida pelo worker (RealRfb.for_job), que recusa sem nenhuma requisição.
    configVersion: StrictInt | None = None

    def lease(self) -> JobLease:
        if self.leaseOwner is None:
            raise ValueError("Job reservado sem lease")
        return JobLease(jobId=UUID(self.id), owner=self.leaseOwner, version=self.version)


# ---- Erro público (pt-BR) e log saneado ----

ERROR_MESSAGES: dict[str, str] = {
    "INVALID": "Requisição inválida.",
    "TOO_LARGE": "Conteúdo acima do limite permitido.",
    "NOT_FOUND": "Job não encontrado neste escopo.",
    "REQUEST_NOT_FOUND": "Solicitação de sincronização não encontrada.",
    "SCOPE_MISMATCH": "O job ou a solicitação pertence a outro escopo.",
    "IDEMPOTENCY_CONFLICT": "A chave de idempotência já foi usada com outro conteúdo.",
    "REQUEST_HAS_JOB": "Esta solicitação de sincronização já tem um job.",
    "REQUEST_HAS_BATCH": "Esta solicitação de sincronização já tem um lote registrado.",
    "LEASE_LOST": "O job foi assumido por outro processo ou o prazo de reserva expirou.",
    "NAO_ELEGIVEL": "Esta consulta não pode ser reprocessada: só arquivos recusados por schema, com o bruto guardado e sem lote.",
    "JOB_ABANDONED": "O job esgotou as tentativas sem concluir.",
    "INTERNAL": "Falha interna. Informe o identificador de correlação ao suporte.",
    # SPEC 02A · sincronização com a Receita e envelope de /api/v1/.
    "QUOTA_EXHAUSTED": "A cota diária de consultas à Receita para este recurso foi atingida. Tente após o horário indicado.",
    "ABERTURA_INCERTA": (
        "Não foi possível confirmar se a Receita aceitou a consulta. Ela não será repetida automaticamente; "
        "verifique com o suporte antes de solicitar de novo."
    ),
    "AMBIENTE_NAO_SUPORTADO": "Este ambiente não está disponível nesta implantação.",
    "RFB_REQUISICAO_INVALIDA": "A Receita recusou a solicitação como inválida.",
    "RFB_NAO_AUTORIZADO": "A Receita recusou a credencial ou o acesso a este recurso.",
    # SPEC 02D · erros HTTP publicados e token real (ADR 013).
    "RFB_ACESSO_NEGADO": "A Receita negou o acesso a este recurso para a credencial configurada.",
    "RFB_LIMITE_REQUISICOES": "A Receita limitou temporariamente as requisições. A consulta será retomada.",
    "RFB_TOKEN_COTA_ESGOTADA": "O limite de tokens da Receita nesta hora foi atingido. Aguarde a liberação.",
    # Limite de falhas seguidas por consulta (autorizado pelo usuário): encerra sem retomada automática.
    "RFB_TENTATIVAS_ESGOTADAS": (
        "A consulta foi encerrada após 4 falhas seguidas. Nada mais será tentado automaticamente. Confira a auditoria "
        "antes de pedir de novo."),
    "RFB_TOKEN_COTA_ENCERRADA": (
        "O limite de 2 tokens por hora da Receita foi atingido e a consulta foi encerrada sem ser enviada."),
    "RFB_TOKEN_RENOVACAO_EM_CURSO": "Outra renovação de token está em andamento. A consulta será retomada.",
    "RFB_TOKEN_INDISPONIVEL": "Não foi possível obter o token da Receita agora. A consulta será retomada.",
    "RFB_TOKEN_RECUSADO": "A Receita recusou a credencial configurada. Verifique a credencial com o suporte.",
    "RFB_CREDENCIAL_INDISPONIVEL": "A credencial da Receita não está disponível no servidor.",
    "RAIZ_NAO_SUPORTADA_RFB": "A Receita só aceita raiz de CNPJ com 8 dígitos numéricos.",
    # SPEC 06E · o simulador nunca gera dados para a raiz de uma empresa cadastrada.
    "RAIZ_DE_EMPRESA_CADASTRADA": (
        "A demonstração não simula a raiz de uma empresa cadastrada. Use a tela da Receita para consultar o "
        "ambiente real ou uma raiz sintética da demonstração."
    ),
    "ARQUIVO_SCHEMA_INCOMPATIVEL": "O arquivo da Receita não segue o schema oficial e ficou em quarentena.",
    "RFB_SITUACAO_ERRO": "A Receita informou erro no processamento da consulta.",
    "RFB_SITUACAO_EXPIRADA": "A consulta expirou na Receita antes da conclusão.",
    "RFB_PROCESSAMENTO_EXCEDIDO": "A Receita não concluiu a consulta dentro do prazo de acompanhamento.",
    "UNAUTHENTICATED": "Sessão ausente ou expirada. Entre novamente.",
    "FORBIDDEN": "Acesso negado para esta operação.",
    "METHOD_NOT_ALLOWED": "Método não permitido para este recurso.",
    "SERVICE_UNAVAILABLE": "Serviço temporariamente indisponível. Tente novamente.",
    "TRANSITION_NOT_ALLOWED": "A sincronização não está em um estado que permita esta ação.",
    "TICKET_CONFLICT": "O tíquete informado pela Receita já está associado a outra solicitação.",
    # SPEC 02C · consulta de cobertura.
    "ESCOPO_SEM_SINCRONIZACAO": "Nenhuma sincronização foi solicitada para este escopo.",
    "CORTE_FUTURO": "O corte informado está no futuro.",
    # SPEC 03A · leitura e pré-validação SAP (envio, prévia e worker).
    "ARQUIVO_EXCEDE_LIMITE": "O arquivo excede o limite de 25 MiB.",
    "ARQUIVO_DESCOMPACTADO_EXCEDE_LIMITE": "A planilha excede o limite de conteúdo descompactado ou de partes internas.",
    "FORMATO_NAO_SUPORTADO": "Envie um arquivo CSV (UTF-8) ou XLSX em multipart; XLS, XLSM e XLSB não são aceitos.",
    "ARQUIVO_CORROMPIDO": "O arquivo não pôde ser lido; gere uma nova exportação.",
    "ARQUIVO_VAZIO": "O arquivo enviado está vazio.",
    "CODIFICACAO_INVALIDA": "O arquivo CSV não está em UTF-8.",
    "CONTEXTO_INVALIDO": "O contexto da importação (escopo, layout, mapeamento, aba ou separador) é inválido.",
    # SPEC 03C · arquivo modelo por nota (sap-nfe-1).
    "PLANILHA_NAO_SUPORTADA": "Envie o arquivo modelo em Excel (.xlsx). CSV, XLS e XLSM não são aceitos.",
    "EMPRESA_SEM_CODIGO_SAP": (
        "Esta empresa ainda não tem código SAP. Peça a um administrador para cadastrá-lo em Empresas e envie de novo."),
    "RAIZ_NAO_SUPORTADA_SAP": "A importação por nota só aceita raiz de CNPJ com 8 dígitos numéricos.",
    "CODIGO_SAP_ALTERADO": (
        "O código SAP da empresa mudou depois deste envio. Nada foi gravado. Confira o código em Empresas, corrija a "
        "coluna Empresa do arquivo e envie de novo."),
    "IMPORTACAO_NAO_ENCONTRADA": "Importação não encontrada neste escopo.",
    "BRUTO_SAP_INDISPONIVEL": "O arquivo recebido não está disponível para leitura. Envie-o novamente.",
    "STAGING_DIVERGENTE": "A leitura do arquivo produziu resultado divergente entre tentativas. Informe o suporte.",
    # SPEC 03B · confirmação (promoção) do lote SAP e leitura dos lotes.
    "CHAVE_IDEMPOTENCIA_INVALIDA": "Informe o cabeçalho Idempotency-Key com 1 a 128 caracteres visíveis.",
    "IMPORTACAO_EM_PROCESSAMENTO": "A importação ainda está em processamento; aguarde a prévia antes de confirmar.",
    "IMPORTACAO_BLOQUEADA": "A importação tem ocorrências bloqueantes ou falhou e não pode ser confirmada.",
    "PREVIA_DESATUALIZADA": "A prévia mudou desde a revisão. Consulte a prévia de novo antes de confirmar.",
    "BASE_DESATUALIZADA": "Outro lote SAP foi confirmado neste escopo depois da sua revisão. Consulte os lotes e revise.",
    "COMPLEMENTO_SEM_BASE": "Não há lote SAP confirmado para complementar em uma ou mais competências informadas.",
    "CONTROLES_DIVERGENTES": "Os controles informados (linhas e totais por competência) não conferem com a prévia.",
    "ABRANGENCIA_INVALIDA": "A abrangência deve incluir todas as competências presentes nos totais da prévia.",
    "IMPORTACAO_JA_CONFIRMADA": "Esta importação já foi confirmada com outros parâmetros.",
    "BRUTO_JA_PROMOVIDO": (
        "Este mesmo arquivo já foi registrado como lote SAP neste escopo. Para corrigir, envie um novo arquivo."
    ),
    "SOBREPOSICAO_COMPLEMENTO": (
        "O complemento repete documentos já existentes no lote vigente; use substituição ou remova as repetições."
    ),
    "LOTE_SAP_NAO_ENCONTRADO": "Lote SAP não encontrado neste escopo.",
    "LOTE_RFB_NAO_ENCONTRADO": "Lote da Receita não encontrado neste escopo.",
    "CURSOR_INVALIDO": "O cursor de paginação é inválido ou não pertence a esta consulta. Recomece da primeira página.",
    # SPEC 04A-2a · run persistido da conciliação de débitos.
    "CONCILIACAO_NAO_ENCONTRADA": "Conciliação não encontrada neste escopo.",
    "RUN_CONFLICT": (
        "Já existe uma conciliação com esta mesma entrada e resultado diferente. Informe o identificador de "
        "correlação ao suporte."
    ),
    "CURSOR_INVALID": "O cursor de paginação é inválido ou pertence a outra consulta. Recomece da primeira página.",
    # SPEC 04A-2b · detalhe de um resultado da conciliação.
    "RESULTADO_NAO_ENCONTRADO": "Resultado da conciliação não encontrado neste escopo.",
    # SPEC 04A-2b.1 · recusas da conciliação dos dados gravados (nada é gravado).
    "CHAVE_NAO_COMPARAVEL": "Há registros da Receita sem a chave do documento. A conciliação não foi gravada.",
    "CONFLITO_VERSAO": (
        "A Receita informou valores diferentes para o mesmo documento no mesmo instante. A conciliação não foi gravada."),
    "LAYOUTS_SAP_MULTIPLOS": (
        "Há lotes SAP de layouts diferentes para este período. A conciliação não foi gravada."),
    "EVIDENCIA_TRUNCADA": (
        "O período tem mais versões do que a leitura de cobertura comporta. A conciliação não foi gravada."),
    "ACIMA_DO_LIMITE": "O período tem mais de 5.000 itens em um dos lados. A conciliação não foi gravada.",
    "SEM_DADOS": "Não há débito apurado gravado para esta matriz, período e corte.",
    "CORTE_NO_FUTURO": "O corte informado está no futuro.",
    # SPEC 05H · relatórios e conciliação de CBS por documento.
    "RELATORIO_ESCOPO_SEM_DADOS": (
        "Não há dados da Receita Federal para esta matriz e período. Sincronize os feeds de débitos e créditos."),
    "RELATORIO_DOCUMENTO_NAO_ENCONTRADO": "Documento não encontrado neste relatório e escopo.",
    # SPEC 04E · leitura tipada dos relatórios.
    "HISTORICO_PENDENTE": (
        "Há arquivos da Receita deste período ainda sem histórico tipado. Recarregue o histórico em Receita e tente "
        "novamente."),
    # SPEC 06H · período acima do teto da leitura dos relatórios (repetir não resolve).
    "RELATORIO_ACIMA_DO_TETO": (
        "Este período tem mais documentos do que a leitura atual dos relatórios comporta. Nenhum total é mostrado, "
        "para não exibir valor parcial. Repetir a consulta não resolve: fale com o administrador."),
    # SPEC 05J · exportação dos relatórios.
    # SPEC 06A: exportação real exige vínculo, auditoria e a liberação da instalação (CBS_EXPORTACAO_REAL=true).
    "EXPORTACAO_REAL_DESLIGADA": "A exportação de dados reais está desligada nesta instalação.",
    "RAIZ_SEM_EMPRESA": "Não há empresa cadastrada com esta raiz de CNPJ.",
    "EXPORTACAO_ACIMA_DO_LIMITE": (
        "O recorte tem mais documentos do que o limite de exportação. Aplique filtros e exporte novamente."),
    # SPEC 05B-1 · exportação de uma execução com as justificativas aceitas.
    "EXPORTACAO_JUSTIFICATIVAS_ACIMA_DO_LIMITE": (
        "A execução tem mais de 200 diferenças, o limite para exportar com as justificativas. Nenhum arquivo foi gerado."),
    # SPEC 06H: uma exportação contínua por vez na instalação.
    "EXPORTACAO_EM_ANDAMENTO": (
        "Outra exportação grande está sendo gerada nesta instalação. Aguarde alguns minutos e exporte novamente."),
    # SPEC 06D · cofre de credenciais e consulta real em produção.
    "COFRE_INDISPONIVEL": "O cofre de credenciais está indisponível ou selado. Nada foi gravado; tente novamente.",
    "COFRE_NAO_CONFIGURADO": "O cofre de credenciais não está configurado nesta instalação.",
    "MODO_REAL_DESLIGADO": "A consulta real à Receita está desligada nesta instalação.",
    "SEM_CREDENCIAL": "Cadastre a credencial da Receita desta empresa antes de testar ou consultar.",
    "CONFIRMACAO_DIVERGENTE": (
        "A confirmação digitada não confere: informe a raiz da empresa selecionada ou a sigla do ambiente (QAS ou "
        "PRD)."),
    "CONFIRMACAO_EXPIRADA": (
        "A confirmação venceu antes de o worker começar (mais de 15 minutos). Nada foi enviado à Receita; "
        "confirme de novo."),
    "EMPRESA_NAO_ENCONTRADA": "Empresa não encontrada.",
    "TESTE_NAO_ENCONTRADO": "Teste de conexão não encontrado para esta empresa.",
    "CONSULTA_NAO_ENCONTRADA": "Consulta não encontrada para esta empresa.",
    "RFB_COFRE_INDISPONIVEL": "O cofre de credenciais não respondeu. A consulta será retomada.",
    # SPEC 06F · configuração da Receita (ambiente e endereços) lida do banco a cada passo do worker.
    "CONFIG_DESATUALIZADA": (
        "A configuração da Receita mudou desde a sua leitura. Recarregue a página e confira o ambiente antes de "
        "repetir."),
    "CONFIG_INDISPONIVEL": "A configuração da Receita não pôde ser lida agora. Nada foi alterado; tente novamente.",
    # SPEC 06F-2 · endereços, hosts de download e credencial por ambiente.
    "AMBIENTE_ALTERADO": (
        "O ambiente ativo da Receita mudou desde a sua leitura. Nada foi enviado; recarregue a página e confira o "
        "ambiente antes de repetir."),
    "CAMINHO_INVALIDO": (
        "Caminho fora do padrão permitido para este ambiente. Informe só o caminho (por exemplo /apuracao-cbs/v2 ou "
        "/token), sem host, consulta ou caracteres especiais."),
    "HOST_NAO_OBSERVADO": (
        "Só é possível autorizar um host de download já informado pela Receita neste ambiente, sem IP, porta ou "
        "sufixo interno."),
    "LIMITE_HOSTS": "Este ambiente já tem o máximo de 16 hosts de download autorizados. Revogue um antes de autorizar.",
    "RFB_CONFIG_INDISPONIVEL": (
        "A configuração da Receita não pôde ser lida ou está fora do padrão. Nada foi enviado à Receita; a consulta "
        "será retomada."),
    "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO": (
        "A Receita concluiu a consulta, mas o host do arquivo ainda não foi confirmado na configuração. Nada foi "
        "baixado."),
}
RETRYABLE_CODES = frozenset({"INTERNAL", "QUOTA_EXHAUSTED", "SERVICE_UNAVAILABLE", "EXPORTACAO_EM_ANDAMENTO"})


class PublicJobError(BaseModel):
    model_config = ConfigDict(frozen=True)

    code: str
    message: str
    correlationId: str | None
    retryable: bool


def safe_correlation(value: Any) -> str | None:
    return value if isinstance(value, str) and CORRELATION.fullmatch(value) else None


def public_error(code: str, correlation_id: str | None) -> PublicJobError:
    """Código desconhecido vira INTERNAL: nada recebido fora do catálogo é ecoado."""
    known = code if code in ERROR_MESSAGES else "INTERNAL"
    return PublicJobError(code=known, message=ERROR_MESSAGES[known], correlationId=safe_correlation(correlation_id),
                          retryable=known in RETRYABLE_CODES)


def log_job_failure(operation: str, job_id: str | UUID | None, code: str, correlation_id: str | None) -> None:
    """Contexto técnico sem payload, chave de idempotência, token ou mensagem do serviço."""
    # SPEC 06F-3: JSON com lista permitida; correlationId da resposta ou, sem ele, o do contexto.
    fields: dict[str, Any] = {"operation": operation, "code": code if CODE.fullmatch(code) else "UNKNOWN"}
    if job_id is not None:
        fields["job"] = str(UUID(str(job_id)))
    correlation = safe_correlation(correlation_id)
    if correlation is not None:
        fields["correlationId"] = correlation
    log_event(logger, logging.WARNING, "job_operation_failed", **fields)
