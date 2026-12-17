import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "./generated/client.js";
import { JobRejection, correlationOf, jobErrorHandler, sendError, strictJobBody } from "./jobs.js";
import { recordEvent } from "./rfbEvents.js";

/**
 * SPEC 06F-1 (ADR 018) · configuração da Receita em versões imutáveis ("RfbConfigVersion", append-only).
 *
 * O banco guarda só CAMINHOS; a origem https://api.receitafederal.gov.br é constante no código Python. Os padrões
 * abaixo são os mesmos de apps/api/cbs/rfb_config.py e dos CHECKs da migration 202612150001: a persistência valida na
 * escrita e de novo na leitura (linha adulterada = 500 CONFIG_INVALID, nunca o valor).
 *
 * Lock advisory CONFIG_LOCK: exclusivo na troca de versão, compartilhado na criação de job/solicitação que informa
 * configVersion (assertCurrentConfig), para que a versão conferida continue vigente até o commit.
 *
 * SPEC 06F-2: toda escrita (ambiente, caminhos, autorizar/revogar host) passa por `appendVersion`: sob o lock
 * exclusivo, a partir da vigente, com ator ADMIN ativo e a linha nova validada antes do INSERT (o CHECK repete).
 * Sem mudança real = 200 com a vigente, sem versão nova. Autorizar host acorda, na MESMA transação, os jobs daquele
 * ambiente que esperam aquele host (RFB_HOST_DOWNLOAD_NAO_CONFIRMADO). Host autorizável = já observado numa resposta
 * daquele ambiente (DISTINCT "SyncRequest"."downloadHost") e válido por `validHost`.
 */
export const CONFIG_LOCK = 727011;
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const MAX_VERSION = 2_147_483_647;
const ENVIRONMENTS = ["homologacao", "producao"] as const;
type RealEnvironment = typeof ENVIRONMENTS[number];

