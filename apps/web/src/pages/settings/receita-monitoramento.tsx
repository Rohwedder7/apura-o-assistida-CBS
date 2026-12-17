import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { FlaskConical, ShieldAlert } from "lucide-react";
import { HttpEvento, ResultadoEvento } from "@/components/rfb-evento";
import { EmptyState, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Pager, PageStep } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { type AmbienteReal, AMBIENTES_REAIS, ambienteReal, type Configuracao, SIGLA } from "@/lib/receita";
import {
  aberturasText, type AmbienteMonitorado, anterior, atualizar, configMudou, eventosDaPagina, fetchEventos,
  fetchMonitoramento, focoAposNavegar, type Monitoramento, type Ocorrencia, type Passo, type Pilha, PRIMEIRA, proxima, SITUACOES,
  staleText, tipoEventoLabel, tokensText,
} from "@/lib/receita-monitoramento";
import { type Resource, useResource } from "@/lib/use-resource";

/**
 * SPEC 06F-4 · monitoramento da integração com a Receita, dentro de "Conexão com a Receita" (só ADMIN). Só leitura e
 * sem polling: relê quando a versão da configuração muda ou quando o administrador usa "Atualizar" (que também volta a
 * linha do tempo à primeira página). "Atualizar" e a paginação usam aria-disabled (o foco não se perde) e recusam a
 * ação no handler enquanto carregam.
 */

const STEP_DISABLED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

export function MonitoramentoPanels({ config, onReload }: { config: Configuracao; onReload(): void }) {
  const [tick, setTick] = useState(0);
  const [pilha, setPilha] = useState<Pilha>(PRIMEIRA);
  const [seenVersao, setSeenVersao] = useState(config.versao);
  // Versão nova = configuração relida: a linha do tempo volta à primeira página (ajuste no render, sem efeito).
  if (seenVersao !== config.versao) { setSeenVersao(config.versao); setPilha(PRIMEIRA); }
  const monitor = useResource((signal) => fetchMonitoramento(signal), [config.versao, tick]);

  function refresh() {
    if (monitor.loading) return;
    const next = atualizar({ tick, pilha });
    setTick(next.tick);
    setPilha(next.pilha);
  }

  return <>
    <MonitorPanel config={config} monitor={monitor} onRefresh={refresh} onReload={onReload} />
    <TimelinePanel config={config} tick={tick} pilha={pilha} setPilha={setPilha} />
  </>;
}

function SiglaBadge({ ambiente }: { ambiente: AmbienteReal }) {
  const Icon = ambiente === "producao" ? ShieldAlert : FlaskConical;
  return <Badge tone={ambiente === "producao" ? "warning" : "info"}><Icon size={12} aria-hidden />{SIGLA[ambiente]}</Badge>;
}

