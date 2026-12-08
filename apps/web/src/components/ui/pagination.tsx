import type { ButtonHTMLAttributes, HTMLAttributes } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import { cn } from "@/lib/utils";

// Paginação em círculos (S2). Só apresentação: quem decide página, cursor e URL é o chamador (callbacks).
// Círculo 36 px (44 px em ponteiro grosso), raio pílula, sem sombra; a página atual é o único círculo preenchido.
const circle = "inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-pill border text-[13px] tabular transition-colors motion-reduce:transition-none pointer-coarse:size-11 disabled:pointer-events-none disabled:opacity-55";
const idle = "border-input bg-folha text-foreground hover:bg-mesa";
const active = "border-primary bg-primary text-primary-foreground font-semibold forced-colors:border-[3px]";

/** Faixa de paginação ao pé do painel, separada por filete. Sem overflow-hidden para não cortar o anel de foco. */
export function Pager({ label, className, ...props }: HTMLAttributes<HTMLElement> & { label: string }) {
  return <nav aria-label={label} className={cn("flex flex-wrap items-center justify-end gap-2 border-t border-regua px-gutter py-3 text-[13px]", className)} {...props} />;
}

const STEP = {
  first: { icon: ChevronsLeft, label: "Primeira página" },
  prev: { icon: ChevronLeft, label: "Página anterior" },
  next: { icon: ChevronRight, label: "Próxima página" },
} as const;

/** Primeira, anterior ou próxima página: ícone decorativo e nome acessível em texto. */
export function PageStep({ dir, className, type = "button", ...props }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { dir: keyof typeof STEP }) {
  const { icon: Icon, label } = STEP[dir];
  return <button type={type} data-page-step={dir} className={cn(circle, idle, className)} {...props}>
    <Icon size={16} aria-hidden strokeWidth={2.2} /><span className="sr-only">{label}</span>
  </button>;
}

/** Números de página: escondidos abaixo de 640 px, onde fica só o texto "Página X de Y" e as setas. */
export function PageList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("hidden sm:flex items-center gap-1", className)} {...props} />;
}

/** Círculo numerado; a página atual recebe aria-current="page" e o preenchimento primary. */
export function PageNumber({ page, current = false, className, type = "button", ...props }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { page: number; current?: boolean }) {
  return <button type={type} aria-current={current ? "page" : undefined} className={cn(circle, current ? active : idle, className)} {...props}>
    <span className="sr-only">Página </span>{page}
  </button>;
}

/** Páginas omitidas: só visual, o leitor de tela já ouve o total em "Página X de Y". */
export function PageGap() {
  return <span aria-hidden className="inline-flex size-9 items-center justify-center text-muted-foreground pointer-coarse:size-11">…</span>;
}
