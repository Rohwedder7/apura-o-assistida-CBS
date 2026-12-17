import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, CircleHelp, Clock, FlaskConical, ShieldAlert } from "lucide-react";
import { ConfirmTypedDialog } from "@/components/confirm-root-dialog";
import { EmptyState, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { Pager, PageStep } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import {
  alteracaoLabel, type AmbienteReal, AMBIENTES_REAIS, ambienteReal, authorizeHost, type Configuracao, type Enderecos, fetchConfig,
  fetchHistory, historyDetail, type HostObservado, isVersionConflict, notifyRfbConfigChanged, originOf, pendingText, refusal,
  revokeHost, saveEnderecos, setAmbiente, SIGLA, syncDraft, type Troca, validatePaths, waitingText,
} from "@/lib/receita";
import { useResource } from "@/lib/use-resource";
import { SettingsLayout } from "./layout";
import { MonitoramentoPanels } from "./receita-monitoramento";

/**
 * SPEC 06F-2 · Conexão com a Receita (só ADMIN; o servidor também recusa OPERADOR com 403). Em coluna: ambiente ativo,
 * endereços por ambiente (só caminhos; o host é fixo e vem da URL montada pelo servidor), hosts de download observados e
 * autorizados, histórico de versões. Toda escrita envia a versão que a tela mostrou; 409 CONFIG_DESATUALIZADA preserva o
 * que foi digitado e oferece recarregar. Nada é enviado à Receita a partir desta tela.
 */

const asApiError = (failure: unknown) => failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");
const otherOf = (ambiente: AmbienteReal): AmbienteReal => ambiente === "homologacao" ? "producao" : "homologacao";

type Write = (run: () => Promise<Troca>, message: (result: Troca) => string) => Promise<ApiError | undefined>;

export default function ConexaoReceitaPage() {
  const config = useResource((signal) => fetchConfig(signal), []);
  const [success, setSuccess] = useState<string>();
  const [stale, setStale] = useState(false);
  const [dirty, setDirty] = useState<Partial<Record<AmbienteReal, boolean>>>({});
  const anyDirty = Object.values(dirty).some(Boolean);

  // Alteração não salva: o navegador pede confirmação antes de sair ou recarregar a página.
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);

  const write: Write = async (run, message) => {
    setSuccess(undefined);
    try {
      const result = await run();
      config.setData(result);
      setStale(false);
      setSuccess(message(result));
      if (result.alterada) notifyRfbConfigChanged();
      return undefined;
    } catch (failure) {
      const error = asApiError(failure);
      if (isVersionConflict(error)) setStale(true);
      return error;
    }
  };
  const reload = () => { setStale(false); setSuccess(undefined); config.retry(); notifyRfbConfigChanged(); };
  const markDirty = useCallback((ambiente: AmbienteReal, value: boolean) =>
    setDirty((current) => current[ambiente] === value ? current : { ...current, [ambiente]: value }), []);
  const data = config.data;

  return <SettingsLayout title="Conexão com a Receita"
    description="Ambiente ativo, endereços e hosts de download da integração com a Receita Federal. Cada alteração cria uma versão nova da configuração; pedidos já registrados continuam no ambiente e nos endereços em que nasceram.">
    {stale && <Alert tone="warning" bodyClassName="flex flex-wrap items-center justify-between gap-3">
      <span>A configuração mudou depois que esta tela foi carregada. Nada foi gravado e o que você digitou foi mantido; recarregue e confira antes de salvar de novo.</span>
      <Button variant="outline" size="sm" onClick={reload} disabled={config.loading}>Recarregar configuração</Button>
    </Alert>}
    {success && <Alert tone="success" bodyClassName="flex flex-wrap items-center justify-between gap-3">
      <span>{success}</span>
      <Button variant="ghost" size="sm" onClick={() => setSuccess(undefined)}>Dispensar</Button>
    </Alert>}
    {config.loading && !data && <LoadingState label="Carregando a configuração da Receita" lines={5} />}
    {config.error && (config.error.status === 403
      ? <RestrictedState />
      : <ErrorState title="Não foi possível carregar a configuração da Receita" error={config.error} onRetry={config.retry} />)}
    {data && <>
      <AmbientePanel config={data} write={write} />
      <MonitoramentoPanels config={data} onReload={reload} />
      {AMBIENTES_REAIS.map((ambiente) => <EnderecosPanel key={`enderecos-${ambiente}`} ambiente={ambiente} versao={data.versao}
        enderecos={data.ambientes[ambiente]} active={data.ambiente === ambiente} write={write} onDirty={markDirty} />)}
      {AMBIENTES_REAIS.map((ambiente) => <HostsPanel key={`hosts-${ambiente}`} ambiente={ambiente} versao={data.versao}
        enderecos={data.ambientes[ambiente]} write={write} />)}
      <HistoryPanel versao={data.versao} />
    </>}
  </SettingsLayout>;
}

