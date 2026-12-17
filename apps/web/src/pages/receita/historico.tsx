import { type ReactNode, useEffect, useId, useState } from "react";
import { Check, ChevronRight, CircleDot, Clock } from "lucide-react";
import { ConfirmRootDialog } from "@/components/confirm-root-dialog";
import { CapabilityNotice, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  AMBIENTE_HISTORICO_LABEL, type AmbienteHistorico, AMBIENTES_HISTORICO, ambienteInicial, bloqueioRecarga, desvioLabel,
  emAndamento, escopoDe, ESCRITA_LABEL, ETAPA_LABEL, faseHistorico, fetchStatusHistorico, type JobCounts, raizValida, recarregarHistorico,
  fraseSituacao, comHistorico, resumoRecarga, situacaoDoEscopo, type StatusHistorico, totalDesvios,
} from "@/lib/historico-rfb";
import { can } from "@/lib/permissions";
import { type AmbienteReal, POLL_MS } from "@/lib/receita";
import { useResource } from "@/lib/use-resource";

/**
 * SPEC 02H · painel "Histórico dos arquivos" por ambiente e matriz (só ADMIN; o servidor também recusa com 403).
 * Situação (pendências, conclusões, tarefas, desvios e conferência com a importação: só contagens e IDs) e a ação
 * "Recarregar histórico" com confirmação pela raiz. Nada é enviado à Receita: o worker relê os arquivos já guardados.
 * Enquanto houver recarga na fila ou rodando, o botão fica desabilitado e a situação é relida a cada 15 s.
 */

const asApiError = (failure: unknown) => failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");

export function HistoricoPanel({ raiz, empresa, ativo }: { raiz: string; empresa: string; ativo: AmbienteReal | null }) {
  const { session } = useAuth();
  const admin = session.status === "authenticated" && can(session.user.role, "rfbHistory.manage");
  if (!admin) return null;
  return <HistoricoArea raiz={raiz} empresa={empresa} ativo={ativo} />;
}

