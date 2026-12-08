# SPEC 05C · Organizar a navegação e o contexto fiscal da aplicação

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Estrutura de navegação de produto operacional: sidebar, barra superior, barra de contexto fiscal e rotas estáveis com endereço compartilhável.

**Entrada.** [05A · Demonstrar o percurso do analista no navegador](SPEC-05A-tela-piloto.md), na parte já construída (fixture de demonstração e telas administrativas).

**Rastreabilidade.** RF-01, RF-14. Não cria cenário de aceite novo; prepara a navegação usada por AT-20 (05A/05B). Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/web/src/main.tsx, apps/web/src/lib/routes.ts, apps/web/src/lib/router.tsx, apps/web/src/components/shell, apps/web/src/components/app-shell.tsx.

## Implementação

1. Rotas: `/conciliacoes`, `/relatorios`, `/configuracoes/empresas`, `/configuracoes/chaves`, `/configuracoes/usuarios`, `/configuracoes/sistema`. Redirecionar `/`, `/configuracoes`, `/empresas` e `/usuarios` sem perder a query. Caminho desconhecido mostra "Página não encontrada" dentro do shell.
2. Sidebar clara a partir de 1024 px; abaixo disso, menu em `<dialog>` modal com Esc, clique fora e retorno do foco ao botão de menu. Item atual com `aria-current="page"` e filete, não só cor.
3. Barra superior compacta com seção, título, usuário, perfil e Sair. Link "Ir para o conteúdo". Troca de caminho leva o foco ao `main` e atualiza `document.title`.
4. Barra de contexto nas rotas fiscais com ambiente, raiz, PA, métrica, corte e cobertura. Enquanto a fonte for a fixture, marcar "Demonstração" com rótulo textual e moldura tracejada e declarar que o corte não se aplica.
5. Paleta Tinta #151d26, Mesa #eef2f6, Folha #fff, Régua #d3dce6, Azul #2167a6 e sinais verde, âmbar e vermelho; Geist local, números tabulares, sem fonte externa e sem gradiente.

## Contrato desta entrega

Somente frontend e same-origin `/api`. Nenhuma rota de API, schema ou migração nova. A visibilidade de itens por perfil é conveniência; o FastAPI continua sendo a autoridade (403). Revisão visual no Figma fica pendente enquanto o MCP do Figma não estiver disponível.

## Critérios de aceite

- [ ] Em 1440, 768 e 390 px não há rolagem horizontal da página; tabelas largas rolam dentro da própria região rotulada.
- [ ] Os redirecionamentos antigos chegam às rotas novas preservando a query, e um caminho desconhecido mostra o estado de página não encontrada.
- [ ] O menu móvel abre e fecha por teclado, prende o foco enquanto aberto e devolve o foco ao botão de menu.
- [ ] A barra de contexto identifica a demonstração por texto, não só por cor, e não exibe corte ou cobertura reais que a fonte não forneceu.
- [ ] Revisão automatizada de acessibilidade (axe) sem violação séria nas rotas novas.

## Passagem para a próxima etapa

Shell estável para as telas de conciliação, relatórios e configurações (05D e 05E) e para os perfis na interface (06C).

**Próximas entregas que usam este resultado.** [05D · Apresentar conciliações e relatórios com dados honestos](SPEC-05D-conciliacoes-e-relatorios.md) · [05E · Reunir as configurações administrativas](SPEC-05E-configuracoes.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
