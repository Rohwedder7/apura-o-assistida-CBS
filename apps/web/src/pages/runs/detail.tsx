import type { ReactNode, Ref } from "react";
import { CircleHelp, X } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { ErrorState, LoadingState, NotFoundState, PendingList, RestrictedState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/card";
import type { ApiError } from "@/lib/api";
import { type CampoOrigem, classifyDetailError, type DetailView, ORIGEM_NAO_ENCONTRADA } from "@/lib/conciliacoes";
import { formatPa } from "@/lib/demo";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Tratativa } from "./tratativa";

export const DETAIL_HEADING = "detalhe-resultado-heading";

export type DetailStatus =
  | { kind: "loading" }
  | { kind: "loaded"; view: DetailView }
  | { kind: "otherRun" }
  | { kind: "otherPa"; pa: string }
  | { kind: "failed"; error: ApiError };

/** Cada par é uma linha de largura total, separada por filete (mesmo padrão do detalhe de Conciliações). */
function Line({ term, children, strong }: { term: string; children: ReactNode; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-4 py-2">
    <dt className="text-muted-foreground">{term}</dt>
    <dd className={cn("m-0 text-right tabular", strong ? "font-semibold" : "font-medium")}>{children}</dd>
  </div>;
}

/** Origem gravada de uma linha: campos empilhados no celular, lado a lado a partir de 640 px. */
function Origem({ campos }: { campos: CampoOrigem[] | null }) {
  if (campos === null) return <p className="m-0 mt-1 text-[13px] text-muted-foreground">{ORIGEM_NAO_ENCONTRADA}</p>;
  return <dl className="m-0 mt-1.5 grid gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-3">
    {campos.map(({ rotulo, texto, identificador }) => <Ident key={rotulo} term={rotulo}>
      {identificador ? <code className="font-mono">{texto}</code> : texto}
    </Ident>)}
  </dl>;
}

/** `origem` só existe no run de dados gravados; no sintético a linha tem apenas o item e o valor. */
function Parts({ title, parts }: { title: string; parts: { itemId: string; valor: string; origem?: CampoOrigem[] | null }[] }) {
  return <section className="grid gap-1">
    <h3 className="m-0 text-[13px] font-semibold">{title} · <span className="tabular">{parts.length}</span></h3>
    {parts.length === 0
      ? <p className="m-0 text-[13px] text-muted-foreground">Nenhum item deste lado.</p>
      : <ul className="m-0 list-none divide-y divide-regua border-y border-regua p-0 text-sm">
          {parts.map((part, index) => <li key={`${part.itemId}-${index}`} className="py-1.5">
            <div className="flex items-baseline justify-between gap-4">
              <code className="min-w-0 font-mono text-[13px] [overflow-wrap:anywhere]">{part.itemId}</code>
              <span className="shrink-0 tabular">{formatMoney(part.valor)}</span>
            </div>
            {part.origem !== undefined && <Origem campos={part.origem} />}
          </li>)}
        </ul>}
  </section>;
}

function Status({ view }: { view: DetailView }) {
  if (view.status.situacao) return <StatusBadge status={view.status.situacao} />;
  return <Badge tone="neutral"><CircleHelp size={13} aria-hidden strokeWidth={2.2} />{view.status.label}</Badge>;
}

function Content({ view, raiz }: { view: DetailView; raiz: string }) {
  const { identidade } = view;
  return <div className="grid gap-3 px-gutter py-3">
    <div className="flex flex-wrap items-center gap-2"><Status view={view} /><DemoBadge /></div>
    <p className="m-0 text-[13px]">
      <span className="text-muted-foreground">Chave do documento</span>
      <code className="mt-0.5 block font-mono break-all">{view.chave}</code>
    </p>
    <dl className="m-0 divide-y divide-regua border-y border-regua text-sm">
      <Line term="Receita">{formatMoney(view.rfb)}</Line>
      <Line term="SAP">{formatMoney(view.sap)}</Line>
      <Line term="SAP − Receita" strong>{formatSignedMoney(view.delta)}</Line>
      <Line term="Efeito na ponte">{formatSignedMoney(view.efeitoPonte)}</Line>
      {view.motivo && <Line term="Motivo">{view.motivo}</Line>}
      {view.ladoObservado && <Line term="Lado observado">{view.ladoObservado}</Line>}
      <Line term="Aprovação fiscal">Não aprovada</Line>
    </dl>
    <Tratativa key={`${raiz}:${view.id}`} resultadoId={view.id} runId={view.runId} raiz={raiz} />
    <Parts title="Itens da Receita" parts={view.linhasRfb} />
    <Parts title="Itens do SAP" parts={view.linhasSap} />
    <p className="m-0 max-w-[70ch] text-[13px]"><span className="font-semibold">Rastreabilidade.</span> {view.rastreabilidade}</p>
    <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
      <Ident term="Grupo">{view.ordinal}</Ident>
      <Ident term="Período de apuração">{identidade.pa}</Ident>
      <Ident term="Natureza">{identidade.natureza}</Ident>
      <Ident term="Modelo">{identidade.modelo}</Ident>
      <Ident term="Origem">{identidade.origem}</Ident>
      <Ident term="Métrica">{identidade.metrica}</Ident>
    </dl>
    {view.pendencias.length > 0 && <PendingList ids={view.pendencias} variant="rule" />}
  </div>;
}

function Ident({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid min-w-0 gap-0.5"><dt className="text-muted-foreground">{term}</dt><dd className="m-0 tabular [overflow-wrap:anywhere]">{children}</dd></div>;
}

export function RunDetail({ status, raiz, headingRef, onClose, onRetry }: {
  status: DetailStatus; raiz: string; headingRef: Ref<HTMLHeadingElement>; onClose(): void; onRetry(): void;
}) {
  const close = <Button variant="outline" size="sm" onClick={onClose}>Fechar detalhe</Button>;
  let body: ReactNode;
  if (status.kind === "loading") body = <div className="p-gutter"><LoadingState label="Carregando o detalhe do resultado" lines={5} /></div>;
  else if (status.kind === "loaded") body = <Content view={status.view} raiz={raiz} />;
  else if (status.kind === "otherRun") {
    body = <NotFoundState embedded title="Resultado de outra execução" action={close}>
      Este resultado não pertence à execução selecionada. Feche o detalhe e escolha uma linha da lista.
    </NotFoundState>;
  } else if (status.kind === "otherPa") {
    body = <NotFoundState embedded title="Resultado de outro PA" action={close}>
      Este resultado é do PA <span className="tabular">{formatPa(status.pa)}</span>, não do PA selecionado. Nenhum valor é
      exibido fora do escopo. Feche o detalhe ou troque o PA.
    </NotFoundState>;
  } else {
    const failure = classifyDetailError(status.error);
    body = failure.kind === "notFound"
      ? <NotFoundState embedded title="Resultado não encontrado" action={close}>
          Não há resultado com este identificador no ambiente Demonstração e na raiz <span className="font-mono">{raiz}</span>.
        </NotFoundState>
      : failure.kind === "restricted"
        ? <div className="p-gutter"><RestrictedState title="Detalhe não permitido para o seu perfil" /></div>
        : <ErrorState embedded title="Não foi possível carregar o detalhe" error={failure.error} onRetry={onRetry} />;
  }
  return <aside aria-labelledby={DETAIL_HEADING} aria-busy={status.kind === "loading" || undefined}
    className="min-w-0 rounded-surface border border-regua bg-folha">
    <header className="flex items-start justify-between gap-3 border-b border-regua px-gutter py-3">
      <h2 id={DETAIL_HEADING} ref={headingRef} tabIndex={-1} className="m-0 text-base font-semibold outline-none">Detalhe do resultado</h2>
      <Button variant="ghost" size="sm" onClick={onClose}><X size={16} aria-hidden />Fechar<span className="sr-only"> detalhe</span></Button>
    </header>
    {body}
  </aside>;
}
