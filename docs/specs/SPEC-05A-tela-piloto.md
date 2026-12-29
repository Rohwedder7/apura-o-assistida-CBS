# SPEC 05A · Demonstrar o percurso do analista no navegador

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Primeira entrega utilizável de débito com dados sintéticos em Docker.

**Entrada.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10, RF-15. Cenários associados: AT-01, AT-09, AT-20. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/web/src/main.tsx, apps/web/src/components/ui, apps/api/cbs/main.py.

## Implementação

1. Usar o MCP Figma e o template indicado para o projeto como referência visual; registrar os frames usados.
2. Conectar importação e sincronização às ações reais da aplicação. Apresentar matriz, PA, corte, cobertura, somas e filtros com shadcn, TanStack Table e Recharts.
3. Do indicador de divergência abrir o detalhe de B e voltar à mesma página e foco. Usar texto além de cor.

## Contrato desta entrega

Selecionar ambiente, matriz, PA e métrica na mesma consulta do indicador e da tabela. Usar get_design_context quando disponível no MCP do Figma. Se houver indisponibilidade, registrar a revisão visual pendente. [Template Figma do projeto](https://www.figma.com/design/1aJUDYN5ePJEeQgmsMGFPo/?node-id=0-1)

## Critérios de aceite

- [x] Pelo navegador, subir o arquivo, confirmar lote, acompanhar consulta simulada, executar run e localizar a linha de 80,10 diante de 80,00 na Receita.
- [x] Mudar matriz ou PA atualiza ou fecha o detalhe antigo, sem misturar totais. AT-20 cobre aqui a navegação; registrar a causa chega em 05B.

Os dois critérios foram aceitos pelo Fiscal em 2026-12-28, após percurso no navegador com dados sintéticos. O aceite não cobre os seletores de ambiente e métrica do contrato desta entrega (adiados) nem a revisão visual no Figma (pendente).

## Passagem para a próxima etapa

Demonstração reproduzível do piloto de débito. A aprovação fiscal de dados reais permanece na 06B.

**Próximas entregas que usam este resultado.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
