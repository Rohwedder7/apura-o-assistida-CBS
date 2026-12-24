import { can, type Capability, type Role } from "./permissions.ts";

export type PageId = "conciliacoes" | "sincronizacoes" | "importacoes" | "execucoes" | "relatorios" | "dashboards" | "receita" | "empresas" | "chaves" | "conexao" | "usuarios" | "sistema";
type PageDef = { id: PageId; path: string; title: string; capability: Capability; fiscal: boolean; section?: string };

export const PAGES: readonly PageDef[] = [
  { id: "conciliacoes", path: "/conciliacoes", title: "Conciliações", capability: "fiscal.view", fiscal: true },
  // Sincronização simulada: escopo próprio (ambiente demo, raiz e fonte no formulário), sem a barra da demonstração.
  { id: "sincronizacoes", path: "/sincronizacoes", title: "Sincronização", capability: "fiscal.view", fiscal: false },
  // SPEC 03C: modelo da planilha SAP; ainda sem envio, então sem escopo nem faixa de contexto.
  { id: "importacoes", path: "/importacoes", title: "Importação SAP", capability: "fiscal.view", fiscal: false },
  // Execução do motor com evidência sintética injetada (ADR 012): escopo próprio da fixture A–E, sem a barra da demonstração.
  { id: "execucoes", path: "/execucoes", title: "Execução sintética", capability: "fiscal.view", fiscal: false },
  // Relatórios (05H): faixa de contexto própria com matriz, PA, corte e cobertura do escopo filtrado (RF-01).
  { id: "relatorios", path: "/relatorios", title: "Relatórios", capability: "fiscal.view", fiscal: false },
  // SPEC 05M: dashboards com faixa de contexto própria (ambiente, matriz, PA, janela, corte e cobertura).
  { id: "dashboards", path: "/dashboards", title: "Dashboards", capability: "fiscal.view", fiscal: false },
  // SPEC 06D/06E: consulta real no ambiente ativo da instalação (Produção Restrita/QAS por padrão), só ADMIN, sem a
  // barra da demonstração; o selo do ambiente vem do servidor.
  { id: "receita", path: "/receita", title: "Receita Federal", capability: "apiKeys.manage", fiscal: false },
  { id: "empresas", path: "/configuracoes/empresas", title: "Empresas", capability: "companies.view", fiscal: false, section: "Configurações" },
  { id: "chaves", path: "/configuracoes/chaves", title: "Credenciais da Receita", capability: "apiKeys.manage", fiscal: false, section: "Configurações" },
  // SPEC 06F-2: ambiente ativo (QAS/PRD), endereços, hosts de download e histórico da configuração da Receita.
  { id: "conexao", path: "/configuracoes/receita", title: "Conexão com a Receita", capability: "rfbConfig.manage", fiscal: false, section: "Configurações" },
  { id: "usuarios", path: "/configuracoes/usuarios", title: "Usuários", capability: "users.manage", fiscal: false, section: "Configurações" },
  { id: "sistema", path: "/configuracoes/sistema", title: "Sistema", capability: "system.view", fiscal: false, section: "Configurações" },
];

const REDIRECTS: Record<string, string> = {
  "/": "/conciliacoes",
  "/login": "/conciliacoes",
  "/registro": "/conciliacoes",
  "/configuracoes": "/configuracoes/empresas",
  "/empresas": "/configuracoes/empresas",
  "/usuarios": "/configuracoes/usuarios",
  "/receita-producao": "/receita",  // endereço da 06D
};

export type Resolution =
  | { kind: "page"; id: PageId; title: string; fiscal: boolean; section?: string }
  | { kind: "restricted"; id: PageId; title: string; fiscal: boolean; section?: string }
  | { kind: "redirect"; to: string }
  | { kind: "not-found" };

export function normalizePath(path: string): string {
  const collapsed = `/${path.split("/").filter(Boolean).join("/")}`;
  return collapsed;
}

export function resolveRoute(path: string, role: Role): Resolution {
  const normalized = normalizePath(path);
  const target = REDIRECTS[normalized];
  if (target) return { kind: "redirect", to: target };
  const page = PAGES.find((item) => item.path === normalized);
  if (!page) return { kind: "not-found" };
  const base = { id: page.id, title: page.title, fiscal: page.fiscal, ...(page.section ? { section: page.section } : {}) };
  return can(role, page.capability) ? { kind: "page", ...base } : { kind: "restricted", ...base };
}

export type NavItem = { to: string; label: string; icon: PageId | "configuracoes"; children?: NavItem[] };

export function navItems(role: Role): NavItem[] {
  const visible = (id: PageId) => {
    const page = PAGES.find((item) => item.id === id);
    return page !== undefined && can(role, page.capability);
  };
  const settings = (["empresas", "chaves", "conexao", "usuarios", "sistema"] as const)
    .filter(visible)
    .map((id) => {
      const page = PAGES.find((item) => item.id === id)!;
      return { to: page.path, label: page.title, icon: id };
    });
  const top = (["conciliacoes", "sincronizacoes", "importacoes", "execucoes", "relatorios", "dashboards", "receita"] as const).filter(visible).map((id) => {
    const page = PAGES.find((item) => item.id === id)!;
    return { to: page.path, label: page.title, icon: id };
  });
  return [
    ...top,
    { to: "/configuracoes", label: "Configurações", icon: "configuracoes", children: settings },
  ];
}

export function isCurrent(itemPath: string, path: string): boolean {
  const normalized = normalizePath(path);
  return normalized === itemPath || normalized.startsWith(`${itemPath}/`);
}
