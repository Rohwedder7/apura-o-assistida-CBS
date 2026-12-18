# ADR 020 · Acesso por empresa (vínculo por raiz) e política central de rotas (SPEC 06A)

Status: aprovada pelo usuário em 2026-12-18 (ADMIN também precisa de vínculo; exportação real exige vínculo, auditoria e `CBS_EXPORTACAO_REAL=true`). Escopo local, sem SSO. Detalhes e evidências na [SPEC 06A](../specs/SPEC-06A-acessos.md).

## Contexto

Até a 06A, qualquer sessão lia qualquer raiz e só o perfil ADMIN abria ambientes reais (risco aceito na 06D). Cada rota decidia sozinha o que exigir, e a exportação real estava bloqueada (`EXPORTACAO_BLOQUEADA_ATE_06A`).

## Decisões

- **D1 · Vínculo por raiz.** `UserCompanyAccess(userId, baseCnpj, papel)` com papel `OPERACAO` ou `LEITURA`; a raiz (8 caracteres) cobre matriz e filiais. O perfil global continua separado: ADMIN administra, o vínculo dá o escopo. ADMIN sem vínculo não lê dado da raiz.
- **D2 · Regra por ambiente.** `demo`: raiz não cadastrada ou sintética (cenário do simulador) é aberta; raiz cadastrada não sintética exige vínculo. `homologacao`/`producao`: sempre exige vínculo (vínculo só existe para raiz com empresa, então raiz não cadastrada = 404). Havendo vínculo, ele governa.
- **D3 · Ordem e indistinguibilidade.** 401 → 403 de perfil → 422 de formato dos identificadores de escopo → 404 de escopo → regras e dados. Fora do escopo = 404 com o mesmo envelope do inexistente; 403 só para perfil ou escrita com LEITURA. Um parâmetro não escopo malformado numa raiz alheia pode sair 404 antes do 422: não revela nada além do escopo do próprio usuário.
- **D4 · Política central.** `cbs/access.py` mapeia `(método, modelo da rota)` → política e roda como dependência global do FastAPI; rota sem entrada = 403 (falha fechada), e um teste confere que a tabela e as rotas coincidem. Escopo no corpo ou multipart é conferido pela própria rota com `exigir()` antes de qualquer gravação.
- **D5 · Sem cache.** A persistência devolve os vínculos junto com a sessão a cada requisição; revogar vale na seguinte. Jobs são autorizados na criação; o resultado é lido pelo vínculo atual.
- **D6 · Auditoria append-only.** `AccessAudit` guarda ator, ação (DETALHE, HISTORICO, EXPORTACAO, CONCESSAO, REVOGACAO, NEGACAO_ESCOPO), ambiente, raiz, modelo da rota, formato, resultado e correlationId; em concessão e revogação também o usuário alvo e o papel (colunas `alvoUserId` e `papel`, acréscimo ao plano para não codificar o alvo em texto). Nunca chave, CNPJ completo ou filtro. Detalhe e exportação falham fechado (503 sem dado) se a auditoria não gravar; histórico e negação são registro de melhor esforço. Concessão e revogação gravam na mesma transação do vínculo.
- **D7 · Exportação real.** Fora da demonstração exige vínculo (404), `CBS_EXPORTACAO_REAL=true` (403 `EXPORTACAO_REAL_DESLIGADA`, padrão desligada) e auditoria gravada após montar o arquivo e antes de entregá-lo.
- **D8 · Seed e criação.** A migration vincula como OPERACAO só os ADMINs existentes às raízes distintas de `Company`. `POST /api/companies` vincula quem criou (OPERACAO) na mesma transação, sem rebaixar vínculo existente.
- **D9 · Cookie.** `Secure` quando `CBS_COOKIE_SECURE=1` ou o Host não é loopback; `0` desliga explicitamente (testes). O nginx repassa o Host do navegador.

## Riscos aceitos

- Raiz não cadastrada usada em ambiente real (ex.: QAS sem `Company`) fica inacessível até cadastrar a empresa e conceder o vínculo.
- Sessão local sem IdP; a autorização corporativa (SSO, credencial por matriz, cota por credencial) continua nos critérios abertos da 06A.
- Rollback (`rollback-0021.sql`) só sem auditoria gravada; depois disso, voltar exige restauração do backup.