function HistoricoArea({ raiz, empresa, ativo }: { raiz: string; empresa: string; ativo: AmbienteReal | null }) {
  const headingId = useId();
  const [ambiente, setAmbiente] = useState<AmbienteHistorico>(() => ambienteInicial(ativo));
  const valida = raizValida(raiz);
  // A situação vem marcada com o escopo pedido: ao trocar de ambiente, a anterior não é mostrada (nem usada no bloqueio).
  const status = useResource((signal) => fetchStatusHistorico(ambiente, raiz, signal).then((lida) => ({ escopo: escopoDe(ambiente, raiz), lida })),
    [ambiente, raiz], valida);
  const [dialog, setDialog] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState<ApiError>();
  const [resultado, setResultado] = useState<string>();
  const data = situacaoDoEscopo(status.data, ambiente, raiz);
  const fase = data ? faseHistorico(data) : undefined;
  const bloqueio = bloqueioRecarga(data, enviando);
  const { retry } = status;

  useEffect(() => {
    if (fase !== "andamento") return;
    const timer = window.setTimeout(retry, POLL_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fase, data]);

  async function confirmar() {
    setEnviando(true); setFalha(undefined);
    try {
      setResultado(resumoRecarga(await recarregarHistorico(ambiente, raiz)).texto);
      setDialog(false);
      retry();
    } catch (failure) {
      setFalha(asApiError(failure));
    } finally { setEnviando(false); }
  }

  if (status.error?.status === 403 || falha?.status === 403) {
    return <div className="lg:col-span-2"><RestrictedState title="Histórico dos arquivos: acesso restrito a administradores" /></div>;
  }

  return <Panel title="Histórico dos arquivos da Receita" headingId={headingId} className="lg:col-span-2"
    description={`${empresa} · matriz ${raiz}. Guarda cada registro dos arquivos já importados em formato próprio para consulta futura.`}
    actions={<Button variant="outline" size="sm" onClick={retry} disabled={status.loading || !valida}>{status.loading ? "Atualizando…" : "Atualizar"}</Button>}>
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] md:items-start">
        <Field label="Ambiente dos arquivos" hint={ativo ? "Começa no ambiente ativo da instalação." : undefined}>
          {(props) => <Select {...props} value={ambiente} disabled={enviando}
            onChange={(event) => { setAmbiente(event.target.value as AmbienteHistorico); setResultado(undefined); setFalha(undefined); }}>
            {AMBIENTES_HISTORICO.map((item) => <option key={item} value={item}>{AMBIENTE_HISTORICO_LABEL[item]}</option>)}
          </Select>}
        </Field>
        <Alert tone="info">A Receita não é contatada: a recarga relê os arquivos já guardados nesta instalação. Arquivo ausente ou
          adulterado não é recarregado; ele aparece em Pendências e continua fora do histórico.</Alert>
      </div>
      {!valida && <Alert tone="warning">A matriz desta empresa não tem 8 caracteres válidos; o histórico não pode ser consultado.</Alert>}
      {valida && status.loading && !data && <LoadingState label="Carregando a situação do histórico" lines={3} />}
      {status.error && <ErrorState embedded className="-mx-gutter" title="Não foi possível carregar a situação do histórico"
        error={status.error} onRetry={retry} />}
      {data && fase && <Situacao data={data} fase={fase} />}
      {resultado && <Alert tone="success" bodyClassName="flex flex-wrap items-center justify-between gap-3">
        <span>{resultado}</span>
        <Button variant="ghost" size="sm" onClick={() => setResultado(undefined)}>Dispensar</Button>
      </Alert>}
      {falha && !dialog && <Alert><Falha error={falha} /></Alert>}
      <div className="-mx-gutter flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-regua px-gutter pt-4">
        <Button disabled={Boolean(bloqueio) || !valida} onClick={() => { setFalha(undefined); setResultado(undefined); setDialog(true); }}>
          {enviando ? "Recarregando…" : "Recarregar histórico"}
        </Button>
        {valida && bloqueio && <span role="status" className="text-[13px] text-muted-foreground">{bloqueio}</span>}
      </div>
      <CapabilityNotice id="reprocessamento" />
    </div>
    {data && <ConfirmRootDialog open={dialog} title={`Recarregar o histórico · ${AMBIENTE_HISTORICO_LABEL[ambiente]}`} root={raiz}
      confirmLabel="Recarregar histórico" busy={enviando} onClose={() => setDialog(false)} onConfirm={() => void confirmar()}
      error={falha && <Falha error={falha} />}>
      <dl className="m-0 grid gap-2 text-sm">
        <Item term="Empresa">{empresa} · matriz <span translate="no" className="font-mono">{raiz}</span></Item>
        <Item term="Ambiente">{AMBIENTE_HISTORICO_LABEL[ambiente]}</Item>
        <Item term="Arquivos sem histórico"><span className="tabular">{data.pendentes.total}</span> (até 200 por pedido)</Item>
        <Item term="Receita">Não é contatada. O processamento relê os arquivos já guardados.</Item>
        <Item term="Repetir">Pedir de novo não duplica: arquivos já na fila continuam com a mesma tarefa.</Item>
      </dl>
    </ConfirmRootDialog>}
  </Panel>;
}

const FASE = {
  andamento: { tone: "info", icon: CircleDot, label: "Recarga em andamento" },
  pendente: { tone: "warning", icon: Clock, label: "Há arquivos sem histórico" },
  vazio: { tone: "success", icon: Check, label: "Nada a recarregar" },
} as const;

