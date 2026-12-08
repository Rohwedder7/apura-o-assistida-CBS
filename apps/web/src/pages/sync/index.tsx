import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Check, Circle, CircleDot, CircleHelp, X } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, type BadgeTone, Panel } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import {
  classifySync, createSync, type Feed, FEED_LABEL, FEEDS, fetchSync, isBaseCnpj, newIntent, normalizeBaseCnpj, pollSync,
  retryIntent, SYNC_POLL, SYNC_STEPS, type SyncClassification, type SyncIntent, type SyncPhase, type SyncStatus,
} from "@/lib/sincronizacoes";

type Track =
  | { kind: "idle" }
  | { kind: "sending"; intent: SyncIntent }
  | { kind: "sendError"; intent: SyncIntent; error: ApiError }
  | {
      kind: "tracking"; intent: SyncIntent; jobId: string; status?: SyncStatus; run: number;
      poll: "running" | "limite" | "erro" | "fim"; error?: ApiError;
    };

const HEADING = "acompanhamento-heading";
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: "America/Sao_Paulo" });
const PHASE_TONE: Record<SyncPhase, BadgeTone> = { andamento: "info", sucesso: "success", falha: "danger", incerta: "warning" };
const asApiError = (failure: unknown) => failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");

export default function SyncPage() {
  const [baseCnpj, setBaseCnpj] = useState("00123456");
  const [feed, setFeed] = useState<Feed>("DEBITOS");
  const [fieldError, setFieldError] = useState<string>();
  const [track, setTrack] = useState<Track>({ kind: "idle" });

  const focusPanel = () => window.requestAnimationFrame(() => document.getElementById(HEADING)?.focus());

  // Envio: cancelado ao desmontar; repetir o efeito (StrictMode) reenvia com a mesma chave, o servidor reaproveita.
  const sending = track.kind === "sending" ? track.intent : undefined;
  useEffect(() => {
    if (!sending) return;
    const controller = new AbortController();
    createSync(sending, controller.signal)
      .then((created) => setTrack({ kind: "tracking", intent: sending, jobId: created.jobId, run: 0, poll: "running" }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setTrack({ kind: "sendError", intent: sending, error: asApiError(failure) });
      });
    return () => controller.abort();
  }, [sending]);

  // Acompanhamento: intervalo fixo, limite de tentativas, parada no desfecho e cancelamento ao desmontar.
  const tracking = track.kind === "tracking" && track.poll === "running" ? track : undefined;
  const pollKey = tracking ? `${tracking.jobId}:${tracking.run}` : undefined;
  useEffect(() => {
    if (!tracking) return;
    const { jobId, intent } = tracking;
    const controller = new AbortController();
    const update = (patch: Partial<Extract<Track, { kind: "tracking" }>>) =>
      setTrack((current) => current.kind === "tracking" && current.jobId === jobId ? { ...current, ...patch } : current);
    pollSync({
      fetchStatus: (signal) => fetchSync(jobId, intent.environment, intent.baseCnpj, signal),
      onUpdate: (status) => update({ status }), signal: controller.signal,
    }).then((result) => {
      if (result.kind === "terminal") update({ poll: "fim" });
      else if (result.kind === "limite") update({ poll: "limite" });
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) update({ poll: "erro", error: asApiError(failure) });
    });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollKey]);

  const busy = track.kind === "sending" || (track.kind === "tracking" && track.poll === "running");

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = normalizeBaseCnpj(baseCnpj);
    setBaseCnpj(value);
    if (!isBaseCnpj(value)) { setFieldError("Informe os 8 dígitos da raiz."); return; }
    setFieldError(undefined);
    setTrack({ kind: "sending", intent: newIntent({ baseCnpj: value, feed }) });
    focusPanel();
  }
  const resend = (intent: SyncIntent, phase: "envio" | "execucao") => { setTrack({ kind: "sending", intent: retryIntent(intent, phase) }); focusPanel(); };
  const resume = () => {
    setTrack((current) => current.kind === "tracking" ? { ...current, poll: "running", error: undefined, run: current.run + 1 } : current);
    focusPanel();
  };

  return <>
    <PageHeader title="Sincronização" badges={<DemoBadge label="Demonstração · modo simulado" />}
      description="Solicite e acompanhe a consulta de uma fonte da Receita em modo simulado. Nenhuma consulta é feita à Receita Federal: o worker usa um simulador local com raízes sintéticas." />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
      <Panel title="Nova sincronização" headingId="nova-sincronizacao-heading"
        description="Ambiente Demonstração. A raiz e a fonte definem o escopo consultado no simulador.">
        <form noValidate onSubmit={submit} className="grid gap-4">
          <div className="grid gap-1.5">
            <p className="m-0 text-sm font-medium">Ambiente</p>
            <p className="m-0 text-sm text-muted-foreground">Demonstração (simulado)</p>
          </div>
          <Field label="Raiz do CNPJ" error={fieldError}
            hint="8 dígitos. Cenários do simulador: 99900001 conclui o ciclo; 99900008 termina em falha.">
            {(props) => <Input {...props} value={baseCnpj} maxLength={8} autoComplete="off" spellCheck={false} inputMode="numeric"
              className="font-mono" onChange={(event) => setBaseCnpj(event.target.value)} disabled={busy} />}
          </Field>
          <Field label="Fonte">
            {(props) => <Select {...props} value={feed} onChange={(event) => setFeed(event.target.value as Feed)} disabled={busy}>
              {FEEDS.map((item) => <option key={item} value={item}>{FEED_LABEL[item]}</option>)}
            </Select>}
          </Field>
          <div>
            <Button type="submit" disabled={busy}>{busy ? "Sincronização em andamento" : "Sincronizar"}</Button>
          </div>
        </form>
      </Panel>
      <Panel title="Acompanhamento" headingId={HEADING}
        description={`Consulta a situação a cada ${SYNC_POLL.intervalMs / 1000} s enquanto esta página estiver aberta.`}>
        <TrackView track={track} onResend={resend} onResume={resume} />
      </Panel>
    </div>
  </>;
}

