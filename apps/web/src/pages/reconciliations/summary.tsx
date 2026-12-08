import { type ReactNode, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp, CircleCheck, Equal, TriangleAlert } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { STATUS_STYLE, StatusDot } from "@/components/status-badge";
import { Alert, Badge } from "@/components/ui/card";
import { bridgeBars, type DemoView, sideCounts, STATUS_LABEL, unpairedValue } from "@/lib/demo";
import { formatCents, formatSignedCents } from "@/lib/money";
import { SITUACOES } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { AnalysisCard, AnalysisCardHeader, analysisCardClass } from "./analysis-card";
import { BridgeChartLazy, StatusChartLazy } from "./status-chart-lazy";

/** Card de resumo: título 18/24 medium, selo à direita e divisor; fundo do card de resumo (05G). */
function SummaryCard({ id, title, badge, children, className }: { id: string; title: ReactNode; badge: ReactNode; children: ReactNode; className?: string }) {
  return <section aria-labelledby={id} className={cn(analysisCardClass, "bg-analise-resumo-card px-5 py-5 xl:px-7", className)}>
    {/* Título curto em uma linha e selo à direita, como no template ("Income" + "Today"). */}
    <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-regua pb-3">
      <h3 id={id} className="m-0 text-lg leading-6 font-medium">{title}</h3>
      <span className="mt-0.5">{badge}</span>
    </header>
    {children}
  </section>;
}

function Lines({ items }: { items: [string, ReactNode][] }) {
  return <dl className="m-0 mt-3 grid gap-1.5 text-sm">
    {items.map(([term, value]) => <div key={term} className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{term}</dt><dd className="m-0 font-medium tabular">{value}</dd>
    </div>)}
  </dl>;
}

/** Diferença SAP − Receita em texto, com sinal e ícone de direção; sem cor de bom/ruim (não é juízo fiscal). */
function DiffIndicator({ diff }: { diff: bigint }) {
  const Icon = diff > 0n ? ArrowUp : diff < 0n ? ArrowDown : Equal;
  return <span className="inline-flex items-center gap-1 text-sm font-medium">
    <Icon size={16} aria-hidden className="shrink-0" />
    <span className="tabular">{formatSignedCents(diff)}</span>
    <span className="font-normal text-muted-foreground">SAP − Receita</span>
  </span>;
}

const kpi = "m-0 mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1";
const kpiValue = "text-[28px] leading-10 font-bold tracking-[-0.01em] tabular [overflow-wrap:anywhere]";

/** Coluna "Resumo do período" (05G): Receita, SAP com a diferença e distribuição por situação. Tudo é fixture (selo). */
export function Summary({ view }: { view: DemoView }) {
  const { totals, counts, rows, context } = view;
  const sides = sideCounts(rows);
  const total = rows.length;
  const points = SITUACOES.filter((status) => status !== "cobertura_pendente" || counts[status] > 0).map((status) => ({
    status, label: STATUS_LABEL[status], count: counts[status],
    fill: status === "so_sap" ? "var(--folha)" : STATUS_STYLE[status].fill,
    stroke: status === "so_sap" ? STATUS_STYLE[status].fill : undefined,
  }));
  const summary = `Documentos por situação: ${points.map((point) => `${point.label} ${point.count}`).join("; ")}.`;
  const center = `${counts.conciliado} de ${total}`;
  const metric = <Badge tone="neutral">Débito apurado</Badge>;
  return <section aria-labelledby="resumo-heading" className="bg-analise-resumo-bg px-4 py-6 md:px-6 xl:px-7 xl:py-8">
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
      <div className="min-w-0">
        <h2 id="resumo-heading" className="m-0 text-xl leading-[30px] font-medium">Resumo do período</h2>
        <p className="m-0 text-sm text-muted-foreground tabular">PA {context.paLabel} · raiz <span className="font-mono">{context.raiz}</span> · sem corte</p>
      </div>
      <DemoBadge />
    </div>
    <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-1">
      {/* O PA já está no subtítulo da coluna; o selo diz a métrica e o h3 a repete só para leitores de tela. */}
      <SummaryCard id="kpi-receita" title={<><span className="sr-only">Débito apurado · </span>Receita</>} badge={metric}>
        <p className={kpi}><span className={kpiValue}>{formatCents(totals.receita)}</span></p>
        <Lines items={[["Documentos na Receita", sides.receita], ["Sem par no SAP", unpairedValue(view, counts.so_receita)]]} />
      </SummaryCard>
      <SummaryCard id="kpi-sap" title={<><span className="sr-only">Débito apurado · </span>SAP</>} badge={metric}>
        <p className={kpi}><span className={kpiValue}>{formatCents(totals.sap)}</span><DiffIndicator diff={totals.diff} /></p>
        <Lines items={[["Documentos no SAP", sides.sap], ["Sem par na Receita", unpairedValue(view, counts.so_sap)]]} />
      </SummaryCard>
      <SummaryCard id="distribuicao-heading" title="Por situação" className="md:col-span-2 lg:col-span-1"
        badge={<Badge tone="neutral"><span className="tabular">{total}</span> documentos</Badge>}>
        {total === 0
          ? <p className="m-0 mt-4 text-sm text-muted-foreground">Sem documentos para distribuir.</p>
          : <div className="mt-4"><StatusChartLazy points={points} summary={summary} center={center} /></div>}
        <ul className="m-0 mt-4 grid list-none gap-x-8 gap-y-2 p-0 text-sm md:max-xl:grid-cols-2 lg:max-xl:grid-cols-1" aria-label="Legenda: documentos por situação">
          {points.map((point) => <li key={point.status} className="flex items-center justify-between gap-3">
            <StatusDot status={point.status} />
            <span className="font-medium tabular">{point.count}</span>
          </li>)}
        </ul>
      </SummaryCard>
    </div>
  </section>;
}

