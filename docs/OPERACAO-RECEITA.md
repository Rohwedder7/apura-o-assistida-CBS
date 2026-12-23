# Operação da integração com a Receita (SPEC 06F-4 e 06G)

[Consulta real à Receita](CONEXAO-RFB.md) · [SPEC 06F](specs/SPEC-06F-ambiente-e-endpoints.md) · [ADR 018](decisions/018-configuracao-receita.md)

Guia curto para o Administrador acompanhar a integração depois que ela está no ar. Tudo aqui é leitura: o painel não envia nada à Receita, não reserva cota nem gera evento.

## Onde ver

`http://127.0.0.1:8080/configuracoes/receita` ("Conexão com a Receita", só Administrador), logo abaixo do painel **Ambiente ativo**:

- **Monitoramento** (`GET /api/v1/rfb/monitoramento`). Retrato dos dois ambientes reais (QAS e PRD; a demonstração nunca entra). A tela não se atualiza sozinha: use **Atualizar**. "Lido em" diz o instante do retrato. Se a leitura falhar depois de já ter dado certo, os números anteriores continuam com o aviso "Leitura de …, não atualizada" e o protocolo para suporte.
- **Linha do tempo** (`GET /api/v1/rfb/eventos`, 20 por página). Eventos do mais recente para o mais antigo, com ambiente, tipo, resultado (ícone e palavra), código e protocolo. **Atualizar** volta à primeira página.

## Como ler o Monitoramento

| Item | O que significa |
| --- | --- |
| Versão ativa da configuração | Versão vigente de `RfbConfigVersion` e o ambiente ativo. "Não foi possível ler a configuração vigente" = a configuração está ilegível; o worker não envia nada à Receita (`RFB_CONFIG_INDISPONIVEL`). Se o servidor já está numa versão mais nova que a da tela (outro administrador alterou), aparece "A configuração mudou" com **Recarregar configuração**. |
| Na fila / Em execução | Testes de conexão e consultas (`RFB_TOKEN_TEST`, `SYNC_FEED`) esperando o worker ou em andamento agora. |
| Concluídos / Falhas nas últimas 24 h | Tarefas terminadas nas últimas 24 h. **"Concluído" é tarefa terminada, não apuração correta**: a conferência dos valores continua em Relatórios e Conciliações. Um teste de conexão em que a Receita recusou a credencial (ou em que ela não estava disponível) também termina como tarefa concluída e conta em "Concluídos"; o desfecho está no código do teste ("Teste de conexão concluído" na linha do tempo). "Falhas" são tarefas encerradas sem desfecho, como a configuração ilegível num teste de conexão. |
| Aberturas de consulta | "N hoje · limite de L por credencial e fonte · M bloqueadas · libera em …". Uma cota fica bloqueada quando a credencial já usou o limite do dia naquela fonte (fuso America/Sao_Paulo) ou quando a Receita suspendeu as aberturas. |
| Tokens da Receita | Pedidos de token na última hora e credenciais que atingiram o limite de 2 por hora, **somando QAS e PRD** (a mesma credencial serve aos dois). |
| Último sucesso / Última falha | O evento mais recente de cada ambiente entre pedido de token, teste concluído, consulta importada (sucesso) e também andamento da consulta e tarefa encerrada com falha (falha). Troca de configuração e de credencial não contam. |

O protocolo (`correlationId`) é o mesmo dos logs da API, do `rfb-worker` e da persistência. Ele pode ser compartilhado com o suporte; o painel nunca mostra raiz, CNPJ, referência da credencial, tíquete nem host. **A tela não busca por protocolo**: para achar um evento, percorra a linha do tempo ou procure o protocolo nos logs (`docker compose logs rfb-worker | grep <protocolo>`). A filtragem por `correlationId` existe só na rota interna da persistência, não no painel nem em `/api/v1/rfb/eventos`.

## Auditar uma consulta (SPEC 06G)

Em `/receita` ("Receita Federal", só Administrador), escolha a empresa e use **Ver trilha de auditoria** na consulta. A trilha abre logo abaixo do item (o botão vira **Ocultar trilha**) e lista, do mais antigo para o mais recente, cada evento daquela consulta: data e hora, tipo, resultado (ícone e palavra), código HTTP ("HTTP 500" ou "HTTP não registrado"), motivo, duração, código, origem e protocolo. No topo: tentativas do worker, ambiente, protocolo da consulta e "Lido em". A trilha não se atualiza sozinha (a lista de consultas relê a cada 15 s, a trilha não): use **Atualizar trilha**.

