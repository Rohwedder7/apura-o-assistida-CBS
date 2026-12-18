# ADR 015 · Relatórios leem a Receita do banco, com procedência persistida (SPEC 05I)

Status: proposta da fatia 05I, aguarda revisão. Evidência de software; nenhuma premissa fiscal aprovada (`aprovacaoFiscal = NAO_APROVADA`).

## Contexto

Na 05H (ADR 014 D1) os relatórios liam arquivos sintéticos no formato oficial. O usuário determinou que os dados da Receita sejam salvos no banco, com a procedência "Receita Federal" persistida e exibida, e que `/relatorios` leia do banco pelo fluxo real de sincronização, nunca de arquivos. A única fonte do contrato da Receita é `docs/specs/referencias/api-rfb/`.

## Decisões

- **D1 · Procedência em `SourceBatch`.** Coluna `procedencia` com um único valor admitido (`RECEITA_FEDERAL`) e CHECK amarrado a `origin LIKE 'RFB\_%'`; o servidor grava, o cliente não envia. Valor novo exige migration. Rollback manual testado.
- **D2 · Leitura por versão única.** Maior `versionSeq` por `(itemKey, metric)` com `knownAt ≤ corte`. A tabela é append-only, `versionSeq` é monótono sob advisory lock e `knownAt` é o relógio do banco, então reproduz "o que se sabia". O cabeça fixa o corte (microssegundos) e o snapshot lê no mesmo instante.
  - *Corrigida pela [SPEC 02F](../specs/SPEC-02F-vigencia.md) em 2026-12-17:* a eleição por `versionSeq` divergia da [ADR 008](008-cobertura-fatos.md) e deixava um arquivo antigo que chega tarde vencer no relatório. Vale a regra da ADR 008: entre as versões com `knownAt ≤ corte`, vence o maior `originAt`; empate de `originAt` com o mesmo `contentHash` fica com a menor `versionSeq`; com `contentHash` divergente o snapshot devolve `conflitoVersao = true` e o FastAPI marca o documento como ambíguo (`CONFLITO_VERSAO`), fora dos totais e contado como sem valor. O corte, o cabeça e o cache continuam como acima.
- **D3 · Cache.** LRU de 8 entradas por processo, chave (raiz, PA, lote-cabeça e declaração vigente de cada feed). Dado versionado é imutável; um lote novo muda a chave. Falha do cabeça nunca usa cache.
- **D4 · Cobertura persistida.** COMPLETA só se declarada COMPLETA no banco; o resto vira INCOMPLETA com os motivos gravados. Sem caminho que fabrique COMPLETA.
- **D5 · Sem fallback para arquivo.** Sem lote = 404; persistência indisponível = 503. Os arquivos do cenário ficam como insumo do simulador e dos testes.
- **D6 · Carga pelo fluxo real.** O simulador ganha o cenário `relatorios` (raízes sintéticas 00123456 e 00999999), que serve os arquivos do cenário trocando só o literal do tíquete; feed sem arquivo = objeto oficial vazio com `geradoEm` fixo. `scripts/carregar_demo_relatorios.py` usa só loopback e Idempotency-Key fixa.
- **D7 · Parceiro (substitui ADR 014 D7 por diretiva do usuário).** Receita → SAP → emitente da chave, só em ENTRADA, com as guardas da SPEC 05I e motivo explícito na ausência. SAIDA nunca deriva parceiro.
- **D8 · Fornecedor pelos recolhimentos (SPEC 05K, NAO_APROVADA, revisável).** Na ENTRADA, a precedência passa a ser `niFornecedor` dos recolhimentos vigentes pela `chaveDFE` (lidos do histórico tipado no corte de conhecimento do cabeça) → SAP → emitente da chave (D7, só modelo 55/65). Divergência entre níveis: vale o de maior precedência e as alternativas ficam em `parceiro.divergencias`; divergência dentro de um nível: sem parceiro, com motivo, sem descer de nível. Sem recolhimentos, a saída é a da D7. Validado por software em 2026-12-18 (pytest da SPEC 05K, `rfbSupplierLinks.db.test.mjs` e `smoke_relatorios` em projeto descartável).

## Consequências

- O status de notas de um lado só muda para `cobertura_pendente` no fluxo real (enumerado no teste de caracterização); totais inalterados.
- `cobertura.origem` passa a `POR_FONTE`; a web foi atualizada na mesma entrega.
- Pendências fiscais e de cobertura por PA ficam registradas na SPEC 05I.
