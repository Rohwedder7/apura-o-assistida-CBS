# Obtenção do link e download do arquivo

**Revisão da fonte:** 1.1 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.0, 06/12/2026). **Aplicação na harness:** 02B e [02G](../../SPEC-02G-contratos-11-12.md).

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/download.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

Primeiro `GET https://api.receitafederal.gov.br/apuracao-cbs/v2/download/{tiqueteSolicitacao}` (Produção Restrita: `…/prr-apuracao-cbs/v2/download/{tiqueteSolicitacao}`) com Bearer e `Accept: application/json`. Em 200, ler `urlAssinada` e, quando presente, `urlAssinadaExpiraEm`. O segundo GET é direto na URL temporária, sem Bearer e sem cabeçalhos adicionais. O objeto é JSON UTF-8. O arquivo fica disponível por 48 horas após a conclusão; depois, 404.

## Decisão por resposta

| Resposta do endpoint de link | Conduta implementada |
| --- | --- |
| 200 | Verificar a expiração, transferir em streaming e validar o conteúdo antes de publicar. |
| 401 / `NAO_AUTORIZADO` | `RFB_NAO_AUTORIZADO`, nova tentativa com limite. |
| 404 / `ARQUIVO_INDISPONIVEL` | Solicitação inexistente ou arquivo indisponível. Reconsultar a situação: `EXPIRADA` encerra (`RFB_SITUACAO_EXPIRADA`); outra que não `CONCLUIDA` = `RFB_SITUACAO_INCONSISTENTE`; `CONCLUIDA` reagenda. O 404 é o HTTP registrado (06G). |
| 500 / `ERRO_INTERNO` | `RFB_LINK_INDISPONIVEL`, reagendar com o mesmo tíquete dentro das 48 h. |

## Persistência e segurança

Dois clientes HTTP isolados, com validação TLS. Destino de armazenamento autorizado na configuração da Receita e redirecionamentos recusados. Nenhum cookie, token ou cabeçalho interno vai ao host do objeto. URL assinada fora de log e de observabilidade. SHA-256 calculado durante a cópia; schema, tíquete e NI conferidos antes de confirmar o lote em transação.

## Aceite para o Build

- No simulador, o serviço de objeto nunca recebe Authorization; o 404 do link traz `ARQUIVO_INDISPONIVEL`.
- Download interrompido não deixa lote parcial; dentro da janela, retomar pelo mesmo tíquete.
- Sem `urlAssinadaExpiraEm`, a janela oficial de 48 h é o limite operacional.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [FAQ operacional e cobertura dos dados](10-faq.md)