function MonitorPanel({ config, monitor, onRefresh, onReload }: {
  config: Configuracao; monitor: Resource<Monitoramento>;
  onRefresh(): void; onReload(): void;
}) {
  const headingId = useId();
  const data = monitor.data;
  const error = monitor.error;
  return <Panel title="Monitoramento" headingId={headingId}
    description="Tarefas, cotas e últimos resultados da integração nos dois ambientes. “Concluído” quer dizer tarefa terminada, não apuração correta."
    actions={<Button variant="outline" aria-disabled={monitor.loading || undefined} onClick={onRefresh}>
      {monitor.loading && data ? "Atualizando…" : "Atualizar"}</Button>}>
    <div className="grid gap-4">
      {monitor.loading && !data && <LoadingState label="Carregando o monitoramento da Receita" lines={4} />}
      {error && (error.status === 403
        ? <RestrictedState />
        : <ErrorState embedded className="-mx-gutter" title="Não foi possível ler o monitoramento" error={error} onRetry={monitor.retry} />)}
      {data && <>
        <p role="status" className="m-0 text-[13px] text-muted-foreground">
          {error ? staleText(data.geradoEm) : <>Lido em <span className="tabular">{formatDateTime(data.geradoEm)}</span>.</>}
        </p>
        {configMudou(data.versaoAtiva, config.versao) && <Alert tone="warning" bodyClassName="flex flex-wrap items-center justify-between gap-3">
          <span>A configuração mudou: o servidor está na versão <span className="tabular">{data.versaoAtiva?.versao}</span> e esta tela mostra a <span className="tabular">{config.versao}</span>.</span>
          <Button variant="outline" size="sm" onClick={onReload}>Recarregar configuração</Button>
        </Alert>}
        <dl className="m-0 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Item term="Versão ativa da configuração">{data.versaoAtiva
            ? <span className="inline-flex flex-wrap items-center gap-2"><span className="tabular">Versão {data.versaoAtiva.versao}</span><SiglaBadge ambiente={data.versaoAtiva.ambiente} /></span>
            : "Não foi possível ler a configuração vigente agora."}</Item>
          <Item term="Tokens da Receita">{tokensText(data.tokens)}</Item>
        </dl>
        <div role="region" aria-label="Tarefas por situação e ambiente" tabIndex={0} className="-mx-gutter overflow-x-auto border-y border-regua">
          <Table>
            <TableHeader><TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="pl-gutter">Situação</TableHead>
              {AMBIENTES_REAIS.map((ambiente) => <TableHead key={ambiente} scope="col" className="pr-gutter text-right">
                <span className="inline-flex items-center gap-2">{SIGLA[ambiente]}{config.ambiente === ambiente && <Badge tone="neutral">Ativo</Badge>}</span>
              </TableHead>)}
            </TableRow></TableHeader>
            <TableBody>{SITUACOES.map((situacao) => <TableRow key={situacao.chave}>
              <TableHead scope="row" className="pl-gutter font-normal">{situacao.rotulo}</TableHead>
              {AMBIENTES_REAIS.map((ambiente) => <TableCell key={ambiente} className="pr-gutter text-right tabular">
                {data.ambientes[ambiente].jobs[situacao.chave]}</TableCell>)}
            </TableRow>)}</TableBody>
          </Table>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {AMBIENTES_REAIS.map((ambiente) => <AmbienteBlock key={ambiente} ambiente={ambiente} ativo={config.ambiente === ambiente}
            dados={data.ambientes[ambiente]} />)}
        </div>
      </>}
    </div>
  </Panel>;
}

function AmbienteBlock({ ambiente, ativo, dados }: { ambiente: AmbienteReal; ativo: boolean; dados: AmbienteMonitorado }) {
  return <div className="grid content-start gap-2 rounded-surface border border-regua px-gutter py-3">
    <h3 className="m-0 flex flex-wrap items-center gap-2 text-sm font-semibold">
      <SiglaBadge ambiente={ambiente} />{ambienteReal(ambiente).nome}{ativo && <Badge tone="neutral">Ativo</Badge>}
    </h3>
    <dl className="m-0 grid gap-2 text-sm">
      <Item term="Aberturas de consulta">{aberturasText(dados.aberturas)}</Item>
      <Item term="Último sucesso"><OcorrenciaView ocorrencia={dados.ultimoSucesso} /></Item>
      <Item term="Última falha"><OcorrenciaView ocorrencia={dados.ultimaFalha} /></Item>
    </dl>
  </div>;
}

function OcorrenciaView({ ocorrencia }: { ocorrencia: Ocorrencia | null }) {
  if (!ocorrencia) return <span className="text-muted-foreground">Nenhum registro</span>;
  return <span className="grid gap-0.5">
    <span>{tipoEventoLabel(ocorrencia.tipo)} · <span className="tabular">{formatDateTime(ocorrencia.ocorridoEm)}</span></span>
    <span className="text-[13px] text-muted-foreground">Código <code translate="no" className="font-mono break-all">{ocorrencia.codigo}</code>
      {" · "}Protocolo <code translate="no" className="font-mono break-all">{ocorrencia.correlationId}</code></span>
  </span>;
}