function SiglaBadge({ ambiente }: { ambiente: AmbienteReal }) {
  const Icon = ambiente === "producao" ? ShieldAlert : FlaskConical;
  return <Badge tone={ambiente === "producao" ? "warning" : "info"}><Icon size={12} aria-hidden />{SIGLA[ambiente]}</Badge>;
}

type Frozen = { versao: number; de: AmbienteReal; para: AmbienteReal; urlApi: string; urlToken: string; pendentes: number | null };

function AmbientePanel({ config, write }: { config: Configuracao; write: Write }) {
  const headingId = useId();
  const [frozen, setFrozen] = useState<Frozen>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const atual = config.ambiente;
  const destino = otherOf(atual);

  function review() {
    // Congela o que o diálogo mostra: se a configuração mudar enquanto ele está aberto, o servidor recusa (409).
    setFrozen({ versao: config.versao, de: atual, para: destino, urlApi: config.ambientes[destino].urlApi,
      urlToken: config.ambientes[destino].urlToken, pendentes: config.pendentes ? config.pendentes[atual] : null });
    setError(undefined);
    setOpen(true);
  }

  async function confirm() {
    if (!frozen) return;
    setBusy(true);
    const failure = await write(() => setAmbiente(frozen.versao, frozen.para), (result) => result.alterada
      ? `Ambiente trocado para ${SIGLA[frozen.para]} (versão ${result.versao}). Pedidos já registrados continuam em ${SIGLA[frozen.de]}.`
      : `O ambiente já era ${SIGLA[frozen.para]}; nada mudou.`);
    setBusy(false);
    if (failure) setError(failure); else setOpen(false);
  }

  return <Panel title="Ambiente ativo" headingId={headingId}
    description="Testes de conexão e consultas novas vão para este ambiente."
    actions={<Button variant="outline" onClick={review}>Trocar para {SIGLA[destino]}</Button>}>
    <dl className="m-0 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <Item term="Ambiente"><span className="inline-flex flex-wrap items-center gap-2"><SiglaBadge ambiente={atual} />{ambienteReal(atual).nome}</span></Item>
      <Item term="Versão da configuração"><span className="tabular">{config.versao}</span></Item>
      <Item term="Alterada em">{config.alteradaEm ? <span className="tabular">{formatDateTime(config.alteradaEm)}</span> : "—"}</Item>
      <Item term="Pedidos pendentes">{config.pendentes
        ? <span className="tabular">QAS: {config.pendentes.homologacao} · PRD: {config.pendentes.producao}</span>
        : "Não foi possível contar agora"}</Item>
    </dl>
    {frozen && <ConfirmTypedDialog open={open} title={`Trocar o ambiente da Receita para ${SIGLA[frozen.para]}`}
      expected={SIGLA[frozen.para]} fieldLabel={`Digite ${SIGLA[frozen.para]} para confirmar`}
      fieldHint="Em maiúsculas, a sigla do ambiente de destino." mismatch={`Digite ${SIGLA[frozen.para]} exatamente, em maiúsculas.`}
      maxLength={3} inputMode="text" confirmLabel={`Trocar para ${SIGLA[frozen.para]}`} busy={busy} blocked={isVersionConflict(error)}
      error={error && <FailureText error={error} reopen />} onConfirm={() => void confirm()} onClose={() => setOpen(false)}>
      <dl className="m-0 grid gap-2 text-sm">
        <Item term="De">{SIGLA[frozen.de]} · {ambienteReal(frozen.de).nome}</Item>
        <Item term="Para">{SIGLA[frozen.para]} · {ambienteReal(frozen.para).nome}</Item>
        <Item term="API do destino"><code translate="no" className="font-mono text-[13px] break-all">{frozen.urlApi}</code></Item>
        <Item term="Token do destino"><code translate="no" className="font-mono text-[13px] break-all">{frozen.urlToken}</code></Item>
        <Item term="Pedidos já registrados">{pendingText(frozen.pendentes, SIGLA[frozen.de])}</Item>
        <Item term="Versão">Esta troca cria a versão <span className="tabular">{frozen.versao + 1}</span> a partir da <span className="tabular">{frozen.versao}</span>.</Item>
      </dl>
      {frozen.para === "producao" && <Alert tone="warning">{ambienteReal("producao").descricao}</Alert>}
    </ConfirmTypedDialog>}
  </Panel>;
}

