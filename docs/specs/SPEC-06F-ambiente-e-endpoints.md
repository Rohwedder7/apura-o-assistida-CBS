# SPEC 06F · Ambiente da Receita e endereços configurados no sistema

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** O administrador escolhe, dentro do próprio sistema, se a integração com a Receita trabalha em **QAS** (Produção Restrita, `homologacao`) ou **PRD** (Produção, `producao`) e configura os endereços de cada ambiente. A configuração fica no banco como versões imutáveis (`RfbConfigVersion`, append-only); a tela "Conexão com a Receita" (`/configuracoes/receita`) mostra o ambiente ativo, os endereços, os hosts de download e o histórico. O banco guarda **só caminhos**, nunca URL nem host da API ou do token: o host `api.receitafederal.gov.br` é constante no código.

**Entrada.** [06D · Cofre e consulta real](SPEC-06D-cofre-e-consulta-real.md), [06E · Produção Restrita](SPEC-06E-producao-restrita.md), ADRs [016](../decisions/016-cofre-credenciais-consulta-real.md) e [017](../decisions/017-ambiente-producao-restrita.md). Pedido do usuário: "uma forma de setar qual ambiente o sistema está trabalhando, QAS ou PRD, e uma forma de configurar os endpoints, com banco de dados e configuração dentro do próprio sistema".

**Rastreabilidade.** RF-02, RF-03, RF-08. Decisões no [ADR 018](../decisions/018-configuracao-receita.md), que revisa o D1/D2/D3/D8 do ADR 017 e o D7 do ADR 016.

## Contrato desta entrega

- **Segurança dos endereços.** Origem fixa `https://api.receitafederal.gov.br`; o banco guarda caminhos. API QAS `^/prr-apuracao-cbs/v[1-9][0-9]?$`, API PRD `^/apuracao-cbs/v[1-9][0-9]?$`, token `^(/[a-z0-9-]{1,32}){0,3}/token$`. A API valida na entrada, a persistência valida de novo, a migration repete em CHECK e o worker revalida a URL montada antes de cada uso. Host de download: só um host **já observado** numa resposta daquele ambiente; sem digitação livre, curinga, IP, porta ou sufixos `.invalid`, `.local`, `.internal`, `.localhost`. Redirect e proxy seguem desligados e TLS obrigatório. Método de autenticação, timeouts, tamanhos, cota, schemas, cofre e as chaves `CBS_RFB_MODE`, `CBS_RFB_REAL_ENABLED` e `CBS_RFB_REAL_UI` continuam na implantação.
- **Banco** (migration `202612150001_config_receita`, rollback `test/fixtures/rollback-0014.sql`). `RfbConfigVersion` append-only (gatilho recusa UPDATE, DELETE e TRUNCATE), um snapshot completo por versão: `version`, `activeEnvironment`, caminhos de API e token por ambiente, `homologacaoDownloadHosts[]`, `producaoDownloadHosts[]`, `change` (`SEED|AMBIENTE|ENDERECOS|HOST_AUTORIZADO|HOST_REVOGADO`), `actorUserId` (nulo só no seed), `createdAt`. Seed v1: ativo `homologacao`, caminhos padrão da 06E (`/prr-apuracao-cbs/v2`, `/apuracao-cbs/v2`, `/token`), hosts vazios. `SyncRequest.configVersion` e `Job.configVersion` (nulo = 1): o job usa os **caminhos** da versão em que nasceu; a lista de hosts é sempre a vigente. `RfbCredential` aceita `homologacao|producao`; a migration copia cada linha ATIVA para `homologacao` com o mesmo `credentialRef` (sem tocar o segredo). O orçamento de 2 tokens/h conta por `credentialRef` somando os ambientes (índice `(credentialRef, reservedAt)`). Lock advisory 727011; `expectedVersion` divergente = 409. O rollback aborta se houver credencial exclusiva de `homologacao`.
- **Worker.** Lê a configuração vigente a cada passo (sem TTL) por `GET /internal/v1/rfb-config/current` e a versão do job por `/versions/{v}`; indisponível ou inválida = zero HTTP à Receita e `fail_job RFB_CONFIG_INDISPONIVEL` retentável, sem padrão de reserva. Reclama `homologacao` e `producao` alternando, nunca `demo`; cliente e downloader por job; cache de token por (ambiente, caminho do token, referência). `CBS_RFB_AMBIENTE` e `CBS_RFB_DOWNLOAD_HOSTS` passam a falhar a partida no modo real.
- **Rotas (ADMIN, mesma origem; OPERADOR 403).** `GET /api/v1/rfb/configuracao`; `PUT …/configuracao/ambiente` `{versaoBase, ambiente, confirmacao "QAS"|"PRD"}`; `PUT …/configuracao/enderecos/{ambiente}` `{versaoBase, caminhoApi, caminhoToken}`; `POST …/configuracao/hosts/{ambiente}` e `DELETE …/configuracao/hosts/{ambiente}/{host}` `{versaoBase, host}`; `GET …/configuracao/historico?antes=&limite=`; `GET|PUT|DELETE /api/v1/rfb/empresas/{id}/credenciais/{ambiente}` (substitui `/credencial`). Teste de conexão e consultas exigem `versaoConfiguracao` (conferida na transação que cria o job; repetição idempotente antes). Erros `CONFIG_DESATUALIZADA` 409, `AMBIENTE_ALTERADO` 409, `CAMINHO_INVALIDO` 422, `HOST_NAO_OBSERVADO` 422, `CONFIRMACAO_DIVERGENTE` 422, `CONFIG_INDISPONIVEL` 503. Autorizar host acorda, na mesma transação, os jobs daquele ambiente e host em `RFB_HOST_DOWNLOAD_NAO_CONFIRMADO`. Jobs pendentes continuam no ambiente em que nasceram.
- **UI (U2).** `/configuracoes/receita` "Conexão com a Receita" (capacidade `rfbConfig.manage`, ADMIN): Ambiente ativo, Endereços (QAS e PRD; host como texto fixo, só o caminho é editável, "Restaurar padrão"), Hosts de download, Histórico. Selo na topbar nas telas da Receita e em `/relatorios`: "Receita: QAS" (`Badge` info) ou "Receita: PRD" (warning), com ícone; indica modo real desligado. Troca de ambiente em diálogo com de/para, jobs pendentes que ficam no anterior e confirmação digitada QAS ou PRD.

