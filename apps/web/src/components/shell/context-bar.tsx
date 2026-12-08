import { type ReactNode, useEffect, useRef } from "react";
import { ChevronDown, ShieldQuestion } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/card";
import { contextCoverageLabel } from "@/lib/demo";
import { useDemoScope } from "@/lib/demo-scope";
import { Link, usePath } from "@/lib/router";
import { cn } from "@/lib/utils";

function Cell({ term, children, className }: { term: string; children: ReactNode; className?: string }) {
  return <div className={cn("flex min-w-0 flex-col gap-0.5 px-gutter py-2 md:flex-row md:items-center md:gap-1.5 md:p-0", className)}>
    <dt className="shrink-0 text-xs text-muted-foreground">{term}</dt>
    <dd className="m-0 min-w-0 text-sm font-medium md:whitespace-nowrap">{children}</dd>
  </div>;
}

/** Publica em --contextbar-h a altura da barra enquanto ela está fixa (≥1024 px); 0 quando não está. */
export function useStickyHeight() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const update = () => {
      const sticky = getComputedStyle(element).position === "sticky";
      root.style.setProperty("--contextbar-h", sticky ? `${element.offsetHeight}px` : "0px");
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    return () => { observer.disconnect(); window.removeEventListener("resize", update); root.style.removeProperty("--contextbar-h"); };
  }, []);
  return ref;
}

/**
 * Carimbo de contexto fiscal (RF-01): ambiente, raiz, PA, métrica, corte e cobertura sempre visíveis nas rotas fiscais.
 * O escopo vem da demonstração; não há seletor porque o endpoint não aceita parâmetros (05A pendente).
 * Cobertura: a barra não consulta /api/v1/cobertura e nunca usa o flag da fixture; por isso diz "Não verificada"
 * e aponta para Relatórios, onde a cobertura real é lida (ADR 008, SPEC 05C).
 */
export function ContextBar() {
  const demo = useDemoScope();
  const onReports = usePath() === "/relatorios";
  const context = demo.data?.context;
  const ref = useStickyHeight();
  let cells: ReactNode;
  if (context) {
    cells = <>
      <Cell term="Ambiente"><DemoBadge /></Cell>
      <Cell term="Raiz do CNPJ"><span className="font-mono tabular">{context.raiz}</span></Cell>
      <Cell term="PA"><span className="tabular">{context.paLabel}</span></Cell>
      <Cell term="Métrica">{context.metricaLabel}</Cell>
      <Cell term="Corte">Não se aplica<span className="sr-only"> à demonstração</span></Cell>
      <Cell term="Cobertura">
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone="neutral"><ShieldQuestion size={12} aria-hidden />{contextCoverageLabel()}</Badge>
          {/* Em /relatorios a cobertura real já está na página; o link para si mesma seria ruído. */}
          {onReports ? null : <Link to="/relatorios" className="text-[13px] font-medium text-brand underline underline-offset-4">Ver cobertura real</Link>}
        </span>
      </Cell>
    </>;
  } else if (demo.error) {
    cells = <div className="flex flex-wrap items-center gap-3 px-gutter py-2 text-sm" role="alert">
      <span className="font-medium text-destructive">Contexto indisponível.</span>
      <Button variant="outline" size="sm" onClick={demo.retry}>Tentar novamente</Button>
    </div>;
  } else {
    cells = <div role="status" className="flex gap-6 px-gutter py-2.5"><span className="sr-only">Carregando contexto</span>
      {[64, 80, 56, 96, 72].map((width) => <span key={width} aria-hidden className="h-5 animate-pulse rounded-hair bg-mesa" style={{ width }} />)}
    </div>;
  }
  const summary = context ? `Demonstração · ${context.raiz} · ${context.paLabel}` : demo.error ? "Contexto indisponível" : "Carregando contexto…";
  return <section ref={ref} aria-label="Contexto fiscal" className="z-20 border-b border-regua bg-folha lg:sticky lg:top-14">
    <details className="group md:hidden">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-gutter text-sm [&::-webkit-details-marker]:hidden">
        <span className="text-muted-foreground">Contexto</span>
        <span className="truncate font-medium">{summary}</span>
        <ChevronDown size={16} aria-hidden className="ml-auto shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      {context
        ? <dl className="m-0 grid grid-cols-2 border-t border-regua [&>div]:border-b [&>div]:border-regua [&>div:nth-child(odd)]:border-r [&>div:nth-last-child(-n+2)]:border-b-0">{cells}</dl>
        : <div className="border-t border-regua">{cells}</div>}
    </details>
    {context
      ? <dl className="m-0 hidden min-h-11 flex-wrap items-center gap-x-5 gap-y-1.5 px-gutter py-2 md:flex">{cells}</dl>
      : <div className="hidden md:block">{cells}</div>}
  </section>;
}
