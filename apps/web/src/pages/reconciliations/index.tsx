import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Ban, Search } from "lucide-react";
import { CapabilityNotice, EmptyState, ErrorState, LoadingState, NoCompanyState } from "@/components/states";
import { useAuth } from "@/lib/auth";
import { semEmpresaLiberada } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PENDING } from "@/lib/capabilities";
import { describeFilters, emptyKind, filterRows } from "@/lib/demo";
import { useDemoScope } from "@/lib/demo-scope";
import { navigate, usePath, useSearch } from "@/lib/router";
import { cn } from "@/lib/utils";
import { buildReconSearch, clampPage, cleanQuery, MAX_QUERY, parseReconSearch, type ReconFilters, type Situacao } from "@/lib/url-state";
import { AnalysisCard, AnalysisCardHeader } from "./analysis-card";
import { ContextCard, ContextStrip } from "./context-card";
import { Detail } from "./detail";
import { PAGE_SIZE, Results } from "./results";
import { StatusFilter } from "./status-filter";
import { BridgeCard, Summary } from "./summary";

/** Devolve o foco ao botão "Detalhes" visível (tabela ≥640px ou cartão <640px) da linha. */
function focusTrigger(chave: string) {
  const triggers = document.querySelectorAll<HTMLElement>(`[data-detail-trigger="${CSS.escape(chave)}"]`);
  const visible = Array.from(triggers).find((element) => element.offsetParent !== null);
  visible?.focus();
}

/** Raiz do painel de análise (05G): tokens --analise-* via [data-painel="analise"]; o h1 da rota existe só para leitores de tela. */
function Painel({ children, className }: { children: ReactNode; className?: string }) {
  return <div data-painel="analise" className={className}>
    <h1 className="sr-only">Conciliações</h1>
    {children}
  </div>;
}
const INSET = "px-4 py-5 md:px-6 md:py-6 xl:px-7";

