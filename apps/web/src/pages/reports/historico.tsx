import { type ReactNode, useState } from "react";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/card";
import { formatInstant } from "@/lib/coverage";
import { erroRelatorio, type RelState, valueText } from "@/lib/relatorios";
import { ESCRITA_LABEL, fetchHistorico, historicoPath, type Versao } from "@/lib/relatorios-caixa";
import { useKeyed } from "./creditos";

/**
 * SPEC 05L · histórico do documento como seção do drawer. Carrega só quando aberto (`<details>`). Versões da Receita,
 * a mais nova primeiro, no corte do relatório; reentregas idênticas agrupadas em "arquivos"; alterações "de → para"
 * calculadas pelo servidor ("Não informado" ≠ 0,00). Só Receita.
 */

function Alteracoes({ versao, rotulos }: { versao: Versao; rotulos: Record<string, string> }) {
  if (versao.alteracoes.length === 0) return null;
  return <div className="grid gap-1">
    <p className="m-0 text-xs font-medium text-tinta-2">Mudou em relação à versão anterior</p>
    <ul className="m-0 grid list-none gap-0.5 p-0 text-[13px]">
      {versao.alteracoes.map((a) => <li key={a.campo} className="flex flex-wrap justify-between gap-x-3">
        <span>{rotulos[a.campo] ?? a.campo}</span>
        <span className="tabular">{valueText(a.de)} <span aria-hidden>→</span><span className="sr-only">para</span> {valueText(a.para)}</span>
      </li>)}
    </ul>
  </div>;
}

function Lista({ versoes }: { versoes: Versao[] }) {
  return <ol className="m-0 grid list-none gap-3 p-0">
    {versoes.map((v, index) => {
      const rotulos = Object.fromEntries(v.valores.map((x) => [x.campo, x.rotulo]));
      return <li key={`${v.atualizacao}-${v.arquivos[0].loteId}-${index}`} className="grid gap-2 border-t border-regua pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">Atualizada na Receita em <span className="tabular">{formatInstant(v.atualizacao)}</span></span>
          {v.vigente && <Badge tone="success">Vigente</Badge>}
          {v.conflito && <Badge tone="warning">Em conflito</Badge>}
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          Origem {v.origem} · modelo {v.modelo} · conhecida em <span className="tabular">{formatInstant(v.conhecidoEm)}</span>
          {v.arquivos.length > 1 && <> · entregue em <span className="tabular">{v.arquivos.length}</span> arquivos idênticos</>}
        </p>
        <ul className="m-0 grid list-none gap-0.5 p-0 text-xs text-muted-foreground">
          {v.arquivos.map((a) => <li key={a.loteId}>Lote <code className="font-mono" title={a.loteId}>{a.loteId.slice(0, 8)}</code> versão <span className="tabular">{a.versao}</span> · {ESCRITA_LABEL[a.escritaPor]} · <span className="tabular">{formatInstant(a.conhecidoEm)}</span></li>)}
        </ul>
        <Alteracoes versao={v} rotulos={rotulos} />
        <dl className="m-0 grid gap-x-6 gap-y-0.5 text-[13px] sm:grid-cols-2">
          {v.valores.map((x) => <div key={x.campo} className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{x.rotulo}</dt><dd className="m-0 tabular">{valueText(x.valor)}</dd>
          </div>)}
        </dl>
      </li>;
    })}
  </ol>;
}

function Conteudo({ state, doc }: { state: RelState; doc: string }) {
  const recurso = useKeyed(historicoPath(state, doc), (signal) => fetchHistorico(state, doc, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <ErrorState embedded {...erroRelatorio(error, "Não foi possível carregar o histórico")} onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando o histórico na Receita" lines={3} />;
  else if (data.docId !== doc) body = <p className="m-0 text-[13px] text-muted-foreground">Histórico de outro documento descartado.</p>;
  else if (data.versoes.length === 0) body = <p className="m-0 text-[13px] text-muted-foreground">Nenhuma versão da Receita para esta chave (documento só no SAP ou em outro feed).</p>;
  else body = <>
    <p className="m-0 text-[13px] text-muted-foreground">
      <span className="tabular">{data.versoes.length}</span> {data.versoes.length === 1 ? "versão conhecida" : "versões conhecidas"} até {data.contexto.corteConhecimento ? <span className="tabular">{formatInstant(data.contexto.corteConhecimento)}</span> : "o corte"}. Vale a de atualização mais recente; arquivo idêntico entregue de novo aparece uma vez.
    </p>
    <Lista versoes={data.versoes} />
  </>;
  return <div aria-busy={recurso.loading || undefined} className="grid gap-3 pt-2">{body}</div>;
}

export function HistoricoDocumento({ state, doc }: { state: RelState; doc: string }) {
  const [aberto, setAberto] = useState(false);
  return <details className="group" onToggle={(event) => setAberto((event.currentTarget as HTMLDetailsElement).open)}>
    <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-brand">Histórico na Receita</summary>
    {aberto && <Conteudo state={state} doc={doc} />}
  </details>;
}