type Caminhos = { caminhoApi: string; caminhoToken: string };

function EnderecosPanel({ ambiente, versao, enderecos, active, write, onDirty }: {
  ambiente: AmbienteReal; versao: number; enderecos: Enderecos; active: boolean; write: Write;
  onDirty(ambiente: AmbienteReal, dirty: boolean): void;
}) {
  const headingId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<Caminhos>({ caminhoApi: enderecos.caminhoApi, caminhoToken: enderecos.caminhoToken });
  const [base, setBase] = useState<Caminhos>(values);
  const [seenVersao, setSeenVersao] = useState(versao);
  const [errors, setErrors] = useState<Partial<Caminhos>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError>();
  // Servidor mudou (recarga após 409 ou outro save): campo não editado acompanha; o digitado fica. Ajuste no render, sem efeito.
  if (base.caminhoApi !== enderecos.caminhoApi || base.caminhoToken !== enderecos.caminhoToken) {
    const server = { caminhoApi: enderecos.caminhoApi, caminhoToken: enderecos.caminhoToken };
    setValues((current) => syncDraft(current, base, server));
    setBase(server);
  }
  // Versão nova = configuração relida: a recusa anterior (ex.: 409) deixa de valer.
  if (seenVersao !== versao) { setSeenVersao(versao); setFailure(undefined); }
  const sigla = SIGLA[ambiente];
  const origin = originOf(enderecos.urlApi) || originOf(enderecos.urlToken);
  const dirty = values.caminhoApi !== enderecos.caminhoApi || values.caminhoToken !== enderecos.caminhoToken;
  const isDefault = values.caminhoApi === enderecos.padrao.caminhoApi && values.caminhoToken === enderecos.padrao.caminhoToken;

  useEffect(() => { onDirty(ambiente, dirty); }, [ambiente, dirty, onDirty]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found = validatePaths(ambiente, values.caminhoApi, values.caminhoToken);
    setErrors(found); setFailure(undefined);
    if (found.caminhoApi || found.caminhoToken) {
      // Foco no primeiro campo inválido depois do render (aria-invalid vem do Field).
      window.requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>("[aria-invalid=true]")?.focus());
      return;
    }
    setBusy(true);
    const error = await write(() => saveEnderecos(versao, ambiente, values.caminhoApi, values.caminhoToken), (result) => result.alterada
      ? `Endereços de ${sigla} salvos (versão ${result.versao}). Valem para pedidos novos; os já registrados seguem com os anteriores.`
      : `Os endereços de ${sigla} já eram esses; nada mudou.`);
    setBusy(false);
    setFailure(error);
  }

  const set = (key: keyof Caminhos) => (event: { target: { value: string } }) => setValues((current) => ({ ...current, [key]: event.target.value }));
  return <Panel headingId={headingId}
    title={<span className="inline-flex flex-wrap items-center gap-2">Endereços de {sigla}{active && <Badge tone="neutral">Ambiente ativo</Badge>}</span>}
    description={<>{ambienteReal(ambiente).nome}. O host é fixo; só os caminhos podem mudar.</>}>
    <form ref={form} noValidate onSubmit={submit} autoComplete="off" className="grid gap-4">
      <p className="m-0 text-sm">Host fixo: <code translate="no" className="font-mono text-[13px] break-all">{origin || "—"}</code></p>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <Field label="Caminho da API" hint={`Padrão: ${enderecos.padrao.caminhoApi}`} error={errors.caminhoApi}>
            {(props) => <Input {...props} name={`caminho-api-${ambiente}`} value={values.caminhoApi} maxLength={120} autoComplete="off"
              spellCheck={false} translate="no" className="font-mono" onChange={set("caminhoApi")} />}
          </Field>
          <ResultUrl origin={origin} path={values.caminhoApi} />
        </div>
        <div className="grid content-start gap-1.5">
          <Field label="Caminho do token" hint={`Padrão: ${enderecos.padrao.caminhoToken}`} error={errors.caminhoToken}>
            {(props) => <Input {...props} name={`caminho-token-${ambiente}`} value={values.caminhoToken} maxLength={120} autoComplete="off"
              spellCheck={false} translate="no" className="font-mono" onChange={set("caminhoToken")} />}
          </Field>
          <ResultUrl origin={origin} path={values.caminhoToken} />
        </div>
      </div>
      {failure && <Alert><FailureText error={failure} /></Alert>}
      <div className="flex flex-wrap items-center gap-2 border-t border-regua pt-4">
        <Button type="submit" disabled={busy}>{busy ? "Salvando…" : `Salvar endereços de ${sigla}`}</Button>
        <Button type="button" variant="outline" disabled={busy || isDefault}
          onClick={() => { setValues({ ...enderecos.padrao }); setErrors({}); }}>Restaurar padrão</Button>
        {dirty && <span className="text-[13px] text-muted-foreground">Alteração não salva.</span>}
        {isDefault && !dirty && <span className="text-[13px] text-muted-foreground">Usando o padrão.</span>}
      </div>
    </form>
  </Panel>;
}