- A trilha vale para a consulta mesmo depois de trocar o ambiente ativo (uma consulta de QAS continua auditável com PRD ativo). Outra empresa, teste de conexão, importação SAP ou demonstração = "Consulta não encontrada".
- **Leitura do HTTP**: 201 na abertura aceita; 400/401/403 na abertura recusada; 429 limite da Receita; 500 ou outro código inesperado na abertura = **abertura incerta** (não repita sem conferir); 200 na situação e no download do arquivo. Sem HTTP com motivo `TIMEOUT`/`TRANSPORTE` = a Receita não respondeu a tempo ou a conexão caiu. `OBJETO_HTTP` = o armazenamento do arquivo respondeu com o código mostrado. `REIVINDICADA` = o worker retomou uma abertura sem desfecho gravado (nenhum novo envio).
- **Pedido de token** aparece na trilha do job que o pediu. Token reaproveitado do cache não gera evento. Desfechos antigos (sem job) só aparecem quando exatamente uma consulta tem aquele protocolo no ambiente, com a marca "Associado pelo protocolo".
- **Sem inundar**: a consulta da situação só vira evento quando a situação, o HTTP ou o motivo mudam; adiamentos e novas tentativas de download, quando o código, o HTTP ou o motivo mudam. A trilha mostra até 200 eventos (aviso quando há mais).
- **Evento pode faltar** (ADR 018): a trilha é observabilidade, não livro-razão. O estado da consulta na lista é a fonte; se um evento falhar ao gravar, o log da persistência mostra `rfb_event_failed`.
- Pela API (Administrador): `GET /api/v1/rfb/consultas/{jobId}/auditoria?companyId={empresa}`; na linha do tempo do Monitoramento e em `GET /api/v1/rfb/eventos`, cada evento também traz `httpStatus` e `motivo`.

## O que fazer por código

Só códigos que o sistema já emite. Na linha do tempo e no Monitoramento aparece o **código do erro** (`errorCode`); quando não há código de erro, aparece o desfecho. Nada aqui pede reenviar à Receita sem conferir antes.

**Teste de conexão × consultas.** O teste de conexão tem uma única tentativa (`maxAttempts` 1): se falhar, não volta à fila e precisa ser pedido de novo pela tela. Só as consultas (`SYNC_FEED`) voltam à fila sozinhas nos casos retentáveis, e param na **4ª falha seguida** (progresso zera a contagem; espera de host e do orçamento de tokens não contam).

