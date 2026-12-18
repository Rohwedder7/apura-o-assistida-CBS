import type { MouseEvent, ReactNode } from "react";
import { Columns3 } from "lucide-react";
import { EmptyState, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { PageGap, PageList, PageNumber, Pager, PageStep } from "@/components/ui/pagination";
import { SELECTED_ITEM } from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { splitKey } from "@/lib/demo";
import { pageItems } from "@/lib/pagination";
import {
  COLUMN_LABEL, compositionCloses, erroRelatorio, describeRelFilters, type Documentos, hasFilters, isPageBeyondTotal, PAGE_SIZES, type RelState,
  type Resumo, semAtributoTexto, sortFields, valueText,
} from "@/lib/relatorios";
import { cn } from "@/lib/utils";
import { type ColumnSpec, Nota, ParceiroCell } from "./columns";
import { DataTable } from "./data-table";
import { SituacaoBadge, SituacaoRule } from "./situacao";

export const DOCS_HEADING = "documentos-heading";

function DetailButton({ id, nota, selected, onOpen }: { id: string; nota?: string; selected: boolean; onOpen(id: string, event: MouseEvent<HTMLButtonElement>): void }) {
  return <Button variant={selected ? "default" : "outline"} size="sm" data-detail-trigger={id} aria-pressed={selected} onClick={(event) => onOpen(id, event)}>
    Detalhes<span className="sr-only"> da nota {nota ?? "sem número"}</span>
  </Button>;
}

/** Cartões (<1280 px): mesmas colunas visíveis da tabela, em pares rótulo/valor; Situação e Documento no topo. */
function DocsCards({ lista, state, columns, onOpen }: { lista: Documentos; state: RelState; columns: ColumnSpec[]; onOpen(id: string, event: MouseEvent<HTMLButtonElement>): void }) {
  const values = columns.slice(2).filter((column) => column.id !== "parceiro");
  return <ul className="m-0 list-none divide-y divide-regua border-t border-regua p-0" aria-label="Documentos do recorte">
    {lista.itens.map((item) => {
      const selected = state.doc === item.docId;
      return <li key={item.docId} aria-current={selected ? "true" : undefined} className={cn("relative grid gap-2 px-gutter py-3", selected && SELECTED_ITEM)}>
        <SituacaoRule status={item.apuracao.status} />
        <div className="flex flex-wrap items-center gap-2"><SituacaoBadge status={item.apuracao.status} />
          <span className="text-sm font-medium"><Nota item={item} /></span>
          <span className="text-[13px] text-muted-foreground">{item.operacao === "entrada" ? "Entrada" : "Saída"}</span></div>
        <p data-ident className="m-0 font-mono text-xs [overflow-wrap:anywhere]"><span className="sr-only">Chave </span>{splitKey(item.chave).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>)}</p>
        <div className="text-[13px]"><span className="text-muted-foreground">Parceiro </span><ParceiroCell item={item} /></div>
        {values.length > 0 && <dl className="m-0 grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-2">
          {values.map((column) => <div key={column.id} className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{column.header}</dt><dd className={cn("m-0 text-right", column.numeric && "tabular")}>{column.cell(item)}</dd>
          </div>)}
        </dl>}
        <div><DetailButton id={item.docId} nota={item.numero?.valor} selected={selected} onOpen={onOpen} /></div>
      </li>;
    })}
  </ul>;
}