function ResultUrl({ origin, path }: { origin: string; path: string }) {
  return <p className="m-0 text-[13px] text-muted-foreground">URL resultante:{" "}
    <code translate="no" className="font-mono break-all text-tinta">{origin}{path}</code></p>;
}

type HostStep = { host: string; action: "autorizar" | "revogar" };

function HostsPanel({ ambiente, versao, enderecos, write }: { ambiente: AmbienteReal; versao: number; enderecos: Enderecos; write: Write }) {
  const headingId = useId();
  const [step, setStep] = useState<HostStep>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError>();
  const [seenVersao, setSeenVersao] = useState(versao);
  if (seenVersao !== versao) { setSeenVersao(versao); setFailure(undefined); }
  const sigla = SIGLA[ambiente];
  const observed = enderecos.hostsObservados;
  const hosts: HostObservado[] = observed
    ?? enderecos.hostsDownload.map((host) => ({ host, autorizado: true, autorizavel: true, aguardando: 0 }));
  const authorized = hosts.filter((item) => item.autorizado).length;

  async function confirm() {
    if (!step || busy) return;
    setBusy(true); setFailure(undefined);
    const { host, action } = step;
    const error = await write(
      () => action === "autorizar" ? authorizeHost(versao, ambiente, host) : revokeHost(versao, ambiente, host),
      (result) => !result.alterada ? `Nada mudou: ${host} já estava ${action === "autorizar" ? "autorizado" : "revogado"} em ${sigla}.`
        : action === "autorizar" ? `Host ${host} autorizado em ${sigla} (versão ${result.versao}). As consultas que esperavam por ele foram retomadas.`
          : `Host ${host} revogado em ${sigla} (versão ${result.versao}). Arquivos desse host não serão mais baixados.`);
    setBusy(false);
    setStep(undefined);
    setFailure(error);
    // O botão confirmado deixa de existir; o foco volta ao título do painel.
    window.requestAnimationFrame(() => document.getElementById(headingId)?.focus());
  }

  return <Panel headingId={headingId} title={`Hosts de download de ${sigla}`}
    description={<>Endereços de onde o arquivo pedido à Receita pode ser baixado. Só aparece aqui um host que a Receita já informou neste ambiente; <span className="tabular">{authorized}</span> autorizado{authorized === 1 ? "" : "s"}.</>}>
    <div className="grid gap-3">
      {observed === null && <Alert tone="warning">Não foi possível ler os hosts observados agora; abaixo, só os já autorizados.</Alert>}
      {failure && <Alert><FailureText error={failure} /></Alert>}
      {hosts.length === 0
        ? <EmptyState embedded className="-mx-gutter -my-gutter" title="Nenhum host">
            Nenhum host observado. Ele aparece quando a Receita concluir uma consulta neste ambiente.
          </EmptyState>
        : <ul className="m-0 grid list-none p-0">
            {hosts.map((item, index) => <HostRow key={item.host} item={item} first={index === 0} step={step} busy={busy}
              onStep={(action) => { setFailure(undefined); setStep({ host: item.host, action }); }}
              onCancel={() => setStep(undefined)} onConfirm={() => void confirm()} />)}
          </ul>}
    </div>
  </Panel>;
}

