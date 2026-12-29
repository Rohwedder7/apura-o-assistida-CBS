# ADR 022 · Tratativa de um resultado da conciliação

Status: decidido pelo usuário (Fiscal) em 2026-12-29. Implementado na primeira fatia (04D-1) da [SPEC 04D](../specs/SPEC-04D-fechamento.md), com aceite pendente. Usa os resultados do [ADR 012](012-run-conciliacao.md) e o acesso do [ADR 020](020-acesso-por-empresa.md).

## Contexto

O motor diz o que diverge. Faltava registrar o que a pessoa está fazendo a respeito, sem que esse registro altere o valor calculado nem se perca quando a mesma nota é conciliada de novo.

## Decisões

- **D1 · A tratativa acompanha o documento.** O caso é a identidade do resultado: ambiente, raiz, tipo de evidência, PA, natureza, modelo, origem, chave e métrica. A mesma nota em outra execução mostra o mesmo histórico, e cada registro cita o resultado que a pessoa via. O tipo de evidência entra na identidade para que sintético e gravado não se misturem. O `casoId` é o uuid5 dessa identidade, calculado pela FastAPI; mudar o namespace ou a forma canônica desligaria o histórico, e um vetor fixo no teste impede isso.
- **D2 · Sem resolução nesta fatia.** As situações registradas são Em análise e Aguardando informação; sem registro, Aberta. Não há "resolvida", fila, responsável, proposta nem aprovação. A situação é a do último registro e não fica guardada à parte.
- **D3 · Registra quem tem Operação.** Leitura só consulta (403 no registro). Fora do vínculo, 404 igual ao inexistente. O autor vem da sessão.
- **D4 · Motivo obrigatório, evidência opcional.** Até 500 caracteres cada. A evidência é uma referência em texto, sem anexo nem link. Nenhum dos dois vai a log.
- **D5 · Histórico só de acréscimo, com revisão esperada.** O envio leva a revisão que a pessoa viu. Se outra gravou antes, 409 `REVISAO_CONFLITANTE` e nada muda. A decisão é do serviço de persistência, sob lock por documento (727013); a unicidade de caso e revisão e os gatilhos repetem a regra no banco. Limite de 200 registros por documento.

## Consequências

- Valor, status do cálculo e hashes da execução não mudam. Se o valor da nota mudar em outra execução, o histórico anterior continua visível; a pessoa confere os valores citados em cada registro.
- Um registro errado não se corrige nem se apaga: registra-se outro.
- Autor e hora são os do login local, sem SSO. Isto não é auditoria corporativa. A trilha de acesso continua gravando a negação de escopo; o registro em si guarda autor, hora e correlationId.
- Só o ambiente Demonstração.
- Recuperação: voltar as imagens anteriores basta para desligar a função e preserva os registros. Para remover as tabelas, `pg_dump`, `rollback-0026.sql` (aborta se houver registro) e então as imagens anteriores.

## Adendo · proposta, aceite e reabertura (04D-2, 2026-12-29)

Status: decidido pelo usuário (Fiscal) em 2026-12-29. Implementado, com aceite pendente. Substitui, em D2, a parte que excluía proposta e aprovação. Continua sem "resolvida", fila e responsável.

- **D6 · Quem propõe não aceita.** O revisor é outra pessoa com vínculo de Operação concedido na raiz. Propor e anotar seguem a regra de D3, inclusive na raiz sintética, que a demonstração abre a todos; aceitar e reabrir exigem o vínculo. Quem propôs pode reabrir se tiver o vínculo.
- **D7 · Transições.** Aberta, Em análise e Aguardando informação aceitam análise ou proposta. Aguardando aceite permite aceitar, devolver ou retirar; as duas últimas são uma análise, e a proposta deixa de valer. Justificativa aceita só permite reabrir, o que volta para Em análise e preserva o histórico.
- **D8 · Evidência obrigatória na proposta.** Nos demais registros, continua opcional.
- **D9 · Valores citados.** Receita, SAP e diferença do resultado aberto são comparados com os da proposta, como Decimal; ausente é diferente de zero. Diferentes, o aceite é recusado (`VALORES_ALTERADOS`). Depois do aceite, a diferença só gera aviso.
- **Quem decide.** A API confere primeiro a revisão, depois as regras, e devolve `acoes` e `bloqueio` calculados pela mesma função; a tela só os mostra. O banco repete, em gatilho, a tabela de transições e a exigência de outra pessoa no aceite. O vínculo e os valores só a API confere. A resposta traz `proprio`, nunca o identificador do autor.

Consequências:

- Aceitar não muda valor, status nem hashes da execução. Não é aceite do período nem fechamento.
- "Outra pessoa" quer dizer outra conta. Sem SSO, um administrador pode criar uma segunda conta e aceitar a própria proposta; a separação depende de quem administra os usuários.
- Recuperação: enquanto só houver registros de análise, `pg_dump`, `rollback-0027.sql` e as imagens anteriores. Ele aborta se houver proposta, aceite ou reabertura. A partir da primeira proposta, voltar só as imagens quebra a leitura do histórico, porque a versão anterior não conhece as situações novas. Nesse caso, corrija para frente. Para remover as tabelas, o `rollback-0027.sql` vem antes do `rollback-0026.sql`.
