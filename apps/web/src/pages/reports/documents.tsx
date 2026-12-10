import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { StatusBadge, StatusRule, STATUS_STYLE } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { PageGap, PageList, PageNumber, Pager, PageStep } from "@/components/ui/pagination";
import { SELECTED_ITEM, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { abbreviateKey, splitKey } from "@/lib/demo";
import { formatCnpj } from "@/lib/format";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { pageItems } from "@/lib/pagination";
import { parceiroMotivoLabel, parceiroOrigemTexto,
  classificacaoOficial, compositionCloses, describeRelFilters, type DocItem, type Documentos, hasFilters, type RelState,
  type Resumo, situacaoLabel, valueText,
} from "@/lib/relatorios";
import type { Situacao } from "@/lib/url-state";
import { cn } from "@/lib/utils";

export const DOCS_HEADING = "documentos-heading";

const isSituacao = (status: string): status is Situacao => Object.hasOwn(STATUS_STYLE, status);

export function SituacaoBadge({ status }: { status: string }) {
  if (isSituacao(status)) return <StatusBadge status={status} />;
  return <Badge tone="neutral"><CircleHelp size={13} aria-hidden strokeWidth={2.2} />{situacaoLabel(status)}</Badge>;
}

function Rule({ status }: { status: string }) {
  return isSituacao(status) ? <StatusRule status={status} /> : <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-signal-neutral" />;
}

/** Valor em uma linha; "omitido na fonte" em linha própria (não quebra o número no meio). */
function Money({ value, omitido = false, ambiguo = false }: { value: string | null; omitido?: boolean; ambiguo?: boolean }) {
  if (value === null) return <span className="text-muted-foreground">{valueText(null, { ambiguo })}</span>;
  return <span className="inline-grid justify-items-end"><span className="whitespace-nowrap">{formatMoney(value)}</span>
    {omitido && <span className="text-xs whitespace-nowrap text-muted-foreground">omitido na fonte</span>}</span>;
}

function stage(item: DocItem, metric: string): ReactNode {
  const value = item.estagios[metric];
  return value ? <Money value={value.valor} omitido={value.origemValor === "OMITIDO_ZERO"} /> : <span className="text-muted-foreground">Não informado</span>;
}

const NA = <span className="text-muted-foreground">—<span className="sr-only">Não se aplica a esta operação</span></span>;

type Column = { id: string; header: string; numeric?: boolean; cell(item: DocItem): ReactNode };

function apuracaoValue(item: DocItem, side: "receita" | "sap"): ReactNode {
  return <Money value={item.apuracao[side]} ambiguo={item.apuracao.status === "ambiguo"} />;
}

const VIEW_COLUMNS: Record<RelState["visao"], Column[]> = {
  creditos: [
    { id: "apurado", header: "Apurado", numeric: true, cell: (item) => stage(item, "CREDITO_APURADO") },
    { id: "apropriado", header: "Apropriado pela Receita", numeric: true, cell: (item) => stage(item, "CREDITO_APROPRIADO") },
    { id: "aapropriar", header: "A apropriar (pendente)", numeric: true, cell: (item) => stage(item, "CREDITO_A_APROPRIAR") },
    { id: "classificacao", header: "Classificação oficial", cell: (item) => Object.keys(item.estagios).length ? classificacaoOficial(item.estagios) : "Sem registro da Receita" },
  ],
  debitos: [
    { id: "apurado", header: "Apurado", numeric: true, cell: (item) => stage(item, "DEBITO_APURADO") },
    { id: "extinto", header: "Extinto", numeric: true, cell: (item) => stage(item, "DEBITO_EXTINTO") },
    { id: "suspenso", header: "Suspenso", numeric: true, cell: (item) => stage(item, "DEBITO_SUSPENSO") },
    { id: "saldo", header: "Saldo devedor", numeric: true, cell: (item) => stage(item, "DEBITO_SALDO") },
  ],
  saldo: [
    { id: "devedor", header: "Saldo devedor", numeric: true, cell: (item) => item.operacao === "saida" ? stage(item, "DEBITO_SALDO") : NA },
    { id: "credor", header: "Saldo credor", numeric: true, cell: (item) => item.operacao === "entrada" ? stage(item, "CREDITO_SALDO") : NA },
  ],
  conciliacao: [
    { id: "receita", header: "Receita (apurado)", numeric: true, cell: (item) => apuracaoValue(item, "receita") },
    { id: "sap", header: "SAP", numeric: true, cell: (item) => apuracaoValue(item, "sap") },
    { id: "delta", header: "SAP − Receita", numeric: true, cell: (item) => item.apuracao.delta === null
      ? <span className="text-muted-foreground">Não calculado</span>
      : <span className="whitespace-nowrap">{formatSignedMoney(item.apuracao.delta)}</span> },
    { id: "apropriacao", header: "Apropriação", cell: (item) => item.apropriacao === null ? NA : <span className="grid justify-items-start gap-0.5">
      <SituacaoBadge status={item.apropriacao.status} />
      {item.apropriacao.delta !== null && <span className="tabular text-[13px]">{formatSignedMoney(item.apropriacao.delta)}</span>}
    </span> },
  ],
};

function Nota({ item }: { item: DocItem }) {
  if (!item.numero) return <span className="text-muted-foreground">Não informado</span>;
  return <span className="tabular">{item.numero.valor}{item.numero.origem === "DERIVADO_DA_CHAVE" && <span className="block text-xs text-muted-foreground">derivado da chave</span>}</span>;
}

function ParceiroCell({ item }: { item: DocItem }) {
  if (!item.parceiro) return <span className="text-muted-foreground">Não informado
    {item.parceiroMotivo && <span className="block text-xs">{parceiroMotivoLabel(item.parceiroMotivo)}</span>}</span>;
  return <span><code data-ident className="font-mono text-[13px] whitespace-nowrap">{formatCnpj(item.parceiro.cnpj)}</code>
    <span className="block text-xs text-muted-foreground">{item.parceiro.papel === "FORNECEDOR" ? "Fornecedor" : "Cliente"}, {parceiroOrigemTexto(item.parceiro.origem)}</span></span>;
}

function DetailButton({ item, selected, onOpen }: { item: DocItem; selected: boolean; onOpen(id: string): void }) {
  return <Button variant={selected ? "default" : "outline"} size="sm" data-detail-trigger={item.docId} aria-pressed={selected} onClick={() => onOpen(item.docId)}>
    Detalhes<span className="sr-only"> da nota {item.numero?.valor ?? "sem número"}</span>
  </Button>;
}

function DocsTable({ lista, state, columns, onOpen }: { lista: Documentos; state: RelState; columns: Column[]; onOpen(id: string): void }) {
  return <div className="hidden overflow-x-auto min-[1440px]:block" tabIndex={0} role="region" aria-label="Documentos do recorte">
    <Table>
      <caption className="sr-only">Documentos do recorte, página {lista.pagina} de {lista.totalPaginas}</caption>
      <TableHeader><TableRow className="hover:bg-transparent">
        <TableHead scope="col" className="pl-gutter">Situação</TableHead>
        <TableHead scope="col">Nota</TableHead>
        <TableHead scope="col">Chave</TableHead>
        <TableHead scope="col">Parceiro</TableHead>
        <TableHead scope="col">Operação</TableHead>
        {columns.map((column) => <TableHead key={column.id} scope="col" className={cn("h-auto px-2 py-2 whitespace-normal", column.numeric && "text-right")}>{column.header}</TableHead>)}
        <TableHead scope="col" className="pr-gutter text-right"><span className="sr-only">Ações</span></TableHead>
      </TableRow></TableHeader>
      <TableBody>{lista.itens.map((item) => {
        const selected = state.doc === item.docId;
        return <TableRow key={item.docId} data-state={selected ? "selected" : undefined} aria-current={selected ? "true" : undefined}>
          <TableCell className="relative pl-gutter pr-2"><Rule status={item.apuracao.status} /><SituacaoBadge status={item.apuracao.status} /></TableCell>
          <TableCell className="max-w-[6rem] px-2 whitespace-normal"><Nota item={item} /></TableCell>
          <TableCell className="px-2"><code data-ident title={item.chave} className="font-mono text-[13px]"><span aria-hidden>{abbreviateKey(item.chave)}</span><span className="sr-only">{item.chave}</span></code></TableCell>
          <TableCell className="max-w-[11rem] px-2 whitespace-normal"><ParceiroCell item={item} /></TableCell>
          <TableCell className="px-2">{item.operacao === "entrada" ? "Entrada" : "Saída"}</TableCell>
          {columns.map((column) => <TableCell key={column.id} className={cn("px-2 whitespace-normal", column.numeric && "text-right tabular")}>{column.cell(item)}</TableCell>)}
          <TableCell className="pr-gutter text-right"><DetailButton item={item} selected={selected} onOpen={onOpen} /></TableCell>
        </TableRow>;
      })}</TableBody>
    </Table>
  </div>;
}

function DocsCards({ lista, state, columns, onOpen }: { lista: Documentos; state: RelState; columns: Column[]; onOpen(id: string): void }) {
  return <ul className="m-0 list-none divide-y divide-regua p-0 min-[1440px]:hidden" aria-label="Documentos do recorte">
    {lista.itens.map((item) => {
      const selected = state.doc === item.docId;
      return <li key={item.docId} aria-current={selected ? "true" : undefined} className={cn("relative grid gap-2 px-gutter py-3", selected && SELECTED_ITEM)}>
        <Rule status={item.apuracao.status} />
        <div className="flex flex-wrap items-center gap-2"><SituacaoBadge status={item.apuracao.status} />
          <span className="text-sm">Nota <Nota item={item} /></span>
          <span className="text-[13px] text-muted-foreground">{item.operacao === "entrada" ? "Entrada" : "Saída"}</span></div>
        <p data-ident className="m-0 font-mono text-xs [overflow-wrap:anywhere]">{splitKey(item.chave).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>)}</p>
        <div className="text-[13px]"><span className="text-muted-foreground">Parceiro </span><ParceiroCell item={item} /></div>
        <dl className="m-0 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-2">
          {columns.map((column) => <div key={column.id} className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{column.header}</dt><dd className={cn("m-0 text-right", column.numeric && "tabular")}>{column.cell(item)}</dd>
          </div>)}
        </dl>
        <div><DetailButton item={item} selected={selected} onOpen={onOpen} /></div>
      </li>;
    })}
  </ul>;
}