## Critérios de aceite

- [ ] Toda configuração aceita monta token e API em `https://api.receitafederal.gov.br`; `//evil.example/token`, `@evil`, URL completa, `/../`, `%2f`, `\`, CRLF, `?` e `#` recusados na API, na persistência e no worker (inclusive linha adulterada), com zero requisições.
- [ ] Com QAS ativo, um job `producao` pendente usa `/apuracao-cbs/v2` e grava `producao`; a troca cria versão nova e a próxima consulta usa o novo ambiente sem reiniciar; v2→v3 vale só para jobs novos.
- [ ] Autorizar host acorda os jobs daquele ambiente e host e grava no ambiente do job; host não observado = 422.
- [ ] OPERADOR e origem cruzada = 403; versão velha = 409 sem job nem cota; sem credencial no ambiente = 409 `SEM_CREDENCIAL`; 3º token na hora somando ambientes recusado; persistência fora = zero HTTP; UPDATE/DELETE em `RfbConfigVersion` recusados.
- [ ] Migration e rollback testados em PostgreSQL real (`test:db`); credencial ATIVA copiada para `homologacao`.
- [ ] Tela `/configuracoes/receita` e selo da topbar em 390/768/1440 com dados sintéticos.
- [ ] `verify.py`, `gate qualidade`, `gate seguranca`, `test:db`, `smoke_cofre`, `smoke_rfb`, `smoke_relatorios` e `smoke_conciliacao` em stack descartável.

## Fora do escopo

URL ou host de API/token configurável, método de autenticação pela tela, apagar dados, conciliação QAS × SAP, pagamentos e recolhimentos.

## Andamento (para retomada)

- **E0 · plano.** Plano do Planner aprovado pelo usuário com as recomendações; base é o trabalho não commitado da 06D/06E. Pontos únicos de resolução hoje: `rfb_credenciais.active_environment()` (API) e `rfb.real_config()` (worker).
