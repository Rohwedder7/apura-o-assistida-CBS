# Referência visual para a aplicação CBS

[Template Figma Community](https://www.figma.com/design/1aJUDYN5ePJEeQgmsMGFPo/Empowering-Global-Businesses-%E2%80%93-Modern-Corporate-Website-Template--Community-?node-id=0-1&m=dev)

O template foi consultado via MCP. A página `0:1` contém home `0:602`, About, Case studies, Our services e Contact. O screenshot de página e o frame `0:603` mostram superfícies claras, Geist, tipografia escura, uma composição com gradiente suave e navegação em faixa. O frame `0:2853` oferece referência para destaques numéricos. A seção `0:707` fica disponível como referência de ritmo visual a detalhar por subframe no trabalho de design.

| Referência | Aplicação inicial |
| --- | --- |
| `0:603`, fundo claro e gradiente | Superfícies claras mantidas; o gradiente saiu na revisão 05C (ver abaixo) |
| `0:603`, Geist e primeiro plano escuro | Geist local, texto `#151d26`, azul funcional no foco e no gráfico |
| `0:2853`, indicadores | Faixa única de resumo (Receita, SAP, diferença, conciliados) com ponte Receita → SAP |
| Fluxo original de marketing | Sidebar, barra de contexto e tabela para conciliação fiscal |

A implementação é uma adaptação de produto. O starter usa CSS e componentes shadcn montados com dados sintéticos, com gráficos acompanhados por contagens em texto. Sem assets de marketing ou dependência de URLs temporárias do Figma. Consulte termos/licença da comunidade antes de incorporar qualquer asset original.

O servidor MCP remoto do Figma está declarado em `.mcp.json` (Claude Code); `.vscode/mcp.json` declara apenas o Context7. Para usar o Figma no Copilot do VS Code, registre o mesmo servidor remoto na configuração MCP do editor conforme a documentação oficial abaixo, autentique por OAuth, abra `Scout` e especifique o frame. Faça leitura do node e screenshot, verifique filhos quando o contexto for parcial, e use os arquivos existentes, estados previstos e regras de acessibilidade da fase 05: [05A · tela piloto](../specs/SPEC-05A-tela-piloto.md) e [05B · dossiê](../specs/SPEC-05B-dossie.md). [Figma MCP remoto](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/)

## Revisão 05C–05E: de site institucional para produto operacional

A crítica à primeira tela foi que ela herdava a gramática de site de marketing do template: navegação em faixa horizontal, hero com título grande, gradiente e três cards genéricos. A revisão ([05C](../specs/SPEC-05C-shell-e-navegacao.md), [05D](../specs/SPEC-05D-conciliacoes-e-relatorios.md), [05E](../specs/SPEC-05E-configuracoes.md), [06C](../specs/SPEC-06C-perfis-na-interface.md)) mantém do template apenas superfícies claras, Geist e primeiro plano escuro.

| Decisão | Motivo |
| --- | --- |
| Sidebar clara (Mesa) e barra superior de 56 px | Navegação de trabalho recorrente, não de visita |
| Barra de contexto com ambiente, raiz, PA, métrica, corte e cobertura | RF-01: contexto fiscal sempre visível |
| Filetes de Régua em vez de cards com sombra; raio 6 px em superfícies e controles, 4 px em chips/selos, 2 px em detalhes mínimos (tokens `--radius-*` em `index.css`). **Revisto em 05F**: superfície 12 px, controle 8 px, pílula 9999px, chip 4 px, detalhe 2 px e uma única elevação sutil `--elevation` (ver seção 05F) | Densidade e leitura de tabela; raio único por papel, sem mistura |
| Moldura e selo tracejados = Demonstração | Distinguir fixture de dado real por forma e texto, não só por cor |
| Situação por ícone, palavra e filete de 4 px | Sem depender de cor |
| Números tabulares; mono só em identificadores (chave, hash, CNPJ) | Alinhamento de valores e leitura de códigos |
| Sem gradiente, sem eyebrow, sem fonte externa | Produto fiscal, não página de campanha |

Contrastes medidos (WCAG, razão): Tinta `#151d26` sobre Folha 17,00 e sobre Mesa 15,11; texto secundário `#506176` sobre Folha 6,34 e sobre Mesa 5,64; Azul `#2167a6` sobre Folha 5,91 e sobre Mesa 5,25; selos verde 6,95, âmbar 7,13 e vermelho 6,35 sobre os fundos claros correspondentes. Borda de campo passou de `#a8b6c5` (2,07, abaixo de 3:1) para `#7d8fa3` (3,32). Sinais gráficos: verde `#1f7a55` 5,29, âmbar `#b7791f` 3,64, vermelho `#c03a3a` 5,37, neutro `#7a8899` 3,61. A Régua `#d3dce6` (1,39) é só decorativa e nunca é o único indicador. Revisão 05F (script `contrast_s0.py`, luminância sRGB): branco sobre o primário `#3e6ae0` 4,83 (4,8356, truncado em duas casas) e sobre o hover `#375ec7` 5,85 (5,8525); `#3e6ae0` sobre Mesa 4,30, por isso o azul de ação é só preenchimento, nunca cor de texto; `#2167a6` segue 5,91 sobre Folha e 5,25 sobre Mesa.

O MCP do Figma não estava disponível na sessão da revisão 05C–05E; os frames `0:603` e `0:2853` foram usados só pelo registro acima. A revisão visual no Figma (get_design_context e comparação de frames) fica pendente. Resolução parcial na revisão 05F: o MCP passou a responder com metadata e screenshot de outro arquivo de referência (seção abaixo); `get_design_context` continua não usado.

## Revisão 05F: redesenho do shell e superfícies

Referência: arquivo Figma `0RwYWSLL3PGForulqqYn0d`, node `201:520`. O MCP do Figma devolveu só **metadata e screenshot** desse node; `get_design_context` não foi usado nem aprovado. Os valores abaixo foram lidos do screenshot e confirmados pelas decisões do usuário D1 (primário azul), D3 (raios) e D4 (elevação). Nenhum código, asset ou URL temporária do Figma entrou no repositório.

| Ação | Item | Como fica no produto |
| --- | --- | --- |
| Adotar | Primário azul `#3E6AE0` | `--primary: #3e6ae0`, hover `#375ec7`; branco sobre ele 4,83 e 5,85 |
| Adotar | Raios 12 / 8 / pílula | `--radius-surface: 12px`, `--radius-control: 8px`, `--radius-pill: 9999px`; chip 4 px e detalhe 2 px continuam |
| Adotar | Trilho de navegação de 72 px | `--rail-w: 72px`, reservado; consumido a partir da fatia S1 |
| Adotar | Uma elevação sutil | `--elevation: 0 1px 3px rgb(21 29 38 / .08)`, utilitário `shadow-elev`; zerada na impressão |
| Adaptar | Trilho e cartões | Mantêm o padrão de filete de Régua e o contexto fiscal obrigatório (barra de contexto, RF-01) |
| Adaptar | Azul | Só em ação primária; link, foco e seleção continuam em `--brand` `#2167a6` |
| Rejeitar | Marca e imagens do template | Identidade de terceiros não é copiada |
| Rejeitar | Gradientes e sombras múltiplas | Só a elevação única; sem gradiente |
| Rejeitar | Fonte externa | Geist local continua a única família |
| Rejeitar | Dado real e hex fora de token | Só dados sintéticos; cor nova só via token documentado no DESIGN.md |

D7: os ícones do template têm uso autorizado pelo usuário, mas os termos da licença **não foram verificados**. A adoção desses ícones (fatia S6) é condicional a essa verificação; até lá a interface segue com Lucide.
