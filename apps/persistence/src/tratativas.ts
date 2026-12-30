import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma, PrismaClient } from "./generated/client.js";
import { correlationOf, JobRejection, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";

/**
 * Tratativa de um resultado da conciliação (SPEC 04D, ADR 022): análise, proposta, aceite e reabertura, com motivo e
 * referência de evidência, em histórico imutável.
 *
 * - O caso é o documento, não o resultado: a identidade sai do ReconciliationFinding gravado e do run dele, dentro do
 *   escopo (nunca do chamador). Outra execução do mesmo documento cai no mesmo caso; evidenceKind separa sintético de
 *   gravado. Inexistente e outro escopo recebem o mesmo 404 NOT_FOUND.
 * - Cada registro traz a revisão que a pessoa viu. Sob o lock 727013 (identidade), revisão diferente da última gravada é
 *   409 REVISAO_CONFLITANTE e nada muda. O gatilho da sequência e a UNIQUE (casoId, revisao) repetem a regra no banco.
 * - A API Python decide o acesso, o autor (sessão), o id do caso e se a transição vale. O gatilho da 202612290002 repete a
 *   tabela e a regra de que quem propôs não aceita; se ele recusar, a API deixou passar: 500, nada gravado.
 * - autorId só vai à API, que o troca por `proprio` antes de responder. Nada aqui altera run ou resultado.
 * - Motivo e evidência nunca vão a log nem a resposta de erro.
 */
export const TRATATIVA_LOCK = 727013;
const MAX_EVENTOS = 200;

const environment = { type: "string", enum: ["demo"] } as const;
const baseCnpj = { type: "string", pattern: "^[0-9A-Z]{8}$" } as const;
const uuid = { type: "string", format: "uuid" } as const;
const TEXTO = { minLength: 1, maxLength: 500, pattern: "\\S" } as const;

const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const scopeQuery = {
  type: "object", additionalProperties: false, required: ["environment", "baseCnpj"], properties: { environment, baseCnpj },
} as const;
const eventoBody = {
  type: "object", additionalProperties: false,
  required: ["environment", "baseCnpj", "casoId", "resultadoId", "revisaoEsperada", "tipo", "situacao", "motivo", "evidencia",
    "autorId", "autorNome"],
  properties: {
    environment, baseCnpj, casoId: uuid, resultadoId: uuid,
    revisaoEsperada: { type: "integer", minimum: 0, maximum: MAX_EVENTOS },
    tipo: { type: "string", enum: ["ANALISE", "PROPOSTA", "ACEITE", "REABERTURA"] },
    situacao: { type: "string", enum: ["EM_ANALISE", "AGUARDANDO", "PROPOSTA", "ACEITA"] },
    motivo: { type: "string", ...TEXTO },
    evidencia: { type: ["string", "null"], ...TEXTO },
    autorId: uuid,
    autorNome: { type: "string", minLength: 1, maxLength: 120 },
  },
} as const;

interface Scope { environment: string; baseCnpj: string }
interface EventoIn extends Scope {
  casoId: string; resultadoId: string; revisaoEsperada: number; tipo: string; situacao: string; motivo: string;
  evidencia: string | null; autorId: string; autorNome: string;
}
export interface Identidade extends Scope {
  evidenceKind: string; pa: string; natureza: string; modelo: string; origem: string; chave: string; metrica: string;
}
interface EventoRow {
  revisao: number; tipo: string; situacao: string; motivo: string; evidencia: string | null; autorId: string;
  autorNome: string; ocorridoEm: string;
  resultadoId: string; runId: string; rfb: string | null; sap: string | null; delta: string | null;
}
type Tx = Prisma.TransactionClient;

/** Chave do lock 727013: a identidade, sempre nesta ordem. O fechamento (04D-3) trava os mesmos documentos por ela. */
export const chaveDoDocumento = (
  { environment, baseCnpj, evidenceKind, pa, natureza, modelo, origem, chave, metrica }: Identidade,
): string => JSON.stringify({ environment, baseCnpj, evidenceKind, pa, natureza, modelo, origem, chave, metrica });

async function identidadeDe(tx: Tx, resultadoId: string, scope: Scope): Promise<Identidade> {
  const rows = await tx.$queryRaw<Identidade[]>`
    SELECT r."environment", r."baseCnpj", r."evidenceKind", f."pa", f."natureza", f."modelo", f."origem", f."chave", f."metrica"
    FROM "ReconciliationFinding" f JOIN "ReconciliationRun" r ON r."id" = f."runId"
    WHERE f."id" = ${resultadoId}::uuid AND r."environment" = ${scope.environment} AND r."baseCnpj" = ${scope.baseCnpj}`;
  if (rows.length === 0) throw new JobRejection(404, "NOT_FOUND");
  return rows[0];
}

/** Caso do documento e o histórico em ordem, com os valores do resultado que cada registro citou (texto decimal). */
async function tratativaDe(tx: Tx, identidade: Identidade) {
  const caso = await tx.tratativaCaso.findUnique({ where: { identidade }, select: { id: true } });
  const eventos = caso === null ? [] : await tx.$queryRaw<EventoRow[]>`
    SELECT e."revisao", e."tipo", e."situacao", e."motivo", e."evidencia", e."autorId"::text AS "autorId", e."autorNome",
      to_char(e."ocorridoEm" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "ocorridoEm",
      f."id"::text AS "resultadoId", f."runId"::text AS "runId", f."rfb"::text AS "rfb", f."sap"::text AS "sap",
      f."delta"::text AS "delta"
    FROM "TratativaEvento" e JOIN "ReconciliationFinding" f ON f."id" = e."findingId"
    WHERE e."casoId" = ${caso.id}::uuid ORDER BY e."revisao"`;
  return { identidade, casoId: caso?.id ?? null, eventos };
}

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

export function registerTratativaRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.get<{ Params: { id: string }; Querystring: Scope }>("/internal/v1/reconciliation-findings/:id/tratativa", {
    errorHandler: jobErrorHandler,
    preValidation: strictScope,
    schema: { params: idParams, querystring: scopeQuery },
  }, guarded(async (request) => tratativaDe(prisma, await identidadeDe(prisma, request.params.id, request.query))));

  server.post<{ Body: EventoIn }>("/internal/v1/tratativa-eventos", {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(eventoBody),
    schema: { body: eventoBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    const correlationId = correlationOf(request);
    const tratativa = await prisma.$transaction(async (tx) => {
      const identidade = await identidadeDe(tx, body.resultadoId, body);
      // A chave do lock é a identidade, não o casoId recebido: dois ids para o mesmo documento ainda se excluem.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TRATATIVA_LOCK}::int4, hashtext(${chaveDoDocumento(identidade)}))`;
      const atual = await tratativaDe(tx, identidade);
      if (atual.eventos.length !== body.revisaoEsperada) throw new JobRejection(409, "REVISAO_CONFLITANTE");
      if (atual.eventos.length >= MAX_EVENTOS) throw new JobRejection(422, "LIMITE_EVENTOS");
      const casoId = atual.casoId ?? body.casoId;
      if (atual.casoId === null) await tx.tratativaCaso.create({ data: { id: casoId, ...identidade } });
      // clock_timestamp(): hora depois da espera pelo lock, então o histórico fica em ordem de revisão e de hora.
      await tx.$executeRaw`
        INSERT INTO "TratativaEvento" ("id", "casoId", "revisao", "findingId", "tipo", "situacao", "motivo", "evidencia",
          "autorId", "autorNome", "ocorridoEm", "correlationId")
        VALUES (gen_random_uuid(), ${casoId}::uuid, ${body.revisaoEsperada + 1}::int, ${body.resultadoId}::uuid, ${body.tipo},
          ${body.situacao}, ${body.motivo}, ${body.evidencia}, ${body.autorId}::uuid, ${body.autorNome}, clock_timestamp(),
          ${correlationId})`;
      return tratativaDe(tx, identidade);
    });
    return reply.code(201).send(tratativa);
  }));
}
