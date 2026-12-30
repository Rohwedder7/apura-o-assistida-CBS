/** Rótulos de capacidades inacabadas. Texto exato exibido na interface; nada aqui simula backend. */
export const PENDING = {
  motor: { title: "Motor de conciliação", text: "Demonstração com dados sintéticos fixos. O motor de conciliação real depende da SPEC 04A." },
  exportacao: { title: "Exportação", text: "Em Execuções já é possível exportar uma execução em XLSX, inteira ou só de uma situação, na demonstração. Validade do arquivo: indisponível (SPEC 05B)." },
  origem: { title: "Origem da linha", text: "Linha SAP, lote e tíquete da Receita: indisponíveis (SPEC 03B e 04A)." },
  tratativas: { title: "Tratativas", text: "Atribuir responsável e fechar o período: indisponível (SPEC 04D)." },
  importacaoSap: { title: "Importação SAP", text: "Em Importação SAP já é possível baixar o modelo, mandar o arquivo, conferir a prévia e gravar o lote. Gravar não concilia sozinho: a conciliação é criada em Execuções, só na demonstração e com débitos da Receita gravados para a raiz." },
  sincronizacao: { title: "Sincronização com a Receita", text: "Sincronização real com a Receita: indisponível. A tela Sincronização acompanha apenas o modo simulado, sem consulta à Receita." },
  perfis: { title: "Perfis", text: "Perfis: Administrador e Operador; o acesso a cada empresa vem do vínculo por raiz (Leitura ou Operação). Perfis corporativos pelo login da empresa: indisponíveis (SPEC 06A)." },
  edicaoUsuario: { title: "Edição de usuário", text: "Editar, desativar e redefinir senha: indisponível (SPEC 06A)." },
  edicaoEmpresa: { title: "Edição de empresa", text: "Editar CNPJ ou razão social e excluir empresa: indisponível. O código SAP pode ser alterado." },
  auditoria: { title: "Auditoria e SSO", text: "A trilha de acesso é gravada no servidor, ainda sem tela de consulta; login corporativo: indisponível (SPEC 06A)." },
  reprocessamento: { title: "Reprocessamento", text: "Reprocessar um arquivo recusado por layout ainda não está nesta tela: a situação do histórico não informa quais consultas podem ser reprocessadas (SPEC 02H)." },
} as const;
export type PendingId = keyof typeof PENDING;
