# SPEC 06C · Refletir perfis e permissões na interface

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Navegação, ações e endereços diretos coerentes com o perfil da sessão, sem que a interface substitua a autorização do servidor.

**Entrada.** [06A · Segregar matrizes, perfis e credenciais](SPEC-06A-acessos.md) para a matriz corporativa; a parcela com os perfis locais Administrador e Operador usa [05E · Reunir as configurações administrativas](SPEC-05E-configuracoes.md).

**Rastreabilidade.** RF-14. Não cria cenário de aceite novo; AT-15 continua com a 06A. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/web/src/lib/permissions.ts, apps/web/src/lib/routes.ts, apps/web/src/components/shell/nav.tsx, apps/web/src/pages/settings/system.tsx.

## Implementação

1. Tabela única de capacidades por perfil, usada pela navegação, pelas rotas e pelas ações. Operador não vê Chaves de API nem Usuários e não recebe formulário de cadastro de empresa.
2. Endereço direto de área não permitida mostra estado restrito sem disparar a requisição protegida.
3. Página Sistema publica a matriz de capacidades em texto, sem depender de cor.
4. Quando a 06A entregar quatro perfis e acesso por empresa, a mesma tabela recebe os perfis novos e o filtro por empresa, sem mudar as rotas.

## Contrato desta entrega

A interface só esconde e explica. O FastAPI continua recusando com 403 qualquer operação fora do perfil. Nenhum dado de perfil é guardado em `localStorage` ou `sessionStorage`; a sessão vem de `/api/auth/me`.

## Critérios de aceite

- [ ] Para cada perfil, os itens de navegação, as ações visíveis e o estado das rotas diretas batem com a matriz publicada em Sistema.
- [ ] Chamadas forçadas pelo Operador às rotas administrativas retornam 403 e a tela mostra a mensagem do servidor.
- [ ] Com a 06A, os quatro perfis e o acesso por empresa aparecem na matriz e nos filtros sem rota nova.

## Passagem para a próxima etapa

Interface pronta para receber a matriz corporativa de perfis e a homologação da 06B.

**Próximas entregas que usam este resultado.** [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
