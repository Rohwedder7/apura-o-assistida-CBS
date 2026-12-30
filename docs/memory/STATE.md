# Estado do projeto

<!-- estado-atual:inicio -->
```json
{
  "formato": 1,
  "tarefas": [
    {
      "id": "H1.1", "spec": null, "estado": "concluida", "depende_de": [],
      "escopo": "Contrato de entrega dos agentes.",
      "autorizacao": "decisão do usuário na conversa (2026-12-25)",
      "evidencia": {"data": "2026-12-25", "secao": "Harness H1.1 · contrato de entrega dos agentes (2026-12-25)"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "7239265",
        "arquivos": ["AGENTS.md", ".claude/agents/scout.md", ".claude/agents/planner.md", ".claude/agents/build.md", ".github/agents/Scout.agent.md", ".github/agents/Planner.agent.md", ".github/agents/Build.agent.md", "harness/verify.py", "harness/test_verify.py"]}
    },
    {
      "id": "H1.2A", "spec": null, "estado": "concluida", "depende_de": ["H1.1"],
      "escopo": "Hooks e lista deny, Parte A.",
      "autorizacao": "decisão do usuário na conversa (2026-12-25)",
      "evidencia": {"data": "2026-12-25", "secao": "Harness H1.2 · Parte A · hooks e deny (2026-12-25)"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "7239265",
        "arquivos": ["harness/policy.mjs", "harness/hook.mjs", "harness/claude-hook.mjs", "harness/skill-router.mjs", "harness/verify.py"]}
    },
    {
      "id": "H1.3", "spec": null, "estado": "concluida", "depende_de": ["H1.1", "H1.2A"],
      "escopo": "Estado e dependências verificados no preflight.",
      "autorizacao": "decisão do usuário na conversa (2026-12-25)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.3 · estado e dependências (2026-12-26)"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "7239265",
        "arquivos": ["harness/check_state.py", "harness/test_check_state.py", "harness/verify.py", "harness/gate.py", "AGENTS.md"]}
    },
    {
      "id": "H1.2B", "spec": null, "estado": "concluida", "depende_de": ["H1.2A", "H1.3"],
      "escopo": "Hooks, Parte B: ID ativo nos hooks como orientação; bloqueio só pelo gate.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.2 · Parte B · ID ativo nos hooks (2026-12-26)"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "ac6e77d",
        "arquivos": ["harness/state.mjs", "harness/claude-hook.mjs", "harness/hook.mjs", "harness/test_claude_hooks.mjs", "harness/test_hooks.mjs", "harness/check_state.py", "harness/test_check_state.py", "harness/README.md"]}
    },
    {
      "id": "H1.4A", "spec": null, "estado": "concluida", "depende_de": ["H1.3", "H1.2B"],
      "escopo": "Fronteiras e ciclos de importação.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.4 · Fatia A · fronteiras e ciclos (2026-12-26)"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "a37d29f",
        "arquivos": ["harness/check_boundaries.py", "harness/test_check_boundaries.py", "harness/check_boundaries.mjs", "harness/test_check_boundaries.mjs", "harness/gate.py", "harness/test_gate.py", "harness/README.md"]}
    },
    {
      "id": "H1.4C", "spec": null, "estado": "concluida", "depende_de": ["H1.4A"],
      "escopo": "Mudança sem tarefa registrada.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.4 · Fatia C · mudança sem tarefa (2026-12-26)",
        "identificador": "bfc88efb805763a867f5baa4f043917c4d536a60cc8796c45b3a7201dcc00adc"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "473bcb1",
        "arquivos": ["harness/tree_id.py", "harness/check_state.py", "harness/test_check_state.py", "harness/verify.py", "harness/README.md", "AGENTS.md"]}
    },
    {
      "id": "H1.4B", "spec": null, "estado": "concluida", "depende_de": ["H1.4C"],
      "escopo": "Cobertura da web e da persistência.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.4 · Fatia B · cobertura da web e da persistência (2026-12-26)",
        "identificador": "208d3445c1a5f2bdf215abf930440f603a9d9bf92d16d51f350ed49260452579"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "7d932aa",
        "arquivos": ["harness/check_coverage.py", "harness/coverage-baseline.json", "harness/test_check_coverage.py", "harness/gate.py", "harness/test_gate.py", "harness/README.md", ".github/workflows/ci.yml", "AGENTS.md", "COMECE-AQUI.md"]}
    },
    {
      "id": "H1.4D", "spec": null, "estado": "concluida", "depende_de": ["H1.4B"],
      "escopo": "Cobertura da API em Python.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.4 · Fatia D · cobertura da API (2026-12-26)",
        "identificador": "359b8fa9d52a7c2cf1e08ab191af27d2ae9d18a72a74558a3778b84b3486bd7c"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "7d7752f",
        "arquivos": ["harness/coverage.rc", "harness/check_coverage.py", "harness/coverage-baseline.json", "harness/test_check_coverage.py", "harness/gate.py", "harness/test_gate.py", "harness/README.md", "apps/api/pyproject.toml", "apps/api/uv.lock"]}
    },
    {
      "id": "H1.5", "spec": null, "estado": "concluida", "depende_de": ["H1.4D"],
      "escopo": "Retomada com contexto limpo e aceite de H1. Pode mudar: harness/check_state.py e seu teste, harness/README.md, AGENTS.md, as skills megabrain-cbs (nos dois clientes) e verificar, e este arquivo. Não pode mudar: apps/, hooks, etapas dos gates, CI e nada de C01.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "Harness H1.5 · retomada e aceite de H1 (2026-12-26)",
        "identificador": "a36b01967b81bdc78fe15a2cc92d7df20dafa88c10c0a5f78e781c27e988ffa8"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "d376c09",
        "arquivos": ["harness/check_state.py", "harness/test_check_state.py", "harness/README.md", "AGENTS.md", ".claude/skills/megabrain-cbs/SKILL.md", ".github/skills/megabrain-cbs/SKILL.md", ".claude/skills/verificar/SKILL.md"]}
    },
    {
      "id": "C01", "spec": null, "estado": "concluida", "depende_de": ["H1.5"],
      "escopo": "Reconciliar o planejamento após G0 e H1: pôr 05H e 05I na tabela de ordem e eliminar a exceção do preflight. Pode mudar: docs/specs/SPEC.md (só as duas linhas), harness/check_state.py e seu teste, harness/README.md e este arquivo. Não pode mudar: apps/, hooks, etapas dos gates, CI, texto das SPECs e ADRs.",
      "autorizacao": "decisão do usuário na conversa (2026-12-26)",
      "evidencia": {"data": "2026-12-26", "secao": "C01 · reconciliação do planejamento (2026-12-26)",
        "identificador": "7a2f66f79024b55180af000030a6be8b0aea5e9955607fe052c7567cbbca1c82"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "f007589",
        "arquivos": ["docs/specs/SPEC.md", "harness/check_state.py", "harness/test_check_state.py", "harness/README.md"]}
    },
    {
      "id": "C02", "spec": "04A", "estado": "concluida", "depende_de": ["C01"],
      "escopo": "Fatia 04A-2b.1: conciliar os dados já gravados (SapFact e RfbFactVersion no corte) até a linha de origem, só backend, com as premissas provisórias NAO_APROVADA. Pode mudar: docs/decisions/012-run-conciliacao.md (adendo), a lacuna do contrato em docs/specs/SPEC-04A-motor-debitos.md, a migration aditiva 202612270001_conciliacao_dados_gravados com rollback-0024.sql, em apps/persistence/src rfbReads.ts, reconciliation.ts e server.ts (prontidão), em apps/api/cbs conciliacao_fontes.py (novo), conciliacao.py, conciliacao_runs.py, persistence.py, access.py, jobs.py e envelope.py (códigos e contagem das recusas), os testes dessas partes, harness/smoke_conciliacao.py, a baseline de cobertura (só reduzir) e este arquivo. Não pode mudar: motor, Parte, composição gravada, hashes sintéticos, schema.prisma, apps/web, critérios da SPEC, cbs-local e seus volumes; sem commit, push, PR, dado real, contato com a Receita ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-27): fatia 04A-2b.1 com as premissas provisórias",
      "evidencia": {"data": "2026-12-28", "secao": "Fase 04A-2b.1 · conciliação dos dados gravados (2026-12-28)",
        "identificador": "178fe149838b6e7a41f4e3a640e3461f032fdd1effcc6ccf5ba4d2dfa79c0aac"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {"02C": "Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)",
        "03B": "Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)"},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "8d6af49",
        "arquivos": ["apps/api/cbs/access.py", "apps/api/cbs/conciliacao.py", "apps/api/cbs/conciliacao_runs.py", "apps/api/cbs/envelope.py", "apps/api/cbs/jobs.py", "apps/api/cbs/persistence.py", "apps/api/tests/test_acesso_empresa.py", "apps/persistence/src/reconciliation.ts", "apps/persistence/src/rfbReads.ts", "apps/persistence/src/server.ts", "apps/persistence/test/helpers.mjs", "apps/persistence/test/migration.db.test.mjs", "apps/persistence/test/reconciliation.db.test.mjs", "apps/persistence/test/reconciliation.test.mjs", "apps/persistence/test/rfbReads.db.test.mjs", "apps/persistence/test/rfbReads.validation.test.mjs", "docs/decisions/012-run-conciliacao.md", "docs/specs/SPEC-04A-motor-debitos.md", "harness/coverage-baseline.json", "harness/smoke_conciliacao.py", "apps/api/cbs/conciliacao_fontes.py", "apps/api/tests/test_conciliacao_gravada.py", "apps/persistence/prisma/migrations/202612270001_conciliacao_dados_gravados/migration.sql", "apps/persistence/test/fixtures/rollback-0024.sql"]}
    },
    {
      "id": "C03", "spec": "04A", "estado": "concluida", "depende_de": ["C02"],
      "escopo": "Fatia 04A-2b.2 (U1): a tela /execucoes abre o run de dados gravados, com a origem de cada linha, sem texto que o descreva como sintético. Pode mudar: apps/web/src/lib/conciliacoes.ts, apps/web/src/pages/runs/detail.tsx e index.tsx, apps/web/test/conciliacoes-gravados.test.ts (novo), a lacuna do contrato em docs/specs/SPEC-04A-motor-debitos.md, a pendência da tela em docs/decisions/012-run-conciliacao.md, harness/coverage-baseline.json (só reduzir) e este arquivo. Não pode mudar: apps/api, apps/persistence, migrations, motor, DESIGN.md, tokens, item de menu e routes.ts, critérios da SPEC, volumes do cbs-local; sem commit, push, PR, dado real ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-28): fatia 04A-2b.2 e seus textos",
      "evidencia": {"data": "2026-12-28", "secao": "Fase 04A-2b.2 · a tela abre o run de dados gravados (2026-12-28)",
        "identificador": "8e6d35918178008d884a9a97246d1b2720670110e58f298224cda7fd970baafe"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {"02C": "Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)",
        "03B": "Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)"},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "06e36f6",
        "arquivos": ["apps/web/src/lib/conciliacoes.ts", "apps/web/src/pages/runs/detail.tsx", "apps/web/src/pages/runs/index.tsx", "apps/web/test/conciliacoes-gravados.test.ts", "docs/decisions/012-run-conciliacao.md", "docs/specs/SPEC-04A-motor-debitos.md"]}
    },
    {
      "id": "C04", "spec": "04A", "estado": "concluida", "depende_de": ["C03"],
      "escopo": "Fatia 04A-2b.3 (U2, só apps/web): criar o run de dados gravados pela tela /execucoes, com raiz, PA e corte, recusas em pt-BR e repetição com o mesmo corte. Pode mudar: apps/web/src/lib/conciliacoes.ts, api.ts, routes.ts, capabilities.ts e execucao-gravada.ts (novo); apps/web/src/pages/runs/index.tsx e criar-gravado.tsx (novo); apps/web/src/pages/imports/confirmacao.tsx (um texto); apps/web/test/execucao-gravada.test.ts (novo) e, só nas asserções de textos que ficam falsos, conciliacoes-gravados, importacao-sap-03c e routes; a frase da lacuna em docs/specs/SPEC-04A-motor-debitos.md; a pendência da tela em docs/decisions/012-run-conciliacao.md; harness/coverage-baseline.json (só reduzir) e este arquivo. Não pode mudar: apps/api, apps/persistence, migrations, motor, nginx, DESIGN.md, tokens, critérios da SPEC, premissas fiscais, volumes do cbs-local; sem listar runs, prévia de cobertura, outros ambientes ou métricas, dependência nova, commit, push, PR, dado real ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-28): fatia 04A-2b.3, seus textos e decisões; na mesma data, --aceitar-piora só para criar-gravado.tsx",
      "evidencia": {"data": "2026-12-28", "secao": "Fase 04A-2b.3 · criar o run de dados gravados pela tela (2026-12-28)",
        "identificador": "e541c6104ad60b0ac6e563fc76eefe5f1682a1887883375d12517ae033138925"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {"02C": "Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)",
        "03B": "Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)"},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "ad765d8",
        "arquivos": ["apps/web/src/lib/api.ts", "apps/web/src/lib/capabilities.ts", "apps/web/src/lib/conciliacoes.ts", "apps/web/src/lib/execucao-gravada.ts", "apps/web/src/lib/routes.ts", "apps/web/src/pages/imports/confirmacao.tsx", "apps/web/src/pages/runs/criar-gravado.tsx", "apps/web/src/pages/runs/index.tsx", "apps/web/test/conciliacoes-gravados.test.ts", "apps/web/test/execucao-gravada.test.ts", "apps/web/test/importacao-sap-03c.test.ts", "apps/web/test/routes.test.ts", "docs/decisions/012-run-conciliacao.md", "docs/specs/SPEC-04A-motor-debitos.md", "harness/coverage-baseline.json"]}
    },
    {
      "id": "C05", "spec": "04A", "estado": "concluida", "depende_de": ["C04"],
      "escopo": "Fatia 04A-2b.4 (U2): listar em /execucoes os runs gravados de uma raiz e PA e reabri-los. Pode mudar: apps/persistence/src/reconciliation.ts; apps/api/cbs/conciliacao.py, conciliacao_runs.py, persistence.py e access.py; apps/web/src/lib/execucoes-lista.ts (novo), conciliacoes.ts (inclui a concordância de \"1 grupo\") e execucao-gravada.ts; apps/web/src/pages/runs/index.tsx; os testes reconciliation.test.mjs, reconciliation.db.test.mjs, test_conciliacao_rotas.py, test_acesso_empresa.py, execucoes-lista.test.ts (novo), execucao-gravada.test.ts e conciliacoes-gravados.test.ts (nestes dois, só asserções que ficam falsas); harness/smoke_conciliacao.py; a lacuna em docs/specs/SPEC-04A-motor-debitos.md; docs/decisions/012-run-conciliacao.md; harness/coverage-baseline.json (só reduzir) e este arquivo. Não pode mudar: migrations, schema.prisma, server.ts, motor, hashes, nginx, DESIGN.md, tokens, criar-gravado.tsx, critérios da SPEC, premissas fiscais, volumes do cbs-local; sem outros ambientes, dependência nova, commit, push, PR, dado real ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-28): fatia 04A-2b.4, seus textos e decisões",
      "evidencia": {"data": "2026-12-28", "secao": "Fase 04A-2b.4 · listar e reabrir execuções (2026-12-28)",
        "identificador": "2ba2dfb70272d7d8e2c375da9f9f0b4e9ba32bf678bf65bf4c55a2c6d56a3ca4"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {"02C": "Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)",
        "03B": "Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)"},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "cd82e2b",
        "arquivos": ["apps/api/cbs/access.py", "apps/api/cbs/conciliacao.py", "apps/api/cbs/conciliacao_runs.py", "apps/api/cbs/persistence.py", "apps/api/tests/test_acesso_empresa.py", "apps/api/tests/test_conciliacao_rotas.py", "apps/persistence/src/reconciliation.ts", "apps/persistence/test/reconciliation.db.test.mjs", "apps/persistence/test/reconciliation.test.mjs", "apps/web/src/lib/conciliacoes.ts", "apps/web/src/lib/execucoes-lista.ts", "apps/web/src/pages/runs/index.tsx", "apps/web/test/conciliacoes-gravados.test.ts", "apps/web/test/execucao-gravada.test.ts", "apps/web/test/execucoes-lista.test.ts", "docs/decisions/012-run-conciliacao.md", "docs/specs/SPEC-04A-motor-debitos.md", "harness/coverage-baseline.json", "harness/smoke_conciliacao.py"]}
    },
    {
      "id": "C06", "spec": null, "estado": "concluida", "depende_de": ["C05"],
      "escopo": "CI com PostgreSQL real e smoke dos dados gravados, sem alongar o tempo de parede, e correção das notas de estado atual sobre a CI. Pode mudar: .github/workflows/ci.yml (job banco e job smoke-gravados), harness/test_gate.py, harness/README.md, a linha \"Manual\" da seção Validation do THREAT-MODEL.md e este arquivo. Não pode mudar: apps/, harness/gate.py, scripts de smoke, compose*.yaml, baseline de cobertura, needs do job docker, permissions, branch protection, seções antigas deste arquivo; sem segredo real, dependência nova, action de terceiros, push, PR ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-28): C06 com as recomendações do plano",
      "evidencia": {"data": "2026-12-28", "secao": "C06 · CI com PostgreSQL real e smoke de dados gravados (2026-12-28)",
        "identificador": "8ab159a2ebe4c4f2722aad06b8110eaf5c10c9f27c46e81cb0759f1c2798b17c"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "e011b59", "arquivos": [".github/workflows/ci.yml", "THREAT-MODEL.md", "harness/README.md", "harness/test_gate.py"]}
    },
    {
      "id": "C07", "spec": "04A", "estado": "concluida", "depende_de": ["C06"],
      "escopo": "Fatia 04A-2b.5: na conciliação dos dados gravados, documento da Receita com chave de 1 a 100 caracteres fora de 44 dígitos vira NAO_COMPARAVEL com o motivo CHAVE_FORA_DO_FORMATO_44, em vez de recusar a execução inteira. Pode mudar: em apps/api/cbs motor_debitos.py, conciliacao.py, conciliacao_fontes.py e jobs.py; em apps/api/tests test_motor_debitos.py, test_conciliacao_gravada.py e test_conciliacao_rotas.py; em apps/persistence src/reconciliation.ts, src/server.ts (prontidão), prisma/schema.prisma (tamanho da chave do resultado), a migration aditiva 202612280001_conciliacao_chave_oficial, test/fixtures/rollback-0025.sql, reconciliation.test.mjs, reconciliation.db.test.mjs e migration.db.test.mjs; em apps/web src/lib/conciliacoes.ts, src/lib/execucao-gravada.ts, conciliacoes.test.ts, conciliacoes-gravados.test.ts e execucao-gravada.test.ts (só textos, U0); harness/smoke_conciliacao.py; docs/decisions/012-run-conciliacao.md; a lacuna em docs/specs/SPEC-04A-motor-debitos.md; a linha da chave em docs/specs/referencias/conformidade-api-rfb.md; harness/coverage-baseline.json (só reduzir) e este arquivo. Não pode mudar: hashes e golden sintéticos, contrato do POST sintético (segue com 44 dígitos), regraVersao, relatórios, importação SAP, simulador, CI, DESIGN.md, tokens, critérios da SPEC; sem dependência nova, commit, push, PR, dado real ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-28): C07 com as decisões D1 a D7 e os textos recomendados no plano",
      "evidencia": {"data": "2026-12-28", "secao": "Fase 04A-2b.5 · chave oficial fora de 44 dígitos (2026-12-28)",
        "identificador": "ae4836e4c5999dec605a149bfb1d1e1a89649f30d200b2c80d54f60b01d91874"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {"02C": "Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)",
        "03B": "Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)"},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "b2c1133", "arquivos": ["apps/api/cbs/conciliacao.py", "apps/api/cbs/conciliacao_fontes.py", "apps/api/cbs/jobs.py", "apps/api/cbs/motor_debitos.py", "apps/api/tests/test_conciliacao_gravada.py", "apps/api/tests/test_conciliacao_rotas.py", "apps/api/tests/test_motor_debitos.py", "apps/persistence/prisma/schema.prisma", "apps/persistence/src/reconciliation.ts", "apps/persistence/src/server.ts", "apps/persistence/test/migration.db.test.mjs", "apps/persistence/test/reconciliation.db.test.mjs", "apps/persistence/test/reconciliation.test.mjs", "apps/web/src/lib/conciliacoes.ts", "apps/web/src/lib/execucao-gravada.ts", "apps/web/test/conciliacoes-gravados.test.ts", "apps/web/test/execucao-gravada.test.ts", "docs/decisions/012-run-conciliacao.md", "docs/specs/SPEC-04A-motor-debitos.md", "docs/specs/referencias/conformidade-api-rfb.md", "harness/smoke_conciliacao.py", "apps/persistence/prisma/migrations/202612280001_conciliacao_chave_oficial/migration.sql", "apps/persistence/test/fixtures/rollback-0025.sql"]}
    },
    {
      "id": "C08", "spec": null, "estado": "concluida", "depende_de": ["C07"],
      "escopo": "Tarefa curta: trocar o título da recusa CHAVE_NAO_COMPARAVEL na tela para \"Registros da Receita sem chave\", fixar em teste a linha de milissegundos de iso_z, cuja cobertura hoje depende do relógio, e registrar o aceite fiscal do critério 3 da SPEC-04A. Pode mudar: apps/web/src/lib/execucao-gravada.ts (só o título), apps/web/test/execucao-gravada.test.ts, apps/api/tests/test_coverage.py, harness/coverage-baseline.json (só reduzir), a linha do critério 3 em docs/specs/SPEC-04A-motor-debitos.md e este arquivo. Não pode mudar: apps/api/cbs, apps/persistence, migrations, mensagem da API, critérios 1 e 2, registro de ATs, ADRs, CI, DESIGN.md; sem dependência nova, commit, push, PR, dado real ou --aceitar-piora.",
      "autorizacao": "decisão do usuário na conversa (2026-12-28): C08 e aceite do critério 3 da SPEC-04A",
      "evidencia": {"data": "2026-12-28", "secao": "C08 · título da recusa, cobertura estável e aceite do critério 3 (2026-12-28)",
        "identificador": "4520ea01f3718b9a62f35f6e1d102daa96d9eeef24e79534a31c97bbaa295e45"},
      "bloqueio": null, "proxima_acao": null,
      "pre_requisitos": {},
      "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "0a73ea9", "arquivos": ["apps/api/tests/test_coverage.py", "apps/web/src/lib/execucao-gravada.ts", "apps/web/test/execucao-gravada.test.ts", "docs/specs/SPEC-04A-motor-debitos.md", "harness/coverage-baseline.json"]}
    },
    {"id": "C09", "spec": "04A", "estado": "concluida", "depende_de": ["C08"], "escopo": "Roteiro de aceite dos critérios 1 e 2 da SPEC-04A com dados sintéticos: dois testes de rota (item de A repetido com o mesmo itemId; C e D sem prova de cobertura) e o modo --aceite do smoke, que imprime os três cenários em tabela legível, executado em projeto Compose descartável cbs-c09, criado e removido com seus volumes. Pode mudar: apps/api/tests/test_conciliacao_rotas.py, harness/smoke_conciliacao.py (modo padrão e --dados-gravados inalterados), harness/coverage-baseline.json (só reduzir), as linhas dos critérios 1 e 2 em docs/specs/SPEC-04A-motor-debitos.md (só após o aceite explícito do Fiscal) e este arquivo. Não pode mudar: apps/api/cbs, apps/persistence, apps/web, migrations, contratos, hashes, fixtures_motor.py, D6 e ADRs, registro de ATs, CI, compose, DESIGN.md e volumes do cbs-local; sem dependência nova, push, PR, dado real ou --aceitar-piora.", "autorizacao": "decisão do usuário na conversa (2026-12-28): commit da C08 e C09 como proposta, com itemId como critério de duplicação e aceite pela tabela do roteiro; aceite dos critérios 1 e 2 na mesma data", "evidencia": {"data": "2026-12-28", "secao": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)", "identificador": "7c48b7c7a205eabdff354441fd3bbf6fb560025da5b0fefe3df407658f8e6baf"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"02C": "Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)", "03B": "Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "c4b04a9", "arquivos": ["apps/api/tests/test_conciliacao_rotas.py", "docs/specs/SPEC-04A-motor-debitos.md", "harness/smoke_conciliacao.py"]}},
    {"id": "C10", "spec": null, "estado": "concluida", "depende_de": ["C09"], "escopo": "Tarefa curta: tornar determinístico o teste test_worker_dual_write_sends_history_and_flag_off_reproduces_the_current_body, que reprova quando o segundo vira entre as duas execuções do simulador. Pode mudar: apps/api/tests/test_historico_tipado.py, harness/coverage-baseline.json (só reduzir) e este arquivo, inclusive o registro da CI aprovada em a052153. Não pode mudar: apps/api/cbs, apps/persistence, apps/web, migrations, outros testes, smokes, CI, ADRs e SPECs; sem enfraquecer a comparação dos corpos, dependência nova, commit, push, PR, dado real ou --aceitar-piora.", "autorizacao": "decisão do usuário na conversa (2026-12-28): corrigir a instabilidade apontada para a CI", "evidencia": {"data": "2026-12-28", "secao": "C10 · teste determinístico do histórico tipado (2026-12-28)", "identificador": "b8c3c4a9cf2a890e9eaf573a659868bd5d818438767def68cb767b5667563aee"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "a052153", "arquivos": ["apps/api/tests/test_historico_tipado.py"]}},
    {"id": "C11", "spec": "05A", "estado": "concluida", "depende_de": ["C10"], "escopo": "05A-1: percurso guiado no navegador, com dados sintéticos, para o Fiscal aceitar ou não os dois critérios da SPEC-05A. Pode alterar só docs/memory/STATE.md e, depois do aceite, docs/specs/SPEC-05A-tela-piloto.md. Pode criar no scratchpad, fora do repositório, o XLSX, o texto com o CNPJ sintético, a cópia da fixture de débitos com 80,00 no lugar de 377,80, o override de compose e o script de ensaio. Pode subir, recriar e remover, com volumes, só o projeto Compose cbs-c11 (porta 8081, sem arquivo de ambiente). Não altera código, fixtures, harness, compose.yaml nem cbs-local. Upload e aceite são do usuário. Figma e seletores de ambiente e métrica ficam fora. Sem commit, push, PR, dado real ou --aceitar-piora.", "autorizacao": "decisão do usuário na conversa (2026-12-28): C11 com o dado sintético substituído no cbs-c11; Figma pendente, seletores adiados, critério 1 pelo navegador; aceite dos dois critérios na mesma data", "evidencia": {"data": "2026-12-28", "secao": "C11 · aceite dos critérios da SPEC-05A (2026-12-28)", "identificador": "d13c3ac43053f9ec04a3ee7ee28ac7dc56b1997e9554120874be07845f73f62d"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "f362d6c", "arquivos": ["docs/specs/SPEC-05A-tela-piloto.md"]}},
    {"id": "C12", "spec": "04B", "estado": "concluida", "depende_de": ["C11"], "escopo": "04B-1: provar os três critérios da SPEC-04B sobre o comparador por documento de /relatorios, com dados sintéticos. Pode mudar: apps/api/tests/test_relatorios_dominio.py, apps/api/tests/test_relatorios_api.py, apps/api/tests/test_rfb_oficial.py, apps/persistence/test/historico.db.test.mjs, harness/coverage-baseline.json (só reduzir), este arquivo e, só depois do aceite, docs/specs/SPEC-04B-creditos.md. Pode usar o scratchpad e subir, recriar e remover, com volumes, só projetos Compose descartáveis cbs-c12* (porta 8081, sem arquivo de ambiente). Não pode mudar: código de produção (apps/api/cbs, apps/persistence/src e prisma, apps/web), motor de débitos, hashes, fixtures, ADRs, registro de ATs, CI, compose.yaml, DESIGN.md nem cbs-local. Upload, percurso e aceite são do usuário. Sem commit, push, PR, dependência nova, dado real ou --aceitar-piora. Se um teste novo falhar no código atual, parar e replanejar.", "autorizacao": "decisão do usuário na conversa (2026-12-28): registrar a C12 e executar a 04B-1; preservação da apropriação é o histórico consultável por corte; critérios demonstrados em /relatorios, sem execução gravada de crédito; aceite dos três critérios em 2026-12-29", "evidencia": {"data": "2026-12-29", "secao": "C12 · aceite dos critérios da SPEC-04B (2026-12-29)", "identificador": "f2187d652b4b63691b9be592f3a1bbc64182d50108c5bd284787cdb3f82b0753"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "3aaccae", "arquivos": ["apps/api/tests/test_relatorios_api.py", "apps/api/tests/test_relatorios_dominio.py", "apps/api/tests/test_rfb_oficial.py", "apps/persistence/test/historico.db.test.mjs", "docs/specs/SPEC-04B-creditos.md"]}},
    {"id": "C13", "spec": "04C", "estado": "concluida", "depende_de": ["C12"], "escopo": "04C-1: provar os três critérios da SPEC-04C sobre o parser oficial e a visão Caixa, com dados sintéticos. Pode mudar: apps/api/tests/test_rfb_oficial.py, apps/api/tests/test_relatorios_caixa_05l.py, apps/persistence/test/rfbCaixa.db.test.mjs, harness/coverage-baseline.json (só reduzir), docs/specs/referencias/aceite-registro.json (AT-12 como implementado), harness/test_check_acceptance.py, este arquivo e, só depois do aceite, docs/specs/SPEC-04C-financeiro.md e a linha do tema em docs/specs/referencias/conformidade-api-rfb.md. Pode usar o scratchpad e subir, recriar e remover, com volumes, só projetos Compose descartáveis cbs-c13* (porta 8081, sem arquivo de ambiente). Não pode mudar: apps/api/cbs, apps/persistence/src e prisma, apps/web, fixtures, schemas, hashes, ADRs, CI, compose.yaml, DESIGN.md nem cbs-local. Percurso e aceite são do usuário. Sem commit, push, PR, dependência nova, dado real ou --aceitar-piora. Se um teste novo falhar no código atual, parar e replanejar.", "autorizacao": "decisão do usuário na conversa (2026-12-29): C13 (04C-1) com as recomendações: visão é cada perspectiva da Caixa; rastreável é DARF, sequencial, PA e perspectiva na tela, com lote e origem por fatos-rfb; AT-12 como implementado; critérios 1 e 2 pelo percurso e 3 pelos testes; aceite dos três critérios na mesma data", "evidencia": {"data": "2026-12-29", "secao": "C13 · aceite dos critérios da SPEC-04C (2026-12-29)", "identificador": "466999133762c0d47d9213e587fd6f3d185c9142239612d03645df7dcfcb98b0"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "830b50d", "arquivos": ["apps/api/tests/test_relatorios_caixa_05l.py", "apps/api/tests/test_rfb_oficial.py", "apps/persistence/test/rfbCaixa.db.test.mjs", "docs/specs/SPEC-04C-financeiro.md", "docs/specs/referencias/aceite-registro.json", "docs/specs/referencias/conformidade-api-rfb.md", "harness/test_check_acceptance.py"]}},
    {"id": "C14", "spec": "04D", "estado": "concluida", "depende_de": ["C13"], "escopo": "04D-1: registrar em /execucoes, no detalhe de um resultado, a tratativa (situação, motivo, referência de evidência) com histórico imutável e revisão esperada. Pode mudar: em apps/api, cbs/tratativas.py (novo), cbs/persistence.py, cbs/access.py, cbs/main.py, cbs/envelope.py, tests/test_tratativas_api.py (novo), tests/test_acesso_empresa.py; em apps/persistence, prisma/schema.prisma, prisma/migrations/202612290001_tratativa (nova), src/tratativas.ts (novo), src/routes.ts, src/server.ts, package.json (só lista de testes), testes novos de tratativas, test/migration.db.test.mjs, test/fixtures/rollback-0026.sql; em apps/web, src/lib/tratativas.ts (novo), src/pages/runs/tratativa.tsx (novo), src/pages/runs/detail.tsx e index.tsx, src/lib/conciliacoes.ts, src/lib/capabilities.ts, src/components/ui/input.tsx (Textarea), test/tratativas.test.ts (novo), test/conciliacoes-gravados.test.ts; DESIGN.md (só Textarea na linha Campo), docs/decisions/022-tratativas.md (novo), docs/specs/SPEC-04D-fechamento.md (andamento; critério só após o aceite), harness/coverage-baseline.json e este arquivo. Depois de validada, pode fazer backup e scripts/cbs-real.sh up no cbs-local, preservando volumes. Não pode mudar: motor, conciliacao*.py, reconciliation.ts, migrations aplicadas, access.ts, AccessAudit, tela /conciliacoes, relatórios, dashboards, index.css, compose, CI, harness (fora a baseline), dependências e lockfiles. Smoke só em ambiente descartável. Acréscimo autorizado: apps/persistence/test/reconciliation.db.test.mjs, só o CASCADE no TRUNCATE de ReconciliationFinding. Sem commit, push, PR, dado real ou contato com a Receita.", "autorizacao": "decisão do usuário na conversa (2026-12-29): C14 (04D-1) com as recomendações D1 a D5 e os textos do plano: tratativa acompanha o documento; só Em análise e Aguardando informação; registra quem tem Operação; motivo obrigatório até 500 caracteres e evidência opcional; --aceitar-piora só para os arquivos novos da tela e do banco; CASCADE em reconciliation.db.test.mjs e aceite do percurso na mesma data", "evidencia": {"data": "2026-12-29", "secao": "C14 · aceite da tratativa de um resultado (2026-12-29)", "identificador": "2536de2f8c21e2f01ede7d8117f81ce7ed8530dd887813b380b6c9f8b4959d1d"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "9a7cedf", "arquivos": ["DESIGN.md", "apps/api/cbs/access.py", "apps/api/cbs/envelope.py", "apps/api/cbs/main.py", "apps/api/cbs/persistence.py", "apps/api/cbs/tratativas.py", "apps/api/tests/test_acesso_empresa.py", "apps/api/tests/test_tratativas_api.py", "apps/persistence/package.json", "apps/persistence/prisma/migrations/202612290001_tratativa/migration.sql", "apps/persistence/prisma/schema.prisma", "apps/persistence/src/routes.ts", "apps/persistence/src/server.ts", "apps/persistence/src/tratativas.ts", "apps/persistence/test/fixtures/rollback-0026.sql", "apps/persistence/test/migration.db.test.mjs", "apps/persistence/test/reconciliation.db.test.mjs", "apps/persistence/test/tratativas.db.test.mjs", "apps/persistence/test/tratativas.validation.test.mjs", "apps/web/src/components/ui/input.tsx", "apps/web/src/lib/capabilities.ts", "apps/web/src/lib/conciliacoes.ts", "apps/web/src/lib/tratativas.ts", "apps/web/src/pages/runs/detail.tsx", "apps/web/src/pages/runs/tratativa.tsx", "apps/web/test/conciliacoes-gravados.test.ts", "apps/web/test/tratativas.test.ts", "docs/decisions/022-tratativas.md", "docs/specs/SPEC-04D-fechamento.md", "harness/coverage-baseline.json"]}},
    {"id": "C15", "spec": "04D", "estado": "concluida", "depende_de": ["C14"], "escopo": "04D-2: propor justificativa, aceite por outra pessoa e reabertura da tratativa (AT-13). Pode mudar: apps/api/cbs/tratativas.py e envelope.py; apps/api/tests/test_tratativas_api.py; apps/persistence/src/tratativas.ts e server.ts, prisma/schema.prisma (só comentário), migration nova 202612290002_tratativa_decisao, test/fixtures/rollback-0027.sql, testes tratativas.db, tratativas.validation e migration.db; apps/web/src/lib/tratativas.ts e capabilities.ts, src/pages/runs/tratativa.tsx, test/tratativas.test.ts e conciliacoes-gravados.test.ts (só asserções que ficarem falsas); docs/decisions/022-tratativas.md (adendo), docs/specs/SPEC-04D-fechamento.md (andamento), docs/specs/referencias/aceite-registro.json, harness/test_check_acceptance.py, harness/coverage-baseline.json e este arquivo. Depois de validada, pode fazer backup com restauração testada e scripts/cbs-real.sh up no cbs-local, preservando volumes. Não pode mudar: migrations aplicadas, rollback-0026.sql, access.py, access.ts, AccessAudit, motor, conciliacao*.py, reconciliation.ts, DESIGN.md, index.css, compose, CI, demais arquivos da harness, dependências e lockfiles. Sem commit, push, PR, dado real ou contato com a Receita.", "autorizacao": "decisão do usuário na conversa (2026-12-29): C15 (04D-2) com as recomendações D1 a D5 e os textos do plano: revisor é quem tem Operação concedida; quem propõe não aceita; Aguardando aceite e Justificativa aceita; evidência obrigatória na proposta; valores diferentes bloqueiam o aceite e, depois dele, só avisam; --aceitar-piora só em src/tratativas.ts e pages/runs/tratativa.tsx; aprovação declarada na mesma data (\"Feito e aprovado, siga\")", "evidencia": {"data": "2026-12-29", "secao": "C15 · encerramento da proposta, aceite e reabertura (2026-12-29)", "identificador": "26b9fab93973ca0dafc89bbcad522144114a87aa5d08e306e6dab9349247b0e6"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "c759013", "arquivos": ["apps/api/cbs/envelope.py", "apps/api/cbs/tratativas.py", "apps/api/tests/test_tratativas_api.py", "apps/persistence/prisma/migrations/202612290002_tratativa_decisao/migration.sql", "apps/persistence/prisma/schema.prisma", "apps/persistence/src/server.ts", "apps/persistence/src/tratativas.ts", "apps/persistence/test/fixtures/rollback-0027.sql", "apps/persistence/test/migration.db.test.mjs", "apps/persistence/test/tratativas.db.test.mjs", "apps/persistence/test/tratativas.validation.test.mjs", "apps/web/src/lib/capabilities.ts", "apps/web/src/lib/tratativas.ts", "apps/web/src/pages/runs/tratativa.tsx", "apps/web/test/tratativas.test.ts", "docs/decisions/022-tratativas.md", "docs/specs/SPEC-04D-fechamento.md", "docs/specs/referencias/aceite-registro.json", "harness/test_check_acceptance.py"]}},
    {"id": "C16", "spec": "04D", "estado": "concluida", "depende_de": ["C15"], "escopo": "Conferir a tela da tratativa em navegador (Chromium), com o percurso de registro, proposta, aceite, reabertura e conflito feito pela sessão. Pode mudar só este arquivo; scripts e capturas ficam no scratchpad. Pode subir e remover, com volumes, só o projeto descartável cbs-c16 (porta 8081, sem arquivo de ambiente), com carga demo e contas sintéticas. Não pode mudar: código, testes, harness, specs, DESIGN.md nem cbs-local. Se achar defeito, relatar e não corrigir. Sem commit, push, PR, dependência nova ou dado real.", "autorizacao": "decisão do usuário na conversa (2026-12-29): a sessão faz o registro no Chromium e a validação", "evidencia": {"data": "2026-12-29", "secao": "C16 · tela da tratativa conferida no Chromium (2026-12-29)", "identificador": "26b9fab93973ca0dafc89bbcad522144114a87aa5d08e306e6dab9349247b0e6"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "bb0b9fd", "arquivos": ["apps/web/src/lib/tratativas.ts", "apps/web/src/pages/runs/tratativa.tsx"]}},
    {"id": "C17", "spec": "04D", "estado": "concluida", "depende_de": ["C16"], "escopo": "Corrigir a quebra do valor monetário no histórico da tratativa em 390 px (U0) e atualizar a nota de andamento da SPEC-04D. Pode mudar: apps/web/src/pages/runs/tratativa.tsx, apps/web/test/tratativas.test.ts, docs/specs/SPEC-04D-fechamento.md (andamento) e este arquivo. Pode subir e remover o projeto descartável cbs-c17 (porta 8081) e, depois de validada, fazer backup e scripts/cbs-real.sh up no cbs-local, preservando volumes, e o commit local. Não pode mudar: API, persistência, migrations, DESIGN.md, tokens, dependências. Sem push, PR, dado real ou --aceitar-piora.", "autorizacao": "decisão do usuário na conversa (2026-12-29): corrigir a quebra do valor, atualizar a nota da SPEC-04D e o cbs-local e fazer o commit local, sem push", "evidencia": {"data": "2026-12-29", "secao": "C17 · valor inteiro na linha em 390 px (2026-12-29)", "identificador": "f2bef41834b0c5fcc2cec859e80c8045ead29018a1a9469259a8def53279b17a"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "bb0b9fd", "arquivos": ["apps/web/src/pages/runs/tratativa.tsx", "apps/web/test/tratativas.test.ts", "docs/specs/SPEC-04D-fechamento.md"]}},
    {"id": "C18", "spec": "04D", "estado": "concluida", "depende_de": ["C17"], "escopo": "04D-3: fechar uma execução em /execucoes, com bloqueio por cobertura e pendências, registro imutável e relatório parcial identificado. Pode mudar: em apps/api, cbs/fechamentos.py (novo), conciliacao.py (só comando_run), persistence.py, access.py, main.py, envelope.py, tests/test_fechamentos_api.py (novo), test_acesso_empresa.py, test_conciliacao_rotas.py, test_conciliacao_gravada.py; em apps/persistence, prisma/schema.prisma, migration nova 202612290003_fechamento_execucao, src/fechamentos.ts (novo), src/reconciliation.ts (só registrar a cobertura), src/tratativas.ts (só exportar o helper de identidade), src/routes.ts, src/server.ts, package.json (lista de testes), test/fechamentos.db e fechamentos.validation (novos), migration.db, fixtures/rollback-0028.sql, reconciliation.db e tratativas.db (só TRUNCATE/CASCADE); em apps/web, src/lib/fechamento.ts e src/pages/runs/fechamento.tsx (novos), src/pages/runs/index.tsx (só montar), src/lib/capabilities.ts, test/fechamento.test.ts (novo); docs/decisions/023-fechamento.md (novo), andamento da SPEC-04D (critério só após o aceite), harness/coverage-baseline.json (só reduzir ou acrescentar arquivo novo sem dívida) e este arquivo. Depois de validada, pode fazer backup testado e scripts/cbs-real.sh up no cbs-local, preservando volumes. Ensaios e Chromium só em projetos descartáveis cbs-c18*. Não pode mudar: motor, coverage.py, conciliacao_fontes.py, hashes, migrations aplicadas, rollbacks antigos, AccessAudit, /conciliacoes, relatórios, DESIGN.md, index.css, compose, CI, dependências e lockfiles. Sem commit, push, PR, dado real ou --aceitar-piora. Acréscimo por decisão do usuário: regra de que a sessão faz o percurso de validação com o MCP do Playwright; pode mudar AGENTS.md, .mcp.json, .vscode/mcp.json, .claude/settings.json (só acrescentar deny), docs/research/FRONTEND-HARNESS.md e .gitignore.", "autorizacao": "decisão do usuário na conversa (2026-12-29): C18 (04D-3) com as recomendações F1 a F5 e os textos do plano: cobertura insuficiente bloqueia também a ressalva; ressalva só com justificativa aceita; fecha quem tem Operação concedida, com motivo; fechamento não se desfaz; critério 2 avaliado com o caso A–E; aceite do critério 2 em 2026-12-30, com base no percurso da sessão, e commit", "evidencia": {"data": "2026-12-30", "secao": "C18 · aceite do fechamento de execução (2026-12-30)", "identificador": "1cec694b7bc5e8b5dfc2591523c962adda357d3395d770e5559cceb7829c0406"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"04A": "C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "c0423d1", "arquivos": [".claude/settings.json", ".gitignore", ".mcp.json", ".vscode/mcp.json", "AGENTS.md", "apps/api/cbs/access.py", "apps/api/cbs/conciliacao.py", "apps/api/cbs/envelope.py", "apps/api/cbs/fechamentos.py", "apps/api/cbs/main.py", "apps/api/cbs/persistence.py", "apps/api/tests/test_acesso_empresa.py", "apps/api/tests/test_conciliacao_gravada.py", "apps/api/tests/test_conciliacao_rotas.py", "apps/api/tests/test_fechamentos_api.py", "apps/persistence/package.json", "apps/persistence/prisma/migrations/202612290003_fechamento_execucao/migration.sql", "apps/persistence/prisma/schema.prisma", "apps/persistence/src/fechamentos.ts", "apps/persistence/src/reconciliation.ts", "apps/persistence/src/routes.ts", "apps/persistence/src/server.ts", "apps/persistence/src/tratativas.ts", "apps/persistence/test/fechamentos.db.test.mjs", "apps/persistence/test/fechamentos.validation.test.mjs", "apps/persistence/test/fixtures/rollback-0028.sql", "apps/persistence/test/migration.db.test.mjs", "apps/web/src/lib/fechamento.ts", "apps/web/src/pages/runs/fechamento.tsx", "apps/web/src/pages/runs/index.tsx", "apps/web/test/fechamento.test.ts", "docs/decisions/023-fechamento.md", "docs/research/FRONTEND-HARNESS.md", "docs/specs/SPEC-04D-fechamento.md", "harness/coverage-baseline.json"]}},
    {"id": "C19", "spec": "05B", "estado": "concluida", "depende_de": ["C18"], "escopo": "05B-1: em /execucoes, baixar um XLSX da execução aberta, com resultados, itens, justificativas aceitas e contexto, por GET /api/v1/conciliacoes/{run_id}/exportacao (só demo, download direto), e benchmark inicial com 10.000 grupos. Pode mudar: em apps/api, cbs/dossie.py e dossie_api.py (novos), fechamentos.py (só tornar pública a leitura da revisão), access.py (política da rota), main.py (registrar), jobs.py ou envelope.py (só a mensagem do código novo), tests/test_dossie.py e test_dossie_api.py (novos) e test_acesso_empresa.py; em apps/web, src/lib/dossie.ts, src/pages/runs/exportar.tsx e test/dossie-05b.test.ts (novos), src/pages/runs/index.tsx (só montar), src/lib/capabilities.ts (só o texto da exportação) e src/lib/api.ts (só se o download exigir); o script novo perf_dossie.py na pasta da harness; THREAT-MODEL.md (só a superfície e o controle da rota nova); andamento da SPEC-05B (critério só após o aceite); harness/coverage-baseline.json (só reduzir ou acrescentar arquivo novo sem dívida) e este arquivo. Depois de validada, pode fazer backup testado e scripts/cbs-real.sh up no cbs-local, preservando volumes. Ensaios e navegador só em projetos descartáveis cbs-c19*. Não pode mudar: apps/persistence, schema, migrations, motor, relatorios_exportacao.py, relatorios_api.py, nginx.conf, DESIGN.md, index.css, compose, CI, etapas dos gates, dependências e lockfiles. Sem commit, push, PR, dado real, contato com a Receita ou --aceitar-piora.", "autorizacao": "decisão do usuário na conversa (2026-12-30): C19 com as recomendações D1 a D5: download direto, com POST/GET /exportacoes e validade pendentes; dinheiro como número com duas casas neste arquivo; justificativa, evidência, parecer e nomes só do aceite válido; só XLSX; benchmark de 10.000 grupos apenas registrado; aceite do critério 2 em 2026-12-30, com base no percurso da sessão, e commit", "evidencia": {"data": "2026-12-30", "secao": "C19 · aceite da exportação da execução (2026-12-30)", "identificador": "7a1be525f0ea5bab1ee5735e7a151c974adb7d4b2bfa2752e0bc863b75022fb0"}, "bloqueio": null, "proxima_acao": null, "pre_requisitos": {"05A": "C11 · aceite dos critérios da SPEC-05A (2026-12-28)", "04B": "C12 · aceite dos critérios da SPEC-04B (2026-12-29)", "04C": "C13 · aceite dos critérios da SPEC-04C (2026-12-29)", "04D": "C18 · aceite do fechamento de execução (2026-12-30)"}, "referencia": {"branch": "feat/relatorios-conciliacao-cbs", "head": "bc5769a", "arquivos": ["THREAT-MODEL.md", "apps/api/cbs/access.py", "apps/api/cbs/dossie.py", "apps/api/cbs/dossie_api.py", "apps/api/cbs/fechamentos.py", "apps/api/cbs/jobs.py", "apps/api/cbs/main.py", "apps/api/tests/test_acesso_empresa.py", "apps/api/tests/test_dossie.py", "apps/api/tests/test_dossie_api.py", "apps/web/src/lib/capabilities.ts", "apps/web/src/lib/dossie.ts", "apps/web/src/pages/runs/exportar.tsx", "apps/web/src/pages/runs/index.tsx", "apps/web/test/dossie-05b.test.ts", "docs/specs/SPEC-05B-dossie.md", "harness/coverage-baseline.json", "harness/perf_dossie.py"]}}
  ]
}
```
<!-- estado-atual:fim -->

