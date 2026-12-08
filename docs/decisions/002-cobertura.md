# ADR 002 · A conciliação depende de cobertura e versões

Status: proposta inicial para validação fiscal.

- Janela de captura RFB, competência contábil, emissão, arrecadação, registro e atualização são datas diferentes. Usar a competência fornecida ou mapeada para a comparação e armazenar as outras em seus próprios campos.
- Guardar fonte, matriz, competência, janela, estado, versão e regra. Mesmo arquivo e contexto podem ser reprocessados sob a mesma referência. Registrar conteúdo e origem antes de construir projeções.
- Distinção operacional entre documento que falta de um lado com cobertura e ausência inconclusiva por janela ou lote pendente. Uma confirmação de execução vazia só valida aquela janela. Renderizar a cobertura junto dos totais.
- Valor exato na demonstração. A produção exige mapa de origens, métrica e granularidade homologados para débitos, créditos, RAD e PCONT.
