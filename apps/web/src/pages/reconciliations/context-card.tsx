import type { ReactNode, Ref } from "react";
import { CalendarDays, type LucideIcon, ShieldQuestion, Sigma } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { buttonClass } from "@/components/ui/button";
import { useStickyHeight } from "@/components/shell/context-bar";
import { contextCoverageLabel, type DemoView } from "@/lib/demo";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { AnalysisCard, AnalysisCardHeader } from "./analysis-card";

type Context = DemoView["context"];

/**
 * Faixa de contexto do painel (05G, RF-01): ambiente, raiz, PA e corte ao lado da busca, visível em todas as larguras e
 * fixa sob a topbar em ≥1024 px (com filete inferior enquanto fixa).
 * Só monta com dados, porque `useStickyHeight` mede uma vez no mount e publica --contextbar-h (scroll-padding).
 */
export function ContextStrip({ context, children }: { context: Context; children: ReactNode }) {
  const ref = useStickyHeight();
  return <div ref={ref as Ref<HTMLDivElement>}
    className="z-20 -mx-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 bg-folha px-4 py-4 md:-mx-6 md:px-6 lg:sticky lg:top-14 lg:border-b lg:border-regua xl:-mx-7 xl:px-7 xl:py-5">
    <section aria-label="Contexto fiscal" className="min-w-0">
      <dl className="m-0 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm">
        <div className="flex items-center gap-1.5"><dt className="text-muted-foreground">Ambiente</dt><dd className="m-0"><DemoBadge /></dd></div>
        <div className="flex items-center gap-1.5"><dt className="text-muted-foreground">Raiz</dt><dd className="m-0 font-mono font-medium tabular">{context.raiz}</dd></div>
        <div className="flex items-center gap-1.5"><dt className="text-muted-foreground">PA</dt><dd className="m-0 font-medium tabular">{context.paLabel}</dd></div>
        <div className="flex items-center gap-1.5"><dt className="text-muted-foreground">Corte</dt><dd className="m-0 font-medium">Não se aplica<span className="sr-only"> à demonstração</span></dd></div>
      </dl>
    </section>
    {children}
  </div>;
}

/** Valor somente leitura: rótulo e valor em bloco preenchido, sem borda de campo nem chevron (não imita seletor). */
function ReadOnly({ icon: Icon, term, children }: { icon: LucideIcon; term: string; children: ReactNode }) {
  return <div className="flex min-h-12 min-w-0 items-center gap-3 rounded-control bg-folha-2 px-3 py-2">
    <Icon size={18} aria-hidden className="shrink-0 text-muted-foreground" />
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{term}</dt>
      <dd className="m-0 truncate text-sm font-medium">{children}</dd>
    </div>
  </div>;
}

/**
 * "Contexto e filtros" (05G): PA, métrica e cobertura numa linha com a ação primária "Ver cobertura real", como a linha
 * de campos + "Check" do template, e os chips de situação (`filters`) abaixo. Ambiente, raiz e corte ficam só na faixa,
 * que aparece em todas as larguras (RF-01). Cobertura nunca usa o flag da fixture.
 */
export function ContextCard({ context, filters }: { context: Context; filters: ReactNode }) {
  return <AnalysisCard aria-labelledby="contexto-heading">
    <AnalysisCardHeader title="Contexto e filtros" headingId="contexto-heading"
      description="Escopo fixo da demonstração; o endpoint ainda não aceita outro escopo." />
    <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
      <dl className="m-0 grid gap-3 md:grid-cols-3">
        <ReadOnly icon={CalendarDays} term="PA"><span className="tabular">{context.paLabel}</span></ReadOnly>
        <ReadOnly icon={Sigma} term="Métrica">{context.metricaLabel}</ReadOnly>
        <ReadOnly icon={ShieldQuestion} term="Cobertura">{contextCoverageLabel()}</ReadOnly>
      </dl>
      <Link to="/relatorios" className={cn(buttonClass("default", "lg"), "h-12 rounded-chip px-6 text-base no-underline")}>Ver cobertura real</Link>
    </div>
    <div className="mt-5 grid gap-2 border-t border-regua pt-4">
      <p className="m-0 text-sm text-muted-foreground">Situação</p>
      {filters}
    </div>
  </AnalysisCard>;
}
