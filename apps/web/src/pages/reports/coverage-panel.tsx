import { RefreshCw } from "lucide-react";
import { EmptyState, ErrorState, LoadingState, PendingList } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { api } from "@/lib/api";
import { coverageOutcome, coverageQuery, coverageSchema } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { coverageMetric, type RelState } from "@/lib/relatorios";
import { useResource } from "@/lib/use-resource";
import { CoverageCards } from "./coverage-cards";

/**
 * Cobertura real lida do banco (/api/v1/cobertura) para a matriz, o PA e a métrica apurada da visão, mostrada no drawer
 * "Detalhes da cobertura" (SPEC 05J). Desde a 05I os relatórios leem a Receita do banco; esta leitura detalha a mesma
 * cobertura persistida (lotes, conflitos, lacunas), que nunca é COMPLETA nesta fase (ADR 008/010).
 */
export function RealCoverage({ state }: { state: RelState }) {
  const metrica = coverageMetric(state.visao);
  const query = coverageQuery({ baseCnpj: state.raiz, pa: state.pa, metrica });
  const coverage = useResource((signal) => api("GET", query ?? "", coverageSchema, undefined, signal), [query], Boolean(query));
  const fresh = coverage.data && coverage.data.escopo.baseCnpj === state.raiz && coverage.data.escopo.pa === state.pa ? coverage.data : undefined;

  let body;
  if (!query) body = <EmptyState embedded title="Escopo sem consulta de cobertura">A matriz ou o PA não está no formato consultável.</EmptyState>;
  else if (coverage.loading && !fresh) body = <LoadingState label="Consultando cobertura real" className="p-gutter" lines={4} />;
  else if (coverage.error && coverageOutcome(coverage.error) === "sem-sincronizacao") body = <div>
    <EmptyState embedded title="Nenhuma sincronização registrada para este escopo">
      A cobertura real só existe depois de uma sincronização com a Receita para a raiz {state.raiz}. Sem ela, a situação não é inventada.
    </EmptyState>
    <PendingList ids={["sincronizacao"]} className="mx-gutter mb-gutter" />
  </div>;
  else if (coverage.error) body = <ErrorState title="Não foi possível consultar a cobertura" error={coverage.error} onRetry={coverage.retry} embedded />;
  else if (fresh) body = <CoverageCards data={fresh} />;

  return <section aria-labelledby="cobertura-heading" className="border-t border-regua">
    <div className="flex flex-wrap items-start justify-between gap-3 px-gutter pt-3">
      <div className="min-w-0">
        <h3 id="cobertura-heading" className="m-0 text-sm font-semibold">Cobertura real no banco</h3>
        <p className="m-0 mt-0.5 max-w-[70ch] text-[13px] text-muted-foreground">Matriz <span className="font-mono">{state.raiz}</span> · PA <span className="tabular">{formatPa(state.pa)}</span> · métrica {metrica === "CREDITO_APURADO" ? "Crédito apurado" : "Débito apurado"}.</p>
      </div>
      {query && <Button variant="outline" size="sm" onClick={coverage.retry} disabled={coverage.loading}><RefreshCw size={14} aria-hidden />Atualizar</Button>}
    </div>
    <Alert tone="info" className="m-gutter font-normal">
      Os relatórios leem a Receita do banco (desde a 05I); esta é a mesma cobertura persistida, com lotes, conflitos e lacunas. O SAP da demonstração tem cobertura declarada pelo cenário sintético.
    </Alert>
    {body}
  </section>;
}
