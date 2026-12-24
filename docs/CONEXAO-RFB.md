# Consulta real à Receita (Produção Restrita/QAS por padrão)

Roteiro da [SPEC 06D](specs/SPEC-06D-cofre-e-consulta-real.md) ([ADR 016](decisions/016-cofre-credenciais-consulta-real.md)), da [SPEC 06E](specs/SPEC-06E-producao-restrita.md) ([ADR 017](decisions/017-ambiente-producao-restrita.md)) e da [SPEC 06F](specs/SPEC-06F-ambiente-e-endpoints.md) ([ADR 018](decisions/018-configuracao-receita.md)). A credencial fica cifrada num cofre OpenBao local; o banco guarda só uma referência e os quatro últimos caracteres do client ID. Toda chamada real é disparada por você na tela, com a raiz do CNPJ digitada e um diálogo de confirmação. Execute somente com autorização da empresa.

## Ambiente da Receita

| Ambiente | Caminho padrão (origem fixa `https://api.receitafederal.gov.br`) | Gravado como |
| --- | --- | --- |
| Produção Restrita (QAS), **padrão** | `/prr-apuracao-cbs/v2` | `homologacao` |
| Produção | `/apuracao-cbs/v2` | `producao` |

SPEC 06F: o ambiente ativo, os caminhos da API e do token e os hosts de download passam a ficar na configuração do sistema (banco, tela "Conexão com a Receita"), não em variável. `CBS_RFB_AMBIENTE` e `CBS_RFB_DOWNLOAD_HOSTS` foram removidas: `scripts/cbs-real.sh` recusa subir com elas definidas e o `rfb-worker` não parte. Desde a 06F-2 tudo isso é feito em `http://127.0.0.1:8080/configuracoes/receita` ("Conexão com a Receita", só Administrador): trocar o ambiente (diálogo com de/para e a sigla digitada), editar os caminhos de cada ambiente (o host é fixo), autorizar ou revogar hosts de download já observados e ver o histórico de versões. O selo "Receita: QAS" ou "Receita: PRD" na barra superior mostra o ambiente ativo. O `rfb-worker` lê a configuração no banco a cada passo; se ela estiver ilegível, devolve cada consulta à fila com `RFB_CONFIG_INDISPONIVEL` **sem nenhuma requisição à Receita**.

O token vem de `https://api.receitafederal.gov.br/token` nos dois (confirmado pelo teste de conexão; não consta das páginas públicas). Desde a 06F-2 a credencial é **por ambiente** (QAS e PRD); a atualização copiou para QAS cada credencial ativa que já existia, então trocar de ambiente não exige recadastro. O lugar no cofre continua derivado só do `client_id` (escopo `producao`, nome do espaço da credencial): o mesmo `client_id` em QAS e PRD usa **um único segredo**, e gravar num ambiente substitui o do outro. As telas mostram o ambiente ativo; "dados reais" só aparece em Produção. As variáveis `CBS_RFB_ENVIRONMENT`, `CBS_RFB_BASE_URL`, `CBS_RFB_TOKEN_URL`, `CBS_RFB_API_HOSTS`, `CBS_RFB_AMBIENTE` e `CBS_RFB_DOWNLOAD_HOSTS` não existem mais e impedem a partida do worker se definidas.

**Risco aceito:** uso real antes da 06A (controle de acesso por empresa) e da 06B (homologação). Só nesta máquina, em loopback, com um único administrador.

## Limites que valem durante o teste

| Limite | Valor |
| --- | --- |
| Tokens por credencial | 2 por hora (o teste de conexão gasta 1; a consulta reusa o token vigente do worker) |
| Aberturas por credencial e fonte | 4 por dia, por credencial e API, reinício à meia-noite (00:00) segundo o guia comum 1.2; o fuso não é publicado e a aplicação usa America/Sao_Paulo. A geração de DARF fica fora dessa cota |
| Validade da confirmação | 15 minutos; vencida, nada é enviado (`CONFIRMACAO_EXPIRADA`) |
| Abertura incerta (timeout) | Nunca repetida automaticamente; confira antes de pedir de novo |
| Arquivo | Só baixado se o host estiver autorizado na configuração da Receita; prazo de 48 h depois da conclusão; até 20 MiB |

## 1. Preparar a pasta do cofre (uma vez)

Fora do repositório, em `~/.cbs-cofre` (0700). Cria a chave de desbloqueio automático (32 bytes, 0600) e o TLS local (a chave da CA é apagada logo depois de assinar):

```bash
sh scripts/preparar_cofre.sh
```

Guarde uma cópia de `~/.cbs-cofre` (inclusive `recuperacao/`, preenchida no passo 2) em local seguro. Quem tem essa pasta e o volume do cofre consegue ler as credenciais.

## 2. Backup do banco e subir o modo real

```bash
python3 harness/backup_restauracao.py backup --compose-project cbs-local   # banco e brutos; ver BACKUP-RESTAURACAO.md
scripts/cbs-real.sh up
scripts/cbs-real.sh status
```

