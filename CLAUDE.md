# Apuração Assistida CBS

@AGENTS.md

Use `/orquestrar <fase ou objetivo>` para coordenar a entrega. Em Plan Mode, apresente o plano na conversa e pare antes de editar. Para retomar, confira o andamento da SPEC e o diff atual.

Em `apps/web`, siga `DESIGN.md` e a skill `frontend-ux-cbs`. As skills do Claude ficam em `.claude/skills`.

O Build valida a entrega na raiz com `python3 harness/gate.py qualidade` e `python3 harness/gate.py seguranca`. Informe falhas e verificações pendentes.
