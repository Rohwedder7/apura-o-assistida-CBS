# SPEC 05E · Reunir as configurações administrativas

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Área de Configurações com empresas, chaves de API, usuários e sistema, sobre as APIs já existentes.

**Entrada.** [05C · Organizar a navegação e o contexto fiscal da aplicação](SPEC-05C-shell-e-navegacao.md).

**Rastreabilidade.** RF-14. Não cria cenário de aceite novo. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/web/src/pages/settings, apps/web/src/lib/api.ts, apps/web/src/lib/permissions.ts, apps/api/cbs/companies.py, apps/api/cbs/auth.py.

## Implementação

1. Empresas: lista com CNPJ, razão social, data de cadastro e chaves ativas; cadastro só para Administrador; atalho para as chaves da empresa.
2. Chaves de API: empresa selecionada por `?empresa=<uuid>`; empresa desconhecida gera aviso e limpa o parâmetro. Criar e revogar com confirmação. O segredo sai do estado da tela ao salvar e nunca é exibido; só os quatro últimos caracteres aparecem.
3. Usuários: lista com perfil e situação; criação com perfil Administrador ou Operador.
4. Sistema: `/api/health` e `/api/ready` (503 exibido como "Indisponível"), sessão, fuso das datas, matriz de capacidades por perfil e lista das capacidades ainda indisponíveis.
5. Erros nos dois formatos da API (`detail/fields` e envelope v1 com `code`, `message`, `correlationId`), com erro por campo ligado por `aria-describedby`.

## Contrato desta entrega

Nenhuma rota nova de API. Edição e exclusão de empresa, edição de usuário, redefinição de senha, acesso por empresa e auditoria aparecem como indisponíveis, com a SPEC de que dependem. No ambiente local, apenas valores sintéticos de chave.

## Critérios de aceite

- [ ] Administrador cadastra empresa, cria e revoga chave e cria usuário pelo navegador, com o resultado refletido na lista sem recarregar.
- [ ] Operador vê empresas e sistema, não vê chaves nem usuários e recebe estado restrito ao abrir esses endereços diretamente; a API responde 403 se chamada.
- [ ] O segredo da chave não aparece em resposta, DOM após salvar, URL ou log do navegador.
- [ ] Indisponibilidade de `/api/ready` aparece como estado e não como falha da tela.

## Passagem para a próxima etapa

Base de telas administrativas para a matriz de perfis e o acesso por empresa da 06A.

**Próximas entregas que usam este resultado.** [06C · Refletir perfis e permissões na interface](SPEC-06C-perfis-na-interface.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
