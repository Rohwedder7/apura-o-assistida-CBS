# SPEC 06A · Segregar matrizes, perfis e credenciais

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Controle corporativo de identidade, autorização de objetos e operações administrativas.

**Entrada.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Rastreabilidade.** RF-14, RF-16. Cenários associados: AT-15, AT-17. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence, compose.yaml.

## Implementação

1. Integrar o IdP aprovado e mapear perfis e matrizes. Validar autorização em detalhe, consulta, job, download e exportação.
2. Usar credencial do governo somente no backend e gerir renovação/revogação. Serviço Prisma e banco operam em rede privada.
3. Auditar decisões e reduzir exposição de identificadores, URL assinada e token em logs.

## Contrato desta entrega

Aplicar autorização no FastAPI a cada ação e restringir as consultas na fronteira de persistência pelo escopo autorizado. O navegador não escolhe nem recebe credenciais Receita. Separar privilégios técnicos de operação fiscal.

## Contrato da Receita (api-rfb)

Perfis e permissões de usuário são regra nossa. Da Receita, vale o que segue ([Receita Integra](referencias/api-rfb/11-receita-integra.md), [fluxo](referencias/api-rfb/01-fluxo-assincrono.md), [FAQ](referencias/api-rfb/10-faq.md)):

- A credencial é o par `client_id` e `client_secret`, gerado no serviço digital da Receita **com a representação da empresa quando aplicável**. O backend autentica a matriz por OAuth2 client credentials. Segredos ficam fora do código e do navegador.
- Token por ambiente e credencial, com uma renovação por vez, validade de 1 hora e limite de 2 por hora.
- Um 403 registra matriz, operação e motivo em metadados saneados, **sem gerar nova credencial automaticamente**.
- A cota de aberturas é **por credencial** e feed: matrizes que compartilhem uma credencial compartilham a cota, e outros sistemas que a usem também a consomem.
- Logs e rastros sem `client_secret`, `access_token` ou query da URL assinada.

O pacote não diz se uma credencial de representante atende várias matrizes; confirmar na [06B](SPEC-06B-homologacao.md).

**Situação atual:** há uma única credencial lógica para todas as raízes (`CBS_RFB_CREDENTIAL_REF`). A tela de chaves guarda um segredo sem `client_id` e o worker não o consome.

## Critérios de aceite

- [ ] Testar usuário A com ID válido de B em cada rota protegida. Auditor autorizado consulta e exporta e recebe recusa ao tentar alterar caso.
- [ ] Revogar acesso e comprovar o efeito conforme a política de sessão aprovada.
- [ ] Cada matriz tem vínculo explícito com a credencial usada, cadastrada como par `client_id` e `client_secret`, sem retorno do segredo à interface.
- [ ] Um 403 da Receita deixa matriz, operação e motivo auditáveis e não dispara nova credencial.
- [ ] A cota é contada por credencial e feed, inclusive entre matrizes que compartilham a credencial.

## Passagem para a próxima etapa

Matriz de permissões validada e ambiente candidato à homologação com dados reais.

**Próximas entregas que usam este resultado.** [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md).

**Consultar ao implementar.** [Matriz de testes e gates](referencias/aceite-e-operacao.md)