function HostRow({ item, first, step, busy, onStep, onCancel, onConfirm }: {
  item: HostObservado; first: boolean; step?: HostStep; busy: boolean; onStep(action: HostStep["action"]): void; onCancel(): void; onConfirm(): void;
}) {
  const pending = step?.host === item.host ? step.action : undefined;
  const waiting = waitingText(item.aguardando);
  const trigger = useRef<HTMLButtonElement>(null);
  // Cancelar devolve o foco ao botão da linha que abriu a confirmação (sem isso ele cai no body).
  const cancel = () => { onCancel(); window.requestAnimationFrame(() => trigger.current?.focus()); };
  let actions: ReactNode;
  if (pending === "revogar") {
    // Foco inicial em Cancelar, não na ação destrutiva.
    actions = <>
      <Button variant="destructive" size="sm" disabled={busy} onClick={onConfirm}>{busy ? "Revogando…" : "Confirmar revogação"}<span className="sr-only"> de {item.host}</span></Button>
      <Button variant="ghost" size="sm" autoFocus disabled={busy} onClick={cancel}>Cancelar<span className="sr-only"> a revogação de {item.host}</span></Button>
    </>;
  } else if (pending === "autorizar") {
    actions = <>
      <Button size="sm" autoFocus disabled={busy} onClick={onConfirm}>{busy ? "Autorizando…" : "Confirmar autorização"}<span className="sr-only"> de {item.host}</span></Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={cancel}>Cancelar<span className="sr-only"> a autorização de {item.host}</span></Button>
    </>;
  } else if (item.autorizado) {
    actions = <Button ref={trigger} variant="outline" size="sm" disabled={busy} onClick={() => onStep("revogar")}>Revogar<span className="sr-only"> {item.host}</span></Button>;
  } else if (item.autorizavel) {
    actions = <Button ref={trigger} variant="outline" size="sm" disabled={busy} onClick={() => onStep("autorizar")}>Autorizar<span className="sr-only"> {item.host}</span></Button>;
  } else {
    actions = <span className="text-[13px] text-muted-foreground">Não pode ser autorizado (endereço IP ou domínio interno).</span>;
  }
  return <li className={first ? "grid gap-2 pb-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center" : "grid gap-2 border-t border-regua py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"}>
    <div className="grid min-w-0 gap-1">
      <code translate="no" className="font-mono text-[13px] break-all">{item.host}</code>
      <span className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
        {item.autorizado
          ? <Badge tone="success"><Check size={12} aria-hidden />Autorizado</Badge>
          : <Badge tone="neutral"><CircleHelp size={12} aria-hidden />Não autorizado</Badge>}
        {waiting && <span className="inline-flex items-center gap-1 tabular"><Clock size={12} aria-hidden />{waiting}</span>}
      </span>
    </div>
    <div className="flex flex-wrap items-center gap-2">{actions}</div>
    {pending === "revogar" && <p className="m-0 text-[13px] text-muted-foreground md:col-span-2">Depois de revogar, arquivos deste host deixam de ser baixados até nova autorização.</p>}
    {pending === "autorizar" && <p className="m-0 text-[13px] text-muted-foreground md:col-span-2">As consultas que esperam por este host neste ambiente são retomadas na hora.</p>}
  </li>;
}

