import "./lib/zod-config";
import "@fontsource-variable/geist";
import "./index.css";
import { Component, type ComponentType, lazy, type ReactNode, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "@/components/app-shell";
import { PageHeader } from "@/components/page-header";
import { ErrorState, LoadingState, NotFoundState, RestrictedState } from "@/components/states";
import { AuthProvider, useAuth } from "@/lib/auth";
import { DemoScopeProvider } from "@/lib/demo-scope";
import { Redirect, usePath, useSearch } from "@/lib/router";
import { normalizePath, type PageId, resolveRoute } from "@/lib/routes";
import { LoginPage } from "@/pages/login";
import { RegisterPage } from "@/pages/register";

const PAGES: Record<PageId, ComponentType> = {
  conciliacoes: lazy(() => import("@/pages/reconciliations")),
  sincronizacoes: lazy(() => import("@/pages/sync")),
  importacoes: lazy(() => import("@/pages/imports")),
  execucoes: lazy(() => import("@/pages/runs")),
  relatorios: lazy(() => import("@/pages/reports")),
  dashboards: lazy(() => import("@/pages/dashboards")),
  receita: lazy(() => import("@/pages/receita")),
  empresas: lazy(() => import("@/pages/settings/companies")),
  chaves: lazy(() => import("@/pages/settings/api-keys")),
  conexao: lazy(() => import("@/pages/settings/receita")),
  usuarios: lazy(() => import("@/pages/settings/users")),
  sistema: lazy(() => import("@/pages/settings/system")),
};

/** Falha de render ou de carga de um trecho lazy fica contida na área, sem tela em branco. */
class AreaBoundary extends Component<{ children: ReactNode; inset?: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <div className={this.props.inset}><ErrorState title="Falha ao abrir esta área" error="Recarregue a página. Se persistir, confira se a aplicação foi atualizada."
          onRetry={() => window.location.reload()} /></div>
      : this.props.children;
  }
}

// O painel de análise (05G) ocupa o <main> de borda a borda; carregamento e falha de área recebem o recuo aqui.
const ANALISE_INSET = "px-4 py-5 md:px-6 md:py-6 xl:px-7";

function Routes() {
  const { session } = useAuth();
  const path = usePath();
  const search = useSearch();
  if (session.status === "loading") return <div className="p-10"><LoadingState label="Carregando sessão" /></div>;
  if (session.status === "anonymous") {
    if (path === "/registro") return <RegisterPage />;
    return path === "/login" ? <LoginPage /> : <Redirect to="/login" />;
  }
  const normalized = normalizePath(path);
  if (normalized !== path) return <Redirect to={`${normalized}${search}`} />;
  const route = resolveRoute(path, session.user.role);
  if (route.kind === "redirect") return <Redirect to={route.to} />;

  const analise = route.kind === "page" && route.id === "conciliacoes";
  const inset = analise ? ANALISE_INSET : undefined;
  let title = "Página não encontrada";
  let content: ReactNode = <><PageHeader title={title} /><NotFoundState /></>;
  if (route.kind !== "not-found") {
    title = route.title;
    const Page = PAGES[route.id];
    content = route.kind === "restricted"
      ? <><PageHeader title={route.title} /><RestrictedState /></>
      : <Suspense fallback={<LoadingState label={`Carregando ${route.title}`} lines={5} className={inset} />}><Page /></Suspense>;
  }
  const fiscal = route.kind !== "not-found" && route.fiscal;
  const section = route.kind === "not-found" ? undefined : route.section;
  return <DemoScopeProvider active={fiscal}>
    <AppShell title={title} section={section} fiscal={fiscal} analise={analise}>
      <AreaBoundary key={path} inset={inset}>{content}</AreaBoundary>
    </AppShell>
  </DemoScopeProvider>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><AuthProvider><Routes /></AuthProvider></StrictMode>);
