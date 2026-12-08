---
name: figma-design-to-code
description: Instrução obrigatória para implementar componentes ou telas Figma no React/Vite do projeto CBS. Use antes de chamar get_design_context e preserve os componentes, tokens, textos e restrições locais.
---

# Figma design to code

1. Antes da primeira chamada `get_design_context`, carregue o skill oficial do MCP Figma em `skill://figma/figma-design-to-code/SKILL.md`. Se esse recurso não estiver disponível, pare e registre a pendência; não use a captura como implementação.
2. Crie uma sessão Figma com o `fileKey`, inspecione o projeto e reutilize componentes existentes de `apps/web`, especialmente shadcn, TanStack Table e Recharts. Não copie blocos absolutos sem adaptá-los ao React/Vite.
3. Peça screenshot no contexto inicial e use `get_screenshot` quando o retorno não trouxer uma renderização. A implementação precisa corresponder ao visual, mas não use o screenshot como asset.
4. Baixe somente assets explicitamente fornecidos pelo MCP, mantenha os paths locais e nunca deixe URLs temporárias ou assinadas no código.
5. Aplique `docs/research/FIGMA.md`, `docs/specs/SPEC-05A-tela-piloto.md`, `docs/specs/SPEC-05B-dossie.md`, `AGENTS.md` e as skills `figma-ui`, `shadcn` e `web-design-guidelines`. Em conflito, as regras e o contrato do projeto prevalecem.
6. Não envie dados fiscais, chaves, CNPJs de cliente ou payloads reais ao MCP. Use somente ids públicos do design e dados sintéticos.
7. Ao concluir, verifique o componente solicitado, os estados acessíveis, 390/768/1440 px, os assets visíveis e os gates do projeto. Escopo fora da tela solicitada não deve ser alterado.