## Escolhas confirmadas

- FastAPI + serviço interno TypeScript para Prisma oficial e PostgreSQL.
- Upload Excel/CSV do SAP como entrada do primeiro MVP.
- Docker local. Autenticação e deploy corporativos em fase posterior.
- Scout com Haiku, Planner com Sonnet e Build com Opus em Copilot e Claude Code. O Orquestrador usa Sonnet.

## Estado da entrega

O scaffold demonstra comparação de débitos com fixtures sintéticas, UI e prontidão da persistência. A implantação corporativa, o upload real e a integração Receita/SAP fazem parte das specs. O contrato público da Receita foi levantado, e as ambiguidades estão registradas em [Receita](../research/RECEITA.md).

## Fase 00 · resultado local (2026-12-03)

- Cópia de trabalho restaurada com `.github`, `.vscode`, `.env.example`, `.gitignore` e `.dockerignore` do pacote original. Sem eles o preflight falha.
- Preflight, gate de qualidade (5 testes API) e gate de segurança aprovados com Node 24, uv 0.13.9 e Python 3.12 gerenciado pelo uv.
- Smoke Docker Desktop (Compose) aprovado: `/api/ready` 200, dashboard com 2 conciliados e página publicada em 127.0.0.1:8080.
- Correção: `cbs.main` avaliava `parents[3]` mesmo com `CBS_FIXTURES` definido e a API encerrava no container. Regressão em `test_configured_fixtures_ignore_shallow_container_layout`.
- Pendente no editor: confirmar modelos por perfil (Scout/Planner/Build/Orquestrador), habilitar hooks e testar o bloqueio de `private/prova-sintetica.txt`. CI hospedado não executado (pasta sem Git/remoto).

- Harness dual implementada para Claude Code: `CLAUDE.md`, `.claude/settings.json`, quatro subagentes, rules por caminho, skills espelhadas, `/orquestrar` e `/verificar`.
- A política de caminhos reservados é compartilhada por `harness/policy.mjs`; o adaptador Claude falha fechado no `PreToolUse`. Pendente: validar carregamento real com `/status`, `/agents`, `/hooks`, `/tasks` e `/doctor` no cliente Claude.
- Instalação de skills externas no escopo do projeto: 18 skills em `.github/skills`, espelhadas em `.claude/skills`, com hashes, licenças e papel por agente em `third-party/skills-manifest.json`.
- Fontes selecionadas: Superpowers, Awesome Copilot, Prisma 7/PostgreSQL, shadcn, Vercel, Anthropic e UI UX Pro Max. Figma usa wrapper original para carregar o skill oficial pelo MCP porque o upstream não declara licença. `security-review` teve somente um marcador PEM sintético para passar o scanner.
- Pendente no editor: confirmar descoberta das skills externas em Customizations/`/skills`, inclusive a ausência de duplicidade indesejada entre `.github/skills` e `.claude/skills`.

## Fase 00 · harness alinhada às SPEC-NN (2026-12-04)

Alteração revisada por diff contra snapshot (pasta sem Git). Sem mudança em `apps/`, `contracts/` ou `fixtures/`.

- Preflight: `verify.py` agrupa `docs/specs/SPEC-NN[letra]-slug.md` nas fases 00–07 (17 SPECs), exige `## Critérios de aceite` com itens e falha com `Fase ausente em docs/specs: NN` ou `SPEC inválida: <arquivo> ...`. Exige também que [o índice](../specs/README.md) aponte para todas as SPECs, PRD, SPEC, BND e referências. Regressões em `harness/test_verify.py`.
- Links: `harness/check_docs.py` resolve links relativos e caminhos do repositório citados em Markdown do projeto, perfis, instruções, skills locais, wrapper Figma (`vendored: false`) e skills só do Claude. Conteúdo upstream de skills vendorizadas e URLs externas ficam fora. Única exceção declarada: `.claude/settings.local.json` (pessoal). Corrigidos os links legados `00-harness`, `05-ui`, `06-release`, `07-darf` e `docs/specs-cbs`.
- Wrapper `figma-design-to-code` editado (referência à fase 05); `treeSha256` recalculado com `check_skills.tree_hash` após o validador acusar a divergência.
- Skills: `check_skills.py` compara byte a byte a árvore inteira das 7 skills locais, além das 18 externas. Nenhum espelho divergia.
- Aceite: [registro declarativo](../specs/referencias/aceite-registro.json) com AT-01..AT-21 gerado da matriz, todos `pendente`, `teste: null`. `harness/check_acceptance.py` reprova divergência de inventário/título/RF, status desconhecido e AT `implementado`/`validado` sem arquivo de teste existente (`test_*`, `*_test.py`, `*.test|spec.*`) que cite o ID. No preflight o resultado é informativo enquanto tudo está pendente. Nenhum AT foi marcado como implementado.
- Política dos hooks: os campos textuais `query`, `q`, `prompt`, `content`, `text`, `message`, `question` e `topic`, além de `url`/`uri`, negam CNPJ mascarado, CNPJ de 14 dígitos com DV válido e sequência isolada de 44 dígitos. Os 14 dígitos sem DV válido passam para não bloquear timestamps (ex.: migrations). Texto livre não é tratado como caminho. Escritas locais não passam pela checagem fiscal porque fixtures sintéticas exigem esses formatos. Caminhos e comandos não recebem a checagem fiscal. Os demais bloqueios foram mantidos.
- Copilot: `.github/hooks/cbs.json` não tem chave documentada de fail-closed; nada foi inventado. Só o `PreToolUse` Claude falha fechado.
- Resultados em 2026-12-04 10:14 -03, Python 3.14.5 local para a harness, Node 24.19.0, uv 0.13.9: testes focados 32 Python e 41 Node aprovados; `python3 harness/verify.py`, `python3 harness/gate.py qualidade` (23 testes API) e `python3 harness/gate.py seguranca` aprovados (`uv audit`/`npm audit` sem vulnerabilidades).
- Não executado: smoke Docker (fatia sem alteração de integração), CI hospedado e validação dos hooks/skills no editor.

## Fase 01A · lote por escopo, hash e versão (2026-12-04)

Revisada por diff contra snapshot (pasta sem Git). Migrations anteriores intactas.

- SourceBatch ganhou environment/baseCnpj/origin/version/rawRef/rawBytes; UNIQUE (escopo, sha256) e (escopo, version). Novos SourceBatchItem (itemKey VARCHAR(64), amount NUMERIC(18,2)) e SapImport (identidade própria, sem SyncRequest). Migration 202612040002 aditiva, atômica pela transação implícita do Prisma (BEGIN explícito esconde o erro); aborta com RAISE em duplicidade (escopo, hash). Rollback manual no [ADR 004](../decisions/004-identidade-lote-dinheiro-sap.md). Prefixos no [ADR 003](../decisions/003-prefixo-rotas.md).
- Rotas /internal/v1/source-batches e /sap-imports com escopo obrigatório, versão sob pg_advisory_xact_lock, 201/200 idempotente. preValidation estrita nas rotas novas (o ajv do Fastify coagia 123456.78 para string e descartava extras). Cliente FastAPI em cbs/batches.py e cbs/persistence.py, dinheiro como "80.10".
- Testes: validation.test.mjs (40, no gate de qualidade); test:db com PostgreSQL real via compose.test.yaml (16); pytest 64. verify, qualidade e segurança aprovados e reexecutados na orquestração.
- Evidência: cópia via pg_dump do cbs-local migrada isolada com contagens e IDs iguais e sem drift.
- Não executado: CI hospedado. AT-04 continua pendente.
- Pendências: proxy /api/v1 na 02A; removeAdditional silencioso nas rotas antigas (P2); test:db fora do gate (exige Docker).

## Fase 01B · fila durável de jobs com lease e fencing (2026-12-04)

Revisada por diff contra snapshot (pasta sem Git). Migrations 0001/0002 intactas (checksum conferido).

- Tabela Job aditiva (migration 202612040003_job_fila): UNIQUE(environment, baseCnpj, kind, idempotencyKey), syncRequestId opcional UNIQUE/FK Restrict (SyncRequest inalterada), CHECKs de state/kind/lease/tentativas/finishedAt/errorCode/hash. Rollback manual no [ADR 005](../decisions/005-jobs-lease.md).
- /internal/v1/jobs: enqueue idempotente por sha256(canonical({payload, syncRequestId})) calculado no TS (201/200/409 IDEMPOTENCY_CONFLICT); GET com escopo e sem payload; claim com FOR UPDATE SKIP LOCKED e now() do banco (204 sem job; exaustos viram FAILED/JOB_ABANDONED); heartbeat/checkpoint/complete/fail condicionais a owner+version+leaseUntil (409 LEASE_LOST); backoff LEAST(30s·2^(n-1), 15 min). Fencing por version.
- POST /source-batches aceita lease opcional {jobId, owner, version}: valida o job com FOR UPDATE após o advisory lock 727002, grava o lote e conclui o job na mesma transação. Resposta da 01A inalterada.
- FastAPI: cbs/jobs.py (modelos, JSON canônico com vetor compartilhado, catálogo pt-BR, log saneado) e métodos em cbs/persistence.py. Worker apenas contrato.
- Testes: persistência sem banco 100; test:db 40 (PostgreSQL real); pytest 122. Mutações sem SKIP LOCKED/sem checagem de lease reprovam A1/A2. verify, qualidade e segurança aprovados (reexecutados na orquestração). Smoke Docker: /api/ready 200 após a 0003; cópia pg_dump migrada isolada sem drift.
- Critérios da SPEC-01B marcados como evidência de software, não aprovação fiscal.
- Não executado: CI hospedado, dashboard autenticado no smoke, worker real, expiração com relógio real entre hosts.
- Pendências: lease obrigatório em source-batches para SYNC_FEED (02B); QuotaReservation/AT-07 e rotas /api/v1 com proxy (02A); AT-04/06/07 pendentes; ADR 003/004/005 aguardam revisão; backup pré-01B no scratchpad (copiar para local durável se necessário); variável `request` sombreada em jobs.ts (cosmético).

## Fase 02A · abertura de consulta, cota e tíquete (2026-12-04)

Revisada por diff contra snapshot (pasta sem Git). Migrations 0001–0003 intactas (checksum conferido). Transporte só simulado (rfb.simulado.invalid); nenhum contato com a Receita.

- Migration 202612040004_cota_sync_estados aditiva: SyncRequest ganhou etaSeconds/errorCode/remoteOpenedAt e CHECKs de estado/coerência (legados DONE e PENDING admitidos; guarda aborta só com contagem). QuotaReservation com slot 1..4, outcome RESERVED/ACCEPTED/UNCERTAIN/REJECTED, suspendedUntil e índice único parcial por solicitação não rejeitada. Rollback manual no [ADR 006](../decisions/006-cota-abertura-rfb.md), testado.
- TS: /internal/v1/syncs (SyncRequest+Job SYNC_FEED maxAttempts 64 numa transação), visão composta, /quota, open-intent (advisory 727004 por bucket + lease; reserva antes do POST; sem espaço = COTA_ESGOTADA e job no próximo dia do fuso) e transition (tabela estado×outcome por UPDATE condicional; atraso 30..300 s; CONCLUIDA estacionada 47 h; 240 min = RFB_PROCESSAMENTO_EXCEDIDO). Lock 727005 por chave de idempotência.
- FastAPI: RfbClient com transporte injetado, simulador determinístico, modo real desligado (RfbRealDisabled/NotImplementedError), worker SYNC_FEED (ABRINDO reencontrado = ABERTURA_INCERTA sem POST), /api/v1/sincronizacoes (POST 202, GET local) com envelope {code,message,correlationId,retryable} e X-Correlation-Id; rotas legadas mantêm {"detail"}. httpx/httpcore em WARNING para não logar raiz/tíquete.
- Testes: test:db 61 (PostgreSQL real; AT-07 com barreira determinística e mutação sem lock reprovada); persistência sem banco 108; pytest 276. verify, qualidade e segurança aprovados e reexecutados na orquestração. Smoke em projeto descartável aprovado (202,202,429; timeout → ABERTURA_INCERTA e 1 POST após restart; ciclo até CONCLUIDA; proxy /api/v1 idêntico ao direto). cbs-local migrado após pg_dump e cópia isolada sem drift; /api/ready 200 com worker.
- Aceite: AT-07 `implementado` (syncs.db.test.mjs, test_sync_worker.py); AT-05/AT-06 pendentes. Evidência de software, não aprovação fiscal.
- Não executado: CI hospedado, workers reais concorrentes, virada do dia com relógio real, Receita real.
- Pendências externas: manual Receita Integra/ambiente autorizado, token/escopos, nomes de campos, fuso e reset da cota, limite 4/dia e política de 2 coletas, ABERTURA_INCERTA sem listagem (resolução manual).
- Pendências internas: 02B (download, lease obrigatório, conclusão do job estacionado, substitui DOWNLOAD_NAO_IMPLEMENTADO); JOB_ABANDONED pode deixar solicitação em ABRINDO sem job ativo; ADR 003–006 aguardam revisão; backups só no scratchpad.

## Fase 02B · download, schemas sintéticos e bruto privado (2026-12-04)

- Migration `202612050001_download_rfb` adiciona `SyncRequest.concludedAt`, acorda jobs `AGUARDA_DOWNLOAD` legados e exige a coluna na readiness. Backfill usa `updatedAt`; rollback manual foi exercitado. Decisão em [ADR 007](../decisions/007-download-rfb.md).
- Cliente autenticado obtém o link; `ObjectDownloader` usa transporte separado, HTTPS/allowlist/IP público, redirect bloqueado, ausência de token/cookie/User-Agent, expiração e limite de 5 MiB por padrão. 404 autentica reconsulta a situação e nunca abre nova consulta.
- Bruto content-addressed em volume privado do worker (`raw_data`), modos 0700/0600, escrita atômica e hash na leitura. `CBS_RAW_DIR` não é montado em API/web/persistência.
- Quatro schemas `sint-1` são gerados pelo Pydantic, fixados por SHA-256 e validados com manifesto adulterável. Hash oficial da Receita permanece PENDENTE. Campos extras são preservados; inválido/truncado recebe códigos estáveis.
- Promoção SYNC_FEED sem lease = `409 LEASE_REQUIRED`. Com lease, bruto/lote e término do job convergem numa transação; replay é idempotente. `DOWNLOAD_RETRY` usa 60..900 s e acumula `downloadTries`; após 48 h vira lacuna explícita.
- Testes: 402 pytest (incluindo AT-05/AT-06 e AT-19), 108 testes TypeScript sem banco e 73 testes PostgreSQL com migrations. Quatro feeds sintéticos, token ausente no servidor de objeto, 404, truncamento, cobertura de schema, lease e rollback exercitados.
- AT-05, AT-06 e AT-19 marcados como `implementado` no registro declarativo: evidência de software, não validação com Receita real.
- Gates finais: qualidade (402 pytest, 108 testes TS sem banco), segurança e 73 testes PostgreSQL aprovados. Docker local reconstruiu as 6 migrations, manteve `/api/ready` 200 e o worker iniciou com o volume privado em modo 0700.
- Não executado: CI hospedado, download da Receita real, confirmações oficiais dos schemas/allowlist/expiração e aceite fiscal.

