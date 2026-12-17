# Situação da solicitação

**Revisão da fonte:** 1.4 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.2, 06/12/2026). **Aplicação na harness:** 02A e [02G](../../SPEC-02G-contratos-11-12.md).

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/situacao-solicitacao.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`GET https://api.receitafederal.gov.br/apuracao-cbs/v2/situacao/{tiqueteSolicitacao}` (Produção) ou `…/prr-apuracao-cbs/v2/situacao/{tiqueteSolicitacao}` (Produção Restrita), com Bearer e `Accept: application/json`. Campos retornados: `situacao` (`PENDENTE`, `EM_PROCESSAMENTO`, `CONCLUIDA`, `ERRO` ou `EXPIRADA`) e, **quando `ERRO` ou `EXPIRADA`**, `codigoErro` e `mensagemErro` (1.4). A página não lista `tEASegundos` na situação.

Exemplos publicados: `EXPIRADA` em HTTP 200 com `codigoErro` `EXPIRADA` e mensagem de tempo limite de 240 minutos; `ERRO` com `ERRO_INTERNO` (HTTP 400/401/404/500). Desde a 1.3 a página também lista os códigos das gerações de DARF: PCONT `DEBITOS_NAO_ENCONTRADOS`, `PA_SEM_SALDO_DEVEDOR`, `VALOR_PARCIAL_SUPERIOR_TOTAL`, `PCONT_RECUSADO`, `PCONT_EXPIRADO`; RAD `DFE_NAO_ENCONTRADO`, `DFE_SEM_VALOR_PARA_PAGAMENTO`, `CNPJ_NAO_ADQUIRENTE`, `VALOR_PARCIAL_SUPERIOR_DFE` (este com `dadosInvalidos` por chave DF-e).

## Tabela de decisão do worker

| Situação | Ação local |
| --- | --- |
| PENDENTE | Persistir observação e reagendar. `codigoErro` ignorado. |
| EM_PROCESSAMENTO | Manter a mesma solicitação e ajustar a próxima verificação. `codigoErro` ignorado. |
| CONCLUIDA | Enfileirar a obtenção do link uma vez. `codigoErro` ignorado. |
| ERRO | `SITUACAO_ERRO` (`RFB_SITUACAO_ERRO`) com `codigoErro` saneado (D6); `mensagemErro` descartada. |
| EXPIRADA | `SITUACAO_EXPIRADA` (`RFB_SITUACAO_EXPIRADA`) com `codigoErro` saneado desde a 02G; `mensagemErro` descartada. Não baixar. |
| Desconhecida | `RFB_RESPOSTA_INVALIDA`, retentável; nada é promovido. |

Saneamento de D6: o código só é gravado se casar `^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$`; qualquer outra forma vira nulo.

## Recuperação e exposição ao operador

Persistir separadamente HTTP, estado federal e estado da ingestão. Erro de transporte na leitura não prova falha no processamento remoto. Com webhook e polling simultâneos, a transição para download deve ser compare-and-set. A tela consulta a projeção no PostgreSQL mesmo com a Receita indisponível.

## Aceite para o Build

- HTTP 200 com `EXPIRADA`: não baixar o objeto; guardar o código saneado.
- `CONCLUIDA` duas vezes cria um único trabalho de download.
- Situação desconhecida mantém a evidência e pede revisão de contrato, sem promover o arquivo.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md)
