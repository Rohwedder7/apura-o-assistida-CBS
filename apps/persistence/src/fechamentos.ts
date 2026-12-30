import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma, PrismaClient } from "./generated/client.js";
import { correlationOf, JobRejection, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { chaveDoDocumento, type Identidade, TRATATIVA_LOCK } from "./tratativas.js";

/**
 * Fechamento de uma execução (SPEC 04D-3, ADR 023): lê a cobertura, as diferenças com o aceite de cada uma e o registro único.
 *
 * - A API Python decide se pode fechar (cobertura, pendências, valores do aceite, acesso). Aqui, sob trava, confere-se se o que
 *   ela viu ainda é o que está gravado: mesmo hash e, em cada diferença, a mesma revisão e ainda aceita. Senão, 409
 *   FECHAMENTO_CONFLITANTE e nada muda.
 * - Travas: 727014 (execução) e depois a 727013 de cada documento, a mesma da tratativa, em ordem de hash. Assim, duas
 *   execuções com os mesmos documentos não se bloqueiam em cruz.
 * - Execução fechada lê os aceites na revisão congelada, não na última: reabrir a tratativa não muda o que ela mostra.
 * - Sem cobertura comprovada, a FK composta recusa: a API deixou passar, então 500, nada gravado.
 * - Inexistente e outro escopo recebem o mesmo 404. autorId não sai daqui, e o motivo nunca vai a log nem a erro.
 */
export const FECHAMENTO_LOCK = 727014;
const MAX_RESSALVAS = 200;
const EXCECOES = ["DIVERGENTE", "DENTRO_DA_TOLERANCIA", "SO_RECEITA", "SO_SAP"];
const SEM_COMPARACAO = ["COBERTURA_PENDENTE", "AMBIGUO", "NAO_COMPARAVEL"];
// 200 ressalvas e o motivo passam dos 16 KiB padrão do serviço.
const BODY_LIMIT = 64 * 1024;

const environment = { type: "string", enum: ["demo"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"], properties: { environment, baseCnpj },
} as const;
const ressalva = {
  type: "object", additionalProperties: false, required: ["findingId", "casoId", "revisao"],
  properties: { findingId: uuid, casoId: uuid, revisao: { type: "integer", minimum: 1, maximum: 200 } },
} as const;
const fechamentoBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "baseCnpj", "resultHash", "situacao", "ressalvas", "motivo", "autorId", "autorNome"],
  properties: {
    environment, baseCnpj,
    resultHash: { type: "string", pattern: "^[0-9a-f]{64}$" },
    situacao: { type: "string", enum: ["FECHADA", "FECHADA_COM_RESSALVAS"] },
    ressalvas: { type: "array", maxItems: MAX_RESSALVAS, items: ressalva },
    motivo: { type: "string", minLength: 1, maxLength: 500, pattern: "\\S" },
    autorId: uuid,
    autorNome: { type: "string", minLength: 1, maxLength: 120 },
  },
} as const;

interface Scope { environment: string; baseCnpj: string }
interface Ressalva { findingId: string; casoId: string | null; revisao: number }
interface FechamentoBody extends Scope {
  resultHash: string; situacao: string; ressalvas: Ressalva[]; motivo: string; autorId: string; autorNome: string;
}
interface ResumoRow {
  runId: string; resultHash: string; coberturaComprovada: boolean | null; coberturaPendente: number; semComparacao: number;
  totalExcecoes: number; congeladas: Ressalva[] | null; fechamento: Record<string, unknown> | null;
}
interface ExcecaoRow extends Ressalva {
  ordinal: number; chave: string; status: string; rfb: string | null; sap: string | null; delta: string | null;
  aceite: Record<string, unknown> | null;
}
type Tx = Prisma.TransactionClient;