function HistoryPanel({ versao }: { versao: number }) {
  const headingId = useId();
  // Pilha de cursores: [undefined] = primeira página; "Anterior" desempilha. Sem total conhecido: nunca o texto de página com total (DESIGN.md §4).
  const [stack, setStack] = useState<(number | undefined)[]>([undefined]);
  useEffect(() => { setStack((current) => current.length === 1 ? current : [undefined]); }, [versao]);
  const cursor = stack[stack.length - 1];
  const history = useResource((signal) => fetchHistory(cursor, signal), [cursor, versao]);
  const items = history.data?.itens ?? [];
  const next = history.data?.proximo ?? null;
  const author = (value: string | null) => value ?? "Sistema (carga inicial)";

  return <Panel headingId={headingId} title="Histórico" bodyClassName="p-0"
    description="Versões da configuração, da mais recente para a mais antiga. Nenhuma versão é apagada.">
    {history.loading && !history.data && <LoadingState label="Carregando o histórico" className="p-gutter" />}
    {history.error && <ErrorState embedded title="Não foi possível carregar o histórico" error={history.error} onRetry={history.retry} />}
    {history.data && items.length === 0 && <EmptyState embedded title="Nenhuma versão nesta página">
      Volte à primeira página para ver as versões mais recentes.</EmptyState>}
    {items.length > 0 && <>
      <div role="region" aria-label="Tabela do histórico da configuração" tabIndex={0}
        className="hidden overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)] md:block">
        <Table className="min-w-[720px]">
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="pl-4 sm:pl-5">Versão</TableHead><TableHead scope="col">Data</TableHead>
            <TableHead scope="col">Alteração</TableHead><TableHead scope="col">Ambiente ativo</TableHead>
            <TableHead scope="col">Detalhe</TableHead><TableHead scope="col" className="pr-4 sm:pr-5">Autor</TableHead>
          </TableRow></TableHeader>
          <TableBody>{items.map((item) => <TableRow key={item.versao}>
            <TableCell className="pl-4 tabular sm:pl-5">{item.versao}</TableCell>
            <TableCell className="tabular whitespace-nowrap">{formatDateTime(item.alteradaEm)}</TableCell>
            <TableCell>{alteracaoLabel(item.alteracao)}</TableCell>
            <TableCell><SiglaBadge ambiente={item.ambiente} /></TableCell>
            <TableCell><span translate="no" className="break-all">{historyDetail(item)}</span></TableCell>
            <TableCell className="pr-4 sm:pr-5">{author(item.autor)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      <ul className="m-0 grid list-none p-0 md:hidden" aria-label="Histórico da configuração">
        {items.map((item, index) => <li key={item.versao} className={index === 0 ? "grid gap-1 px-gutter py-3" : "grid gap-1 border-t border-regua px-gutter py-3"}>
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">Versão <span className="tabular">{item.versao}</span></span>
            <SiglaBadge ambiente={item.ambiente} />
          </span>
          <span className="text-sm">{alteracaoLabel(item.alteracao)}{item.sujeitoAmbiente || item.sujeitoHost
            ? <> · <span translate="no" className="break-all">{historyDetail(item)}</span></> : null}</span>
          <span className="text-[13px] text-muted-foreground"><span className="tabular">{formatDateTime(item.alteradaEm)}</span> · {author(item.autor)}</span>
        </li>)}
      </ul>
    </>}
    <Pager label="Paginação do histórico">
      {items.length > 0 && <p role="status" className="m-0 mr-auto text-muted-foreground">
        Versões <span className="tabular">{items[0].versao}</span> a <span className="tabular">{items[items.length - 1].versao}</span></p>}
      <PageStep dir="first" disabled={stack.length === 1 || history.loading} onClick={() => setStack([undefined])} />
      <PageStep dir="prev" disabled={stack.length === 1 || history.loading} onClick={() => setStack((current) => current.slice(0, -1))} />
      <PageStep dir="next" disabled={next === null || history.loading} onClick={() => next !== null && setStack((current) => [...current, next])} />
    </Pager>
  </Panel>;
}

function FailureText({ error, reopen = false }: { error: ApiError; reopen?: boolean }) {
  const known = refusal(error);
  return <span className="grid gap-1">
    <span>{known ? `${known.title}. ${known.text}` : error.message}</span>
    {reopen && isVersionConflict(error) && <span className="font-normal">Feche este diálogo e use “Recarregar configuração”.</span>}
    {error.correlationId && <span className="text-[13px] font-normal">Protocolo para suporte: <code className="font-mono">{error.correlationId}</code></span>}
  </span>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}
