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

## Plano aprovado em fatias (2026-12-15)

Aprovado pelo usuário. Amplia o contrato acima (06F-0 a 06F-2) com observabilidade, monitoramento e validação final. Uma fatia por vez, na ordem; cada uma segue: regressão (teste vermelho) → implementação → unitários → integração → code review → security review → validação → evidências. Nova aprovação só por mudança arquitetural, ampliação de escopo ou operação destrutiva.

**Decisões aprovadas.** D1 reorganizar o contrato existente nestas fatias · D2 eventos = log JSON padronizado + tabela append-only `RfbEvent` no Postgres, sem payload fiscal e sem OpenTelemetry/Prometheus · D3 cota de 2 tokens/h por `credentialRef` somando ambientes (conferir `docs/specs/referencias/api-rfb/00-indice.md`) · D4 sem nova dependência de E2E: smokes em Docker, `node --test` e chrome-devtools em 390/768/1440 · D5 RBAC mantém ADMIN/OPERADOR com a capacidade `rfbConfig.manage` (só ADMIN) · D6 host de download da QAS segue pendente de confirmação do usuário (fluxo "observado, depois autorizado").

| Fatia | Entrega | Rollback |
|---|---|---|
| **06F-0** pré-requisito | Linha de base verde: `real_environment`/`active_environment`, worker usando `RealRfb.for_job`, compose e smokes sem `CBS_RFB_AMBIENTE`/`CBS_RFB_DOWNLOAD_HOSTS`, índice de specs | git revert |
| **06F-1** Ambientes | `RfbConfigVersion`, migration `202612150001_config_receita`, `configVersion` em `Job`/`SyncRequest`, `GET /internal/v1/rfb-config/*`, rotas `GET`/`PUT ambiente`, ADR 018 | `rollback-0014.sql` |
| **06F-2** Endpoints | Caminhos por ambiente, hosts autorizados, credencial por ambiente, cota somada, `/configuracoes/receita`, selo na topbar, `rfbConfig.manage` | `rollback-0015.sql` |
| **06F-3** Eventos | `RfbEvent` append-only, logger JSON com redaction, `GET /api/v1/rfb/eventos` | `rollback-0016.sql` |
| **06F-4** Monitoramento | `GET /api/v1/rfb/monitoramento` e painel (jobs por estado, cota, último sucesso/falha, versão ativa, linha do tempo), relatório de operação | git revert |
| **06F-5** Validação | Integração, healthchecks de `api`/`persistence`, `verify`, gates, `test:db`, quatro smokes, evidências, `STATE.md` | git revert |

**Evento** (sem payload, token, CNPJ completo nem URL assinada): `{id, ocorridoEm, correlationId, origem: api|worker|persistence, tipo, ambiente, versaoConfig, jobId?, empresaId?, atorId?, codigo, resultado, duracaoMs}`.

## Andamento (para retomada)

Atualizar esta seção ao fim de cada fatia, com o resultado dos gates e as pendências.

- **E0 · plano.** Aprovado. Pontos únicos de resolução: `rfb_credenciais.active_environment()` (API) e `rfb.real_config()` (worker).
- **Linha de base (2026-12-15).** `pytest apps/api/tests` com 11 erros de coleta (`real_environment` inexistente em `cbs.rfb`); `verify.py` reprova por falta do link desta SPEC no índice; worker real não usa `RealRfb.for_job`; compose e `smoke_cofre` ainda passam as variáveis removidas.
- **06F-0 · linha de base verde (2026-12-15).** Concluída.
  - **API.** `rfb_credenciais.active_environment()` provisório: devolve `homologacao` e não lê variável; a 06F-1 troca só esse corpo pela versão vigente. `/status` não lê mais `CBS_RFB_DOWNLOAD_HOSTS` (`downloadHostConfigurado=false`).
  - **Worker.** Cliente e downloader por job via `RealRfb.for_job` (`JobRfb`); `build_worker` repassa `components.real`. Configuração indisponível, inválida, adulterada ou com versão divergente/fora da faixa = `fail_job RFB_CONFIG_INDISPONIVEL` retentável com zero HTTP. Exceção inesperada não derruba o `serve`; o log leva só o tipo.
  - **H3 confirmada.** Em `jobs.ts`, claim sem `environment` entrega qualquer ambiente, inclusive `demo`. Corrigido no Python: o worker real alterna `homologacao`/`producao` e nunca pede sem ambiente; há teste de regressão.
  - **Persistência (lado Python).** `Persistence.rfb_config_current()` e `rfb_config_version(v)`: o corpo é a própria linha de `RfbConfigVersion`, a 06F-1 precisa seguir esse formato; versão fora de 1..2³¹−1 = `ValueError` sem HTTP. `ClaimedJob.configVersion` (StrictInt, nulo = 1).
  - **Defeito corrigido.** `ObjectDownloader` recusava lista de hosts vazia, que é o estado do seed; agora lista vazia nega tudo.
  - **Infra.** `CBS_RFB_AMBIENTE`/`CBS_RFB_DOWNLOAD_HOSTS` fora de `compose.rfb-real.yaml`, `compose.rfb-stub.yaml`, `scripts/cbs-real.sh` (que agora recusa subir se definidas) e `smoke_cofre`. O stub aceita `vN` e caminhos de token do contrato. `docs/CONEXAO-RFB.md` e `STATE.md` atualizados.
  - **Gates reais.** `pytest` 1296 aprovados, 1 skip; `ruff` sem achados (o FURB162 que já existia em `rfb_config.py` foi corrigido); `verify.py` aprovado (29 SPECs; `test_verify.py` 28→29). `gate qualidade` aprovado: persistência 327/327, web 207/207, builds ok. `gate seguranca` aprovado: 0 segredos em 1011 caminhos, `ruff -S` limpo, `uv audit` e `npm audit` sem vulnerabilidades.
  - **Pendências.** O skip `test_api_records_the_config_version_when_the_job_is_created` (`SyncCreateIn.configVersion`/`Job.configVersion`) e as rotas `/internal/v1/rfb-config/*` ficam para a 06F-1; até lá o modo real devolve tudo com `RFB_CONFIG_INDISPONIVEL`, sem HTTP. O passo de host do `smoke_cofre` falha explicitamente ("PENDENTE 06F-2"). O texto de `apps/web/src/pages/receita/index.tsx` ainda cita `CBS_RFB_DOWNLOAD_HOSTS` (06F-2). Smokes, prontidão dos componentes e `test:db` em Docker não foram rodados (06F-5).
- [x] 06F-0 · [ ] 06F-1 · [ ] 06F-2 · [ ] 06F-3 · [ ] 06F-4 · [ ] 06F-5
