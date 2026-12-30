import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "./generated/client.js";
import { accessSelect, grantOnCreate, registerAccessRoutes, withAcessos } from "./access.js";
import { registerBatchRoutes } from "./batches.js";
import { registerCoverageRoutes } from "./coverage.js";
import { registerFechamentoRoutes } from "./fechamentos.js";
import { registerHistoricoJobRoutes } from "./historicoJobs.js";
import { correlationOf, registerJobRoutes } from "./jobs.js";
import { registerReconciliationRoutes } from "./reconciliation.js";
import { registerRfbAggregateRoutes } from "./rfbAggregate.js";
import { registerRfbConfigRoutes } from "./rfbConfig.js";
import { registerRfbCredentialRoutes } from "./rfbCredentials.js";
import { registerRfbDarfLineRoutes } from "./rfbDarfLines.js";
import { registerRfbEventRoutes } from "./rfbEventReads.js";
import { registerRfbFeedStatusRoutes } from "./rfbFeedStatus.js";
import { registerRfbHistoryVersionRoutes } from "./rfbHistoryVersions.js";
import { registerRfbMonitoringRoutes } from "./rfbMonitoring.js";
import { registerRfbReadRoutes } from "./rfbReads.js";
import { registerRfbSnapshotRoutes } from "./rfbSnapshot.js";
import { registerRfbSupplierLinkRoutes } from "./rfbSupplierLinks.js";
import { registerRfbTokenRoutes } from "./rfbToken.js";
import { registerSapCompanyCodeRoutes, sapCodesByRoot } from "./sapCompanyCodes.js";
import { registerSapDraftRoutes } from "./sapDrafts.js";
import { registerSapLotRoutes } from "./sapLots.js";
import { DEFAULT_QUOTA, type QuotaOptions, registerSyncRoutes } from "./syncs.js";
import { registerTratativaRoutes } from "./tratativas.js";

const uuid = { type: "string", format: "uuid" } as const;
const BOOTSTRAP_LOCK = 727001;

const publicUser = { id: true, email: true, name: true, role: true, active: true, createdAt: true } as const;
const publicKey = { id: true, label: true, environment: true, lastFour: true, createdAt: true } as const;

function uniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

