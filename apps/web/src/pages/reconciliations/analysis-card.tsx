import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

/**
 * Card do painel de análise (05G, template governante): sem borda, `shadow-card`, raio de controle (8 px). Exclusivo de
 * `/conciliacoes`; `Card` e `Panel` continuam sem sombra. Em `forced-colors` a sombra some, então o card ganha borda.
 */
/** Base sem fundo: o card principal usa Folha e o card de resumo `bg-analise-resumo-card`. */
export const analysisCardClass = "min-w-0 rounded-control shadow-card forced-colors:border forced-colors:border-[CanvasText]";

export function AnalysisCard({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={cn(analysisCardClass, "bg-folha px-4 py-5 sm:px-6 xl:px-8 xl:py-7", className)} {...props} />;
}

/** Cabeçalho de card: título 16/24 semibold, descrição de apoio 14 px e ações à direita (quebra abaixo em tela estreita). */
export function AnalysisCardHeader({ title, headingId, description, actions, headingRef }: {
  title: ReactNode; headingId: string; description?: ReactNode; actions?: ReactNode; headingRef?: Ref<HTMLHeadingElement>;
}) {
  return <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
    <div className="min-w-0">
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 text-base leading-6 font-semibold outline-none">{title}</h2>
      {description && <p className="mt-0.5 mb-0 max-w-[70ch] text-sm text-muted-foreground">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{actions}</div>}
  </header>;
}