| Código ou situação | Ação |
| --- | --- |
| `RFB_CONFIG_INDISPONIVEL` | Abra "Conexão com a Receita" e confira se a configuração carrega. Nada foi enviado à Receita. Consulta: volta à fila sozinha. Teste de conexão: falha (tarefa em "Falhas") e precisa ser pedido de novo depois que a configuração carregar. |
| `RFB_TOKEN_COTA_ESGOTADA` · tokens "no limite" | "O limite de tokens da Receita nesta hora foi atingido. Aguarde a liberação." Aguarde o horário de "libera em"; a consulta aparece como "Aguardando nova tentativa" com a hora. Não refaça o teste de conexão antes disso: falha também conta. |
| `RFB_TOKEN_COTA_ENCERRADA` | "O limite de 2 tokens por hora da Receita foi atingido e a consulta foi encerrada sem ser enviada. Peça novamente após DD/MM às HH:MM (horário de Brasília)." Nada foi enviado nem gastou cota de abertura; peça de novo depois do horário. |
| `RFB_TENTATIVAS_ESGOTADAS` | "A consulta foi encerrada após 4 falhas seguidas. Nada mais será tentado automaticamente. Confira a auditoria antes de pedir de novo." Abra "Ver trilha de auditoria": o `JOB_FALHOU` traz a causa (código e HTTP). Corrija a causa antes de pedir outra. |
| `RFB_TOKEN_INDISPONIVEL` | Rede, host ou indisponibilidade da Receita. Tente mais tarde; confira `sh scripts/cbs-real.sh status`. |
| `RFB_TOKEN_RECUSADO` (no teste, com HTTP 401 `invalid_client`) | A Receita recusou a credencial: grave de novo em `/configuracoes/chaves` e teste uma vez. Não repita o teste em seguida: cada pedido gasta a cota de 2 tokens por hora. |
| `RFB_CREDENCIAL_INDISPONIVEL` | A credencial do ambiente da tarefa foi revogada, não existe ou não está no cofre. Nenhum pedido saiu para a Receita. Grave a credencial daquele ambiente em `/configuracoes/chaves` e peça de novo. |
| `RATE_LIMITED` · `RFB_429` (resultado "Pendente") | A Receita pediu para esperar (HTTP 429). A consulta volta à fila sozinha depois do tempo indicado; não peça outra. |
| `COTA_ESGOTADA` · aberturas bloqueadas | Limite do dia daquela credencial e fonte, ou suspensão pela Receita. Aguarde "libera em". |
| `ABERTURA_INCERTA` | A Receita pode ter aceitado o pedido. Nunca é repetida automaticamente; confira em `/receita` antes de pedir de novo (cada abertura gasta cota). |
| `CONFIRMACAO_EXPIRADA` | O worker não começou em 15 min. Confira `sh scripts/cbs-real.sh status` e peça de novo. |
| `RFB_HOST_DOWNLOAD_NAO_CONFIRMADO` · "aguardando host" | Confira se o host pertence à Receita e autorize em **Hosts de download** dentro de 48 h da conclusão. |
| Arquivo recusado no download (`RFB_SITUACAO_INCONSISTENTE`, `DESTINO_INVALIDO` ou outro código de validação) | O desfecho interno é `DOWNLOAD_REJECTED`, mas o painel mostra o código do erro. O arquivo veio fora do formato aceito e não foi importado. Guarde o protocolo e abra um chamado; não reenvie. |
| `JOB_ABANDONED` | A tarefa excedeu as tentativas. Procure o protocolo no log do `rfb-worker` e percorra a linha do tempo até o evento. |
| Falha na leitura do painel (503) | A persistência não respondeu. Confira `sh scripts/cbs-real.sh status`; os números não são inventados enquanto isso. |

## Histórico tipado: backfill e reprocessamento (SPEC 02H)

Só ADMIN, pela API na mesma origem ([ADR 019](decisions/019-historico-tipado-rfb.md)). Nenhum dos dois chama a Receita: o worker do ambiente relê o bruto guardado no volume privado. Em homologação e produção o `rfb-worker` precisa estar no ar; sem ele, o job fica na fila.

- **Pendências e paridade.** `GET /api/v1/historico-rfb/status?environment=…&baseCnpj=…` mostra lotes oficiais sem histórico, conclusões por escrita (`INGESTAO`, `BACKFILL`, `REPROCESSAMENTO`), jobs, drift por etapa e código e a paridade EAV × tipado (só contagens e IDs). Paridade com divergência é defeito: guarde os IDs e abra um chamado.
- **Backfill.** `POST /api/v1/historico-rfb/backfill` com `{environment, baseCnpj}` cria um job por lote sem histórico (até 200 por chamada; `restantes` indica se há mais). Repetir é seguro: devolve os mesmos jobs. Drift `BRUTO_AUSENTE` ou `HASH_DIVERGENTE` = o bruto sumiu ou mudou no volume; restaure o volume e peça de novo (uma nova rodada cria outro job). `SCHEMA_DESCONHECIDO` = versão de schema do lote sem cópia vendorizada.
- **Reprocessar uma consulta recusada por schema.** `POST /api/v1/historico-rfb/reprocessamentos` com `{environment, baseCnpj, jobId}` (o `jobId` da consulta em `/receita`). Só vale para `ARQUIVO_SCHEMA_INCOMPATIVEL` com o bruto guardado, job terminado e sem lote (senão 409 `NAO_ELEGIVEL`). Repetir no mesmo schema devolve o mesmo job; o arquivo que continuar incompatível fica registrado como drift `REPROCESSAMENTO`. A consulta original continua com o código da recusa, e a listagem passa a mostrá-la como ingerida.
- **Escrita dupla.** `CBS_RFB_HISTORICO_TIPADO=off` nos workers desliga o histórico na ingestão (o lote fica pendente de backfill); padrão ligado.
- **Rollback.** `rollback-0020.sql` (jobs do histórico) roda antes do `rollback-0019.sql` e aborta se existir job `RFB_BACKFILL`/`RFB_REPROCESS`; o `rollback-0019.sql` aborta se houver qualquer linha de histórico.