async function resumoDe(tx: Tx, id: string, scope: Scope): Promise<ResumoRow> {
  const rows = await tx.$queryRaw<ResumoRow[]>`
    SELECT r."id"::text AS "runId", r."resultHash", c."comprovada" AS "coberturaComprovada", n.*, x."ressalvas" AS "congeladas",
      CASE WHEN x."id" IS NOT NULL THEN jsonb_build_object('situacao', x."situacao", 'motivo', x."motivo", 'autorNome', x."autorNome",
        'fechadoEm', to_char(x."fechadoEm" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END AS "fechamento"
    FROM "ReconciliationRun" r
    LEFT JOIN "ExecucaoCobertura" c ON c."runId" = r."id"
    LEFT JOIN "FechamentoExecucao" x ON x."runId" = r."id"
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE f."status" = 'COBERTURA_PENDENTE')::int AS "coberturaPendente",
        count(*) FILTER (WHERE f."status" = ANY(${SEM_COMPARACAO}::text[]))::int AS "semComparacao",
        count(*) FILTER (WHERE f."status" = ANY(${EXCECOES}::text[]))::int AS "totalExcecoes"
      FROM "ReconciliationFinding" f WHERE f."runId" = r."id") n
    WHERE r."id" = ${id}::uuid AND r."environment" = ${scope.environment} AND r."baseCnpj" = ${scope.baseCnpj}`;
  if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
  return rows[0];
}

/**
 * Diferenças em ordem, com o registro que vale: a revisão congelada na execução fechada, a última na aberta. `aceite` traz os
 * valores do resultado que ele citou. O registro anterior a um aceite é sempre a proposta (gatilho da 202612290002).
 */
async function excecoesDe(tx: Tx, id: string, congeladas: Ressalva[] | null): Promise<ExcecaoRow[]> {
  return tx.$queryRaw<ExcecaoRow[]>`
    SELECT f."id"::text AS "findingId", f."ordinal", f."chave", f."status", f."rfb"::text AS "rfb", f."sap"::text AS "sap",
      f."delta"::text AS "delta", c."id"::text AS "casoId", COALESCE(u."revisao", 0) AS "revisao",
      CASE WHEN u."situacao" = 'ACEITA' THEN jsonb_build_object(
        'propostaPor', p."autorNome", 'justificativa', p."motivo", 'evidencia', p."evidencia",
        'aceitaPor', u."autorNome", 'parecer', u."motivo",
        'aceitaEm', to_char(u."ocorridoEm" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'rfb', a."rfb"::text, 'sap', a."sap"::text, 'delta', a."delta"::text) END AS "aceite"
    FROM "ReconciliationFinding" f
    JOIN "ReconciliationRun" r ON r."id" = f."runId"
    LEFT JOIN "TratativaCaso" c ON c."environment" = r."environment" AND c."baseCnpj" = r."baseCnpj"
      AND c."evidenceKind" = r."evidenceKind" AND c."pa" = f."pa" AND c."natureza" = f."natureza" AND c."modelo" = f."modelo"
      AND c."origem" = f."origem" AND c."chave" = f."chave" AND c."metrica" = f."metrica"
    LEFT JOIN jsonb_to_recordset(${JSON.stringify(congeladas ?? [])}::jsonb) AS k("findingId" uuid, "revisao" int)
      ON k."findingId" = f."id"
    LEFT JOIN LATERAL (SELECT e.* FROM "TratativaEvento" e
      WHERE e."casoId" = c."id" AND (k."revisao" IS NULL OR e."revisao" = k."revisao")
      ORDER BY e."revisao" DESC LIMIT 1) u ON true
    LEFT JOIN "TratativaEvento" p ON p."casoId" = u."casoId" AND p."revisao" = u."revisao" - 1
    LEFT JOIN "ReconciliationFinding" a ON a."id" = u."findingId"
    WHERE f."runId" = ${id}::uuid AND f."status" = ANY(${EXCECOES}::text[])
    ORDER BY f."ordinal" LIMIT ${MAX_RESSALVAS + 1}::int`;
}

