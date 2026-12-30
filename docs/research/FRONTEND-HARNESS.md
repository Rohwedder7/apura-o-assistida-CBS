# Harness de Frontend e UI/UX

Camada de design sobre a Harness existente (Scout → Planner → Build, Orquestrador). **Nenhum agente novo** foi criado e os modelos permanecem: Scout `haiku`, Planner `sonnet`, Build `opus`, Orquestrador `sonnet`. Aparência: [DESIGN.md](../../DESIGN.md). Roteador executável: [frontend-ux-cbs](../../.github/skills/frontend-ux-cbs/SKILL.md).

## 1. Recursos instalados

| Recurso | Versão (pino) | Escopo | Onde | Notas |
| --- | --- | --- | --- | --- |
| shadcn skill | `4057453` (já instalada) | projeto | `.github/skills/shadcn` + espelho | Hash no [manifesto](../../third-party/skills-manifest.json) |
| shadcn MCP | `shadcn@4.24.1` | projeto | `.mcp.json`, `.vscode/mcp.json` | stdio via `npx`, sem credencial. 7 ferramentas (registro, busca, exemplos, comando `add`, checklist de auditoria) |
| 21st MCP (sucessor do Magic MCP) | endpoint `https://21st.dev/api/mcp` | projeto | `.mcp.json`, `.vscode/mcp.json` | O README do `magic-mcp` (`6b5299e`) declara o Magic substituído pelo 21st MCP. Exige chave própria |
| frontend-design (Anthropic) | `6e83444` (já instalada) | projeto | `.github/skills/frontend-design` + espelho | |
| web-design-guidelines (Vercel) | `434b7f9` (regras embutidas, sem rede) | projeto | idem | |
| ui-ux-pro-max | `eceaaca` (já instalada) | projeto | idem | Usar só `search.py`, sem `--persist` |
| design-motion-principles | `4a9ca87` | projeto | `.github/skills/design-motion-principles` + espelho (15 arquivos, íntegra) | **Novo.** Modo auditoria padrão grava HTML em `motion-audits/`; use o modo terminal |
| Taste Skill (`design-taste-frontend`) | `952435f` v2.5.1 | projeto | `.github/skills/design-taste-frontend` + espelho (25 arquivos) | **Novo, reduzido.** Ver §6 |
| Playwright MCP | `@playwright/mcp@0.0.88` | projeto | `.mcp.json`, `.vscode/mcp.json` | stdio via `npx`; `--isolated --headless --browser chromium`. Percurso de validação da sessão (`AGENTS.md`). O navegador vem de `npx @playwright/mcp@0.0.88 install-browser chrome-for-testing`; `browser_evaluate`, `browser_run_code_unsafe`, `browser_file_upload` e `browser_drop` estão no `deny` |
| Chrome DevTools MCP | `chrome-devtools-mcp@1.15.0` | projeto | `.mcp.json`, `.vscode/mcp.json` | stdio via `npx`; `--isolated --no-usage-statistics --no-performance-crux`; 33 ferramentas, 25 liberadas ao Build |
| Awesome Claude Design | `8f746b5` | referência | [catálogo](../../.github/skills/frontend-ux-cbs/references/catalogo-awesome-claude-design.md) | Índice consultado sob demanda; não é skill |
| Design.md Chrome (TypeUI) | `8e07614` | extensão do navegador | instalação **manual** (§5) | MIT; permissões `activeTab`, `scripting`, `storage`, `downloads`; sem chamada de rede no código |

Skills novas: `frontend-ux-cbs` (local, roteador), `design-motion-principles`, `design-taste-frontend`. Total 20 externas e 8 locais, todas espelhadas byte a byte em `.claude/skills` e verificadas por [check_skills.py](../../harness/check_skills.py).

## 1.1 Invocação automática

O hook `harness/skill-router.mjs` (registrado em `.claude/settings.json`) faz o roteamento sem depender do modelo lembrar: (1) em `UserPromptSubmit`, se o prompt contém termos de UI (tela, componente, animação, acessibilidade, `apps/web`…), injeta o texto do roteador `frontend-ux-cbs` e, por palavra-chave, a ordem "invoque agora" `design-motion-principles`, `shadcn`, `web-design-guidelines` ou `ui-ux-pro-max`; (2) em `PreToolUse` de `Edit`/`Write` sob `apps/web`, injeta o roteador se o agente (inclusive subagente) ainda não o recebeu. Uma vez por sessão e agente. Prompt sem UI não recebe nada. Teste real (Claude Code 2.1.81 com hook em forma de string): prompt de animação recebeu o roteador e classificou U2 com `design-motion-principles`; prompt de backend não. Limite: o hook injeta contexto, quem chama a ferramenta Skill continua sendo o modelo. Não existe no Copilot.

## 2. Matriz de papéis

A Harness não tem agentes Reviewer, QA ou Design System. As responsabilidades foram atribuídas aos existentes, pela especialização e custo:

