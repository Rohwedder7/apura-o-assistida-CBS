# Testar a conexão com a Receita

Este teste pede **um token** à Receita Integra e o descarta. Não abre solicitação nem consulta dado fiscal. Ele confirma a credencial, a rede e o formato da requisição de token, que a [documentação publicada](specs/referencias/api-rfb/11-receita-integra.md) não detalha. A tabela publicada descreve apenas o servidor de **produção**: execute somente com autorização da empresa.

Cada execução com `--executar` consome 1 dos 2 tokens por hora da credencial.

## 1. Guardar a credencial fora do projeto

Gere `client_id` e `client_secret` no serviço digital da Receita. No terminal, fora de qualquer chat ou repositório:

```bash
mkdir -p ~/.cbs-rfb && chmod 700 ~/.cbs-rfb
read -r "v?client_id: " && printf '%s' "$v" > ~/.cbs-rfb/client_id
read -rs "v?client_secret: " && printf '%s' "$v" > ~/.cbs-rfb/client_secret; unset v; echo
```

## 2. Conferir a configuração (sem rede)

```bash
CBS_RFB_CRED_DIR=~/.cbs-rfb docker compose -f compose.yaml -f compose.rfb-real.yaml --profile rfb-real run --rm --build rfb-check
```

## 3. Pedir o token

```bash
CBS_RFB_CRED_DIR=~/.cbs-rfb docker compose -f compose.yaml -f compose.rfb-real.yaml --profile rfb-real run --rm rfb-check --executar
```

| Resultado | Significado |
| --- | --- |
| `Token obtido` | Credencial, rede e formato confirmados |
| `RFB_TOKEN_RECUSADO · HTTP 401 · error=invalid_client` | Credencial incorreta ou método de autenticação diferente do assumido |
| `RFB_TOKEN_RECUSADO · HTTP 400` | Formato da requisição diferente do assumido |
| `RFB_TOKEN_INDISPONIVEL` | Rede, host ou indisponibilidade |
| `RFB_TOKEN_COTA_ESGOTADA` | Aguarde uma hora |

A saída não contém credencial nem token e pode ser compartilhada para ajuste.

## O que este teste não faz

O worker continua no simulador e sem saída de rede. Abrir consultas reais depende ainda do controle de acesso ([SPEC 06A](specs/SPEC-06A-acessos.md)), do host de armazenamento dos arquivos e da homologação ([SPEC 06B](specs/SPEC-06B-homologacao.md)).
