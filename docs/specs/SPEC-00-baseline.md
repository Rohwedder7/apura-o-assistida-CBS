# SPEC 00 · Reproduzir o starter e fixar a referência fiscal

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Uma demonstração local reproduzível e uma ficha do caso fiscal A–E.

**Entrada.** Início do projeto.

**Rastreabilidade.** RF-01, RF-07. Cenários associados: AT-09. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** README.md, .github/agents, harness/, fixtures/.

## Implementação

1. Executar a demo Docker e conferir a prontidão. Inventariar agentes, hooks e comandos de qualidade e segurança existentes.
2. Identificar no PRD o débito de saída escolhido e pedir ao Fiscal a descrição da seleção SAP, o significado da coluna e o total de controle. Enquanto isso usar o caso sintético.
3. Registrar a diferença entre o que a demo já faz e o cálculo que a etapa 04A deve entregar.

## Contrato desta entrega

A rota /api/ready da demo comprova acesso ao serviço de persistência. Ler também COMECE-AQUI.md da harness e testar a descoberta dos três agentes pelo seletor do Copilot.

## Critérios de aceite

- [ ] O navegador alcança a demo e o teste de prontidão chega a HTTP 200.
- [ ] Um revisor calcula independentemente 235,10 de SAP e 250,00 de Receita no caso do PRD. AT-09 é a referência de negócio nesta etapa e será executado contra o novo motor na 04A.

## Passagem para a próxima etapa

Inventário com caminhos reais, estado inicial dos gates e exemplo de homologação aprovado para desenvolvimento.

**Próximas entregas que usam este resultado.** [01A · Versionar fontes e definir o escopo de dados](SPEC-01A-persistencia.md).

**Consultar ao implementar.** [Matriz de testes e gates](referencias/aceite-e-operacao.md)
