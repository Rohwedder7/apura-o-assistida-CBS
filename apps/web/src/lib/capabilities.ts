/** Rótulos de capacidades inacabadas. Texto exato exibido na interface; nada aqui simula backend. */
export const PENDING = {
  motor: { title: "Motor de conciliação", text: "Demonstração com dados sintéticos fixos. O motor de conciliação real depende da SPEC 04A." },
  exportacao: { title: "Exportação", text: "Exportação indisponível. Depende de POST /api/v1/exportacoes (SPEC 05B)." },
  origem: { title: "Origem da linha", text: "Linha SAP, lote e tíquete da Receita: indisponíveis (SPEC 03B e 04A)." },
  tratativas: { title: "Tratativas", text: "Registrar causa e atribuir responsável: indisponível (SPEC 04D)." },
  importacaoSap: { title: "Importação SAP", text: "Importação SAP pela interface: indisponível. A API da 03A existe; tela e confirmação (03B) estão pendentes." },
  sincronizacao: { title: "Sincronização com a Receita", text: "Sincronização real com a Receita: indisponível. A tela Sincronização acompanha apenas o modo simulado, sem consulta à Receita." },
  perfis: { title: "Perfis", text: "Perfis: Administrador e Operador. Segregação por matriz e quatro perfis chegam na SPEC 06A." },
  acessoEmpresa: { title: "Acesso por empresa", text: "Acesso por empresa ainda não é aplicado; toda sessão enxerga todas as empresas (SPEC 06A)." },
  edicaoUsuario: { title: "Edição de usuário", text: "Editar, desativar e redefinir senha: indisponível (SPEC 06A)." },
  edicaoEmpresa: { title: "Edição de empresa", text: "Editar ou excluir empresa: indisponível." },
  auditoria: { title: "Auditoria e SSO", text: "Trilha de auditoria e login corporativo: indisponíveis (SPEC 06A)." },
  reprocessamento: { title: "Reprocessamento", text: "Reprocessar um arquivo recusado por layout ainda não está nesta tela: a situação do histórico não informa quais consultas podem ser reprocessadas (SPEC 02H)." },
} as const;
export type PendingId = keyof typeof PENDING;
