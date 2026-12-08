import type { RefObject } from "react";
import { LogOut, Menu } from "lucide-react";
import { Brand } from "@/components/brand";
import { Button } from "@/components/ui/button";

export function Topbar({ title, section, user, onMenu, menuOpen, menuButton, onLogout }: {
  title: string; section?: string; user: { name: string; role: string }; onMenu(): void; menuOpen: boolean;
  menuButton: RefObject<HTMLButtonElement | null>; onLogout(): void;
}) {
  return <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-regua bg-folha shadow-elev px-3 sm:px-4 md:px-6">
    <Button ref={menuButton} variant="ghost" size="sm" className="lg:hidden" aria-label="Abrir menu" aria-haspopup="dialog"
      aria-expanded={menuOpen} aria-controls="menu-principal" onClick={onMenu}>
      <Menu size={20} aria-hidden />
    </Button>
    <span className="hidden sm:inline-flex lg:hidden"><Brand compact /></span>
    <p className="m-0 min-w-0 truncate text-sm text-muted-foreground sm:border-l sm:border-regua sm:pl-3 lg:border-0 lg:pl-0">
      {section && <><span>{section}</span><span aria-hidden className="px-1.5">/</span></>}
      <span className="font-medium text-tinta">{title}</span>
    </p>
    <div className="ml-auto flex items-center gap-3">
      <p className="m-0 hidden text-right text-[13px] leading-tight md:block">
        <span className="block font-medium">{user.name}</span>
        <span className="block text-muted-foreground">{user.role}</span>
      </p>
      <Button variant="outline" size="sm" onClick={onLogout}><LogOut size={15} aria-hidden />Sair</Button>
    </div>
  </header>;
}