function TimelinePanel({ config, tick, pilha, setPilha }: {
  config: Configuracao; tick: number; pilha: Pilha; setPilha(pilha: Pilha): void;
}) {
  const headingId = useId();
  const cursor = pilha[pilha.length - 1];
  const eventos = useResource((signal) => fetchEventos(cursor, signal), [cursor, config.versao, tick]);
  // Só itens da página que está na pilha (enquanto a próxima carrega, a anterior some).
  const page = eventosDaPagina(eventos.data, cursor);
  const itens = page?.itens ?? [];
  const proximo = page?.proximo ?? null;
  const noInicio = pilha.length === 1;
  const blocked: Record<Passo, boolean> = {
    first: noInicio || eventos.loading, prev: noInicio || eventos.loading, next: proximo === null || eventos.loading,
  };
  const moved = useRef<Passo | null>(null);

  // Depois de navegar: se o botão usado ficou indisponível (fim ou início), o foco vai ao título do painel.
  useEffect(() => {
    const foco = focoAposNavegar({
      passo: moved.current, loading: eventos.loading, carregada: page !== undefined, erro: eventos.error !== undefined,
      proximo, noInicio,
    });
    if (foco === "aguardar") return;
    moved.current = null;
    if (foco === "titulo") document.getElementById(headingId)?.focus();
  }, [eventos.loading, page, eventos.error, proximo, noInicio, headingId]);

  function go(step: Passo) {
    if (blocked[step]) return;
    moved.current = step;
    setPilha(step === "first" ? PRIMEIRA : step === "prev" ? anterior(pilha) : proxima(pilha, proximo));
  }

  return <Panel title="Linha do tempo" headingId={headingId} bodyClassName="p-0"
    description="Eventos da integração com a Receita, do mais recente para o mais antigo. Nenhum evento é apagado.">
    {eventos.loading && !page && <LoadingState label="Carregando a linha do tempo" className="p-gutter" />}
    {eventos.error && (eventos.error.status === 403
      ? <div className="p-gutter"><RestrictedState /></div>
      : <ErrorState embedded title="Não foi possível carregar a linha do tempo" error={eventos.error} onRetry={eventos.retry} />)}
    {page && itens.length === 0 && <EmptyState embedded title="Nenhum registro">
      {noInicio ? "Nenhum evento da Receita registrado até agora." : "Volte à primeira página para ver os eventos mais recentes."}
    </EmptyState>}
    {itens.length > 0 && <ol className="m-0 grid list-none p-0" aria-label="Eventos da Receita">
      {itens.map((item, index) => {
        return <li key={item.id} className={index === 0 ? "grid gap-1 px-gutter py-3" : "grid gap-1 border-t border-regua px-gutter py-3"}>
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span className="tabular text-muted-foreground">{formatDateTime(item.ocorridoEm)}</span>
            <SiglaBadge ambiente={item.ambiente} />
            <span className="font-medium">{tipoEventoLabel(item.tipo)}</span>
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
            <ResultadoEvento resultado={item.resultado} />
            {/* SPEC 06G: HTTP da última resposta e motivo (evento anterior à 06G = "HTTP não registrado"). */}
            <HttpEvento httpStatus={item.httpStatus} motivo={item.motivo} />
            <span>Código <code translate="no" className="font-mono break-all text-tinta">{item.codigo}</code></span>
            <span>Protocolo <code translate="no" className="font-mono break-all text-tinta">{item.correlationId}</code></span>
          </span>
        </li>;
      })}
    </ol>}
    <Pager label="Paginação da linha do tempo">
      {page && <p role="status" className="m-0 mr-auto text-muted-foreground">
        <span className="tabular">{itens.length}</span> {itens.length === 1 ? "evento" : "eventos"} nesta página</p>}
      {(["first", "prev", "next"] as const).map((step) => <PageStep key={step} dir={step} className={STEP_DISABLED}
        aria-disabled={blocked[step] || undefined} onClick={() => go(step)} />)}
    </Pager>
  </Panel>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}
