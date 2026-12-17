import { type ReactNode, useEffect, useRef, useState } from "react";
import { ContextBar } from "@/components/shell/context-bar";
import { MobileDrawer } from "@/components/shell/mobile-drawer";
import { Sidebar } from "@/components/shell/sidebar";
import { RfbBadge } from "@/components/shell/rfb-badge";
import { Topbar } from "@/components/shell/topbar";
import { roleLabel } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { usePath } from "@/lib/router";
import { cn } from "@/lib/utils";

/**
 * `analise` (05G, só /conciliacoes): o <main> vai de borda a borda e a barra de contexto não aparece; o painel de análise
 * traz a própria faixa de contexto fixa (RF-01). A grade ≥1024 px tem sempre o trilho: a navegação expande por cima.
 */
export function AppShell({ title, section, fiscal, analise = false, children }: {
  title: string; section?: string; fiscal: boolean; analise?: boolean; children: ReactNode;
}) {
  const { session, logout } = useAuth();
  const path = usePath();
  const main = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const first = useRef(true);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => { document.title = `${title} · Apuração Assistida CBS`; }, [title]);
  // Ao trocar de caminho (não de query), o foco vai para o conteúdo e leitores de tela anunciam a nova página.
  useEffect(() => {
    setMenuOpen(false);
    if (first.current) { first.current = false; return; }
    main.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [path]);

  if (session.status !== "authenticated") return null;
  const user = { name: session.user.name, role: roleLabel[session.user.role] };
  return <div className="min-h-screen bg-mesa text-tinta lg:grid lg:grid-cols-[var(--rail-w)_minmax(0,1fr)]">
    <a href="#conteudo" className="fixed -top-24 left-3 z-50 rounded-control border border-regua bg-folha px-3 py-2 text-sm font-medium focus:top-3">Ir para o conteúdo</a>
    <Sidebar role={session.user.role} />
    <MobileDrawer open={menuOpen} onClose={() => setMenuOpen(false)} role={session.user.role} returnFocus={menuButton} user={user} />
    <div className="flex min-w-0 flex-col">
      <Topbar title={title} section={section} user={user} menuOpen={menuOpen} menuButton={menuButton}
        badge={<RfbBadge path={path} role={session.user.role} />}
        onMenu={() => setMenuOpen(true)} onLogout={() => void logout()} />
      {fiscal && !analise && <ContextBar />}
      <main id="conteudo" ref={main} tabIndex={-1}
        className={cn("w-full flex-1 outline-none", analise ? "min-w-0" : "max-w-[1480px] px-4 py-5 md:px-6 md:py-6 xl:px-8")}>
        {children}
      </main>
    </div>
  </div>;
}
