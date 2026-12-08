---
name: prisma-postgres
description: Implementar schema, migration, transação, filas e persistência do serviço TypeScript Prisma.
---

# prisma-postgres

1. Leia o ADR 001, a fase e o contrato interno. Consulte Context7 e docs oficiais para o Prisma v7.
2. Preserve transação, índices, constraints, outbox/leases, idempotência e recuperação. Parametrize consulta bruta, quando necessária.
3. Gere migration versionada e revise o SQL em banco descartável. Use migrate deploy em automação. Separe identidade de migração da identidade de execução na fase corporativa.
4. Confirme que não há exposição do serviço ou do banco no host. Valide round-trip de Decimal.
