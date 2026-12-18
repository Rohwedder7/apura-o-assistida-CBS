# SPEC 06A · Segregar matrizes, perfis e credenciais

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Controle corporativo de identidade, autorização de objetos e operações administrativas.

**Entrada.** [05E · Reunir as configurações administrativas](SPEC-05E-configuracoes.md) · [05J · Relatórios refatorados](SPEC-05J-relatorios-refatorados.md). A 05B (mesa fiscal e dossiê) deixou de ser pré-requisito: a segregação protege as rotas que já existem e a exportação de relatórios da 05J; a exportação do run da 05B herdará a mesma política quando for implementada.

**Rastreabilidade.** RF-14, RF-16. Cenários associados: AT-15, AT-17. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence, apps/web/src/pages/settings, compose.yaml. Decisão: [ADR 020](../decisions/020-acesso-por-empresa.md).

## Implementação

1. Integrar o IdP aprovado e mapear perfis e matrizes. Validar autorização em detalhe, consulta, job, download e exportação.
2. Usar credencial do governo somente no backend e gerir renovação/revogação. Serviço Prisma e banco operam em rede privada.
3. Auditar decisões e reduzir exposição de identificadores, URL assinada e token em logs.

Nesta etapa (modo local, sem SSO) o item 1 é entregue com a sessão local: vínculo por raiz e política central. IdP, credencial por matriz e cota por credencial ficam para as próximas fatias (critérios 3º–5º abertos).

## Contrato desta entrega

Aplicar autorização no FastAPI a cada ação e restringir as consultas na fronteira de persistência pelo escopo autorizado. O navegador não escolhe nem recebe credenciais Receita. Separar privilégios técnicos de operação fiscal.

## Plano aprovado (fatia S1 · segregação por empresa, 2026-12-18)

Decisões do usuário: (1) ADMIN também precisa de vínculo; (2) qualquer vinculado lê dado real; exportação real exige vínculo, auditoria gravada e `CBS_EXPORTACAO_REAL=true` (padrão desligada).

**Modelo.** Vínculo por raiz (`baseCnpj`, 8 caracteres) com papel `OPERACAO` ou `LEITURA`; o perfil global (`ADMIN`/`OPERADOR`) continua. Em `demo`, raiz não cadastrada ou sintética (cenário do simulador) é aberta a qualquer sessão; raiz cadastrada não sintética exige vínculo. Em `homologacao` e `producao` sempre há vínculo; raiz não cadastrada responde 404. Quando o vínculo existe, ele governa (LEITURA não escreve nem na demonstração).

**Ordem das respostas.** 401 sessão → 403 perfil (rota ADMIN) → 422 formato dos identificadores de escopo → 404 escopo → regras da rota e dados. Fora do escopo = 404 idêntico ao inexistente; 403 só para perfil insuficiente ou escrita com LEITURA. O escopo vem antes de `RAIZ_DE_EMPRESA_CADASTRADA`. Revogação vale na requisição seguinte: os vínculos vêm com a sessão, sem cache. Jobs: autorização na criação; a leitura do resultado usa o vínculo atual.

**Política central.** `apps/api/cbs/access.py` mantém `POLICY[(método, path)]` e uma dependência global. Rota fora da tabela = 403. A dependência resolve `baseCnpj`/`environment` da query, `company_id` do path e `companyId` da query; rotas com escopo no corpo ou no multipart chamam `acesso.exigir(raiz, ambiente, escrita)` antes de qualquer gravação (importações antes do `raw_store.put`).

