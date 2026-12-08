// Config de teste: aplica somente as migrations copiadas para CBS_TEST_MIGRATIONS_PATH
// (estado anterior à 01A), para montar a base legada antes de rodar o deploy completo.
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "../prisma/schema.prisma",
  migrations: { path: process.env.CBS_TEST_MIGRATIONS_PATH },
  datasource: { url: process.env.DATABASE_URL },
});
