---
name: verificar
description: Verificar uma alteração CBS com o preflight, os gates, o smoke Docker e evidências. Use antes de concluir ou entregar uma fatia.
---

1. Execute `python3 harness/verify.py`.
2. Execute `python3 harness/gate.py qualidade` e `python3 harness/gate.py seguranca`.
3. Para alteração de integração ou container, execute `docker compose up --build -d` e o smoke de readiness/dashboard descrito no README.
4. Revise resultados e diff. Relate cada comando, falha e pendência separadamente.
5. Para encerrar a tarefa, siga a ordem de encerramento em `harness/README.md`.