export function DocumentsPanel({ state, resumo, lista, error, loading, onRetry, onOpen, onPage, onShowAll, onClear }: {
  state: RelState; resumo?: Resumo; lista?: Documentos; error?: ApiError; loading: boolean; onRetry(): void; onOpen(id: string): void;
  onPage(pagina: number): void; onShowAll(): void; onClear(): void;
}) {
  const indicador = state.indicador ? resumo?.indicadores.find((item) => item.id === state.indicador) : undefined;
  const columns: Column[] = [...VIEW_COLUMNS[state.visao], ...(state.indicador
    ? [{ id: "contribuicao", header: "Valor no indicador", numeric: true, cell: (item: DocItem) => item.contribuicao === null
      ? <span className="text-muted-foreground">{valueText(null)}</span>
      : <span className="font-semibold whitespace-nowrap">{formatMoney(item.contribuicao)}</span> }]
    : [])];
  const title = indicador ? `Composição: ${indicador.rotulo}` : "Documentos";

  let body: ReactNode;
  if (error) body = <ErrorState embedded title="Não foi possível carregar os documentos" error={error} onRetry={onRetry} />;
  else if (!lista) body = <LoadingState label="Carregando documentos" lines={5} className="p-gutter" />;
  else if (lista.total === 0) {
    body = hasFilters(state)
      ? <EmptyState embedded title="Nenhum documento com estes filtros" action={<Button variant="outline" size="sm" onClick={onClear}>Limpar filtros</Button>}>
          Filtros aplicados: {describeRelFilters(state).join(", ")}.{state.indicador ? " O indicador selecionado não tem documento com valor neste recorte." : ""}
        </EmptyState>
      : state.indicador
        ? <EmptyState embedded title="Nenhum documento compõe este indicador" action={<Button variant="outline" size="sm" onClick={onShowAll}>Mostrar todos os documentos</Button>}>
            Nenhum documento do recorte tem valor para este indicador. O valor do indicador aparece como “Não informado”, não como zero.
          </EmptyState>
        : <EmptyState embedded title="Sem documentos neste escopo">O cenário não tem documentos para esta visão, matriz e PA.</EmptyState>;
  } else {
    const closes = !indicador || compositionCloses(indicador.valor, lista.valorComposicao);
    body = <div aria-busy={loading || undefined}>
      {!closes && <Alert tone="error" className="m-gutter">A soma da composição não fecha com o valor do indicador. Não use estes números; informe o suporte.</Alert>}
      <DocsTable lista={lista} state={state} columns={columns} onOpen={onOpen} />
      <DocsCards lista={lista} state={state} columns={columns} onOpen={onOpen} />
      {indicador && <dl className="m-0 flex flex-wrap items-baseline justify-between gap-2 border-t border-regua bg-folha-2 px-gutter py-2.5 text-sm">
        <dt className="font-medium">Soma da composição (todas as páginas)</dt>
        <dd className="m-0 tabular font-semibold">{valueText(lista.valorComposicao)} · <span className="font-normal">{lista.total} {lista.total === 1 ? "documento" : "documentos"}</span></dd>
      </dl>}
      <Pager label="Paginação dos documentos">
        <p className="m-0 mr-auto tabular" role="status">Página {lista.pagina} de {lista.totalPaginas} · {lista.total} {lista.total === 1 ? "documento" : "documentos"}</p>
        <PageStep dir="prev" disabled={loading || lista.pagina <= 1} onClick={() => onPage(lista.pagina - 1)} />
        <PageList>{pageItems(lista.pagina, lista.totalPaginas).map((entry, index) => entry === "gap"
          ? <PageGap key={`gap-${index}`} />
          : <PageNumber key={entry} page={entry} current={entry === lista.pagina} disabled={loading} onClick={() => entry !== lista.pagina && onPage(entry)} />)}</PageList>
        <PageStep dir="next" disabled={loading || lista.pagina >= lista.totalPaginas} onClick={() => onPage(lista.pagina + 1)} />
      </Pager>
    </div>;
  }

  return <Panel title={title} headingId={DOCS_HEADING} bodyClassName="p-0"
    description={indicador
      ? <>Documentos que compõem o valor do indicador, com os filtros aplicados. Valor do indicador: <span className="tabular font-medium text-foreground">{valueText(indicador.valor)}</span>.</>
      : "Todos os documentos do recorte. Selecione um indicador acima para ver só a sua composição."}
    actions={state.indicador ? <Button variant="ghost" size="sm" onClick={onShowAll}>Mostrar todos</Button> : undefined}>
    {body}
  </Panel>;
}
