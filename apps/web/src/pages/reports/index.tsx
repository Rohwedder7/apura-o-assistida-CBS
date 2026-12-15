import { useEffect, useRef } from "react";
import { DemoBadge } from "@/components/demo-mark";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { FlaskConical, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Panel } from "@/components/ui/card";
import { detailFocusPlan } from "@/lib/conciliacoes";
import { formatPa } from "@/lib/demo";
import {
  AMBIENTE_REL_LABEL, applyFiltersState, buildRelSearch, changeAmbienteState, changeVisaoState, clearFiltersState, closeDocState, DEFAULT_REL, fetchDetalhe,
  fetchAmbientes, fetchDocumentos, fetchEscopos, fetchResumo, filtersFormKey, listKey, openDocState, pageState, parseRelSearch, type RelFilters,
  type RelState, summaryKey, toggleIndicatorState, toggleSituacaoState, VISAO_LABEL, VISOES, type Visao,
} from "@/lib/relatorios";
import { navigate, useSearch } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";
import { ContextStrip } from "./context-strip";
import { RealCoverage } from "./coverage-panel";
import { DETAIL_HEADING, DocumentDetail } from "./detail";
import { DOCS_HEADING, DocumentsPanel } from "./documents";
import { ReportFilters } from "./filters";
import { Indicators } from "./indicators";
import { ReportCatalog } from "./report-catalog";

const PATH = "/relatorios";

/** Carga ligada a uma chave: resposta de outra chave (escopo, filtro ou página anteriores) nunca é exibida. */
function useKeyed<T>(key: string, load: (signal: AbortSignal) => Promise<T>, enabled = true) {
  const resource = useResource(async (signal) => ({ key, value: await load(signal) }), [key], enabled);
  const fresh = resource.data?.key === key ? resource.data.value : undefined;
  return { data: fresh, error: resource.error, loading: resource.loading || (enabled && fresh === undefined && !resource.error), retry: resource.retry };
}

