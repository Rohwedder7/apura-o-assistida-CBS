import { type ReactNode, useId, useState } from "react";
import { HttpEvento, ResultadoEvento } from "@/components/rfb-evento";
import { EmptyState, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { ambienteReal } from "@/lib/receita";
import {
  auditoriaDe, cronologica, duracaoText, type EventoAuditoria, fetchAuditoria, NOTA_LEGADO, ORIGEM_LABEL, podeAtualizar,
} from "@/lib/receita-auditoria";
import { tipoEventoLabel } from "@/lib/receita-monitoramento";
import { useResource } from "@/lib/use-resource";

/**
 * SPEC 06G · trilha de auditoria de uma consulta, inline no item da lista (sem diálogo nem card: filete `border-regua`).
 * Só lê quando aberta e quando o administrador pede "Atualizar trilha"; o polling de 15 s da lista não relê a trilha
 * (o componente não recebe nada da lista que mude a cada carga). Resposta de outra consulta ou empresa é descartada.
 */
export function AuditTrail({ companyId, jobId }: { companyId: string; jobId: string }) {
  const headingId = useId();
  const [tick, setTick] = useState(0);
  const trail = useResource((signal) => fetchAuditoria(companyId, jobId, signal), [companyId, jobId, tick]);
  const loaded = auditoriaDe(trail.data, jobId, companyId);
  const data = loaded?.data;
  const eventos = data ? cronologica(data.eventos) : [];

  function refresh() {
    if (!podeAtualizar(trail.loading)) return;
    setTick((value) => value + 1);
  }

  return <section aria-labelledby={headingId} className="grid gap-3 border-t border-regua pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={headingId} className="m-0 text-sm font-semibold">Trilha de auditoria</h3>
      <Button variant="outline" size="sm" aria-disabled={trail.loading || undefined} onClick={refresh}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60">
        {trail.loading && data ? "Atualizando…" : "Atualizar trilha"}</Button>
    </div>
    {trail.loading && !data && <LoadingState label="Carregando a trilha de auditoria" lines={3} />}
    {trail.error && (trail.error.status === 403
      ? <RestrictedState />
      : <ErrorState embedded title="Não foi possível carregar a trilha" error={trail.error} onRetry={trail.retry} />)}
    {loaded && data && <>
      <dl className="m-0 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
        <Item term="Tentativas do worker"><span className="tabular">{data.tentativas}</span></Item>
        <Item term="Ambiente">{ambienteReal(data.ambiente).nome}</Item>
        <Item term="Protocolo da consulta">{data.correlationId
          ? <code translate="no" className="font-mono break-all">{data.correlationId}</code> : "—"}</Item>
        <Item term="Lido em"><span role="status" className="tabular">{formatDateTime(loaded.lidoEm)}</span></Item>
      </dl>
      <p className="m-0 text-[13px] text-muted-foreground">{NOTA_LEGADO}</p>
      {data.truncado && <Alert tone="info">A trilha mostra os 200 primeiros eventos desta consulta.</Alert>}
      {eventos.length === 0
        ? <EmptyState embedded title="Nenhum evento registrado">
          Esta consulta ainda não tem eventos da Receita gravados.</EmptyState>
        : <ol className="m-0 grid list-none p-0" aria-label="Eventos desta consulta, do mais antigo para o mais recente">
          {eventos.map((evento, index) => <EventoItem key={evento.id} evento={evento} first={index === 0} />)}
        </ol>}
    </>}
  </section>;
}

function EventoItem({ evento, first }: { evento: EventoAuditoria; first: boolean }) {
  const duracao = duracaoText(evento.duracaoMs);
  return <li className={first ? "grid gap-1 py-2" : "grid gap-1 border-t border-regua py-2"}>
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="tabular text-muted-foreground">{formatDateTime(evento.ocorridoEm)}</span>
      <span className="font-medium">{tipoEventoLabel(evento.tipo)}</span>
      <ResultadoEvento resultado={evento.resultado} />
    </span>
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
      <HttpEvento httpStatus={evento.httpStatus} motivo={evento.motivo} />
      {duracao && <span>Duração <span className="tabular">{duracao}</span></span>}
      <span>Código <code translate="no" className="font-mono break-all text-tinta">{evento.codigo}</code></span>
      <span>Origem {ORIGEM_LABEL[evento.origem]}</span>
      <span>Protocolo <code translate="no" className="font-mono break-all text-tinta">{evento.correlationId}</code></span>
      {evento.associacao === "PROTOCOLO" && <span>Associado pelo protocolo</span>}
    </span>
  </li>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}
