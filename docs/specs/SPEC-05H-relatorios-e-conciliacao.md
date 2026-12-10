# SPEC 05H · Relatórios e conciliação de CBS por documento

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** `/relatorios` com quatro visões (Créditos, Débitos, Saldo da apuração, Conciliação Receita × SAP), filtros, corte e cobertura de cada fonte, e o percurso indicador → lista exata da composição → detalhe do documento → mesma lista, sobre um cenário sintético determinístico.

**Entrada.** [02D · Contrato oficial](SPEC-02D-contrato-oficial.md) (parser e schemas oficiais), [04A · Motor de débitos](SPEC-04A-motor-debitos.md), [04B · Créditos por estágio](SPEC-04B-creditos.md) e [05D · Conciliações e relatórios](SPEC-05D-conciliacoes-e-relatorios.md).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Não cria cenário de aceite novo nem marca AT; é evidência de software, não aprovação fiscal. Decisões no [ADR 014](../decisions/014-relatorios-conciliacao-documento.md).

**Pontos de partida no repositório.** apps/api/cbs/relatorios.py, apps/api/cbs/relatorios_api.py, apps/api/cbs/relatorios_fontes.py, apps/api/cbs/sap_relatorio.py, fixtures/relatorios, apps/web/src/lib/relatorios.ts, apps/web/src/pages/reports.

> **Atualização 05I.** A Receita destas rotas passou a ser lida do banco, com procedência persistida; o calendário do cenário foi rebaseado para PA 2026-08/09. Ver [SPEC 05I](SPEC-05I-relatorios-fonte-receita-banco.md).

## Contrato desta entrega

- Rotas GET com sessão, só `demo`, envelope v1: `/api/v1/relatorios/escopos`, `/resumo`, `/documentos` (paginada, `tamanho` 1..100) e `/documentos/{docId}`. Erros: 401, 422 `AMBIENTE_NAO_SUPORTADO`/`INVALID`, 404 `RELATORIO_ESCOPO_SEM_DADOS`/`RELATORIO_DOCUMENTO_NAO_ENCONTRADO`, 503. Nada recebido é ecoado.
- Fonte: arquivos sintéticos no formato oficial da Receita (`fixtures/relatorios/*/rfb-*.json`, lidos por `OfficialCatalog.parse`) e lote SAP sintético `sap-rel-1` (chave de acesso, número da NF, tipo de operação, CNPJ do parceiro, valor CBS e crédito apropriado opcional). **Não há rota de upload.**
- Identidade (matriz, PA, natureza, métrica, chave); ENTRADA = crédito e fornecedor, SAIDA = débito e cliente. Delta = SAP − Receita em `Decimal`; tolerância 0,00. Itens distintos do SAP são somados por chave (N:1, não aprovada pelo Fiscal).
- Apropriação (só entradas) separada da apuração: sem coluna, sem linha ou sem valor = "apropriação SAP não informada", mantendo a comparação do apurado.
- Ausência ≠ zero: opcional omitido em registro existente = 0,00 "omitido na fonte"; sem registro = "Não informado"; indicador sem documento com valor = `null`.
- Todo total é calculado pela aplicação, com fórmula, campo e abrangência; não há indicador líquido nem compensação entre crédito e débito. Toda resposta traz `aprovacaoFiscal = NAO_APROVADA`.
- Persistência, Prisma, motor de débitos, `/api/demo/dashboard` e `/conciliacoes` não mudam.

## Critérios de aceite

- [ ] As quatro visões mostram os totais do cenário sintético (créditos: apurado 505,00, apropriado 150,00, a apropriar 110,00, saldo credor 130,00; débitos: apurado 633,00, saldo devedor 573,00).
- [ ] O caso Receita 100 apurados/60 apropriados e SAP 100/58 mostra apuração conciliada e divergência de apropriação de −R$ 2,00.
- [ ] Cada indicador fecha, em centavos, com a soma da composição em todas as páginas, com os filtros aplicados.
- [ ] Os filtros matriz, PA, operação, parceiro, chave, número da nota e situação funcionam e são mantidos ao abrir e fechar o detalhe.
- [ ] Com coleta incompleta, o documento visto só num lado aparece como "cobertura pendente", nunca "só SAP".
- [ ] "Não informado", "R$ 0,00" informado e "R$ 0,00 (omitido na fonte)" são distintos na tela.
- [ ] O detalhe mostra lado a lado as linhas SAP e os estágios da Receita, deltas, motivo e evidência de origem.
- [ ] As rotas anteriores (`/conciliacoes`, `/execucoes`, `/sincronizacoes`, `/configuracoes/*`) continuam funcionando.
- [ ] O Fiscal aprova soma N:1, identidade por chave, origem diferente de 0, sinal/estorno, tolerância, derivação pela chave, rótulos e layout de apropriação (pendente; não é coberto por teste de software).

## Passagem para a próxima etapa

Upload SAP real com o layout homologado, migration dos quatro campos SAP, `FonteSap`/`FonteReceita` sobre lotes promovidos e `rfb-facts`, critério de cobertura COMPLETA, paginação no banco e autorização por empresa (06A). Detalhes no ADR 014 e no estado do projeto.
