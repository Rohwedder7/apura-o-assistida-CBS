/**
 * Conveniência de interface: esconde o que o perfil não usa. O FastAPI continua sendo a autoridade (403).
 * Só existem os dois perfis locais; a matriz corporativa de quatro perfis chega na SPEC 06A.
 */
export type Role = "ADMIN" | "OPERADOR";
export const CAPABILITIES = [
  "fiscal.view", "companies.view", "companies.create", "apiKeys.manage", "users.manage", "system.view", "rfbConfig.manage",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_LABEL: Record<Capability, string> = {
  "fiscal.view": "Consultar conciliações e relatórios",
  "companies.view": "Consultar empresas",
  "companies.create": "Cadastrar empresas",
  "apiKeys.manage": "Gerenciar credenciais da Receita e consultas no ambiente real",
  "users.manage": "Criar usuários",
  "system.view": "Consultar o estado do sistema",
  // SPEC 06F-2: ambiente ativo, endereços e hosts de download da Receita (o servidor também recusa OPERADOR com 403).
  "rfbConfig.manage": "Configurar a conexão com a Receita",
};

const GRANTS: Record<Role, ReadonlySet<Capability>> = {
  ADMIN: new Set(CAPABILITIES),
  OPERADOR: new Set<Capability>(["fiscal.view", "companies.view", "system.view"]),
};

export function can(role: Role, capability: Capability): boolean {
  return GRANTS[role].has(capability);
}