| Política | Rotas |
| --- | --- |
| Pública | health, ready, auth/{bootstrap, register, login, logout} |
| Sessão | auth/me, demo/dashboard; filtradas por vínculo: GET companies, relatorios/{ambientes, escopos} |
| Leitura de escopo | demais GET de relatorios/*, cobertura, lotes-sap*, lotes-rfb*, fatos-rfb, GET sincronizacoes*, importacoes/{id}/{previa, erros}, conciliacoes/{run}/resultados, resultados/{id} |
| Escrita de escopo (OPERACAO) | POST sincronizacoes, importacoes, confirmacoes, conciliacoes |
| ADMIN + escopo (escrita exige OPERACAO) | companies/{id}/api-keys*, rfb/empresas/{id}/*, rfb/consultas*, historico-rfb/* |
| ADMIN global | users, POST companies, rfb/{status, eventos, monitoramento, configuracao*}, acessos* |

**Persistência.** Migration aditiva `202612210001_acesso_por_empresa`: `UserCompanyAccess` (PK userId+baseCnpj, FK do usuário, CHECKs de raiz e papel) e `AccessAudit` append-only por gatilho (recurso = modelo da rota, nunca chave, CNPJ completo ou filtro). Seed: ADMINs atuais × raízes distintas de `Company` como OPERACAO. `rollback-0021.sql` aborta se houver auditoria. Rotas internas: sessão e usuários devolvem `acessos`; GET/PUT/DELETE de vínculos (com auditoria na mesma transação); POST de auditoria; POST de empresa com `grantToUserId` (empresa e vínculo na mesma transação).

**API.** `UserOut.acessos`; `GET /api/v1/acessos` → `{empresas:[{baseCnpj, razoes}], vinculos:[{userId, baseCnpj, papel, concedidoEm}]}`; `PUT /api/v1/acessos/{userId}/{baseCnpj}` `{papel}` (raiz sem empresa = 422); `DELETE` = 204. Auditoria de detalhe, histórico, exportação, concessão, revogação e negação de escopo; em detalhe e exportação, falha ao auditar = 503 sem dado. `EXPORTACAO_BLOQUEADA_ATE_06A` vira `EXPORTACAO_REAL_DESLIGADA`. Cookie `Secure` com `CBS_COOKIE_SECURE=1` ou Host fora do loopback; `0` desliga explicitamente.

**UI (U2, sem mudar tokens).** `settings/users` ganha a coluna "Empresas" e o diálogo "Gerenciar acesso" (`<dialog>` nativo, uma linha por raiz, seleção Sem acesso/Leitura/Operação); `access.manage` em `lib/permissions.ts`. Sem vínculo, Relatórios, Receita e Conciliações mostram "Nenhuma empresa liberada. Peça acesso a um administrador."

**Riscos.** Admin atual sem vínculo para raízes não cadastradas em ambiente real (ex.: raiz usada em QAS sem `Company`) perde a leitura até cadastrar a empresa; raízes cadastradas são semeadas. Recuperação: `rollback-0021.sql` (sem auditoria) e imagem anterior.

## Contrato da Receita (api-rfb)

Perfis e permissões de usuário são regra nossa. Da Receita, vale o que segue ([Receita Integra](referencias/api-rfb/11-receita-integra.md), [fluxo](referencias/api-rfb/01-fluxo-assincrono.md), [FAQ](referencias/api-rfb/10-faq.md)):

- A credencial é o par `client_id` e `client_secret`, gerado no serviço digital da Receita **com a representação da empresa quando aplicável**. O backend autentica a matriz por OAuth2 client credentials. Segredos ficam fora do código e do navegador.
- Token por ambiente e credencial, com uma renovação por vez, validade de 1 hora e limite de 2 por hora.
- Um 403 registra matriz, operação e motivo em metadados saneados, **sem gerar nova credencial automaticamente**.
- A cota de aberturas é **por credencial** e feed: matrizes que compartilhem uma credencial compartilham a cota, e outros sistemas que a usem também a consomem.
- Logs e rastros sem `client_secret`, `access_token` ou query da URL assinada.

O pacote não diz se uma credencial de representante atende várias matrizes; confirmar na [06B](SPEC-06B-homologacao.md).

**Situação atual:** há uma única credencial lógica para todas as raízes (`CBS_RFB_CREDENTIAL_REF`). A tela de chaves guarda um segredo sem `client_id` e o worker não o consome.

## Critérios de aceite

- [ ] Testar usuário A com ID válido de B em cada rota protegida. Auditor autorizado consulta e exporta e recebe recusa ao tentar alterar caso.
- [ ] Revogar acesso e comprovar o efeito conforme a política de sessão aprovada.
- [ ] Cada matriz tem vínculo explícito com a credencial usada, cadastrada como par `client_id` e `client_secret`, sem retorno do segredo à interface.
- [ ] Um 403 da Receita deixa matriz, operação e motivo auditáveis e não dispara nova credencial.
- [ ] A cota é contada por credencial e feed, inclusive entre matrizes que compartilham a credencial.

Aceites da fatia S1 (marcam os dois primeiros critérios quando houver evidência):

- [x] Toda rota da aplicação está em `POLICY`, sem sobra; rota fictícia fora da tabela = 403.
- [x] Matriz parametrizada: usuário A com IDs válidos de B (raiz, company_id, lote, run, resultado, importação, job, documento) = 404 sem chamada de dados.
- [x] LEITURA lê e exporta; escrita = 403 sem efeito. Revogar e reutilizar o mesmo cookie = 404.
- [x] Listas (empresas, escopos, ambientes) sem raiz alheia; demo sintética aberta; raiz cadastrada exige vínculo.
- [x] Exportação real: flag desligada = 403 `EXPORTACAO_REAL_DESLIGADA`; sem vínculo = 404; auditoria falhando = 503; sucesso grava 1 evento.
- [x] Cookie `Secure` conforme variável e Host.
- [x] Banco: seed só ADMIN, PK, CHECKs, append-only, rollback e empresa+vínculo atômicos (`test:db`).
- [x] UI: coluna Empresas, diálogo de acesso e estado sem empresa liberada, inspecionados com dois usuários sintéticos em 390/768/1440.

## Evidência da fatia S1 (2026-12-18, sem commit)

- Testes: `apps/api/tests/test_acesso_empresa.py` (83: inventário tabela×rotas, rota fictícia 403, matriz A×B em 26 rotas de query × demo/homologação, 9 rotas por empresa, chaves legadas, escritas pelo corpo sem gravar o bruto SAP, ordem 401→403→422→404, LEITURA, revogação com o mesmo cookie, listas, demo sintética, exportação real, detalhe 503 sem auditoria, cookie); `apps/persistence/test/access.db.test.mjs` (5) e dois casos da migration 0021 em `migration.db.test.mjs`; `apps/web/test/acessos-06a.test.ts` (6). Os testes foram escritos junto com a implementação; o vermelho observado foi o dos testes antigos que fixavam "ambiente real só ADMIN" e `EXPORTACAO_BLOQUEADA_ATE_06A`, atualizados para a regra aprovada.
- Resultados: pytest 1878; persistência `npm test` 405 e `test:db` 343/343 (cbs-test recriado); web 288 e build; `verify.py`, `gate qualidade` e `gate seguranca` aprovados; `smoke_relatorios` eav e tipado e `smoke_rfb` aprovados em projetos descartáveis; inspeção CDP headless (Chrome for Testing, sem script na página) com ADMIN e OPERADOR sintéticos em 390/768/1440: sem rolagem horizontal, 0 botão sem nome, console vazio, só `/api` da mesma origem, estado "Nenhuma empresa liberada" em Relatórios e Conciliações, diálogo "Acesso de …" aberto.
- Desvios: `AccessAudit` ganhou `alvoUserId` e `papel` (ADR 020 D6); parâmetro não escopo malformado numa raiz alheia pode sair 404 antes do 422 (D3); em `demo`, vínculo LEITURA numa raiz sintética impede escrita.
- Pendências: critérios 3º–5º; na tela de usuários em 390 px a coluna Empresas e o botão ficam na rolagem horizontal da tabela; foco inicial do diálogo não medido no headless; trilha de acesso sem tela de consulta.

## Passagem para a próxima etapa

Matriz de permissões validada e ambiente candidato à homologação com dados reais.

**Próximas entregas que usam este resultado.** [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md).

**Consultar ao implementar.** [Matriz de testes e gates](referencias/aceite-e-operacao.md)