`up` usa `compose.yaml` + `compose.cofre.yaml` + `compose.rfb-real.yaml`, aplica a migration 0013, inicializa o cofre (`cofre-init` grava a recovery key em `~/.cbs-cofre/recuperacao/` e revoga o token root) e sobe o `rfb-worker`, o único serviço com saída para a internet. Rodar `docker compose up` só com o `compose.yaml` recria a API sem cofre e sem modo real (volta à demonstração).

## 3. Cadastrar a credencial

Gere `client_id` e `client_secret` no serviço digital da Receita. Em `http://127.0.0.1:8080/configuracoes/chaves` (perfil Administrador): escolha a empresa e, no painel do ambiente (o ativo vem primeiro), cole os dois valores e selecione **Gravar credencial de QAS** (ou de PRD). A tela mostra só `••••` e os quatro últimos caracteres do client ID; os campos são limpos em seguida. Não cole os valores em chat, e-mail ou arquivo.

## 4. Testar a conexão (1 token)

Na mesma tela, no painel do ambiente ativo, **Testar conexão**, digite a raiz do CNPJ e confirme. O diálogo fixa o ambiente e a versão da configuração ao abrir; se outro administrador mudar a configuração antes do envio, a API recusa (409 `AMBIENTE_ALTERADO` ou `CONFIG_DESATUALIZADA`), nada é enviado e é preciso abrir o diálogo de novo. O resultado aparece em até 15 s (ou com **Atualizar**):

| Resultado | Significado |
| --- | --- |
| Conexão confirmada | Credencial, rede e formato do pedido de token confirmados |
| Falhou · HTTP 401 · erro invalid_client | Credencial incorreta ou método de autenticação diferente do assumido (Basic, sem scope) |
| Falhou · HTTP 400 | Formato do pedido diferente do assumido |
| `RFB_TOKEN_INDISPONIVEL` | Rede, host ou indisponibilidade da Receita |
| `RFB_TOKEN_COTA_ESGOTADA` | Os 2 tokens da hora já foram usados; aguarde a liberação |
| `RFB_CONFIG_INDISPONIVEL` | A configuração da Receita não foi lida ou está fora do padrão; nada foi enviado (confira "Conexão com a Receita") |
| Confirmação expirada | O worker não começou em 15 min (verifique `scripts/cbs-real.sh status`) |

O código, o status HTTP e o `error` do OAuth podem ser compartilhados para ajuste; nunca o corpo da resposta, que não é guardado.

## 5. Primeira consulta (débitos, créditos, pagamentos ou recolhimentos)

Em `http://127.0.0.1:8080/receita` (o endereço antigo `/receita-producao` redireciona): confira o selo do ambiente ("Produção Restrita (QAS)"), empresa, fonte, **Revisar e confirmar**, raiz digitada, **Abrir consulta**. O histórico mostra: aguardando worker → em processamento → concluída → **aguardando host**. Nessa etapa o worker pediu o link uma vez, guardou só o nome do host e não baixou nada.

## 6. Liberar o download (opcional, depende de você confirmar o host)

Confira se o host exibido pertence à Receita. Se sim, dentro de 48 h da conclusão, autorize-o em **Conexão com a Receita › Hosts de download** do ambiente (só um host já observado numa resposta daquele ambiente, por um Administrador; dois passos: **Autorizar** e **Confirmar autorização**). A mesma operação retoma na hora as consultas que esperavam por ele, sem reiniciar o worker. Revogar também é em dois passos. Não há variável de ambiente para isso.

O worker pede um link novo, baixa (até 20 MiB), guarda o bruto privado e grava o lote com o ambiente ativo (`homologacao` no QAS). A consulta passa a "Arquivo gravado", com a quantidade do arquivo (registros em Débitos e Créditos; linhas de composição de DARF em Pagamentos e Recolhimentos) e o link **Abrir em Relatórios**. Se o arquivo veio vazio, aparece "Arquivo sem registros", sem o link: a Receita não enviou eventos nesta consulta, o que não significa ausência de débitos, créditos, pagamentos ou recolhimentos.

## 6a. Ver os dados

Em `http://127.0.0.1:8080/relatorios`, o seletor **Ambiente** aparece quando há lotes reais: escolha **Produção Restrita (QAS)** (só Administrador). Matriz e PA vêm dos lotes gravados. Só o lado Receita é exibido; o SAP aparece como "não disponível" e a conciliação fica pendente (a conciliação QAS × SAP é de outra fatia). A procedência mostra "Receita Federal · Produção Restrita (QAS)". Os dados da demonstração aparecem como "Simulador" e nunca se misturam com o QAS. `/conciliacoes` e `/sincronizacoes` continuam só na demonstração, e a demonstração recusa simular a raiz de uma empresa cadastrada.

## 7. Desligar

```bash
scripts/cbs-real.sh down
```

