import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import type { PrismaClient } from "./generated/client.js";
import { registerRoutes } from "./routes.js";
import { DEFAULT_QUOTA, type QuotaOptions, validateQuota } from "./syncs.js";

export interface ServerOptions {
  prisma: PrismaClient;
  serviceToken: string;
  secretKey: Buffer;
  /** Cota diária de abertura na Receita (SPEC 02A). Padrão: America/Sao_Paulo, 2 por bucket. */
  quota?: QuotaOptions;
}

/** Monta o Fastify sem abrir porta, para o processo principal e para os testes. */
export function buildServer({ prisma, serviceToken, secretKey, quota = DEFAULT_QUOTA }: ServerOptions): FastifyInstance {
  // Valida antes de montar: fuso ou limite inválidos impedem o boot.
  const quotaOptions = validateQuota(quota);
  const server = Fastify({ logger: false, bodyLimit: 16 * 1024 });
  server.setErrorHandler((error: { validation?: unknown; statusCode?: number }, _request, reply) => {
    // Nunca devolve mensagens internas, que podem citar valores de entrada.
    if (error.validation) return reply.code(400).send({ code: "INVALID" });
    if (error.statusCode === 413) return reply.code(413).send({ code: "TOO_LARGE" });
    if (error.statusCode === 400 || error.statusCode === 415) return reply.code(400).send({ code: "INVALID" });
    return reply.code(500).send({ code: "INTERNAL" });
  });
  const expected = Buffer.from(`Bearer ${serviceToken}`);
  server.addHook("onRequest", async (request, reply) => {
    const provided = Buffer.from(request.headers.authorization ?? "");
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return reply.code(401).send({ code: "UNAUTHORIZED" });
    }
  });

  server.get("/internal/v1/readiness", async (_request, reply) => {
    try {
      // As consultas também verificam se as migrations foram aplicadas (coluna ausente = 503).
      // SPEC 02A/02B: colunas novas de SyncRequest e tabela QuotaReservation.
      await prisma.syncRequest.findFirst({
        select: { id: true, etaSeconds: true, errorCode: true, remoteOpenedAt: true, concludedAt: true },
      });
      // SPEC 02D-1: orçamento de tokens e codigoErro remoto (migration 202612070001).
      await prisma.syncRequest.findFirst({ select: { id: true, remoteErrorCode: true, rejectionPath: true, rejectedSha256: true } });
      // SPEC 02D-3: forma oficial dos fatos (migration 202612070002).
      await prisma.rfbFactVersion.findFirst({
        select: {
          id: true, origem: true, documento: true, documentKey: true, tipo: true, numeroDarf: true, sequencial: true,
          perspective: true, sourcePointer: true, valueSource: true, attributes: true,
        },
      });
      await prisma.rfbTokenReservation.findFirst({
        select: { id: true, environment: true, credentialRef: true, holder: true, outcome: true, reservedAt: true },
      });
      await prisma.quotaReservation.findFirst({
        select: { id: true, bucketDate: true, quotaTz: true, slot: true, outcome: true, suspendedUntil: true },
      });
      await prisma.sourceBatch.findFirst({
        select: { id: true, environment: true, baseCnpj: true, origin: true, version: true, rawRef: true, rawBytes: true },
      });
      // SPEC 06D: referência da credencial no cofre e host de download (migration 202612110001).
      await prisma.rfbCredential.findFirst({
        select: { id: true, companyId: true, environment: true, credentialRef: true, clientIdLast4: true, state: true },
      });
      await prisma.syncRequest.findFirst({ select: { id: true, downloadHost: true } });
      // SPEC 06F-1: configuração da Receita e versão fixada no job (migration 202612150001).
      await prisma.rfbConfigVersion.findFirst({
        select: {
          version: true, activeEnvironment: true, homologacaoApiPath: true, producaoApiPath: true,
          homologacaoDownloadHosts: true, change: true, actorUserId: true, subjectEnvironment: true, subjectHost: true,
        },
      });
      await prisma.job.findFirst({ select: { id: true, configVersion: true } });
      // SPEC 06F-3: eventos da Receita (migration 202612170001).
      await prisma.rfbEvent.findFirst({
        select: {
          id: true, ocorridoEm: true, correlationId: true, origem: true, tipo: true, ambiente: true, versaoConfig: true,
          jobId: true, empresaId: true, atorId: true, codigo: true, resultado: true, duracaoMs: true,
          // SPEC 06G: código HTTP e motivo (migration 202612180001).
          httpStatus: true, motivo: true,
        },
      });
      await prisma.syncRequest.findFirst({ select: { id: true, configVersion: true } });
      // SPEC 05I: procedência persistida do lote (migration 202612090001).
      await prisma.sourceBatch.findFirst({ select: { id: true, procedencia: true } });
      await prisma.sourceBatchItem.findFirst({ select: { id: true, itemKey: true, amount: true } });
      await prisma.sapImport.findFirst({ select: { id: true, layoutVersion: true, version: true } });
      // SPEC 02C: fatos versionados e declaração de cobertura (migration 202612050002).
      await prisma.rfbFactVersion.findFirst({ select: { id: true, pa: true, metric: true, knownAt: true, versionSeq: true } });
      await prisma.feedCoverage.findFirst({ select: { id: true, seq: true, state: true, validFrom: true, validTo: true } });
      // SPEC 03A: rascunho SAP, staging e inconsistências (migration 202612050003).
      await prisma.sapImportDraft.findFirst({
        select: { id: true, optionsSha256: true, state: true, jobId: true, stagingSha256: true, totals: true },
      });
      await prisma.sapImportRow.findFirst({ select: { id: true, ordinal: true, status: true, amount: true, metric: true } });
      await prisma.sapImportIssue.findFirst({ select: { id: true, ordinal: true, code: true, severity: true } });
      // SPEC 03B: lote SAP promovido, fatos e abrangência (migration 202612050004).
      await prisma.sapImport.findFirst({
        select: {
          id: true, draftId: true, previousId: true, keySha256: true, requestSha256: true, mode: true, promotedAt: true,
          factCount: true, repeatedKeys: true, controls: true,
        },
      });
      await prisma.sapFact.findFirst({ select: { id: true, importId: true, rowId: true, pa: true, amount: true } });
      await prisma.sapCoverage.findFirst({ select: { importId: true, competencias: true, branches: true, verified: true } });
      // SPEC 04A-2a: run persistido do motor de débitos (migration 202612050005).
      await prisma.reconciliationRun.findFirst({
        select: { id: true, runKeySha256: true, resultHash: true, evidenceKind: true, coverageOrigin: true, findingCount: true },
      });
      await prisma.reconciliationFinding.findFirst({ select: { id: true, runId: true, ordinal: true, status: true, delta: true } });
      // SPEC 01B: fila de jobs (migration 202612040003).
      await prisma.job.findFirst({
        select: {
          id: true, state: true, version: true, leaseOwner: true, leaseUntil: true, payloadHash: true, stagingSha256: true,
          syncRequestId: true,
        },
      });
      // SPEC 02G: CHECKs de origem/documento com a união da tabela 5.1 (migration 202612190001). Sem eles, um fato com
      // código novo validaria aqui e falharia no INSERT; a base não migrada fica indisponível.
      const [dominio] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS "n" FROM pg_constraint
        WHERE conrelid = '"RfbFactVersion"'::regclass
          AND conname IN ('RfbFactVersion_dominio15_origem_check', 'RfbFactVersion_dominio15_documento_check')`;
      if (dominio?.n !== 2) throw new Error("migration 202612190001 ausente");
      // SPEC 02H: histórico tipado e drift de schema (migration 202612200001). A promoção com `historico` grava aqui.
      await prisma.rfbArquivo.findFirst({
        select: { batchId: true, niInformado: true, escritaPor: true, knownAt: true, registros: true },
      });
      await prisma.rfbDebitoVersao.findFirst({ select: { id: true, valorHash: true, saldoDevedor: true, extinto: true } });
      await prisma.rfbCreditoVersao.findFirst({
        select: { id: true, valorHash: true, saldoCredor: true, pedidoRessarcimento: true },
      });
      await prisma.rfbDarfVersao.findFirst({ select: { id: true, dataArrecadacao: true, niAdquirente: true } });
      await prisma.rfbDarfComposicao.findFirst({
        select: { id: true, darfId: true, vencimentoTexto: true, vencimentoEm: true, niFornecedor: true, total: true },
      });
      await prisma.rfbSchemaDrift.findFirst({ select: { id: true, etapa: true, schemaVersion: true, caminho: true } });
      // SPEC 02H-S3/S4: Job_kind_check com RFB_BACKFILL e RFB_REPROCESS (migration 202612200002).
      const [kinds] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS "n" FROM pg_constraint
        WHERE conrelid = '"Job"'::regclass AND conname = 'Job_kind_check'
          AND pg_get_constraintdef(oid) LIKE '%RFB_BACKFILL%' AND pg_get_constraintdef(oid) LIKE '%RFB_REPROCESS%'`;
      if (kinds?.n !== 1) throw new Error("migration 202612200002 ausente");
      // SPEC 04A-2b.1: run DADOS_GRAVADOS só com o CHECK de par evidência/cobertura (migration 202612270001).
      const [par] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS "n" FROM pg_constraint
        WHERE conrelid = '"ReconciliationRun"'::regclass AND conname = 'ReconciliationRun_evidence_pair_check'`;
      if (par?.n !== 1) throw new Error("migration 202612270001 ausente");
      // SPEC 04A-2b.5: chave fora de 44 dígitos só com a coluna maior e o CHECK de formato (migration 202612280001).
      // SPEC 04D-2: proposta, aceite e reabertura só com o CHECK de par tipo/situação (migration 202612290002).
      const [formato] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS "n" FROM pg_constraint
        WHERE conrelid = '"ReconciliationFinding"'::regclass AND conname = 'ReconciliationFinding_key_format_check'
          AND EXISTS (SELECT 1 FROM pg_constraint
            WHERE conrelid = '"TratativaEvento"'::regclass AND conname = 'TratativaEvento_tipo_situacao_check')`;
      if (formato?.n !== 1) throw new Error("migration 202612280001 ou 202612290002 ausente");
      // SPEC 04D-1: tratativa de um resultado (migration 202612290001).
      await prisma.tratativaCaso.findFirst({ select: { id: true, evidenceKind: true, chave: true } });
      await prisma.tratativaEvento.findFirst({ select: { id: true, revisao: true, findingId: true, situacao: true, autorNome: true } });
      // SPEC 04D-3: cobertura e fechamento de uma execução (migration 202612290003).
      await prisma.execucaoCobertura.findFirst({ select: { runId: true, comprovada: true } });
      await prisma.fechamentoExecucao.findFirst({ select: { id: true, runId: true, situacao: true, ressalvas: true } });
      // SPEC 06A: vínculos por raiz e trilha de acesso (migration 202612210001).
      await prisma.userCompanyAccess.findFirst({ select: { userId: true, baseCnpj: true, papel: true, grantedAt: true } });
      await prisma.accessAudit.findFirst({
        select: { id: true, acao: true, baseCnpj: true, recurso: true, resultado: true, alvoUserId: true, papel: true },
      });
      // SPEC 03C F2: código SAP por raiz (migration 202612240001).
      await prisma.sapCompanyCode.findFirst({ select: { code: true, baseCnpj: true, updatedAt: true } });
      // SPEC 03C F3: atributos da nota no staging (migration 202612240002).
      await prisma.sapImportRow.findFirst({
        select: { id: true, empresaCodigo: true, operacao: true, cfop: true, numeroNf: true, valorTotal: true },
      });
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  registerRoutes(server, prisma, secretKey, quotaOptions);
  return server;
}