/** ≥640 px (`sm`): abaixo disso a ponte mostra só a lista, porque cinco colunas não cabem com rótulos legíveis. */
const smQuery = () => window.matchMedia("(min-width: 640px)");
const isSm = () => smQuery().matches;
function subscribeSm(onChange: () => void) {
  const query = smQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * "Ponte Receita → SAP" (05G): cascata + lista ordenada com os valores exatos. Sem acumulado negativo desenhável, só a
 * lista com aviso. Fecha em centavos ou alerta (role=alert) que os totais informados não batem com as linhas.
 */
export function BridgeCard({ view }: { view: DemoView }) {
  const { bridge, counts } = view;
  const semDocumentos = view.rows.length === 0;
  const wide = useSyncExternalStore(subscribeSm, isSm, () => true);
  const incluiPendente = bridge.pendente !== 0n || counts.cobertura_pendente > 0;
  const bars = bridgeBars(bridge, incluiPendente);
  const steps = [
    { label: "Receita", value: formatCents(bridge.receita), total: true },
    { label: "Ajuste de valor (divergentes)", value: formatSignedCents(bridge.ajusteValor) },
    { label: "Só Receita", value: formatSignedCents(bridge.soReceita) },
    { label: "Só SAP", value: formatSignedCents(bridge.soSap) },
    ...(incluiPendente ? [{ label: "Cobertura pendente", value: formatSignedCents(bridge.pendente) }] : []),
    { label: "SAP", value: formatCents(bridge.sap), total: true },
  ];
  const summary = `Ponte Receita para SAP: ${steps.map((step) => `${step.label} ${step.value}`).join("; ")}.`;
  return <AnalysisCard aria-labelledby="ponte-heading">
    <AnalysisCardHeader title="Ponte Receita → SAP" headingId="ponte-heading"
      description="Cada documento contribui com SAP − Receita, agrupado pela situação exibida."
      actions={<ul className="m-0 flex list-none gap-4 p-0 text-sm text-muted-foreground" aria-label="Legenda da ponte">
        <li className="flex items-center gap-2"><span aria-hidden className="size-3 rounded-pill bg-primary forced-colors:bg-[CanvasText]" />Totais</li>
        <li className="flex items-center gap-2"><span aria-hidden className="size-3 rounded-pill bg-signal-neutral forced-colors:bg-[CanvasText]" />Ajustes</li>
      </ul>} />
    {/* Totais divergentes: o alerta vem logo abaixo do cabeçalho, antes do gráfico, e não só ao pé da lista. */}
    {!bridge.fecha && <Alert tone="error" className="mt-4">
      A ponte não fecha: os totais informados não batem com as linhas. Verifique a fonte.
    </Alert>}
    {/* Gráfico ao lado da lista só ≥1360 px; abaixo disso ocupa a largura toda e a lista vem embaixo. */}
    <div className={cn("mt-4 grid gap-6", !semDocumentos && "min-[1360px]:grid-cols-[minmax(0,1fr)_minmax(240px,300px)] min-[1360px]:items-start")}>
      {semDocumentos
        // Sem documentos não há cascata a desenhar: só a lista com os totais.
        ? null
        : bars.length > 0
          // Abaixo de 640 px cinco colunas não cabem com rótulos legíveis; a lista traz os mesmos valores.
          // Não monta escondido: o Recharts com largura 0 avisa no console e o chunk seria baixado à toa.
          ? (wide ? <BridgeChartLazy bars={bars} summary={summary} /> : null)
          : <p role="status" className="m-0 text-sm text-muted-foreground">A ponte tem acumulado negativo e não pode ser desenhada. A lista traz os valores exatos.</p>}
      <div className="grid gap-3">
        <ol className="m-0 grid list-none divide-y divide-regua p-0 text-sm">
          {steps.map((step) => <li key={step.label} className={cn("flex items-baseline justify-between gap-3 py-2", step.total && "font-semibold")}>
            <span className={step.total ? undefined : "text-muted-foreground"}>{step.label}</span>
            <span className="tabular">{step.value}</span>
          </li>)}
        </ol>
        {bridge.fecha
          ? <p className="m-0 flex items-start gap-1.5 text-sm text-success">
              <CircleCheck size={16} aria-hidden className="mt-0.5 shrink-0" /><span>A ponte fecha: totais e linhas batem em centavos.</span>
            </p>
          : <p className="m-0 flex items-start gap-1.5 text-sm font-medium text-destructive">
              <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0" /><span>Não fecha em centavos; veja o alerta acima.</span>
            </p>}
      </div>
    </div>
  </AnalysisCard>;
}
