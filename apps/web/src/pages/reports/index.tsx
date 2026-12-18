import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ChevronRight, FlaskConical, ShieldAlert } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState, NoCompanyState, RestrictedState } from "@/components/states";
import { useAuth } from "@/lib/auth";
import { semEmpresaLiberada } from "@/lib/permissions";
import { Badge } from "@/components/ui/card";
import { detailFocusPlan } from "@/lib/conciliacoes";
import { formatPa } from "@/lib/demo";
import {
  AMBIENTE_REL_LABEL, applyFiltersState, erroRelatorio, buildRelSearch, changeAmbienteState, clearFiltersState, clearSortState, closeDocState,
  fetchAmbientes, fetchDetalhe, fetchDocumentos, fetchEscopos, fetchResumo, filtersFormKey, listKey, openDocState, pageSizeState,
  pageState, PAINEL_LABEL, parseRelSearch, type RelFilters, type RelState, removeChipState, SECOES_AGREGADAS, sortState, summaryKey, toggleIndicatorState,
  toggleSituacaoState,
} from "@/lib/relatorios";
import { browserStorage as storage, loadPrefs, savePrefs, visibleColumns, withPrefs, type ColumnPrefs } from "@/lib/relatorios-colunas";
import { navigate, useSearch } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";
import { ApisSection } from "./apis";
import { CaixaSection } from "./caixa";
import { ColumnSettings } from "./column-settings";
import { ComposicaoSection } from "./composicao";
import { CreditSections, DebitSections, RestricaoPicker, Segmented, VisaoPicker } from "./credit-sections";
import { EvolucaoSection, FornecedoresSection, IdadeSection } from "./creditos";
import { type ColumnSpec, columnSpec } from "./columns";
import { ContextStrip, CoverageDetails } from "./context-strip";
import { RealCoverage } from "./coverage-panel";
import { DETAIL_HEADING, DocumentDrawer } from "./detail";
import { Drawer } from "./detail-drawer";
import { DOCS_HEADING, DocumentsSection } from "./documents";
import { ExportMenu } from "./export-menu";
import { FilterChips } from "./filter-chips";
import { ReportFilters } from "./filters";
import { Indicators, KpiRow } from "./indicators";
import { ReportCatalog } from "./report-catalog";
import { PosicaoCompetencia } from "./saldo-liquido";

const PATH = "/relatorios";

/** Carga ligada a uma chave: resposta de outra chave (escopo, filtro ou página anteriores) nunca é exibida. */
function useKeyed<T>(key: string, load: (signal: AbortSignal) => Promise<T>, enabled = true) {
  const resource = useResource(async (signal) => ({ key, value: await load(signal) }), [key], enabled);
  const fresh = resource.data?.key === key ? resource.data.value : undefined;
  return { data: fresh, error: resource.error, loading: resource.loading || (enabled && fresh === undefined && !resource.error), retry: resource.retry };
}