const API_PATH: Record<RealEnvironment, RegExp> = {
  homologacao: /^\/prr-apuracao-cbs\/v[1-9][0-9]?$/,
  producao: /^\/apuracao-cbs\/v[1-9][0-9]?$/,
};
const TOKEN_PATH = /^(\/[a-z0-9-]{1,32}){0,3}\/token$/;
const DOWNLOAD_HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const BLOCKED_SUFFIX = /\.(invalid|local|internal|localhost)$/;
const RFB_API_HOST = "api.receitafederal.gov.br";
const MAX_HOSTS = 16;
const CHANGES = new Set(["SEED", "AMBIENTE", "ENDERECOS", "HOST_AUTORIZADO", "HOST_REVOGADO"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const configVersion = { type: "integer", minimum: 1, maximum: MAX_VERSION } as const;
const versionParams = { type: "object", required: ["version"], properties: { version: configVersion } } as const;
const environmentBody = {
  type: "object", additionalProperties: false, required: ["expectedVersion", "environment", "actorUserId"],
  properties: {
    expectedVersion: configVersion,
    environment: { type: "string", enum: ENVIRONMENTS },
    actorUserId: { type: "string", format: "uuid" },
  },
} as const;

interface EnvironmentIn { expectedVersion: number; environment: RealEnvironment; actorUserId: string }
interface PathsIn extends EnvironmentIn { apiPath: string; tokenPath: string }
interface HostIn extends EnvironmentIn { host: string }

// Strings com teto generoso: o conteúdo é conferido pelas regex abaixo e recusado com 422 (nunca ecoado).
const writeBase = {
  expectedVersion: configVersion,
  environment: { type: "string", enum: ENVIRONMENTS },
  actorUserId: { type: "string", format: "uuid" },
} as const;
const pathsBody = {
  type: "object", additionalProperties: false,
  required: ["expectedVersion", "environment", "actorUserId", "apiPath", "tokenPath"],
  properties: {
    ...writeBase, apiPath: { type: "string", maxLength: 512 }, tokenPath: { type: "string", maxLength: 512 },
  },
} as const;
const hostBody = {
  type: "object", additionalProperties: false, required: ["expectedVersion", "environment", "actorUserId", "host"],
  properties: { ...writeBase, host: { type: "string", maxLength: 512 } },
} as const;
const environmentQuery = {
  type: "object", required: ["environment"], properties: { environment: { type: "string", enum: ENVIRONMENTS } },
} as const;
const historyQuery = {
  type: "object", properties: { before: configVersion, limit: { type: "integer", minimum: 1, maximum: 50 } },
} as const;
const HOST_WAIT_CODE = "RFB_HOST_DOWNLOAD_NAO_CONFIRMADO";
const OBSERVED_LIMIT = 200;

type HostsKey = "homologacaoDownloadHosts" | "producaoDownloadHosts";
/** Campos que uma escrita pode mudar; o resto vem da vigente. */
type Patch = Partial<Pick<ConfigRow, "activeEnvironment" | "homologacaoApiPath" | "homologacaoTokenPath"
  | "producaoApiPath" | "producaoTokenPath" | HostsKey>> & {
  change: "AMBIENTE" | "ENDERECOS" | "HOST_AUTORIZADO" | "HOST_REVOGADO";
  actorUserId: string; subjectEnvironment: RealEnvironment; subjectHost: string | null;
};

export interface ConfigRow {
  version: number; activeEnvironment: string; homologacaoApiPath: string; homologacaoTokenPath: string;
  producaoApiPath: string; producaoTokenPath: string; homologacaoDownloadHosts: string[];
  producaoDownloadHosts: string[]; change: string; actorUserId: string | null; subjectEnvironment: string | null;
  subjectHost: string | null; createdAt: Date;
}

// Lista fixa de colunas = exatamente rfb_config.FIELDS (o parser Python recusa campo extra). Texto constante.
const COLUMNS = Prisma.raw(`"version", "activeEnvironment", "homologacaoApiPath", "homologacaoTokenPath",
  "producaoApiPath", "producaoTokenPath", "homologacaoDownloadHosts", "producaoDownloadHosts", "change",
  "actorUserId"::text AS "actorUserId", "subjectEnvironment", "subjectHost", "createdAt"`);

type Db = Prisma.TransactionClient | PrismaClient;

export function validHost(value: unknown): boolean {
  return typeof value === "string" && value.length <= 253 && DOWNLOAD_HOST.test(value) && !BLOCKED_SUFFIX.test(value)
    && !/^[0-9.]+$/.test(value) && value !== RFB_API_HOST;
}

function validHosts(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_HOSTS && value.every(validHost)
    && new Set(value).size === value.length;
}

const isEnvironment = (value: unknown): value is RealEnvironment =>
  typeof value === "string" && (ENVIRONMENTS as readonly string[]).includes(value);

/** Mesma validação do parser Python (rfb_config.parse_config) e dos CHECKs; qualquer desvio = false. */
export function validConfigRow(row: ConfigRow): boolean {
  return Number.isInteger(row.version) && row.version >= 1 && row.version <= MAX_VERSION
    && isEnvironment(row.activeEnvironment)
    && typeof row.homologacaoApiPath === "string" && API_PATH.homologacao.test(row.homologacaoApiPath)
    && typeof row.producaoApiPath === "string" && API_PATH.producao.test(row.producaoApiPath)
    && typeof row.homologacaoTokenPath === "string" && TOKEN_PATH.test(row.homologacaoTokenPath)
    && typeof row.producaoTokenPath === "string" && TOKEN_PATH.test(row.producaoTokenPath)
    && validHosts(row.homologacaoDownloadHosts) && validHosts(row.producaoDownloadHosts)
    && CHANGES.has(row.change)
    && (row.actorUserId === null ? row.change === "SEED" : UUID.test(row.actorUserId) && row.change !== "SEED")
    && (row.subjectEnvironment === null || isEnvironment(row.subjectEnvironment))
    && (row.subjectHost === null || validHost(row.subjectHost))
    && row.createdAt instanceof Date && !Number.isNaN(row.createdAt.getTime());
}

export function validApiPath(environment: RealEnvironment, value: unknown): boolean {
  return typeof value === "string" && API_PATH[environment].test(value);
}

export function validTokenPath(value: unknown): boolean {
  return typeof value === "string" && TOKEN_PATH.test(value);
}

/** Versão vigente (maior versão). null só se a tabela estiver vazia (migration incompleta). */
export async function currentConfig(db: Db): Promise<ConfigRow | null> {
  const rows = await db.$queryRaw<ConfigRow[]>`
    SELECT ${COLUMNS} FROM "RfbConfigVersion" ORDER BY "version" DESC LIMIT 1`;
  return rows[0] ?? null;
}

/**
 * Dentro da transação que cria o job/solicitação, DEPOIS da repetição idempotente: a versão informada precisa ser a
 * vigente e o ambiente do job o ativo; senão 409 CONFIG_DESATUALIZADA. O lock compartilhado impede uma troca de
 * versão entre a conferência e o commit.
 */
export async function assertCurrentConfig(tx: Prisma.TransactionClient, version: number, environment: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${CONFIG_LOCK}::bigint)`;
  const current = await currentConfig(tx);
  if (!current || current.version !== version || current.activeEnvironment !== environment) {
    throw new JobRejection(409, "CONFIG_DESATUALIZADA");
  }
}

/**
 * PONTO ÚNICO de escrita (SPEC 06F-2). Chamado sob o lock exclusivo CONFIG_LOCK com a vigente já conferida: exige ator
 * ADMIN ativo, monta o snapshot completo (vigente + patch), valida como na leitura e insere a versão seguinte.
 */
export async function appendVersion(
  tx: Prisma.TransactionClient, current: ConfigRow, patch: Patch, correlationId: string,
): Promise<ConfigRow> {
  const actor = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id" FROM "User" WHERE "id" = ${patch.actorUserId}::uuid AND "active" AND "role" = 'ADMIN'`;
  if (actor.length === 0) throw new JobRejection(409, "ACTOR_INVALID");
  const next: ConfigRow = { ...current, ...patch, version: current.version + 1, createdAt: new Date() };
  if (!validConfigRow(next)) throw new JobRejection(500, "CONFIG_INVALID");
  const inserted = await tx.$queryRaw<ConfigRow[]>`
    INSERT INTO "RfbConfigVersion" ("version", "activeEnvironment", "homologacaoApiPath", "homologacaoTokenPath",
      "producaoApiPath", "producaoTokenPath", "homologacaoDownloadHosts", "producaoDownloadHosts", "change",
      "actorUserId", "subjectEnvironment", "subjectHost", "createdAt")
    VALUES (${next.version}::int, ${next.activeEnvironment}, ${next.homologacaoApiPath}, ${next.homologacaoTokenPath},
      ${next.producaoApiPath}, ${next.producaoTokenPath}, ${next.homologacaoDownloadHosts}::text[],
      ${next.producaoDownloadHosts}::text[], ${next.change}, ${next.actorUserId}::uuid, ${next.subjectEnvironment},
      ${next.subjectHost}, now())
    RETURNING ${COLUMNS}`;
  const row = inserted[0];
  if (!row || !validConfigRow(row)) throw new JobRejection(500, "CONFIG_INVALID");
  // SPEC 06F-3: evento na mesma transação da versão nova (a versão continua sendo a trilha se o evento faltar).
  await recordEvent(tx, {
    tipo: "CONFIG_ALTERADA", origem: "api", codigo: patch.change, resultado: "SUCESSO", correlationId,
    ambiente: patch.subjectEnvironment, versaoConfig: row.version, atorId: patch.actorUserId,
  });
  return row;
}

const hostsKey = (environment: RealEnvironment): HostsKey => `${environment}DownloadHosts`;

export function registerRfbConfigRoutes(server: FastifyInstance, prisma: PrismaClient): void {
  const base = "/internal/v1/rfb-config";

  const guarded = <R extends FastifyRequest>(work: (request: R, reply: FastifyReply) => Promise<unknown>) =>
    async (request: R, reply: FastifyReply) => {
      try {
        return await work(request, reply);
      } catch (error) {
        if (error instanceof JobRejection) return sendError(request, reply, error.status, error.code);
        throw error;
      }
    };

  /** Linha fora do contrato nunca sai daqui (nem o valor): 500 CONFIG_INVALID; ausente = 404. */
  const checked = (row: ConfigRow | null | undefined): ConfigRow => {
    if (!row) throw new JobRejection(404, "NOT_FOUND");
    if (!validConfigRow(row)) throw new JobRejection(500, "CONFIG_INVALID");
    return row;
  };

  /**
   * Escrita: lock exclusivo, vigente conferida (expectedVersion), `plan` decide o patch (null = nada muda) e pode
   * recusar (422/409); `after` roda na MESMA transação depois do INSERT (wake). 201 versão nova; 200 sem mudança.
   */
  const mutate = async (
    correlationId: string,
    expectedVersion: number,
    plan: (current: ConfigRow, tx: Prisma.TransactionClient) => Promise<Patch | null> | Patch | null,
    after?: (tx: Prisma.TransactionClient, row: ConfigRow) => Promise<void>,
  ) => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONFIG_LOCK}::bigint)`;
    const current = checked(await currentConfig(tx));
    if (current.version !== expectedVersion) throw new JobRejection(409, "CONFIG_DESATUALIZADA");
    const patch = await plan(current, tx);
    if (patch === null) return { row: current, created: false };
    const row = await appendVersion(tx, current, patch, correlationId);
    if (after) await after(tx, row);
    return { row, created: true };
  }, TX_OPTIONS);

  const send = (reply: FastifyReply, outcome: { row: ConfigRow; created: boolean }) =>
    reply.code(outcome.created ? 201 : 200).send(outcome.row);

  server.get(`${base}/current`, { errorHandler: jobErrorHandler }, guarded(async (_request, reply) =>
    reply.send(checked(await currentConfig(prisma)))));

  server.get<{ Params: { version: number } }>(`${base}/versions/:version`, {
    errorHandler: jobErrorHandler,
    schema: { params: versionParams },
  }, guarded(async (request, reply) => {
    const rows = await prisma.$queryRaw<ConfigRow[]>`
      SELECT ${COLUMNS} FROM "RfbConfigVersion" WHERE "version" = ${request.params.version}::int`;
    return reply.send(checked(rows[0]));
  }));

  // Troca de ambiente: 201 com a versão nova; 200 se já é o ambiente ativo; 409 CONFIG_DESATUALIZADA se a versão
  // esperada não é a vigente (conferida sob o lock exclusivo); 409 ACTOR_INVALID se o ator não é ADMIN ativo.
  server.post<{ Body: EnvironmentIn }>(`${base}/environment`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(environmentBody),
    schema: { body: environmentBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    return send(reply, await mutate(correlationOf(request), body.expectedVersion, (current) => current.activeEnvironment === body.environment
      ? null
      : { activeEnvironment: body.environment, change: "AMBIENTE", actorUserId: body.actorUserId,
        subjectEnvironment: body.environment, subjectHost: null }));
  }));

  // SPEC 06F-2 · caminhos de API e token de um ambiente: 422 PATH_INVALID fora do padrão (antes do lock).
  server.post<{ Body: PathsIn }>(`${base}/paths`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(pathsBody),
    schema: { body: pathsBody },
  }, guarded(async (request, reply) => {
    const body = request.body;
    const env = body.environment;
    if (!validApiPath(env, body.apiPath) || !validTokenPath(body.tokenPath)) {
      throw new JobRejection(422, "PATH_INVALID");
    }
    return send(reply, await mutate(correlationOf(request), body.expectedVersion, (current) => {
      const apiKey = env === "homologacao" ? "homologacaoApiPath" : "producaoApiPath";
      const tokenKey = env === "homologacao" ? "homologacaoTokenPath" : "producaoTokenPath";
      if (current[apiKey] === body.apiPath && current[tokenKey] === body.tokenPath) return null;
      return { [apiKey]: body.apiPath, [tokenKey]: body.tokenPath, change: "ENDERECOS",
        actorUserId: body.actorUserId, subjectEnvironment: env, subjectHost: null } as Patch;
    }));
  }));

  // SPEC 06F-2 · autorizar host de download: só host válido e já observado naquele ambiente (422 HOST_NOT_OBSERVED);
  // até 16 por ambiente (409 HOST_LIMIT). Acorda na mesma transação os jobs daquele ambiente e host.
  server.post<{ Body: HostIn }>(`${base}/hosts/authorize`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(hostBody),
    schema: { body: hostBody },
  }, guarded(async (request, reply) => {
    const { environment: env, host, actorUserId } = request.body;
    if (!validHost(host)) throw new JobRejection(422, "HOST_NOT_OBSERVED");
    const key = hostsKey(env);
    return send(reply, await mutate(correlationOf(request), request.body.expectedVersion, async (current, tx) => {
      if (current[key].includes(host)) return null;
      const seen = await tx.$queryRaw<{ seen: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM "SyncRequest" WHERE "environment" = ${env} AND "downloadHost" = ${host}) AS "seen"`;
      if (seen[0]?.seen !== true) throw new JobRejection(422, "HOST_NOT_OBSERVED");
      if (current[key].length >= MAX_HOSTS) throw new JobRejection(409, "HOST_LIMIT");
      return { [key]: [...current[key], host].sort(), change: "HOST_AUTORIZADO", actorUserId,
        subjectEnvironment: env, subjectHost: host } as Patch;
    }, async (tx) => {
      // Wake: job e solicitação voltam a ser elegíveis agora; estado, código e tentativas ficam como estão.
      await tx.$executeRaw`
        WITH woken AS (
          UPDATE "Job" j SET "nextAttemptAt" = now()
          FROM "SyncRequest" s
          WHERE s."id" = j."syncRequestId" AND j."state" = 'QUEUED' AND j."errorCode" = ${HOST_WAIT_CODE}
            AND j."environment" = ${env} AND s."environment" = ${env} AND s."downloadHost" = ${host}
          RETURNING j."syncRequestId")
        UPDATE "SyncRequest" SET "nextAttemptAt" = now() WHERE "id" IN (SELECT "syncRequestId" FROM woken)`;
    }));
  }));

  // SPEC 06F-2 · revogar host: some da lista vigente (o worker volta a não baixar dele). Ausente = 200 sem versão.
  server.post<{ Body: HostIn }>(`${base}/hosts/revoke`, {
    errorHandler: jobErrorHandler,
    preValidation: strictJobBody(hostBody),
    schema: { body: hostBody },
  }, guarded(async (request, reply) => {
    const { environment: env, host, actorUserId } = request.body;
    const key = hostsKey(env);
    return send(reply, await mutate(correlationOf(request), request.body.expectedVersion, (current) => {
      if (!current[key].includes(host)) return null;
      return { [key]: current[key].filter((item) => item !== host), change: "HOST_REVOGADO", actorUserId,
        subjectEnvironment: env, subjectHost: host } as Patch;
    }));
  }));

  // SPEC 06F-2 · hosts observados no ambiente (DISTINCT "SyncRequest"."downloadHost") e os autorizados da vigente.
  // authorizable = validHost (IP observado aparece, mas não é autorizável); waiting = jobs que esperam esse host.
  server.get<{ Querystring: { environment: RealEnvironment } }>(`${base}/hosts/observed`, {
    errorHandler: jobErrorHandler,
    schema: { querystring: environmentQuery },
  }, guarded(async (request, reply) => {
    const env = request.query.environment;
    const current = checked(await currentConfig(prisma));
    const rows = await prisma.$queryRaw<{ host: string; waiting: number }[]>`
      WITH observed AS (
        SELECT DISTINCT "downloadHost" AS "host" FROM "SyncRequest"
        WHERE "environment" = ${env} AND "downloadHost" IS NOT NULL),
      waiting AS (
        SELECT s."downloadHost" AS "host", count(*)::int AS "n" FROM "Job" j
        JOIN "SyncRequest" s ON s."id" = j."syncRequestId"
        WHERE j."environment" = ${env} AND j."state" = 'QUEUED' AND j."errorCode" = ${HOST_WAIT_CODE}
          AND s."downloadHost" IS NOT NULL
        GROUP BY s."downloadHost")
      SELECT o."host", COALESCE(w."n", 0)::int AS "waiting"
      FROM observed o LEFT JOIN waiting w ON w."host" = o."host"
      ORDER BY o."host" LIMIT ${OBSERVED_LIMIT}::int`;
    const authorized = current[hostsKey(env)];
    const hosts = rows.map((row) => ({
      host: row.host, authorized: authorized.includes(row.host), authorizable: validHost(row.host),
      waiting: row.waiting,
    }));
    for (const host of authorized) {
      if (!hosts.some((item) => item.host === host)) {
        hosts.push({ host, authorized: true, authorizable: true, waiting: 0 });
      }
    }
    hosts.sort((a, b) => a.host.localeCompare(b.host));
    return reply.send({ hosts });
  }));

  // SPEC 06F-2 · jobs pendentes (QUEUED + RUNNING) por ambiente real; demo nunca entra.
  server.get(`${base}/pending`, { errorHandler: jobErrorHandler }, guarded(async (_request, reply) => {
    const rows = await prisma.$queryRaw<{ environment: RealEnvironment; n: number }[]>`
      SELECT "environment", count(*)::int AS "n" FROM "Job"
      WHERE "state" IN ('QUEUED', 'RUNNING') AND "environment" IN ('homologacao', 'producao')
      GROUP BY "environment"`;
    const counts: Record<RealEnvironment, number> = { homologacao: 0, producao: 0 };
    for (const row of rows) counts[row.environment] = row.n;
    return reply.send(counts);
  }));

  // SPEC 06F-2 · histórico decrescente com o nome do autor; cursor = versão (exclusivo); `next` = última da página.
  server.get<{ Querystring: { before?: number; limit?: number } }>(`${base}/history`, {
    errorHandler: jobErrorHandler,
    schema: { querystring: historyQuery },
  }, guarded(async (request, reply) => {
    const limit = request.query.limit ?? 20;
    const before = request.query.before ?? null;
    const rows = await prisma.$queryRaw<{
      version: number; createdAt: Date; change: string; activeEnvironment: string; subjectEnvironment: string | null;
      subjectHost: string | null; actorName: string | null;
    }[]>`
      SELECT c."version", c."createdAt", c."change", c."activeEnvironment", c."subjectEnvironment", c."subjectHost",
        u."name" AS "actorName"
      FROM "RfbConfigVersion" c LEFT JOIN "User" u ON u."id" = c."actorUserId"
      WHERE ${before}::int IS NULL OR c."version" < ${before}::int
      ORDER BY c."version" DESC LIMIT ${limit + 1}::int`;
    const items = rows.slice(0, limit);
    return reply.send({ items, next: rows.length > limit ? items[items.length - 1].version : null });
  }));
}
