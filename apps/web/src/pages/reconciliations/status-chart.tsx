import { Cell, Pie, PieChart } from "recharts";
import { ChartContainer } from "@/components/ui/chart";

const chartConfig = { count: { label: "Documentos" } };
export type DonutPoint = { label: string; count: number; fill: string; stroke?: string };

/**
 * Rosca de 146 px (05G). Só visual: a legenda ao lado traz as mesmas contagens em texto e o resumo vai em role=img.
 * "Só SAP" é anel (fatia em Folha com traço sólido), igual à bolinha da legenda.
 */
export default function StatusChart({ points, summary, center }: { points: DonutPoint[]; summary: string; center: string }) {
  const data = points.filter((point) => point.count > 0);
  return <div className="relative mx-auto h-[146px] w-[146px]">
    <ChartContainer config={chartConfig} role="img" aria-label={summary} className="h-[146px] w-[146px] !aspect-auto">
      {/* Sem camada de teclado do Recharts: o SVG focável não tinha foco visível e repetia o que role=img e a legenda dizem. */}
      <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }} accessibilityLayer={false}>
        <Pie data={data} dataKey="count" nameKey="label" innerRadius={55} outerRadius={73} paddingAngle={2} startAngle={90} endAngle={-270}
          isAnimationActive={false} rootTabIndex={-1}>
          {data.map((point) => <Cell key={point.label} fill={point.fill} stroke={point.stroke ?? "none"} strokeWidth={point.stroke ? 2 : 0} />)}
        </Pie>
      </PieChart>
    </ChartContainer>
    <p aria-hidden className="pointer-events-none absolute inset-0 m-0 flex flex-col items-center justify-center text-center">
      <span className="text-base leading-5 font-bold tabular">{center}</span>
      <span className="text-xs text-muted-foreground">conciliados</span>
    </p>
  </div>;
}