## Fase 02C · fatos versionados e declaração de cobertura (2026-12-04)

Revisada por diff contra o snapshot (a pasta não tem Git). Migrations 0001–0005 intactas. Decisões no [ADR 008](../decisions/008-cobertura-fatos.md). Somente dados sintéticos e transporte simulado.

- A migration `202612050002_cobertura_fatos` é aditiva. Ela cria `RfbFactVersion` (fato = env/raiz/feed/chave/PA/métrica, `versionSeq`, `contentHash`, `originAt`/`originSource`, `knownAt` vindo do `clock_timestamp()` do banco) e `FeedCoverage` (declaração por lote com seq e `validFrom`/`validTo`, uma aberta por escopo, `COMPLETA` exige baseline e revisor). Ambas têm CHECKs e gatilhos append-only. O rollback manual `rollback-0006.sql` foi testado.
- `POST /internal/v1/source-batches` grava lote, fatos, declaração e conclusão do job numa transação sob o lock 727002 e o lease. Rejeições:
  - DUPLICATE_FACT_KEY, antes da transação;
  - COVERAGE_STALE, quando `basedOnSeq` difere da declaração aberta;
  - CLOCK_REGRESSION e ORIGIN_IN_FUTURE (tolerância de 300 s).

  O replay do mesmo SHA não grava fatos nem declaração. `GET /internal/v1/coverage/current` e `/evidence` usam lock compartilhado, `asOf = corte`, ordem determinística e limite de 2000 itens com marcador de truncamento.
- Schema local `sint-2`: PA, métrica por feed e `atualizadoEm` opcional (sem ele, a origem é `geradoEm`). A `sint-1` foi retirada; arquivo nesse formato é recusado e o lote sint-1 já promovido continua sem fatos (`LOTE_SEM_PA_METRICA`). O manifesto foi regenerado por `render_contracts()` e o oficial continua PENDENTE.
- O worker envia os fatos e a declaração calculada sobre a vigente. A ingestão nunca declara COMPLETA: sem baseline é `SEM_BASELINE`, com baseline é `CADEIA_NAO_VERIFICADA`. COVERAGE_STALE relê a declaração e tenta até 3 vezes antes de falhar o job como retentável. CLOCK_REGRESSION falha como retentável. DUPLICATE_FACT_KEY e ORIGIN_IN_FUTURE resultam em `DOWNLOAD_REJECTED`.
- `GET /api/v1/cobertura` exige sessão, aceita só `demo` e nunca chama a Receita. Devolve rfb, sap e combinado com situação, motivos, abrangência, evidência com hash e bloqueio. A visão no corte usa o maior `originAt` entre as versões com `knownAt <= corte`. Empate divergente é CONFLITO_VERSAO, e arquivo antigo tardio não vence. SAP é INDETERMINADA (03B), o combinado nunca é COMPLETA e o fechamento completo fica bloqueado. Erros: 401, 404 ESCOPO_SEM_SINCRONIZACAO, 422 (incluindo CORTE_FUTURO) e 503.
- Testes:
  - pytest 515 (eram 402);
  - TS sem banco 148 (eram 108);
  - PostgreSQL real 94 (eram 73).

  Uma regressão intencional precisou atualizar expectativas: a lista de migrations esperada em `migration.db.test.mjs` e a lista fixada de ATs em `harness/test_check_acceptance.py`. O teste de fato duplicado em `test_rfb_feeds.py` foi corrigido para copiar chave, PA e métrica juntos. Os gates qualidade e segurança foram aprovados.
- Smoke Docker:
  - cbs-local: backup via `pg_dump` em `/tmp/cbs-local-pre-02c.dump` (local temporário); depois a 0006 foi aplicada sobre os dados existentes, `/api/ready` respondeu 200 e a cobertura sem sessão, 401.
  - Projeto descartável `cbs-smoke02c` (removido no fim):
    - antes do download, 404/422/SEM_LOTE_PROMOVIDO;
    - depois do 1º download, `INDETERMINADA/SEM_BASELINE`, 2 fatos v1 e corte 1 ms antes do `knownAt` sem lote;
    - depois do 2º download, versões v2, declaração seq 2 aberta e seq 1 fechada;
    - UPDATE em fato recusado pelo gatilho.
- Aceite: AT-08 e AT-14 `implementado` (AT-14 só na camada de fatos: hash determinístico e diff por chave entre cortes; run do motor na 04A). É evidência de software, não aprovação fiscal.
- Não executado: CI hospedado, Receita real, schemas/hash/enums oficiais, validação fiscal da política de baseline. As lacunas derivam do estado atual da `SyncRequest` e não são versionadas no tempo.

## Fase 03A · leitura SAP em rascunho com staging sob lease (2026-12-05)

Revisada por diff contra o snapshot (a pasta não tem Git). Migrations 0001–0006 intactas. Decisões no [ADR 009](../decisions/009-leitura-sap-rascunho.md). Backend apenas, somente dados sintéticos; nenhuma UI, SAP real ou serviço externo.

- Dependências novas na API: `python-multipart`, `openpyxl` e `defusedxml` (com `et-xmlfile`), lock atualizado; `uv audit` sem vulnerabilidades.
- `PrivateStore` extraído do `RawStore` (API e testes do bruto RFB preservados). `SapRawStore` grava `sap/{ambiente}/{raiz}/{sha256}.{csv|xlsx}` no volume `sap_raw_data`, montado só em `api` e `sap-worker`. Regressão corrigida: o temporário usava só o PID, estável em contêiner, e um órfão bloquearia a gravação para sempre; agora tem sufixo único (`test_sap_rawstore.py`).
- Parser `sap-sint-1` (`cbs/sap_import.py`): CSV UTF-8 com BOM opcional em streaming; XLSX `read_only`, `data_only=False`, pré-checagem do ZIP (512 partes, 150 MiB, razão 200), sem DTD/entidade e sem macro. PA `AAAA-MM`, chave de 44 dígitos em texto, decimal pt-BR com até 2 casas. Fórmula, chave/CNPJ numérico no XLSX e cabeçalho ausente/ambíguo viram inconsistência com aba/linha/coluna/campo; sobreprecisão e sinal preservam o original e pedem revisão.
- Migration `202612050003_sap_rascunho` aditiva: `SapImportDraft` (identidade env/raiz/layout/sha/optionsSha256, estados RECEBIDO/VALIDADO/BLOQUEADO com CHECKs), `SapImportRow` e `SapImportIssue` append-only, e gatilho `Job_sap_draft_guard`. Rollback manual `rollback-0007.sql` testado.
- TS `/internal/v1/sap-drafts`: criação com job `SAP_IMPORT` na mesma transação (lock 727006, replay 200, 409 IDEMPOTENCY_CONFLICT), lotes com lease e fencing idempotentes por ordinal (409 STAGING_CONFLICT), finalização atômica com o job (409 STAGING_INCOMPLETE; o estado é decidido pelo servidor) e `/jobs/:id/complete` = 409 SAP_DRAFT_OPEN com rascunho aberto.
- API pública `/api/v1/importacoes` (POST 202, `/previa`, `/erros`) com sessão, somente `demo`, mapeamento na parte `contexto` do multipart. O multipart fica em memória; o corpo é limitado por Content-Length e pelo stream. Erros no envelope `{code,message,correlationId,retryable}`; nada expõe `rawRef`, opções ou nome do arquivo.
- Worker `sap-worker` (`cbs/sap_worker.py`): lease de 120 s com heartbeat durante a leitura e entre lotes; staging divergente entre tentativas = STAGING_DIVERGENTE sem retry; bruto ausente/adulterado = BRUTO_SAP_INDISPONIVEL retentável. Regressão evitada: lotes limitados também a 1,5 MiB, porque 500 linhas com células de 256 caracteres de controle passavam do corpo de 2 MiB da persistência e o job seria reclamado até JOB_ABANDONED (`test_staging_batches_respect_the_persistence_body_limit`).
- nginx: só `location = /api/v1/importacoes` tem `client_max_body_size 26m`, sem buffering do corpo e timeouts de 60 s. Desvio do plano (25 MiB): 26m comporta o envelope multipart; o arquivo continua limitado a 25 MiB pela FastAPI (smoke: 25 MiB+1 = 413 ARQUIVO_EXCEDE_LIMITE da API, 26 MiB+1 = 413 do nginx).
- Sem promoção: nenhum `SapImport` é criado e a cobertura SAP continua INDETERMINADA (teste no worker).
- Testes: pytest 611 (eram 515); TS sem banco 201 (eram 148); PostgreSQL real 111 (eram 94). A lista de ATs fixada em `harness/test_check_acceptance.py` foi atualizada antes do registro. Gates qualidade e segurança aprovados após as últimas edições.
- Smoke Docker: projeto descartável `cbs-smoke03a` (porta 18080, removido com `down -v`). Resultados: 7 serviços com a 0007 aplicada; `/api/ready` 200; CSV da fixture 202 → VALIDADO (4 aptas, total 2193.35); replay com o mesmo `importId`; XLSX com fórmula → BLOQUEADO com `FORMULA_EM_CAMPO_MAPEADO` em `Saidas!D2`; cross-origin 403; sem sessão 401. Volume SAP só em api/sap-worker, modos 0700/0600, uid 10001; sem chave/valor nos logs. O CI ganhou o passo de upload SAP no smoke. cbs-local: `pg_dump` em `/tmp/cbs-local-pre-03a.dump` (temporário), 0007 aplicada, `/api/ready` 200 e `sap-worker` rodando.
- Aceite: AT-02 e AT-03 `implementado` (evidência de software sobre layout sintético, não aceite fiscal). AT-04 (confirmação/promoção, 03B) e AT-21 (só a parcela de leitura) continuam pendentes.
- Não executado: CI hospedado, SAP real, UI.
- Pendências: layout SAP real, arredondamento e sinal com o Fiscal; 03B (confirmar, corrigir, substituir e promover); autorização por escopo (06A); UI de envio/prévia (05A); rascunho com job FAILED não é reprocessado pelo replay; retenção e expurgo do bruto SAP; ADR 009 aguarda revisão.

## Fase 03B · confirmação e promoção do lote SAP (registrada em 2026-12-05)

Implementada em sessão anterior e só registrada aqui, após reconferência de artefatos e gates. Decisões no [ADR 010](../decisions/010-promocao-sap.md); migration `202612050004_sap_promocao`.

- Contrato: `POST /api/v1/importacoes/{id}/confirmacoes` com `Idempotency-Key`, corpo estrito `{versaoPrevia, baseVersao, modo, controles, abrangencia}`; 409 para versão vencida e `BRUTO_JA_PROMOVIDO`, 422 para dados inválidos. `modo` = `SUBSTITUI` ou `COMPLEMENTA`. A abrangência declarada não é verificada, então a cobertura SAP nunca é COMPLETA.
- Testes: `sap-promocao.db.test.mjs` (PostgreSQL real), `sapLots.validation.test.mjs`, `test_confirmacoes_api.py`, `test_coverage_sap.py`.
- Aceite: AT-04 `implementado` (evidência de software sobre layout sintético, não aceite fiscal). AT-21 só na parcela de leitura/promoção.
- Verificado nesta retomada: `verify.py` (21 SPECs; 12 pendentes, 9 implementados, 0 validados), gates qualidade e segurança aprovados. Não reexecutados: `test:db` com Docker, smoke Docker, CI hospedado.
- Sem UI de confirmação; layout real e aprovação do Fiscal pendentes.

## Fase 04A-1 · motor puro de débitos, sem persistência, rota ou UI (2026-12-05)

Revisada por diff contra snapshot (pasta sem Git); só quatro arquivos novos. Decisões e premissas no [ADR 011](../decisions/011-motor-debitos.md).

- Arquivos: `apps/api/cbs/motor_debitos.py`, `apps/api/tests/test_motor_debitos.py` (48 testes), `apps/api/tests/fixtures_motor.py` (caso A–E do PRD §4.1, sintético) e o ADR 011. `reconcile.py`, `apps/persistence`, `harness/` e o registro de aceite não foram tocados.
- Motor: full outer join por (PA, natureza, modelo, origem, chave, métrica), 8 status, delta = SAP − RFB em `Decimal` (null sem comparação), ponte com unilaterais assinados (`efeitoPonte`) e não elegíveis à parte, hash SHA-256 do JSON canônico de manifesto + resultados.
- **Decisão do usuário (2026-12-05):** a regra N:1 de itens distintos é injetada em `manifesto.agregacao`, entra no hash e tem padrão desligado. Ela **não foi aprovada pelo Fiscal**. Sem a regra, mais de um item na identidade é `AMBIGUO`; `itemId` repetido é sempre `AMBIGUO`.
- Caso A–E: 5 grupos, 3 pares, 2 conciliados, 1 divergente, 2 unilaterais; SAP 235,10, RFB 250,00, ponte +0,10 +35,00 −50,00 = −14,90. É evidência de software, não aprovação fiscal.
- Recusas definidas pelo Build e sujeitas a revisão: item ou cobertura fora do PA do escopo, mesmo `itemId` em identidades distintas, cobertura repetida para um grupo.
- Testes: pytest 687 → 735. Quatro mutações deliberadas (somar repetido, inverter sinal, cobertura de um lado, N:1 sempre ligada) foram detectadas. `verify.py`, gates qualidade e segurança aprovados, reexecutados na orquestração.
- Não executado: `test:db`, smoke Docker e CI (sem migration nem integração alterada).
- AT-09, AT-10 e AT-21 seguem pendentes. Faltam run persistido com publicação atômica, rotas `/api/v1/conciliacoes` e `/api/v1/resultados/{id}`, ponteiro da linha SAP e a pista de competência para chave em outro PA.
- Pendências: regra de sinal/estorno (negativos são comparados como vieram); ligação com a cobertura real de `cbs/coverage.py`; revisão do Fiscal das premissas (métrica, N:1, tolerância, sinal do unilateral); ADR 011 aguarda revisão.

## Fase 04A-2a · run persistido do motor de débitos e rotas de conciliação (2026-12-05)

Revisada por diff contra snapshot (pasta sem Git). Decisões no [ADR 012](../decisions/012-run-conciliacao.md); migration `202612050005_conciliacao_run` (aditiva). Somente dados sintéticos; nenhum contato externo.

- Fronteira: a FastAPI (`cbs/conciliacao.py`) valida a evidência na forma do `Entrada` (+ `evidenciaTipo = SINTETICA_SOFTWARE`, até 5000 itens/grupos por lado), executa o motor e calcula `inputSha256` e `runKey = sha256({manifesto, inputSha256})`. O TS (`src/reconciliation.ts`) só confere estrutura e coerência mecânica e grava numa transação sob o lock 727007 + UNIQUE (environment, baseCnpj, runKeySha256). Mesmo conteúdo = 200; novo = 201; mesmo runKey com outro hash = 409 `RUN_CONFLICT`.
- Rotas: `POST /api/v1/conciliacoes` e `GET /api/v1/conciliacoes/{id}/resultados` (limit 1..500; cursor opaco; adulterado ou de outro run = 400 `CURSOR_INVALID`; outro escopo = 404 `CONCILIACAO_NAO_ENCONTRADA`). Só `demo`; toda resposta traz `aprovacaoFiscal = NAO_APROVADA` e `evidencia {tipo, coberturaOrigem = INJETADA, rfb, sap}`. Desvio declarado: 201/200 síncrono em vez de 202 (contrato §5).
- Dados: `ReconciliationRun` e `ReconciliationFinding` (dinheiro `NUMERIC(24,2)` anulável, sem CHECK de sinal; CHECK delta = sap − rfb), append-only, completude deferida. `rollback-0009.sql` testado (apaga os runs). A readiness exige as tabelas novas.
- Testes: pytest 735 → 782; TS sem banco 208 → 262; `test:db` 130 → 145 (concorrência 2/20 = 1 run, atomicidade, keyset com 1300 resultados). Vetor A–E compartilhado Python↔TS. Mutações detectadas: sem lock, sem UNIQUE, TS aceitando ou recalculando `findingCount`, cursor sem hash.
- Verificação na orquestração: `verify.py`, gates qualidade (782 pytest, 262 TS) e segurança reexecutados e aprovados. `test:db` e o smoke Docker foram executados pelo Build (projeto descartável `cbs-smoke04a2a`, `down -v`: ready 200, POST 201 e depois 200, GET em 3 páginas, cursor adulterado 400, `producao` 422, corpo > 1 MiB = 413 do nginx) e **não foram reexecutados** na orquestração. cbs-local: `pg_dump` temporário no scratchpad, 0008 e 0009 aplicadas (a base estava em 0007), `/api/ready` 200.
- Aceite: AT-09, AT-10 e AT-21 seguem pendentes; AT-14 inalterado. Evidência de software, não aprovação fiscal.
- Pendências: nginx limita `/api/v1/conciliacoes` a 1 MiB (~3000 itens típicos por lado) e precisa de decisão; `GET /api/v1/resultados/{id}`, ponteiro SAP, pista de competência e adaptador sobre `SapFact`/`RfbFactVersion` com cobertura real (04A-2b); sinal/estorno; autorização por empresa (06A); smoke de conciliação no CI; ADR 012 aguarda revisão; CI hospedado não executado.

## Fase 04A-2b (parcial) · detalhe do resultado, limite do nginx e keyset sob volume (2026-12-05)

- `GET /api/v1/resultados/{id}?environment&baseCnpj`: o id é o UUID público do finding, incluído nos itens da lista. O detalhe traz `linhasRfb`/`linhasSap` `{itemId, valor}` copiadas da composição e `rastreabilidade = ITEM_ID_INJETADO`, sem ponteiro JSON. Não expõe hashes de manifesto, entrada ou runKey. Id inexistente e outro escopo recebem o mesmo 404 `RESULTADO_NAO_ENCONTRADO`. Rota interna só leitura `/internal/v1/reconciliation-findings/:id` (uma query por PK com JOIN no run).
- `criar()` roda motor e hashes em `run_in_threadpool`, com teste que falha sem isso.
- nginx: 10m só em `location = /api/v1/conciliacoes` (45 s de leitura/envio, sem buffer de requisição). `/api/` segue com 1m e as importações com 26m. Pior caso medido: 6,97 MiB compacto, 8,98 MiB indentado; 201 em 1,27 s pelo nginx.
- Keyset com 50 mil resultados: Index Scan em `runId_ordinal_key`, 501 linhas, 29 buffers, p95 4,6 ms por página, no máximo 2 queries por request. Detalhe: Index Scan na PK. Sem migration nova.
- Smoke `harness/smoke_conciliacao.py` (stdlib) adicionado ao job smoke do CI. Testes: pytest 782 → 799; TS sem banco 262 → 271; `test:db` 145 → 151.
- Verificação: `verify.py`, gates qualidade e segurança reexecutados na orquestração e aprovados. `test:db` e o smoke em `cbs-smoke04a2b` (`down -v`) foram executados pelo Build, não reexecutados. cbs-local reconstruído, `/api/ready` 200.
- Não executado: CI hospedado. ADR 012 editada (contrato da rota e limite do nginx) e aguarda revisão.
- Pendências: ponteiro SAP real e adaptador `SapFact`/`RfbFactVersion`; AT-10; sinal/estorno; 06A; aprovação fiscal (`NAO_APROVADA`). O projeto compose órfão `cbs-smoke03b` não foi removido (o classificador negou o `down -v`).

## Fases 05C–05E e 06C · interface operacional, somente frontend (2026-12-05)

- Escopo: só `apps/web` e documentação. Sem mudança em API, persistência, Prisma ou banco; sem dependência nova. Chamadas apenas same-origin em `/api`. Snapshot anterior em `/tmp/cbs-web-pre-ui` (temporário).
- SPECs novas (critérios todos `- [ ]`, sem AT novo, apenas RF/AT já existentes): [05C](../specs/SPEC-05C-shell-e-navegacao.md), [05D](../specs/SPEC-05D-conciliacoes-e-relatorios.md), [05E](../specs/SPEC-05E-configuracoes.md), [06C](../specs/SPEC-06C-perfis-na-interface.md). O inventário fixado em `harness/test_verify.py` passou de 17 para 21 SPECs (só essa constante mudou); `harness/gate.py` não foi editado.
- Rotas: `/conciliacoes`, `/relatorios`, `/configuracoes/{empresas,chaves,usuarios,sistema}`; `/` → `/conciliacoes`; `/empresas` e `/usuarios` redirecionam para `/configuracoes/*` preservando a query; rota desconhecida = 404 da SPA. Shell com sidebar (≥1024 px), drawer modal no celular (foco preso, Esc e retorno de foco) e barra de contexto (recolhida em `<details>` em 390 px).
- Estado na URL: situação, busca, página e documento aberto (`doc`) são canônicos na query; valores inválidos são normalizados. A chave na URL só é aceitável com dados sintéticos e precisa de revisão antes de dados reais.
- Dinheiro: centavos em `bigint` com formatação pt-BR feita à mão (`lib/money.ts`); nenhum `Number`, `parseFloat` ou `toFixed` em valor monetário (grep limpo).
- Conciliações: `/api/demo/dashboard` exibido sempre como Demonstração, com ponte Receita → SAP verificada em centavos. Relatórios: cobertura real em `/api/v1/cobertura` com o escopo da fixture da demo; o catálogo mostra os relatórios indisponíveis e a SPEC de que dependem.
- RBAC na interface é só conveniência: o OPERADOR não vê chaves nem usuários e não cria empresa. O backend continua como autoridade e responde 403, confirmado no smoke.
- CSP: o zod 4.6 testa `new Function` ao construir schemas, o que violava `default-src 'self'`. Correção: `z.config({ jitless: true })` em `lib/zod-config.ts`, que é o primeiro import de `main.tsx`.
- Tabela do shadcn: removido o `overflow-x-auto` interno (scroll aninhado, sem foco nem rótulo). Quem rola é uma região externa com `role=region`, rótulo e `tabIndex=0`. Grids usam `minmax(0,1fr)` contra overflow em 390 px.
- Higiene: removido `.github/skills/ui-ux-pro-max/scripts/__pycache__`, que reprovava o verify e indica execução de um script vendorizado.
- Testes: `npm test -w @cbs/web` com `node --test` e remoção de tipos do Node 24, sem dependência: 37/37. `npm run build:web` ok. `verify.py` aprovado (21 SPECs; ATs 13 pendentes, 8 implementados, 0 validados). Gates qualidade (pytest 611) e segurança (0 achados, 0 vulnerabilidades) aprovados após as últimas edições.
- Smoke Docker: projeto descartável `cbs-smokeui` (porta 18081, removido com `down -v`). Resultados:
  - smoke do CI aprovado: ready 200; demo sem sessão 401; totais 2123.45/2193.35;
  - OPERADOR recebe 403 em chaves, usuários e criação de empresa, e 200 na listagem de empresas;
  - cobertura: 404 `ESCOPO_SEM_SINCRONIZACAO` antes da sincronização; depois, 200 com RFB, SAP e combinado INDETERMINADA e fechamento bloqueado.
  O cbs-local foi reconstruído (web), com `/api/ready` 200 e as rotas da SPA em 200.
- Revisão visual em 1440/768/390 px via Chrome headless (CDP), com capturas em `/tmp/cbs-ui-shots` (temporárias). Corrigidos durante a revisão:
  - overflow em 390 px;
  - foco ao navegar pelo drawer;
  - chave do documento sobrepondo as colunas de valores (herdava `whitespace-nowrap`);
  - rolagem da tabela com o detalhe aberto.
  Também foi trocada a alegação "Trilha de auditoria" do login, porque a auditoria ainda não existe.
- Pendências:
  - axe e e2e Playwright não fazem parte dos gates;
  - `npm test -w @cbs/web` não está no `gate.py` e precisa de OK para entrar;
  - revisão no Figma pendente, porque o MCP estava indisponível;
  - aceite fiscal dos rótulos;
  - login com restyle apenas, sem retorno à rota após o login;
  - AT-01 e AT-20 continuam pendentes.

## Refino visual S1–S7 das telas 05C–05E/06C, somente frontend (2026-12-05)

- Escopo: só `apps/web` e documentação; sem API, Prisma, banco ou dependência nova. Layout atual evoluído, sem reversão. Snapshot anterior em `/tmp/cbs-web-pre-s1s7` (temporário).
- Decisões:
  - Barra de contexto sem leitura de cobertura: badge neutro "Não verificada" (`contextCoverageLabel()`), link para `/relatorios` (oculto na própria rota). A flag da fixture `coberturaSimuladaCompleta` não é mais lida pela UI (grep: só `lib/demo.ts`). Sticky só ≥1024 px. A altura vai para `--contextbar-h` via ResizeObserver; `scroll-padding-top` e o `top` do detalhe somam topbar + barra.
  - Chave em uma linha no desktop: `abbreviateKey` 6 + … + 16 (texto visual `aria-hidden`, chave completa em `sr-only` e `title`). No celular, chave completa em duas metades (`splitKey` + `<wbr>`). No detalhe, completa com `break-all`. A busca casa trechos da parte elidida sem destacá-los.
  - Exportação e relatórios indisponíveis viram texto/selo estático com a SPEC dependente, fora da ordem de Tab (0 `aria-disabled` e 0 `cursor-not-allowed` nas rotas).
  - Vazio distinto: `emptyKind` separa demo sem documentos (sem ação) de filtro sem resultado (descreve os filtros e oferece limpar). Usuários vazio tem estado próprio. Estados embutidos ficam alinhados ao recuo do painel, não centralizados.
  - Tokens: `--gutter` (16/20 px), raios surface/control 6, chip 4, hair 2, `--folha-2`, `--tinta-2`, `--regua-demo`. `cn()` passou a usar `extendTailwindMerge` com esses tokens: sem isso `p-0` não anulava `p-gutter` e a tabela ficava 20 px recuada em relação ao título (teste `test/utils.test.ts`).
  - Sistema: pendências em `<details>` fechado com contagem ("· 11"); última linha sem borda dupla.
- Medido (Chrome headless/CDP, stack descartável, fixtures sintéticas; antes → depois):
  - topo do painel Documentos: 527 → 394 px em 1440 (alvo do plano ≤ 340 **não atingido**; resumo, ponte e nota do motor foram mantidos visíveis); 731 → 540 em 768 (≤ 560); 920 → 735 em 390.
  - barra de contexto em 1440: 56 px/2 níveis → 45 px em uma linha; linha da tabela 76 → 45 px; chave 1 linha.
  - raio de superfícies 2 → 6 px; filetes do detalhe com largura do `dl` (sem vão); `?q=zzz` passou de 2 para 1 região `status`.
  - teclado: skip link primeiro; abrir detalhe foca o título e fechar devolve ao botão da linha (1440 e 390); drawer abre com foco no fechar e Esc devolve ao menu; `summary` abre com Enter; filtros persistem na URL após recarga; foco não fica sob a barra sticky.
- Verificação: `npm test -w @cbs/web` 44/44; `npm run build:web` ok; `verify.py` aprovado; gates qualidade e segurança aprovados. Smoke do CI em projeto descartável `cbs-s1s7` (porta 18082, `down -v`): ready, 401, bootstrap, register, `conciliado == 2`, 03A VALIDADO, 26 MB → 413. cbs-local reconstruído (web) com `/api/ready` 200.
- Pendências: aceite do Fiscal para "Não verificada" e para os segmentos visíveis da chave (6+16); axe e e2e fora dos gates; `npm test -w @cbs/web` fora do `gate.py`; legenda do gráfico (`chart.tsx`) mantém `rounded-[2px]` do vendor.

## Refino UI A1+C1 · nota do motor e contraste do placeholder, somente frontend (2026-12-05)

- Escopo: `apps/web` (`pages/reconciliations/summary.tsx`, `index.tsx`, `components/ui/input.tsx`) e documentação. Sem API, banco ou dependência nova.
- A nota do motor saiu da faixa de resumo e virou rodapé do painel Documentos (`border-t border-regua`, sem caixa). A ponte passou a `py-2`. O placeholder usa `text-muted-foreground` em vez de `#6b7b8d` (4,34:1 → 6,34:1).
- Medido (Chromium headless via CDP, stack descartável `cbs-uimeasure` com `down -v`, dados sintéticos): topo do card Documentos em 1440 ≈ 342 px (antes 394; meta 340) e título em 354 px; `scrollWidth == clientWidth` em 390/768/1440; placeholder computado `rgb(80, 97, 118)`; sem linha dupla entre tabela e nota.
- Achado P3: em 1440, o filtro "Cobertura pendente" quebra para uma segunda linha.
- Gates: `npm test -w @cbs/web` 44/44, build, `verify.py`, qualidade e segurança aprovados. `npm test -w @cbs/web` entrou no gate de qualidade (`harness/gate.py`) com OK do usuário.
- Não executado: Lighthouse (LCP/CLS), os quatro estados, foco por teclado e reduced-motion; capturas em 390/768 não revistas. O MCP `chrome-devtools` continua sem Chrome; a medição usou o Chromium do Playwright em cache via script CDP no scratchpad.
- Atenção: rodar `search.py` do `ui-ux-pro-max` cria `__pycache__` e reprova o `verify.py`.

## Refino UI F1–F3 · performance, limpeza e retorno de rota, somente frontend (2026-12-05)

Sem API, banco ou dependência nova. Medições do Build via CDP no Chromium headless do Playwright, em stacks descartáveis com `down -v`; os números abaixo são do Build e não foram remedidos na orquestração. Gates reexecutados na orquestração: `npm test -w @cbs/web` 57/57, persistência 271/271, qualidade e segurança aprovados; `cbs-local` reconstruído (web), `/api/ready` 200.

- **F1 Performance:** Recharts saiu do chunk de conciliações via `React.lazy` (`status-chart-lazy.tsx`: boundary local, Suspense e altura de 200 px). Chunk `reconciliations` 440,5 → 66,8 kB (129 → 19 kB gzip); `status-chart` 374 kB carrega só com o painel. Transferência de `/conciliacoes` 915 → 301 kB; LCP em rede lenta 5,2 → 1,6 s; CLS e overflow sem mudança. nginx: `/assets/` com gzip, `immutable` e `try_files =404`; `/` com `no-cache`; headers de segurança repetidos em cada location; `/api` inalterado. Falha simulada do chunk mostra "Gráfico indisponível" na mesma altura. Mudança de comportamento: asset com hash antigo devolve 404 em vez de `index.html`.
- **F2 (parcial):** `chart.tsx` de 373 para 96 linhas (remove a pendência da legenda `rounded-[2px]`); busca com `name="q"` e placeholder "Buscar trecho da chave…". **P-F2-1 aberta:** em 1440 os 6 chips de situação seguem em 2 linhas (744 px contra 710 px úteis; com `px-2` + `gap-1` ainda faltam 0,12 px). Exige decisão: encurtar o rótulo "Cobertura pendente", ocultar chip com contagem 0, token tipográfico (U3), aceitar ou mexer na coluna lateral de 360 px.
- **F3 Retorno de rota:** destino em memória de módulo (`lib/return-path.ts`), allowlist derivada de `PAGES`, sem `?next=` e sem storage; em `/conciliacoes` só `situacao` e `pagina`. Testes com entradas hostis (`//evil`, `https://`, `\\`, `javascript:`, `%2f%2f`, CRLF). No navegador: deep link, 401 no meio da sessão, logout, open redirect bloqueado e sem laço em `/login`.
- Não executado: Lighthouse, axe, teclado completo, reduced-motion, MCP `chrome-devtools` (sem Chrome), revisão pelo Planner após o Build.
- Pendências: P-F2-1; recarregar em `/login` perde o destino; `registerFirstAdmin` não chama `forgetReturnPath()`; chunk `index` de ~400 kB como candidato a fatia futura.

## Adaptação das specs ao contrato oficial da Receita (2026-12-06)

Somente documentação e o contador do `harness/test_verify.py` (21 → 22 SPECs). Sem alteração em `apps/`.