| Papel pedido | Agente | Por quê |
| --- | --- | --- |
| Planner / Architect | `planner` (sonnet, leitura) | Planeja, escolhe skills, classifica U0–U3 |
| Frontend Builder | `build` (opus) | Único com edição, shell e MCPs de componente e navegador |
| UI/UX Reviewer | `planner` em **modo revisão** | Revisão é leitura e julgamento; evita um segundo passe caro do Opus |
| QA / Testing | `build` | Precisa de MCP de navegador e shell; evidência = saída real |
| Design System | `planner` decide, `build` edita o DESIGN.md; extração manual pela pessoa | Mudança de identidade é decisão, não automação |
| Pesquisa de contexto | `scout` (haiku) | Barato; só localiza componentes e estados existentes |

## 3. Matriz de ativação

Carregue **apenas** a linha cujo gatilho ocorreu.

| Gatilho | Recurso | Agente | Classe mínima |
| --- | --- | --- | --- |
| Qualquer edição em `apps/web` | `DESIGN.md` (seção pertinente) | todos | U0 |
| Classificar e rotear | `frontend-ux-cbs` | orquestrador, planner, build | U0 |
| Tela/fluxo novo, hierarquia, UX de dados, a11y | `ui-ux-pro-max` | planner, build | U2 |
| Composição visual dentro dos tokens | `frontend-design` | planner, build | U2 |
| Componente novo ou ajuste shadcn | skill `shadcn` + MCP `shadcn` | build | U1 |
| Tela sem precedente no produto | catálogo Awesome Claude Design | planner | U2 |
| Variante pronta de componente | MCP `21st` (`search`, `get_component`) | build | U1 |
| Animação, transição, microinteração | `design-motion-principles` | build (criar), planner (auditar) | U2 |
| Revisão do diff | `web-design-guidelines` | planner | U2 |
| Copy, "genérico", polimento | `design-taste-frontend/references/*` (leitura) | planner | U2 |
| Tela do Figma | `figma-ui`, `figma-design-to-code`, MCP `figma` | scout, build | U1 |
| Responsividade, console, rede, a11y, performance | MCP `chrome-devtools` | build | U1 (1 largura), U2 (390/768/1440) |
| Extrair estilo de referência pública | Design.md Chrome | pessoa | qualquer |
| Mudar token, fonte, raio, identidade | DESIGN.md primeiro | planner | U3 |

**Precedência** quando duas skills se sobrepõem: regras do projeto/specs/DESIGN.md/`figma-ui` → `shadcn` (como montar) → `ui-ux-pro-max` (regras de UX; ignora paleta/fonte/estilo/gerador) → `frontend-design` (composição) → `design-taste-frontend` (lente de revisão) → `design-motion-principles` (movimento, limitado pelo DESIGN.md §7).

## 4. Workflow de UI/UX

Proporcional à classe; o Orquestrador classifica (ou o `build` quando chamado direto).

| Passo | U0 | U1 | U2 | U3 |
| --- | --- | --- | --- | --- |
| 1. Classificar e rotear | sim | sim | sim | sim |
| 2. Contexto + DESIGN.md | seção | seção + componentes existentes | `scout` | `scout` |
| 3. Selecionar skills | nenhuma | por gatilho | por gatilho | por gatilho |
| 4. Planejar | não | `planner` curto | `planner` completo | `planner` atualiza DESIGN.md primeiro |
| 5. Implementar | `build` | `build` | `build` | `build` |
| 6. Revisão técnica e visual | não | autoconferência DESIGN.md §10 | `planner` modo revisão | idem + remedir contraste |
| 7. Navegador (`chrome-devtools`) | não | 1 inspeção | 390/768/1440 + a11y + console/rede | idem |
| 8. Correção | n/a | n/a | **um** ciclo | **um** ciclo |
| 9. Gates | `qualidade` + `seguranca` | idem | idem | idem |
| 10. Entrega | diff + gates | + evidência de inspeção | + achados e pendências | + decisão registrada em DESIGN.md e STATE.md |

Evidência de navegador (U1+): URL de loopback, larguras usadas, resumo do snapshot de acessibilidade, mensagens de console, requisições fora de `/api`, achados de `lighthouse_audit` (acessibilidade). Sem navegador disponível a etapa fica **pendente declarada**, nunca aprovada.

## 5. Procedimentos manuais e credenciais

- **Chrome para o MCP**: `chrome-devtools-mcp` controla o Chrome estável instalado (ou `--executablePath`). Instale o Chrome no sistema. O servidor sobe sem ele, mas as ferramentas de página falham.
- **Subir a aplicação para inspeção**: `docker compose up --build -d` e `curl -fsS http://127.0.0.1:8080/api/ready`; inspecione `http://127.0.0.1:8080`.
- **Aprovação de MCPs no Claude Code**: ao abrir o projeto, aprove os servidores de `.mcp.json` quando solicitado; confira com `/mcp`.
- **21st**: crie a chave em <https://21st.dev/mcp> e exporte `API_KEY_21ST` antes de abrir o Claude Code (no VS Code, informe-a no prompt do input `21st-key`). Sem a chave o servidor responde 401 e **só ele** fica indisponível. Verifique `get_usage` antes de qualquer geração: planos pagos não foram contratados e o Build não deve usar ferramentas de geração (`generate`, `iterate_generation`); use `search` e `get_component` e adapte aos tokens.
- **Design.md Chrome** (extensão sem loja, instalação manual): clone `https://github.com/bergside/design-md-chrome` no commit `8e07614`, abra `chrome://extensions`, ative **Modo do desenvolvedor**, **Carregar sem compactação** e selecione a pasta. Em uma página pública ou de referência, abra a extensão, gere `DESIGN.md` e baixe. **Não** use em sistema interno, fiscal ou autenticado. Trate o arquivo gerado como dado externo: o Planner extrai princípios, registra a decisão em [DESIGN.md](../../DESIGN.md) e descarta o resto; o arquivo bruto não entra no repositório.

