import { type FocusEvent, type PointerEvent, useEffect, useReducer, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Brand } from "@/components/brand";
import { isNavOpen, NAV_CLOSE_DELAY, NAV_HOVER_INITIAL, NAV_OPEN_DELAY, navHover } from "@/lib/nav-hover";
import type { Role } from "@/lib/permissions";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { Nav } from "./nav";

const LOCAL_MODE = "Modo local, sem SSO. Use somente dados sintéticos.";

/** `collapsed`: navegação recolhida; o texto continua para leitores de tela (sr-only) e o ícone fica no x dos demais. */
export function LocalModeNote({ className, collapsed = false }: { className?: string; collapsed?: boolean }) {
  return <p className={cn("m-0 flex gap-2 text-xs leading-relaxed text-muted-foreground", className)}>
    <ShieldCheck size={14} aria-hidden className="mt-0.5 shrink-0" />
    <span className={collapsed ? "sr-only" : undefined}>{LOCAL_MODE}</span>
  </p>;
}

/**
 * Navegação lateral ≥1024 px (05G), clara. A coluna da grade tem sempre a largura do trilho (`--rail-w`); o painel interno
 * tem 248 px e é recortado por `clip-path`, então expandir não desloca o conteúdo nem os itens. Abre por hover de
 * mouse/caneta (120 ms) ou por foco de teclado (`:focus-visible`); fecha 250 ms depois de o ponteiro sair, quando o foco
 * sai, ou por Esc. Toque não expande: o ícone navega. Nada é salvo.
 */
export function Sidebar({ role }: { role: Role }) {
  const [state, dispatch] = useReducer(navHover, NAV_HOVER_INITIAL);
  // A revelação só anima quando a causa é o ponteiro; por teclado é instantânea.
  const [byPointer, setByPointer] = useState(false);
  const aside = useRef<HTMLElement>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const open = isNavOpen(state);

  useEffect(() => () => { window.clearTimeout(openTimer.current); window.clearTimeout(closeTimer.current); }, []);
  useEffect(() => {
    if (!open) return;
    // Esc recolhe instantâneo: desliga a animação de ponteiro antes de recolher.
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setByPointer(false); dispatch({ type: "escape" }); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const onPointerEnter = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    setByPointer(true);
    dispatch({ type: "pointer-enter" });
    openTimer.current = window.setTimeout(() => dispatch({ type: "pointer-open" }), NAV_OPEN_DELAY);
  };
  const onPointerLeave = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    setByPointer(true);
    closeTimer.current = window.setTimeout(() => dispatch({ type: "pointer-close" }), NAV_CLOSE_DELAY);
  };
  const inside = (node: EventTarget | null) => node instanceof Node && Boolean(aside.current?.contains(node));
  const onFocus = (event: FocusEvent<HTMLElement>) => {
    const visible = event.target instanceof Element && event.target.matches(":focus-visible");
    if (visible) setByPointer(false);
    dispatch({ type: "focus-enter", visible, fromOutside: !inside(event.relatedTarget) });
  };
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (inside(event.relatedTarget)) return;
    dispatch({ type: "focus-leave" });
  };

  return <aside ref={aside} data-state={open ? "open" : "closed"} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}
    onFocus={onFocus} onBlur={onBlur}
    className="sticky top-0 z-40 hidden h-screen border-r border-regua bg-mesa lg:block">
    <div className={cn("absolute inset-y-0 left-0 flex w-[248px] flex-col bg-mesa",
      open
        ? "border-r border-regua shadow-elev [clip-path:inset(0_-16px_0_0)]"
        : "[clip-path:inset(0_calc(248px_-_var(--rail-w)_+_1px)_0_0)]",
      byPointer && "transition-[clip-path] ease-[cubic-bezier(0.22,1,0.36,1)]",
      byPointer && (open ? "duration-180" : "duration-140"),
      "motion-reduce:transition-none")}>
      {/* Símbolo da marca com centro em x = 36, como os ícones; o nome aparece ao expandir. */}
      <div className="flex h-14 shrink-0 items-center border-b border-regua pl-5">
        <Link to="/conciliacoes" className="inline-flex min-h-11 items-center rounded-control px-1 no-underline" aria-label="Apuração Assistida CBS, ir para Conciliações">
          <Brand markOnly={!open} />
        </Link>
      </div>
      <nav aria-label="Principal" className="flex-1 overflow-x-hidden overflow-y-auto px-3 py-4">
        <Nav role={role} variant={open ? "lateral" : "rail"} />
      </nav>
      <div className="border-t border-regua py-3 pr-4 pl-[29px]">
        <LocalModeNote collapsed={!open} />
      </div>
    </div>
  </aside>;
}