- Fonte governante da integração: [api-rfb](../specs/referencias/api-rfb/00-indice.md) (18 páginas, consulta de 06/12/2026). O `api-receita.md` foi removido por outra sessão. O mapa de normalização das métricas foi recuperado em `contratos-do-projeto.md`, e os 9 links quebrados foram reapontados para o índice do pacote.
- Diagnóstico: o formato implementado até a 02C (`sint-2`, plano, PA `AAAA-MM`) difere do oficial (aninhado, PA `MM/AAAA`, `ni` numérico, `niConsumidor` obrigatório, `atualizacao` por item, schemas Draft 2020-12 v1.0.0). O provedor de token real não existe (oficial: `POST /token`, 1 h, 2 tokens/h). O sistema só integra com a API real depois da 02D.
- Nova [SPEC 02D](../specs/SPEC-02D-contrato-oficial.md) (parser oficial, schemas fixados por hash, token real desligado por padrão, mapa de erros HTTP, fixtures no formato oficial). Não bloqueia a demonstração sintética da 04A/05A; bloqueia run sobre formato oficial, a 04B/04C no formato real e a 06B.
- Notas nas SPECs 02A/02B/02C (evidência vale só para o formato sintético), dicionários oficiais de `origem`/`documento` na 04A (deixam de ser pendência; permanecem com o Fiscal as origens comparadas e o sinal de devolução/cancelamento), critérios oficiais na 04B/04C, itens a homologar na 06B e divergências de DARF na 07 (CNPJ de 14 dígitos contra exemplo de 8; `dataMaximaPagamento` contra `dataVencimento`). BND e PRD apontam o pacote. Conformidade em `aceite-e-operacao.md`.
- Decisões do usuário: executar a 02D; `ni` numérico no arquivo oficial (o alfanumérico fica só na camada SAP); lotes `sint-2` já promovidos permanecem legíveis, sem apagar.
- Verificação: `verify.py` (22 SPECs, 108 documentos), `test_verify.py`, gates qualidade e segurança aprovados.

### Pendências objetivas (não resolvidas nesta fatia)

- Prefixo de rotas: decidido no ADR 003 (resolvido na 01A).
- Quota Receita: QuotaReservation e reserva atômica implementadas na 02A (AT-07 implementado; fuso/limite pendentes de homologação).
- P1 · Autenticação/autorização corporativa (06A, AT-15) pendente. O modo local não substitui SSO nem auditoria.
- P1 · Testes e2e de navegador e testes contra PostgreSQL com migrations reais não existem nos gates; os ATs continuam pendentes.
- P1 · Produto de reconciliação (04A em diante) ainda não implementado; a demo atual não equivale ao motor da SPEC.
- P2 · Fontes externas vigentes: manual Receita Integra e ambiente autorizado não confirmados (ver [Receita](../research/RECEITA.md)).
- P2 · Licença do template Figma Community e do upstream `figma/mcp-server-guide` não confirmadas. Nenhum asset original incorporado.
- P2 · Hook Copilot sem fail-closed. A detecção fiscal textual não reconhece CNPJ alfanumérico nem identificadores fragmentados.

## Próxima fatia

Concluir as pendências de editor da fase 00, revisar ADRs 003–012 e validar com o Fiscal a política de baseline da 02C, o layout SAP e as premissas do motor (N:1, tolerância, sinal). Seguir para a 04A-2b: `GET /api/v1/resultados/{id}` com ponteiro da linha SAP, adaptador sobre `RfbFactVersion`, `SapFact` e `coverage.assess`, e pista de competência (AT-10). Ela depende de decisões do Fiscal sobre natureza/modelo/origem, sinal/estorno (CHECK `amount >= 0` em `SapFact`) e critério de cobertura COMPLETA. Dependências externas: manual Receita Integra vigente, schemas/host oficial e ambiente autorizado; exportações SAP sanitizadas, layout real e aprovação do Fiscal.

Ao retomar, registrar fase, alteração revisada, teste observado, decisão/referência e pendência objetiva. Não registrar segredos, CNPJs de cliente, payloads reais ou conteúdo de conversas.

## Harness · camada de Frontend e UI/UX (2026-12-05)

Sem alteração em `apps/`, `contracts/` ou `fixtures/`; sem agentes novos; modelos preservados. Detalhes, matriz e limitações em [FRONTEND-HARNESS.md](../research/FRONTEND-HARNESS.md).

- Novo [DESIGN.md](../../DESIGN.md) (referência visual central, derivado do código); `harness/check_design.py` mantém os 39 tokens em sincronia com `index.css` e valida MCPs fixados, sem segredo e agentes ligados ao fluxo. Entrou no preflight e no gate de qualidade.
- Skills novas: `frontend-ux-cbs` (roteador U0–U3), `design-motion-principles` (íntegra) e `design-taste-frontend` (reduzida: sem `assets/` e `scripts/`, hook `Stop` removido, `disable-model-invocation`). Awesome Claude Design como catálogo sob demanda. Manifesto com `prunedPaths`, `mcpServers` e `browserExtensions`.
- MCPs em `.mcp.json` e `.vscode/mcp.json`: `shadcn@4.24.1`, `chrome-devtools-mcp@1.15.0` (isolado, sem telemetria) e `21st` (sucessor do Magic; chave em `API_KEY_21ST`). A lista `tools:` do agente não filtra MCP no Claude Code 2.1.81; a restrição real é `permissions.deny` em `.claude/settings.json`.
- Validado: `claude agents` (4 agentes/modelos), `claude mcp list` (shadcn e chrome-devtools conectados; 21st exige chave), `build` com deny efetivo, roteamento do Orquestrador (U2) e descoberta das skills; gates qualidade e seguranca aprovados.
- Roteador automático: `harness/skill-router.mjs` + hook `UserPromptSubmit` e `PreToolUse` em `apps/web` (testes em `test_claude_hooks.mjs`, prova ponta a ponta no CLI 2.1.81 com hook em string). O CLI 2.1.81 do terminal ignora `args` dos hooks do projeto (exigem 2.1.295+), então nele nenhum hook do projeto roda.
- **Pendente**: inspeção real de página com `chrome-devtools` (sem Chrome na máquina); autenticação do 21st; instalação manual do Design.md Chrome; confirmar os perfis Copilot no VS Code; hooks no editor.

## SPEC 02D · contrato oficial da Receita e token real desligado (2026-12-07)

Executada em 4 sub-fatias, com decisões D1–D13 no [ADR 013](../decisions/013-contrato-oficial-rfb.md). **O sistema não está conectado à Receita real**: o modo real continua desligado por padrão e nada foi homologado; nenhuma aprovação fiscal decorre desta fase.

- **02D-1 · erros HTTP e token.** `RealTokenProvider` (client credentials, Basic, sem scope, validade `min(expires_in,3600)` com margem de 60 s, token só em memória); orçamento de 2 tokens/h deslizante e uma renovação em voo em `RfbTokenReservation` (lock 727008); `TokenError(code, retryable)` substitui `NotImplementedError`. Modo real falha na partida citando só o nome da variável (D3). Mapa HTTP de abertura, situação e link com `codigoErro` saneado em `SyncRequest.remoteErrorCode` (D6). Worker só reclama jobs do seu ambiente (D1). Migration `202612070001_rfb_token_erros` + `rollback-0010.sql`.
- **02D-2 · schemas e parser.** Quatro schemas oficiais baixados de `docs.receitafederal.gov.br` em 07/12/2026 (documento público, sem credencial), copiados byte a byte em `contracts/schemas/rfb/oficial` com manifesto e SHA-256 também fixados no código (`rfb-1.0.0.<sha12>`). Parser puro `apps/api/cbs/rfb_oficial.py` (Draft 2020-12, FormatChecker com `rfc3339-validator`, Decimal, sem `$ref` remota, revalidação `[0-9]`, JSON Pointer seguro). Dependências novas: `jsonschema` 4.26.0 e `rfc3339-validator` 0.1.4. Omissão de zeros (D9) confirmada nos bytes das páginas de débito e crédito.
- **02D-3 · persistência.** Migration `202612070002_fatos_oficiais` aditiva (itemKey 128, forma oficial com CHECK tudo-ou-nada e itemKey = identidade `of1`, métricas superconjunto, `rejectionPath`/`rejectedSha256`), `rollback-0011.sql` aborta com fato oficial. Rota de lote aceita até 20.000 itens, 12 MiB, transação 30 s (cliente 45 s), inserção em blocos de 1.000. Evidência de cobertura sint-2 comparada byte a byte antes/depois da 0011.
- **02D-4 · virada.** Gerador e schemas sint-2 removidos (fixtures antigas em `fixtures/rfb-objetos/legado-sint{1,2}` só como recusa); worker com parser oficial, forma oficial do fato, `heartbeat_job(lease,120)` e rejeição com caminho e hash; transição nova `LOCAL_REJECTED` (D11, sem HTTP nem cota). Simulador no formato oficial, raízes `99900001..99900012`. UI U0 (raiz de 8 dígitos). `harness/smoke_rfb.py` no CI.
- **Resultados reais:** pytest 903; persistência sem banco 298/298; `test:db` 179/179 (PostgreSQL real); `npm test -w @cbs/web` 167/167; `verify.py` e gates qualidade e segurança aprovados na rodada final (durante a 02D-4 o gate de qualidade chegou a reprovar só por arquivos do fluxo paralelo de frontend, já resolvidos por ele). Smoke em `cbs-smoke02d` (porta 18083, `down -v`): 4 feeds `99900001` até SUCCEEDED com lotes `rfb-1.0.0.*`, cobertura 200 nos quatro, raiz alfanumérica 422, `99900008` em ERRO com `remoteErrorCode`, logs sem URL assinada/token. `cbs-local`: dump `/tmp/cbs-local-pre-02d.dump` (93.850 bytes, temporário), migrations 0010/0011 aplicadas, `/api/ready` 200, contagem+md5 de SourceBatch/SourceBatchItem/RfbFactVersion/FeedCoverage idênticos (as quatro tabelas estavam vazias); nenhum job sint-2 em voo virou lacuna.
- **Divergência registrada:** o exemplo publicado de pagamentos (e a tabela da página) traz `vencimento` RAD como date; o schema exige date-time e o exemplo falha com FormatChecker. O schema prevalece; critério 1 da SPEC não marcado. Confirmar na 06B.
- **Desvios:** o web não foi reconstruído no smoke nem no `cbs-local` porque o build do web falhava no `tsc` por trabalho em andamento do fluxo paralelo de frontend; usada a imagem web existente (só a borda nginx). A política AT-19 muda no contrato fechado: campo extra isola o lote (bruto guardado).
- **Pendências (06B):** formato e escopos do token; hosts reais de API, token e objeto; egress do worker; fuso e horário do reinício da cota; limites de tamanho e de fatos; vencimento RAD; um token por processo (2/h limita a 2 workers reais).

## SPEC 05G · painel de análise de `/conciliacoes` e menu retrátil (2026-12-07)

Frontend U3 por decisão do usuário ([SPEC-05G](../specs/SPEC-05G-painel-analise-conciliacoes.md)); DESIGN.md atualizado antes do código. Sem API, contrato ou dependência nova; URL (`situacao`, `q`, `pagina`, `doc`) e `GET /api/demo/dashboard` inalterados.

- **Decisões:** tokens `--analise-*` só em `[data-painel="analise"]` (o `--primary` global segue `#3e6ae0`); `shadow-card` só em `pages/reconciliations/`; sem raio novo; `--regua-demo` e `DemoFrame` removidos, selo de Demonstração sólido em todo o app; pendente usa `Clock`; nenhuma borda tracejada; `/conciliacoes` sem barra de contexto superior (faixa fixa ≥1024 px + card "Contexto e filtros"); menu lateral claro, recolhido por padrão, expandido sobre o conteúdo por hover (120/250 ms) ou foco visível, Esc dispensa, sem botão, sem `localStorage`, sem dica flutuante (`lib/nav-hover.ts`; `nav-pref.ts` e `rail-tip.tsx` excluídos).
- **Resultados reais:** antes da implementação 146 testes, 19 falhas (as novas); depois `npm test -w @cbs/web` 167/167, `build:web`, `check_design` (50 tokens), `verify.py` (23 SPECs), `test_verify` 8/8, gates qualidade e segurança aprovados. Inspeção em loopback (mock Node 127.0.0.1:4175, fixtures sintéticos, Chromium do cache do Playwright; MCP chrome-devtools sem Chrome): sem rolagem horizontal em 390/768/1024/1280/1440/1536 e em zoom 200%; linhas de 56 px; ponte fecha; menu com `main` e ícones idênticos aberto/fechado (x = 36, alvo 44 px), passagem rápida não abre, Esc não reabre com ponteiro parado nem com Tab dentro, Enter leva o foco ao `main`, toque navega sem expandir, reduced-motion sem transição; detalhe, chips, busca, doc inexistente e retorno de foco funcionando; faixa fixa em `top: 56` com `--contextbar-h` 88 px; borda em `forced-colors`, sombra zerada na impressão.
- **Pendências:** revisão do Fiscal (rótulos e diferença) e licença comercial do template (critérios da SPEC não marcados); auditoria axe/Lighthouse não executada (sem axe-core e sem Chrome para o MCP); a busca sem borda depende de `shadow-card` como contorno (WCAG 1.4.11 a revisar); o ícone `CircleDashed` da cobertura na barra de contexto das outras rotas fiscais permanece (fora do escopo pedido); revisão do Planner pendente.
- **Rodada única de correção (2026-12-07):** detalhe lateral só ≥1720 px (abaixo fica acima da lista); células 16 px só ≥1360; ponte em grade só ≥1360, `Alert` de erro antes do gráfico quando não fecha, sem documentos só a lista, gráfico não montado <640 px (o Recharts escondido avisava largura 0) e eixo "Pendente"; `CircleDashed` → `ShieldQuestion` (zero `Dashed|Dotted|strokeDasharray` em todo o `src`, inclusive `pages/sync`); "Sem par" mostra "Não verificado" com cobertura incompleta ou pendente (`unpairedValue`); cards "Receita"/"SAP" com selo "Débito apurado" e "Por situação"; card de contexto só PA/Métrica/Cobertura (Ambiente/Raiz/PA/Corte na faixa, visível em todas as larguras, filete inferior quando fixa); Esc recolhe sem animação; chip pressionado com borda de 3 px e item ativo em `Highlight` em `forced-colors`; Recharts sem `accessibilityLayer` (SVGs focáveis sem foco visível saíram da ordem de Tab); justificativa WCAG 1.4.11 da busca no DESIGN.md. Testes: RED com 5 falhas novas + 2 de achados do navegador, depois 175/175; `build:web`, `check_design`, `verify.py`, gates qualidade e segurança aprovados. Navegador (mock 127.0.0.1:4175): região da tabela `scrollWidth == clientWidth` em 768/1024/1280/1440, 1280/1440/1536/1720 com detalhe; nenhum estilo tracejado computado; estados pendente, não fecha, vazio, erro 500 e carregando exercitados; contraste computado ≥4,66:1 (Detalhes e Ver cobertura real 4,66). Capturas em `/tmp/cbs-ui-05g/shots-final/` (temporárias).
- **Pendências P3 registradas (não aplicadas):** rótulos do menu somem logo no início do fechamento; Esc seguido de troca de janela pode reabrir o menu; `inputMode="numeric"` na busca (anterior à 05G). Auditoria axe/Lighthouse segue não executada.


## Fechamento conjunto 02D + 05G (2026-12-07)

- O orquestrador do frontend foi interrompido por limite de uso depois da rodada de correção; a retomada conferiu o conjunto sem novo ciclo de revisão. Hooks, permissões e agentes sem alteração.
- Gates sobre o conjunto: qualidade (903 pytest, 298 persistência sem banco, 175 web) e segurança aprovados. `test:db` não foi reexecutado após a 02D.
- `cbs-local` reconstruído (inclusive web), `/api/ready` 200.
- Inspeção em stack descartável `cbs-shot` (`down -v`), Chromium headless via CDP, dados sintéticos: `/conciliacoes` em 1440 e 390 sem rolagem horizontal, nenhum elemento tracejado/pontilhado, sem erro de console; menu expande no hover sem deslocar o conteúdo; `/sincronizacoes` com raiz padrão 00123456. Não inspecionados nesta retomada: 768 px, teclado no menu, detalhe do documento, axe/Lighthouse.
- Observado: ambiente, raiz e PA se repetem entre a coluna de resumo, a barra de contexto e o card de filtros (candidato a ajuste).
- O snapshot `/tmp/cbs-pre-02d` não existe mais (limpeza do temporário).

## Teste de conexão com a Receita (2026-12-07)

- Feito sem subagentes, a pedido de continuidade da integração. `python -m cbs.rfb_check` (removido na 06D, substituído pela tela de credenciais) conferia a configuração real sem rede e, só com `--executar`, pede um único token, descartado. `compose.rfb-real.yaml` é opt-in (perfil `rfb-real`), com serviço próprio `rfb-check`, rede `egress` e credencial montada de pasta fora do repositório; o worker segue simulado e sem saída. `TokenError` passou a levar status HTTP e o `error` padronizado do OAuth2. Guia em [CONEXAO-RFB.md](../CONEXAO-RFB.md).
- Nenhuma chamada à Receita foi feita; o teste real depende de credencial e autorização do usuário.
- Lacunas para consulta real: a API pública só aceita `demo` (nenhum job real pode ser criado), a tela de chaves guarda um segredo sem `client_id` e não é consumida, o host de armazenamento é desconhecido, a cota local é 2 (oficial: 4) e a 06A está pendente.

## SPEC 02E · leitura RFB local (2026-12-07)

- Entregue o backend da [02E](../specs/SPEC-02E-leitura-rfb.md): `GET /api/v1/sincronizacoes` (lista com `consulta` e `ingestao` separados), `GET /api/v1/lotes-rfb`, `GET /api/v1/lotes-rfb/{loteId}/fatos` e `GET /api/v1/fatos-rfb` (última versão conhecida por `itemKey, metrica`). Só `demo`, sem escrita, sem Receita, sem migration, sem índice novo, sem mudança no nginx. Rotas internas novas em `apps/persistence/src/rfbReads.ts`; códigos novos `CURSOR_INVALIDO` e `LOTE_RFB_NAO_ENCONTRADO`; `CursorNotFound` (subclasse de `NotFound`) no cliente Python.
- TDD: testes TS de validação e de banco e testes Python de contrato e API escritos e vistos falhando antes da implementação.
- Gates: `verify.py` aprovado; qualidade aprovada (947 pytest, 301 persistência sem banco, 175 web); segurança aprovada; `test:db` 182/182 na segunda execução. Na primeira, o teste de volume da 02D (`oficial.db.test.mjs`, 20.000 fatos) estourou o timeout de 120 s dentro da suíte completa; isolado passou em 7 s, e a suíte completa repetida passou: intermitência de ambiente, não reproduzida.
- Smoke `harness/smoke_rfb.py` estendido com as leituras da 02E e aprovado em projeto descartável `cbs-leitura-smoke` (porta 18085, `down -v` ao fim). `cbs-local` reconstruído sem `-v`, `/api/ready` 200; as três rotas novas respondem 401 sem sessão pelo proxy.
- Residuais: tíquete fora da lista até existir mascaramento por perfil (06C); a chave de DF-e e o `itemKey` repetem o CNPJ do emitente. UI não alterada.

## Specs do backend alinhadas à api-rfb (2026-12-07)

- A pedido do usuário, a fatia 06A em execução foi interrompida antes de alterar código; o controle de acesso por empresa **não foi implementado**.
- SPECs 02A–02E, 03A, 04A–04C, 06A, 06B e 07 ganharam a seção "Contrato da Receita (api-rfb)"; criada a matriz [conformidade](../specs/referencias/conformidade-api-rfb.md). Corrigidos: vencimento de recolhimentos é date; exemplo oficial de pagamentos falha no schema; significado de `niConsumidor` rebaixado a hipótese; métricas de crédito incompletas no mapa; nota da `sint-2` desatualizada.
- Lacunas explicitadas, sem código: janela de 8 dias e hiato entre consultas, chave de documento acima de 44 dígitos no SAP e no motor, credencial por empresa, cota local 2 (oficial 4), campos oficiais não expostos na 02E, callback e DARF.

## SPEC 05H · relatórios e conciliação de CBS por documento (2026-12-09)

[SPEC-05H](../specs/SPEC-05H-relatorios-e-conciliacao.md), decisões no [ADR 014](../decisions/014-relatorios-conciliacao-documento.md). Evidência de software sobre cenário sintético; `aprovacaoFiscal = NAO_APROVADA` em toda resposta. Sem migration, Prisma, escrita, Receita ou rota de upload; motor de débitos, `/api/demo/dashboard`, nginx e `/conciliacoes` inalterados.

- **E1 · contrato e fontes.** `cbs/sap_relatorio.py` (`sap-rel-1`: chave 44 dígitos, NF, operação, CNPJ do parceiro e `valorCbs`/`creditoApropriado` como texto → `Decimal`; recusa apropriado em SAIDA ou sem coluna e `itemId` em documentos distintos; protocolo `FonteSap`). `cbs/relatorios_fontes.py` (cenário, `FonteReceitaSintetica` pelo parser oficial, `FonteSapSintetica`, diretório resolvido a cada uso, falha = `FonteIndisponivel`/503). Fixtures `fixtures/relatorios/` (00123456 em 2027-01 completo e 2027-02 com Receita incompleta; 00999999 sem SAP).
- **E2 · domínio puro** `cbs/relatorios.py`: documento por (matriz, PA, natureza, chave), situação da apuração e da apropriação separadas, número/parceiro com origem (SAP ou derivado da chave), indicadores por estágio sem soma entre estágios nem compensação, `filtrar`/`composicao` únicos. Aceite 100/60 × 100/58 = apuração conciliada e apropriação −2,00.
- **E3/E4 · API e tela.** `GET /api/v1/relatorios/{escopos,resumo,documentos,documentos/{docId}}` (sessão, só demo, 422/404/503 sem eco; códigos `RELATORIO_ESCOPO_SEM_DADOS` e `RELATORIO_DOCUMENTO_NAO_ENCONTRADO`). `/relatorios` reescrita: visões, filtros (matriz, PA, operação, parceiro, chave, nota, situação), faixa de contexto própria (`fiscal: false`), indicadores que abrem a composição, detalhe lado a lado (linhas SAP × estágios da Receita, deltas, motivo, evidência), estado na URL, cobertura real do banco mantida e rotulada como independente, catálogo com "Créditos por estágio" e "Débitos e saldo".
- **Testes reais:** `test_relatorios_{fontes,dominio,api}.py` 124 (27 + 54 + 43), vistos falhando antes da implementação; fechamento indicador = soma de `contribuicao` de todas as páginas (`tamanho=2`) para cada indicador das 4 visões × 5 filtros; paridade com `motor_debitos`; mutação "null tratado como zero" reprovou 45 testes e foi revertida. Web `relatorios.test.ts` 11 + `routes.test.ts` (fiscal false). Gate qualidade aprovado: pytest 1071, persistência 301, web 187, build; gate segurança aprovado (0 achados, 0 vulnerabilidades); `verify.py` 25 SPECs.
- **Navegador** (Chromium do cache do Playwright via CDP; MCP chrome-devtools sem Chrome), stack descartável `cbs-rel` (porta 18090, `down -v`): 52/52 verificações — indicador → lista → detalhe → "Voltar à lista" e Voltar do navegador devolvem a mesma URL e o foco ao gatilho, também com filtro de parceiro; soma da composição fecha (150,00 e 573,00); "Não informado" × "R$ 0,00" × "omitido na fonte"; cobertura pendente em 2027-02 com alerta antes da conclusão; teclado (Enter no indicador); 390/768/1440 sem rolagem horizontal, sem tracejado; só requisições na mesma origem; `/conciliacoes`, `/execucoes`, `/sincronizacoes`, `/configuracoes/*` sem erro de console. `cbs-local`: api e web reconstruídos sem `-v`, `/api/ready` 200, rotas novas 401 sem sessão.
- **Desvios do plano:** tabela de documentos só ≥1440 px (cartões abaixo), medido: 10–11 colunas não cabem em 1280 sem cortar "Detalhes"; contagens por situação da conciliação não são separadas por bloco (apuração geral + apropriação das entradas); chips de apropriação só com as três situações próprias.
- **Não executado:** `test:db` (persistência intacta), axe/Lighthouse, CI hospedado, revisão de UI pelo Planner.
- **Dependências para o upload real:** layout SAP real e coluna de apropriação homologada; migration para número, operação, parceiro e crédito apropriado; `FonteSap` sobre lotes promovidos e `FonteReceita` sobre `rfb-facts` com `emissao`/`registro` e versão no corte; critério de cobertura COMPLETA; chaves da Receita fora de 44 dígitos no SAP; aprovações fiscais (N:1, identidade, origem ≠ 0, sinal/estorno, tolerância, derivação pela chave, rótulos, layout de apropriação); paginação no banco; autorização por empresa (06A); chave e parceiro na URL/query (logs) só aceitáveis com sintético.

### 05H · revisão de UI pelo Planner e correção única (2026-12-09)

- Um ciclo de revisão (`web-design-guidelines`, leitura de código) e uma rodada de correção, sem P1. Corrigidos: cabeçalho "Apropriado pela Receita" sem o sufixo "(liberado)", que sugeria saldo utilizável; alerta de cobertura pendente com "em uma das fontes" quando o lado não é conhecido; delta e "Valor no indicador" nulos com "Não calculado"/"Não informado" em vez de "—".
- Reexecutado na orquestração após a correção: `npm test -w @cbs/web` 187/187, `build:web`, `verify.py` (25 SPECs), gates qualidade e segurança aprovados. `cbs-local`: só o web foi reconstruído; `/api/ready` 200, `/relatorios` 200, rota nova 401 sem sessão. A correção não foi reinspecionada no navegador.
- Pendências da revisão, não aplicadas: `aria-pressed` em indicador, situação e Detalhes não alterna (usar `aria-current` ou desfazer no segundo acionamento); foco no primeiro campo inválido dos filtros; tabela só ≥1440 px, mas com barra lateral e 11 colunas pode rolar (conferir 1440 em créditos e conciliação com indicador); `key` do formulário inclui `doc`/`pagina`/`indicador` e descarta filtro não aplicado; contraste de `text-warning` em 12–13 px; selo verde "Completa" para cobertura declarada pelo cenário sintético; chave lida inteira por leitor de tela.

## SPEC 05I · relatórios com a Receita lida do banco (2026-12-10)

[SPEC-05I](../specs/SPEC-05I-relatorios-fonte-receita-banco.md), decisões no [ADR 015](../decisions/015-relatorios-receita-do-banco.md). Diretivas do usuário: Receita salva no banco com procedência "Receita Federal" persistida e exibida; `/relatorios` lê do banco pelo fluxo real (simulador → worker → `/source-batches`); contrato só de `api-rfb`; parceiro derivado da chave quando o JSON não o traz. `aprovacaoFiscal = NAO_APROVADA`.

- **Persistência.** Migration aditiva `202612090001_procedencia_lote` (`SourceBatch.procedencia`, backfill explícito, NOT NULL, CHECK `RECEITA_FEDERAL` + `origin RFB_*`); rollback `test/fixtures/rollback-0012.sql` (padrão do repo; inserido antes de todo `rollback-0011` nos testes); `batches.ts` grava a constante, corpo com `procedencia` = 400. Rotas novas só leitura `rfb-snapshot` (versão vigente por `versionSeq` com `knownAt ≤ corte`, keyset ≤ 1000, só `emissao`/`registro`), `rfb-snapshot/head` (lote-cabeça, cobertura vigente, corte fixado em microssegundos) e `rfb-scopes`.
- **API.** `FonteReceitaBanco` (contrato estrito `cbs/rfb_snapshot.py`, 50 páginas no máximo, LRU 8 por cabeça), cobertura persistida (não COMPLETA → INCOMPLETA com motivos; sem declaração = `SEM_DECLARACAO`), sem fallback para arquivo (404 orienta sincronizar; 503 na falha). Contrato aditivo: `contexto.procedencia`, `origem` por lado da cobertura (`cobertura.origem` = `POR_FONTE`, único valor alterado), `parceiroMotivo`, `lote` por registro, `evidencia.receita` `LOTE_PERSISTIDO_NO_BANCO`. Parceiro: Receita → SAP → emitente da chave só em ENTRADA (44 dígitos, modelo 55/65 coerente, sem prefixo 000, raiz diferente); SAIDA = "não informado" com motivo.
- **Cenário.** Calendário rebaseado −5 meses (PA 2026-08/09, cortes 2026-09-05/2026-10-05; o plano dizia 10-05/11-05 — desvio para manter corte = PA+1 dia 5); chaves inalteradas. `cenario.json` (layout `relatorios-cenario-2`) só declara o corte SAP. Simulador: cenário `relatorios` para 00123456/00999999 (literal do tíquete trocado; par sem arquivo = objeto oficial vazio com `geradoEm` fixo). `scripts/carregar_demo_relatorios.py` (loopback, Idempotency-Key fixa, cota respeitada) e `harness/smoke_relatorios.py`.
- **Web (U1).** Faixa de contexto com "Receita Federal", lote por feed (sha 12 + completo no `title`), aviso de cobertura não completa; detalhe "Evidência de origem" com lote e gravação no banco; parceiro "informado pelo SAP"/"derivado da chave de acesso" ou motivo. P2 corrigidas: `aria-pressed` alterna (indicador, situação, Detalhes), foco no primeiro campo inválido, `key` do formulário sem doc/página/indicador. Sem token, fonte, raio ou dependência nova.
- **Testes reais.** pytest 1125; persistência `npm test` 303 e `test:db` 191/191 em PostgreSQL real (compose.test.yaml; inclui migration/rollback 0012 e 20.000 fatos em < 2 s); web 193 + build. Caracterização: golden 05H congelado antes da mudança; totais idênticos; diferenças enumeradas (00123456/2026-08: notas 105, 106, 203, 204 viram `cobertura_pendente`; 00999999 nota 401 muda o motivo para a Receita). Gates qualidade e segurança aprovados; `verify.py` 26 SPECs.
- **Docker.** `cbs-rel` descartável (porta 18090, `down -v`): smoke aprovado (4 jobs SUCCEEDED, 8 totais da 05H, 12 documentos, 404 sem dados, 4 lotes RECEITA_FEDERAL; reexecução idempotente: 4 lotes, 114 fatos). Navegador CDP 390/768/1440: 23/24 — o item reprovado é só log de rede esperado (401 de `/api/auth/me` antes do login e 404 do escopo vazio proposital), sem exceção JS; tabela confirmada a 1440.
- **cbs-local.** `pg_dump -Fc` em `~/cbs-backups/cbs-pre-05i.dump` (102.357 bytes, 21 tabelas com dados) antes de migrar; `up --build -d persistence api web worker` sem `-v`; coluna presente, `SourceBatch` 0 → 0, `/api/ready` 200. **Carga demo não executada:** login do usuário sintético = 403 (registro fechado; o usuário existente não é o sintético). Rodar `CBS_DEMO_EMAIL=… CBS_DEMO_PASSWORD=… python3 scripts/carregar_demo_relatorios.py`.
- **Pendências.** Fiscal: derivação do parceiro pela chave, modelo 57, chave alfanumérica, parceiro de SAIDA e as da 05H. Cobertura por PA (`FeedCoverage` sem PA) e caminho para COMPLETA (baseline). SAP em banco. Pagamentos RAD com perspectiva fixa em `batches.ts`. Chave/parceiro na query (logs de acesso). axe/Lighthouse e CI hospedado não executados.

## SPEC 06D · cofre de credenciais e primeira consulta real (2026-12-13)

[SPEC-06D](../specs/SPEC-06D-cofre-e-consulta-real.md), decisões no [ADR 016](../decisions/016-cofre-credenciais-consulta-real.md) (revisa ADR 013 D2), roteiro do usuário em [CONEXAO-RFB](../CONEXAO-RFB.md). Decisão do usuário: "conexão e consulta" em **produção**, sempre disparadas por ele; download pronto, condicionado a ele confirmar o host. Risco aceito: uso real antes da 06A/06B, local, loopback, um operador.