export function registerRoutes(
  server: FastifyInstance, prisma: PrismaClient, secretKey: Buffer, quota: QuotaOptions = DEFAULT_QUOTA,
): void {
  const base = "/internal/v1";

  server.get(`${base}/users/count`, async () => ({ count: await prisma.user.count() }));

  // SPEC 06A: usuários, sessão e login trazem os vínculos (`acessos`) lidos a cada chamada, sem cache.
  server.get(`${base}/users`, async () => ({
    users: (await prisma.user.findMany({
      select: { ...publicUser, companyAccess: accessSelect }, orderBy: { createdAt: "asc" },
    })).map(withAcessos),
  }));

  server.get<{ Params: { email: string } }>(`${base}/users/by-email/:email`, {
    schema: { params: { type: "object", required: ["email"], properties: { email: { type: "string", maxLength: 254 } } } },
  }, async (request, reply) => {
    const user = await prisma.user.findUnique({
      where: { email: request.params.email }, include: { companyAccess: accessSelect },
    });
    return user ? withAcessos(user) : reply.code(404).send({ code: "NOT_FOUND" });
  });

  server.post<{ Body: { email: string; name: string; passwordHash: string; role: "ADMIN" | "OPERADOR"; bootstrapOnly?: boolean } }>(
    `${base}/users`,
    {
      schema: {
        body: {
          type: "object", additionalProperties: false,
          required: ["email", "name", "passwordHash", "role"],
          properties: {
            email: { type: "string", minLength: 3, maxLength: 254 },
            name: { type: "string", minLength: 1, maxLength: 120 },
            passwordHash: { type: "string", minLength: 20, maxLength: 255 },
            role: { enum: ["ADMIN", "OPERADOR"] },
            bootstrapOnly: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const { bootstrapOnly, ...data } = request.body;
      try {
        const user = await prisma.$transaction(async (tx) => {
          if (bootstrapOnly) {
            // Serializa criações concorrentes do primeiro administrador.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK})`;
            if ((await tx.user.count()) > 0) return null;
          }
          return tx.user.create({ data, select: publicUser });
        });
        return user ? reply.code(201).send({ ...user, acessos: [] }) : reply.code(409).send({ code: "BOOTSTRAP_CLOSED" });
      } catch (error) {
        if (uniqueViolation(error)) return reply.code(409).send({ code: "EMAIL_EXISTS" });
        throw error;
      }
    },
  );

  server.post<{ Body: { userId: string; tokenHash: string; expiresAt: string } }>(
    `${base}/sessions`,
    {
      schema: {
        body: {
          type: "object", additionalProperties: false, required: ["userId", "tokenHash", "expiresAt"],
          properties: {
            userId: uuid,
            tokenHash: { type: "string", pattern: "^[0-9a-f]{64}$" },
            expiresAt: { type: "string", format: "date-time" },
          },
        },
      },
    },
    async (request, reply) => {
      const session = await prisma.session.create({
        data: { ...request.body, expiresAt: new Date(request.body.expiresAt) }, select: { id: true },
      });
      return reply.code(201).send(session);
    },
  );

  server.get<{ Params: { tokenHash: string } }>(
    `${base}/sessions/:tokenHash`,
    { schema: { params: { type: "object", required: ["tokenHash"], properties: { tokenHash: { type: "string", pattern: "^[0-9a-f]{64}$" } } } } },
    async (request, reply) => {
      const session = await prisma.session.findUnique({
        where: { tokenHash: request.params.tokenHash },
        select: { expiresAt: true, user: { select: { ...publicUser, companyAccess: accessSelect } } },
      });
      if (!session || session.expiresAt <= new Date() || !session.user.active) {
        return reply.code(404).send({ code: "NOT_FOUND" });
      }
      return { user: withAcessos(session.user), expiresAt: session.expiresAt };
    },
  );

  server.delete<{ Params: { tokenHash: string } }>(
    `${base}/sessions/:tokenHash`,
    { schema: { params: { type: "object", required: ["tokenHash"], properties: { tokenHash: { type: "string", pattern: "^[0-9a-f]{64}$" } } } } },
    async (request, reply) => {
      await prisma.session.deleteMany({ where: { tokenHash: request.params.tokenHash } });
      return reply.code(204).send();
    },
  );

  server.get(`${base}/companies`, async () => {
    const [companies, sapCodes] = await Promise.all([
      prisma.company.findMany({
        orderBy: { legalName: "asc" },
        select: { id: true, cnpj: true, legalName: true, createdAt: true, _count: { select: { apiKeys: { where: { revokedAt: null } } } } },
      }),
      sapCodesByRoot(prisma),
    ]);
    return {
      companies: companies.map(({ _count, ...company }) => ({
        ...company, activeKeys: _count.apiKeys, sapCode: sapCodes.get(company.cnpj.slice(0, 8)) ?? null,
      })),
    };
  });

  server.post<{ Body: { cnpj: string; legalName: string; grantToUserId?: string } }>(
    `${base}/companies`,
    {
      schema: {
        body: {
          type: "object", additionalProperties: false, required: ["cnpj", "legalName"],
          properties: {
            cnpj: { type: "string", pattern: "^[0-9A-Z]{12}[0-9]{2}$" },
            legalName: { type: "string", minLength: 1, maxLength: 160 },
            // SPEC 06A (ADR 020 D8): quem cria recebe OPERACAO na raiz na MESMA transação (com trilha).
            grantToUserId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      const { grantToUserId, ...data } = request.body;
      const correlationId = correlationOf(request);
      try {
        const company = await prisma.$transaction(async (tx) => {
          const created = await tx.company.create({ data, select: { id: true, cnpj: true, legalName: true, createdAt: true } });
          if (grantToUserId) await grantOnCreate(tx, grantToUserId, created.cnpj, correlationId);
          // SPEC 03C F2: filial nova de raiz com código SAP já nasce com ele.
          const sap = await tx.sapCompanyCode.findUnique({ where: { baseCnpj: created.cnpj.slice(0, 8) }, select: { code: true } });
          return { ...created, sapCode: sap?.code ?? null };
        });
        return reply.code(201).send({ ...company, activeKeys: 0 });
      } catch (error) {
        if (uniqueViolation(error)) return reply.code(409).send({ code: "CNPJ_EXISTS" });
        throw error;
      }
    },
  );

  const companyParams = { type: "object", required: ["companyId"], properties: { companyId: uuid } } as const;

  server.get<{ Params: { companyId: string } }>(
    `${base}/companies/:companyId/api-keys`, { schema: { params: companyParams } },
    async (request, reply) => {
      const company = await prisma.company.findUnique({ where: { id: request.params.companyId }, select: { id: true } });
      if (!company) return reply.code(404).send({ code: "NOT_FOUND" });
      const keys = await prisma.companyApiKey.findMany({
        where: { companyId: company.id }, select: { ...publicKey, revokedAt: true }, orderBy: { createdAt: "desc" },
      });
      return { keys };
    },
  );

  // SPEC 06D: cadastro de chave nova saiu (a credencial da Receita vai para o cofre); listar e revogar continuam.

  server.delete<{ Params: { companyId: string; keyId: string } }>(
    `${base}/companies/:companyId/api-keys/:keyId`,
    { schema: { params: { type: "object", required: ["companyId", "keyId"], properties: { companyId: uuid, keyId: uuid } } } },
    async (request, reply) => {
      const { count } = await prisma.companyApiKey.updateMany({
        where: { id: request.params.keyId, companyId: request.params.companyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return count ? reply.code(204).send() : reply.code(404).send({ code: "NOT_FOUND" });
    },
  );

  registerAccessRoutes(server, prisma);
  registerSapCompanyCodeRoutes(server, prisma);
  registerBatchRoutes(server, prisma);
  registerCoverageRoutes(server, prisma);
  registerJobRoutes(server, prisma);
  registerSyncRoutes(server, prisma, quota);
  registerRfbReadRoutes(server, prisma);
  registerRfbSnapshotRoutes(server, prisma);
  registerHistoricoJobRoutes(server, prisma);
  registerRfbAggregateRoutes(server, prisma);
  registerRfbSupplierLinkRoutes(server, prisma);
  registerRfbDarfLineRoutes(server, prisma);
  registerRfbHistoryVersionRoutes(server, prisma);
  registerRfbFeedStatusRoutes(server, prisma);
  registerRfbTokenRoutes(server, prisma);
  registerRfbCredentialRoutes(server, prisma);
  registerRfbConfigRoutes(server, prisma);
  registerRfbEventRoutes(server, prisma);
  registerRfbMonitoringRoutes(server, prisma, quota);
  registerSapDraftRoutes(server, prisma);
  registerSapLotRoutes(server, prisma);
  registerReconciliationRoutes(server, prisma);
  registerTratativaRoutes(server, prisma);
  registerFechamentoRoutes(server, prisma);
}