async function estadoDe(tx: Tx, id: string, scope: Scope) {
  const { congeladas, ...resumo } = await resumoDe(tx, id, scope);
  return { ...resumo, excecoes: await excecoesDe(tx, id, congeladas) };
}

async function travarDocumentos(tx: Tx, id: string): Promise<void> {
  const identidades = await tx.$queryRaw<Identidade[]>`
    SELECT r."environment", r."baseCnpj", r."evidenceKind", f."pa", f."natureza", f."modelo", f."origem", f."chave", f."metrica"
    FROM "ReconciliationFinding" f JOIN "ReconciliationRun" r ON r."id" = f."runId"
    WHERE f."runId" = ${id}::uuid AND f."status" = ANY(${EXCECOES}::text[])
    ORDER BY f."ordinal" LIMIT ${MAX_RESSALVAS + 1}::int`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TRATATIVA_LOCK}::int4, t."hash")
    FROM (SELECT DISTINCT hashtext("chave") AS "hash" FROM unnest(${identidades.map(chaveDoDocumento)}::text[]) AS i("chave")
      ORDER BY "hash") t`;
}

const congelar = (itens: Ressalva[]) =>
  JSON.stringify(itens.map(({ findingId, casoId, revisao }) => ({ findingId, casoId, revisao })));

const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
  async (request: R, reply: FastifyReply) => {
    try {
      return await work(request, reply);
    } catch (error) {
      if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
      throw error;
    }
  };

/** Query sem chave desconhecida (o removeAdditional do ajv a descartaria em silêncio). */
async function strictScope(request: FastifyRequest, reply: FastifyReply) {
  const keys = Object.keys(request.query as Record<string, unknown>);
  if (!keys.every((key) => Object.hasOwn(scopeQuery.properties, key))) return sendError(request, reply, 400, "INVALID");
}

export function registerFechamentoRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const path = "/internal/v1/reconciliation-runs/:id/fechamento";

  server.get<{ Params: { id: string }; Querystring: Scope }>(path, {
    errorHandler: jobErrorHandler,
    preValidation: strictScope,
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request) => estadoDe(prisma, request.params.id, request.query)));

  server.post<{ Params: { id: string }; Body: FechamentoBody }>(path, {
    bodyLimit: BODY_LIMIT,
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(fechamentoBody),
    schema: { params: idParams, body: fechamentoBody },
  }, guarded(async (request, reply) => {
    const { body, params: { id } } = request;
    const correlationId = correlationOf(request);
    const fechado = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FECHAMENTO_LOCK}::int4, hashtext(${id}))`;
      const resumo = await resumoDe(tx, id, body);
      if (resumo.fechamento !== null) throw new JobRejection(409, "EXECUCAO_JA_FECHADA");
      await travarDocumentos(tx, id);
      const excecoes = await excecoesDe(tx, id, null);
      const ressalvas = congelar(body.ressalvas);
      if (resumo.resultHash !== body.resultHash || congelar(excecoes) !== ressalvas
        || !excecoes.every((excecao) => excecao.aceite !== null)) throw new JobRejection(409, "FECHAMENTO_CONFLITANTE");
      // clock_timestamp(): hora depois da espera pelas travas, então posterior a cada aceite congelado.
      await tx.$executeRaw`
        INSERT INTO "FechamentoExecucao" ("id", "runId", "comprovada", "resultHash", "situacao", "ressalvas", "motivo", "autorId",
          "autorNome", "fechadoEm", "correlationId")
        VALUES (gen_random_uuid(), ${id}::uuid, true, ${body.resultHash}, ${body.situacao}, ${ressalvas}::jsonb, ${body.motivo},
          ${body.autorId}::uuid, ${body.autorNome}, clock_timestamp(), ${correlationId})`;
      return estadoDe(tx, id, body);
    });
    return reply.code(201).send(fechado);
  }));
}