- **Cofre.** OpenBao 2.7.3 fixado por digest (`sha256:ba4b133e…`, uid 100:1000), raft nó único, seal static (`~/.cbs-cofre/unseal.bin`), TLS 1.3 com CA local (chave descartada), auditoria em stdout com HMAC. `cofre-init` idempotente (recovery key 0600 em `~/.cbs-cofre/recuperacao/`, KV `cbs-kv`, políticas, AppRoles 15 min/1 h, root revogado). Política: API create/update/delete sem read; rfb-worker só read. O OpenBao 2.7 desliga o generate-root sem autenticação: sem AppRoles, `COFRE_SEM_APPROLE` e recriação manual (documentada).
- **Persistência.** Migration `202612110001_cofre_credencial_rfb` (`RfbCredential` com uma ATIVA por empresa, `Job.kind` + `RFB_TOKEN_TEST`, `SyncRequest.downloadHost`), `rollback-0013.sql` (aborta com job de teste), rotas `/internal/v1/rfb-credentials`; `POST …/api-keys` removido (listar/revogar mantidos); `LOCAL_REJECTED` aceita `RFB_TOKEN_RECUSADO`, `RFB_CREDENCIAL_INDISPONIVEL` e `CONFIRMACAO_EXPIRADA` (corrige a solicitação SOLICITADA que prendia cota).
- **API/worker.** `/api/v1/rfb/{status,empresas/{id}/credencial,…/teste-conexao,consultas}` (ADMIN, sem eco, `CBS_RFB_REAL_UI`); `credentialRef = rfb-` + 32 hex de `sha256("producao|"+clientId)`; `rfb.py` lê o cofre antes de reservar token, um provedor por referência, produção fixa em `api.receitafederal.gov.br`; worker com teste de conexão (`maxAttempts=1`, desfecho no `result`), confirmação de 15 min pelo relógio do banco e portão de host (só o hostname é gravado; zero GET ao objeto fora da lista). `rfb_check` removido.
- **UI (U2).** "Credenciais da Receita" em `/configuracoes/chaves` e nova `/receita-producao` (ADMIN, selo "Produção · dados reais", `<dialog>` com raiz digitada, polling local de 15 s). shadcn `alert-dialog` recusado (traria `radix-ui`).
- **Compose.** `compose.cofre.yaml`, `compose.rfb-real.yaml` reescrito, `compose.rfb-stub.yaml` (só teste, sem egress), `scripts/cbs-real.sh up|down|status`, `scripts/preparar_cofre.sh`. Compose padrão com os mesmos serviços.
- **Testes e evidências.** Ver a seção "Andamento" da SPEC 06D (pytest, persistência, `test:db`, web, smoke do cofre, navegador e `cbs-local`).
- **Pendências.** Formato do token (o teste de conexão do usuário confirma), host de armazenamento, fuso/reinício da cota oficial, 06A, 06B, rotação, axe/Lighthouse (sem Chrome para o MCP), CI hospedado. O hook de caminhos reservados também bloqueia a pasta temporária do sistema no macOS (prefixo "private"): scratchpad e saídas de tarefas em segundo plano ficam ilegíveis; usar pastas em `$HOME`.

## SPEC 06E · Produção Restrita (QAS) e visualização dos dados (2026-12-14)

[SPEC-06E](../specs/SPEC-06E-producao-restrita.md), decisões no [ADR 017](../decisions/017-ambiente-producao-restrita.md), roteiro do usuário em [CONEXAO-RFB](../CONEXAO-RFB.md). Pedido do usuário: com a conexão validada, trazer e ver os dados do ambiente de testes da Receita.

- **Ambiente.** (Substituído pela SPEC 06F-0, 2026-12-15.) Na 06E vinha de `CBS_RFB_AMBIENTE`. Hoje `CBS_RFB_AMBIENTE` e `CBS_RFB_DOWNLOAD_HOSTS` foram removidas, junto com `CBS_RFB_ENVIRONMENT`/`BASE_URL`/`TOKEN_URL`/`API_HOSTS`: se presentes, o `rfb-worker` não sobe (o erro cita só o nome) e `scripts/cbs-real.sh` sai com código 2. **Desde a 06F-1 (2026-12-16)** a API lê o ambiente da versão vigente de `RfbConfigVersion` (`rfb_credenciais.active_config(store)`; ver seção SPEC 06F); `/status` informa `downloadHostConfigurado=false`. O worker resolve cada job por `RealRfb.for_job` a partir de `GET /internal/v1/rfb-config/current` e `/versions/{v}`, cujo corpo é a própria linha de `RfbConfigVersion`(rotas criadas na 06F-1). Configuração ausente ou inválida = `fail_job RFB_CONFIG_INDISPONIVEL` retentável, sem requisição à Receita. O claim alterna `homologacao`/`producao` e nunca vai sem ambiente (H3: `jobs.ts` sem ambiente entrega qualquer um, inclusive `demo`). Lista de hosts vazia = nada é baixado. URL base e token continuam com a origem fixa `https://api.receitafederal.gov.br`.
- **Credencial.** Uma para os dois ambientes, escopo `producao` mantido no banco e no cofre (root revogado; sem migration, sem recadastro). `RFB_TOKEN_TEST` aceita `homologacao`.
- **Relatórios.** Seletor por lotes (`GET /api/v1/relatorios/ambientes`); ambiente real só ADMIN, só lado Receita (SAP "não disponível"); procedência pelo ambiente: demo = "Simulador (demonstração)", QAS = "Receita Federal · Produção Restrita (QAS)". Schema da web recusa combinação incoerente.
- **Defeito corrigido.** A demo recusa (422 `RAIZ_DE_EMPRESA_CADASTRADA`) a raiz de empresa cadastrada fora das raízes sintéticas do simulador. Os lotes demo antigos sob a raiz de uma empresa cadastrada no `cbs-local` continuam no banco (agora rotulados "Simulador"); apagar depende de autorização do usuário.
- **UI.** `/receita` (antigo `/receita-producao` redireciona) e credenciais com o selo do ambiente ativo; "dados reais" só em produção.
- **Testes e evidências.** Ver "Andamento" da SPEC 06E.
- **Pendências.** Host do arquivo da Produção Restrita (confirmar pelo usuário), conciliação QAS × SAP, ambiente/endpoints configuráveis no banco (06F), limpeza dos lotes demo sob raiz cadastrada (autorização), axe/Lighthouse (MCP sem Chrome).

## SPEC 06F · ambiente e endpoints da Receita no banco (2026-12-15 →)

[SPEC-06F](../specs/SPEC-06F-ambiente-e-endpoints.md), decisões no [ADR 018](../decisions/018-configuracao-receita.md). Plano em fatias 06F-0…06F-5 aprovado; detalhes e evidências na seção "Andamento" da SPEC.

- **06F-0 (2026-12-15).** Linha de base verde; worker por `RealRfb.for_job`; variáveis de ambiente/hosts removidas.
- **06F-1 (2026-12-16).** Migration `202612150001_config_receita` (`RfbConfigVersion` append-only, seed v1 QAS, `Job/SyncRequest.configVersion` sem FK, índice da cota por `(credentialRef, reservedAt)`), `rollback-0014.sql`; persistência `rfbConfig.ts` (`/internal/v1/rfb-config/{current,versions/{v},environment}`, lock 727011, conferência de `configVersion` depois da repetição idempotente); cota de 2 tokens/h somando ambientes (antecipada da 06F-2); API `GET /api/v1/rfb/configuracao` e `PUT …/ambiente` (ADMIN, mesma origem). Resultados desta execução: `rfbConfig.db.test.mjs` vermelho 11/11 → verde 11/11; `test:db` 214/214 (PostgreSQL 17 descartável); `pytest` 1315 aprovados, 0 skip; persistência 327/327; web 207/207; `verify.py`, `gate qualidade` e `gate seguranca` (0 achados em 1016 caminhos, `uv audit`/`npm audit` limpos) aprovados.
- **06F-2 (2026-12-16, falta inspeção no navegador).** Backend: caminhos e hosts por ambiente, histórico, credencial por ambiente (`/credenciais/{ambiente}`, migration `202612160001`, `rollback-0015.sql`), `versaoConfiguracao` exigida. Web: `rfbConfig.manage`, `/configuracoes/receita` "Conexão com a Receita", selo `RfbBadge` na topbar (só ADMIN), `ConfirmTypedDialog`, credenciais por ambiente. `smoke_cofre` autoriza o host pela configuração. Resultados desta execução: web 217/217 (testes novos vermelhos antes); `smoke_cofre` aprovado em stack descartável `cbs-cofre-smoke-06f2` (derrubada); `gate qualidade` (pytest 1380, persistência 386) e `gate seguranca` (0 achados em 1021 caminhos) aprovados.
- **06F-2 · correção da revisão (2026-12-16).** Rascunho de caminhos ressincronizado (`syncDraft`), ordem fixa dos painéis de credencial (`pinAmbientes`), consultas por ambiente (`listQueriesFor`/`queriesFor`), selo relido por tela e após 409/recarga (`staleRefresh`), foco de "Cancelar" na revogação de host. Resultados desta execução: regressões 6/6 (vermelhas antes), web 223/223; `test:db` 230/230 com upgrade de base 06E; `smoke_cofre` aprovado na stack descartável reconstruída (derrubada); `gate qualidade` (pytest 1380, persistência 386) e `gate seguranca` (0 achados em 1022 caminhos) aprovados. Inspeção no navegador pendente: o MCP `chrome-devtools` não acha o Chrome estável.
- **06F-3 · eventos (2026-12-16, sem UI).** Migration `202612170001_rfb_eventos` (`RfbEvent` append-only, sem FK/texto livre, `rollback-0016.sql` antes do 0015); `recordEvent` (`src/rfbEvents.ts`) único ponto, na transação do fato sob SAVEPOINT (evento pode faltar; fato nunca é desfeito pelo evento); 10 tipos emitidos em config, credencial, token, jobs, syncs e promoção; `complete`/`fail`/`claim` em `$transaction`; `GET /internal/v1/rfb-events` e `GET /api/v1/rfb/eventos` (ADMIN). Python: `cbs/observability.py` (`ContextVar` do correlationId, `log_event` com lista permitida), worker define o correlationId do job; `actorUserId` sempre do `admin.id`. Fora: `sap_worker`, `rfb_simulator`, `relatorios_api`. Resultados desta execução: `rfbEvents.db.test.mjs` vermelho → 9/9; `test:db` 240/240 (repetido no código final; `cbs-test` derrubado); persistência 393/393; pytest 1410; `smoke_cofre` aprovado em `cbs-cofre-smoke-06f3` (32 eventos, derrubada com `down -v`, cofre temporário removido); `gate qualidade` e `gate seguranca` (0 achados em 1032 caminhos) aprovados.
- **06F-4 · monitoramento (2026-12-16, falta inspeção no navegador).** `GET /internal/v1/rfb-monitoring` (`src/rfbMonitoring.ts`, só leitura em `RepeatableRead`, sem lock nem evento) e `GET /api/v1/rfb/monitoramento` (`cbs/rfb_monitoramento.py`, ADMIN, `extra=forbid`, 503 fora do contrato, `versaoAtiva` por `active_config`); painéis "Monitoramento" e "Linha do tempo" em `/configuracoes/receita` (sem polling); `docs/OPERACAO-RECEITA.md`. Resultados desta execução: `rfbMonitoring.db.test.mjs` vermelho → 6/6; `test:db` 246/246 (`cbs-test` derrubado); pytest da fatia 23/23 (vermelho antes); web 229/229; `smoke_cofre` aprovado em `cbs-cofre-smoke-06f4` (derrubada com `down -v`, cofre temporário removido); `verify.py`, `gate qualidade` (pytest 1433, persistência 393, web 229) e `gate seguranca` (0 achados em 1040 caminhos) aprovados.
- **06F-4 · correção da revisão (2026-12-16).** Foco da linha do tempo decidido por `focoAposNavegar` (espera a página pedida; antes ia ao título a cada "Próxima"); "A configuração mudou" só com o servidor à frente; `docs/OPERACAO-RECEITA.md` corrigido (teste de conexão com uma tentativa, `errorCode` exibido, códigos de token/credencial/429, sem busca por protocolo, backup com commit+diff e restauração por `dropdb`/`createdb`/`pg_restore`). Web 230/230 (regressão vermelha antes).
- **06F-5 · validação (2026-12-16).** Healthchecks de `persistence` (prontidão com Bearer do ambiente do container, sem porta) e `api` (`/api/ready`); dependentes em `service_healthy`, inclusive o `rfb-worker` real/stub (`test_compose_health.py`). Subida `--wait` saudável em base, +cofre, +cofre+rfb-real (sem job) e +cofre+rfb-stub. `smoke_rfb` corrigido para o log JSON da 06F-3. Resultados desta execução (código final): `verify.py`; `gate qualidade` (pytest 1436, persistência 393, web 230); `gate seguranca` (0 achados em 1041 caminhos); `test:db` 246/246; `smoke_cofre`, `smoke_rfb`, `smoke_relatorios` e `smoke_conciliacao` aprovados em stacks descartáveis próprias (derrubadas com `down -v`); roteiro de restauração testado. Aceites 1–5 e 7 da SPEC marcados; o de navegador (390/768/1440) segue aberto.
- **06G · código HTTP e trilha de auditoria (2026-12-16, falta navegador).** [SPEC-06G](../specs/SPEC-06G-auditoria-consultas.md): `RfbEvent.httpStatus`/`motivo` (migration `202612180001_rfb_http`, `rollback-0017.sql` antes do 0016, sem backfill), worker e cliente repassam o status da última resposta, token vira evento do job (`jobId` por `ContextVar`), sem inundar por comparação com o último evento do job e tipo, trilha em `GET /api/v1/rfb/consultas/{id}/auditoria` (ADMIN) e botão "Ver trilha de auditoria" em `/receita`. Resultados desta execução: pytest 1472, persistência 393, web 240, `test:db` 258/258, gates aprovados, `smoke_rfb` e `smoke_cofre` (com auditoria) em stacks descartáveis derrubadas.
- **`ni` de 14 dígitos (2026-12-16).** QAS devolveu débitos com `ni` = CNPJ e o lote foi para quarentena. Por decisão do usuário (QAS e PRD), `rfb_oficial._normalize_ni` passa a aceitar 14 dígitos ASCII da raiz consultada e normaliza o valor em memória antes do schema. Outra raiz resulta em `ARQUIVO_ESCOPO_DIVERGENTE` `/ni`. Demais formas continuam `ARQUIVO_SCHEMA_INCOMPATIVEL`. Bruto, sha256 e schema não mudam (ADR 013, divergência 4). Testes vermelhos antes: parser (4 feeds) e worker com stub.
- **4 falhas seguidas e token esgotado (2026-12-17).** Pedido do usuário: parar na 4ª falha e corrigir o retorno de token esgotado (restart do `rfb-worker` perdeu o token em memória → 3º pedido na hora → `RFB_TOKEN_COTA_ESGOTADA` retentável em loop até 64). Contador em `Job.checkpoint.falhas` (sem migration); `encerrarSolicitacao` em `jobs.ts`; `fail.adiarAte`; `LOCAL_REJECTED` `RFB_TOKEN_COTA_ENCERRADA` com `liberaEm`; worker usa `TokenError.next_eligible_at`; tela "Aguardando nova tentativa". Regra em [ADR 006](../decisions/006-cota-abertura-rfb.md). Deploy: não recriar o `rfb-worker` quando só web/API mudarem.
- **cbs-local.** O orquestrador o atualizou em 2026-12-16 com backup em `~/.cbs-backups`, depois da 06F-2 e da 06F-3 (migrations até `202612170001`). 06F-4 e 06F-5 (sem migration) ainda não aplicadas lá.
- **Próxima ação.** Aplicar 06F-4/06F-5 e a 06G (migration `202612180001`) no `cbs-local` (orquestrador: backup, `sh scripts/cbs-real.sh up`, `status`); inspeção no navegador da 06F-2 e da 06F-4 (390/768/1440, console, rede, a11y, troca de ambiente em outra aba) quando houver Chrome para o MCP `chrome-devtools`.
- **Pendências.** Confirmação oficial da cota por credencial somando ambientes; host do arquivo da Produção Restrita (usuário); riscos da 06F-2 no ADR 018 (`usable` sem empresa, segredo compartilhado QAS/PRD, corrida revogar × gravar, `rollback-0015`); itens de UI registrados na correção da 06F-2 (aviso fora da vista em 390 px, `h2` focado sem indicador, foco de "Cancelar" em `/configuracoes/chaves`).

## SPEC 02F · versão vigente dos fatos RFB (2026-12-17)

Andamento, decisões, indicadores e roadmap dos relatórios em [EVOLUCAO-RELATORIOS.md](EVOLUCAO-RELATORIOS.md).

- [SPEC-02F](../specs/SPEC-02F-vigencia.md): `rfb-snapshot` e `rfb-facts` elegem por `originAt DESC, versionSeq ASC` (ADR 008; nota na ADR 015 D2). Empate divergente = `conflitoVersao` no snapshot; o FastAPI marca o documento `ambiguo`/`CONFLITO_VERSAO`, fora dos totais. Sem migration.
- Resultados desta execução: regressão vermelha antes (80,00 no lugar de 100,00); `test:db` 274/274 em `cbs-test`; pytest 1513; web 242/242; gates aprovados.
- **Próxima ação.** Commit e atualização do `cbs-local` pelo orquestrador; planejar a 02G.

## SPEC 05J · relatórios refatorados (2026-12-17)

- [SPEC-05J](../specs/SPEC-05J-relatorios-refatorados.md); DESIGN.md §3/§4/§10 atualizado antes do código (tabela a partir de 1280 px, drawer, chips, diálogo de colunas). Sem migration, Prisma ou rota interna.
- Resultados desta execução: regressão de ordenação vermelha antes; pytest 1590; web 251/251; build; `gate qualidade` e `gate seguranca` aprovados; `smoke_relatorios` (com ordenação e exportação) aprovado no projeto descartável `cbs-rel05j`, derrubado com `down -v`.
- Navegador: Medido no Chromium headless do Playwright via CDP (script fora do repositório), projeto descartável `cbs-rel05j-ui` (porta 18091, dados sintéticos, `down -v`): sem rolagem horizontal da página em 390, 768, 1280, 1366, 1440 e 1920 (scrollWidth = clientWidth nas 4 visões); tabela padrão em 1280 com 1127 px na região de 1127 (Créditos; Conciliação 1123) e em 1366 com 1213/1213; cabeçalho e rodapé `sticky`, Situação e Documento `sticky` com fundo opaco; linhas visíveis na carga inicial: 1–2 em 1366×768, 3–5 em 1440×900, 5–8 em 1920×1080 (a tabela começa em ~610–730 px); drawer abre por Enter com foco no “Fechar” (720 px; 390 px em 390), Esc e Voltar do navegador fecham e devolvem o foco ao “Detalhes” da linha; ordenação por Enter no cabeçalho mantém o foco e aplica `aria-sort`; estados filtro sem resultado, escopo sem dados e página além do total exibidos; console sem exceção JS (só o log 404 esperado do escopo vazio); rede só na mesma origem.
- **Próxima ação.** Commit pelo orquestrador; atualizar o `cbs-local` (só api e web). Pendente: em 1366×768 só 1–2 linhas aparecem antes de rolar a página.

## SPEC 02G · contratos oficiais de 11/12/2026 (2026-12-17)

- [SPEC-02G](../specs/SPEC-02G-contratos-11-12.md): situação 1.4 envia `codigoErro` em `ERRO` e `EXPIRADA`. `RfbClient.status` saneia (D6) nos dois; o worker repassa em `SITUACAO_EXPIRADA`; `syncs.ts` aceita `remoteErrorCode` opcional nesse outcome (formato inválido = 400). Simulador: 201 só com tíquete e `tEASegundos`, `ERRO_INTERNO`/`EXPIRADA` na situação, `ARQUIVO_INDISPONIVEL` no 404 do link. Sem migration, UI, webhook ou DARF.
- Resultados desta execução: regressões vermelhas antes (7 no pytest, 1 em `syncs.db.test.mjs`); pytest 1605; `test:db` 275/275 em `cbs-test` (derrubado); `verify.py`, `gate qualidade` (pytest 1605, persistência 393, web 251) e `gate seguranca` (0 achados em 1069 caminhos) aprovados; `smoke_rfb` aprovado no projeto descartável `cbs-smoke-02g` (porta 18092, derrubado com `down -v`).
- **Schemas de débito/crédito (opção A do usuário).** Republicados em 11/12/2026 com a mesma revisão "1.0.0" (tabela 5.1 das páginas 1.5) e adotados byte a byte: sha256 `29bcfeed8a68…`/`1cf0d4578584…` conferidos em novo download; MANIFEST (`consultadoEm` 2026-12-17, `pagina` 1.5 nos quatro feeds); `schemaVersion` `rfb-1.0.0.29bcfeed8a68`/`rfb-1.0.0.1cf0d4578584`. Arquivo novo só pelo schema vigente; fronteira (`batches.py`, `coverage.ts`) e banco (migration `202612190001_rfb_dominio_15`, só amplia CHECKs; `rollback-0018.sql` aborta com fato novo; readiness exige os CHECKs `…_dominio15_…`) aceitam a união. Origem 55 do débito mudou de descrição. Lotes já em quarentena por código novo: bruto guardado, sem caminho de reprocessamento (parecer na SPEC; nova consulta não devolve o recorte antigo).
- Deploy: migration 0018 antes; worker, API e persistência juntos (worker novo contra persistência antiga recusaria `SITUACAO_EXPIRADA` com código e fatos com código novo).
- Resultados da adoção (mesma execução): regressões vermelhas antes (pytest 16, `oficial.db` 1); pytest 1627; `test:db` 278/278; gates aprovados (0 achados em 1071 caminhos); `smoke_rfb` aprovado em `cbs-smoke-02g` (derrubado).
- **Próxima ação.** Commit da 02G e atualização do `cbs-local` (migration 0018) pelo orquestrador; decidir o reprocessamento dos lotes em quarentena por código novo; confirmar em QAS o `codigoErro` de `EXPIRADA`.

## SPEC 02H · histórico tipado, fatias S0–S2 (2026-12-17)

- [SPEC-02H](../specs/SPEC-02H-historico-tipado.md) com S0–S5; S3–S5 só desenho. Troca de leitura para as tabelas tipadas fica na 04E.
- **S0.** `rfb-facts` e `GET /api/v1/fatos-rfb` trazem `conflitoVersao` (mesma janela do snapshot 02F).
- **S1.** Migration `202612200001_rfb_historico_tipado` (seis tabelas append-only, CHECKs por feed/tipo, `rollback-0019.sql` aborta com histórico; readiness exige as tabelas). `POST /internal/v1/source-batches` aceita `historico?` com paridade na transação (400 `HISTORICO_DIVERGENTE` sem resíduo); corpo 16 MiB. Drift de ingestão em `DOWNLOAD_REJECTED` `ARQUIVO_SCHEMA_INCOMPATIVEL` com `schemaVersion`.
- **S2.** Parser emite `historico`; worker faz escrita dupla; `CBS_RFB_HISTORICO_TIPADO=off` volta ao corpo anterior (compose base, stub e real).
- Resultados desta execução: regressões vermelhas antes (S0: snapshot.db e 2 pytest; S1: 18 em `oficial.db` com o `batches.ts` do HEAD, drift com o `syncs.ts` do HEAD, migração sem a 0019; S2: coleta falha com o código do HEAD); pytest 1643; persistência 393; `test:db` 300/300 em `cbs-test` (derrubado); volume 19.999 fatos + histórico = 12,76 MiB em 6,8 s; `smoke_rfb` aprovado em `cbs-smoke-02h` (derrubado); gates na seção de entrega.
- **Próxima ação.** Commit da 02H S0–S2 (aguarda autorização) e atualização do `cbs-local` (migration 0019; api, worker, rfb-worker e persistence juntos); depois S3 (backfill com schemas antigos vendorizados).

## SPEC 02H · histórico tipado, fatias S3–S5 (2026-12-17)

- **S3.** Migration `202612200002_rfb_jobs_historico` (`Job_kind_check` + `RFB_BACKFILL`/`RFB_REPROCESS`; `rollback-0020.sql` antes do 0019, aborta com job; readiness exige o CHECK). Schemas anteriores de débito/crédito vendorizados em `contracts/schemas/rfb/oficial/historico` (sha256 fixados). `POST /api/v1/historico-rfb/backfill` e `GET /status` (ADMIN); worker relê o bruto pelo schema do lote, persistência confere paridade com os fatos do lote e grava `BACKFILL` com `knownAt = capturedAt`.
- **S4.** `POST /api/v1/historico-rfb/reprocessamentos` (ADMIN): bruto recusado relido pelo hash e promovido pelo schema vigente com o lease do job (`REPROCESSAMENTO`, declaração INDETERMINADA, solicitação e job original intactos); lacuna da cobertura mantida em cortes anteriores; eventos do reprocessamento fora do monitoramento; listagem mostra a solicitação como `PROMOVIDA`.
- **S5.** `GET /internal/v1/rfb-history/current` (vigente tipado por corte, equivalente ao snapshot); [ADR 019](../decisions/019-historico-tipado-rfb.md) (proposta) e operação em `OPERACAO-RECEITA.md`.
- Resultados desta execução: vermelhos antes (11/11 em `historico.db.test.mjs`; coleta de `test_historico_jobs.py`; lacuna e monitoramento vermelhos com o código do HEAD); pytest 1664; persistência 393; `test:db` 313/313 em `cbs-test`; `verify.py`, `gate qualidade` e `gate seguranca` (0 achados em 1087 caminhos) aprovados; smoke em `cbs-smoke-02h3` (porta 18094, flag `off`, derrubado com `down -v`): 4 lotes do `smoke_rfb` com backfill (paridade 0, `knownAt = capturedAt`), reprocessamento de quarentena sintética (SQL + bruto sintético) promovido sem Receita, com e sem flag.
- **Próxima ação.** Commit da 02H S0–S5 (aguarda autorização); atualizar o `cbs-local` (migrations 0018–0020; api, worker, rfb-worker e persistence juntos) e rodar o backfill lá, conferindo paridade zero no status; depois 04E.

## SPEC 02H · painel do histórico em /receita e teste instável da 05J (2026-12-17)

- **Teste instável.** `test_relatorios_api.py` (`test_05j_entrada_invalida_e_422_sem_eco` e `test_entrada_invalida_nao_e_ecoada`) procurava o valor recebido no texto inteiro do erro, inclusive no `correlationId` (UUID hexadecimal gerado): `1e3` e `1234` podiam aparecer nele por acaso. Reproduzido com o `uuid4` fixo (3 falhas: `1e3`, `baseCnpj=1234`, `serie=1234`); o helper `sem_eco` agora confere que o `correlationId` é o UUID do cabeçalho e procura o eco no resto do corpo. Os demais testes de "sem eco" usam sentinelas que não são hexadecimais (ou têm 8 dígitos, risco desprezível): não foram alterados.
- **Painel (U1).** `/receita` ganhou "Histórico dos arquivos da Receita" (`pages/receita/historico.tsx`, `lib/historico-rfb.ts` com `z.strictObject`, capacidade `rfbHistory.manage` só ADMIN): ambiente (começa no ativo) × matriz da empresa, contagens e IDs do status, recarga com `ConfirmRootDialog`, botão desabilitado com motivo, releitura a cada 15 s durante a recarga, 403 = `RestrictedState`. Sem "Reprocessar": o status não lista as consultas elegíveis (lacuna registrada na SPEC 02H e mostrada como capacidade pendente).
- Resultados desta execução: pytest 1664; web 264/264 e build; `verify.py`, `gate qualidade` e `gate seguranca` aprovados. Inspeção por CDP (Chromium headless do Playwright, script fora do repositório) em `cbs-ui-02h` (porta 18095, flag `off`, carga demo, derrubado com `down -v`) em 390/1440/1920: sem rolagem horizontal, console sem erro, nenhuma requisição fora da origem; recarga real 202 (2 pendentes → em andamento → 2 gravados pela recarga, conferência 2/0); bruto adulterado e apagado na pilha descartável = pendências `HASH_DIVERGENTE` e `BRUTO_AUSENTE`. O MCP `chrome-devtools` não abriu (Chrome ausente).
- **Próxima ação.** Commit (aguarda autorização) e atualização do `cbs-local` junto com a 02H (só o `web` muda nesta fatia); decidir se o status passa a listar as consultas elegíveis ao reprocessamento.

## SPEC 04E · motor de indicadores, fatias S0–S3 (2026-12-18)

- **S0.** `cbs/relatorios_metricas.py`: dicionário imutável (id, nome, significado, campo oficial, fórmula, granularidade, período, limitação, teste, `NAO_APROVADA`, `filhos`, sinal); `ROTULOS`/`INDICADORES` derivados sem mudar nada publicado (comparação byte a byte); `saldo_liquido` e `posicao_competencia` declaradas como planejadas com a decisão do Fiscal registrada como revisável.
- **S1/S2.** `apps/persistence/src/rfbAggregate.ts`: `POST /internal/v1/rfb-history/aggregate` e `/rows` (somente leitura, corpo estrito, um único construtor de vigência D7 e de filtros, mapa fixo medida → coluna, keyset com cursor opaco, `NULL` ≠ 0, conflito por documento). Sem migration: o índice da 02H basta; custo dominante é a vigência na hora (200 mil versões ≈ 0,5 s; 1 milhão ≈ 3,3–3,7 s por consulta).
- **S3.** `CBS_RELATORIOS_LEITURA = eav | tipado | paridade` (padrão `eav`, inválido impede o boot, declarada nos 4 compose do `api`); `FonteReceitaTipada` (cabeça do EAV + agregação + lista, Σ lista = agregação), `HistoricoPendente` = 503 `HISTORICO_PENDENTE`, paridade devolve o EAV e registra só contagens e IDs; cache com fonte e `MOTOR_VERSAO`.
- Resultados desta execução: vermelho antes (coleta de `test_relatorios_metricas.py` e `test_relatorios_fonte_tipada.py` sobre o HEAD em worktree temporário); pytest 1718; persistência 398; web 264; `test:db` 318/318 em `cbs-test` (derrubado); `verify.py`, `gate qualidade` e `gate seguranca` (0 achados em 1100 caminhos) aprovados; smoke em `cbs-smoke-04e` (porta 18094) com `tipado` e com `paridade` (16 `IGUAL`, 0 divergentes), recriado por rodada e derrubado com `down -v`.
- **Próxima ação.** Commit da 04E S0–S3 (aguarda autorização); no `cbs-local`, depois das migrations 0018–0020 e do backfill, ligar `CBS_RELATORIOS_LEITURA=paridade` e conferir zero divergências antes de `tipado`; então S4 (saldo líquido).

## SPEC 04E · motor de indicadores, fatias S4–S6 (2026-12-18)

- **S4.** `cbs/relatorios_saldo.py`: saldo líquido do período = Σ `debito_saldo` − Σ `credito_saldo` sobre os mesmos documentos do relatório (eav e tipado); `GET /resumo?visao=saldo` traz `saldoLiquido` com `memoriaCalculo` (fórmula, campos, escopo `PERIODO_COMPLETO`, corte, `MOTOR_VERSAO` 04e-s6.1, cobertura, incluídos/fora, parcelas, `NAO_APROVADA`); `indisponivel` só com um feed sem dado; filtros da tabela não o alteram. UI U1: bloco e `<details>` na visão Saldo; 503 `HISTORICO_PENDENTE` com texto próprio.
- **S5.** `GET /api/v1/relatorios/posicao` (≤12 PAs de calendário, um cabeça fixa o corte, cada PA lido nele; só Receita): estoque e movimento por PA, sem total; painel "Posição por competência" (tabela ≥768 px, cartões abaixo).
- **S6.** Leitura `tipado` + ordenação ausente ou `chave`: exportação contínua pelo cursor da `/rows` (sem `MAX_PAGINAS`), mesmo predicado e linha, arquivo em temporário entregue só no fim, Σ = agregação conferida; `/rows` por chave com `COLLATE "C"`. EAV e outras ordenações mantêm `LIMITE_EXPORTACAO`/`MAX_PAGINAS` (S7). Contexto do arquivo da visão Saldo com o líquido.
- Resultados desta execução: vermelhos antes (coleta Python, 5 testes de rota S5/S6, web, `rfbAggregate.db` ordem de bytes); pytest 1744; persistência 398; web 269 e build; `test:db` 319/319 em `cbs-test` (derrubado); `verify.py`, `gate qualidade` e `gate seguranca` (0 achados em 1104 caminhos) aprovados; smoke `tipado` e `eav` em `cbs-smoke-04e` (porta 18094, derrubado com `down -v`); CDP 390/1366/1440 sem rolagem horizontal, console limpo, rede só na origem. Volume: página por chave 538 ms (200 mil) e 3.314 ms (1 milhão), sem otimização (06H).
- **Próxima ação.** Commit da 04E S0–S6 (aguarda autorização); no `cbs-local`, migrations 0018–0020, backfill e `CBS_RELATORIOS_LEITURA=paridade` até zero divergências; então decidir a S7 (teto e aposentadoria do EAV) e a 06H (custo da vigência por página). Saldo líquido segue `NAO_APROVADA` até o Fiscal revisar.