## Atualizar a stack Docker

`sh scripts/cbs-real.sh up` reconstrói as imagens e o serviço `migrate` aplica **todas** as migrations pendentes (`prisma migrate deploy`), não só as da última fatia. Antes de qualquer atualização, faça o backup do banco e registre o código em uso. As fatias da 06F ainda não têm commit próprio (o trabalho está como diff sem commit sobre o último commit), então guarde também o diff:

```bash
mkdir -p ~/.cbs-backups && chmod 700 ~/.cbs-backups
D=$(date +%Y%m%d-%H%M)
docker compose exec -T db pg_dump -U cbs -d cbs -Fc > ~/.cbs-backups/cbs-$D.dump && chmod 600 ~/.cbs-backups/cbs-$D.dump
git rev-parse HEAD > ~/.cbs-backups/codigo-$D.commit
git diff --binary HEAD > ~/.cbs-backups/codigo-$D.patch && chmod 600 ~/.cbs-backups/codigo-$D.patch
# o diff não leva arquivos novos (não rastreados): guarde-os à parte
git ls-files -o --exclude-standard -z | tar --null -T - -czf ~/.cbs-backups/codigo-$D-novos.tgz && chmod 600 ~/.cbs-backups/codigo-$D-novos.tgz
sh scripts/cbs-real.sh up       # reconstrói e aplica todas as migrations pendentes
sh scripts/cbs-real.sh status   # prontidão em /api/ready
```

Sem o modo real, use `docker compose up -d --build` só com o `compose.yaml`. Não use `down -v` na stack do dia a dia: apaga os volumes (banco e cofre).

**Token só em memória.** Quando a mudança for só da web ou da API, recrie apenas esses serviços (`dc up -d --build --no-deps web api`, com `dc` como no Rollback) e **não recrie o `rfb-worker`**: ele guarda o token da Receita só em memória, e reiniciá-lo obriga a pedir outro, gastando o orçamento de 2 tokens por hora (a 3ª renovação na hora vira `RFB_TOKEN_COTA_ESGOTADA`).

## Rollback

1. **Sem migration nova desde o backup** (como na 06F-4 e na 06F-5): volte o código ao estado registrado (o commit de `codigo-$D.commit`, com o `codigo-$D.patch` aplicado e os arquivos de `codigo-$D-novos.tgz`) e rode `sh scripts/cbs-real.sh up` de novo. O banco não muda.
2. **Com migration nova** (por exemplo, a 06F-1 a 06F-3): não rode `pg_restore --clean` sobre o banco já migrado; ele tenta apagar só os objetos do backup e falha nos objetos e dependências que o schema novo criou. Restaure num banco recriado, com a stack parada, e suba o código anterior:

```bash
export CBS_COFRE_DIR="${CBS_COFRE_DIR:-$HOME/.cbs-cofre}"
# função, e não variável: o zsh (padrão do macOS) não separa as palavras de $F. Sem modo real: só -f compose.yaml, sem rfb-worker
dc() { docker compose -f compose.yaml -f compose.cofre.yaml -f compose.rfb-real.yaml "$@"; }
dc stop web api persistence worker sap-worker rfb-worker   # o db (e o cofre) continuam no ar
docker compose exec -T db dropdb -U cbs cbs
docker compose exec -T db createdb -U cbs -O cbs cbs
docker compose exec -T db pg_restore -U cbs -d cbs --no-owner --exit-on-error < ~/.cbs-backups/cbs-$D.dump
# volte o código ao estado registrado no backup (commit + patch + novos) e só então:
sh scripts/cbs-real.sh up
sh scripts/cbs-real.sh status
```

Isso substitui todos os dados atuais pelos do backup: confirme antes. Subir o código novo sobre o banco restaurado reaplicaria as migrations. Os volumes do cofre e dos arquivos brutos não fazem parte do dump e não são tocados; para guardar também os brutos e testar a restauração, veja [Backup e restauração](BACKUP-RESTAURACAO.md).
