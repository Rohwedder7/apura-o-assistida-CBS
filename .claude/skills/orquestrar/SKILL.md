---
name: orquestrar
description: Conduzir uma fase CBS completa com Scout, Planner e Build. Use quando o usuário pedir que uma fatia seja pesquisada, planejada, implementada e validada.
---

1. Confirme fase, objetivo e dependências com `AGENTS.md`, `docs/specs/README.md`, a spec e `docs/memory/STATE.md`.
2. Delegue ao `scout`, depois passe a evidência ao `planner` e entregue o plano ao `build`.
3. O Build deve escrever regressão, implementar, revisar o diff, executar os gates e reportar pendências reais.
4. Não contacte serviços externos, publique artefatos ou use dados reais sem autorização. Finalize com evidências e próximo passo.