const focusById = (id: string) => window.requestAnimationFrame(() => document.getElementById(id)?.focus());
/** Botão Detalhes visível da linha (tabela ≥1280 px ou cartão abaixo). O id já passou pela validação. */
const findTrigger = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-detail-trigger="${CSS.escape(id)}"]`))
  .find((element) => element.offsetParent !== null);
export default function ReportsPage() {
  const auth = useAuth();
  const search = useSearch();
  const { state, canonical } = parseRelSearch(search);
  const go = (next: RelState, replace = false) => navigate(`${PATH}${buildRelSearch(next)}`, replace);

  // URL fora do formato: normaliza sem nova entrada de histórico.
  useEffect(() => { if (canonical !== search) navigate(`${PATH}${canonical}`, true); }, [canonical, search]);

  const demo = state.ambiente === "demo";
  const params = new URLSearchParams(search);
  const escopoNaUrl = params.has("raiz") || params.has("pa");
  const ambientes = useResource((signal) => fetchAmbientes(signal), []);
  const escopos = useResource((signal) => fetchEscopos(state.ambiente, signal), [state.ambiente]);
  // Ambiente real: abre no primeiro escopo com lote. Demonstração: só quando a URL não informa matriz nem PA e o padrão não existe.
  const existe = escopos.data?.matrizes.some((m) => m.baseCnpj === state.raiz && m.pas.includes(state.pa));
  const inicial = escopos.data && !existe && (!demo || !escopoNaUrl)
    ? escopos.data.matrizes.find((m) => m.baseCnpj === state.raiz && m.pas.length) ?? escopos.data.matrizes.find((m) => m.pas.length)
    : undefined;
  useEffect(() => {
    if (inicial) navigate(`${PATH}${buildRelSearch({ ...state, raiz: inicial.baseCnpj, pa: inicial.pas[inicial.pas.length - 1], pagina: 1, doc: undefined })}`, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inicial?.baseCnpj, inicial?.pas.join(",")]);
  const pronto = (demo && escopoNaUrl) || Boolean(escopos.error) || (escopos.data !== undefined && !inicial);
  // SPEC 05L: Caixa e APIs não têm documentos nem indicadores (o resumo e a lista não são pedidos).
  const painel = state.painel;
  const resumo = useKeyed(summaryKey(state), (signal) => fetchResumo(state, signal), pronto && !painel);
  // SPEC 05K: Por fornecedor, Por idade e Evolução trocam a lista por grupos, faixas ou PAs (a lista não é pedida).
  const agregada = Boolean(state.secao && SECOES_AGREGADAS.includes(state.secao));
  const lista = useKeyed(listKey(state), (signal) => fetchDocumentos(state, signal), pronto && !agregada && !painel);
  // Enquanto a nova página/ordem carrega, a lista anterior do mesmo escopo e visão fica visível (aria-busy): o foco no
  // cabeçalho ordenado ou na paginação não se perde e a tabela não pisca.
  const escopoLista = `${state.ambiente}|${state.raiz}|${state.pa}|${state.visao}`;
  const ultimaLista = useRef<{ escopo: string; data: NonNullable<typeof lista.data> } | undefined>(undefined);
  if (lista.data) ultimaLista.current = { escopo: escopoLista, data: lista.data };
  const listaVisivel = lista.data ?? (lista.loading && !lista.error && ultimaLista.current?.escopo === escopoLista ? ultimaLista.current.data : undefined);
  const doc = state.doc;
  const detalhe = useKeyed(`${state.ambiente}|${state.raiz}|${state.pa}|${doc ?? ""}`, (signal) => fetchDetalhe(state, doc!, signal), Boolean(doc));

  // Colunas visíveis por visão (preferência local validada; Situação e Documento fixas).
  const [prefs, setPrefs] = useState<ColumnPrefs>(() => loadPrefs(storage()));
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const visible = visibleColumns(state.visao, prefs);
  const columns: ColumnSpec[] = ["situacao", "documento", ...visible, ...(state.indicador ? ["contribuicao"] : [])]
    .map((id) => columnSpec(state.visao, id)).filter((spec): spec is ColumnSpec => spec !== undefined);
  const updatePrefs = (next: ColumnPrefs) => { setPrefs(next); savePrefs(storage(), next); setColumnsOpen(false); };

  // Foco: abrir o drawer foca o "Fechar" (autofocus do <dialog>); fechar (Esc, botão, Voltar) devolve ao gatilho da linha.
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(doc);
  const animateNext = useRef(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = doc;
    const plan = detailFocusPlan(before, doc, before !== undefined && findTrigger(before) !== undefined);
    if (plan.kind === "trigger") window.requestAnimationFrame(() => findTrigger(plan.id)?.focus());
    else if (plan.kind === "results") document.getElementById(DOCS_HEADING)?.focus();
    if (!doc) animateNext.current = false;
  }, [doc]);

  const selectIndicator = (id: string) => { go(toggleIndicatorState(state, id)); focusById(DOCS_HEADING); };
  const showAll = () => { go({ ...state, secao: undefined, indicador: undefined, ordenar: state.ordenar === "contribuicao" ? undefined : state.ordenar, pagina: 1, doc: undefined }); focusById(DOCS_HEADING); };
  const goFocus = (next: RelState, focus?: string) => { go(next); if (focus) focusById(focus); };
  const applyFilters = (filters: RelFilters & { raiz: string; pa: string }) => go(applyFiltersState(state, filters));
  const clearFilters = () => go(clearFiltersState(state));
  const setSituacao = (situacao: string) => { go(toggleSituacaoState(state, situacao)); focusById(DOCS_HEADING); };
  const opcoes = ambientes.data?.ambientes ?? [];
  const mostrarSeletor = opcoes.length > 1 || (opcoes.length === 1 && opcoes[0].environment !== state.ambiente);
  const permitida = opcoes.find((item) => item.environment === state.ambiente)?.exportacao.permitida ?? (demo ? undefined : false);
  const closeDoc = () => go(closeDocState(state), true);
  const openDoc = (id: string, event: MouseEvent<HTMLButtonElement>) => {
    if (id === doc) { closeDoc(); return; }
    animateNext.current = event.detail > 0; // só ponteiro anima; teclado (detail 0) abre instantâneo
    go(openDocState(state, id));
  };
  const changePage = (pagina: number) => { go(pageState(state, pagina)); focusById(DOCS_HEADING); };

  const semEmpresa = auth.session.status === "authenticated" && semEmpresaLiberada(auth.session.user);
  const escopoVazio = resumo.error?.status === 404 && resumo.error.code === "RELATORIO_ESCOPO_SEM_DADOS";
  const proibido = resumo.error?.status === 403;

  return <>
    <PageHeader title="Relatórios"
      badges={demo ? <DemoBadge label="Cenário sintético" />
        : <Badge tone={state.ambiente === "producao" ? "warning" : "info"}>{state.ambiente === "producao" ? <ShieldAlert size={12} aria-hidden /> : <FlaskConical size={12} aria-hidden />}Receita Federal · {AMBIENTE_REL_LABEL[state.ambiente]}</Badge>}
      actions={<ExportMenu state={state} permitida={permitida}
        motivo={painel ? `A visão ${PAINEL_LABEL[painel]} não tem exportação nesta versão; exporte os documentos nas visões de Créditos, Débitos, Saldo ou Conciliação.` : undefined} />}
      description={demo
        ? "Créditos, débitos, saldo, conciliação Receita × SAP, caixa e APIs, calculados pela aplicação (evidência de software, não aprovação fiscal)."
        : `Créditos, débitos e saldo por documento com os lotes da Receita Federal (${AMBIENTE_REL_LABEL[state.ambiente]}); SAP não disponível neste ambiente.`} />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {semEmpresa && <NoCompanyState>A demonstração com dados sintéticos continua disponível; empresas cadastradas e ambientes da Receita só aparecem com acesso liberado.</NoCompanyState>}
      {mostrarSeletor && <Segmented label="Ambiente" items={opcoes.map((opcao) => {
        const next = changeAmbienteState(state, opcao.environment);
        return { key: opcao.environment, href: `${PATH}${buildRelSearch(next)}`, current: state.ambiente === opcao.environment, onGo: () => go(next),
          text: <>{opcao.rotulo}<span className="text-xs font-normal">· {opcao.fonte}</span></> };
      })} />}
      <VisaoPicker state={state} onGo={(next) => go(next)} />
      {painel === "caixa" ? <CaixaSection state={state} escopos={escopos.data} escoposFailed={Boolean(escopos.error)} onGo={goFocus} />
        : painel === "apis" ? <ApisSection state={state} escopos={escopos.data} onGo={(next) => go(next)} />
        : <>
      {state.visao === "creditos" && <CreditSections state={state} onGo={(next) => go(next)} />}
      {state.visao === "debitos" && <DebitSections state={state} onGo={(next) => go(next)} />}
      <ReportFilters key={filtersFormKey(state)} state={state} escopos={escopos.data} escoposFailed={Boolean(escopos.error)} opcoes={resumo.data?.opcoes}
        onApply={applyFilters} onClear={clearFilters} />
      <FilterChips state={state} onRemove={(key) => { go(removeChipState(state, key)); focusById("filtros-heading"); }} />
      <ContextStrip state={state} contexto={resumo.data?.contexto} onDetails={() => setCoverageOpen(true)} />
      {proibido ? <RestrictedState title="Ambiente restrito a administradores">Seu perfil não pode ler os dados deste ambiente. O servidor também recusa a leitura.</RestrictedState>
        : escopoVazio
        ? <EmptyState title={demo ? "Sem dados do simulador para esta matriz e PA" : `Sem dados da Receita Federal (${AMBIENTE_REL_LABEL[state.ambiente]}) para esta matriz e PA`}>
            Não há lote no banco com documentos da matriz <span className="font-mono">{state.raiz}</span> no PA <span className="tabular">{formatPa(state.pa)}</span>.{" "}
            {demo ? <>Escolha outra matriz ou PA nos filtros ou sincronize os feeds de débitos e créditos em{" "}
              <a href="/sincronizacoes" className="text-brand underline underline-offset-2">Sincronizações</a> (simulador).</>
              : <>Escolha outra matriz ou PA nos filtros, ou consulte a Receita em{" "}
              <a href="/receita" className="text-brand underline underline-offset-2">Receita Federal</a>.</>} Nenhum total é exibido.
          </EmptyState>
        : <>
          <section aria-labelledby="indicadores-heading" className="rounded-surface border border-regua bg-folha">
            <h2 id="indicadores-heading" tabIndex={-1} className="sr-only">Indicadores calculados pela aplicação; selecione um para ver a composição</h2>
            {resumo.error ? <ErrorState embedded {...erroRelatorio(resumo.error, "Não foi possível carregar os indicadores")} onRetry={resumo.retry} />
              : !resumo.data ? <LoadingState label="Carregando indicadores" lines={3} className="p-gutter" />
              : <>
                <KpiRow resumo={resumo.data} state={state} onSelect={selectIndicator} onSituacao={setSituacao} />
                <details className="group border-t border-regua">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-gutter text-sm font-medium text-brand [&::-webkit-details-marker]:hidden">
                    <ChevronRight size={16} aria-hidden className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
                    Todos os indicadores <span className="hidden font-normal text-muted-foreground sm:inline">· <span className="tabular">{resumo.data.indicadores.length}</span> com fórmula e abrangência</span>
                  </summary>
                  <div className="border-t border-regua"><Indicators resumo={resumo.data} state={state} onSelect={selectIndicator} /></div>
                </details>
              </>}
          </section>
          {state.visao === "saldo" && <PosicaoCompetencia state={state} />}
          {state.secao === "restricoes" && <RestricaoPicker state={state} onGo={(next) => goFocus(next, DOCS_HEADING)} />}
          {state.secao === "fornecedores" ? <FornecedoresSection state={state} onGo={goFocus} />
            : state.secao === "idade" ? <IdadeSection state={state} onGo={goFocus} />
            : state.secao === "evolucao" ? <EvolucaoSection state={state} />
            : state.secao === "composicao" ? <ComposicaoSection state={state} />
            : <DocumentsSection state={state} resumo={resumo.data} lista={listaVisivel} error={lista.error} loading={lista.loading} columns={columns}
            onRetry={lista.retry} onOpen={openDoc} onPage={changePage} onPageSize={(tamanho) => go(pageSizeState(state, tamanho))}
            onSort={(campo, direcao) => go(sortState(state, campo, direcao))} onClearSort={() => go(clearSortState(state))}
            onShowAll={showAll} onClear={clearFilters} onColumns={() => setColumnsOpen(true)} />}
        </>}
        </>}
      <ReportCatalog />
    </div>
    {doc && <DocumentDrawer state={state} detalhe={detalhe.data} error={detalhe.error} loading={detalhe.loading}
      headingRef={detailHeading} headingId={DETAIL_HEADING} animate={animateNext.current} onClose={closeDoc} onRetry={detalhe.retry} />}
    <Drawer open={coverageOpen} onDismiss={() => setCoverageOpen(false)} headingId="detalhes-cobertura-heading" title="Detalhes da cobertura">
      {resumo.data ? <CoverageDetails contexto={resumo.data.contexto} /> : <LoadingState label="Carregando o contexto" className="p-gutter" />}
      {demo && coverageOpen && <RealCoverage state={state} />}
    </Drawer>
    <ColumnSettings open={columnsOpen} visao={state.visao} visible={visible} onDismiss={() => setColumnsOpen(false)}
      onApply={(next) => updatePrefs(withPrefs(prefs, state.visao, next))} onRestore={() => updatePrefs(withPrefs(prefs, state.visao, undefined))} />
  </>;
}

