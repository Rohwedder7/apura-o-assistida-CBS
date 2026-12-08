import { RefreshCw } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState, PendingList } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { api } from "@/lib/api";
import { coverageOutcome, coverageQuery, coverageSchema } from "@/lib/coverage";
import { useDemoScope } from "@/lib/demo-scope";
import { useResource } from "@/lib/use-resource";
import { CoverageCards } from "./coverage-cards";
import { ReportCatalog } from "./report-catalog";

export default function ReportsPage() {
  const demo = useDemoScope();
  const context = demo.data?.context;
  const query = context ? coverageQuery({ baseCnpj: context.raiz, pa: context.pa, metrica: context.metricaV1 }) : undefined;
  const coverage = useResource((signal) => api("GET", query ?? "", coverageSchema, undefined, signal), [query], Boolean(query));
  const scopeLabel = context ? `Raiz ${context.raiz} · PA ${context.paLabel} · ${context.metricaLabel}` : undefined;

  let body;
  if (demo.loading && !demo.data) body = <LoadingState label="Carregando escopo da demonstração" className="p-gutter" />;
  else if (demo.error) body = <ErrorState title="Escopo da demonstração indisponível" error={demo.error} onRetry={demo.retry} embedded />;
  else if (!query) body = <EmptyState embedded title="Escopo sem consulta de cobertura">
    A métrica ou o período da demonstração não corresponde a um escopo consultável em /api/v1/cobertura.
  </EmptyState>;
  else if (coverage.loading && !coverage.data) body = <LoadingState label="Consultando cobertura" className="p-gutter" lines={4} />;
  else if (coverage.error && coverageOutcome(coverage.error) === "sem-sincronizacao") body = <div>
    <EmptyState embedded title="Nenhuma sincronização registrada para este escopo">
      A cobertura real só existe depois de uma sincronização com a Receita para a raiz {context?.raiz}. Sem ela, a situação não é inventada.
    </EmptyState>
    <PendingList ids={["sincronizacao"]} className="mx-gutter mb-gutter" />
  </div>;
  else if (coverage.error) body = <ErrorState title="Não foi possível consultar a cobertura" error={coverage.error} onRetry={coverage.retry} embedded />;
  else if (coverage.data) body = <CoverageCards data={coverage.data} />;

  return <>
    <PageHeader title="Relatórios" description="Cobertura real lida do banco e catálogo de relatórios com a dependência de cada um." />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Panel title="Cobertura" headingId="cobertura-heading" bodyClassName="p-0"
        description={<>Escopo da demonstração {scopeLabel ? <>· <span className="tabular">{scopeLabel}</span></> : null}. A situação vem de /api/v1/cobertura.</>}
        actions={<>
          <DemoBadge label="Escopo de demonstração" />
          {query && <Button variant="outline" size="sm" onClick={coverage.retry} disabled={coverage.loading}>
            <RefreshCw size={14} aria-hidden />Atualizar
          </Button>}
        </>}>
        {body}
      </Panel>
      <Panel title="Catálogo de relatórios" headingId="catalogo-heading" bodyClassName="p-0"
        description="Só o que tem dado real é gerado. O restante aparece com a dependência que falta.">
        <ReportCatalog />
      </Panel>
    </div>
  </>;
}
