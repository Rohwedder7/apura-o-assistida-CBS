# ADR 001 · FastAPI e Prisma em processos distintos

Status: aprovado pelo solicitante para a arquitetura do projeto.

- Web (React/TypeScript) acessa a mesma origem com prefixo `/api`. FastAPI atende casos de uso e executa conciliação. O worker Python programado usa os mesmos módulos. Fastify/Prisma recebe chamadas internas e persiste em PostgreSQL.
- O único serviço com acesso ao banco na fase corporativa é persistência, além da identidade de migrations. Na demo Compose a identidade de DB é compartilhada pelos dois processos relacionados. O token interno local protege o endpoint inicial de readiness.
- Benefício: Prisma oficial, sem dependência de cliente Python abandonado. Custos: API entre serviços, contratos versionados, migração coordenada e distribuição de transações. Mitigação: operações de persistência por caso de uso, atomicidade no serviço, timeouts e observabilidade. Evitar chamadas por linha.
- MVP em Docker local com dados sintéticos. Deploy corporativo e provedor de identidade serão definidos na fase 06.
