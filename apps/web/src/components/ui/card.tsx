import type { HTMLAttributes, ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** Superfície de dados: Folha com filete de Régua, raio de superfície (12px), sem sombra (elevação só na topbar, em `<dialog>` e no drawer). Recuo = gutter. */
export function Card({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={cn("rounded-surface border border-regua bg-folha p-gutter", className)} {...props} />;
}

/** Painel com cabeçalho por filete. `headingId` liga o título ao landmark. Sem overflow-hidden para não cortar o foco. */
export function Panel({ title, headingId, description, actions, children, className, bodyClassName, ...props }:
  Omit<HTMLAttributes<HTMLElement>, "title"> & {
    title: ReactNode; headingId: string; description?: ReactNode; actions?: ReactNode; bodyClassName?: string;
  }) {
  return <section aria-labelledby={headingId} className={cn("rounded-surface border border-regua bg-folha", className)} {...props}>
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-regua px-gutter py-3">
      <div className="min-w-0">
        <h2 id={headingId} tabIndex={-1} className="m-0 text-base font-semibold tracking-[-0.01em] outline-none">{title}</h2>
        {description && <p className="mt-0.5 mb-0 max-w-[70ch] text-[13px] text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
    <div className={cn("p-gutter", bodyClassName)}>{children}</div>
  </section>;
}

/**
 * Aviso inline: ícone por tom (decorativo, `aria-hidden`; o texto diz o tom) + filete + fundo suave, raio de superfície, sem sombra.
 * `className` vai na caixa (margens); `bodyClassName` no corpo ao lado do ícone (layout flex/grid do conteúdo).
 */
export function Alert({ tone = "error", className, bodyClassName, children, ...props }: HTMLAttributes<HTMLDivElement> & {
  tone?: "error" | "success" | "info" | "warning"; bodyClassName?: string;
}) {
  const tones = {
    error: { icon: CircleAlert, box: "border-destructive/40 bg-destructive-soft text-destructive" },
    success: { icon: CircleCheck, box: "border-success/30 bg-success-soft text-success" },
    info: { icon: Info, box: "border-brand/25 bg-accent text-accent-foreground" },
    warning: { icon: TriangleAlert, box: "border-warning/30 bg-warning-soft text-warning" },
  };
  const { icon: Icon, box } = tones[tone];
  return <div role={tone === "error" ? "alert" : "status"}
    className={cn("flex items-start gap-2 rounded-surface border px-gutter py-2.5 text-sm font-medium", box, className)} {...props}>
    <Icon size={16} aria-hidden strokeWidth={2.2} className="mt-0.5 shrink-0" />
    <div className={cn("min-w-0 flex-1", bodyClassName)}>{children}</div>
  </div>;
}

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "demo";
export function Badge({ tone = "neutral", className, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  const tones: Record<BadgeTone, string> = {
    neutral: "border-regua-forte bg-mesa text-tinta-2",
    warning: "border-signal-warn/40 bg-warning-soft text-warning",
    info: "border-brand/30 bg-accent text-accent-foreground",
    success: "border-signal-ok/35 bg-success-soft text-success",
    danger: "border-signal-bad/35 bg-destructive-soft text-destructive",
    // Selo sólido (05G): conteúdo que não é dado real (fixture de demonstração); ícone + palavra, sem tracejado.
    demo: "border-tinta-2 bg-folha font-semibold text-tinta-2",
  };
  return <span className={cn("inline-flex items-center gap-1 rounded-chip border px-1.5 py-px text-xs font-medium whitespace-nowrap", tones[tone], className)} {...props} />;
}