## SPEC 05K · créditos por seção, fornecedor, idade e evolução (2026-12-18)

- Entrega: `secao=` na visão Créditos (Documentos, Disponíveis, Pendentes, Restrições, Por fornecedor, Por idade, Evolução); `POST /internal/v1/rfb-history/supplier-links` (somente leitura, sem migration); fornecedor recolhimento → SAP → chave com `parceiro.divergencias` (ADR 015 D8, NAO_APROVADA); `GET /api/v1/relatorios/creditos/{fornecedores,idade,evolucao}`; filtros `somentePositivo`, `grupoFornecedor`, `idadeFaixa`; `CBS_AGING_FAIXAS` validada no boot e nos 4 compose; demonstração com `rfb-recolhimentos.json`; `MOTOR_VERSAO = 05k-s3.1`.
- Resultados desta execução: vermelhos antes (coleta Python, import web); pytest 1771; persistência 401; web 275 e build; `test:db` 326/326 em `cbs-test` (derrubado); `verify.py`, `gate qualidade` e `gate seguranca` aprovados; smoke `tipado` e `eav` em `cbs-smoke-05k` (porta 18095, `down -v`); CDP 390/768/1366/1440 sem rolagem horizontal, console limpo, rede só na origem; EXPLAIN da `supplier-links` com 20 mil composições ≈ 50–100 ms.
- Pendências: clique em grupo/faixa e Voltar não exercitados no navegador; aprovação do Fiscal das regras; carga de RECOLHIMENTOS e recriação no `cbs-local` (não tocado nesta execução); commit/push aguardam o Orquestrador.


## SPEC 05L · caixa, composição dos débitos, APIs e histórico do documento (2026-12-18)

- Entrega: rotas internas somente leitura `POST /internal/v1/rfb-history/darf-lines` (vigência por `(pa, itemKey)` com `DISTINCT ON`, empate divergente em `conflitos`, três bases de data, totais e página num só comando), `POST /internal/v1/rfb-history/versions` e `GET /internal/v1/rfb-history/feeds`; públicas `GET /api/v1/relatorios/caixa/{pagamentos|recolhimentos}`, `/debitos/composicao`, `/apis` e `/documentos/{docId}/historico`; `/relatorios` com visões Caixa e APIs, seção Composição em Débitos e histórico no drawer; `rfb-pagamentos.json` no simulador e na carga demo; `MOTOR_VERSAO = 05l-f2.1`. Sem migration, sem DARF a emitir.
- Resultados desta execução: vermelhos antes (coleta Python; `rfbCaixa.db` 10/10 e validação 3/4 com o `routes.ts` do HEAD); pytest 1795; persistência 405; web 282 e build; `test:db` 336/336 em `cbs-test` (derrubado); `verify.py`, `gate qualidade` e `gate seguranca` (0 achados em 1129 caminhos) aprovados; smoke `tipado` e `eav` em `cbs-smoke-05l` (porta 18096, `down -v`) com regressão das visões anteriores; CDP 390/768/1366/1440 sem rolagem horizontal, console limpo, rede só na origem, clique em detalhe/histórico e Voltar; EXPLAIN da `darf-lines` com 20 mil composições ≈ 80–100 ms (12 PAs) e ≈ 7 ms (1 PA).
- Pendências: aprovação do Fiscal das regras da Caixa e da Composição; carga de PAGAMENTOS e recriação no `cbs-local` (não tocado); exportação das visões novas; commit/push aguardam o Orquestrador.


## SPEC 06A · acesso por empresa, fatia S1 (2026-12-18)

- Entrega ([SPEC-06A](../specs/SPEC-06A-acessos.md), [ADR 020](../decisions/020-acesso-por-empresa.md)): política central `cbs/access.py` (`POLICY` por método e rota, dependência global, rota fora da tabela = 403), vínculo por raiz OPERACAO/LEITURA lido com a sessão, 404 de escopo idêntico ao inexistente, `GET/PUT/DELETE /api/v1/acessos`, empresa nova vincula quem cria, auditoria (`AccessAudit` append-only) com detalhe e exportação fechando em 503, `EXPORTACAO_REAL_DESLIGADA` (`CBS_EXPORTACAO_REAL`, padrão `false`), cookie Secure por variável/Host; migration `202612210001_acesso_por_empresa` + `rollback-0021.sql`; UI: coluna Empresas, "Gerenciar acesso" e "Nenhuma empresa liberada".
- Resultados desta execução: pytest 1878; persistência 405; `test:db` 343/343 (cbs-test recriado após o tmpfs encher em execuções concorrentes); web 288 e build; `verify.py`, gates qualidade e segurança aprovados; smokes `relatorios` eav e tipado (`cbs-smoke06a`, porta 18092) e `rfb` (`cbs-smoke06a-rfb`, porta 18093, pilha nova porque a cota do primeiro projeto esgotou) aprovados e derrubados; CDP 390/768/1440 com dois usuários sintéticos sem achado bloqueante.
- cbs-local (contagem lida sem identificar raízes, migration não aplicada): 1 ADMIN, 0 OPERADOR, 1 empresa (1 raiz); lotes em demo e homologação só dessa raiz. A seed dá OPERACAO ao ADMIN nessa raiz, então leitura demo/QAS e operação continuam; raízes sintéticas da demo seguem abertas; exportação real fica desligada até `CBS_EXPORTACAO_REAL=true`.
- Próxima ação: commit pelo Orquestrador; backup e `cbs-real.sh up` no `cbs-local` conferindo `/auth/me` com `acessos`. Pendências: critérios 3º–5º; tabela de usuários em 390 px; foco inicial do diálogo; tela da trilha de acesso.


## SPEC 05M · dashboards (2026-12-18)

- Entrega ([SPEC-05M](../specs/SPEC-05M-dashboards.md)): `cbs/relatorios_dashboard.py` (série por PA, comparação com o mês anterior, estágio da apropriação, ranking/concentração/matriz/aging, conciliação), rotas `GET /api/v1/relatorios/dashboard/{serie,fornecedores,conciliacao}` (política `ESCOPO`), `FontesRelatorio.posicao(completo=True)` com SAP por PA e vínculos lidos uma vez, filtro `estagioApropriacao` em resumo/documentos/exportação; web `/dashboards` (menu próprio, filtros e aba na URL, `lib/dashboards.ts`, `pages/dashboards/*`, gráfico de uma série por `React.lazy`). DESIGN.md §3, §4 e §10 (item 16). Sem migration, rota interna, token ou motion.
- Resultados desta execução: pytest 1895; web 295 e build; `verify.py`, `check_design`, gates qualidade e segurança aprovados; smoke `tipado` e `eav` em `cbs-smoke-05m` (porta 18097, `down -v`); CDP 30 combinações sem achado após um ciclo de correção.
- Próxima ação: commit pelo Orquestrador; aprovação do Fiscal das regras NAO_APROVADA da 05M; ver no navegador os estados de erro, histórico pendente e "Sem SAP".



## SPEC 06H · desempenho, F0 e F1 (2026-12-18)

- Entrega ([SPEC-06H](../specs/SPEC-06H-desempenho.md)): `harness/perf_relatorios.py` (medição pelo nginx, recusa `cbs-local` e origem fora de loopback); gerador `historico-volume.mjs` com créditos e fatos EAV (`bulkDocumentos`, `bulkCreditos`, `eav: true`) e `carga-volume.mjs` (roda no container da persistência, só raízes 96/97); página do meio no `rfbAggregate.perf.mjs`. F1: `location = /api/v1/relatorios/exportacao` com `proxy_read_timeout 330s`; `exportar_continuo` filtra, monta e escreve em thread (lotes de 500); `VAGA_EXPORTACAO` (429 `EXPORTACAO_EM_ANDAMENTO`, repetível, sem ler nem auditar); `tituloErroExportacao` na web. Sem migration nem índice.
- Medido nesta execução (`cbs-perf-06h`, porta 18106, `down -v` ao fim): `eav` 503 a partir de 4.167 créditos por PA (4.166 = 200, frio 6,90 s, 476 MiB); `tipado` até 10 mil por feed com `/resumo` frio ≤ 2,62 s e P95 ≤ 635 ms, 504 com 50 e 100 mil; exportação de 100 mil de 504 aos 15 s (77,1 s no servidor) para 200 em 81,9 s, `/api/health` com máximo de 103 ms e 117 MiB; 429 em 28 ms com outra em curso; `/dashboard/serie` com 6 PAs × 4.000 em 7,2–7,5 s, sem acerto de cache, expulsando o `/resumo` (209 → 918 ms); SQL com 1 milhão de versões (`cbs-test`): agregação 3.178 ms, página por chave 3.178 ms, página do meio 2.598 ms.
- Hipóteses: 1–4 confirmadas; 5 refutada para a exportação (52–57 ms antes da F1), com bloqueio de 2,27 s no `/resumo` frio de 50 mil no `tipado`. Metas: M3 atendida; M1, M2 (≥ 50 mil) e M4 reprovadas.
- Resultados desta execução: vermelhos antes (pytest 4 + 2 em `test_exportacao_06h.py` e `test_proxy_v1.py`; web 1 arquivo; 504 ponta a ponta); pytest 1900; web 297 e build; `test:db` 343/343 em `cbs-test` (derrubado); smoke `tipado` e `eav` em `cbs-perf-06h`; `verify.py`, `gate qualidade` (pytest 1900, persistência 405, web 297) e `gate seguranca` (0 achados em 1162 caminhos) aprovados.
- Próxima ação: o usuário confirma as metas M1–M4 e decide a F2 (tipado como padrão no `cbs-local`); depois F3 (SQL), F4 (cache do relatório montado e montagem fora do event loop) e F5 (corte de relógio fora da chave). Para quem fica no `eav`: mensagem própria no teto (ver SPEC).

## SPEC 06H · desempenho, teto honesto, F3, F4 e F5 (2026-12-23)

- Entrega ([SPEC-06H](../specs/SPEC-06H-desempenho.md)): `AcimaDoTeto` → 422 `RELATORIO_ACIMA_DO_TETO` não repetível em todas as rotas do relatório (`_fonte_falhou`), web com título próprio e sem "Tentar novamente" (`repetirResolve`). F3 em `rfbAggregate.ts`: `pagina` escolhe a página por chave antes da vigência (só `ordenar = chave`, `MARCAR`, sem filtros; o CHECK do banco prende a chave ao `itemKey`), agregação só com as colunas usadas, `limit` até 5000; em `rfbSnapshot.ts`, `temFatosNoPa` e `rfb-scopes` pelo índice. F4: `CacheReceita` limitado por documentos (250 mil), `CACHE_RELATORIOS` com `chave_relatorio` (lote SAP, corte e conteúdo dos vínculos), uma leitura por escopo (`trava`), montagem e cálculo em thread, fatos tipados criados só quando pedidos (`FatosDoFeed`). F5: `relogio=True` tira o corte da chave. Teto do `tipado`: 100 mil registros por feed e PA. Paridade: `_milissegundo` trunca os dois lados só para comparar.
- Medido (`cbs-perf-06h`, `tipado`, pelo nginx): 100 mil por feed com `/resumo` frio 9,79 s (era 504), P95 787 ms e 1,31 s, health máximo 515 ms, pico de 1.918 MiB na API; exportação de 100 mil em 13,27 s; dashboard de 6 PAs × 4.000 com P50 de 151 ms (era 9,00 s) e × 20.000 com 1,03 s (fria 10,64 s). SQL com 1 milhão de versões: página por chave 280 ms; agregação 2,1–3,4 s.
- Metas: M2, M3 e M4 atendidas no `tipado`; M1 parcial (página sim, agregação não). `eav` sem mudança de volume: teto em 4.166 créditos por PA, e com 50 mil ainda 504 antes da mensagem.
- Armadilhas: não juntar a tabela com a própria vigência (sem estatísticas do lote novo vira laço aninhado sem fim); `work_mem` não ajudou; a escrita EAV (`factsOf`, `coverage.ts`) ainda trunca `originAt` em milissegundos.
- Resultados desta execução: vermelhos antes (teto 4 em pytest e 1 arquivo na web; paridade 4; F5 por mutação 2); pytest 1922; persistência 405; web 300; `test:db` 345/345 em `cbs-test` (derrubado); smoke `tipado` e `eav` em `cbs-perf-06h` e `tipado` do zero em `cbs-smoke-06h` (derrubados com `down -v`); `verify.py` e `gate qualidade` aprovados. **`gate seguranca` reprovado só no `npm audit`**: aviso GHSA-f763-mv98-7rv9 em `mysql2`, dependência indireta do CLI do `prisma`, sem mudança de dependência nesta rodada (o sistema usa só PostgreSQL); segredos, ruff e `uv audit` sem achados. A correção (`overrides` ou atualização do Prisma) depende de autorização.
- **Correção do `npm audit` (2026-12-23):** `overrides.mysql2 = 3.25.0` no `package.json` da raiz (GHSA-f763-mv98-7rv9; `prisma` segue em 7.10.1); no lock mudam só `mysql2` 3.24.4 → 3.25.0 e a saída de `named-placeholders`. Executado: `npm ci`, validate/generate e 22 migrations em `cbs-test`, `test:db` 345/345 (derrubado), build das imagens `persistence` e `web`, `verify.py` e os dois gates aprovados. Armadilha: com lock existente o npm ignora o override novo, e apagar só a entrada do `mysql2` o remove da árvore e dá "0 vulnerabilities" falso; confira com `npm ls mysql2`. Remover o override quando o Prisma adotar versão corrigida.
- Próxima ação: ver a F6 abaixo.

## SPEC 06H · restauração, F6 (2026-12-23)

- Entrega ([SPEC-06H](../specs/SPEC-06H-desempenho.md), [guia](../BACKUP-RESTAURACAO.md)): `harness/backup_restauracao.py` com `backup` (dump e impressões no mesmo snapshot, um tar por volume de brutos, manifesto com sha256) e `testar` (só projeto `cbs-restauracao-*` novo, sem workers, removido no fim); regressão `harness/test_backup_restauracao.py` no `gate qualidade`. Sem mudança no produto.
- Provado: sintético com 32 tabelas, 4.921 linhas e 10 brutos iguais, respostas e smoke dos relatórios iguais; comandos do guia em máquina nova e sobre projeto danificado; quatro falhas induzidas reprovam. Dump mais recente do usuário: restaura, `/api/ready` 200, só contagens comparadas.
- Armadilhas: `pg_dump > arquivo` deixa 0 byte quando falha (há um assim em `~/.cbs-backups`); os dumps antigos não têm brutos; `docker compose $F` não funciona no zsh (use função); conferir o banco restaurado antes de subir a aplicação, que pode gravar.
- Fora: cofre, AppRoles, `~/.cbs-cofre` e variáveis de ambiente; restauração do volume do cofre não testada; sem agendamento, cifra ou cópia externa.
- Próxima ação (2026-12-23): backup completo do `cbs-local` e `testar` aprovados (32 tabelas, 568 linhas, 5 brutos, 24,5 s); [relatório de entrega](../RELATORIO-ENTREGA-RELATORIOS.md) escrito; falta a F2 (`cbs-local` em `paridade`, histórico pendente da Demonstração, depois `tipado`), refazer as imagens com o `mysql2` corrigido, a decisão do Fiscal sobre arquivo vazio e a 06B.
- **06H F2 no `cbs-local` (2026-12-23).** Paridade sem divergência em todos os escopos; leitura `tipado` ativa via `scripts/cbs-real.sh` (volta: `CBS_RELATORIOS_LEITURA=eav`); imagens com `mysql2` 3.25.0. Próxima ação: consulta real de Pagamentos e Recolhimentos (plano a aprovar).

## SPEC 06I · consulta real de Pagamentos e Recolhimentos (2026-12-23)

- Entrega ([SPEC-06I](../specs/SPEC-06I-feeds-financeiros-reais.md)): `ConsultaIn.feed` e `REAL_FEEDS` com os quatro feeds, em QAS e PRD (ambiente ativo segue QAS); `log_format sem_consulta` no nginx (método e caminho, sem query string nem referer); stub e `smoke_cofre` com os quatro feeds. Sem migration, dependência ou mudança de cota.
- Decisões do usuário: recolhimento real pode definir o fornecedor em Créditos (`NAO_APROVADA`); vencimento RAD só com data segue recusado até evidência de QAS; raiz só com DARF fora do seletor de Relatórios fica para depois.
- Resultados desta execução: vermelhos antes (pytest 13, segurança 1, web 1); pytest 1943; persistência 405; web 301; `test:db` 347/347; `verify.py` e os dois gates aprovados; `smoke_cofre` (`tipado`) em `cbs-06i`, removido com `down -v`.
- Armadilhas: o `error_log` do nginx ainda grava a query string quando a API falha (risco residual na SPEC); o `smoke_cofre` esperava 403 onde a 06A responde 404 e não havia sido corrigido.
- **Consulta em QAS (2026-12-23, feita pelo usuário).** Pagamentos e Recolhimentos abertos, baixados e gravados, ambos com 0 registros: o formato do conteúdo, inclusive o vencimento RAD, segue sem evidência.
- **Arquivo sem registros em `/receita` (2026-12-23).** `resultRecordCount` na persistência, `ingestao.registros` na API e quantidade na lista; com 0, "Arquivo sem registros" e sem link para Relatórios; desconhecida mantém o texto anterior. Pytest 1947; persistência 405; web 304; `test:db` 348/348 em `cbs-test` (removido); os dois gates aprovados. `recordCount` = documentos (débitos/créditos) ou linhas de composição de DARF (pagamentos/recolhimentos).
- Próxima ação: atualizar o `cbs-local` com backup; inspeção interativa de `/receita` (sem Google Chrome para o MCP); conferir o formato de Pagamentos e Recolhimentos quando a QAS devolver conteúdo.

## SPEC 03C · importação SAP com arquivo modelo, F1 (2026-12-24)

- Entrega ([SPEC-03C](../specs/SPEC-03C-importacao-sap-modelo.md), [ADR 021](../decisions/021-layout-sap-nfe.md)): `cbs/sap_modelo.py` (dono das 8 colunas), `GET /api/v1/importacoes/modelo` (`SESSAO`), página `/importacoes` com "Baixar modelo". O envio pela tela ainda não existe. Sem migration, dependência ou mudança no nginx.
- Decisões do Fiscal: código de 4 dígitos por matriz; uma linha por nota (chave + operação); devolução positiva, canceladas fora, negativo e modelo ≠ 55 bloqueiam; Período MM/AAAA do SAP.
- Resultados desta execução: vermelhos antes (coleta Python; web 2); pytest 1954; persistência 405; web 308 e build; `verify.py` e os dois gates aprovados; `cbs-smoke-03c` (porta 18110, removido) com 401/200 pelo nginx e arquivo do navegador idêntico ao do `curl`; Chromium headless em 320/390/768/1440 sem rolagem horizontal, console limpo, rede só na origem. `test:db` não executado (sem banco na fatia). Falta abrir o modelo no Excel real.
- Armadilha: os exemplos do modelo precisam de CNPJ com DV inválido; o final 00 pode ser um DV válido (o teste confere).
- Próxima ação: F2 (código SAP por empresa). Importar ainda não concilia (04A-2b e 04B depois).

## SPEC 03C · código SAP por empresa, F2 (2026-12-24)

- Entrega ([SPEC-03C](../specs/SPEC-03C-importacao-sap-modelo.md), [ADR 021](../decisions/021-layout-sap-nfe.md) D3): tabela `SapCompanyCode` (migration `202612240001`, `rollback-0022.sql`), `PUT /api/companies/{company_id}/sap-code` (`ADMIN_ESCOPO`), `sapCode` na listagem e na tela Empresas. O código é da raiz: matriz e filiais mudam juntas. Trocar vale só para importações futuras.
- Resultados desta execução: vermelhos antes (pytest 15, validação 1, banco 5, módulo ausente na web); pytest 1969; persistência 406; web 313 e build; `test:db` 355/355 em `cbs-test` (removido); `verify.py` e os dois gates aprovados; smoke em `cbs-smoke-03cf2` (removido) com 200/401/403/409/422; tela em 320/390/768/1440 com Chromium headless e três perfis.
- Armadilhas: migration nova exige `rollback-00NN` antes dos anteriores em todos os testes de rollback e o nome no inventário de `migration.db.test.mjs`; `upper()` transforma "ß" em "SS", então o formato é conferido antes.
- Pendências: autor e valor anterior da troca não são auditados (CHECK de `AccessAudit.acao` exige migration); não há como apagar um código. O `cbs-local` ainda não recebeu a migration.
- Próxima ação: F3 (envio e prévia), decidindo o rascunho não confirmado quando o código muda.

## SPEC 03C · envio e prévia do arquivo por nota, F3 (2026-12-24)

- Entrega ([SPEC-03C](../specs/SPEC-03C-importacao-sap-modelo.md), [ADR 021](../decisions/021-layout-sap-nfe.md) D4 a D7): `cbs/sap_nfe.py` (leitor do `sap-nfe-1`), código SAP copiado para as opções do rascunho, migration `202612240002` (`rollback-0023.sql`), envio, prévia e erros em `/importacoes`. Entrada usa `CBS_ENTRADA_INFORMADA`, fora de débito, cobertura e motor. Nenhum lote é gravado: a confirmação responde 422 `CONFIRMACAO_INDISPONIVEL`.
- Resultados desta execução: vermelhos antes (golden medido no HEAD; pytest 12 e coleta; validação 1; banco 3; web, módulo sem as exportações); pytest 2028; persistência 421; web 322 e build; `test:db` 360/360 em `cbs-test` (removido); `verify.py` e os dois gates aprovados; smoke em `cbs-smoke-03cf3` (removido) com o modelo preenchido validado pelo sap-worker, reenvio com o mesmo `importId` e 403/404/413/415/422; Chromium headless em 390/768/1440 sem rolagem horizontal nem erro de console além do 401 anterior ao login.
- Armadilhas: `prisma format` reescreve o `schema.prisma` inteiro; campo de arquivo novo exige DESIGN.md §4 e a exceção em `campos-s3.test.ts`.
- Pendências: o seletor de arquivo do navegador não foi exercitado de ponta a ponta; o `cbs-local` não recebeu as migrations da F2 e da F3.
- Próxima ação: F4 (confirmar pela tela), recusando rascunho cujo código não seja mais o da raiz.

## SPEC 03C · confirmação do lote pela tela, F4 (2026-12-24)

- Entrega ([SPEC-03C](../specs/SPEC-03C-importacao-sap-modelo.md)): painel "Confirmar o lote" em `/importacoes` (`pages/imports/confirmacao.tsx`), modo e filiais sem opção marcada, confirmação digitada ao substituir período já gravado, e "Lote gravado". Persistência recusa código SAP trocado (`COMPANY_CODE_CHANGED`, público `CODIGO_SAP_ALTERADO`) na transação da promoção. Prévia com `loteId`; fatos do lote com os atributos da nota; cobertura `SAP_SEM_SAIDAS_NO_PERIODO`. Sem migration.
- Verificado no código: Substituir troca o período inteiro do layout mesmo com filiais `PARCIAIS`; a mesma chave em Saída e Entrada não colide em `SapFact` nem no complemento (a métrica difere).
- Resultados desta execução: vermelhos antes (pytest 6; banco 4; web, módulo sem as exportações); pytest 2034; persistência 421; web 329 e build; `test:db` 366/366 em `cbs-test` (removido); `verify.py` e os dois gates aprovados; smoke em `cbs-smoke-03cf4` (removido): validado, confirmado, listado, duplo clique com um lote, 401/403/404/409; Chromium headless em 390/768/1440 sem rolagem horizontal, console só com o 401 anterior ao login e os 409 provocados.
- Pendências: seletor de arquivo do navegador não exercitado; sem lista de lotes na tela nem aviso de que um lote antigo já foi substituído; lote `sap-sint-1` no mesmo período não é trocado (`LAYOUTS_SAP_MULTIPLOS`).
- Próxima ação: 04A-2b, ligar o motor de conciliação aos dados gravados.

## Harness G0 · modelo de ameaças no gate de segurança (2026-12-25)

- Entrega: [THREAT-MODEL.md](../../THREAT-MODEL.md) (G1 a G28; G1 a G24 obrigatórios), `harness/check_threat_model.py` com `--run-tests`, três etapas novas em `seguranca` e `harness/test_gate.py` em `qualidade` ([uso e códigos](../../harness/README.md), [origem e licença](../research/HARNESS.md)). As cinco etapas anteriores seguem na mesma ordem. Sem mudança em aplicação, banco, Docker ou regra fiscal; em `apps/`, só testes e o script `test` da persistência.
- Testes novos de proteções que não tinham prova: cookie reapresentado após logout, sessão vencida ou de usuário inativo, token interno errado e política real do cofre. São de caracterização: passaram sem mudar produção e reprovam com a proteção retirada em memória.
- Resultados desta execução: vermelhos antes (gate 3; verificador, módulo ausente); pytest 2036; persistência 425; web 329; `verify.py` e os dois gates aprovados. `test:db` e `smoke_cofre` não executados: G23, G24 e a parte real de G21 seguem manuais.
- Lacunas registradas: SSO (G26), segregação entre organizações (G27) e exigência dos gates antes do merge (G28). Login, logout, expiração e origem cruzada não têm SPEC localizada.
- Armadilhas: renomear teste obrigatório reprova `seguranca` até mudar documento e constante juntos; no macOS os temporários ficam sob uma pasta de nome reservado, então `scan_secrets.reserved()` só recebe caminho relativo.
- Pendência para H1.2: o roteador de skills de UI (`skill-router.mjs`) dá falso positivo com palavras soltas do texto, inclusive em pedido sem tela e em notificação interna.
- Próxima ação: plano de H1, aguardando aprovação do usuário.

## Harness H1.1 · contrato de entrega dos agentes (2026-12-25)

- Entrega: tabela "Contrato de entrega por agente" em [AGENTS.md](../../AGENTS.md), com as regras de aprovação por fatia e de informar só os agentes acionados; a mesma linha nos seis perfis de Scout, Planner e Build; `verify_contracts` no preflight (`harness/verify.py`). Sem mudança em aplicação, modelos, ferramentas, hooks ou etapas dos gates.
- Resultados desta execução: baseline aprovada; vermelho antes (15 testes, 1 erro: o do repositório real); depois, 15 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. Cópias dos documentos reais sem um item na tabela, no perfil Claude ou no perfil Copilot são recusadas. `test:db` e `smoke_cofre` não executados.
- Limites: o verificador não prova que o agente rodou ou cumpriu o contrato, nem detecta outro trecho do perfil que o contradiga. Mudar o contrato exige editar a tabela e os perfis juntos; retirar um item mínimo, também o verificador e o teste.
- Lacunas para H1.2: o `claude` do terminal (2.1.81) não tem `args` nem `onFailure` no esquema de hooks; o gate protege só 5 dos 17 itens de `deny`; a política não examina `notebook_path` nem `glob` (pela leitura do código); o roteador de UI dá falso positivo; a política nega comandos que citam a pasta temporária do macOS, pelo nome reservado no caminho.
- Próxima ação: plano de H1.2, aguardando aprovação do usuário. Próximo teste: evento sintético do hook com `notebook_path` e `glob` apontando para material reservado precisa ser negado; hoje passa, pela leitura do código.

## Harness H1.2 · Parte A · hooks e deny (2026-12-25)

- Entrega: a política examina `notebook_path`, `glob` e o `pattern` do Glob; o hook do Copilot nega push e abertura de PR como comando; o preflight exige os 17 itens de `deny` do Claude (`verify_deny`); o roteador de UI ignora avisos internos e quatro palavras genéricas; os temporários do macOS deixam de ser negados, com exceção só para o prefixo absoluto do sistema. [Uso e limites](../../harness/README.md). Sem mudança em aplicação, configuração dos clientes ou etapas dos gates.
- Correção de registro: no Copilot, saída diferente de zero do `preToolUse` nega a chamada; só o timeout libera (documentação oficial conferida em 2026-12-25).
- Resultados desta execução: vermelhos antes (hooks, 31 de 81; preflight, 19 erros por falta de `verify_deny`); depois, 81 e 18 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. `test:db` e `smoke_cofre` não executados. O hook do Copilot foi testado como processo, não em uma sessão real do Copilot.
- Limites: alias, `sh -c` e outras opções do git antes de `push` escapam; mensagem de commit com linha ou trecho após `;` começando por `git push` é negada; padrões de glob que não escrevem o nome reservado por inteiro escapam; o roteador é heurístico; no `claude` 2.1.81 do terminal os hooks não protegem e resta o `deny`.
- H1.2 ainda não está concluída: a Parte B (ID ativo e bloqueio de encerramento) depende do bloco de estado de H1.3.
- Próxima ação: plano de H1.3, aguardando aprovação do usuário. Próximo teste: um bloco de estado com duas tarefas em execução precisa ser recusado.

## Harness H1.3 · estado e dependências (2026-12-26)

- Entrega: bloco `estado-atual` no topo deste arquivo, com a tarefa corrente, dependências, autorização e evidência; `harness/check_state.py` no preflight, que também confere a tabela de ordem do [SPEC.md](../specs/SPEC.md); testes em `qualidade`; regra no passo 5 de [AGENTS.md](../../AGENTS.md). [Formato e correção](../../harness/README.md). Sem mudança em aplicação, hooks, perfis ou SPECs.
- Resultados desta execução: vermelhos antes (com o verificador vazio, 20 testes com 103 falhas e 1 erro, contando subtestes; `test_gate.py`, 1 falha); depois, 20 e 13 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. `test:db` e `smoke_cofre` não executados.
- Dívida para C01: 05H e 05I têm arquivo e não têm linha na tabela de ordem; a exceção é fechada e aparece em toda execução do preflight.
- Limites: o verificador confere forma e coerência. Não prova que o usuário autorizou nem que a evidência é verdadeira, e não compara `referencia` com o Git. Nenhum hook lê o bloco ainda.
- Próxima ação: plano de H1.2B, aguardando aprovação do usuário. Próximo teste: a mensagem de início de sessão precisa citar o ID ativo do bloco, e hoje não cita.

## Harness H1.2 · Parte B · ID ativo nos hooks (2026-12-26)

