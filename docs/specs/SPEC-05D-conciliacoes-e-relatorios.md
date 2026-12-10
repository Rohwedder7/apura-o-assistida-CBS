# SPEC 05D · Apresentar conciliações e relatórios com dados honestos

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Painel de conciliação denso sobre a fixture de demonstração e página de relatórios com a cobertura real de `/api/v1/cobertura`.

**Entrada.** [05C · Organizar a navegação e o contexto fiscal da aplicação](SPEC-05C-shell-e-navegacao.md) e [02C · Cobertura](SPEC-02C-cobertura.md).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Não cria cenário de aceite novo; AT-01 e AT-20 continuam pendentes até o motor da 04A e a 05B. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/web/src/pages/reconciliations, apps/web/src/pages/reports, apps/web/src/lib/demo.ts, apps/web/src/lib/coverage.ts, apps/web/src/lib/money.ts, apps/web/src/lib/url-state.ts.

## Implementação

1. `/conciliacoes` lê `GET /api/demo/dashboard` e marca tudo como Demonstração. Resumo com Receita, SAP, diferença (SAP − Receita) e conciliados; ponte Receita → SAP calculada em centavos com verificação de fechamento.
2. Filtros de situação e busca por chave na URL (`situacao`, `q`, `pagina`, `doc`). Valor inválido é descartado e a URL fica canônica. Abrir detalhe cria entrada de histórico; filtros, página e fechar substituem.
3. Tabela a partir de 640 px e cartões abaixo disso. Situação por ícone, palavra e filete. Contagem anunciada por região viva. Gráfico com resumo textual e os filtros como equivalente acessível.
4. Detalhe com foco no título ao abrir e retorno ao botão da linha ao fechar ou voltar. Origem da linha e tratativas aparecem como indisponíveis, com a SPEC de que dependem.
5. `/relatorios` consulta a cobertura só quando o escopo da demonstração é consultável. `404 ESCOPO_SEM_SINCRONIZACAO` vira estado vazio explicado; demais erros mostram o protocolo (`correlationId`). Mostrar RFB, SAP e combinado, motivos, bloqueio e evidência (hash, sequência, lotes, conflitos, lacunas, truncamento, corte).
6. Catálogo de relatórios: cobertura disponível, conciliação como prévia e dossiê, créditos, pagamentos e tratativas indisponíveis com a dependência (04B, 04C, 04D, 05B).
   Nota (05H): o item "Créditos" do catálogo foi substituído pela prévia sintética da [SPEC 05H](SPEC-05H-relatorios-e-conciliacao.md) (créditos por estágio, débitos e saldo).

## Contrato desta entrega

Dinheiro sempre como texto decimal e `bigint` em centavos, nunca `Number`, `parseFloat` ou `toFixed`. Ausência em uma fonte só vira "Só Receita"/"Só SAP" quando a cobertura é completa; caso contrário, "Cobertura pendente". Nenhum run, lote ou exportação é simulado. As versões fiscais da evidência não ficam em memória da tela.

## Critérios de aceite

- [ ] A ponte da fixture fecha em centavos (R$ 2.123,45 + 0,10 − 85,20 + 155,00 = R$ 2.193,35) e um total inconsistente é sinalizado em texto.
- [ ] Recarregar ou compartilhar a URL reproduz filtros, página e detalhe; `doc` inexistente fecha o detalhe com aviso.
- [ ] Ao fechar o detalhe ou usar Voltar, o foco retorna ao botão da linha correspondente.
- [ ] Com o escopo sincronizado, a cobertura exibida coincide com a resposta de `/api/v1/cobertura`, inclusive SAP indeterminado e combinado não completo.
- [ ] O Fiscal revisa os rótulos de situação e de motivo antes do uso com dado real.

## Passagem para a próxima etapa

Painel pronto para trocar a fixture pelo resultado do motor (04A) sem mudar a navegação nem o contrato de URL.

**Próximas entregas que usam este resultado.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
