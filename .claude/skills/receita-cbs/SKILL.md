---
name: receita-cbs
description: Mapear endpoints, autenticação, arquivos e processamento incremental da apuração assistida CBS.
---

# receita-cbs

1. Leia docs/research/RECEITA.md e a fase 02. Confira guia, FAQ, download e schema do fluxo.
2. Separe a API que usa Bearer do host que recebe o GET pré-assinado. Considere reabertura ambígua, cota, eventual consistência, atraso, versões concorrentes e lacunas.
3. Valide schema, precisão, limites de arquivo e escopo. Registre cobertura e hash antes de projetar dados. Teste somente com respostas sintéticas na harness.
4. DARF permanece na fase 07. Nenhuma automação de emissão ou pagamento é criada nesta fase.