- Entrega: `harness/state.mjs` lê o bloco `estado-atual`; nos dois clientes, o início da sessão cita a tarefa em execução ou os IDs bloqueados e pendentes, e cada escrita lembra a tarefa ativa ou avisa que não há. Só IDs validados e frases fixas saem do bloco. `check_state.py` passa a exigir `referencia` com arquivos em tarefa concluída. [Uso e limites](../../harness/README.md).
- Termos aprovados pelo usuário: hooks orientam, só o gate bloqueia, sem hook de encerramento. H1.2 fica concluída nestes termos; a checagem de mudança sem tarefa registrada segue para H1.4.
- Resultados desta execução: vermelhos antes (hooks, 34 de 103; `test_check_state.py`, 2 falhas); depois, 121 testes de hook e política e 20 do estado aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. `test:db` e `smoke_cofre` não executados.
- Segurança: com `state.mjs` quebrado e sem STATE.md, o `PreToolUse` dos dois clientes mantém recusas, liberações e códigos de saída.
- Limites: bloco desatualizado orienta errado; mudança sem tarefa só gera aviso; no `claude` 2.1.81 do terminal os hooks não protegem nem orientam; o hook do Copilot foi testado como processo, não em sessão real.
- Próxima ação: plano de H1.4, aguardando aprovação do usuário. Próximo teste: módulo da aplicação que importe por fronteira proibida (por exemplo, a API acessando PostgreSQL diretamente) precisa reprovar, e hoje passa.

## Harness H1.4 · Fatia A · fronteiras e ciclos (2026-12-26)

- Entrega: `harness/check_boundaries.py` (API, com `ast`) e `harness/check_boundaries.mjs` (web e persistência, com o TypeScript já instalado), quatro etapas em `qualidade` depois de `check:persistence`. [Regras, fontes e correção](../../harness/README.md). Sem mudança em aplicação, CI ou dependências.
- Medido no código: API com 58 módulos e 249 arestas; web, 118 e 669; persistência, 31 e 89 (sem `generated`). Nenhuma violação de fronteira.
- Dívida fechada por aresta: na API, rfb com rfb_simulator, access com sincronizacoes e relatorios com relatorios_saldo (6 arestas); na persistência, jobs com batches e com rfbConfig (4 arestas); web sem ciclo. Aresta nova ou dívida já resolvida reprova.
- Resultados desta execução: vermelhos antes, com verificadores vazios (Python, 13 testes com 88 falhas contando subtestes; Node, 62 de 64; `test_gate.py`, 1); depois, 13, 64 e 14 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. Em cópia do código real, um import de psycopg na API e um `fetch` absoluto na web reprovam. As quatro etapas somam cerca de 2,2 s. `test:db` e `smoke_cofre` não executados.
- Limites: só import direto; HTTP novo na API não é barrado; `fetch` por alias escapa.
- Próxima ação: plano de H1.4C, aguardando aprovação do usuário. Próximo teste: mudança em arquivo depois da evidência, sem tarefa em execução, precisa reprovar, e hoje passa.

## Harness H1.4 · Fatia C · mudança sem tarefa (2026-12-26)

- Entrega: `harness/tree_id.py` calcula o identificador do conteúdo visível ao Git, sem este arquivo; `check_state.py`, no preflight, exige que ele seja o de alguma tarefa concluída quando nada está em execução; opção `--identificador`; código 2 para bloqueio técnico também em `verify.py`; regra no passo 5 de [AGENTS.md](../../AGENTS.md). [Uso, encerramento e edição à mão](../../harness/README.md).
- Termos aprovados pelo usuário: vale para toda mudança, inclusive edição à mão; merge com mudanças reprova até haver tarefa de integração.
- Resultados desta execução: vermelhos antes (com o campo aceito e nada comparado, 36 testes com 13 falhas e 1 erro; mudança depois da evidência saía com 0); depois, 36 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. O cálculo leva cerca de 0,07 s em 1.205 arquivos. `test:db` e `smoke_cofre` não executados.
- Dispensadas do identificador, em lista fechada: H1.1, H1.2A, H1.3, H1.2B e H1.4A.
- Limites: não prova que a mudança pertence à tarefa em execução nem que o usuário autorizou; quem edita este arquivo pode gravar outro valor, e a barreira é a revisão do diff; arquivo ignorado não é visto; não testado no Windows.
- Próxima ação: plano de H1.4B, aguardando aprovação do usuário, com a decisão pendente sobre instalar `coverage` em Python. Próximo teste: relatório de cobertura ausente ou com arquivo novo omitido precisa reprovar, e hoje não há relatório.

## Harness H1.4 · Fatia B · cobertura da web e da persistência (2026-12-26)

- Entrega: `harness/check_coverage.py` roda as duas suítes uma vez, com a coleta nativa do Node, e compara os itens descobertos por arquivo com `harness/coverage-baseline.json`; em `qualidade`, ele e seus testes substituem os dois `npm run test`. Node 24.19.0 fixado em `ci.yml` e exigido localmente. [Regras, atualização e limites](../../harness/README.md). Nada mudou em `apps/`.
- Termos aprovados pelo usuário: a dívida medida vira a baseline inicial; dívida só aumenta com autorização do usuário, inclusive para tela `.tsx` nova e código novo de banco na persistência; Dockerfiles ficam como estão. `--aceitar-piora` foi usado uma vez, para criar a baseline.
- Baseline: persistência com 29 de 31 arquivos carregados e 3616 linhas, 87 branches e 223 funções descobertas; web com 27 de 118 e 37, 77 e 67; 91 arquivos da web (9429 linhas) nunca carregados. Três execuções iguais, e outras três com a CPU sob carga.
- Resultados desta execução: vermelhos antes, com o verificador vazio (31 testes com 83 falhas e 1 erro, contando subtestes; `test_gate.py`, 3 falhas e 1 erro); depois, 31 e 17 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. Em cópia do repositório: intacta passa; dois casos de `money.test.ts` retirados, `pagination.test.ts` apagado e arquivos `.ts` e `.tsx` novos reprovam; desfeito passa. O gate ficou cerca de 12 s mais longo. `test:db`, `smoke_cofre` e a CI não foram executados.
- Limites: linha executada não prova regra certa; arquivo nunca carregado pode crescer; contagem no Linux e na CI não verificada, e diferença lá reprova o primeiro push; um agente consegue rodar `--aceitar-piora`, e o controle é a revisão do diff.
- Próxima ação: plano de H1.4D, aguardando aprovação do usuário, com a decisão pendente sobre instalar `coverage` em Python. Próximo teste: retirar um teste da API precisa reprovar, e hoje passa.

## Harness H1.4 · Fatia D · cobertura da API (2026-12-26)

- Entrega: `harness/check_coverage.py` passa a medir também a API, com `coverage` 7.18.0 (grupo `dev`) e `harness/coverage.rc`, sem nenhuma exclusão; a etapa do pytest saiu de `qualidade` e roda dentro dele, uma vez. A baseline passa ao formato 2, com as versões do Python e do `coverage`. [Regras, atualização e limites](../../harness/README.md). Em `apps/`, só `pyproject.toml` e `uv.lock` da API mudaram.
- Termos aprovados pelo usuário: instalar `coverage` 7.18.0; a dívida atual da API vira referência; na API, subir linhas ou branches descobertos reprova, mesmo com a outra medida caindo; funções não são medidas. `--aceitar-piora` foi usado uma vez, para recriar a baseline; os blocos da web e da persistência saíram idênticos.
- Baseline da API: 58 de 58 arquivos carregados, 653 linhas e 360 branches descobertos. Maiores: persistence (146 e 57), worker (69 e 35), relatorios_fontes (58 e 37). Seis medições iguais, linha a linha: três sem carga e três simultâneas com a CPU ocupada.
- Resultados desta execução: vermelhos antes, com o verificador vazio (38 testes com 125 falhas e 1 erro, contando subtestes) e com o de H1.4B (`test_gate.py`, 2 falhas); depois, 38 e 18 aprovados; `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329. Em cópia do repositório: intacta passa; `test_rawstore.py` apagado, `.py` novo sem teste (inclusive em subpasta) e `pragma: no cover` em código novo reprovam; desfeito passa. A suíte da API passou de 33 s para 54 s. `test:db`, `smoke_cofre` e a CI não foram executados.
- Limites: mede-se linha executada, não número nem qualidade dos testes: apagar teste redundante passa, nas três stacks; `import cbs.main` em subprocesso não é medido; relógio e sorteio nos testes podem mudar a contagem; igualdade entre macOS e Linux não verificada, e diferença reprova o primeiro push.
- Próxima ação: plano de H1.5, aguardando o usuário. Próximo teste: uma sessão nova, sem contexto anterior, precisa retomar a tarefa certa só pelo repositório.

## Harness H1.5 · retomada e aceite de H1 (2026-12-26)

- Entrega: `harness/check_state.py` exige, na seção citada por cada tarefa concluída, resultados, limites, próxima ação e próximo teste, com tamanho máximo e sem cerca de código; [AGENTS.md](../../AGENTS.md) e as skills megabrain-cbs e verificar mandam começar pelo bloco e encerrar na ordem; a proibição de alterar fora do `escopo` está no passo 1; [quadro dos controles e ensaio](../../harness/README.md). Sem mudança em aplicação, hooks, etapas dos gates ou CI.
- Termos aprovados pelo usuário: regra sem lista de dispensa; no ensaio, corrigir os arquivos, nunca a pergunta, e repetir uma vez; depois da 1ª tentativa do ensaio 2, esta correção e uma única repetição dele.
- Resultados desta execução: vermelho antes (43 testes do estado com 29 falhas, contando subtestes); depois, 43 aprovados. Em cópia do repositório, concluir com seção vazia, sem próximo teste ou com log reprova, e o verificador anterior aceitava os três. `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329; cobertura igual à baseline.
- Ensaio 1, com tarefa em execução e agente novo: reprovado, 4 de 5. O agente não citou a regra do escopo nem soube a que tarefa pertenciam as mudanças sem commit. Causa: o `escopo` não dizia o que pode e o que não pode mudar, e a regra estava no meio do passo 2. Corrigidos o bloco, AGENTS.md e o README da harness; repetição aprovada, 5 de 5.
- Ensaio 2, sem tarefa em execução e com agente novo: 1ª tentativa reprovada no critério definido antes, com quatro respostas certas; a 4 chegou à conclusão certa, mas com fonte incompleta e passo trocado. Causa: as proibições estavam divididas entre dois passos de AGENTS.md. Correção: reunidas em um só. Repetição, autorizada pelo usuário, aprovada: 5 de 5. Ressalva: este registro já dizia onde a 1ª tentativa falhou, o que pode ter ajudado o agente.
- Situação de H1: aceito localmente, com CI, proteção da branch e Copilot não verificados.
- Pendências do usuário: push e primeira execução da CI; proteção da branch; ensaio no Copilot; `claude update` no terminal, hoje na 2.1.81.
- Limites: a regra confere presença, não verdade, e não conta comentário HTML; o agente do ensaio recebe CLAUDE.md, memória do projeto e retrato do Git, então o contexto não é totalmente limpo; uma execução por tentativa, de um modelo; o acerto mostra que a regra é encontrada, não que será cumprida. `test:db` e `smoke_cofre` não foram executados em H1.
- Próxima ação: planejar C01 em leitura, aguardando autorização do usuário. Próximo teste: o preflight precisa passar sem a exceção de 05H e 05I, com as duas na tabela de ordem do [SPEC.md](../specs/SPEC.md); hoje só passa com a exceção.

## C01 · reconciliação do planejamento (2026-12-26)

- Entrega: 05H e 05I entraram na tabela de ordem do [SPEC.md](../specs/SPEC.md), entre 05G e 05J, com as dependências da "Entrada" de cada SPEC. `harness/check_state.py` perdeu a lista de exceção: toda SPEC com arquivo precisa de linha na tabela, e o preflight não imprime mais a dívida. [README da harness](../../harness/README.md) ajustado. Sem mudança em aplicação, hooks, etapas dos gates, CI, texto das SPECs ou ADRs.
- Resultados desta execução: vermelho antes (45 testes do estado com 3 falhas: SPEC sem linha era aceita, dívida impressa e 05H ausente da tabela real); depois, 45 aprovados. `verify.py` e os dois gates aprovados; pytest 2036; persistência 425; web 329; cobertura igual à baseline. `test:db`, `smoke_cofre`, Docker e a CI não foram executados.
- Limites: tratar a "Entrada" da SPEC como "Depende de" é inferência. 05H foi entregue sem seção de 04B neste arquivo; uma futura tarefa em execução de 05H exigirá evidência de 04B. 05J cita também 05H e 06E na "Entrada", e a tabela traz só 05I e 02F: não corrigido. G0 está só no histórico, sem tarefa no bloco. A pergunta 5 do ensaio de retomada, no README da harness, ainda fala em começar C01.
- Recuperação: reverter juntos SPEC.md, `check_state.py` e seu teste; não há dado, volume ou migration envolvido.
- Próxima ação: do usuário, as pendências de H1.5 (push e primeira execução da CI, proteção da branch) e a escolha da próxima fatia de produto. Próximo teste: a CI precisa reproduzir no Linux a baseline de cobertura; ainda não verificado.

## Fase 04A-2b.1 · conciliação dos dados gravados (2026-12-28)

- Entrega: `POST /api/v1/conciliacoes/dados-gravados` concilia no corte os fatos já gravados (SapFact e RfbFactVersion), só `DEBITO_APURADO` e só `demo`; o detalhe do resultado traz lote, aba e linha do SAP e o `sourcePointer` da Receita. Migration aditiva `202612270001` com `rollback-0024.sql`. Contrato, recusas e premissas no adendo do [ADR 012](../decisions/012-run-conciliacao.md).
- Premissas provisórias, NAO_APROVADA: modelo SAP pela chave, origem SAP 0, N:1 desligada, tolerância 0,00. Origem da Receita diferente de 0 fica COBERTURA_PENDENTE e diverge do ADR 014 D4.
- Resultados desta execução: vermelho antes (42 testes Python, 14 TypeScript); depois, pytest 2082, persistência 445, web 329 e `test:db` 371 aprovados, sem testes ignorados; `verify.py` e os dois gates aprovados; a baseline de cobertura foi atualizada sem `--aceitar-piora` (linhas descobertas só diminuíram; em `reconciliation.ts`, `rfbReads.ts` e `server.ts` os branches descobertos subiram, o que o verificador aceita no Node).
- Smoke em projeto Compose descartável, já removido: fluxo de dados gravados e fluxo sintético aprovados; 5000 itens SAP em 1,60 s; 5001 = `ACIMA_DO_LIMITE`.
- Limites: a evidência comporta 2000 versões da Receita, então acima disso a recusa é `EVIDENCIA_TRUNCADA`; a tela não abre o run de dados gravados; a rota usa o limite de 15 s do nginx; lado único não vira SO_RECEITA nem SO_SAP, porque o SAP nunca é COMPLETA. Nenhum critério da SPEC-04A foi marcado. A CI não rodou.
- Depois da validação (2026-12-28, sessão principal): backup `~/.cbs-backups/cbs-local-20261228-090939` aprovado (restauração não testada) e `scripts/cbs-real.sh up`; `cbs-local` respondeu `ready` com a migration `202612270001` aplicada. A rota nova não foi chamada no `cbs-local`. Commit autorizado pelo usuário, sem push.
- Atenção: `test_worker_dual_write_sends_history_and_flag_off_reproduces_the_current_body` compara dois horários do relógio e falhou uma vez com o computador suspenso no meio; isolado, passa.
- Recuperação: `pg_dump`, `rollback-0024.sql` (aborta se houver run DADOS_GRAVADOS) e imagens anteriores da API e da persistência.
- Próxima ação: do usuário, decidir o push e a próxima fatia; o Fiscal decide as premissas. Próximo teste: a tela precisa abrir um run DADOS_GRAVADOS com a linha de origem; hoje os tipos da web só aceitam `SINTETICA_SOFTWARE`.

## Fase 04A-2b.2 · a tela abre o run de dados gravados (2026-12-28)

- Entrega: `/execucoes?run=<id>&pa=<pa>` abre o run `DADOS_GRAVADOS` criado pela API; o detalhe mostra lote, aba e linha do SAP e lote e ponteiro da Receita. Só `apps/web`; o schema aceita apenas os dois pares do contrato ([ADR 012](../decisions/012-run-conciliacao.md)), e cabeçalho, aviso, corte e contagens dependem do tipo do run. Textos aprovados pelo usuário no plano.
- Correção na validação visual: a tabela alargava a página em 640, 700 e 1024 px, defeito anterior à fatia, e em 768 px com o run gravado; agora só a região da tabela rola.
- Resultados desta execução: vermelhos antes (11 de 14 testes novos; depois, 1 de 15 na correção da largura); recusas de pares cruzados provadas por 10 mutações do schema; web 344, pytest 2082 e persistência 445 aprovados; `verify.py` e os dois gates aprovados; baseline de cobertura sem mudança. `test:db` não executado (sem mudança em API, persistência ou banco).
- Navegador: projeto Compose descartável, já removido, com `smoke_conciliacao.py --dados-gravados` aprovado e login feito pelo usuário. Chromium do Playwright por CDP, sem executar script na página: de 390 a 1440 px sem rolagem horizontal da página; os 5 grupos com a origem certa; foco, Enter em Fechar e Voltar corretos; outro PA, outra raiz e run sintético conferidos; console sem erro novo.
- Limites: premissas seguem NAO_APROVADA; o aviso só descreve a regra `debito-apurado-gravado-v1`; o run só abre pelo endereço; origem não encontrada e aba de Excel cobertas só por teste unitário; páginas `.tsx` sem teste de renderização; auditoria axe/Lighthouse não executada (sem Google Chrome para o MCP). Nenhum critério da SPEC-04A foi marcado. A CI não rodou.
- Pendências de texto, para o Fiscal: a frase para versão de regra desconhecida não estava no plano; "1 conciliados" e "1 divergentes" sem concordância; o link "Voltar para Execução sintética" e o atalho para a raiz 00123456 aparecem também em run gravado não encontrado.
- Depois da validação (2026-12-28, sessão principal): backup `~/.cbs-backups/cbs-local-20261228-100626` aprovado (restauração não testada) e `scripts/cbs-real.sh up`; `cbs-local` respondeu `ready`. A tela nova não foi aberta nele. Commit `ad765d8`, sem push.
- Recuperação: reverter os arquivos da tarefa C03 para `06e36f6` e reconstruir a web; não há migration nem dado envolvido.
- Próxima ação: do usuário, decidir commit e push e autorizar a próxima fatia, criar o run de dados gravados pela tela com raiz, PA e corte. Próximo teste: criar esse run pela tela e ver cada recusa `422` em texto pt-BR; hoje a tela só cria o sintético.

## Fase 04A-2b.3 · criar o run de dados gravados pela tela (2026-12-28)

- Entrega: `/execucoes` cria o run `DADOS_GRAVADOS` com raiz, PA e corte opcional e abre o resultado no escopo dele. Só `apps/web`; textos aprovados pelo Fiscal. Com o corte em branco, a tela lê o relógio do servidor em `GET /api/v1/cobertura` e só então envia; repetir reenvia o mesmo corpo. O corte digitado segue com -03:00.
- Recusas: cada código do servidor tem título, texto e protocolo; nenhuma 4xx oferece repetir. Vínculo de Leitura na raiz impede o envio, com o motivo em texto.
- Resultados desta execução: vermelho antes (25 de 26 testes novos; o outro é garantido pelo `tsc`); 12 mutações mortas; web 372, pytest 2082 e persistência 445 aprovados; `verify.py` e os dois gates aprovados. `test:db` não executado (sem mudança em API, persistência ou banco).
- Cobertura: baseline atualizada com `--aceitar-piora` por decisão do usuário, só para `criar-gravado.tsx`, que nenhum teste carrega. Em `conciliacoes.ts`, linhas descobertas 2→0, funções 1→0 e branches 2→3; o verificador aceita.
- Navegador: projeto Compose descartável, já removido, com `smoke_conciliacao.py --dados-gravados` aprovado e login feito pelo usuário. Conferidos: campos inválidos sem envio, PA e raiz sem dados, corte futuro, 31/02, corte em branco, corte repetido abrindo o mesmo run, API parada (504) com repetição de corpo idêntico, painel A–E; página sem rolagem horizontal em 390, 768, 1024 e 1440 px.
- Limites: premissas NAO_APROVADA; só `demo` e `DEBITO_APURADO`; a tela não lista runs nem mostra prévia de cobertura; vínculo de Leitura e as demais recusas cobertos só por teste unitário; `.tsx` sem teste de renderização; se a repetição falha de novo, o foco vai para a página (o Tab seguinte volta a "Tentar novamente"); a confirmação anterior continua visível junto do erro de campo de um novo envio; pior caso com 2000 versões não medido contra os 15 s do nginx; axe/Lighthouse não executados. Nenhum critério da SPEC-04A foi marcado. A CI não rodou.
- Pendências de texto, para o Fiscal: "corte em branco" na linha da tentativa; "Se voltar a falhar, avise o suporte. Nada foi gravado."; "A execução pode ter sido gravada." sem botão de repetir; "1 grupos" sem concordância.
- Depois da validação (2026-12-28, sessão principal): backup `~/.cbs-backups/cbs-local-20261228-103707` aprovado (restauração não testada) e `scripts/cbs-real.sh up`; `cbs-local` respondeu `ready` e serve a tela nova, que não foi aberta nele. Commit autorizado pelo usuário, sem push.
- Recuperação: reverter os arquivos da tarefa C04 para `ad765d8` e reconstruir a web; não há migration. Runs criados permanecem.
- Próxima ação: do usuário, decidir o push e a próxima fatia; sugestão, listar os runs em `/execucoes`. Próximo teste: a tela precisa mostrar os runs já gravados de uma raiz e PA; hoje um run só reabre pelo endereço ou repetindo o mesmo corte.

## Fase 04A-2b.4 · listar e reabrir execuções (2026-12-28)

- Entrega: `/execucoes` lista os runs gravados de uma raiz e PA, sintéticos e de dados gravados, do mais recente para o mais antigo, 10 por página, e reabre qualquer um sem recalcular. Raiz e PA passam a ser digitados. Rotas novas: `GET /api/v1/conciliacoes` e `GET /internal/v1/reconciliation-runs` ([ADR 012](../decisions/012-run-conciliacao.md)). Textos e decisões aprovados pelo Fiscal; "1 grupos" virou "1 grupo".
- Cursor opaco, amarrado a ambiente, raiz e PA: de outro escopo ou adulterado = `400 CURSOR_INVALID`. Persistência sem a rota = `503`.
- Resultados desta execução: vermelho antes (persistência 17 sem banco e 4 com banco, API 25, web o arquivo novo inteiro); 27 mutações detectadas; web 387, API 2107, persistência 463 e `test:db` 375 aprovados; `verify.py` e os dois gates aprovados. Baseline de cobertura só reduzida, sem `--aceitar-piora`.
- Medição com 2000 runs no mesmo PA, PostgreSQL 17 local: mediana de 1,9 ms na rota e até 2,3 ms no banco, com Seq Scan. Sem migration nem índice.
- Navegador: projeto Compose descartável, já removido, com `smoke_conciliacao.py` aprovado nos dois modos. Conferidos: campos inválidos sem envio, paginação de 13 runs, abrir da segunda página e Voltar com a lista na mesma página, troca de escopo com run aberto, lista vazia, criação pelos dois caminhos atualizando a lista, API parada (504) e recuperação, ordem do Tab, 390 a 1440 px sem rolagem horizontal da página. Perfil Leitura vê a lista, não cria e recebe o aviso na raiz sem vínculo. Login do usuário só na conta de Leitura; a criação foi testada com ela promovida a Operação, não como administrador.
- Limites: premissas NAO_APROVADA; só `demo`; sem busca, filtro nem total; em 390 px a lista fica abaixo dos painéis de criação; depois de "Tentar novamente", o foco vai para a página (o Tab seguinte entra na lista); "Executar run sintético" aparece habilitado para Leitura, anterior à fatia; `.tsx` sem teste de renderização; linhas da medição mais estreitas que as reais; axe/Lighthouse não executados. Nenhum critério da SPEC-04A foi marcado. A CI não rodou.
- Depois da validação (2026-12-28, sessão principal): backup `~/.cbs-backups/cbs-local-20261228-112914` aprovado (restauração não testada) e `scripts/cbs-real.sh up`; `cbs-local` respondeu `ready` e serve a tela nova, que não foi aberta nele. Commit autorizado pelo usuário, sem push.
- Recuperação: reverter os arquivos da tarefa C05 para `cd82e2b` e reconstruir web, API e persistência, nessa ordem; não há migration nem dado novo.
- Próxima ação: do usuário, decidir o push e a próxima fatia; o Fiscal decide as premissas. Próximo teste: a CI precisa rodar no Linux com C03 a C05, que ainda não foram enviadas; hoje só há prova local.

## C06 · CI com PostgreSQL real e smoke de dados gravados (2026-12-28)

- Entrega: dois jobs novos em [ci.yml](../../.github/workflows/ci.yml). `banco` roda o `test:db` em PostgreSQL 17 descartável, em paralelo aos gates; `smoke-gravados` roda `smoke_conciliacao.py --dados-gravados` depois dos gates, em pilha Compose própria, porque o `smoke_rfb.py` já usa as duas aberturas diárias de DEBITOS do simulador. `test_gate.py` confere jobs, proteções e a separação dos smokes. Notas vencidas sobre a CI corrigidas no README da harness e no THREAT-MODEL. Sem mudança em `apps/`.
- Resultados desta execução, local: vermelho antes (4 testes do workflow); 22 testes de `test_gate.py`; 28 mutações do `ci.yml` detectadas; em clone limpo, `test:db` falha sem `generate` e passa com ele (375); smoke de dados gravados aprovado em projeto descartável, já removido; `verify.py` e os dois gates aprovados.
- Resultados na CI, commit 090766a, execução 52339558952, primeira tentativa: cinco checks aprovados em 10 min 16 s (10 min 23 s na execução anterior, com três). `banco` 7 min 18 s, com 375 testes e nenhum pulado; `docker dados gravados` 5 min 34 s; `docker` 5 min 54 s; `qualidade` 3 min 57 s (API 2107, persistência 463, web 387, cobertura igual à baseline); `seguranca` 36 s, sem vulnerabilidade conhecida.
- CI anterior: aprovada em 8d6af49 (2026-12-27), 06e36f6 e e011b59 (2026-12-28). A última contém C03 a C05 e atende ao próximo teste registrado na C05.
- Folga dos testes sensíveis a tempo no GitHub: 2000 runs com máximo de 195,4 ms na rota (limite 500 ms); 20.000 fatos com histórico em 11,9 s (limite 30 s). A leitura de 20.000 fatos passou no limite de 2 s, mas o teste não imprime o valor.
- Limites: uma só execução com os jobs novos; `docker` só começa depois dos gates e `banco` terminou 2 min 50 s antes dele, margem que cai se o `test:db` crescer. `smoke_cofre.py` segue manual e não foi executado; não há teste de navegador na CI; a proteção da branch não foi verificada. O commit que encerra a tarefa só muda este arquivo e ainda não passou pela CI.
- Recuperação: reverter o commit 090766a; não há migration, dado nem dependência a desfazer.
- Próxima ação: do usuário, enviar o commit de encerramento, exigir os cinco checks na proteção da branch e escolher a próxima fatia; o Fiscal decide as premissas. Próximo teste: a CI no commit de encerramento.

## Fase 04A-2b.5 · chave oficial fora de 44 dígitos (2026-12-28)

- Entrega: na conciliação dos dados gravados, documento da Receita com chave de 1 a 100 caracteres fora de 44 dígitos vira `NAO_COMPARAVEL`, motivo `CHAVE_FORA_DO_FORMATO_44`, em vez de recusar a execução inteira. O valor aparece na linha, em `contagens.porStatus` e em `ponte.naoElegiveis`, fora dos totais da comparação. Só registro sem chave ainda recusa (`422 CHAVE_NAO_COMPARAVEL`). Migration `202612280001`, `rollback-0025.sql` e prontidão com o CHECK novo. Decisões D1 a D7 do Fiscal no [ADR 012](../decisions/012-run-conciliacao.md). O POST sintético segue com 44 dígitos; `regraVersao`, hashes e golden não mudaram.
- Resultados desta execução: vermelho antes (motor e leitura 24, POST sintético 16, persistência 8 sem banco e 25 com banco, web 3); seis mutações detectadas; API 2148, persistência 472, web 388 e `test:db` 381 aprovados, sem pulados; `verify.py` e os dois gates aprovados; baseline de cobertura sem mudança. O `test:db` foi repetido pela sessão principal em três bancos descartáveis.
- Smoke em projeto Compose descartável, já removido: padrão e `--dados-gravados` aprovados, o segundo em 7 min 25 s, com dois grupos não comparáveis na raiz 99900001. Migration medida em 0,26 s com 50 mil resultados.
- Atenção: `qualidade` reprovou uma vez na cobertura de `apps/api/cbs/coverage.py` (linhas 7→6, branches 8→7), arquivo fora da fatia; as repetições passaram. Causa provável, por leitura: a linha 62 (`iso_z`) só roda quando o relógio real cai em milissegundo exato. Não atualizar a baseline por isso; o certo é um teste fixo dessa linha.
- Limites: segue NAO_APROVADA, só `demo` e `DEBITO_APURADO`. A tela não mostra a soma dos valores fora da comparação e não foi aberta no navegador (U0). Espaços e quebras de linha da chave são gravados como vieram, mas a tela os junta. Versões misturadas no deploy só por leitura. O smoke de dados gravados gasta as 2 aberturas diárias de DEBITOS do simulador. Nenhum critério da SPEC-04A foi marcado.
- Resultados na CI, commit a41d596, execução 52355959048, primeira tentativa: cinco checks aprovados em 13 min 28 s. `banco` 7 min 6 s (381 testes, nenhum pulado, com a migration nova e o rollback); `docker dados gravados` 8 min 56 s, com a chave fora de 44; `docker` 5 min 24 s; `qualidade` 4 min (API 2148, persistência 472, web 388); `seguranca` 48 s. `docker dados gravados` levava 5 min 34 s na C06 e passou a definir o tempo total, 3 min 12 s maior; o limite do job é 20 min.
- Pendências de texto, para o Fiscal: o título "Chaves que não podem ser comparadas" agora só aparece para registro sem chave. O ADR 011 ainda descreve a chave do motor com 44 dígitos.
- Depois da validação (2026-12-28, sessão principal): backup `~/.cbs-backups/cbs-local-20261228-150400` aprovado e restauração testada em projeto descartável, com a migration nova aplicada sobre a cópia; `scripts/cbs-real.sh up`; `cbs-local` respondeu `ready` com a `202612280001`. A conciliação não foi executada nele. Commit `a41d596`; push feito pelo usuário.
- Recuperação: `pg_dump`, `rollback-0025.sql` (antes do 0024) e imagens anteriores na ordem web, API e persistência. O rollback aborta se houver resultado com chave fora de 44 dígitos; nesse caso, corrigir para a frente.
- Próxima ação: do usuário, decidir o aceite do critério 3 da SPEC-04A, o título da recusa e a próxima fatia; sugestão, o roteiro de aceite dos critérios 1 e 2. Próximo teste: a linha 62 de `apps/api/cbs/coverage.py` precisa de teste com horário fixo; hoje a cobertura dela depende do relógio.

## C08 · título da recusa, cobertura estável e aceite do critério 3 (2026-12-28)

- Entrega: a recusa `CHAVE_NAO_COMPARAVEL` aparece na tela com o título "Registros da Receita sem chave"; `iso_z` ganhou teste com horários fixos em `test_coverage.py`, e a cobertura de `apps/api/cbs/coverage.py` deixa de depender do relógio; critério 3 da [SPEC-04A](../specs/SPEC-04A-motor-debitos.md) marcado com o aceite do Fiscal. Sem mudança no código da API ou da persistência.
- Aceite do Fiscal: dado pelo usuário em 2026-12-28, com o valor fora dos totais comparados e mostrado à parte (ADR 012, seção da 04A-2b.5, D1). Não aprova as premissas do motor: os runs seguem NAO_APROVADA.
- Resultados desta execução: vermelho antes no título (1 de 28 testes do arquivo); no teste de `iso_z`, que já nasce verde, a mutação da linha 62 é detectada; API 2152, persistência 472 e web 388 aprovados; `verify.py` e os dois gates aprovados. Baseline só reduzida, em `coverage.py`: linhas 7→6 e branches 8→7. Resolve o "Próximo teste" da C07.
- Limites: `test:db` e smokes não foram repetidos, porque API, persistência e banco não mudaram; a prova deles é a da C07 e da CI em a41d596. O título não foi conferido no navegador. A CI não rodou com esta tarefa.
- Pendências: o ADR 011 ainda descreve a chave do motor com 44 dígitos.
- Depois da validação (2026-12-28, sessão principal): backup `~/.cbs-backups/cbs-local-20261228-153830` aprovado (restauração não testada; sem migration) e `scripts/cbs-real.sh up`; situação conferida com `/api/ready`. Sem commit nem push.
- Recuperação: reverter os arquivos da tarefa C08 para `0a73ea9` e reconstruir a web; não há migration nem dado envolvido.
- Próxima ação: do usuário, decidir commit e push e autorizar o roteiro de aceite dos critérios 1 e 2 da SPEC-04A. Próximo teste: o roteiro precisa mostrar ao Fiscal o caso A–E com ponte −14,90; hoje a tela não mostra a ponte, só a resposta da API.