const focusById = (id: string) => window.requestAnimationFrame(() => document.getElementById(id)?.focus());
/** Botão Detalhes visível da linha (tabela ≥1440 px ou cartão abaixo). O id já passou pela validação. */
const findTrigger = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-detail-trigger="${CSS.escape(id)}"]`))
  .find((element) => element.offsetParent !== null);

export default function ReportsPage() {
  const search = useSearch();
  const { state, canonical } = parseRelSearch(search);
  const go = (next: RelState, replace = false) => navigate(`${PATH}${buildRelSearch(next)}`, replace);

  // URL fora do formato: normaliza sem nova entrada de histórico.
  useEffect(() => { if (canonical !== search) navigate(`${PATH}${canonical}`, true); }, [canonical, search]);

  const demo = state.ambiente === "demo";
  const ambientes = useResource((signal) => fetchAmbientes(signal), []);
  const escopos = useResource((signal) => fetchEscopos(state.ambiente, signal), [state.ambiente]);
  // Ambiente real: a matriz e o PA padrão da demonstração não existem lá; abre no primeiro escopo com lote.
  const inicial = !demo && escopos.data && !escopos.data.matrizes.some((m) => m.baseCnpj === state.raiz && m.pas.includes(state.pa))
    ? escopos.data.matrizes.find((m) => m.baseCnpj === state.raiz && m.pas.length) ?? escopos.data.matrizes.find((m) => m.pas.length)
    : undefined;
  useEffect(() => {
    if (inicial) navigate(`${PATH}${buildRelSearch({ ...state, raiz: inicial.baseCnpj, pa: inicial.pas[inicial.pas.length - 1], pagina: 1, doc: undefined })}`, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inicial?.baseCnpj, inicial?.pas.join(",")]);
  // Achado do navegador (06E): sem esperar o escopo, o ambiente real pedia a matriz padrão da demo (404) antes de redirecionar.
  const pronto = demo || Boolean(escopos.error) || (escopos.data !== undefined && !inicial);
  const resumo = useKeyed(summaryKey(state), (signal) => fetchResumo(state, signal), pronto);
  const lista = useKeyed(listKey(state), (signal) => fetchDocumentos(state, signal), pronto);
  const doc = state.doc;
  const detalhe = useKeyed(`${state.ambiente}|${state.raiz}|${state.pa}|${doc ?? ""}`, (signal) => fetchDetalhe(state, doc!, signal), Boolean(doc));

  // Foco: abrir leva ao título do detalhe; fechar (botão ou Voltar do navegador) devolve ao gatilho da mesma linha.
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(doc);
  useEffect(() => {
    const before = previous.current;
    previous.current = doc;
    const plan = detailFocusPlan(before, doc, before !== undefined && findTrigger(before) !== undefined);
    if (plan.kind === "heading") detailHeading.current?.focus();
    else if (plan.kind === "trigger") findTrigger(plan.id)?.focus();
    else if (plan.kind === "results") document.getElementById(DOCS_HEADING)?.focus();
  }, [doc]);
  // A linha pode chegar depois do fechamento (lista ainda carregando): reforço quando a lista fica pronta.
  const pendingTrigger = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = pendingTrigger.current;
    if (!id || !lista.data) return;
    pendingTrigger.current = undefined;
    if (document.activeElement === document.body) findTrigger(id)?.focus();
  }, [lista.data]);

  // aria-pressed alterna: pressionar de novo o indicador, a situação ou o Detalhes desfaz a seleção (SPEC 05I, P2).
  const selectIndicator = (id: string) => { go(toggleIndicatorState(state, id)); focusById(DOCS_HEADING); };
  const showAll = () => { go({ ...state, indicador: undefined, pagina: 1, doc: undefined }); focusById(DOCS_HEADING); };
  const applyFilters = (filters: RelFilters & { raiz: string; pa: string }) => go(applyFiltersState(state, filters));
  const clearFilters = () => go(clearFiltersState(state));
  const setSituacao = (situacao: string) => { go(toggleSituacaoState(state, situacao)); focusById(DOCS_HEADING); };
  const changeVisao = (visao: Visao) => go(changeVisaoState(state, visao));
  // Seletor de ambiente (SPEC 06E): só aparece com mais de uma opção; um ambiente real só é listado com lotes gravados.
  const opcoes = ambientes.data?.ambientes ?? [];
  const mostrarSeletor = opcoes.length > 1 || (opcoes.length === 1 && opcoes[0].environment !== state.ambiente);
  const closeDoc = () => {
    const id = doc;
    pendingTrigger.current = id;
    go(closeDocState(state), true);
    if (id) window.setTimeout(() => { if (document.activeElement === document.body) findTrigger(id)?.focus(); }, 0);
  };
  const openDoc = (id: string) => { if (id === doc) closeDoc(); else go(openDocState(state, id)); };
  const changePage = (pagina: number) => { go(pageState(state, pagina)); focusById(DOCS_HEADING); };

  const escopoVazio = resumo.error?.status === 404 && resumo.error.code === "RELATORIO_ESCOPO_SEM_DADOS";
  const defaultScope = state.raiz !== DEFAULT_REL.raiz || state.pa !== DEFAULT_REL.pa;

  return <>
    <PageHeader title="Relatórios"
      badges={<>{demo ? <DemoBadge label="Cenário sintético" />
        : <Badge tone={state.ambiente === "producao" ? "warning" : "info"}>{state.ambiente === "producao" ? <ShieldAlert size={12} aria-hidden /> : <FlaskConical size={12} aria-hidden />}Receita Federal · {AMBIENTE_REL_LABEL[state.ambiente]}</Badge>}
        <Badge tone="neutral">Evidência de software, não aprovação fiscal</Badge></>}
      description={demo
        ? "Créditos, débitos, saldo e conciliação Receita × SAP por documento. Cada indicador abre a lista exata de documentos que compõem o valor. Na demonstração, o lado Receita vem do simulador (lotes gravados no banco pela sincronização simulada) e o SAP, de um lote sintético."
        : `Créditos, débitos e saldo por documento com os lotes da Receita Federal (${AMBIENTE_REL_LABEL[state.ambiente]}) gravados no banco. O SAP não está disponível neste ambiente: a conciliação fica pendente e nenhum dado de demonstração é misturado.`} />
    {mostrarSeletor && <nav aria-label="Ambiente" className="mb-3">
      <ul className="m-0 flex list-none flex-wrap gap-1 rounded-pill border border-regua bg-folha p-1 sm:inline-flex">
        {opcoes.map((opcao) => {
          const next = changeAmbienteState(state, opcao.environment);
          return <li key={opcao.environment}>
            <a href={`${PATH}${buildRelSearch(next)}`} aria-current={state.ambiente === opcao.environment ? "page" : undefined}
              onClick={(event) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); go(next); }}
              className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium transition-colors pointer-coarse:min-h-11 motion-reduce:transition-none",
                state.ambiente === opcao.environment ? "bg-primary text-primary-foreground forced-colors:border-[3px] forced-colors:border-solid" : "text-tinta-2 hover:bg-mesa")}>
              {opcao.rotulo}<span className="text-xs font-normal">· {opcao.fonte}</span>
            </a>
          </li>;
        })}
      </ul>
    </nav>}
    <nav aria-label="Visões" className="mb-4">
      <ul className="m-0 flex list-none flex-wrap gap-1 rounded-pill border border-regua bg-folha p-1 sm:inline-flex">
        {VISOES.map((visao) => <li key={visao}>
          <a href={`${PATH}${buildRelSearch(changeVisaoState(state, visao))}`} aria-current={state.visao === visao ? "page" : undefined}
            onClick={(event) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); changeVisao(visao); }}
            className={cn("inline-flex min-h-9 items-center rounded-pill px-3.5 text-sm font-medium transition-colors pointer-coarse:min-h-11 motion-reduce:transition-none",
              state.visao === visao ? "bg-primary text-primary-foreground forced-colors:border-[3px] forced-colors:border-solid" : "text-tinta-2 hover:bg-mesa")}>
            {VISAO_LABEL[visao]}
          </a>
        </li>)}
      </ul>
    </nav>
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <ReportFilters key={filtersFormKey(state)} state={state} escopos={escopos.data} escoposFailed={Boolean(escopos.error)}
        onApply={applyFilters} onClear={clearFilters} />
      <ContextStrip state={state} contexto={resumo.data?.contexto} recorte={resumo.data?.recorte} />
      {escopoVazio
        ? <Panel title="Indicadores" headingId="indicadores-heading" bodyClassName="p-0">
            <EmptyState embedded title={demo ? "Sem dados do simulador para esta matriz e PA" : `Sem dados da Receita Federal (${AMBIENTE_REL_LABEL[state.ambiente]}) para esta matriz e PA`}
              action={demo && defaultScope ? <Button variant="outline" size="sm" onClick={() => go({ ...DEFAULT_REL, visao: state.visao })}>
                Ver matriz <span className="font-mono">{DEFAULT_REL.raiz}</span>, PA <span className="tabular">{formatPa(DEFAULT_REL.pa)}</span>
              </Button> : undefined}>
              Não há lote no banco com documentos da matriz <span className="font-mono">{state.raiz}</span> no PA{" "}
              <span className="tabular">{formatPa(state.pa)}</span>{demo ? " neste ambiente de demonstração" : ` em ${AMBIENTE_REL_LABEL[state.ambiente]}`}.{" "}
              {demo ? <>Sincronize os feeds de débitos e créditos em{" "}
                <a href="/sincronizacoes" className="text-brand underline underline-offset-2">Sincronizações</a> (simulador).</>
                : <>Escolha outra matriz ou PA nos filtros, ou consulte a Receita em{" "}
                <a href="/receita" className="text-brand underline underline-offset-2">Receita Federal</a>.</>} Nenhum total é exibido.
            </EmptyState>
          </Panel>
        : <>
          <Panel title="Indicadores" headingId="indicadores-heading" bodyClassName="p-0"
            description="Valores calculados pela aplicação somando os documentos do recorte. Selecione um indicador para ver a composição.">
            {resumo.error ? <ErrorState embedded title="Não foi possível carregar os indicadores" error={resumo.error} onRetry={resumo.retry} />
              : !resumo.data ? <LoadingState label="Carregando indicadores" lines={4} className="p-gutter" />
              : <Indicators resumo={resumo.data} state={state} onSelect={selectIndicator} onSituacao={setSituacao} />}
          </Panel>
          {doc && <DocumentDetail state={state} detalhe={detalhe.data} error={detalhe.error} loading={detalhe.loading}
            headingRef={detailHeading} headingId={DETAIL_HEADING} onClose={closeDoc} onRetry={detalhe.retry} />}
          <DocumentsPanel state={state} resumo={resumo.data} lista={lista.data} error={lista.error} loading={lista.loading}
            onRetry={lista.retry} onOpen={openDoc} onPage={changePage} onShowAll={showAll} onClear={clearFilters} />
        </>}
      {demo && <RealCoverage state={state} />}
      <Panel title="Catálogo de relatórios" headingId="catalogo-heading" bodyClassName="p-0"
        description="Só o que tem dado é gerado. O restante aparece com a dependência que falta.">
        <ReportCatalog />
      </Panel>
    </div>
  </>;
}
