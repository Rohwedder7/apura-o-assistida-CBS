import { type ReactNode, type Ref, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * `<dialog>` nativo com `showModal()` (foco preso, Esc fecha, fundo inerte) controlado por `open` (SPEC 05J, DESIGN §4).
 * `onDismiss` só é chamado quando quem fecha é a pessoa (Esc, botão, fundo); quando `open` vira falso por navegação
 * (Voltar do navegador), o diálogo fecha sem pedir nova navegação. Foco inicial no "Fechar".
 */
function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      // O React não grava o atributo autofocus; o foco inicial vai explicitamente ao "Fechar" (DESIGN §4).
      element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);
  return ref;
}

function CloseButton({ onClick, label }: { onClick(): void; label: string }) {
  return <Button variant="outline" size="sm" data-autofocus onClick={onClick}><X size={14} aria-hidden />{label}</Button>;
}

/**
 * Drawer lateral: largura `min(720px, 100vw)` (tela cheia em 390 px), `shadow-elev`. Abre com deslocamento ≤200 ms só
 * quando aberto por ponteiro (`animate`); por teclado e com reduced-motion é instantâneo. Fecha sem animação.
 */
export function Drawer({ open, onDismiss, headingId, headingRef, title, animate = false, busy, children }: {
  open: boolean; onDismiss(): void; headingId: string; headingRef?: Ref<HTMLHeadingElement>; title: ReactNode; animate?: boolean;
  busy?: boolean; children: ReactNode;
}) {
  const ref = useModal(open);
  return <dialog ref={ref} aria-labelledby={headingId} aria-busy={busy || undefined}
    onClose={() => { if (open) onDismiss(); }}
    onClick={(event) => { if (event.target === ref.current) ref.current?.close(); }}
    className={cn("fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(720px,100vw)] max-w-none border-0 border-l border-regua bg-folha p-0 text-tinta shadow-elev",
      animate && "transition-transform duration-200 ease-out starting:open:translate-x-full motion-reduce:transition-none")}>
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-regua px-gutter py-3">
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 min-w-0 text-base font-semibold outline-none">{title}</h2>
        <CloseButton label="Fechar" onClick={() => ref.current?.close()} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  </dialog>;
}

/** Diálogo centrado (colunas, exportação): mesmo comportamento do drawer, sem animação. */
export function Modal({ open, onDismiss, headingId, title, description, children, footer }: {
  open: boolean; onDismiss(): void; headingId: string; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  const ref = useModal(open);
  return <dialog ref={ref} aria-labelledby={headingId} onClose={() => { if (open) onDismiss(); }}
    onClick={(event) => { if (event.target === ref.current) ref.current?.close(); }}
    className="m-auto max-h-[min(90dvh,40rem)] w-[min(32rem,calc(100vw-2rem))] max-w-none rounded-surface border border-regua bg-folha p-0 text-tinta shadow-elev">
    <div className="flex max-h-[inherit] flex-col">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-regua px-gutter py-3">
        <div className="min-w-0">
          <h2 id={headingId} className="m-0 text-base font-semibold">{title}</h2>
          {description && <p className="mt-0.5 mb-0 text-[13px] text-muted-foreground">{description}</p>}
        </div>
        <CloseButton label="Fechar" onClick={() => ref.current?.close()} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-gutter py-3">{children}</div>
      {footer && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-regua px-gutter py-3">{footer}</footer>}
    </div>
  </dialog>;
}
