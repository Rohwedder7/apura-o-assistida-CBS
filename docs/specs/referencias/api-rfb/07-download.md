# Obtenção do link e download do arquivo

**Revisão da fonte:** 1.0 · 13/10/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 02B.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/download.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

Primeiro fazer `GET https://api.receitafederal.gov.br/apuracao-cbs/v2/download/{tiqueteSolicitacao}` com Bearer e Accept application/json. Em 200, ler `urlAssinada` e, se presente, `urlAssinadaExpiraEm`. O segundo GET é direto na URL temporária, sem Bearer e sem cabeçalhos adicionais do cliente RFB. O objeto contém JSON UTF-8.

## Decisão por resposta

| Resposta do endpoint de link | Conduta proposta |
| --- | --- |
| 200 | Verificar a expiração, transferir em streaming e validar o conteúdo antes de publicar. |
| 401 / NAO_AUTORIZADO | Verificar token, consumidor e vínculo do tíquete. Renovar somente quando houver fundamento. |
| 404 / ARQUIVO_INDISPONIVEL | Pode ocorrer antes da conclusão ou para tíquete inexistente. Reconsultar situação e confrontar a janela. |
| 500 / ERRO_INTERNO | Reagendar GET com limite, mantendo o mesmo tíquete e a disponibilidade de 48 h em vista. |

## Persistência e segurança

Usar dois clientes HTTP isolados, com validação TLS. Validar destino de armazenamento aprovado e redirecionamentos antes de seguir. Bloquear envio de cookies, token e cabeçalhos internos ao host do objeto. Excluir query string de observabilidade. Calcular SHA-256 durante a cópia para a área temporária; conferir schema, tíquete e NI antes de confirmar o lote em transação. No React, exibir identificador interno do arquivo e última atualização.

## Aceite para o Build

- Verificar no simulador que o serviço de objeto nunca recebe Authorization.
- Interromper um download e verificar que nenhum lote parcial fica disponível. Dentro da janela, retomar pelo mesmo tíquete.
- Sem urlAssinadaExpiraEm, manter a janela oficial como limite operacional e tratar recusa do armazenamento explicitamente.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [FAQ operacional e cobertura dos dados](10-faq.md)
