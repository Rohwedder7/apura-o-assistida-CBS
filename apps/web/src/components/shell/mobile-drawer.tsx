import { type RefObject, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Brand } from "@/components/brand";
import { Button } from "@/components/ui/button";
import type { Role } from "@/lib/permissions";
import { Nav } from "./nav";
import { LocalModeNote } from "./sidebar";

/** Menu em <dialog> modal nativo: foco preso, Esc fecha e o foco volta ao botão que abriu. */
export function MobileDrawer({ open, onClose, role, returnFocus, user }: {
  open: boolean; onClose(): void; role: Role; returnFocus: RefObject<HTMLButtonElement | null>; user: { name: string; role: string };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Fechar por navegação leva o foco ao conteúdo; fechar por Esc, fundo ou botão devolve ao botão de menu.
  const navigating = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  return <dialog ref={dialog} id="menu-principal" aria-label="Menu principal"
    onClose={() => {
      onClose();
      if (navigating.current) { navigating.current = false; document.getElementById("conteudo")?.focus({ preventScroll: true }); }
      else returnFocus.current?.focus();
    }}
    onClick={(event) => { if (event.target === dialog.current) dialog.current?.close(); }}
    className="m-0 h-dvh max-h-none w-[min(86vw,320px)] max-w-none border-0 border-r border-regua bg-mesa p-0 shadow-elev text-tinta lg:hidden">
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-regua px-4">
        <Brand />
        <Button variant="ghost" size="sm" aria-label="Fechar menu" autoFocus onClick={() => dialog.current?.close()}><X size={18} aria-hidden /></Button>
      </div>
      <nav aria-label="Principal" className="flex-1 overflow-y-auto px-3 py-4"><Nav role={role} variant="drawer" onNavigate={() => { navigating.current = true; dialog.current?.close(); }} /></nav>
      <div className="grid gap-2 border-t border-regua px-4 py-3">
        <p className="m-0 text-sm"><span className="font-semibold">{user.name}</span> · <span className="text-muted-foreground">{user.role}</span></p>
        <LocalModeNote />
      </div>
    </div>
  </dialog>;
}
