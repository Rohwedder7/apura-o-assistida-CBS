# SPEC 01A · Versionar fontes e definir o escopo de dados

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Contrato de persistência privado e migrations para registrar escopo, fonte e versões.

**Entrada.** [00 · Reproduzir o starter e fixar a referência fiscal](SPEC-00-baseline.md).

**Rastreabilidade.** RF-01, RF-04, RF-12. Cenários associados: AT-04. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/persistence/prisma/schema.prisma, apps/persistence/src/index.ts, apps/api/cbs.

## Implementação

1. Mapear SyncRequest e SourceBatch existentes. Adicionar identidade da matriz, ambiente, origem, hash, versão e vínculos entre lote e bruto.
2. Criar unicidades no PostgreSQL e contrato em lote para o FastAPI consumir via serviço TypeScript/Prisma. Representar dinheiro em decimal e chaves como texto.
3. Aplicar migrations em banco vazio e em cópia populada do starter. Comparar contagens e IDs antes/depois.

## Contrato desta entrega

Dados mínimos de entrada: ambiente, raiz, origem e hash. Na saída: ID interno do lote, escopo e versão. Reusar SourceBatch em lotes oficiais e prever evidência SAP com identidade própria. Não vincular lote SAP a um tíquete federal fictício.

## Critérios de aceite

- [ ] Gravar o mesmo lote duas vezes no mesmo escopo preserva uma identidade; matriz distinta recebe identidade independente.
- [ ] Ler de volta valor com centavos e chave com zero inicial sem alteração. Consulta de um escopo nunca devolve registro de outro.

## Passagem para a próxima etapa

Contrato de lote e evidência, migration validada e fixture de base legada para o próximo agente.

**Próximas entregas que usam este resultado.** [01B · Executar jobs recuperáveis](SPEC-01B-jobs.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
