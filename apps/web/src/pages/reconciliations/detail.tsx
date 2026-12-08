import type { ReactNode, Ref } from "react";
import { X } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { PendingList } from "@/components/states";
import { StatusDot } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { explain, type ViewRow } from "@/lib/demo";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { analysisCardClass } from "./analysis-card";

/** Cada par é uma linha de largura total: o divisor entre linhas é contínuo (sem o vão de uma grade com gap). */
function Line({ term, children, strong }: { term: string; children: ReactNode; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-4 py-2">
    <dt className="text-muted-foreground">{term}</dt>
    <dd className={cn("m-0 text-right tabular", strong ? "font-semibold" : "font-medium")}>{children}</dd>
  </div>;
}

/** Detalhe do documento como card do painel de análise (05G): acima da lista abaixo de 1720 px, coluna de 360 px a partir de 1720 px. */
export function Detail({ row, headingRef, onClose }: { row: ViewRow; headingRef: Ref<HTMLHeadingElement>; onClose(): void }) {
  return <aside aria-labelledby="detalhe-heading" className={cn(analysisCardClass, "bg-folha")}>
    <header className="flex items-start justify-between gap-3 border-b border-regua px-5 py-4">
      <div className="min-w-0">
        <h2 id="detalhe-heading" ref={headingRef} tabIndex={-1} className="m-0 text-base leading-6 font-semibold outline-none">Detalhe do documento</h2>
        <p className="m-0 mt-1 font-mono text-[13px] break-all text-muted-foreground">{row.chave}</p>
      </div>
      <Button variant="ghost" size="sm" onClick={onClose}><X size={16} aria-hidden />Fechar<span className="sr-only"> detalhe</span></Button>
    </header>
    <div className="grid gap-3 px-5 py-4">
      <div className="flex flex-wrap items-center gap-3 text-sm"><StatusDot status={row.status} /><DemoBadge /></div>
      <dl className="m-0 divide-y divide-regua border-y border-regua text-sm">
        <Line term="Receita">{formatMoney(row.receita)}</Line>
        <Line term="SAP">{formatMoney(row.sap)}</Line>
        <Line term="SAP − Receita" strong>{formatSignedMoney(row.delta)}</Line>
      </dl>
      <p className="m-0 max-w-[70ch] text-sm">{explain(row)}</p>
      <PendingList ids={["origem", "tratativas"]} variant="rule" className="-mx-5 px-5" />
    </div>
  </aside>;
}
