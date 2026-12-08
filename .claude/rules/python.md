---
paths:
  - "apps/api/**/*.py"
---

Use tipagem clara, Pydantic nas fronteiras, `Decimal` para valores monetários e UTC com timezone. FastAPI é dono das regras e não acessa PostgreSQL diretamente. HTTP externo precisa de timeout, parse explícito, limite e configuração por ambiente.
