# ADR 011 · Motor puro de débitos documentais (SPEC 04A-1)

Status: proposta da fatia 04A-1, aguardando revisão do solicitante. Nenhuma aprovação fiscal decorre desta decisão. Complementa o [ADR 004](004-identidade-lote-dinheiro-sap.md) (dinheiro e identidade), o [ADR 008](008-cobertura-fatos.md) e o [ADR 010](010-promocao-sap.md) (cobertura).

## Decisão

- Escopo da fatia: só o motor de domínio, em `apps/api/cbs/motor_debitos.py`. A fatia não inclui persistência, rota, migration, job nem UI. `cbs/reconcile.py` (demo) fica inalterado e continua recusando chave repetida com `ValueError`.
- Entrada (Pydantic estrito, `extra="forbid"`):
  - manifesto: `escopo{ambiente, baseCnpj, pa}`, `corte` com fuso (normalizado para UTC `Z`), `layout`, `regraVersao`, `tolerancia` (padrão `0.00`) e `agregacao` por métrica (padrão `{}`, ou seja, desligada);
  - itens RFB e SAP com `itemId`, `pa`, `natureza`, `modelo`, `origem`, `chave` (44 dígitos, texto), `metrica` e `valor`;
  - cobertura injetada por lado (`comprovada`), com exceções por grupo.
- Validação: o valor só é aceito como string decimal ou `Decimal`, finito e com até duas casas. Float, `NaN`, `Infinity`, vírgula e mais de duas casas são recusados (`parse_amount`). `Decimal("1E+2")` e `"100"` normalizam para `"100.00"`. Item ou cobertura fora do PA do escopo, o mesmo `itemId` em identidades diferentes e cobertura repetida para um mesmo grupo são recusados.
- Identidade do grupo: (PA, natureza, modelo, origem, chave, métrica) dentro do escopo. Os resultados saem em ordem crescente dessa tupla.
- Classificação, em ordem:
  1. (natureza, métrica) diferente de (`DEBITO`, `DEBITO_APURADO`) = `NAO_COMPARAVEL`. O valor de um lado aparece quando esse lado tem um único item; o delta é null.
  2. `itemId` repetido no mesmo lado = `AMBIGUO/ITEM_REPETIDO`, sem soma.
  3. Mais de um fato RFB = `AMBIGUO/MULTIPLOS_FATOS_RFB`.
  4. Mais de um item SAP distinto sem regra = `AMBIGUO/MULTIPLOS_ITENS_SEM_REGRA_N1`. Com `agregacao[métrica] = N1_ITENS_DISTINTOS`, os itens distintos são somados.
  5. Dois lados presentes: delta = SAP − RFB. Delta zero = `CONCILIADO`; `|delta| <= tolerancia` = `DENTRO_DA_TOLERANCIA`; caso contrário, `DIVERGENTE`.
  6. Um só lado presente: `SO_SAP` ou `SO_RECEITA` se a cobertura dos dois lados estiver comprovada para o grupo; caso contrário, `COBERTURA_PENDENTE`, com `ladoObservado`.
- Saída:
  - o delta é null sempre que não há comparação, e zero conhecido nunca vira ausência;
  - `efeitoPonte` vale o delta nos pares, `+SAP` em `SO_SAP`, `−RFB` em `SO_RECEITA` e null nos demais;
  - a composição lista `{itemId, valor}` de cada lado, ordenada.
- Ponte: totais SAP e RFB dos grupos elegíveis (pares e unilaterais), soma dos deltas dos pares, `somaSoSap`, `somaSoReceita` (negativa), `diferencaTotais`, `ponteCalculada` e `fecha`. Os grupos não elegíveis aparecem em `naoElegiveis`, separados por status, com contagens e somas brutas dos itens. Essas somas não são totais: um item repetido entra tantas vezes quanto veio.
- Hash: SHA-256 de `canonical_json` (`cbs/jobs.py`) aplicado a `{manifesto, resultados}`. Não entram `runId`, instante de execução nem ordem de entrada. Mudar valor, `itemId`, corte, layout, `regraVersao`, tolerância ou agregação muda o hash. Dinheiro entra como string.

## Premissas declaradas, pendentes do Fiscal

- **Regra N:1 de itens distintos: implementada, injetada e NÃO aprovada pelo Fiscal; o padrão é desligado.** Ela só vale quando o manifesto a declara, e só no lado SAP. O caso A–E do PRD §4.1 a injeta na fixture.
- Só `DEBITO_APURADO` com natureza `DEBITO` é comparável.
- A tolerância padrão é `0.00`. A tolerância de `0.10` aparece só em teste.
- O sinal do unilateral (+SAP, −RFB) serve apenas para fechar a ponte; o delta do documento unilateral continua null.
- A cobertura é injetada. Em produção, `cbs/coverage.py` nunca devolve `COMPLETA` (ADR 008/010), então os unilaterais viriam como `COBERTURA_PENDENTE`.
- Elegibilidade na ponte: só pares e unilaterais confirmados. `AMBIGUO`, `COBERTURA_PENDENTE` e `NAO_COMPARAVEL` ficam fora.
- A fixture `apps/api/tests/fixtures_motor.py` é evidência de software, não aprovação fiscal.

## Recuperação

Módulo novo, sem migration nem rota: remover `cbs/motor_debitos.py`, `tests/test_motor_debitos.py` e `tests/fixtures_motor.py` reverte a fatia.

## Limitações e pendências

- AT-09, AT-10 e AT-21 não foram implementados. Falta o run persistido, a publicação atômica, as rotas `/api/v1/conciliacoes` e `/api/v1/resultados/{id}`, o ponteiro JSON da linha SAP e a pista "verificar competência" para chave em outro PA.
- O sinal da operação e o estorno (valor negativo) não têm regra: o motor compara o valor recebido.
- Mais de um fato RFB na mesma identidade é sempre ambíguo. A resolução por versão fica a cargo da visão no corte (`cbs/coverage.py`) antes do motor.