function TrackView({ track, onResend, onResume }: {
  track: Track; onResend(intent: SyncIntent, phase: "envio" | "execucao"): void; onResume(): void;
}) {
  if (track.kind === "idle") {
    return <EmptyState embedded className="-m-gutter" title="Nenhuma sincronização acompanhada nesta sessão">
      Preencha a raiz e a fonte e selecione Sincronizar. O progresso aparece aqui.
    </EmptyState>;
  }
  if (track.kind === "sending") return <LoadingState label="Registrando a solicitação de sincronização" />;
  if (track.kind === "sendError") {
    if (track.error.status === 403) return <RestrictedState title="Sincronização não permitida para o seu perfil" />;
    return <ErrorState embedded className="-m-gutter" title="Não foi possível registrar a solicitação" error={track.error}
      onRetry={() => onResend(track.intent, "envio")} />;
  }
  const { status, intent } = track;
  const outcome = status ? classifySync(status) : undefined;
  return <div className="grid gap-4">
    <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">Situação:</span>
      {outcome
        ? <><Badge tone={PHASE_TONE[outcome.phase]}><PhaseIcon phase={outcome.phase} />{outcome.label}</Badge>
            <span className="text-muted-foreground">{outcome.description}</span></>
        : <span className="text-muted-foreground">Solicitação registrada; consultando a situação.</span>}
    </div>
    {status?.simulated === false && <Alert tone="warning">O servidor informou modo real. Esta tela foi validada só para o modo simulado.</Alert>}
    <dl className="m-0 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      <Item term="Ambiente">Demonstração (simulado)</Item>
      <Item term="Raiz do CNPJ"><span className="font-mono">{intent.baseCnpj}</span></Item>
      <Item term="Fonte">{FEED_LABEL[intent.feed]}</Item>
      <Item term="Consulta à Receita">Não houve; resposta do simulador local</Item>
      {status && <Item term="Tentativas do worker"><span className="tabular">{status.job.attempts}</span></Item>}
      {status && <Item term="Atualizado em"><span className="tabular">{dateTime.format(new Date(status.updatedAt))}</span></Item>}
    </dl>
    <Steps outcome={outcome} />
    {track.poll === "erro" && track.error && <ErrorState embedded className="-mx-gutter" title="Não foi possível consultar a situação"
      error={track.error} onRetry={onResume} />}
    {track.poll === "limite" && <Alert tone="warning" bodyClassName="grid gap-2">
      <span>O acompanhamento parou após {SYNC_POLL.maxAttempts} consultas sem desfecho. A sincronização pode continuar no servidor; ainda não há resultado.</span>
      <span><Button variant="outline" size="sm" onClick={onResume}>Continuar acompanhando</Button></span>
    </Alert>}
    {track.poll === "fim" && outcome?.phase === "sucesso" && <Alert tone="success">
      Sincronização simulada concluída. Nenhuma consulta foi feita à Receita Federal.
    </Alert>}
    {track.poll === "fim" && outcome?.phase === "falha" && <Alert tone="error" bodyClassName="grid gap-2">
      <span>Sincronização simulada não concluída.</span>
      {status?.error && <span className="font-normal">Mensagem do servidor (simulador): {status.error.message}</span>}
      {status && <span className="text-[13px] font-normal">Protocolo para suporte: <code className="font-mono">{status.correlationId}</code></span>}
      <span><Button variant="outline" size="sm" onClick={() => onResend(intent, "execucao")}>Tentar novamente</Button></span>
    </Alert>}
    {track.poll === "fim" && outcome?.phase === "incerta" && <Alert tone="warning">
      Abertura incerta. Confira a situação antes de solicitar de novo pelo formulário; uma nova solicitação cria outra consulta simulada.
    </Alert>}
  </div>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}

