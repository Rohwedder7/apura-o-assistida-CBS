---
name: frontend-ux-cbs
description: Roteia demandas de frontend, UI/UX, acessibilidade, animação, componentes shadcn e validação visual da aplicação CBS. Use ao classificar uma demanda de apps/web, escolher quais skills e MCPs de design carregar, ou revisar e validar uma tela no navegador.
---

# frontend-ux-cbs

Roteador de progressive disclosure. Carregue **só** o que a classe da demanda exige. Detalhes, matriz completa e limitações: [docs/research/FRONTEND-HARNESS.md](../../../docs/research/FRONTEND-HARNESS.md). Aparência: [DESIGN.md](../../../DESIGN.md), que vence qualquer skill ou referência externa.

## 1. Classifique (Orquestrador ou agente que recebeu a demanda)

| Classe | Exemplos | Fluxo |
| --- | --- | --- |
| **U0** | Texto, token no lugar de hex, ajuste de espaçamento, correção de foco | `build` direto: DESIGN.md (seção pertinente) + gates. Sem skill externa, sem navegador. |
| **U1** | Componente novo ou alterado, estado novo, formulário, tabela | `planner` curto → `build` (shadcn MCP se for componente novo) → autoconferência pelo [checklist](../../../DESIGN.md) §10 → 1 inspeção no navegador (1440 px, mais 390 se o layout mudou) → gates. |
| **U2** | Tela ou fluxo novo, animação, mudança de layout/navegação | `scout` → `planner` (ui-ux-pro-max, frontend-design, catálogo) → `build` → **revisão** pelo `planner` (web-design-guidelines, motion) → inspeção 390/768/1440 + a11y no navegador → correção única → gates. |
| **U3** | Mudar tokens, tipografia, identidade, DESIGN.md | Como U2, mas o `planner` atualiza o DESIGN.md **antes** do código e o contraste é remedido. Exige decisão explícita do usuário. |

Pare no menor fluxo que cobre o risco. No máximo **um** ciclo revisão → correção; se restar achado, registre como pendência.

## 2. Carregue por gatilho (não todas)

| Gatilho na demanda | Quem | Carregar |
| --- | --- | --- |
| Tela/fluxo novo, hierarquia, UX de dados, acessibilidade | planner, build | `ui-ux-pro-max` (somente `search.py` em stdout, **sem** `--persist`) |
| Composição visual de tela nova dentro dos tokens | planner, build | `frontend-design` |
| Componente de UI novo ou ajuste de componente shadcn | build | `shadcn` (skill) + MCP `shadcn` |
| Inspiração para tela sem precedente | planner | `references/catalogo-awesome-claude-design.md`, 1–2 itens |
| Variantes prontas de componente | build | MCP `21st` (só com chave configurada; ver §3) |
| Animação, transição, microinteração, auditoria de movimento | build, planner | `design-motion-principles` (modo terminal, não grava relatório HTML) |
| Revisão de UI/acessibilidade/UX do diff | planner | `web-design-guidelines`, depois o que o gatilho exigir |
| Copy, polimento, "genérico/feito por IA" | planner | Ler `design-taste-frontend/references/{gate,cards,motion,copy}.md` (somente referência) |
| Tela do Figma | scout, build | `figma-ui`, `figma-design-to-code` e MCP `figma` |
| Painel de análise de `/conciliacoes` | planner, build | [Template governante](../../../docs/specs/referencias/frontend-design/figma-extracao.md), a imagem ao lado e DESIGN.md §3, §4 e §9; só o painel, sem menu escuro |
| Performance, a11y real, responsividade, console, rede | build (QA) | MCP `chrome-devtools` |
| Extrair estilo de um site de referência | pessoa | Extensão Design.md Chrome (manual); ver [FRONTEND-HARNESS.md](../../../docs/research/FRONTEND-HARNESS.md) |

## 3. Precedência entre skills semelhantes

1. Regras do projeto, specs, DESIGN.md e `figma-ui` (locais).
2. `shadcn` para **como** montar e instalar componentes; DESIGN.md para **como** deve parecer.
3. `ui-ux-pro-max` para regras de UX, acessibilidade e dados. Ignore sua paleta, fonte, estilo e gerador de design system.
4. `frontend-design` só para intenção de composição dentro dos tokens; ignore "ousadia" estética que quebre o DESIGN.md.
5. `design-taste-frontend` é orientada a site institucional; use só como lente de revisão. Nunca hero, foto, efeito ou cena.
6. `design-motion-principles`: o DESIGN.md §7 limita o que é permitido; a skill ajuda a executar e auditar.

## 4. Regras de uso de ferramentas

- **MCP**: chame cada ferramenta uma vez por necessidade; reaproveite o resultado na sessão. `shadcn`: `search`/`view` antes de `add`; revise o diff do que for adicionado e adapte aos tokens. `21st`: busque componente por **descrição visual genérica**, nunca envie dado fiscal, nome de cliente ou código com identificadores. `chrome-devtools`: apenas `http://127.0.0.1:8080` (ou o servidor Vite local) com dados sintéticos; nunca navegue para sites externos nem preencha credenciais.
- **Scripts vendorizados** não são executados, exceto `ui-ux-pro-max/scripts/search.py` sem `--persist`. Nada de `npx` ad hoc: os MCPs têm versão fixa em `.mcp.json`.
- Não instale dependência de UI sem decisão da fatia. Reutilize componentes do DESIGN.md §4.
- Evidência de UI = comandos e resultados reais (gates, snapshots, auditorias). Se o navegador ou o MCP não estiver disponível, declare a verificação como pendente.
