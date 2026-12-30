# Modelo de ameaças · Apuração Assistida CBS

<!-- threat-model-format: 1 -->

Diz o que o sistema protege, contra o quê e qual teste comprova cada proteção. Os nomes das seções e o formato seguem o modelo publicado pela Cloudflare (revisão e licença em [HARNESS.md](docs/research/HARNESS.md)); o texto, os estados e a tabela de controles são deste projeto. Não é auditoria, certificação nem aprovação fiscal.

## System

Aplicação para conciliar a apuração assistida da CBS da Receita com os documentos do SAP. O uso atual é local, em loopback, com sessão própria. A implantação corporativa depende da SPEC 06B.

| Componente | Responsabilidade | Limite de confiança |
| --- | --- | --- |
| Navegador | Telas React; fala só com `/api` na mesma origem | Não confiável: toda entrada é validada na API |
| nginx (web) | Arquivos estáticos, cabeçalhos, limite de corpo e encaminhamento de `/api` | Única porta publicada, em loopback |
| API FastAPI | Sessão, política de acesso, importação, relatórios e conciliação | Decide o acesso |
| Persistência Fastify/Prisma | Única dona do banco e das migrations | Só aceita chamada com o token interno |
| PostgreSQL e volumes | Dados, histórico e arquivos brutos | Rede interna, sem porta publicada |
| Workers | Jobs da Receita e leitura do arquivo SAP | Sem entrada do navegador |
| Cofre OpenBao | Credencial da Receita | Só no modo real |
| Receita Federal | Origem dos arquivos oficiais | Externa: resposta validada antes do uso |

Ambientes: `demo` usa simulador e dados sintéticos; `homologacao` é a Produção Restrita; `producao` é a Produção. O modo real fica desligado no Compose padrão.

## Principals

| Papel | Pode | Não pode |
| --- | --- | --- |
| Sem sessão | Ver saúde e prontidão, entrar, sair e cadastrar o primeiro administrador enquanto não houver usuário | Ler ou gravar dado de empresa |
| ADMIN | Administrar usuários, empresas, acessos, credenciais e conexão com a Receita | Ler dado de raiz cadastrada sem vínculo |
| OPERADOR | Trabalhar nas raízes com vínculo | Administrar usuários, empresas ou acessos |
| Vínculo OPERACAO | Ler e gravar na raiz vinculada | Alcançar outra raiz |
| Vínculo LEITURA | Ler e exportar na raiz vinculada | Gravar |
| Worker | Executar job reservado para ele, no seu ambiente | Atender usuário |
| Operação | Manter máquina, cofre, backup e variáveis | — |

ADMIN e OPERADOR são perfis globais. LEITURA e OPERACAO são dados por raiz de CNPJ (8 caracteres), que cobre matriz e filiais. O operador da máquina é confiável neste modelo.

## Assets

- Dados fiscais: chaves de documento, CNPJ, valores e apurações, da Receita e do SAP.
- Credencial da Receita (`client_id` e `client_secret`), tokens de acesso e URL assinada de download.
- Sessões, hashes de senha, token interno e vínculos de acesso.
- Arquivos brutos e histórico: provam de onde veio cada valor e não podem ser reescritos.
- Trilha de auditoria e cota de consultas da Receita.

## Wanted

- Usuário com vínculo lê, importa, concilia e exporta dados da sua raiz.
- ADMIN concede e revoga acesso, e a mudança vale na requisição seguinte.
- Em `demo`, qualquer sessão usa raiz sintética ou não cadastrada sem vínculo (SPEC 06A). Raiz cadastrada não sintética exige vínculo também em `demo`.
- Fora do escopo a resposta é igual à de algo que não existe.
- Exportação e detalhe só saem com auditoria gravada; se ela falha, a resposta é erro, sem dado.
- Repetir um pedido ou retomar um job não duplica lote.

## Not wanted

