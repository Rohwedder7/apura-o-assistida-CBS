/**
 * Conveniência de interface: esconde o que o perfil não usa. O FastAPI continua sendo a autoridade (403).
 * Só existem os dois perfis locais. SPEC 06A: o escopo vem do vínculo por raiz (`user.acessos`), conferido pelo servidor a
 * cada requisição; o perfil continua decidindo o que é administrativo.
 */
export type Role = "ADMIN" | "OPERADOR";
export const CAPABILITIES = [
  "fiscal.view", "companies.view", "companies.create", "companies.sapCode", "apiKeys.manage", "users.manage", "system.view", "rfbConfig.manage",
  "rfbHistory.manage", "access.manage",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_LABEL: Record<Capability, string> = {
  "fiscal.view": "Consultar conciliações e relatórios",
  "companies.view": "Consultar empresas",
  "companies.create": "Cadastrar empresas",
  // SPEC 03C F2: o servidor também exige vínculo de Operação na raiz.
  "companies.sapCode": "Cadastrar e alterar o código SAP das empresas",
  "apiKeys.manage": "Gerenciar credenciais da Receita e consultas no ambiente real",
  "users.manage": "Criar usuários",
  "system.view": "Consultar o estado do sistema",
  // SPEC 06F-2: ambiente ativo, endereços e hosts de download da Receita (o servidor também recusa OPERADOR com 403).
  "rfbConfig.manage": "Configurar a conexão com a Receita",
  // SPEC 02H: recarga do histórico tipado a partir dos arquivos já guardados (o servidor também recusa OPERADOR com 403).
  "rfbHistory.manage": "Recarregar o histórico dos arquivos da Receita",
  // SPEC 06A: conceder e revogar vínculos por raiz (o servidor também recusa OPERADOR com 403).
  "access.manage": "Gerenciar o acesso dos usuários às empresas",
};

const GRANTS: Record<Role, ReadonlySet<Capability>> = {
  ADMIN: new Set(CAPABILITIES),
  OPERADOR: new Set<Capability>(["fiscal.view", "companies.view", "system.view"]),
};

export function can(role: Role, capability: Capability): boolean {
  return GRANTS[role].has(capability);
}

/** SPEC 06A: sem nenhum vínculo, as áreas fiscais mostram "Nenhuma empresa liberada" (a demonstração continua aberta). */
export function semEmpresaLiberada(user: { acessos?: readonly unknown[] } | undefined): boolean {
  return !user?.acessos?.length;
}

export const NO_COMPANY_TITLE = "Nenhuma empresa liberada. Peça acesso a um administrador.";