/** Ordenação abaixo de 1280 px: campo e direção em dois Selects (aplicam ao mudar: não trocam de contexto, só a ordem). */
function SortSelects({ state, onSort, onClearSort }: { state: RelState; onSort(campo: string, direcao: "asc" | "desc"): void; onClearSort(): void }) {
  const fields = sortFields(state.visao, state.indicador);
  return <div className="flex flex-wrap items-end gap-2 border-t border-regua px-gutter py-2.5 xl:hidden">
    <label className="grid gap-1 text-[13px] font-medium">Ordenar por
      <Select value={state.ordenar ?? ""} className="w-auto min-w-44" onChange={(event) => event.target.value ? onSort(event.target.value, state.direcao ?? "asc") : onClearSort()}>
        <option value="">Ordem padrão</option>
        {fields.map((field) => <option key={field} value={field}>{COLUMN_LABEL[field]}</option>)}
      </Select>
    </label>
    <label className="grid gap-1 text-[13px] font-medium">Direção
      <Select value={state.direcao ?? "asc"} disabled={!state.ordenar} className="w-auto min-w-36" onChange={(event) => state.ordenar && onSort(state.ordenar, event.target.value === "desc" ? "desc" : "asc")}>
        <option value="asc">Crescente</option><option value="desc">Decrescente</option>
      </Select>
    </label>
  </div>;
}

/** Totais em <dl> abaixo de 1280 px (rodapé da tabela na largura maior): por operação, nunca somando entrada com saída. */
function TotalsList({ lista, columns }: { lista: Documentos; columns: ColumnSpec[] }) {
  const totais = lista.totais.filter((total) => total.colunas.length > 0);
  if (!totais.length) return null;
  return <div className="grid gap-3 border-t border-regua bg-folha-2 px-gutter py-3 sm:grid-cols-2 xl:hidden">
    {totais.map((total) => <section key={total.operacao} aria-label={`Total ${total.operacao === "entrada" ? "entradas" : "saídas"}`}>
      <h3 className="m-0 mb-1 text-[13px] font-semibold">Total {total.operacao === "entrada" ? "entradas" : "saídas"} <span className="font-normal text-muted-foreground">(todas as páginas)</span></h3>
      <dl className="m-0 grid gap-1 text-[13px]">
        {total.colunas.map((coluna) => <div key={coluna.id} className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">{columns.find((c) => c.id === coluna.id)?.header ?? COLUMN_LABEL[coluna.id]}</dt>
          <dd className="m-0 text-right tabular font-semibold">{valueText(coluna.valor)}{coluna.parcial && <span className="block text-xs font-normal text-muted-foreground">cobertura pendente</span>}</dd>
        </div>)}
      </dl>
    </section>)}
  </div>;
}

