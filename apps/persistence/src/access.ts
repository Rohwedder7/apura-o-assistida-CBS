import type { FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { correlationOf } from "./jobs.js";

/**
 * SPEC 06A (ADR 020) · vínculos por raiz e trilha de acesso.
 *
 * - Vínculo (`UserCompanyAccess`): OPERACAO ou LEITURA por (usuário, raiz). Só existe para raiz com empresa cadastrada
 *   (a concessão recusa raiz sem empresa com 422 ROOT_WITHOUT_COMPANY). Concessão e revogação gravam `AccessAudit` na
 *   MESMA transação: vínculo sem trilha nunca fica gravado.
 * - Trilha (`AccessAudit`, append-only): códigos fechados, raiz de 8 caracteres e o modelo da rota; nunca chave,
 *   CNPJ completo ou filtro. `POST /access-audit` é o ponto de escrita da API (detalhe, histórico, exportação, negação).
 */
export const PAPEIS = ["OPERACAO", "LEITURA"] as const;
export const ACOES = ["DETALHE", "HISTORICO", "EXPORTACAO", "CONCESSAO", "REVOGACAO", "NEGACAO_ESCOPO"] as const;
const ROOT = "^[0-9A-Z]{8}$";
const uuid = { type: "string", format: "uuid" } as const;
const root = { type: "string", pattern: ROOT } as const;
const papel = { enum: PAPEIS } as const;
type Tx = Prisma.TransactionClient;

/** Vínculos no formato da sessão e da lista de usuários (ordem estável por raiz). */
export const accessSelect = { select: { baseCnpj: true, papel: true }, orderBy: { baseCnpj: "asc" } } as const;

export function withAcessos<T extends { companyAccess: { baseCnpj: string; papel: string }[] }>(user: T) {
  const { companyAccess, ...rest } = user;
  return { ...rest, acessos: companyAccess.map(({ baseCnpj, papel: role }) => ({ baseCnpj, papel: role })) };
}

export async function auditGrant(tx: Tx, input: {
  actorUserId: string; targetUserId: string; baseCnpj: string; acao: "CONCESSAO" | "REVOGACAO"; papel: string | null;
  correlationId: string;
}): Promise<void> {
  await tx.accessAudit.create({
    data: {
      userId: input.actorUserId, acao: input.acao, baseCnpj: input.baseCnpj, recurso: "/api/v1/acessos/{userId}/{baseCnpj}",
      resultado: "SUCESSO", correlationId: input.correlationId, alvoUserId: input.targetUserId, papel: input.papel,
    },
  });
}

/** Empresa nova + vínculo OPERACAO de quem criou (sem rebaixar vínculo existente) + trilha, numa transação. */
export async function grantOnCreate(tx: Tx, userId: string, cnpj: string, correlationId: string): Promise<void> {
  const baseCnpj = cnpj.slice(0, 8);
  const existing = await tx.userCompanyAccess.findUnique({ where: { userId_baseCnpj: { userId, baseCnpj } } });
  if (existing) return;
  await tx.userCompanyAccess.create({ data: { userId, baseCnpj, papel: "OPERACAO", grantedByUserId: userId } });
  await auditGrant(tx, {
    actorUserId: userId, targetUserId: userId, baseCnpj, acao: "CONCESSAO", papel: "OPERACAO", correlationId,
  });
}

export function registerAccessRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1";

  server.get(`${base}/access`, async () => {
    const [companies, grants] = await Promise.all([
      prisma.company.findMany({ select: { cnpj: true, legalName: true }, orderBy: [{ cnpj: "asc" }] }),
      prisma.userCompanyAccess.findMany({
        select: { userId: true, baseCnpj: true, papel: true, grantedAt: true },
        orderBy: [{ baseCnpj: "asc" }, { userId: "asc" }],
      }),
    ]);
    const roots = new Map<string, string[]>();
    for (const company of companies) {
      const key = company.cnpj.slice(0, 8);
      roots.set(key, [...(roots.get(key) ?? []), company.legalName]);
    }
    return {
      empresas: [...roots].map(([baseCnpj, razoes]) => ({ baseCnpj, razoes: [...razoes].sort() })),
      vinculos: grants,
    };
  });

  const params = {
    type: "object", required: ["userId", "baseCnpj"], additionalProperties: false,
    properties: { userId: uuid, baseCnpj: root },
  } as const;
  const actorQuery = {
    type: "object", required: ["actorUserId"], additionalProperties: false, properties: { actorUserId: uuid },
  } as const;

  server.put<{ Params: { userId: string; baseCnpj: string }; Body: { papel: string; actorUserId: string } }>(
    `${base}/access/:userId/:baseCnpj`,
    {
      schema: {
        params,
        body: {
          type: "object", additionalProperties: false, required: ["papel", "actorUserId"],
          properties: { papel, actorUserId: uuid, correlationId: { type: "string", maxLength: 64 } },
        },
      },
    },
    async (request, reply) => {
      const { userId, baseCnpj } = request.params;
      const { papel: role, actorUserId } = request.body;
      const correlationId = correlationOf(request);
      const outcome = await prisma.$transaction(async (tx) => {
        if (!(await tx.user.findUnique({ where: { id: userId }, select: { id: true } }))) return "USER_NOT_FOUND";
        const company = await tx.company.findFirst({ where: { cnpj: { startsWith: baseCnpj } }, select: { id: true } });
        if (!company) return "ROOT_WITHOUT_COMPANY";
        const current = await tx.userCompanyAccess.findUnique({ where: { userId_baseCnpj: { userId, baseCnpj } } });
        if (current?.papel === role) return current;
        const saved = await tx.userCompanyAccess.upsert({
          where: { userId_baseCnpj: { userId, baseCnpj } },
          create: { userId, baseCnpj, papel: role, grantedByUserId: actorUserId },
          update: { papel: role, grantedByUserId: actorUserId, grantedAt: new Date() },
        });
        await auditGrant(tx, { actorUserId, targetUserId: userId, baseCnpj, acao: "CONCESSAO", papel: role, correlationId });
        return saved;
      });
      if (outcome === "USER_NOT_FOUND") return reply.code(404).send({ code: "NOT_FOUND" });
      if (outcome === "ROOT_WITHOUT_COMPANY") return reply.code(422).send({ code: "ROOT_WITHOUT_COMPANY" });
      return { userId: outcome.userId, baseCnpj: outcome.baseCnpj, papel: outcome.papel, grantedAt: outcome.grantedAt };
    },
  );

  server.delete<{ Params: { userId: string; baseCnpj: string }; Querystring: { actorUserId: string } }>(
    `${base}/access/:userId/:baseCnpj`, { schema: { params, querystring: actorQuery } },
    async (request, reply) => {
      const { userId, baseCnpj } = request.params;
      const correlationId = correlationOf(request);
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.userCompanyAccess.deleteMany({ where: { userId, baseCnpj } });
        if (count > 0) {
          await auditGrant(tx, {
            actorUserId: request.query.actorUserId, targetUserId: userId, baseCnpj, acao: "REVOGACAO", papel: null,
            correlationId,
          });
        }
      });
      return reply.code(204).send();
    },
  );

  server.post<{ Body: {
    userId: string; acao: string; environment?: string | null; baseCnpj: string; recurso?: string | null;
    formato?: string | null; resultado: string;
  } }>(
    `${base}/access-audit`,
    {
      schema: {
        body: {
          type: "object", additionalProperties: false, required: ["userId", "acao", "baseCnpj", "resultado"],
          properties: {
            userId: uuid,
            acao: { enum: ["DETALHE", "HISTORICO", "EXPORTACAO", "NEGACAO_ESCOPO"] },
            environment: { anyOf: [{ type: "null" }, { enum: ["demo", "homologacao", "producao"] }] },
            baseCnpj: root,
            recurso: { anyOf: [{ type: "null" }, { type: "string", pattern: "^/api/[A-Za-z0-9/_{}-]{1,155}$" }] },
            formato: { anyOf: [{ type: "null" }, { enum: ["csv", "xlsx"] }] },
            resultado: { enum: ["SUCESSO", "NEGADO"] },
            correlationId: { type: "string", maxLength: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const saved = await prisma.accessAudit.create({
        data: {
          userId: body.userId, acao: body.acao, environment: body.environment ?? null, baseCnpj: body.baseCnpj,
          recurso: body.recurso ?? null, formato: body.formato ?? null, resultado: body.resultado,
          correlationId: correlationOf(request),
        },
        select: { id: true },
      });
      return reply.code(201).send(saved);
    },
  );
}
