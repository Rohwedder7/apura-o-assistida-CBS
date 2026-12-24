import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "./generated/client.js";
import { strictJobBody } from "./jobs.js";

/**
 * SPEC 03C F2 (ADR 021 D3) · código SAP de 4 caracteres por raiz do CNPJ, válido para a matriz e as filiais.
 *
 * As unicidades do banco decidem: um código por raiz e uma raiz por código. O lock só serializa as escritas (operação
 * rara) para que a mesma raiz em paralelo seja idempotente e trocas cruzadas não virem deadlock; com ele, toda
 * violação de unicidade significa "código de outra raiz" (409, sem dizer qual).
 */
export const SAP_CODE_LOCK = 727012;

const uuid = { type: "string", format: "uuid" } as const;
const params = {
  type: "object", required: ["companyId"], additionalProperties: false, properties: { companyId: uuid },
} as const;
const body = {
  type: "object", required: ["code"], additionalProperties: false,
  properties: { code: { type: "string", pattern: "^[0-9A-Z]{4}$" } },
} as const;

/** Raiz -> código, para a listagem de empresas. */
export async function sapCodesByRoot(prisma: Pick<PrismaClient, "sapCompanyCode">): Promise<Map<string, string>> {
  const rows = await prisma.sapCompanyCode.findMany({ select: { baseCnpj: true, code: true } });
  return new Map(rows.map((row) => [row.baseCnpj, row.code]));
}

export function registerSapCompanyCodeRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  server.put<{ Params: { companyId: string }; Body: { code: string } }>(
    "/internal/v1/companies/:companyId/sap-code",
    { preValidation: strictJobBody(body), schema: { params, body } },
    async (request, reply) => {
      const { code } = request.body;
      try {
        const saved = await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAP_CODE_LOCK}::bigint)`;
          const company = await tx.company.findUnique({ where: { id: request.params.companyId }, select: { cnpj: true } });
          if (!company) return null;
          const baseCnpj = company.cnpj.slice(0, 8);
          const current = await tx.sapCompanyCode.findUnique({ where: { baseCnpj } });
          if (current?.code !== code) {
            await tx.sapCompanyCode.upsert({ where: { baseCnpj }, create: { baseCnpj, code }, update: { code } });
          }
          return { baseCnpj, sapCode: code };
        });
        return saved ?? reply.code(404).send({ code: "NOT_FOUND" });
      } catch (error) {
        if ((error as { code?: string } | null)?.code === "P2002") return reply.code(409).send({ code: "SAP_CODE_EXISTS" });
        throw error;
      }
    },
  );
}