export function DocumentsSection({ state, resumo, lista, error, loading, columns, onRetry, onOpen, onPage, onPageSize, onSort, onClearSort,
  onShowAll, onClear, onColumns }: {
  state: RelState; resumo?: Resumo; lista?: Documentos; error?: ApiError; loading: boolean; columns: ColumnSpec[];
  onRetry(): void; onOpen(id: string, event: MouseEvent<HTMLButtonElement>): void; onPage(pagina: number): void; onPageSize(tamanho: number): void;
  onSort(campo: string, direcao?: "asc" | "desc"): void; onClearSort(): void; onShowAll(): void; onClear(): void; onColumns(): void;
}) {
  const indicador = state.indicador ? resumo?.indicadores.find((item) => item.id === state.indicador) : undefined;
  const title = indicador ? `Composição: ${indicador.rotulo}` : "Documentos";

  let body: ReactNode;
  if (error?.status === 403) body = <div className="p-gutter"><RestrictedState title="Ambiente restrito">Seu perfil não pode ler este ambiente. O servidor também recusa a leitura.</RestrictedState></div>;
  else if (error) body = <ErrorState embedded {...erroRelatorio(error, "Não foi possível carregar os documentos")} onRetry={onRetry} />;
  else if (!lista) body = <LoadingState label="Carregando documentos" lines={6} className="border-t border-regua p-gutter" />;
  else if (isPageBeyondTotal(lista)) {
    body = <EmptyState embedded title="Esta página não existe mais" action={<Button variant="outline" size="sm" onClick={() => onPage(lista.totalPaginas)}>Ir para a última página ({lista.totalPaginas})</Button>}>
      O recorte tem <span className="tabular">{lista.total}</span> documentos em <span className="tabular">{lista.totalPaginas}</span> páginas.
    </EmptyState>;
  } else if (lista.total === 0) {
    body = hasFilters(state)
      ? <EmptyState embedded title="Nenhum documento com estes filtros" action={<Button variant="outline" size="sm" onClick={onClear}>Limpar filtros</Button>}>
          Filtros aplicados: {describeRelFilters(state).join(", ")}.{state.indicador ? " O indicador selecionado não tem documento com valor neste recorte." : ""}
        </EmptyState>
      : state.indicador
        ? <EmptyState embedded title="Nenhum documento compõe este indicador" action={<Button variant="outline" size="sm" onClick={onShowAll}>Mostrar todos os documentos</Button>}>
            Nenhum documento do recorte tem valor para este indicador. O valor aparece como “Não informado”, não como zero.
          </EmptyState>
        : <EmptyState embedded title="Sem documentos neste escopo">Não há documentos para esta visão, matriz e PA.</EmptyState>;
  } else {
    const closes = !indicador || compositionCloses(indicador.valor, lista.valorComposicao);
    const multiplos = lista.totais.reduce((sum, total) => sum + total.multiplosRegistros, 0);
    const sem = semAtributoTexto(lista.semAtributo);
    body = <div aria-busy={loading || undefined}>
      {!closes && <Alert tone="error" className="m-gutter">A soma da composição não fecha com o valor do indicador. Não use estes números; informe o suporte.</Alert>}
      <SortSelects state={state} onSort={onSort} onClearSort={onClearSort} />
      <div className="hidden xl:block"><DataTable lista={lista} state={state} columns={columns} labelledBy={DOCS_HEADING} onSort={(campo) => onSort(campo)} onOpen={onOpen} /></div>
      <div className="xl:hidden"><DocsCards lista={lista} state={state} columns={columns} onOpen={onOpen} /></div>
      <TotalsList lista={lista} columns={columns} />
      {(multiplos > 0 || sem.length > 0) && <div className="grid gap-1 border-t border-regua px-gutter py-2 text-[13px] text-muted-foreground">
        {multiplos > 0 && <p className="m-0"><span className="tabular">{multiplos}</span> {multiplos === 1 ? "documento tem" : "documentos têm"} mais de um registro da Receita: a célula mostra “não somado” e o total inclui a soma com ressalva (regra não aprovada pelo Fiscal).</p>}
        {sem.length > 0 && <p className="m-0" role="status">Fora do recorte por atributo desconhecido: {sem.join(", ")}.</p>}
      </div>}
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

  return <section aria-labelledby={DOCS_HEADING} className="min-w-0 rounded-surface border border-regua bg-folha">
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-gutter py-2.5">
      <div className="min-w-0">
        <h2 id={DOCS_HEADING} tabIndex={-1} className="m-0 text-base font-semibold tracking-[-0.01em] outline-none">
          {title} {lista && <span className="text-sm font-normal text-muted-foreground">· <span className="tabular">{lista.total}</span> {lista.total === 1 ? "documento" : "documentos"}</span>}
        </h2>
        {indicador && <p className="m-0 text-[13px] text-muted-foreground">Valor do indicador: <span className="tabular font-medium text-foreground">{valueText(indicador.valor)}</span>; o rodapé soma todas as páginas.</p>}
        {state.secao && ["disponiveis", "pendentes", "restricoes"].includes(state.secao) && <p className="m-0 text-[13px] text-muted-foreground">Só documentos com valor positivo neste indicador; o rodapé é a soma deles.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {state.indicador && <Button variant="ghost" size="sm" onClick={onShowAll}>Mostrar todos</Button>}
        <Button variant="outline" size="sm" onClick={onColumns}><Columns3 size={14} aria-hidden />Colunas</Button>
        <label className="flex items-center gap-2 text-[13px] text-muted-foreground">Por página
          <Select value={String(state.tamanho)} className="h-8 w-24" onChange={(event) => onPageSize(Number(event.target.value))}>
            {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
          </Select>
        </label>
      </div>
    </header>
    {body}
  </section>;
}
