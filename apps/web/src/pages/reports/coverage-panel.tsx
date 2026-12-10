import { RefreshCw } from "lucide-react";
import { EmptyState, ErrorState, LoadingState, PendingList } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { api } from "@/lib/api";
import { coverageOutcome, coverageQuery, coverageSchema } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { coverageMetric, type RelState } from "@/lib/relatorios";
import { useResource } from "@/lib/use-resource";
import { CoverageCards } from "./coverage-cards";

/**
 * Cobertura real lida do banco (/api/v1/cobertura) para a matriz e o PA selecionados. É independente dos números do
 * cenário sintético acima: a cobertura real nunca é COMPLETA nesta fase (ADR 008/010).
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

  return <Panel title="Cobertura real no banco" headingId="cobertura-heading" bodyClassName="p-0"
    description={<>Matriz <span className="font-mono">{state.raiz}</span> · PA <span className="tabular">{formatPa(state.pa)}</span> · métrica {metrica === "CREDITO_APURADO" ? "Crédito apurado" : "Débito apurado"}. Lida de /api/v1/cobertura.</>}
    actions={query && <Button variant="outline" size="sm" onClick={coverage.retry} disabled={coverage.loading}>
      <RefreshCw size={14} aria-hidden />Atualizar
    </Button>}>
    <Alert tone="info" className="m-gutter font-normal">
      Esta cobertura vem do banco e não se aplica aos números acima, que vêm do cenário sintético com cobertura declarada.
    </Alert>
    {body}
  </Panel>;
}