- Ler, exportar ou gravar dado de raiz sem vínculo em `homologacao` ou `producao`.
- Usar sessão encerrada, vencida ou de usuário inativo.
- Rota nova acessível sem decisão explícita de acesso.
- Credencial, token, URL assinada ou identificador fiscal em log, resposta de erro ou repositório.
- Seguir endereço de download fora da lista autorizada.
- Alterar ou apagar fato, lote ou trilha já gravados.
- Misturar dado sintético com dado real.

Fora do escopo deste modelo: comprometimento da máquina do operador, do GitHub ou da Receita, e negação de serviço por volume.

## Validation

| Onde | O que roda | O que prova |
| --- | --- | --- |
| Gate `seguranca` | Testes da harness, varredura de segredos, este modelo, os testes de API citados como obrigatórios, Ruff S e auditoria de dependências | Controles com `seguranca` na coluna Gate |
| Gate `qualidade` | Todos os testes da API, persistência sem banco e web | Controles com `qualidade` na coluna Gate |
| Manual | `test:db` em PostgreSQL isolado (a CI também o roda, no job `banco`) e o smoke do cofre real | Controles com `manual`; sem execução registrada, não estão comprovados naquela entrega |

Limites da evidência:

- Os testes da API usam persistência em memória; a parte do banco é provada pela persistência e por `test:db`.
- O teste do cookie não confere `Path` nem `Max-Age`.
- O teste de limite de envio usa um teto reduzido; ele prova o corte, não o valor configurado.
- A matriz de raiz sem vínculo roda em `demo` e `homologacao`, não em `producao`.
- O teste de fórmula cobre a chave de acesso, não os demais campos de texto.
- Gate aprovado diz que os testes citados passaram, não que as asserções bastam.

## Surfaces

| Superfície | Entradas | Saídas | Proteção esperada | Controles |
| --- | --- | --- | --- | --- |
| Sessão | E-mail, senha e cookie | Cookie, perfil e vínculos | Token fora do alcance de script, falha uniforme, limite de tentativas e encerramento no servidor | G1, G2, G3, G4, G5 |
| Escrita pelo navegador | Requisições que alteram estado | Confirmação ou recusa | Cookie SameSite=Strict e recusa de outra origem | G1, G6 |
| Usuários e acessos | Cadastro, papel e vínculo | Lista de usuários e vínculos | Só ADMIN; revogação imediata | G7, G11 |
| Leitura por raiz | Raiz, ambiente e filtros | Relatórios, lotes, fatos e conciliações | Política central, vínculo e 404 fora do escopo | G8, G9 |
| Importação SAP | CSV ou XLSX e contexto | Prévia, erros e lote | Escopo antes de gravar, limite de tamanho e OPERACAO para escrever | G9, G10, G15 |
| Exportação e detalhe | Filtros e documento | CSV, XLSX e detalhe | Chave de liberação, vínculo, auditoria e texto neutralizado | G10, G12, G13, G14 |
| Exportação de execução | Execução e raiz, só em `demo` | XLSX com valores, justificativas aceitas e nomes | Política central, conferência com a execução, auditoria e texto neutralizado; o arquivo baixado sai do controle da aplicação | G8, G9, G29 |
| Arquivos brutos | Conteúdo da Receita e do SAP | Leitura interna pelo processamento | Volume privado, nome por hash; nenhuma rota pública os devolve | G15, G18 |
| Jobs | Pedido com chave idempotente | Situação e resultado | Reserva com prazo, dono e versão | G17, G24 |
| Receita | Situação, link e arquivo | Pedido de consulta e de download | Host fixo na API, host autorizado no download e ambientes separados | G17, G18, G25 |
| Cofre | Credencial digitada pelo ADMIN | Leitura só pelo worker | Políticas separadas por serviço | G21 |
| Persistência | Chamadas internas da API e dos workers | Dados do banco | Token interno em toda rota | G5, G16 |
| Histórico | Promoção de lotes e fatos | Posição vigente e anteriores | Gravação só por acréscimo | G23, G24 |
| Logs | Eventos da aplicação e acessos | Linhas para a operação | Lista de chaves permitidas e caminho sem query string | G19, G20 |
| Repositório e CI | Código, documentos e dependências | Resultado dos gates | Varredura de segredos e gates na CI; exigi-los antes do merge é lacuna | G22, G28 |

