---
name: conciliacao-cbs
description: Implementar comparação Receita x SAP, divergências e trilha para uma apuração CBS explicável.
---

# conciliacao-cbs

1. Leia as fases 03/04 e identifique PA, CNPJ base, tipo, origem, chave e métrica comparável.
2. Preserve dados de origem e versão. Use Decimal. Separe débito, crédito, PCONT e RAD.
3. Aplique regra versionada e audite os valores, tolerância e fontes. Encaminhe ambiguidades e cobertura incompleta para revisão.
4. Reprocesse com inputs imutáveis. Teste exatidão, duplicata, falta unilateral, origem desconhecida, atualização tardia e diferença de centavo.
