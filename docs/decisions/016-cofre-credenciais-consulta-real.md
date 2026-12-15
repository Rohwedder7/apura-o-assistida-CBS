# ADR 016 · Cofre de credenciais da Receita e primeira consulta real (SPEC 06D)

Status: proposta da fatia 06D, aguarda revisão. Revisa o D2 do [ADR 013](013-contrato-oficial-rfb.md).

## Contexto

O usuário pediu para cadastrar `client_id` e `client_secret` da Receita com segurança, totalmente cifrados e de preferência num cofre, e fazer a API funcionar para os primeiros testes. Decidiu o alcance "conexão e consulta" em **produção** (único ambiente documentado em [api-rfb](../specs/referencias/api-rfb/00-indice.md)), sempre disparado por ele na tela; download e gravação ficam prontos, condicionados à confirmação do host de armazenamento. Até aqui a credencial real só existia em arquivos montados num contêiner de teste (`rfb-check`), e a tela de chaves guardava um segredo sem `client_id` que nada consumia.

## Decisões

- **D1 · OpenBao KV v2, não Transit.** O segredo fica no cofre; o PostgreSQL guarda só a referência (`credentialRef`), os quatro últimos caracteres do `client_id` e o estado. Transit cifraria dados que iriam ao banco; aqui não há motivo para o segredo ir ao banco.
- **D2 · Separação por política (revisa ADR 013 D2).** A API cria, substitui e destrói o par, mas não lê. O `rfb-worker` só lê. A persistência não conhece o cofre. Cada serviço tem AppRole própria em volume próprio (0400, uid 10001); tokens de 15 min, no máximo 1 h. Os arquivos `CBS_RFB_CLIENT_ID_FILE`/`CBS_RFB_CLIENT_SECRET_FILE` e `CBS_RFB_CREDENTIAL_REF` saem do modo real.
- **D3 · Referência derivada do `client_id`.** `rfb-` + 32 hex de `sha256("producao|" + clientId)`. A cota de abertura e o orçamento de tokens são da credencial na Receita; empresas com o mesmo `client_id` compartilham ambos. A referência não revela o `client_id`.
- **D4 · Gravação em três passos.** Reservar (GRAVANDO), escrever no cofre, ativar (revoga a anterior na mesma transação; índice único parcial garante uma ATIVA por empresa e ambiente). Falha no cofre descarta a reserva. Destroy no cofre só quando nenhuma linha ATIVA ou GRAVANDO usa a referência.
- **D5 · Desbloqueio automático local.** Seal `static` com chave de 32 bytes em pasta do operador fora do repositório (0600/0700), montada só no `openbao`. É proteção contra cópia do volume, não contra quem tem a máquina: aceito para uso local de um operador. TLS com CA local (chave da CA descartada após assinar). O `generate-root` sem autenticação continua desligado (padrão do OpenBao 2.7); sem as AppRoles, a recuperação é recriar o cofre e recadastrar a credencial.
- **D6 · Disparo humano e guardas em camadas.** O compose padrão não sobe nada disso. Modo real exige três sobreposições, `CBS_RFB_REAL_UI=true` na API e `CBS_RFB_MODE=real` + `CBS_RFB_REAL_ENABLED=true` no worker; cada ação real pede ADMIN, raiz digitada, diálogo e `Idempotency-Key`; a confirmação vence em 15 min pelo relógio do banco. Em produção o código só aceita `api.receitafederal.gov.br`.
- **D7 · Host de download por configuração.** O host do armazenamento não é documentado. O worker registra só o hostname do link e não baixa enquanto ele não estiver em `CBS_RFB_DOWNLOAD_HOSTS`; não há aprovação pela tela.
- **D8 · Teste de conexão como job.** `RFB_TOKEN_TEST` com `maxAttempts=1`; o desfecho (código, status HTTP e `error` OAuth) vai no `result` do job, nunca o corpo da resposta.

## Riscos aceitos

- **Uso real antes da 06A e da 06B.** Sem controle de acesso por empresa nem homologação: somente máquina local, loopback, um operador ADMIN, por decisão do usuário.
- O formato da requisição de token (Basic, sem scope) segue não homologado; o teste de conexão existe para confirmá-lo.
- Corrida improvável entre revogar uma referência e gravar a mesma referência por outra empresa (um operador).

## Consequências

- `CompanyApiKey` continua no banco (listar e revogar), mas não aceita cadastro novo.
- O defeito de erro terminal de token que deixava a solicitação SOLICITADA ocupando cota foi corrigido com `LOCAL_REJECTED`.
- Pendências: 06A, 06B, host de armazenamento, fuso e reinício da cota oficial, rotação de chaves.