Risco residual registrado na SPEC 06I: o log de erros do nginx não aceita o formato reduzido do log de acesso. A decisão fica para antes da implantação corporativa.

## Global invariants

Somente `vigente` conta como proteção. `proposto` ainda não existe, `lacuna` é ausência conhecida e `retirado` deixou de valer; os três não têm evidência nem gate. O gate é deduzido do arquivo do teste. Os controles obrigatórios estão fixados em `harness/check_threat_model.py`: mudar só este documento reprova o gate.

| ID | Comportamento | SPEC/ADR | Responsável | Evidência | Gate | Estado |
| --- | --- | --- | --- | --- | --- | --- |
| G1 | Cookie de sessão HttpOnly e SameSite=Strict; a sessão é guardada por uma chave diferente do token do cookie | sem SPEC localizada | Engenharia · API | `apps/api/tests/test_auth_companies.py::test_first_admin_registers_once_and_gets_session` | seguranca | vigente |
| G2 | Cookie Secure conforme `CBS_COOKIE_SECURE` e o Host (loopback sem Secure) | SPEC 06A; ADR 020 D9 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_cookie_secure_por_variavel_e_host` | seguranca | vigente |
| G3 | E-mail desconhecido e senha errada têm a mesma resposta 401; após o limite de falhas por e-mail, 429 | sem SPEC localizada | Engenharia · API | `apps/api/tests/test_auth_companies.py::test_login_logout_and_uniform_failures`<br>`apps/api/tests/test_auth_companies.py::test_login_is_rate_limited_per_email` | seguranca | vigente |
| G4 | Logout invalida a sessão no servidor: reapresentar o mesmo cookie responde 401 na API e a persistência remove só aquela sessão | sem SPEC localizada | Engenharia · API e Persistência | `apps/api/tests/test_auth_companies.py::test_logout_invalidates_the_session_for_a_replayed_cookie`<br>`apps/persistence/test/security.validation.test.mjs::logout remove só a sessão encerrada e a leitura seguinte responde 404` | seguranca, qualidade | vigente |
| G5 | Sessão vencida ou de usuário inativo é recusada pela persistência (404 interno) | sem SPEC localizada | Engenharia · Persistência | `apps/persistence/test/security.validation.test.mjs::sessão vencida responde 404 e a vigente responde 200`<br>`apps/persistence/test/security.validation.test.mjs::sessão de usuário inativo responde 404` | qualidade | vigente |
| G6 | Escrita com `Origin` de outra origem responde 403; requisição sem `Origin` é aceita | sem SPEC localizada | Engenharia · API | `apps/api/tests/test_auth_companies.py::test_cross_origin_writes_are_rejected` | seguranca | vigente |
| G7 | OPERADOR recebe 403 ao listar usuários, cadastrar empresa e listar ou conceder acessos | SPEC 06A; ADR 020 D1 | Engenharia · API | `apps/api/tests/test_auth_companies.py::test_only_admin_creates_users_and_duplicates_conflict`<br>`apps/api/tests/test_acesso_empresa.py::test_api_de_acessos_so_admin_valida_e_lista` | seguranca | vigente |
| G8 | Toda rota da API está na política central, sem sobra; rota fora dela responde 403 | SPEC 06A; ADR 020 D4 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_toda_rota_esta_na_politica_e_nao_ha_sobra`<br>`apps/api/tests/test_acesso_empresa.py::test_rota_fora_da_tabela_e_403_mesmo_com_sessao` | seguranca | vigente |
| G9 | Raiz sem vínculo responde 404 sem leitura de dados (demo e homologacao) e a recusa segue a ordem 401, 403, 422, 404 | SPEC 06A; ADR 020 D2 e D3 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_matriz_leitura_com_raiz_de_b_e_404_sem_dados`<br>`apps/api/tests/test_acesso_empresa.py::test_confirmacao_com_raiz_de_b_e_404_sem_dados`<br>`apps/api/tests/test_acesso_empresa.py::test_ordem_401_403_422_404` | seguranca | vigente |
| G10 | Vínculo LEITURA consulta e exporta, mas não escreve; no envio SAP o escopo é conferido antes de gravar o arquivo | SPEC 06A; SPEC 03C; ADR 020 D3 e D4 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_leitura_le_detalha_e_exporta_mas_nao_escreve`<br>`apps/api/tests/test_importacao_nfe_api.py::test_leitura_403_e_raiz_sem_vinculo_404_antes_do_bruto` | seguranca | vigente |
| G11 | Revogar um vínculo vale na requisição seguinte, com o mesmo cookie | SPEC 06A; ADR 020 D5 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_revogar_e_reusar_o_mesmo_cookie_da_404` | seguranca | vigente |
| G12 | Exportação fora de demo: 403 se desligada, 404 sem vínculo, 503 sem auditoria; o sucesso grava um evento | SPEC 06A; ADR 020 D6 e D7 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_exportacao_real` | seguranca | vigente |
| G13 | Detalhe de documento sem auditoria gravada responde 503 sem o dado | SPEC 06A; ADR 020 D6 | Engenharia · API | `apps/api/tests/test_acesso_empresa.py::test_detalhe_sem_auditoria_e_503_sem_dado` | seguranca | vigente |
| G14 | Chave de acesso que começa como fórmula sai como texto em CSV e XLSX | SPEC 05J | Engenharia · API | `apps/api/tests/test_relatorios_exportacao.py::test_injecao_na_chave_e_neutralizada_em_csv_e_xlsx` | seguranca | vigente |
| G15 | Envio SAP acima do limite responde 413, com tamanho declarado ou só pelo corpo recebido | SPEC 03A; ADR 009 | Engenharia · API | `apps/api/tests/test_importacoes_api.py::test_declared_length_above_limit_is_413_before_reading`<br>`apps/api/tests/test_importacoes_api.py::test_streamed_body_without_length_is_cut_at_the_limit` | seguranca | vigente |
| G16 | A persistência recusa token interno ausente ou errado com 401, antes de tocar no banco | ADR 001 | Engenharia · Persistência | `apps/persistence/test/validation.test.mjs::N8 rotas novas exigem token`<br>`apps/persistence/test/sap.validation.test.mjs::todas as rotas exigem token, sem tocar no banco`<br>`apps/persistence/test/security.validation.test.mjs::token interno ausente ou errado responde 401 sem tocar no banco` | qualidade | vigente |
| G17 | O worker do modo real não é criado para `demo` nem sem ambiente | SPEC 06E; ADR 017 D4 | Engenharia · API | `apps/api/tests/test_rfb_config.py::test_real_worker_refuses_to_serve_demo` | seguranca | vigente |
| G18 | Download da Receita: host inválido, interno ou IP não é aceito; redirect é recusado; o pedido do arquivo sai sem Authorization nem Cookie | SPEC 02B; SPEC 06F; ADR 007; ADR 018 D3 | Engenharia · API | `apps/api/tests/test_rfb_config.py::test_invalid_download_hosts`<br>`apps/api/tests/test_rfb_download.py::test_n6_any_redirect_is_invalid_destination_and_not_followed`<br>`apps/api/tests/test_rfb_download.py::test_p7_object_request_has_no_authorization_cookie_or_default_headers` | seguranca | vigente |
| G19 | O log de eventos só mantém chaves permitidas com valor no formato esperado | SPEC 06F; ADR 018 D6 | Engenharia · API | `apps/api/tests/test_rfb_eventos.py::test_log_event_keeps_only_allowed_keys_with_valid_values` | seguranca | vigente |
| G20 | O log de acesso do nginx registra método e caminho, sem query string | SPEC 06I | Operação | `harness/test_security.py::test_access_log_has_only_method_and_path` | seguranca | vigente |
| G21 | Cofre: a API grava e destrói sem ler; o worker só lê | SPEC 06D; ADR 016 D2 | Engenharia · API | `apps/api/tests/test_cofre.py::test_vault_policies_give_api_no_read_and_worker_only_read`<br>`apps/api/tests/test_cofre.py::test_api_writes_and_destroys_but_cannot_read_and_worker_only_reads`<br>`harness/smoke_cofre.py` | seguranca, manual | vigente |
| G22 | A varredura aponta caminho reservado sem ler o arquivo e identifica formato conhecido de token pela categoria | sem SPEC localizada | Engenharia · Harness | `harness/test_security.py::test_reserved_path_is_blocked_without_reading_it`<br>`harness/test_security.py::test_detects_synthetic_marker_and_allows_template` | seguranca | vigente |
| G23 | Fatos da Receita e lotes SAP são append-only no banco: UPDATE e DELETE recusados | SPEC 02C; SPEC 03B; ADR 008; ADR 010 | Engenharia · Persistência | `apps/persistence/test/coverage.db.test.mjs::RfbFactVersion é append-only (UPDATE/DELETE recusados)`<br>`apps/persistence/test/sap-promocao.db.test.mjs::SapImport, SapFact e SapCoverage são append-only; abrangência nunca é verificada` | manual | vigente |
| G24 | Job só avança com lease vigente, dono e versão corretos; worker atrasado não grava | SPEC 01B; ADR 005 | Engenharia · Persistência | `apps/persistence/test/jobs.db.test.mjs::lease expirado, versão antiga ou owner errado = 409 LEASE_LOST`<br>`apps/persistence/test/jobs.db.test.mjs::A2 worker antigo retorna atrasado: 409 LEASE_LOST sem gravar; sucessor publica` | manual | vigente |
| G25 | Selo do ambiente ativo da Receita na tela: é indicação para o usuário, não barreira | SPEC 06F; ADR 018 D7 | Engenharia · Web | `apps/web/test/receita.test.ts::06F-2 selo: QAS info, PRD alerta, modo real desligado, indisponível neutro` | qualidade | vigente |
| G29 | Exportação de execução: Leitura exporta; fora do escopo, com divergência ou sem auditoria gravada, a resposta não traz arquivo; texto que começa como fórmula sai como texto | SPEC 05B; ADR 020 D3 e D6 | Engenharia · API | `apps/api/tests/test_dossie_api.py::test_leitura_exporta_e_sem_vinculo_so_na_raiz_sintetica`<br>`apps/api/tests/test_dossie_api.py::test_recusas_sem_arquivo_nem_registro_de_exportacao`<br>`apps/api/tests/test_dossie_api.py::test_divergencia_da_execucao_e_503_sem_arquivo`<br>`apps/api/tests/test_dossie_api.py::test_auditoria_nao_gravada_e_503_sem_arquivo`<br>`apps/api/tests/test_dossie.py::test_texto_nao_vira_formula` | qualidade | vigente |
| G26 | Identidade corporativa (SSO/IdP) no lugar da sessão local | SPEC 06A (próximas fatias) | Produto e Segurança | — | — | lacuna |
| G27 | Segregação entre organizações na mesma instalação | sem SPEC localizada | Produto e Segurança | — | — | lacuna |
| G28 | Regra da branch que impede merge com gate reprovado | sem SPEC localizada | Administração do repositório | — | — | lacuna |

O isolamento existente é por raiz, ambiente e vínculo. Não há segregação organizacional: todos os usuários de uma instalação pertencem ao mesmo grupo de confiança administrativa.
