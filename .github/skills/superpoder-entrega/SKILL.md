---
name: superpoder-entrega
description: Planejar, implementar, depurar ou revisar uma alteração com fatias pequenas e evidências de validação.
---

# superpoder-entrega

1. Planeje um caso vertical, com entrada, saída, falhas e aceite.
2. Quando houver regressão verificável, obtenha uma falha reproduzível antes de corrigir. Preserve o comportamento coberto.
3. Para falha inesperada, capture ambiente e comando, reduza o caso, formule uma hipótese e teste uma variável por vez.
4. Execute testes de domínio, contratos e integração da fatia. Separe aprovação fiscal de revisão de software. Registre os testes executados para revisão no pull request.
5. Encerrar com diff, comandos, resultados, riscos e próximo passo. Evite declarar sucesso a partir de intenção.
