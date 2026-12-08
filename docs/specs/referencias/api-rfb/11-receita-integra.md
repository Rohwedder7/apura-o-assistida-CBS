# Receita Integra · autenticação de produção

**Revisão da fonte:** PDF v1.4 · 17/07/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 01B, 02A e 06A.

[Documento oficial](https://arquivos.receitafederal.gov.br/index.php/s/gn672Ad4CF8N6TK?dir=/Documentos/T%C3%A9cnicos/Receita%20Integra&openfile=true) · [Índice do pacote](00-indice.md)

## Manual técnico de produção

O guia comum aponta para Documentos → Técnicos → Receita Integra no repositório da Receita. A pasta contém o PDF “Receita Integra - Documentação Técnica - Prod - v1.4.pdf”, datado de 17/07/2026. O documento descreve autorização máquina a máquina, ambientes, envio de token, códigos HTTP e segurança.

## Configuração publicada

Gerar as credenciais no serviço digital da Receita, com a representação da empresa quando aplicável. O par client_id/client_secret obtém token pelo fluxo OAuth2 Client Credentials. A tabela de produção indica `POST https://api.receitafederal.gov.br/token` via HTTPS. O texto informa validade de uma hora e limite de dois tokens por hora. Enviar o token como Bearer nas chamadas autenticadas da API. A etapa de download direto do objeto segue o contrato específico do link assinado.

## Implementação proposta no backend

Manter segredos fora do código e do navegador. Cachear o token por ambiente e credencial, respeitando a expiração devolvida e coordenando renovação entre workers; iniciar uma renovação por vez. Separar o orçamento de dois tokens/hora do limite diário das quatro consultas. Tratar 400 como entrada inválida, 401 como problema de autenticação, 403 como autorização insuficiente, 404 como rota/recurso indisponível, 429 como limitação, e 500 como falha técnica. Evitar que tentativas concorrentes consumam a cota de tokens.

## Homologação do ambiente

Confirmar com a credencial autorizada o formato da requisição de token e os escopos concedidos ao recurso. Parametrizar as URLs por ambiente; a tabela do PDF apresenta o servidor de produção. Um teste com simulador deve documentar sua origem e seus limites.

## Aceite para o Build

- Dois jobs no mesmo instante reutilizam um token válido. Ao expirar o token, um único worker o renova e os restantes reutilizam o cache.
- Um 403 do recurso deixa registro da matriz, da operação e do motivo em metadados saneados, sem regenerar credencial automaticamente.
- Revisar logs e traces do fluxo: não devem conter client_secret, access_token ou a query da URL assinada.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md)