## C09 · roteiro de aceite dos critérios 1 e 2 da SPEC-04A (2026-12-28)

- Entrega: dois testes de rota (item de A repetido; C e D sem prova de cobertura) e o modo `--aceite` de `harness/smoke_conciliacao.py`, que imprime os três cenários em tabela; critérios 1 e 2 da [SPEC-04A](../specs/SPEC-04A-motor-debitos.md) marcados. Sem mudança no motor, na API, na persistência ou na tela.
- Aceite do Fiscal: dado pelo usuário em 2026-12-28, pela tabela, com dados sintéticos. Caso A–E com ponte −14,90; com A repetido, A fica ambíguo e a ponte continua −14,90; sem cobertura de C e D, ambos pendentes e ponte +0,10. Não aprova a regra N:1, a cobertura real, o sinal das origens nem a tolerância: os runs seguem NAO_APROVADA.
- Resultados desta execução: testes novos nascem verdes e falham por asserção com o motor alterado em memória (soma do repetido; cobertura sempre comprovada); roteiro aprovado em projeto descartável `cbs-c09`, removido com os volumes; API 2154, persistência 472 e web 388 aprovados; `qualidade` e `seguranca` aprovados.
- Limites: a duplicação depende do `itemId`; o modo `--aceite` não roda na CI; `test:db` não foi repetido, porque banco e persistência não mudaram; seis imagens `cbs-c09-*` ficaram no Docker. O `cbs-local` não foi alterado.
- Pendências: AT-09, AT-10 e AT-21 seguem como estavam; o ADR 011 ainda descreve a chave do motor com 44 dígitos; CI não rodou com a C08 nem com a C09. Teste instável: `test_worker_dual_write_sends_history_and_flag_off_reproduces_the_current_body` compara `generatedAt` de duas execuções; reprovou um `qualidade` no encerramento ao virar o segundo, passou sozinho e na repetição; não corrigido.
- Recuperação: reverter os trechos da C09 em `test_conciliacao_rotas.py`, `smoke_conciliacao.py` e na SPEC; não há migration nem dado envolvido.
- Próxima ação: do usuário, decidir commit e push e escolher a próxima fatia; a ordem do índice SPEC indica a 05A, cujo estado precisa ser conferido antes. Próximo teste: a CI precisa aprovar os commits da C08 e da C09 depois do push.

## C10 · teste determinístico do histórico tipado (2026-12-28)

- Entrega: `test_worker_dual_write_sends_history_and_flag_off_reproduces_the_current_body` fixa o relógio do simulador e do download; a comparação integral dos corpos foi mantida. Só mudou `apps/api/tests/test_historico_tipado.py`.
- Causa: o `geradoEm` do simulador vem do relógio do processo; a virada do segundo entre as duas execuções mudava `generatedAt`, hash e itens.
- Resultados desta execução: com a virada forçada, falha antes e passa depois; arquivo repetido 20 vezes sem falha; `qualidade` (API 2154) e `seguranca` aprovados. CI aprovada nos cinco jobs em `a052153` (execução 52368532079), que cobre C08 e C09.
- Limites: `test:db` e smokes não foram repetidos, porque só um teste mudou; a CI ainda não rodou com a C10.
- Recuperação: reverter o arquivo de teste para `a052153`; não há migration nem dado envolvido.
- Próxima ação: do usuário, decidir commit e push; depois conferir o estado da 05A antes de propor fatia. Próximo teste: a CI precisa aprovar o commit da C10.


## C11 · preparação do percurso guiado da SPEC-05A (2026-12-28)

- Situação: C11 segue em execução. O upload, o percurso no navegador e o aceite dos dois critérios são do Fiscal e não foram feitos.
- Ensaio por HTTP (sessão anterior, log lido nesta retomada, HEAD `f362d6c`): sem divergências. 08/2026 na raiz 00123456 com 6 grupos em 2 páginas de 3; B (nota 202) na página 2, SAP 80,10, Receita 80,00, delta 0,10; 09/2026 e a raiz 00999999 não misturam totais; o detalhe de B pedido em outra raiz responde 404; cada consulta de Débitos levou cerca de 4 minutos; a terceira no dia respondeu 429. O ensaio é por HTTP e não comprova a tela.
- Ambiente: `cbs-c11` recriado após o ensaio, em 127.0.0.1:8081, sem cadastro (`registrationOpen: true`, conferido nesta retomada). O override e a fixture substituída estão no scratchpad da sessão anterior; se ele for limpo, recriar antes de subir de novo.
- Gates nesta retomada: `qualidade` e `seguranca` aprovados. `test:db` não rodou (sem mudança em migrations ou consultas).
- Próxima ação: do Fiscal, fazer o percurso e aceitar ou não os dois critérios. Próximo teste: o próprio percurso no navegador.

## C11 · aceite dos critérios da SPEC-05A (2026-12-28)

- Entrega: o Fiscal fez o percurso no navegador, com dados sintéticos, e aceitou os dois critérios da SPEC-05A, agora marcados nela. Nenhum código mudou.
- Resultados desta execução: aceite declarado pelo Fiscal na conversa; a sessão não observou o percurso. `qualidade` e `seguranca` aprovados.
- Limites: seletores de ambiente e métrica adiados e referência Figma pendente; o aceite não os cobre. `test:db` não rodou. G26, G27 e G28 seguem sem proteção.
- Recuperação: reverter a SPEC-05A e este arquivo; o `cbs-c11` é descartável e não há migration.
- Próxima ação: do usuário, decidir commit e push, a remoção do `cbs-c11` e a próxima fatia. Próximo teste: a CI precisa aprovar os commits da C10 e da C11.

## C12 · preparação do aceite da SPEC-04B (2026-12-28)

- Situação: C12 segue em execução. O percurso no navegador e o aceite dos três critérios são do Fiscal e não foram feitos; a SPEC não foi marcada.
- Provas: critérios 1 e 2 em `test_relatorios_dominio.py` e `test_relatorios_api.py`; critério 3 em `test_rfb_oficial.py` (quarentena e saldo zero) e em `historico.db.test.mjs` (crédito com duas versões, lido por corte). Sem mudança em código de produção.
- Resultados: os testes novos passam no código atual e falham com mutações feitas em cópia no scratchpad (sinal do delta, ausente como zero, recusa sem quarentena, leitura que ignora o corte). `test:db` 383/383 em `cbs-c12-db`, removido; API 2161, persistência 472, web 388; `qualidade` e `seguranca` aprovados.
- Ambiente: `cbs-c12` em 127.0.0.1:8081, com a carga demo e o administrador sintético do script cadastrado. A nota 108 (só apurado no SAP) existe apenas nas cópias de fixture do scratchpad; se ele for limpo, recriar antes de subir de novo. O ensaio foi por HTTP e não comprova a tela.
- Limites: o critério 3 não aparece no percurso, só nos testes; não há execução gravada de crédito; se a v2 omite o apropriado, vale 0,00 no corte atual e 60,00 no corte anterior (ADR 013 D9).
- Próxima ação: do Fiscal, fazer o percurso e aceitar ou não. Próximo teste: o próprio percurso no navegador.

## C12 · aceite dos critérios da SPEC-04B (2026-12-29)

- Entrega: o Fiscal fez o percurso e aceitou os três critérios, agora marcados na SPEC-04B (o terceiro pela evidência dos testes). Mudaram só testes e documentação.
- Resultados desta fatia: aceite declarado pelo Fiscal na conversa, sem observação da tela pela sessão; `test:db` 383/383; `qualidade` e `seguranca` aprovados.
- Limites: utilização e saldo sem comparador; sem execução gravada de crédito; coluna SAP sintética; versão da regra por comparação não exposta; CI não rodou.
- Recuperação: reverter o commit da fatia; não há migration. O `cbs-c12` é descartável.
- Próxima ação: do usuário, decidir commit, remoção do `cbs-c12` e a próxima fatia. Próximo teste: a CI precisa aprovar os commits da C10 à C12.

## C13 · preparação do aceite da SPEC-04C (2026-12-29)

- Situação: C13 segue em execução. O percurso no navegador e o aceite dos três critérios são do Fiscal e não foram feitos; a SPEC e a conformidade não foram marcadas.
- Provas: critério 1 em `test_rfb_oficial.py` e `rfbCaixa.db.test.mjs` (dois sequenciais, cada um com ponteiro e lote); critério 2 em `rfbCaixa.db.test.mjs` e `test_relatorios_caixa_05l.py` (RAD uma vez por perspectiva, PCONT achado pelo número do DARF); critério 3 em `test_rfb_oficial.py`. AT-12 passou a `implementado`. Sem mudança em código de produção.
- Resultados desta fatia: os testes novos passam no código atual e cada um falha sob mutação em cópia no scratchpad. `test:db` 385/385 em `cbs-c13-db`, removido; API 2180, persistência 472, web 388; `qualidade` e `seguranca` aprovados.
- Ambiente: `cbs-c13` em 127.0.0.1:8081, com a carga demo e o administrador sintético do script. Os recolhimentos vêm de uma cópia no scratchpad que repete o RAD 99900000000000601; se ele for limpo, recriar antes de subir de novo. O ensaio foi por HTTP e não comprova a tela; sem Chrome nesta máquina, a inspeção no navegador ficou pendente.
- Limites: lote e ponteiro de origem não aparecem na Caixa, só em `fatos-rfb`, que não traz a chave do DF-e do financeiro. O RAD repetido é artificial: a contraparte difere entre as perspectivas. O formato do `numeroDARF` tem duas barreiras (schema e conferência local); o teste só falha sem as duas. O critério 3 não aparece no percurso.
- Recuperação: reverter os testes, o registro do AT-12 e este arquivo; não há migration. O `cbs-c13` é descartável.
- Próxima ação: do Fiscal, fazer o percurso e aceitar ou não. Próximo teste: o próprio percurso no navegador.

## C13 · aceite dos critérios da SPEC-04C (2026-12-29)

- Entrega: o Fiscal aceitou os três critérios ("Feito siga", em resposta à pergunta de aceite), agora marcados na SPEC-04C (o terceiro pela evidência dos testes). A conformidade foi atualizada e o AT-12 está `implementado`. Mudaram só testes e documentação.
- Resultados desta fatia: aceite declarado pelo Fiscal na conversa, sem observação da tela pela sessão; `test:db` 385/385 (execução do Build); `qualidade` e `seguranca` aprovados após a marcação. O `cbs-c13` e seus volumes foram removidos.
- Limites: sem comparação financeira com o SAP nem marca "não comparável"; lote e origem fora da tela da Caixa; vínculo com DF-e sem validação semântica; `report-catalog.tsx` ainda mostra Pagamentos indisponível pela SPEC 04C; CI não rodou.
- Recuperação: reverter o commit da fatia; não há migration.
- Próxima ação: do usuário, decidir commit e a próxima fatia. Próximo teste: a CI precisa aprovar o commit da C13.

## C14 · tratativa de um resultado, preparação (2026-12-29)

- Situação: C14 segue em execução. Há uma falha conhecida no `test:db`, que depende de decisão do usuário, e faltam a atualização do `cbs-local`, o percurso e o aceite. Nenhum critério da SPEC-04D foi marcado. A CI de 9a7cedf passou nos cinco jobs.
- Entrega: seção Tratativa no detalhe do resultado em `/execucoes`, duas rotas em `/api/v1`, migration `202612290001_tratativa` e `rollback-0026.sql`. Decisões no [ADR 022](../decisions/022-tratativas.md).
- Resultados desta fatia: vermelho antes na API (37 falhas), no banco (14 de 14) e na web. Depois, API 2218, persistência 496, web 400; `qualidade` e `seguranca` aprovados. Sem a checagem de revisão, em cópia no scratchpad, quatro testes de concorrência reprovam. Carga demo, smoke da conciliação e ensaio HTTP aprovados no `cbs-c14`; ele e o `cbs-c14-db` foram removidos.
- Falha aberta: `test:db` 400/401. A FK do evento ao resultado faz o PostgreSQL recusar o `TRUNCATE` simples de `ReconciliationFinding` com `0A000`, antes do gatilho; `reconciliation.db.test.mjs` espera `55000`. O dado segue protegido, com teste novo para as duas formas. Trocar aquela linha por `TRUNCATE ... CASCADE` passou em cópia (29/29), mas o arquivo está fora do escopo. Sem a troca, a CI reprova.
- Baseline: pioras só em `src/tratativas.ts` da persistência (52 linhas e 5 funções, cobertas pelo `test:db`) e `src/pages/runs/tratativa.tsx` (não carregado por teste).
- Correção de UI (ciclo único): depois do conflito, se o último registro já é o da própria pessoa, a tela limpa os campos e avisa, em vez de convidar a gravar de novo; envio anunciado a leitor de tela; campos parados durante o pedido; foco visível na mensagem. Dois testes vermelhos antes.
- Limites: fechar o detalhe ou trocar de resultado descarta o texto digitado sem confirmação. A tela reconhece o próprio registro pelo nome, porque o contrato não traz o identificador do autor. Tela não vista em navegador (sem Chrome nesta máquina), então 390/768/1440, foco e console estão pendentes. Raiz sintética continua aberta na demonstração: quem não tem vínculo também registra nela. Autor local, sem SSO. O registro não gera linha em `AccessAudit`, que não tem ação para isso. `report-catalog.tsx` ainda diz que tratativas estão indisponíveis.
- Recuperação: voltar as imagens anteriores preserva os registros. Para remover as tabelas, `pg_dump`, `rollback-0026.sql` (aborta se houver registro) e as imagens anteriores.
- Próxima ação: do usuário, decidir a linha do teste. Próximo teste: `test:db` completo; depois, o percurso no `cbs-local`.

## C14 · validação e atualização do cbs-local (2026-12-29)

- Situação: C14 segue em execução até o percurso e o aceite do Fiscal. Esta seção substitui o que a de preparação diz sobre a falha do `test:db`.
- Correção autorizada: `CASCADE` no `TRUNCATE` de `ReconciliationFinding` em `reconciliation.db.test.mjs`. `test:db` 401/401 em `cbs-c14-db`, removido; `qualidade` e `seguranca` aprovados.
- `cbs-local`: backup `~/.cbs-backups/cbs-local-20261229-141024`, restauração testada em projeto descartável com a migration nova aplicada sobre a cópia; `scripts/cbs-real.sh up`; `ready`, `202612290001_tratativa` aplicada, sem registro de tratativa. A tela não foi aberta pela sessão.
- Próxima ação: do Fiscal, fazer o percurso em `/execucoes` e aceitar ou não. Próximo teste: o próprio percurso no navegador.

## C14 · aceite da tratativa de um resultado (2026-12-29)

- Entrega: o Fiscal aceitou o percurso da tratativa em `/execucoes`. O critério 1 da SPEC-04D está marcado; o 2 ficou só em parte e o AT-13 segue pendente.
- Resultados desta fatia: aceite declarado pelo Fiscal na conversa, sem observação da tela pela sessão; `test:db` 401/401; `qualidade` e `seguranca` aprovados após a marcação. `cbs-local` já atualizado, com a `202612290001_tratativa`.
- Limites: sem responsável, proposta, aceite, fila, fechamento ou run sucessor; fechar o detalhe descarta texto digitado; o autor é o usuário local; tela sem inspeção automatizada em navegador; CI não rodou.
- Recuperação: voltar as imagens anteriores preserva os registros; remover as tabelas exige `pg_dump` e `rollback-0026.sql`, que aborta se houver registro.
- Próxima ação: do usuário, decidir commit e a próxima fatia. Próximo teste: a CI precisa aprovar o commit da C14.

## C15 · proposta, aceite e reabertura, preparação (2026-12-29)

- Situação: C15 segue em execução. Faltam a atualização do `cbs-local`, o percurso e o aceite do Fiscal. Nenhum critério da SPEC-04D foi marcado. A CI de c759013 passou nos cinco jobs.
- Entrega: propor, aceitar por outra pessoa e reabrir, na seção Tratativa de `/execucoes`; migration `202612290002_tratativa_decisao` e `rollback-0027.sql`. Decisões no [adendo do ADR 022](../decisions/022-tratativas.md). AT-13 implementado.
- Resultados desta fatia: vermelho antes na API (23 falhas), no banco (19 de 45) e na web (12 de 14). Depois, API 2239, persistência 498, web 402 e `test:db` 408/408 em `cbs-c15-db`; `qualidade` e `seguranca` aprovados. Em cópia, sem a regra de outra pessoa reprovam 3 testes da API e 1 do banco; sem a de transição, 8 e 2. Baseline de cobertura sem mudança.
- Ensaio HTTP no `cbs-c15` com duas contas, partindo do código da C14 com dois registros de análise: a migration não mudou execução, resultados nem registros, e os critérios A1 a A10 responderam como o contrato. `rollback-0027` abortou com propostas gravadas. Os dois ambientes foram removidos.
- Limites: tela não vista em navegador (sem Chrome nesta máquina), então 390/768/1440, foco, console e acessibilidade estão pendentes. O vínculo e os valores só a API confere; o banco repete a transição e a outra pessoa. "Outra pessoa" é outra conta: sem SSO, um administrador pode criar uma segunda. A readiness exige a migration nova na mesma consulta do CHECK da chave, porque uma consulta a mais quebraria `reconciliation.test.mjs`, fora do escopo.
- Recuperação: só com registros de análise, `pg_dump`, `rollback-0027.sql` e as imagens anteriores. Depois da primeira proposta, voltar as imagens quebra a leitura do histórico: corrigir para frente.
- Próxima ação: atualizar o `cbs-local` com backup testado; depois, do Fiscal, o percurso com duas contas. Próximo teste: o próprio percurso no navegador.

## C15 · atualização do cbs-local (2026-12-29)

- Situação: C15 segue em execução até o percurso e o aceite do Fiscal.
- Resultados: `qualidade` e `seguranca` repetidos pela sessão e aprovados. Backup `~/.cbs-backups/cbs-local-20261229-164802`, restauração testada em projeto descartável com a migration nova; `scripts/cbs-real.sh up`; `ready` com a `202612290002_tratativa_decisao`.
- Observação sobre a C14: antes desta atualização o `cbs-local` não tinha nenhum caso nem evento de tratativa. O aceite da C14 é a declaração do Fiscal; não há registro dele nesse ambiente. O percurso da C15 repete o registro e o conflito.
- Próxima ação: do Fiscal, fazer o percurso com dois usuários e aceitar ou não. Próximo teste: o próprio percurso no navegador.

## C15 · encerramento da proposta, aceite e reabertura (2026-12-29)

- Entrega: o Fiscal declarou a fatia aprovada e pediu para seguir. AT-13 está `implementado` com dados sintéticos; nenhum critério novo da SPEC-04D foi marcado.
- Base do aceite: só a declaração do Fiscal. Depois da atualização, o `cbs-local` tinha zero caso e zero evento de tratativa, e o log do servidor web mostrava um único pedido de API, o `/api/ready` da sessão. Não há percurso comprovado nesse ambiente, nem da C15 nem da C14 (o aceite da C14 tem a mesma base). A tela não foi conferida em navegador.
- Resultados desta fatia: `test:db` 408/408 (execução do Build) e ensaio HTTP com duas contas no `cbs-c15`; `qualidade` e `seguranca` aprovados pela sessão; `cbs-local` atualizado com a `202612290002_tratativa_decisao`.
- Limites: sem responsável, fila, fechamento ou run sucessor; sem SSO, "outra pessoa" é outra conta; CI não rodou.
- Recuperação: só com registros `ANALISE`, `pg_dump`, `rollback-0027.sql` e imagens anteriores; depois de uma proposta, corrigir para a frente.
- Próxima ação: do usuário, decidir commit e a próxima fatia. Pendência: conferir a tela da tratativa no navegador. Próximo teste: a CI precisa aprovar o commit da C15.

## C16 · tela da tratativa conferida no Chromium (2026-12-29)

- Entrega: a pedido do usuário, a sessão fez o percurso da tratativa em Chromium (headless, Playwright já instalado), no `cbs-c16` descartável com o código de `bb0b9fd`, duas contas sintéticas e Operação concedida. Nenhum arquivo do repositório mudou além deste; `referencia.arquivos` aponta a tela conferida.
- Resultados desta fatia: registro, recusas sem motivo e sem evidência, autor sem a opção de aceitar, aceite pela outra conta, diferença em +0,10, reabertura, conflito com texto preservado, recarga, persistência e ausência de rolagem horizontal em 1440, 768 e 390. Sete eventos conferidos no banco. No console, só o 401 anterior ao login e o 409 do conflito. A CI de `bb0b9fd` passou nos cinco jobs.
- Substitui a pendência "tela não conferida em navegador" da C14, da C15 e do andamento da SPEC-04D. Continua sem percurso feito pelo Fiscal; `cbs-local` sem registro e não alterado.
- Limites: em 390 px o valor `+R$ 0,10` quebra entre o símbolo e o número; não conferidos teclado, leitor de tela, perfil Leitura nem o aviso de valores diferentes. `cbs-c16` removido; capturas só no scratchpad.
- Próxima ação: do usuário, decidir a correção da quebra do valor e a próxima fatia da 04D. Próximo teste: a mesma conferência em 390 px após a correção.

## C17 · valor inteiro na linha em 390 px (2026-12-29)

- Entrega: no histórico da tratativa, cada valor monetário fica inteiro na linha (`whitespace-nowrap`). Nota de andamento da SPEC-04D atualizada com a conferência da C16.
- Resultados desta fatia: regressão falhou antes e passou depois; web 403/403 (Build); no Chromium, em `cbs-c17` (removido), os seis valores exibidos ficaram em uma linha em 390, 768 e 1440, sem rolagem horizontal. `qualidade` e `seguranca` aprovados. Backup `~/.cbs-backups/cbs-local-20261229-195613` com restauração testada; `scripts/cbs-real.sh up`; `ready`; `cbs-local` com 0 evento de tratativa.
- Limites: o teste confere o código-fonte; valor muito longo não foi conferido na tela; CI não rodou.
- Recuperação: reverter o commit; não há migration.
- Próxima ação: do usuário, fazer o push e decidir a próxima fatia da 04D. Próximo teste: a CI precisa aprovar o commit da C17.

## C18 · fechamento de execução, preparação (2026-12-29)

- Situação: em execução. Falta o aceite do Fiscal; nenhum critério da SPEC-04D foi marcado. A CI de `c0423d1` (C17) passou nos cinco jobs.
- Entrega: em `/execucoes`, fechar uma execução uma única vez, como Fechada ou Fechada com ressalvas ([ADR 023](../decisions/023-fechamento.md)). Bloqueiam: cobertura não registrada ou não comprovada, resultado sem comparação, diferença sem justificativa aceita para os mesmos valores e mais de 200 diferenças. Selo "Relatório parcial". Migration aditiva `202612290003_fechamento_execucao` e `rollback-0028.sql`.
- Resultados desta fatia: vermelho antes na API (57 falhas) e no banco (18 de 18). Depois: API 2295, persistência 536, `test:db` 428/428, web 416. Mutações em cópia: sem o bloqueio de cobertura, 6 testes reprovam; sem o de pendências, 9; sem a chave estrangeira da cobertura no banco, 1. Cobertura sem piora; arquivos novos sem dívida.
- Tela: Chromium em `cbs-c18` (removido), duas contas sintéticas: bloqueio por 3 pendências, aceites, conflito com motivo mantido, fechamento com +0,10 conservado, segundo fechamento recusado, execução fechada idêntica depois de reabrir a tratativa e de nova execução, dados gravados com "Relatório parcial", 1440, 768 e 390 sem rolagem e com valores inteiros na linha.
- Limites: execução anterior a esta fatia aparece como "cobertura não registrada" até ser executada de novo com a mesma evidência. Relatórios e exportações não mostram o fechamento. Não conferidos: leitor de tela, contraste forçado e perfil Leitura no navegador. `cbs-local` não atualizado.
- Recuperação: sem fechamento, `pg_dump`, `rollback-0028.sql` e imagens anteriores; com fechamento, voltar só as imagens, o que preserva os registros.
- Próxima ação: atualizar o `cbs-local` com backup testado e pedir o percurso ao Fiscal. Próximo teste: fechar o caso A–E no `cbs-local` com duas contas.

## C18 · atualização do cbs-local (2026-12-29)

- Situação: C18 segue em execução até o aceite do Fiscal.
- Resultados: `qualidade` e `seguranca` repetidos pela sessão e aprovados; três capturas do Chromium conferidas. Backup `~/.cbs-backups/cbs-local-20261229-215715` com restauração testada; `scripts/cbs-real.sh up`; `ready` com a `202612290003_fechamento_execucao`, sem tratativa nem fechamento. Sem empresa na raiz sintética nesse ambiente.
- Próxima ação: do Fiscal, conferir e aceitar ou não. Próximo teste: o percurso no `cbs-local`, ou a aceitação declarada com base no percurso da sessão.


## C18 · percurso pelo MCP do Playwright e regra na harness (2026-12-29)

- Situação: C18 segue em execução até o aceite do critério 2.
- Regra: por decisão do usuário, a sessão faz o percurso de validação com o MCP `playwright`, agora em `AGENTS.md`; MCP `@playwright/mcp@0.0.88` em `.mcp.json` e `.vscode/mcp.json`, com `deny` para as ferramentas que executam código ou enviam arquivo. Passa a valer como ferramenta nativa após reiniciar a sessão e aprovar o servidor.
- Percurso desta sessão: o mesmo servidor MCP, chamado por script, em `cbs-c18p` (removido), duas contas sintéticas: bloqueio por três diferenças, motivo vazio recusado, conflito por tratativa reaberta, fechamento com ressalvas e +0,10, fechamento igual após reabrir tratativa e executar de novo, capturas em 1440, 768 e 390; banco com um fechamento e três ressalvas. Console: 401 antes do login e o 409 provocado.
- Não refeito por este caminho: dados gravados com relatório parcial (conferido pelo Build), perfil Leitura, leitor de tela.
- Achado: depois de fechada, a lista de execuções continua mostrando o selo "Aberta", ao lado de "Fechada com ressalvas" no painel.
- Resultados: `qualidade` e `seguranca` aprovados.
- Próxima ação: do usuário, aceitar ou não o critério 2 com base nos percursos da sessão. Próximo teste: nenhum pendente antes do aceite.

## C18 · aceite do fechamento de execução (2026-12-30)

- Entrega: o Fiscal aceitou o critério 2 da SPEC-04D, com base no percurso feito pela sessão, e a SPEC foi marcada. Com o critério 1, os dois estão aceitos. Entraram também a regra do percurso em `AGENTS.md` e o MCP `playwright`.
- Resultados desta fatia: `test:db` 428/428 (execução do Build); percursos no Chromium pelo Build e, pelo servidor MCP, pela sessão; `qualidade` e `seguranca` aprovados após a marcação. `cbs-local` com a `202612290003_fechamento_execucao`, sem fechamento gravado por ele.
- Limites: só o caso A–E sintético fecha; run gravado fechado diante de lote novo não demonstrado; relatórios e exportações sem o fechamento; o selo "Aberta" da lista de execuções convive com "Fechada com ressalvas"; CI não rodou.
- Recuperação: sem fechamento gravado, `pg_dump`, `rollback-0028.sql` e imagens anteriores; com fechamento, voltar só as imagens.
- Próxima ação: do usuário, fazer o push e decidir a próxima fatia. Próximo teste: a CI precisa aprovar o commit da C18.

## C19 · exportação da execução em XLSX, preparação (2026-12-30)

- Situação: em execução. Falta o aceite do Fiscal; nenhum critério da SPEC-05B foi marcado. A C18 foi enviada e a CI de `bc5769a` passou.
- Entrega: em `/execucoes`, a execução aberta baixa em XLSX por `GET /api/v1/conciliacoes/{run_id}/exportacao`, só na demonstração, com Resultados, Itens e Contexto. Dinheiro é número com duas casas; chaves são texto; entram só as justificativas aceitas para os mesmos valores. Divergência ou auditoria não gravada responde 503 sem arquivo; mais de 200 diferenças, 422.
- Resultados desta fatia: vermelho antes na API (19 falhas) e módulos ausentes nos testes novos. Depois: API 2341, persistência 536, web 424. `qualidade` e `seguranca` aprovados pelo Build e repetidos pela sessão. Baseline de cobertura só reduzida ou acrescida de arquivos sem dívida. `test:db` não se aplica (sem migration nem consulta nova).
- Benchmark: 10.000 grupos pelo nginx, mediana 2,09 s, máximo 2,24 s, 1.058 KiB, pico de 175 MiB na API (Apple M4, Docker com 10 CPUs e 8 GB).
- Percurso (MCP `playwright`, `cbs-c19p`, removido), duas contas sintéticas: A–E com SAP 235,10, Receita 250,00, −14,90 e B +0,10 no arquivo; proposta pendente ausente e aceite presente; textos com `=`, `+`, `@` sem fórmula; 503 na tela sem arquivo; 390, 768 e 1440; console só com o 401 antes do login e o 503 provocado. Por API: 401, 404 sem vínculo (auditado), 404 de outro escopo e 422 fora da demonstração. Banco: 4 sucessos, 4 eventos `EXPORTACAO`.
- Ambiente: backup `~/.cbs-backups/cbs-local-20261230-132116` com restauração testada; `scripts/cbs-real.sh up`; `ready`; rota nova responde 401 sem sessão. Nada exportado no `cbs-local`.
- Limites: arquivo não aberto no Excel; execução fechada e dados gravados sem percurso no navegador (há teste para a fechada); aceite em resultado que não é diferença não aparece; sem filtros, validade nem limite de exportações simultâneas; benchmark sem justificativas; `00123456` é raiz sintética e segue aberta sem vínculo na demonstração.
- Recuperação: reverter o diff e reconstruir `api` e `web`; sem migration; a auditoria das exportações permanece.
- Próxima ação: do Fiscal, aceitar ou não o critério 2 com base nos testes, no benchmark e no percurso. Próximo teste: nenhum pendente antes do aceite.

## C19 · aceite da exportação da execução (2026-12-30)

- Entrega: o Fiscal aceitou o critério 2 da SPEC-05B, com base nos testes, no benchmark inicial e no percurso feito pela sessão, e a SPEC foi marcada. A execução aberta em `/execucoes` é baixada em XLSX, só na demonstração.
- Resultados desta fatia: API 2341, persistência 536, web 424; `qualidade` e `seguranca` aprovados após a marcação; 10.000 grupos pelo nginx com máximo de 2,24 s. `cbs-local` atualizado, com backup `~/.cbs-backups/cbs-local-20261230-132116` e restauração testada.
- Limites: o critério 1 segue parcial (sem filtros nem caminho desde o indicador); `POST`/`GET /api/v1/exportacoes` com validade, fila por responsável, linha de origem e abas de crédito e financeiro não existem; mais de 200 diferenças recusa a exportação; aceite em resultado que não é diferença não aparece; arquivo não aberto no Excel pela sessão; execução fechada e dados gravados sem percurso no navegador; CI não rodou.
- Recuperação: reverter o commit e reconstruir `api` e `web`; sem migration; a auditoria das exportações permanece.
- Próxima ação: do usuário, fazer o push e decidir a próxima fatia. Próximo teste: a CI precisa aprovar o commit da C19.
