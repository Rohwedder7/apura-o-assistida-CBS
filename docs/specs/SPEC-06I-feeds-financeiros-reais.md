# SPEC 06I · Consulta real de Pagamentos e Recolhimentos

[Mapa das entregas](SPEC.md) · [Consulta real (06D)](SPEC-06D-cofre-e-consulta-real.md) · [Ambiente e endereços (06F)](SPEC-06F-ambiente-e-endpoints.md) · [Conexão com a Receita](../CONEXAO-RFB.md)

**Entrega.** `/receita` passa a abrir consulta real dos quatro feeds. O worker, o parser, a persistência e as visões Caixa, APIs e Créditos já tratavam Pagamentos e Recolhimentos; só a API e a tela recusavam o pedido. Junto, o log de acesso do nginx deixa de gravar a query string, onde vão a raiz e a chave pesquisada em Caixa. Classe de UI **U1**: duas opções a mais no seletor Fonte, sem componente nem token novo.

**Entrada.** [02D](SPEC-02D-contrato-oficial.md) (formato oficial), [02H](SPEC-02H-historico-tipado.md) (histórico tipado), [05K](SPEC-05K-creditos-fornecedores.md) (fornecedor pelo recolhimento), [05L](SPEC-05L-caixa-debitos-apis.md) (Caixa e APIs), [06A](SPEC-06A-acessos.md) (acesso) e 06D–06H.

**Rastreabilidade.** RF-05, RF-06; marco N4 e [06B](SPEC-06B-homologacao.md). Evidência de software com dados sintéticos; nenhuma chamada à Receita foi feita nesta entrega.

## Decisões do usuário (2026-12-23)

1. QAS e Produção são liberados juntos no código. O ambiente ativo fica em QAS até a homologação.
2. Recolhimentos reais podem definir o fornecedor em Créditos, com a precedência da 05K. A regra continua `NAO_APROVADA`.
3. O vencimento de pagamento RAD só com data continua recusado (quarentena, bruto guardado) até haver evidência de QAS. O exemplo publicado e o schema oficial divergem ([ADR 013](../decisions/013-contrato-oficial-rfb.md)).
4. O log do nginx é corrigido nesta entrega.
5. Raiz que só tem DARF (pagamentos ou recolhimentos, sem débito nem crédito) pode não aparecer no seletor de Relatórios. Fica para depois.

## Critérios de aceite

- [x] `POST /api/v1/rfb/consultas` aceita `DEBITOS`, `CREDITOS`, `PAGAMENTOS` e `RECOLHIMENTOS`; `DARF`, minúsculas, vazio ou nulo = 422 sem job.
- [x] As guardas da 06D/06F valem para os quatro feeds: modo real, raiz digitada, versão da configuração, credencial e mesma origem.
- [x] Mesma `Idempotency-Key` com outro feed = 409 sem job. A cota continua por credencial, ambiente e feed: a 5ª abertura de um feed = 429 e os outros seguem aceitos (também em `test:db`).
- [x] Contra o stub, o worker abre `/prr-apuracao-cbs/v2/pagamentos/{raiz}` e `/recolhimentos/{raiz}` e grava os lotes só em `homologacao`; nada em `demo` ou `producao`.
- [x] A visão APIs mostra os quatro feeds com `semHistorico = 0`. Caixa lista as duas perspectivas sem somá-las. O fornecedor do crédito vem do recolhimento, com `NAO_APROVADA`.
- [x] No fluxo real, RAD só com data, PCONT com data e hora, recolhimento tipo 2 e `ni` de outra raiz vão para quarentena; arquivo vazio vira lote sem itens.
- [x] Logs de `web`, `api`, `persistence` e `rfb-worker` sem raiz, NI, chave ou tíquete. Uma chave canário pesquisada em Caixa não aparece em `docker compose logs web`.
- [x] `/receita` oferece os quatro feeds, com rótulo próprio no seletor, no diálogo e na confirmação.
- [ ] Inspeção da tela em 390/768/1440 com dados sintéticos.
- [x] Consulta de Pagamentos e de Recolhimentos concluída em QAS, com autorização do usuário. *Feita pelo usuário em 2026-12-23: as duas foram abertas, baixadas e gravadas, ambas com 0 registros. O formato do conteúdo desses dois feeds, inclusive o vencimento RAD, segue sem evidência.*
- [x] A consulta concluída em `/receita` mostra a quantidade do arquivo; com 0 registros, o texto não promete dados em Relatórios nem afirma ausência ou valor zero; quantidade desconhecida não vira 0.

## Risco residual

O `error_log` do nginx não aceita formato próprio: quando a API está fora ou estoura o tempo, a linha de erro traz a requisição inteira, com a query string (reproduzido com chave canário e upstream desligado). O log fica só nesta máquina. Eliminar o risco exige baixar o nível do `error_log`, perdendo o diagnóstico, ou enviar a chave fora da URL. Decidir antes da implantação corporativa ([06B](SPEC-06B-homologacao.md)).

## Fora do escopo

DARF, somar perspectivas, SAP, exportação de Caixa, escopos de Relatórios a partir de DARF, webhook, mudança de cota e migration.

## Andamento (para retomada)

- **F0–F3 (2026-12-23).** `ConsultaIn.feed` usa o tipo `Feed` de `cbs.syncs`; `REAL_FEEDS` com os quatro feeds; `log_format sem_consulta` no nginx; stub e `smoke_cofre` com os quatro feeds. Sem migration, dependência ou mudança de cota.
- **Vermelho antes.** pytest 13 falhas (4 da API com 422; 9 do worker, porque o stub não conhecia os caminhos), `test_security.py` 1, web 1. No nginx com a configuração anterior, a chave canário aparecia no log de acesso (argumentos e referer).
- **Resultados.** pytest 1943; persistência 405; web 301; `test:db` 347/347 em `cbs-test`; `verify.py`, `gate qualidade` e `gate seguranca` aprovados; `smoke_cofre` na leitura `tipado` aprovado em `cbs-06i`. Os dois projetos foram removidos.
- **Smoke desatualizado desde a 06A.** Operador sem vínculo lendo QAS recebe 404 de escopo (ADR 020 D3); o `smoke_cofre` ainda esperava 403 e foi corrigido.
- **Arquivo sem registros (2026-12-23, U1).** `GET /internal/v1/syncs` devolve `resultRecordCount` (lote de `result.batchId`, no mesmo escopo e feed), `GET /api/v1/rfb/consultas` devolve `ingestao.registros` e a lista mostra a quantidade. `recordCount` conta documentos em débitos e créditos e linhas de composição de DARF em pagamentos e recolhimentos; o rótulo segue a unidade. O detalhe `GET /consultas/{jobId}`, que a tela não usa, devolve `registros` nulo. Vermelho antes: web 3, API 4, banco 2. Depois: pytest 1947; persistência 405; web 304; `test:db` 348/348 em `cbs-test` (removido); os dois gates aprovados. Sem migration, dependência, componente ou token novo.
- **Pendências.** Evidência de QAS com conteúdo em Pagamentos e Recolhimentos (formato e vencimento RAD). Inspeção interativa da tela (teclado, foco, acessibilidade): o MCP `chrome-devtools` não encontrou o Google Chrome; há só capturas estáticas em 390/768/1440 da lista de consultas, com API simulada. Levar a mudança ao `cbs-local`.