function PhaseIcon({ phase }: { phase: SyncPhase }) {
  const Icon = { andamento: CircleDot, sucesso: Check, falha: X, incerta: CircleHelp }[phase];
  return <Icon size={12} aria-hidden />;
}

/** Etapas por ícone + palavra (nunca só cor). Sem animação. */
function Steps({ outcome }: { outcome?: SyncClassification }) {
  const current = outcome ? SYNC_STEPS.findIndex((step) => step.id === outcome.step) : 0;
  return <ol aria-label="Etapas da sincronização" className="m-0 grid list-none gap-1.5 border-t border-regua p-0 pt-3 text-sm">
    {SYNC_STEPS.map((step, index) => {
      let state: { word: string; icon: ReactNode; className: string };
      if (outcome?.phase === "sucesso" || index < current) state = { word: "Concluída", icon: <Check size={14} />, className: "text-success" };
      else if (index === current && outcome?.phase === "falha") state = { word: "Falhou", icon: <X size={14} />, className: "text-destructive" };
      else if (index === current && outcome?.phase === "incerta") state = { word: "Incerta", icon: <CircleHelp size={14} />, className: "text-warning" };
      else if (index === current) state = { word: "Em andamento", icon: <CircleDot size={14} />, className: "text-accent-foreground" };
      else if (outcome && outcome.phase !== "andamento") state = { word: "Não executada", icon: <Circle size={14} />, className: "text-muted-foreground" };
      else state = { word: "Aguardando", icon: <Circle size={14} />, className: "text-muted-foreground" };
      return <li key={step.id} aria-current={index === current && outcome?.phase === "andamento" ? "step" : undefined}
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span aria-hidden className={state.className}>{state.icon}</span>
        <span>{step.label}</span>
        <span className={`text-[13px] ${state.className}`}>· {state.word}</span>
      </li>;
    })}
  </ol>;
}
