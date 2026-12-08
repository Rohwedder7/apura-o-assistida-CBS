# Validação da harness no pacote

| Verificação | Resultado |
| --- | --- |
| Perfis e inventário | Quatro agentes, modelos nativos por papel, política obrigatória para seleção direta, hooks, instruções, sete skills e oito fases verificados. |
| Execução do registro JSON dos hooks | Dez testes Node passaram. Foram exercitados contexto de sessão, decisão de negação, caminho liberado, ferramenta de edição, leitura e evento inválido. |
| Casos de segurança | Dois testes Python passaram. O gate verificou nomes reservados, assinaturas de credencial, regras Ruff de segurança do backend e auditorias npm e uv. Os dois gerenciadores não reportaram vulnerabilidades conhecidas naquela execução. |
| Qualidade | Ruff, quatro testes de API/domínio, validação Prisma, geração de cliente, typecheck, build da persistência e build do frontend passaram. |
| GitHub Actions e Docker | Workflow incluído com gates independentes e smoke Compose dependente de ambos. Nesta entrega a execução dos gates ocorreu nos processos locais. A execução hospedada do workflow e o smoke em containers ficam para o runner com Docker. |
| Copilot do usuário | Registro de agentes e hooks testado estruturalmente e scripts invocados com eventos simulados. Descoberta no editor, licenças, execução de hooks reais e modelo efetivo de uma delegação dependem da instalação e da conta. O roteiro está em COMECE-AQUI.md. |

## Harness alinhada às SPEC-NN · 2026-12-04 10:14 -03 (execução local)

| Verificação | Resultado |
| --- | --- |
| Testes focados | `test_verify` 8, `test_check_docs` 8, `test_check_acceptance` 9, `test_check_skills` 7 aprovados. Node: `test_policy` 14, `test_hooks` 15, `test_claude_hooks` 12 aprovados. |
| `python3 harness/verify.py` | Aprovado: 8 fases (17 SPECs), 70 documentos Markdown sem link local quebrado, 18 skills externas íntegras e 7 locais espelhadas byte a byte, registro informativo com 21 ATs pendentes. |
| `python3 harness/gate.py qualidade` | Aprovado. Inclui os testes acima, Ruff, 23 testes da API, Prisma validate/generate, build da persistência e build web. Não há e2e nem teste com PostgreSQL real. |
| `python3 harness/gate.py seguranca` | Aprovado: 619 caminhos sem achado, Ruff S, `uv audit` e `npm audit` sem vulnerabilidades conhecidas nessa execução. |
| Não executado | Smoke Docker (sem mudança de integração nesta fatia), workflow hospedado e validação de hooks/skills no editor. Pendências em [STATE](memory/STATE.md). |
