import type { ReactNode } from "react";
import { LoadingState } from "@/components/states";
import { Alert } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInstant } from "@/lib/coverage";
import { AMBIENTE_REL_LABEL, COBERTURA_LABEL, type Escopos, type RelState } from "@/lib/relatorios";
import { apisPath, consultaTexto, type FeedEstado, fetchApis, ingestaoTexto } from "@/lib/relatorios-caixa";
import { mergeScopeOptions } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { Estado, Notas, Par, Secao, useKeyed } from "./creditos";

/**
 * SPEC 05L · visão APIs: estado ATUAL dos quatro feeds da Receita na matriz (consulta, ingestão e histórico separados).
 * Sem consulta = "Sem consulta" (nunca 0); arquivo vazio = "0 registros (arquivo vazio)". Sem tíquete, NI, sha ou URL.
 * Não substitui o monitoramento em Receita Federal.
 */

export const APIS_HEADING = "apis-heading";

function Cobertura({ feed }: { feed: FeedEstado }) {
  if (!feed.cobertura) return <span className="text-muted-foreground">Sem declaração</span>;
  return <span>{COBERTURA_LABEL[feed.cobertura.situacao]}</span>;
}

function Consulta({ feed }: { feed: FeedEstado }) {
  if (!feed.consulta) return <span className="text-muted-foreground">Sem consulta</span>;
  return <span className="grid gap-0.5">
    <span>{consultaTexto(feed)}</span>
    <span className="text-xs text-muted-foreground tabular">{formatInstant(feed.consulta.em)}</span>
    {feed.consulta.errorCode && <code className="font-mono text-[11px] break-all text-muted-foreground">{feed.consulta.errorCode}</code>}
  </span>;
}

function Ingestao({ feed }: { feed: FeedEstado }) {
  if (!feed.ingestao) return <span className="text-muted-foreground">Sem lote gravado</span>;
  return <span className="grid gap-0.5">
    <span>Versão <span className="tabular">{feed.ingestao.versao}</span> · {ingestaoTexto(feed)}</span>
    <span className="text-xs text-muted-foreground">gerado <span className="tabular">{formatInstant(feed.ingestao.geradoEm)}</span>, gravado <span className="tabular">{formatInstant(feed.ingestao.capturadoEm)}</span></span>
  </span>;
}

const pendente = (feed: FeedEstado) => feed.semHistorico === 0 ? "Nenhum" : `${feed.semHistorico} ${feed.semHistorico === 1 ? "lote" : "lotes"}`;
const desvios = (feed: FeedEstado) => feed.desvios === 0 ? "Nenhum" : `${feed.desvios}`;
const CELL = "border-b border-regua px-2 py-2 align-top text-[13px]";

function MatrizPicker({ state, escopos, onGo }: { state: RelState; escopos?: Escopos; onGo(next: RelState): void }) {
  const matrizes = mergeScopeOptions((escopos?.matrizes ?? []).map((item) => item.baseCnpj), [state.raiz]);
  return <div className="rounded-surface border border-regua bg-folha px-gutter py-3">
    <div className="max-w-xs">
      <Field label="Matriz (raiz do CNPJ)">
        {(props) => <Select {...props} name="raiz" value={state.raiz} className="font-mono" onChange={(event) => onGo({ ...state, raiz: event.target.value })}>
          {matrizes.map((value) => <option key={value} value={value}>{value}</option>)}
        </Select>}
      </Field>
    </div>
  </div>;
}