export default function ReconciliationsPage() {
  const auth = useAuth();
  const semEmpresa = auth.session.status === "authenticated" && semEmpresaLiberada(auth.session.user);
  const demo = useDemoScope();
  const path = usePath();
  const search = useSearch();
  const { state, canonical } = useMemo(() => parseReconSearch(search), [search]);
  const [query, setQuery] = useState(state.q);
  const [missingDoc, setMissingDoc] = useState<string>();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousDoc = useRef(state.doc);
  const searchId = useId();

  const go = (next: Partial<ReconFilters>, push = false) => navigate(`${path}${buildReconSearch({ ...state, ...next })}`, !push);

  // URL inválida vira canônica sem criar entrada de histórico.
  useEffect(() => { if (canonical !== search) navigate(`${path}${canonical}`, true); }, [canonical, search, path]);
  // Mudança externa da query (Voltar, Limpar filtros) atualiza o campo.
  useEffect(() => { setQuery(state.q); }, [state.q]);
  // Busca com debounce de 250 ms; volta para a página 1.
  useEffect(() => {
    const value = cleanQuery(query);
    if (value === state.q) return;
    const timer = window.setTimeout(() => go({ q: value, pagina: 1 }), 250);
    return () => window.clearTimeout(timer);
  });

  const rows = demo.data?.rows;
  const filtered = useMemo(() => (rows ? filterRows(rows, state) : []), [rows, state]);
  const selected = rows?.find((row) => row.chave === state.doc);

  // Página fora do intervalo e documento inexistente: corrige a URL e avisa.
  useEffect(() => {
    if (!rows) return;
    const page = clampPage(state.pagina, filtered.length, PAGE_SIZE);
    if (state.doc && !selected) { setMissingDoc(state.doc); go({ doc: undefined, pagina: page }); return; }
    if (page !== state.pagina) go({ pagina: page });
  });

  // Foco: abrir leva ao título do detalhe; fechar (inclusive pelo Voltar) devolve ao gatilho da linha.
  useEffect(() => {
    const before = previousDoc.current;
    previousDoc.current = state.doc;
    if (state.doc && selected && state.doc !== before) headingRef.current?.focus();
    if (!state.doc && before) {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest("main") === null) focusTrigger(before);
    }
  }, [state.doc, selected]);

  const close = () => {
    const chave = state.doc;
    go({ doc: undefined });
    if (chave) window.setTimeout(() => focusTrigger(chave), 0);
  };
  const filtersActive = Boolean(state.situacao || state.q);
  const clearFilters = () => { setQuery(""); go({ situacao: undefined, q: "", pagina: 1 }); };

  if (demo.loading && !demo.data) return <Painel className={INSET}><LoadingState label="Carregando conciliação de demonstração" lines={6} /></Painel>;
  if (demo.error || !demo.data) {
    return <Painel className={INSET}>
      <ErrorState title="Não foi possível carregar a demonstração" error={demo.error ?? "Sem dados."} onRetry={demo.retry} />
    </Painel>;
  }

  const { counts, context } = demo.data;
  const total = demo.data.rows.length;
  const empty = emptyKind(total, filtered.length, state);

  // Busca do template: 48 px, sem borda, sombra de card e raio de superfície; borda em forced-colors.
  const searchBox = <div className="relative w-full md:ml-auto md:w-[366px]">
    <label htmlFor={searchId} className="sr-only">Buscar por chave do documento</label>
    <Input id={searchId} type="search" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={MAX_QUERY}
      name="q" placeholder="Buscar trecho da chave…" value={query} onChange={(event) => setQuery(event.target.value)}
      className="h-12 rounded-surface border-0 bg-folha pr-12 pl-5 text-base shadow-card forced-colors:border" />
    <Search size={20} aria-hidden className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-muted-foreground" />
  </div>;

  return <Painel className="xl:grid xl:min-h-[calc(100dvh-var(--topbar-h))] xl:grid-cols-[344px_minmax(0,1fr)]">
    <Summary view={demo.data} />
    <div className="grid min-w-0 content-start gap-5 bg-folha px-4 pb-6 md:px-6 xl:px-7 xl:pb-7">
      <ContextStrip context={context}>{searchBox}</ContextStrip>
      {semEmpresa && <NoCompanyState>A demonstração com dados sintéticos continua disponível; empresas cadastradas e ambientes da Receita só aparecem com acesso liberado.</NoCompanyState>}
      {missingDoc && <Alert tone="warning" bodyClassName="flex items-start justify-between gap-3">
        <span>O documento <code className="font-mono break-all">{missingDoc}</code> não está nesta demonstração. O detalhe foi fechado.</span>
        <Button variant="ghost" size="sm" onClick={() => setMissingDoc(undefined)}>Dispensar</Button>
      </Alert>}
      <ContextCard context={context} filters={<StatusFilter counts={counts} total={total} value={state.situacao}
        onChange={(situacao: Situacao | undefined) => go({ situacao, pagina: 1 })} />} />
      {/* A coluna de 360 px (≥1720) só existe com o detalhe aberto; abaixo disso o detalhe fica acima da lista, para a
          tabela caber inteira (em 1536 a coluna lateral cortava "Detalhes"). */}
      <div className={cn("grid grid-cols-[minmax(0,1fr)] items-start gap-5", selected && "min-[1720px]:grid-cols-[minmax(0,1fr)_360px]")}>
        {selected && <div className="min-[1720px]:sticky min-[1720px]:top-[calc(var(--topbar-h)+var(--contextbar-h)+16px)] min-[1720px]:col-start-2 min-[1720px]:row-start-1">
          <Detail row={selected} headingRef={headingRef} onClose={close} />
        </div>}
        <AnalysisCard aria-labelledby="documentos-heading" className="min-[1720px]:col-start-1 min-[1720px]:row-start-1">
          <AnalysisCardHeader title="Documentos" headingId="documentos-heading"
            description="Receita × SAP em reais. Diferença sempre SAP − Receita."
            actions={<>
              <p className="m-0 text-sm text-muted-foreground tabular" role="status" aria-live="polite">
                {filtered.length === total ? `${total} documentos` : `${filtered.length} de ${total} documentos`}
              </p>
              {filtersActive && <Button variant="ghost" size="sm" onClick={clearFilters}>Limpar filtros</Button>}
            </>} />
          {empty === "sem-documentos"
            ? <EmptyState embedded live={false} className="px-0" title="A demonstração não tem documentos">
                O conjunto sintético de demonstração não trouxe nenhum documento. Nada é simulado para preencher a lista.
              </EmptyState>
            : empty === "filtro"
              ? <EmptyState embedded live={false} className="px-0" title="Nenhum documento corresponde aos filtros"
                  action={<Button variant="outline" size="sm" onClick={clearFilters}>Limpar filtros</Button>}>
                  <span className="font-medium text-foreground">{describeFilters(state).join(" · ")}.</span>{" "}
                  A busca compara trechos da chave de 44 dígitos.
                </EmptyState>
              : <Results rows={filtered} pagina={state.pagina} selected={state.doc}
                  onPage={(pagina) => go({ pagina })} onOpen={(doc) => go({ doc }, doc !== state.doc)} />}
          <div className="mt-2 grid gap-2 border-t border-regua pt-3">
            <CapabilityNotice id="motor" />
            <p className="m-0 flex items-center gap-1.5 text-[13px] text-muted-foreground" title={PENDING.exportacao.text}>
              <Ban size={14} aria-hidden className="shrink-0" />Exportação indisponível · SPEC 05B
            </p>
          </div>
        </AnalysisCard>
      </div>
      <BridgeCard view={demo.data} />
    </div>
  </Painel>;
}