Para o `rfb-worker` e o cofre e recria a API sem cofre. Nada é apagado; para apagar a credencial use **Revogar credencial** na tela (remove do cofre) antes de desligar.

## Eventos da integração (SPEC 06F-3)

Cada fato da integração vira um evento na tabela `RfbEvent` (append-only), gravado na mesma transação do fato: troca de configuração, credencial ativada/revogada, pedido e desfecho do teste de conexão, desfecho do token, consulta pedida, mudanças de estado relevantes (abertura, cota, conclusão, falhas), ingestão do lote e adiamento/falha do job. Leitura só para Administrador em `GET /api/v1/rfb/eventos` (filtros `ambiente`, `tipo`, `resultado`, `jobId`, `correlationId`, `empresaId`, cursor `antes` e `limite` até 50). O evento não guarda raiz, CNPJ, ticket, host, token nem URL; a demonstração não gera eventos. Os logs da API, do `rfb-worker` e da persistência são uma linha JSON por evento, só com chaves permitidas; o mesmo `correlationId` da tela aparece nos logs e nos eventos da consulta. Se a gravação de um evento falhar, o fato segue e o log da persistência mostra `rfb_event_failed`.

## Código HTTP e trilha de auditoria (SPEC 06G)

Cada evento passa a guardar o **código HTTP da última resposta** do passo (por exemplo 201 na abertura, 200 na situação, 500 numa abertura incerta, 401 no token recusado) e um **motivo** fechado quando não houve resposta ou ela não serviu (`TIMEOUT`, `TRANSPORTE`, `RESPOSTA_INVALIDA`, `HTTP_INESPERADO`, `SEM_TIQUETE`, `SITUACAO_DESCONHECIDA`, `TICKET_CONFLICT`, `REIVINDICADA`, `OBJETO_HTTP`). Nunca corpo, cabeçalho, URL, token, raiz, CNPJ ou tíquete. Em `/receita`, cada consulta tem **Ver trilha de auditoria**: os eventos daquela consulta em ordem cronológica (`GET /api/v1/rfb/consultas/{id}/auditoria?companyId=`, só Administrador). Eventos gravados antes desta atualização aparecem com "HTTP não registrado" (sem backfill). Como auditar: [Operação da integração com a Receita](OPERACAO-RECEITA.md#auditar-uma-consulta-spec-06g).

## Monitoramento (SPEC 06F-4)

Em "Conexão com a Receita", os painéis **Monitoramento** e **Linha do tempo** mostram tarefas por situação em QAS e PRD, cotas de abertura e de token, último sucesso e última falha e os eventos recentes, só para Administrador e sem atualização automática. Como ler, o que fazer por código, como atualizar o Docker com backup e como voltar atrás: [Operação da integração com a Receita](OPERACAO-RECEITA.md).

## Limite de falhas e orçamento de tokens

Cada consulta para na **4ª falha seguida** (`RFB_TENTATIVAS_ESGOTADAS`): "A consulta foi encerrada após 4 falhas seguidas. Nada mais será tentado automaticamente. Confira a auditoria antes de pedir de novo." Progresso (consulta aceita, situação respondida sem 429, conclusão) zera a contagem; espera por host não autorizado e espera do orçamento de tokens não contam. Se a liberação do orçamento de 2 tokens por hora cair depois dos 15 min da confirmação, a consulta é encerrada sem ser enviada (`RFB_TOKEN_COTA_ENCERRADA`) e a tela mostra "Peça novamente após DD/MM às HH:MM (horário de Brasília)."; antes disso ela aparece como "Aguardando nova tentativa" com o horário.

O token fica só na memória do `rfb-worker`. **Não recrie o `rfb-worker` quando só a web ou a API mudarem** (`docker compose … up -d --build web api`): recriá-lo descarta o token e o próximo passo gasta outro do orçamento de 2 por hora.

## Problemas comuns

- **Cofre selado ou indisponível:** `docker compose -f compose.yaml -f compose.cofre.yaml -f compose.rfb-real.yaml logs openbao`. Com a pasta `~/.cbs-cofre` intacta, o reinício desbloqueia sozinho.
- **`cofre-init` falhou com `COFRE_SEM_APPROLE`:** o cofre já foi inicializado, mas os volumes `cofre_api`/`cofre_worker` sumiram. O OpenBao 2.7 não permite gerar root sem autenticação por padrão: recrie o cofre (`docker volume rm cbs-local_openbao_data cbs-local_cofre_api cbs-local_cofre_worker` com o modo real desligado), rode `scripts/cbs-real.sh up` e cadastre a credencial de novo.
- **`INIT_SEM_RESPOSTA`:** a inicialização não respondeu a tempo; o cofre novo ainda não tem segredo. Recrie os mesmos três volumes e suba de novo.
- **Linux:** os arquivos de `~/.cbs-cofre` precisam ser legíveis pelo uid 100 (openbao) e o diretório `recuperacao/` gravável pelo uid 10001 (cofre-init).