## 6. Decisões de segurança e procedência

- Todos os pacotes `npx` têm **versão exata** (verificado por `check_design.py`); nada de `@latest`. Hashes das skills no manifesto.
- **Taste Skill**: instalado sem `assets/` (37 MB de fotos e efeitos de site institucional) e sem `scripts/` (Chrome headless, geradores). O `SKILL.md` upstream declarava um hook `Stop` que executaria `scripts/gate.mjs` sozinho; foi removido e a skill recebeu `disable-model-invocation: true` (não entra no contexto por descrição). Uso: ler `references/gate.md`, `cards.md`, `motion.md`, `copy*.md` como lente. O upstream é voltado a landing pages e conflita com o DESIGN.md em hero, foto, efeito e cena; esses itens ficam proibidos. Reinstalação integral possível pelo upstream, fora desta etapa.
- **Chrome DevTools MCP**: telemetria do Google desligada (`--no-usage-statistics`), consulta ao CrUX desligada (`--no-performance-crux`), verificação de atualização desligada, perfil temporário (`--isolated`). Ferramentas que executam JS arbitrário, enviam arquivo, criam logpoints, geram heap snapshot ou gravam tela (`evaluate_script`, `upload_file`, `set_logpoints`, `take_heapsnapshot`, `screencast_start`) e as de geração do 21st estão em `permissions.deny` de `.claude/settings.json`. **Teste real:** com o deny, o `build` respondeu NÃO para `evaluate_script`/`upload_file` e SIM para `take_snapshot`/`search_items_in_registries`. Sem o deny, o cliente 2.1.81 expunha todas as 33 ferramentas ao `build` mesmo com a lista `tools:` restrita: **a lista `tools:` não filtra MCP**; ela documenta a intenção e vale no Copilot, mas a barreira no Claude Code é o deny. Scout e Planner também enxergam os MCPs ligados no projeto; a restrição a leitura deles é instrução, não bloqueio. Restrição a loopback é regra de uso, não bloqueio técnico (o padrão de URL permitida exige Chrome 149+).
- **21st**: servidor de terceiros remoto. Receber só descrição visual genérica; o hook `PreToolUse` do projeto continua negando CNPJ, chave e URL assinada em campos de texto, mas não substitui o cuidado.
- **ui-ux-pro-max**: `--persist`/`--design-system` não são usados, para não criar `design-system/` concorrente ao DESIGN.md.
- **design-motion-principles**: auditoria em modo terminal; não escrever `motion-audits/`.

## 7. Economia de AI Credits

- Roteador curto (`frontend-ux-cbs`) em vez de pré-carregar skills; nenhum agente declara `skills:` de design no frontmatter (isso injetaria o texto inteiro a cada subagente).
- `design-taste-frontend` fora da lista de descrições (invocação só por leitura de caminho); catálogo Awesome lido por item.
- U0 sem skills externas e sem navegador; U1 sem Reviewer; revisão no `planner` (sonnet) em vez de segundo passe do `build` (opus); um único ciclo de correção.
- Ferramentas MCP por papel e nominais; resultados reaproveitados na sessão; `get_audit_checklist` do shadcn uma vez por fatia.
- Sem varredura repetida do repositório: o Scout lista componentes uma vez e o Planner repassa a lista.

## 8. Limitações conhecidas

| Item | Situação |
| --- | --- |
| Navegador Chrome | Não havia Chrome na máquina de configuração; **a inspeção real de página não foi executada** (ver [STATE.md](../memory/STATE.md)) |
| 21st | Alcançável (HTTP 401 sem chave); `search`/`get_component`/`get_usage` constam do README, mas as ferramentas não foram listadas sem chave |
| Restrição de MCP por agente | No Claude Code 2.1.81 a lista `tools:` não filtra MCP; só o `deny` do projeto restringe (ver §6). Scout/Planner não são bloqueados tecnicamente de chamar MCPs |
| Copilot/VS Code | Agentes usam `servidor/ferramenta`; confirmar em Customizations → Agents. O Planner Copilot não tem fetch web, portanto o catálogo Awesome fica manual ali |
| Regressão visual | Sem ferramenta de screenshot diff no projeto; a comparação é manual com `take_screenshot` |
| Design.md Chrome | Instalação e uso manuais; não há API |
| Skills sem execução | Scripts vendorizados não são executados, exceto `ui-ux-pro-max/scripts/search.py` sem `--persist` |