export function ApisSection({ state, escopos, onGo }: { state: RelState; escopos?: Escopos; onGo(next: RelState): void }) {
  const recurso = useKeyed(apisPath(state), (signal) => fetchApis(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar o estado das APIs" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando o estado dos feeds" lines={4} className="border-t border-regua p-gutter" />;
  else body = <>
    <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1 border-t border-regua px-gutter py-2 text-[13px]">
      <div className="flex gap-1"><dt className="text-muted-foreground">Ambiente</dt><dd className="m-0">{AMBIENTE_REL_LABEL[data.contexto.environment]}</dd></div>
      <div className="flex gap-1"><dt className="text-muted-foreground">Matriz</dt><dd className="m-0 font-mono">{data.contexto.baseCnpj}</dd></div>
      <div className="flex gap-1"><dt className="text-muted-foreground">Procedência</dt><dd className="m-0">{data.contexto.procedencia.rotulo}</dd></div>
      <div className="flex gap-1"><dt className="text-muted-foreground">Estado</dt><dd className="m-0">atual, sem corte</dd></div>
    </dl>
    {data.feeds.some((feed) => feed.semHistorico > 0) && <div className="border-t border-regua px-gutter py-2.5">
      <Alert tone="warning">Há lote da Receita sem histórico tipado: a Caixa e o histórico do documento ficam indisponíveis até a recarga em Receita Federal.</Alert>
    </div>}
    <ul aria-label="Feeds da Receita" className="m-0 grid list-none gap-px border-t border-regua bg-regua p-0 md:grid-cols-2 xl:hidden">
      {data.feeds.map((feed) => <li key={feed.feed} className="grid content-start gap-2 bg-folha px-gutter py-3">
        <h3 className="m-0 text-sm font-semibold">{feed.rotulo}</h3>
        <dl className="m-0 grid gap-1.5 text-[13px]">
          <Par rotulo="Cobertura"><Cobertura feed={feed} /></Par>
          <Par rotulo="Última consulta"><Consulta feed={feed} /></Par>
          <Par rotulo="Última ingestão"><Ingestao feed={feed} /></Par>
          <Par rotulo="Lotes gravados">{feed.lotes}</Par>
          <Par rotulo="Histórico pendente">{pendente(feed)}</Par>
          <Par rotulo="Desvios de schema">{desvios(feed)}</Par>
        </dl>
      </li>)}
    </ul>
    <div role="region" aria-labelledby={APIS_HEADING} tabIndex={0} className="hidden overflow-x-auto border-t border-regua xl:block">
      <Table className="text-sm">
        <caption className="sr-only">Estado atual dos quatro feeds da Receita</caption>
        <TableHeader>
          <TableRow className="border-b border-regua bg-folha-2 hover:bg-folha-2">
            <TableHead scope="col" className="pl-gutter">Feed</TableHead>
            <TableHead scope="col">Cobertura</TableHead>
            <TableHead scope="col">Última consulta</TableHead>
            <TableHead scope="col">Última ingestão</TableHead>
            <TableHead scope="col" className="text-right">Lotes</TableHead>
            <TableHead scope="col" className="text-right">Histórico pendente</TableHead>
            <TableHead scope="col" className="pr-gutter text-right">Desvios de schema</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.feeds.map((feed) => <TableRow key={feed.feed} className="hover:bg-mesa">
            <TableHead scope="row" className={cn(CELL, "pl-gutter font-medium text-foreground")}>{feed.rotulo}</TableHead>
            <TableCell className={CELL}><Cobertura feed={feed} /></TableCell>
            <TableCell className={CELL}><Consulta feed={feed} /></TableCell>
            <TableCell className={CELL}><Ingestao feed={feed} /></TableCell>
            <TableCell className={cn(CELL, "text-right tabular")}>{feed.lotes}</TableCell>
            <TableCell className={cn(CELL, "text-right")}>{pendente(feed)}</TableCell>
            <TableCell className={cn(CELL, "pr-gutter text-right")}>{desvios(feed)}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table>
    </div>
    <Notas itens={[
      "Última consulta = a solicitação mais recente à Receita (ou ao simulador) para o feed; última ingestão = o lote gravado mais recente. São etapas distintas: uma consulta com erro não apaga o lote anterior.",
      "Histórico pendente = lotes gravados sem o histórico tipado; desvios de schema = arquivos recusados por formato. Nenhum tíquete, NI ou hash é exibido.",
      "Para acompanhar eventos e cotas, use o monitoramento em Receita Federal.",
    ]} />
  </>;
  return <>
    <MatrizPicker state={state} escopos={escopos} onGo={onGo} />
    <Secao id={APIS_HEADING} busy={recurso.loading} title="APIs da Receita"
      description="Cobertura, última consulta, última ingestão e pendências de cada um dos quatro feeds desta matriz.">
      {body}
    </Secao>
  </>;
}
