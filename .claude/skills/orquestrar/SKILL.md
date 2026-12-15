---
name: orquestrar
description: Conduzir uma fase CBS completa com Scout, Planner e Build. Use quando o usuário pedir que uma fatia seja pesquisada, planejada, implementada e validada.
---

Siga `AGENTS.md`. Em análise ou planejamento, pare na etapa pedida. Antes de acionar Build para implementar, apresente o plano e aguarde aprovação quando solicitada. Ao retomar uma SPEC aprovada, envie apenas o próximo passo, as evidências relevantes e o que mudou. Para U0, o próprio Build apresenta o plano curto antes de editar, respeitando a mesma condição de aprovação.

1. Confirme fase, objetivo e dependências com `AGENTS.md`, `docs/specs/README.md`, a spec e `docs/memory/STATE.md`.
2. Siga o fluxo de `AGENTS.md`, inclusive o roteamento U0–U3. Passe a evidência do `scout` ao `planner` e apresente o plano antes de acionar o `build`.
3. O Build deve escrever regressão, implementar, revisar o diff, executar os gates e reportar pendências reais.
4. Não contacte serviços externos, publique artefatos ou use dados reais sem autorização. Finalize com evidências e próximo passo.
