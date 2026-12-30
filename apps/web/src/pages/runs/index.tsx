import { type FormEvent, type ReactNode, useEffect, useId, useReducer, useRef, useState } from "react";
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { CircleHelp } from "lucide-react";
import { z } from "zod";
import { DemoBadge } from "@/components/demo-mark";
import { PageHeader } from "@/components/page-header";
import { StatusBadge, StatusRule } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingState, NotFoundState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { Pager, PageStep } from "@/components/ui/pagination";
import { SELECTED_ITEM, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, companySchema } from "@/lib/api";
import {
  buildRunBody, buildRunSearch, changeScopeSearch, classifyResultsError, closeDetailSearch, contagensTexto, createRun, detailFocusPlan,
  evidenciaView, type ExecucaoCriada, fetchDetail, fetchResults, indicadores, initialResults, openDetailSearch, type PaginaResultados,
  type PaginasAnteriores, parseResultadoParam, parseRunSearch, pilhaDaLista, type ResultadoDetalhe, resultsReducer, resumoDoFiltro,
  type RunBody, runHeader, type RunRow, runScopeMismatch, scopeOfRun, situacaoInvalida, type StatusRun, statusView, toDetailView, toRow,
} from "@/lib/conciliacoes";
import { abbreviateKey, formatPa, splitKey } from "@/lib/demo";
import { avancar, emCurso, type EnvioGravado, type ErrosGravado, iniciar, repetir } from "@/lib/execucao-gravada";
import {
  chaveLista, classificarErro, fetchExecucoes, linhaExecucao, listaDe, listaInicial, listaReducer, paginaAnterior, type Posicao,
  posicaoDe, primeiraPagina, proximaPagina, quantidadeNaPagina, validarEscopo,
} from "@/lib/execucoes-lista";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { Link, navigate, useSearch } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { DEFAULT_RUN_SCOPE, mergeScopeOptions, parseRunScope, raizFromCnpj, type RunScope, runScopeKey } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { CriarGravado } from "./criar-gravado";
import { type DetailStatus, RunDetail } from "./detail";
import { ExportarExecucao } from "./exportar";
import { Fechamento } from "./fechamento";
import { FiltroSituacao } from "./filtro-situacao";

/** Envio do caso A–E. O do run de dados gravados é o EnvioGravado de lib/execucao-gravada.ts. */
type Send =
  | { kind: "idle" }
  | { kind: "sending"; body: RunBody }
  | { kind: "error"; body: RunBody; error: ApiError }
  | { kind: "done"; created: boolean; movedTo?: RunScope };

