import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client.js";
import { deriveKey } from "./secret.js";
import { buildServer } from "./server.js";
import { DEFAULT_QUOTA } from "./syncs.js";

const databaseUrl = process.env.DATABASE_URL;
const serviceToken = process.env.CBS_PERSISTENCE_TOKEN;
const secretMaterial = process.env.CBS_SECRET_KEY;
if (!databaseUrl || !serviceToken || serviceToken.length < 24 || !secretMaterial) {
  throw new Error("Configure DATABASE_URL, CBS_PERSISTENCE_TOKEN e CBS_SECRET_KEY");
}
const secretKey = deriveKey(secretMaterial);

// SPEC 02A: fuso do bucket diário (PENDENTE de homologação) e limite por credencial/recurso (teto 4 por CHECK).
const dailyLimitText = process.env.CBS_QUOTA_DAILY_LIMIT ?? String(DEFAULT_QUOTA.dailyLimit);
if (!/^[0-9]{1,2}$/.test(dailyLimitText)) throw new Error("CBS_QUOTA_DAILY_LIMIT deve ser inteiro entre 1 e 4");
const quota = { timezone: process.env.CBS_QUOTA_TZ ?? DEFAULT_QUOTA.timezone, dailyLimit: Number(dailyLimitText) };

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const server = buildServer({ prisma, serviceToken, secretKey, quota });

server.addHook("onClose", async () => prisma.$disconnect());
await server.listen({ port: 3001, host: process.env.CBS_PERSISTENCE_HOST ?? "127.0.0.1" });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void server.close().catch(() => { process.exitCode = 1; }); });
}
