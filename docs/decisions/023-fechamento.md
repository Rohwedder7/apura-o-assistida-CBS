# ADR 023 · Fechamento de uma execução da conciliação

Status: decidido pelo usuário (Fiscal) em 2026-12-29. Implementado na terceira fatia (04D-3) da [SPEC 04D](../specs/SPEC-04D-fechamento.md), com aceite pendente. Usa os resultados do [ADR 012](012-run-conciliacao.md) e o aceite do [ADR 022](022-tratativas.md).

## Contexto

Com as diferenças tratadas, faltava registrar que a conferência de uma execução terminou, sem deixar fechar o que está incompleto e sem que o registro mude depois.

## Decisões

- **D1 · Fecha-se a execução, uma vez.** O registro guarda execução, hash do resultado, situação, motivo, autor, hora e correlationId, mais a lista de aceites considerados (resultado, caso e revisão). Não há reabertura do fechamento. Outra execução é outro fechamento.
- **D2 · O que bloqueia, também com ressalva.** Cobertura não registrada ou não comprovada nos dois lados e em todos os grupos; resultado sem comparação; diferença sem justificativa aceita para os mesmos valores (Decimal; ausente é diferente de zero); mais de 200 diferenças. `DENTRO_DA_TOLERANCIA` é diferença e também exige aceite.
- **D3 · Duas situações.** Tudo conciliado fecha como Fechada. Com diferenças aceitas, Fechada com ressalvas: cada uma mostra o valor original, quem propôs, quem aceitou e a justificativa.
- **D4 · Cobertura gravada com a execução.** O motor já recebe a cobertura, mas ela não era guardada. `ExecucaoCobertura` recebe um único campo, fora da chave e dos hashes. Execução anterior a esta fatia fica como não registrada; executar de novo a mesma evidência registra a cobertura sem criar outra execução.
- **D5 · Relatório parcial.** É a execução sem cobertura registrada e comprovada ou com `COBERTURA_PENDENTE`. O selo aparece na tela de Execuções.
- **D6 · Fecha quem tem Operação concedida**, inclusive na raiz sintética, que a demonstração abre a todos. Quem aceitou uma justificativa pode fechar.
- **Quem decide.** A API avalia os bloqueios com a mesma função na leitura e no envio. O envio leva a `versao` vista, um hash das revisões das tratativas. A persistência trava a execução (727014) e depois os documentos (727013, a mesma trava da tratativa) e confere as revisões antes de gravar; se mudaram, 409 `FECHAMENTO_CONFLITANTE`. No banco, a chave estrangeira composta só aceita execução com cobertura comprovada, e os gatilhos recusam alteração e exclusão.

## Consequências

- Reabrir uma tratativa depois, ou executar de novo, não muda a execução fechada: ela lê os aceites na revisão congelada.
- Fechar não muda valor, status nem hashes, e a aprovação fiscal continua `NAO_APROVADA`. Não é fechamento do período nem auditoria corporativa: autor e hora são os do login local, sem SSO.
- Só o ambiente Demonstração. Relatórios e exportações ainda não mostram o fechamento.
- Recuperação: voltar as imagens anteriores desliga a função e preserva os registros. Para remover as tabelas, `pg_dump`, `rollback-0028.sql` (aborta se houver fechamento) antes do `rollback-0027.sql`, e as imagens anteriores.