const RESULTS_HEADING = "resultados-execucao-heading";
const LISTA_HEADING = "execucoes-registradas-heading";
const PATH = "/execucoes";
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: "America/Sao_Paulo" });
const asApiError = (failure: unknown) => failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");
const focusHeading = (id: string) => window.requestAnimationFrame(() => document.getElementById(id)?.focus());
const focusResults = () => focusHeading(RESULTS_HEADING);
const focusLista = () => focusHeading(LISTA_HEADING);
/** Botão Detalhe visível da linha (tabela >=640px ou cartão <640px). O id já passou pela validação de UUID. */
const findTrigger = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-detail-trigger="${CSS.escape(id)}"]`))
  .find((element) => element.offsetParent !== null);

// Rótulo derivado do valor que o servidor devolve; o schema só aceita este literal.
const APROVACAO_LABEL: Record<PaginaResultados["aprovacaoFiscal"], string> = { NAO_APROVADA: "Não aprovada" };

/** `scope` é a chave do escopo em que o detalhe foi pedido: resposta de outro escopo nunca é exibida. */
type DetailLoad = { id: string; scope: string; detail?: ResultadoDetalhe; error?: ApiError };
const companiesSchema = z.array(companySchema);

export default function RunsPage() {
  const search = useSearch();
  const { run, cursor, situacao } = parseRunSearch(search);
  const scope = parseRunScope(search);
  const scopeKey = runScopeKey(scope);
  const param = parseResultadoParam(search);
  const resultado = param.kind === "ok" ? param.id : undefined;
  const [send, setSend] = useState<Send>({ kind: "idle" });
  const [envio, setEnvio] = useState<EnvioGravado>({ kind: "idle" });
  const [state, dispatch] = useReducer(resultsReducer, initialResults);
  // Cursores das páginas percorridas nesta navegação, escopo e filtro (vazio após reload; "Primeira página" continua disponível).
  const [back, setBack] = useState<PaginasAnteriores>({ stack: [] });
  const stack = pilhaDaLista(back, run, scopeKey, situacao, cursor);
  const [attempt, setAttempt] = useState(0);
  const [detail, setDetail] = useState<DetailLoad>();
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [invalid, setInvalid] = useState<string>();
  const filtroInvalido = situacaoInvalida(search);
  const [avisoFiltro, setAvisoFiltro] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previous = useRef({ resultado, scope: scopeKey });
  // Muda quando uma execução é criada ou o mesmo escopo é reaplicado: a lista volta à primeira página.
  const [versao, setVersao] = useState(0);
  const atualizarLista = () => setVersao((value) => value + 1);
  // Sugestões de raiz: só o que existe (fixture A–E, empresas cadastradas e raízes já vistas na URL).
  const companies = useResource((signal) => api("GET", "/companies", companiesSchema, undefined, signal), []);
  const seen = useRef(new Set<string>());
  seen.current.add(scope.raiz);
  const raizOptions = mergeScopeOptions([DEFAULT_RUN_SCOPE.raiz], (companies.data ?? []).map((company) => raizFromCnpj(company.cnpj)),
    [...seen.current]);

  // Envio: cancelado ao desmontar. Repetir (StrictMode ou nova tentativa) reenvia o mesmo conteúdo; o servidor
  // devolve a mesma execução (idempotência por conteúdo, ADR 012 D3).
  const sending = send.kind === "sending" ? send.body : undefined;
  useEffect(() => {
    if (!sending) return;
    const controller = new AbortController();
    createRun(sending, controller.signal)
      .then((created: ExecucaoCriada) => {
        // A lista passa ao escopo da execução criada (o da evidência), avisando quando ele difere do selecionado.
        const runScope = scopeOfRun(created.manifesto.escopo);
        const current = parseRunScope(window.location.search);
        setSend({ kind: "done", created: created.created, movedTo: runScopeKey(runScope) === runScopeKey(current) ? undefined : runScope });
        atualizarLista();
        navigate(`${PATH}${buildRunSearch({ run: created.runId, scope: runScope })}`);
        focusResults();
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setSend({ kind: "error", body: sending, error: asApiError(failure) });
      });
    return () => controller.abort();
  }, [sending]);

  // Run de dados gravados: um passo por estado (ler o corte, depois enviar). O corte já está no corpo quando o POST
  // sai, então refazer o efeito nunca troca o corte; o resultado cancelado não volta (avancar devolve undefined).
  const passo = emCurso(envio) ? envio : undefined;
  useEffect(() => {
    if (!passo) return;
    const controller = new AbortController();
    void avancar(passo, controller.signal).then((proximo) => {
      if (!proximo) return;
      setEnvio(proximo);
      if (proximo.kind !== "pronto") return;
      atualizarLista();
      navigate(`${PATH}${buildRunSearch({ run: proximo.run, scope: proximo.scope })}`);
      focusResults();
    });
    return () => controller.abort();
  }, [passo]);

  // Leitura por execução, escopo, filtro e cursor. Trocar o escopo descarta os totais antes do refetch (reducer); a resposta
  // de um escopo anterior é abortada e, se chegar mesmo assim, ignorada.
  useEffect(() => {
    if (!run) { dispatch({ type: "clear" }); return; }
    const controller = new AbortController();
    const key = scopeKey;
    dispatch({ type: "load", runId: run, scope: key, cursor, situacao });
    fetchResults(run, scope, cursor, controller.signal, situacao)
      .then((page) => dispatch({ type: "loaded", runId: run, scope: key, cursor, situacao, page }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) dispatch({ type: "failed", runId: run, scope: key, cursor, situacao, error: asApiError(failure) });
      });
    return () => controller.abort();
  }, [run, cursor, attempt, scopeKey, situacao]);

  // Situação inválida na URL: sai (o cursor junto), sem nova entrada de histórico, e a tela avisa. O detalhe válido continua.
  useEffect(() => {
    if (!filtroInvalido) return;
    setAvisoFiltro(true);
    navigate(`${PATH}${buildRunSearch({ run, scope, resultado })}`, true);
  }, [filtroInvalido, search]);

  // Resultado inválido na URL: fecha o detalhe na mesma página (mesmo cursor), sem nova entrada de histórico, e avisa.
  useEffect(() => {
    if (param.kind !== "invalid") return;
    setInvalid(param.value);
    navigate(`${PATH}${closeDetailSearch(search)}`, true);
  }, [param.kind, search]);

  useEffect(() => {
    if (!resultado) return;
    const controller = new AbortController();
    const key = scopeKey;
    setDetail({ id: resultado, scope: key });
    fetchDetail(resultado, scope, controller.signal)
      .then((loaded) => setDetail({ id: resultado, scope: key, detail: loaded }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setDetail({ id: resultado, scope: key, error: asApiError(failure) });
      });
    return () => controller.abort();
  }, [resultado, detailAttempt, scopeKey]);

  // Foco: abrir leva ao título do detalhe; trocar o escopo leva ao título das execuções (a lista é outra); fechar
  // (botão ou Voltar) devolve ao botão Detalhe da mesma linha, salvo se o foco já está num controle da página
  // (ex.: Próxima, que leva aos resultados).
  useEffect(() => {
    const before = previous.current;
    previous.current = { resultado, scope: scopeKey };
    const scopeChanged = before.scope !== scopeKey;
    const plan = detailFocusPlan(before.resultado, resultado,
      before.resultado !== undefined && findTrigger(before.resultado) !== undefined, scopeChanged);
    if (plan.kind === "heading") { headingRef.current?.focus(); return; }
    if (plan.kind === "none") return;
    const active = document.activeElement;
    if (!scopeChanged && active && active !== document.body && active.closest("main") !== null) return;
    if (plan.kind === "trigger") findTrigger(plan.id)?.focus();
    else document.getElementById(scopeChanged ? LISTA_HEADING : RESULTS_HEADING)?.focus();
  }, [resultado, scopeKey]);

  const openDetail = (id: string) => {
    setInvalid(undefined);
    if (id === resultado) { headingRef.current?.focus(); return; }
    navigate(`${PATH}${openDetailSearch(search, id)}`);
  };
  const closeDetail = () => {
    const id = resultado;
    navigate(`${PATH}${closeDetailSearch(search)}`, true);
    // O botão Fechar sai da árvore; o efeito de foco devolve ao gatilho. Este é o reforço após a pintura.
    if (id) window.setTimeout(() => { if (document.activeElement === document.body) findTrigger(id)?.focus(); }, 0);
  };
  const detailStatus: DetailStatus | undefined = !resultado ? undefined
    : detail?.id !== resultado || detail.scope !== scopeKey || (!detail.detail && !detail.error) ? { kind: "loading" }
    : detail.error ? { kind: "failed", error: detail.error }
    : detail.detail && detail.detail.runId !== run ? { kind: "otherRun" }
    : detail.detail && detail.detail.identidade.pa !== scope.pa ? { kind: "otherPa", pa: detail.detail.identidade.pa }
    : { kind: "loaded", view: toDetailView(detail.detail!) };

  // Um envio por vez nos dois painéis. Começar um tira o aviso de sucesso do outro, que fala da lista anterior.
  const busy = send.kind === "sending" || passo !== undefined;
  const execute = (body: RunBody) => {
    if (busy) return;
    setEnvio((atual) => atual.kind === "pronto" ? { kind: "idle" } : atual);
    setSend({ kind: "sending", body });
  };
  const criar = (inicio: EnvioGravado) => {
    if (busy) return;
    setSend((atual) => atual.kind === "done" ? { kind: "idle" } : atual);
    setEnvio(inicio);
  };
  const go = (next: string | undefined, nextStack: (string | undefined)[]) => {
    setBack({ run, scope: scopeKey, situacao, stack: [...nextStack, next] });
    navigate(`${PATH}${buildRunSearch({ run, situacao, cursor: next, scope })}`);
    focusResults();
  };
  // Trocar o filtro volta à primeira página e fecha o detalhe, que pode não estar na lista nova. O foco fica no filtro.
  const filtrar = (next: StatusRun | undefined) => {
    setInvalid(undefined);
    setAvisoFiltro(false);
    if (next !== situacao) navigate(`${PATH}${buildRunSearch({ run, situacao: next, scope })}`);
  };
  // Abrir uma execução da lista: nova entrada de histórico no mesmo escopo, sem cursor nem resultado. Os avisos de
  // sucesso falam da execução anterior e saem. Na que já está aberta, só o foco muda.
  const abrir = (id: string) => {
    if (id !== run) {
      setInvalid(undefined);
      setAvisoFiltro(false);
      setSend((atual) => atual.kind === "done" ? { kind: "idle" } : atual);
      setEnvio((atual) => atual.kind === "pronto" ? { kind: "idle" } : atual);
      navigate(`${PATH}${buildRunSearch({ run: id, scope })}`);
    }
    focusResults();
  };
  // Trocar raiz ou PA: nova entrada de histórico sem cursor nem resultado (o detalhe fecha); o efeito de foco leva ao
  // título das execuções. Escopo igual ao atual não mexe na URL; recarrega a lista e leva o foco a ela.
  const applyScope = (next: RunScope) => {
    setInvalid(undefined);
    setAvisoFiltro(false);
    if (runScopeKey(next) === scopeKey) { atualizarLista(); focusLista(); return; }
    navigate(`${PATH}${changeScopeSearch(search, next)}`);
  };
  const header = runHeader(run, state);
  const carregada = run !== undefined && state.page?.runId === run && !runScopeMismatch(state.page.manifesto.escopo, scope);

  return <>
    <PageHeader title={header.titulo} description={header.descricao}
      badges={<><DemoBadge />{header.selo && <Badge tone="neutral">{header.selo}</Badge>}</>} />
    {header.aviso && <Alert tone="info" className="mb-5 font-normal">
      <span className="font-semibold">{header.aviso.destaque}</span> {header.aviso.texto}
    </Alert>}
    {invalid !== undefined && <Alert tone="warning" className="mb-5" bodyClassName="flex items-start justify-between gap-3">
      <span>O resultado indicado no endereço não é válido. O detalhe foi fechado e a lista continua na mesma página.</span>
      <Button variant="ghost" size="sm" onClick={() => setInvalid(undefined)}>Dispensar</Button>
    </Alert>}
    {avisoFiltro && <Alert tone="warning" className="mb-5" bodyClassName="flex items-start justify-between gap-3">
      <span>A situação indicada no endereço não é válida. O filtro foi removido e a lista mostra todas as situações.</span>
      <Button variant="ghost" size="sm" onClick={() => setAvisoFiltro(false)}>Dispensar</Button>
    </Alert>}
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
        <CriarGravado raizInicial={scope.raiz} envio={envio} ocupado={busy}
          onEnviar={(pedido) => criar(iniciar(pedido))} onRepetir={(falha) => criar(repetir(falha))} />
        <Panel title="Caso de demonstração A–E" headingId="caso-ae-heading"
          description="Evidência sintética fixa, que não vem do lote SAP enviado. A mesma evidência sempre produz a mesma execução.">
          <div className="grid gap-4">
            <dl className="m-0 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-1">
              <Item term="Evidência">Caso A–E, sintético</Item>
              <Item term="Raiz do CNPJ"><span className="font-mono">00123456</span></Item>
              <Item term="Período de apuração"><span className="tabular">2027-01</span></Item>
              <Item term="Itens">
                <span className="tabular">4</span> da Receita e <span className="tabular">5</span> do SAP, todos sintéticos
              </Item>
            </dl>
            <div><Button variant="outline" onClick={() => execute(buildRunBody())} aria-disabled={busy || undefined}>
              {send.kind === "sending" ? "Executando" : "Executar run sintético"}</Button></div>
            {send.kind === "sending" && <LoadingState label="Executando o motor sobre a evidência sintética" lines={2} />}
            {send.kind === "error" && (send.error.status === 403
              ? <RestrictedState title="Execução não permitida para o seu perfil" />
              : <ErrorState title="Não foi possível executar" error={send.error} onRetry={() => execute(send.body)} />)}
            {send.kind === "done" && <Alert tone="success">
              {send.created ? "Execução registrada." : "Execução já existente reaproveitada: a mesma evidência produz a mesma execução."}
              {send.movedTo && <> A lista passou para a raiz <span className="font-mono">{send.movedTo.raiz}</span> e o PA{" "}
                <span className="tabular">{formatPa(send.movedTo.pa)}</span>, os da evidência.</>}
              {" "}Isto é evidência de software, não aprovação fiscal.
            </Alert>}
          </div>
        </Panel>
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
        <Panel title="Execuções registradas" headingId={LISTA_HEADING} bodyClassName="p-0"
          description="Execuções já gravadas na raiz e no PA escolhidos, da mais recente para a mais antiga. Abrir uma delas não recalcula nada.">
          <ScopeForm key={scopeKey} scope={scope} raizOptions={raizOptions}
            companiesFailed={companies.error !== undefined} onApply={applyScope} />
          <ListaExecucoes scope={scope} versao={versao} run={run} onAbrir={abrir} />
        </Panel>
        <Panel title="Resultados" headingId={RESULTS_HEADING}
          description="Um grupo por documento e métrica. Valores exatos, sem arredondamento." bodyClassName="p-0">
          {carregada && state.page && <FiltroSituacao total={state.page.totalGrupos} itens={indicadores(state.page.contagens)}
            situacao={situacao} resumo={resumoDoFiltro(state.page, situacao)} onChange={filtrar} />}
          {carregada && !(situacao && !state.page?.contagens.porStatus[situacao])
            && <ExportarExecucao key={`${scopeKey}:${run}:${situacao}`} runId={run} raiz={scope.raiz} pa={scope.pa}
              situacao={situacao} />}
          <ResultsView run={run} cursor={cursor} situacao={situacao} scope={scope} state={state} stack={stack} selected={resultado} onOpen={openDetail}
            onScope={applyScope} onTodas={() => { filtrar(undefined); focusResults(); }}
            onNext={(next) => go(next, [...stack, cursor])}
            onPrevious={() => go(stack[stack.length - 1], stack.slice(0, -1))}
            onFirst={() => go(undefined, [])} onRetry={() => setAttempt((value) => value + 1)} />
        </Panel>
        {detailStatus && <RunDetail status={detailStatus} raiz={scope.raiz} headingRef={headingRef} onClose={closeDetail}
          onRetry={() => setDetailAttempt((value) => value + 1)} />}
        {carregada && <Fechamento key={`${scopeKey}:${run}:${versao}`} runId={run} raiz={scope.raiz} />}
      </div>
    </div>
  </>;
}

/**
 * Escopo das execuções e dos resultados. Aplicar é explícito (botão), para digitar não mudar o contexto (WCAG 3.2.2).
 * As sugestões de raiz são só valores existentes; qualquer raiz e PA válidos podem ser digitados.
 */
function ScopeForm({ scope, raizOptions, companiesFailed, onApply }: {
  scope: RunScope; raizOptions: string[]; companiesFailed: boolean; onApply(scope: RunScope): void;
}) {
  const [raiz, setRaiz] = useState(scope.raiz);
  const [pa, setPa] = useState(() => formatPa(scope.pa));
  const [erros, setErros] = useState<ErrosGravado>({});
  const form = useRef<HTMLFormElement>(null);
  const sugestoes = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const lido = validarEscopo(raiz, pa);
    if ("erros" in lido) {
      setErros(lido.erros);
      (form.current?.elements.namedItem(lido.erros.raiz ? "raiz" : "pa") as HTMLInputElement | null)?.focus();
      return;
    }
    setErros({});
    setRaiz(lido.scope.raiz);
    setPa(formatPa(lido.scope.pa));
    onApply(lido.scope);
  };
  return <form ref={form} noValidate onSubmit={submit} aria-label="Escopo das execuções"
    className="grid gap-3 border-b border-regua px-gutter py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
    <Field label="Raiz do CNPJ" error={erros.raiz}
      hint={companiesFailed ? "8 caracteres da matriz. Sugestões das empresas cadastradas indisponíveis agora." : "8 caracteres da matriz."}>
      {(props) => <>
        <Input {...props} name="raiz" required maxLength={8} list={sugestoes} autoComplete="off" autoCapitalize="characters" spellCheck={false}
          className="font-mono" value={raiz}
          onChange={(event) => { setRaiz(event.target.value); setErros((atual) => ({ ...atual, raiz: undefined })); }} />
        <datalist id={sugestoes}>{raizOptions.map((value) => <option key={value} value={value} />)}</datalist>
      </>}
    </Field>
    <Field label="Período de apuração (PA)" hint="Mês e ano, por exemplo 08/2026. Ambiente Demonstração." error={erros.pa}>
      {(props) => <Input {...props} name="pa" required autoComplete="off" className="tabular" value={pa}
        onChange={(event) => { setPa(event.target.value); setErros((atual) => ({ ...atual, pa: undefined })); }} />}
    </Field>
    <div className="sm:pt-[1.625rem]"><Button type="submit" variant="outline">Aplicar escopo</Button></div>
  </form>;
}

/** Execuções gravadas do escopo. Chave, cursores e textos estão em lib/execucoes-lista.ts; aqui só a carga e a disposição. */
function ListaExecucoes({ scope, versao, run, onAbrir }: {
  scope: RunScope; versao: number; run?: string; onAbrir(id: string): void;
}) {
  const chave = chaveLista(scope, versao);
  const [estado, dispatch] = useReducer(listaReducer, listaInicial);
  const [guardada, setPosicao] = useState<Posicao>(() => primeiraPagina(chave));
  const [tentativa, setTentativa] = useState(0);
  const posicao = posicaoDe(guardada, chave);
  const { cursor } = posicao;
  useEffect(() => {
    const controller = new AbortController();
    dispatch({ type: "load", chave, cursor });
    fetchExecucoes(scope, cursor, controller.signal)
      .then((page) => dispatch({ type: "loaded", chave, cursor, page }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) dispatch({ type: "failed", chave, cursor, error: asApiError(failure) });
      });
    return () => controller.abort();
  }, [chave, cursor, tentativa]);
  const ir = (proxima: Posicao) => { setPosicao(proxima); focusLista(); };

  const { page, loading, error } = listaDe(estado, chave);
  if (error) {
    const falha = classificarErro(error);
    if (falha.kind === "restrito") {
      return <div className="p-gutter"><RestrictedState title="Execuções não disponíveis nesta raiz">
        Confira a raiz ou peça acesso a um administrador.
      </RestrictedState></div>;
    }
    if (falha.kind === "cursor") {
      return <ErrorState embedded title="Marcador de página inválido" error={falha.error} onRetry={() => ir(primeiraPagina(chave))} />;
    }
    return <ErrorState embedded title="Não foi possível carregar as execuções" error={falha.error}
      onRetry={() => setTentativa((value) => value + 1)} />;
  }
  if (!page) return <div className="p-gutter"><LoadingState label="Carregando as execuções registradas" /></div>;
  if (page.itens.length === 0) {
    return <EmptyState embedded title="Nenhuma execução neste escopo">
      Não há execução registrada para a raiz <span className="font-mono">{scope.raiz}</span> no PA{" "}
      <span className="tabular">{formatPa(scope.pa)}</span>. Confira o escopo ou crie uma execução.
    </EmptyState>;
  }
  const { proximoCursor } = page;
  return <div aria-busy={loading || undefined}>
    <p className="m-0 border-b border-regua px-gutter py-2 text-[13px] text-muted-foreground">Nenhuma execução desta lista tem aprovação fiscal.</p>
    <ul className="m-0 list-none divide-y divide-regua p-0" aria-labelledby={LISTA_HEADING}>
      {page.itens.map(linhaExecucao).map((linha) => {
        const aberta = linha.id === run;
        return <li key={linha.id} aria-current={aberta ? "true" : undefined}
          className={cn("grid gap-3 px-gutter py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center", aberta && SELECTED_ITEM)}>
          <div className="grid min-w-0 gap-1 text-[13px]">
            <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm font-medium tabular">{linha.registrada}</span>
              <Badge tone="neutral">{linha.tipo}</Badge>
              {aberta && <Badge tone="info">Aberta</Badge>}
            </p>
            <p className="m-0 flex flex-wrap gap-x-3 gap-y-1 text-tinta-2 tabular">
              <span>Execução <span data-ident className="font-mono">{linha.curto}</span></span>
              {linha.corte && <span>{linha.corte}</span>}
            </p>
            <p className="m-0 text-muted-foreground tabular">{linha.contagens}</p>
          </div>
          <div><Button variant="outline" size="sm" onClick={() => onAbrir(linha.id)}>
            Abrir<span className="sr-only">{linha.acao}</span></Button></div>
        </li>;
      })}
    </ul>
    <Pager label="Paginação das execuções">
      <p role="status" className="m-0 mr-auto tabular">{loading ? "Carregando página…" : quantidadeNaPagina(page.itens.length)}</p>
      <PageStep dir="prev" disabled={loading || posicao.anteriores.length === 0} onClick={() => ir(paginaAnterior(posicao))} />
      <PageStep dir="next" disabled={loading || proximoCursor === null}
        onClick={() => proximoCursor !== null && ir(proximaPagina(posicao, proximoCursor))} />
    </Pager>
  </div>;
}

function ResultsView({ run, cursor, situacao, scope, state, stack, selected, onOpen, onScope, onTodas, onNext, onPrevious, onFirst, onRetry }: {
  run?: string; cursor?: string; situacao?: StatusRun; scope: RunScope; state: ReturnType<typeof resultsReducer>; stack: (string | undefined)[];
  selected?: string; onOpen(id: string): void; onScope(scope: RunScope): void; onTodas(): void; onNext(cursor: string): void;
  onPrevious(): void; onFirst(): void; onRetry(): void;
}) {
  if (!run) {
    return <EmptyState embedded title="Nenhuma execução selecionada">
      Abra uma execução registrada, crie uma sobre os dados gravados ou execute o caso A–E. Os resultados aparecem aqui e o endereço da página guarda a execução.
    </EmptyState>;
  }
  if (state.error) {
    const failure = classifyResultsError(state.error);
    if (failure.kind === "notFound") {
      // Outra raiz: vazio honesto do escopo, não "filtro sem resultado". O atalho leva à raiz padrão da demonstração.
      if (scope.raiz !== DEFAULT_RUN_SCOPE.raiz) {
        return <EmptyState embedded title="Sem dados nesta raiz"
          action={<Button variant="outline" size="sm" onClick={() => onScope({ ...scope, raiz: DEFAULT_RUN_SCOPE.raiz })}>
            Ver na raiz <span className="font-mono">{DEFAULT_RUN_SCOPE.raiz}</span></Button>}>
          A execução selecionada não existe na raiz <span className="font-mono">{scope.raiz}</span> do ambiente Demonstração.
          Nenhum total é exibido para outra raiz.
        </EmptyState>;
      }
      return <NotFoundState embedded title="Execução não encontrada"
        action={<Link to={PATH} className="text-sm font-medium text-brand underline underline-offset-4">Voltar para Execuções</Link>}>
        Não há execução com este identificador no ambiente Demonstração e na raiz <span className="font-mono">{scope.raiz}</span>.
      </NotFoundState>;
    }
    if (failure.kind === "restricted") return <div className="p-gutter"><RestrictedState title="Resultados não permitidos para o seu perfil" /></div>;
    if (failure.kind === "cursor") {
      return <ErrorState embedded title="Marcador de página inválido" onRetry={onFirst}
        error={new ApiError(400, failure.message, {}, { code: failure.error.code, correlationId: failure.error.correlationId })} />;
    }
    return <ErrorState embedded title="Não foi possível carregar os resultados" error={failure.error} onRetry={onRetry} />;
  }
  const page = state.page;
  if (!page) return <div className="p-gutter"><LoadingState label="Carregando os resultados da execução" lines={4} /></div>;
  // A execução é de outro PA (ou raiz): nada da página, nem os totais, aparece sob o escopo selecionado.
  const mismatch = runScopeMismatch(page.manifesto.escopo, scope);
  if (mismatch?.kind === "pa") {
    return <EmptyState embedded title="Sem dados neste PA"
      action={<Button variant="outline" size="sm" onClick={() => onScope({ ...scope, pa: mismatch.runPa })}>
        Ver no PA <span className="tabular">{formatPa(mismatch.runPa)}</span></Button>}>
      A execução selecionada é do PA <span className="tabular">{formatPa(mismatch.runPa)}</span> e não tem resultados no PA{" "}
      <span className="tabular">{formatPa(scope.pa)}</span>. Nenhum total é exibido para outro período.
    </EmptyState>;
  }
  if (mismatch?.kind === "raiz") {
    return <EmptyState embedded title="Sem dados nesta raiz"
      action={<Button variant="outline" size="sm" onClick={() => onScope({ ...scope, raiz: mismatch.runRaiz })}>
        Ver na raiz <span className="font-mono">{mismatch.runRaiz}</span></Button>}>
      A execução selecionada pertence a outra raiz. Nenhum total é exibido para a raiz <span className="font-mono">{scope.raiz}</span>.
    </EmptyState>;
  }
  // A página em memória ainda é do filtro anterior: o resumo da execução vale, as linhas não.
  if (page.filtro?.situacao !== situacao) {
    return <div aria-busy>
      <Summary page={page} />
      <div className="p-gutter"><LoadingState label="Carregando os resultados do filtro" lines={4} /></div>
    </div>;
  }
  const rows = page.itens.map(toRow);
  const first = rows[0]?.ordinal;
  const last = rows[rows.length - 1]?.ordinal;
  // Com filtro, os ordinais têm lacunas e não servem de contagem: vale a quantidade na página e no filtro.
  const posicao = page.filtro ? `${rows.length} nesta página de ${page.filtro.grupos} no filtro` : `Grupos ${first} a ${last} de ${page.totalGrupos}`;
  return <div aria-busy={state.loading || undefined}>
    <Summary page={page} />
    {rows.length > 0
      ? <ResultsTable rows={rows} selected={selected} onOpen={onOpen} />
      : situacao
      ? <EmptyState embedded title={`Nenhum resultado em ${statusView(situacao).label}`}
        action={<Button variant="outline" size="sm" onClick={onTodas}>Ver todas</Button>}>
        A execução não tem documento nesta situação.</EmptyState>
      : <EmptyState embedded title="Esta execução não tem resultados">A evidência não gerou nenhum grupo para conciliar.</EmptyState>}
    {/* Paginação por cursor: o servidor não informa o total de páginas, então não há números nem "Página X de Y". */}
    <Pager label="Paginação dos resultados">
      <p role="status" className="m-0 mr-auto tabular">
        {state.loading ? "Carregando página…" : first === undefined ? "Nenhum grupo" : posicao}
      </p>
      {cursor !== undefined && stack.length === 0 && <PageStep dir="first" disabled={state.loading} onClick={onFirst} />}
      <PageStep dir="prev" disabled={state.loading || stack.length === 0} onClick={onPrevious} />
      <PageStep dir="next" disabled={state.loading || page.proximoCursor === null}
        onClick={() => page.proximoCursor !== null && onNext(page.proximoCursor)} />
    </Pager>
  </div>;
}

function Summary({ page }: { page: PaginaResultados }) {
  const evidencia = evidenciaView(page);
  return <div className="grid gap-3 border-b border-regua px-gutter py-3">
    <dl className="m-0 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 xl:grid-cols-3">
      <Item term="Aprovação fiscal">{APROVACAO_LABEL[page.aprovacaoFiscal]}</Item>
      <Item term="Tipo de evidência">{evidencia.tipo}</Item>
      <Item term="Origem da cobertura">{evidencia.cobertura}</Item>
      {evidencia.corte && <Item term="Corte"><span className="tabular">{evidencia.corte}</span></Item>}
      <Item term="Execução"><code className="font-mono text-[13px] [overflow-wrap:anywhere]">{page.runId}</code></Item>
      <Item term="Registrada em"><span className="tabular">{dateTime.format(new Date(page.criadoEm))}</span></Item>
      <Item term="Itens da evidência">
        <span className="tabular">{page.evidencia.rfb}</span> da Receita, <span className="tabular">{page.evidencia.sap}</span> do SAP
      </Item>
    </dl>
    <p className="m-0 text-[13px] text-muted-foreground tabular">{contagensTexto(page.contagens)}</p>
  </div>;
}

function StatusCell({ status }: { status: string }) {
  const view = statusView(status);
  if (view.situacao) return <StatusBadge status={view.situacao} />;
  return <Badge tone="neutral"><CircleHelp size={13} aria-hidden strokeWidth={2.2} />{view.label}</Badge>;
}

function Rule({ status }: { status: string }) {
  const view = statusView(status);
  return view.situacao
    ? <StatusRule status={view.situacao} />
    : <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-signal-neutral" />;
}

function DetailButton({ row, selected, onOpen }: { row: RunRow; selected: boolean; onOpen(id: string): void }) {
  return <Button variant={selected ? "default" : "outline"} size="sm" data-detail-trigger={row.id} aria-pressed={selected}
    onClick={() => onOpen(row.id)}>
    Detalhe<span className="sr-only"> do documento {row.chave}</span>
  </Button>;
}

const numeric = new Set(["rfb", "sap", "delta"]);
const columns: ColumnDef<RunRow>[] = [
  { accessorKey: "status", header: "Situação", cell: ({ row }) => <StatusCell status={row.original.status} /> },
  { accessorKey: "chave", header: "Chave do documento", cell: ({ row }) => <code data-ident title={row.original.chave} className="font-mono text-[13px] whitespace-nowrap tabular">
    <span aria-hidden>{abbreviateKey(row.original.chave)}</span><span className="sr-only">{row.original.chave}</span>
  </code> },
  { accessorKey: "rfb", header: "Receita", cell: ({ row }) => formatMoney(row.original.rfb) },
  { accessorKey: "sap", header: "SAP", cell: ({ row }) => formatMoney(row.original.sap) },
  { accessorKey: "delta", header: "SAP − Receita", cell: ({ row }) => formatSignedMoney(row.original.delta) },
  // Coluna estável: o botão é renderizado direto no corpo (não por flexRender), para não remontar a cada render e
  // perder o foco devolvido ao fechar o detalhe.
  { id: "acao", header: () => <span className="sr-only">Ações</span>, cell: () => null },
];

function ResultsTable({ rows, selected, onOpen }: { rows: RunRow[]; selected?: string; onOpen(id: string): void }) {
  // Paginação no servidor (cursor); a tabela só exibe a página recebida.
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (row) => row.id });
  return <>
    <div className="hidden overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)] sm:block" tabIndex={0} role="region" aria-label="Resultados da execução por documento">
      <Table className="min-w-[720px]">
        <caption className="sr-only">Resultados da execução por documento</caption>
        <TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id} className="hover:bg-transparent">
          {group.headers.map((header) => <TableHead key={header.id} scope="col"
            className={cn("px-2.5", numeric.has(header.column.id) && "text-right", header.column.id === "status" && "pl-gutter", header.column.id === "acao" && "pr-gutter text-right")}>
            {flexRender(header.column.columnDef.header, header.getContext())}
          </TableHead>)}
        </TableRow>)}</TableHeader>
        <TableBody>{table.getRowModel().rows.map((row) => <TableRow key={row.id} data-state={selected === row.id ? "selected" : undefined}
          aria-current={selected === row.id ? "true" : undefined}>
          {row.getVisibleCells().map((cell) => <TableCell key={cell.id}
            className={cn("px-2.5 py-1.5", numeric.has(cell.column.id) && "text-right tabular", cell.column.id === "status" && "relative pl-gutter", cell.column.id === "acao" && "pr-gutter text-right")}>
            {cell.column.id === "status" && <Rule status={row.original.status} />}
            {cell.column.id === "acao"
              ? <DetailButton row={row.original} selected={selected === row.original.id} onOpen={onOpen} />
              : flexRender(cell.column.columnDef.cell, cell.getContext())}
          </TableCell>)}
        </TableRow>)}</TableBody>
      </Table>
    </div>
    {/* Celular: linhas separadas por filete, de borda a borda do painel. */}
    <ul className="m-0 list-none divide-y divide-regua p-0 sm:hidden" aria-label="Resultados por documento">
      {rows.map((row) => <li key={row.id} aria-current={selected === row.id ? "true" : undefined}
        className={cn("relative px-gutter py-3", selected === row.id && SELECTED_ITEM)}>
        <Rule status={row.status} />
        <StatusCell status={row.status} />
        <p data-ident className="m-0 mt-2 font-mono text-xs tabular [overflow-wrap:anywhere]">
          {splitKey(row.chave).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>)}
        </p>
        <dl className="m-0 mt-2 grid grid-cols-3 gap-2 text-[13px]">
          <div><dt className="text-muted-foreground">Receita</dt><dd className="m-0 tabular">{formatMoney(row.rfb)}</dd></div>
          <div><dt className="text-muted-foreground">SAP</dt><dd className="m-0 tabular">{formatMoney(row.sap)}</dd></div>
          <div><dt className="text-muted-foreground">SAP − Receita</dt><dd className="m-0 tabular">{formatSignedMoney(row.delta)}</dd></div>
        </dl>
        <div className="mt-2"><DetailButton row={row} selected={selected === row.id} onOpen={onOpen} /></div>
      </li>)}
    </ul>
  </>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}
