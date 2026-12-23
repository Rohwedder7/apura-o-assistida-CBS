# Backup e restauração

Procedimento da [SPEC 06H · F6](specs/SPEC-06H-desempenho.md), para o ambiente local (`cbs-local`). O backup contém dado fiscal: guarde-o só em pasta privada, fora do repositório, e leve uma cópia para outro disco.

## O que precisa ser guardado

| Item | Onde fica | No `pg_dump`? | No `backup_restauracao.py`? | Se perder |
| --- | --- | --- | --- | --- |
| Banco (lotes, histórico, conciliações, usuários, auditoria, configuração da Receita) | volume `postgres_data` | Sim | Sim | Perda total |
| Brutos da Receita, consultas reais | volume `rfb_raw_data` | **Não** (só a referência e o sha256) | Sim | Relatórios continuam; backfill e reprocessamento falham com `BRUTO_AUSENTE`, e a evidência original se perde |
| Brutos do simulador | volume `raw_data` | **Não** | Sim | O mesmo, só na demonstração |
| Arquivos enviados do SAP | volume `sap_raw_data` | **Não** | Sim | O arquivo original se perde |
| Credencial da Receita (`client_secret`) | cofre OpenBao, volume `openbao_data` | **Não** (só a referência e os 4 últimos caracteres do client ID) | **Não** | Recriar o cofre e cadastrar a credencial de novo |
| Acesso dos serviços ao cofre | volumes `cofre_api` e `cofre_worker` | **Não** | **Não** | Recriar o cofre (`COFRE_SEM_APPROLE`) |
| Chave de desbloqueio, TLS e código de recuperação do cofre | pasta `~/.cbs-cofre` | **Não** | **Não** | O volume do cofre fica ilegível |
| Senha do banco e tokens entre serviços (`CBS_DB_PASSWORD`, `CBS_PERSISTENCE_TOKEN`, `CBS_SECRET_KEY`) | arquivo de ambiente da raiz ou variáveis, se definidos | **Não** | **Não** | Banco novo aceita senha nova. Nenhuma rota atual cifra com `CBS_SECRET_KEY`, mas guarde-a |
| Código em uso | Git | **Não** | **Não** | O dump só serve com o código da mesma migration ou mais novo |

O cofre e as chaves ficam fora do script de propósito: quem tem a pasta do cofre e o volume lê a credencial. O caminho simples, se o cofre se perder, é recriá-lo e recadastrar a credencial ([Conexão com a Receita](CONEXAO-RFB.md)). Copiar e restaurar o volume do cofre **não foi testado**.

## Fazer o backup

```bash
python3 harness/backup_restauracao.py backup --compose-project cbs-local
```

Só lê a origem, com o sistema no ar. Cria `~/.cbs-backups/cbs-local-AAAAMMDD-HHMMSS/` (0700) com `banco.dump`, um tar por volume de brutos e `manifesto.json` (sha256 dos arquivos, contagem e resumo do conteúdo por tabela, sem valores). A pasta só aparece com esse nome se tudo terminou. Um `AVISO` na saída indica bruto que já faltava ou estava alterado na origem.

## Testar a restauração

```bash
python3 harness/backup_restauracao.py testar --backup ~/.cbs-backups/cbs-local-AAAAMMDD-HHMMSS
# dump avulso (sem brutos): só contagens por tabela, com comparação opcional
python3 harness/backup_restauracao.py testar --dump ARQUIVO.dump --comparar-com cbs-local
```

Restaura num projeto descartável `cbs-restauracao-*`, confere banco, brutos e prontidão e remove tudo no fim. O `cbs-local` nunca é destino, os workers não sobem e nada é publicado no host. Faça depois de cada backup que você pretende guardar e antes de atualização com migration.

## Restaurar de verdade

**Substitui todos os dados atuais pelos do backup.** Teste o backup antes (acima) e, se o banco atual ainda abre, faça um backup dele. Use o código da época do backup ou mais novo; migrations pendentes são aplicadas ao subir. Com o modo real, a pasta `~/.cbs-cofre` precisa existir (`sh scripts/preparar_cofre.sh` cria uma nova, vazia).

```bash
B=~/.cbs-backups/cbs-local-AAAAMMDD-HHMMSS
export CBS_COFRE_DIR="${CBS_COFRE_DIR:-$HOME/.cbs-cofre}"
# sem modo real: só -f compose.yaml, e sem rfb-worker na linha do stop
dc() { docker compose -f compose.yaml -f compose.cofre.yaml -f compose.rfb-real.yaml "$@"; }

dc create --build                      # só em máquina nova: cria contêineres e volumes, sem ligar
dc stop web api persistence worker sap-worker rfb-worker
dc up -d --wait db
dc exec -T db dropdb -U cbs --if-exists cbs
dc exec -T db createdb -U cbs -O cbs cbs
dc exec -T db pg_restore -U cbs -d cbs --no-owner --exit-on-error --single-transaction < "$B/banco.dump"
for T in "$B"/*raw_data.tar; do        # brutos: regrava os do backup e não apaga os que já existem
  docker run --rm -i --network none -v "cbs-local_$(basename "$T" .tar):/dados" postgres:17-bookworm \
    tar -C /dados --numeric-owner -xpf - < "$T"
done
sh scripts/cbs-real.sh up              # sem modo real: docker compose up -d --build
sh scripts/cbs-real.sh status
```

Depois de restaurar com o modo real:

- **Cotas voltam no tempo.** Aberturas e tokens gastos na Receita depois do backup não constam do banco restaurado; o sistema pode achar que há cota e a Receita recusar. Espere a próxima janela antes de consultar.
- **Consultas em andamento no backup voltam à fila.** Confira em `/receita` antes de pedir de novo.
- **Credencial.** Se o cofre é outro, o banco mostra a credencial cadastrada, mas o segredo não existe: grave de novo e teste a conexão.
- **Sessões.** As sessões abertas na época do backup voltam junto, se ainda não venceram.
