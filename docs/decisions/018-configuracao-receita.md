# ADR 018 · Ambiente e endereços da Receita no banco, eventos e monitoramento (SPEC 06F)

Status: aprovada pelo usuário em 2026-12-15 (plano em fatias da [SPEC 06F](../specs/SPEC-06F-ambiente-e-endpoints.md)). Revisa o D1, D2, D3 e D8 do [ADR 017](017-ambiente-producao-restrita.md) e o D7 do [ADR 016](016-cofre-credenciais-consulta-real.md).

## Contexto

O ambiente (QAS ou PRD) e os caminhos da API vinham de variáveis de implantação. O usuário pediu escolher o ambiente e configurar os endereços dentro do sistema, com banco e configuração próprios, e acompanhar a operação.

## Decisões

- **D1 · Configuração no banco, em versões imutáveis.** `RfbConfigVersion` é append-only (gatilho recusa UPDATE, DELETE e TRUNCATE); cada versão é um snapshot completo. A API de regras (FastAPI) valida e o serviço TypeScript persiste; o worker lê a versão vigente a cada passo, sem cache com TTL.
- **D2 · O banco guarda só caminhos.** O host `api.receitafederal.gov.br` é constante no código. Validação em quatro camadas: API, persistência, CHECK da migration e worker (zero requisições se a URL montada for inválida).
- **D3 · Hosts de download só se já observados** numa resposta do ambiente e autorizados por um ADMIN. Sem curinga, IP, porta ou sufixos internos.
- **D4 · Jobs fixam a versão.** `Job.configVersion` e `SyncRequest.configVersion` (nulo = 1) travam os caminhos da versão em que o job nasceu; a lista de hosts é sempre a vigente.
- **D5 · Credencial por ambiente, cota por credencial.** `RfbCredential` aceita `homologacao` e `producao`; o orçamento de 2 tokens/h conta por `credentialRef` somando os ambientes. Confirmar contra a fonte oficial antes de fixar.
- **D6 · Eventos estruturados.** Log JSON padronizado com redaction mais a tabela append-only `RfbEvent` (sem payload, token, CNPJ completo nem URL assinada), gravada pelo serviço TypeScript. OpenTelemetry e Prometheus ficam fora: excesso para o uso local.
- **D7 · RBAC.** Mantém ADMIN e OPERADOR; a capacidade `rfbConfig.manage` é só do ADMIN. `actorUserId` das versões e dos eventos é a trilha de auditoria desta fase.
- **D8 · Validação sem nova dependência de E2E.** Smokes em Docker, `node --test` e chrome-devtools em 390, 768 e 1440 px com dados sintéticos.

## Riscos aceitos

- Sem SSO no modo local: a trilha identifica o usuário da sessão local, não uma identidade corporativa.
- O host de download da Produção Restrita segue pendente de confirmação do usuário; o fluxo "observado, depois autorizado" cobre o caso.
- Cota por credencial pode ser mais conservadora que a regra real da Receita; ajustar depois de confirmar na fonte oficial.