function Situacao({ data, fase }: { data: StatusHistorico; fase: keyof typeof FASE }) {
  const { tone, icon: Icon, label } = FASE[fase];
  const concluidos = comHistorico(data);
  const desvios = totalDesvios(data);
  return <div className="grid gap-4">
    <p role="status" className="m-0 flex flex-wrap items-center gap-2 text-sm">
      <Badge tone={tone}><Icon size={12} aria-hidden />{label}</Badge>
      <span className="text-[13px] text-muted-foreground">{fraseSituacao(data)}</span>
    </p>
    <dl className="m-0 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
      <Item term="Arquivos sem histórico"><span className="tabular">{data.pendentes.total}</span></Item>
      <Item term="Arquivos com histórico"><span className="tabular">{concluidos}</span>
        <span className="block text-[13px] text-muted-foreground">
          {(Object.keys(ESCRITA_LABEL) as (keyof typeof ESCRITA_LABEL)[]).map((etapa) =>
            <span key={etapa} className="block">{ESCRITA_LABEL[etapa]}: <span className="tabular">{data.concluidos[etapa]}</span></span>)}
        </span></Item>
      <Item term="Tarefas de recarga"><Tarefas jobs={data.jobs.RFB_BACKFILL} /></Item>
      <Item term="Conferência com a importação"><span className="tabular">{data.paridade.conferidos}</span> conferidos ·{" "}
        <span className="tabular">{data.paridade.divergentes}</span> divergentes</Item>
    </dl>
    {data.pendentes.loteIds.length > 0 && <Ids titulo="Identificadores dos arquivos sem histórico" ids={data.pendentes.loteIds} total={data.pendentes.total} />}
    {data.paridade.loteIds.length > 0 && <Ids titulo="Identificadores dos arquivos com valores divergentes" ids={data.paridade.loteIds} total={data.paridade.divergentes} />}
    <div className="grid gap-2">
      <h3 className="m-0 text-sm font-semibold">Pendências <span className="font-normal text-muted-foreground">· <span className="tabular">{desvios}</span></span></h3>
      {data.drift.length === 0
        ? <p className="m-0 text-[13px] text-muted-foreground">Nenhum arquivo recusado no histórico.</p>
        : <>
          <p className="m-0 text-[13px] text-muted-foreground">Arquivos que não entraram no histórico. Nenhum valor é inventado: o arquivo fica de fora até ser corrigido.</p>
          <ul className="m-0 grid list-none p-0 text-sm">
            {data.drift.map((item, index) => <li key={`${item.etapa}-${item.codigo}`}
              className={index === 0 ? "grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-2" : "grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-t border-regua py-2"}>
              <span className="min-w-0"><span className="font-medium">{desvioLabel(item.codigo)}</span>
                <span className="block text-[13px] text-muted-foreground">{ETAPA_LABEL[item.etapa]} · código <code translate="no" className="font-mono">{item.codigo}</code></span></span>
              <span className="tabular">{item.total}</span>
            </li>)}
          </ul>
        </>}
    </div>
  </div>;
}

function Tarefas({ jobs }: { jobs: JobCounts }) {
  return <span className="grid gap-0.5">
    <span><span className="tabular">{emAndamento(jobs)}</span> em andamento</span>
    <span className="text-[13px] text-muted-foreground"><span className="tabular">{jobs.QUEUED}</span> na fila · <span className="tabular">{jobs.RUNNING}</span> rodando ·{" "}
      <span className="tabular">{jobs.SUCCEEDED}</span> concluídas · <span className="tabular">{jobs.FAILED}</span> com falha</span>
  </span>;
}

function Ids({ titulo, ids, total }: { titulo: string; ids: string[]; total: number }) {
  return <details className="group">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
      <ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      <span className="min-w-0">{titulo} (<span className="tabular">{ids.length}</span>{total > ids.length ? <> de <span className="tabular">{total}</span></> : null})</span>
    </summary>
    <ul className="m-0 mt-2 grid list-none gap-1 p-0 sm:grid-cols-2 xl:grid-cols-3">
      {ids.map((id) => <li key={id}><code translate="no" className="font-mono text-[13px] break-all">{id}</code></li>)}
    </ul>
  </details>;
}

function Falha({ error }: { error: ApiError }) {
  return <span className="grid gap-1">
    <span>{error.message}</span>
    {error.correlationId && <span className="text-[13px] font-normal">Protocolo para suporte: <code className="font-mono">{error.correlationId}</code></span>}
  </span>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid content-start gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}
