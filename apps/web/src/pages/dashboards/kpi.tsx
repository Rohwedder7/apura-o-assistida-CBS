import { Children, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { type Comparacao, comparacaoTexto, kpiTexto } from "@/lib/dashboards";
import { cn } from "@/lib/utils";
import { DrillButton } from "./drill";

const ICONE = { alta: ArrowUp, baixa: ArrowDown, igual: Minus, sem: null } as const;

/**
 * Indicador com valor exato e comparação ao mês anterior em texto (ícone pela direção; sem cor de bom/ruim). A lacuna
 * (PA sem lote) e a ausência têm palavras próprias. O botão abre /relatorios com o mesmo indicador.
 */
export function KpiCard({ rotulo, valor, semDados, comparacao, paAnterior, paCalendario, href, nota }: {
  rotulo: string; valor: string | null; semDados: boolean; comparacao?: Comparacao; paAnterior: string | null; paCalendario: string;
  href?: string; nota?: ReactNode;
}) {
  const delta = comparacao ? comparacaoTexto(comparacao, paAnterior, paCalendario) : null;
  const Icone = delta ? ICONE[delta.direcao] : null;
  return <div className="grid content-start gap-1.5 bg-folha px-gutter py-3">
    <dt className="text-[13px] font-medium text-muted-foreground">{rotulo}</dt>
    <dd className={cn("m-0 text-xl leading-7 font-semibold tabular", (semDados || valor === null) && "text-base font-medium text-muted-foreground")}>
      {kpiTexto(valor, semDados)}
    </dd>
    {delta && <dd className="m-0 flex items-start gap-1 text-[13px] text-tinta-2">
      {Icone && <Icone size={14} aria-hidden className="mt-0.5 shrink-0" />}<span>{delta.texto}</span>
    </dd>}
    {nota && <dd className="m-0 text-xs text-muted-foreground">{nota}</dd>}
    {href && !semDados && <dd className="m-0 pt-1"><DrillButton href={href} contexto={rotulo} /></dd>}
  </div>;
}

/** Grade de indicadores: 1 coluna em 390, 2 em ≥768, 4 em ≥1280 (filetes de 1 px entre cartões, sem caixa dentro de caixa). */
export function KpiGrid({ titulo, id, children, descricao }: { titulo: string; id: string; children: ReactNode; descricao?: ReactNode }) {
  const n = Children.count(children);
  const colunas = n === 3 ? 3 : 4;
  // Células vazias completam a última linha (o fundo da grade é o filete), por largura.
  const fillers = [
    ...Array.from({ length: n % 2 }, (_, i) => <div key={`md${i}`} aria-hidden className="hidden bg-folha md:block xl:hidden" />),
    ...Array.from({ length: (colunas - (n % colunas)) % colunas }, (_, i) => <div key={`xl${i}`} aria-hidden className="hidden bg-folha xl:block" />),
  ];
  return <section aria-labelledby={id} className="min-w-0 rounded-surface border border-regua bg-folha">
    <header className="grid gap-0.5 px-gutter py-2.5">
      <h2 id={id} tabIndex={-1} className="m-0 text-base font-semibold tracking-[-0.01em] outline-none">{titulo}</h2>
      {descricao && <p className="m-0 max-w-[100ch] text-[13px] text-muted-foreground">{descricao}</p>}
    </header>
    <dl className={cn("m-0 grid gap-px border-t border-regua bg-regua md:grid-cols-2", colunas === 3 ? "xl:grid-cols-3" : "xl:grid-cols-4")}>{children}{fillers}</dl>
  </section>;
}
