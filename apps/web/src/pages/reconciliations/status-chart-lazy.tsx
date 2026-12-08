import { Component, lazy, type ReactNode, Suspense } from "react";
import { LoadingState } from "@/components/states";
import type { BridgeBar } from "@/lib/demo";
import type { DonutPoint } from "./status-chart";

// F1: o Recharts fica num chunk próprio, baixado só com o gráfico; a lista, a legenda e os filtros não esperam por ele.
const StatusChart = lazy(() => import("./status-chart"));
const BridgeChart = lazy(() => import("./bridge-chart"));

/** Falha de carga ou de render do gráfico fica contida no card, na mesma altura; o texto ao lado traz os mesmos valores. */
class ChartBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** Rosca: 146 px no carregamento, no gráfico e na falha (sem salto de layout). */
export function StatusChartLazy({ points, summary, center }: { points: DonutPoint[]; summary: string; center: string }) {
  return <ChartBoundary fallback={<p role="status" className="m-0 flex h-[146px] items-center justify-center text-center text-sm text-muted-foreground">
      Gráfico indisponível. A legenda traz as mesmas contagens.
    </p>}>
    <Suspense fallback={<div className="h-[146px] w-full"><LoadingState label="Carregando gráfico" lines={4} /></div>}>
      <StatusChart points={points} summary={summary} center={center} />
    </Suspense>
  </ChartBoundary>;
}

/** Ponte em cascata: 220 px no carregamento, no gráfico e na falha; a lista ao lado traz os valores exatos. */
export function BridgeChartLazy({ bars, summary }: { bars: BridgeBar[]; summary: string }) {
  return <ChartBoundary fallback={<p role="status" className="m-0 flex h-[220px] items-center text-sm text-muted-foreground">
      Gráfico indisponível. A lista traz os mesmos valores.
    </p>}>
    <Suspense fallback={<div className="h-[220px] w-full"><LoadingState label="Carregando gráfico da ponte" lines={5} /></div>}>
      <BridgeChart bars={bars} summary={summary} />
    </Suspense>
  </ChartBoundary>;
}
