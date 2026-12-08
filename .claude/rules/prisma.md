---
paths:
  - "apps/persistence/**"
---

Use Prisma 7 com adapter-pg. Valide entradas no limite do caso de uso, preserve transações e timestamps com fuso, e serialize Decimal como string no JSON. Migrations ficam em SQL revisado e testado pelo serviço TypeScript.
