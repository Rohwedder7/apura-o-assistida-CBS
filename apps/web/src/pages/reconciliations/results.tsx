import { type ColumnDef, flexRender, getCoreRowModel, getPaginationRowModel, useReactTable } from "@tanstack/react-table";
import { StatusDot } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { PageGap, PageList, PageNumber, Pager, PageStep } from "@/components/ui/pagination";
import { SELECTED_ITEM, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { abbreviateKey, splitKey, type ViewRow } from "@/lib/demo";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { pageItems } from "@/lib/pagination";
import { cn } from "@/lib/utils";

export const PAGE_SIZE = 10;
const numeric = new Set(["receita", "sap", "delta"]);

/** "Detalhes": ação primária compacta por linha (05G); o estado aberto fica em aria-pressed e na linha selecionada. */
function DetailButton({ row, selected, onOpen }: { row: ViewRow; selected: boolean; onOpen(chave: string): void }) {
  return <Button size="sm" className="h-9 rounded-chip px-3.5" data-detail-trigger={row.chave} aria-pressed={selected}
    onClick={() => onOpen(row.chave)}>
    Detalhes<span className="sr-only"> do documento {row.chave}</span>
  </Button>;
}

/** Chave em chip cinza (template): início e fim com reticências; a chave completa fica no title, no sr-only e no detalhe. */
function KeyChip({ chave }: { chave: string }) {
  return <code data-ident title={chave} className="inline-block rounded-chip bg-folha-2 px-2 py-1 font-mono text-[13px] whitespace-nowrap tabular">
    <span aria-hidden>{abbreviateKey(chave)}</span><span className="sr-only">{chave}</span>
  </code>;
}

// Colunas estáveis (fora do componente): recriá-las a cada render faz flexRender remontar as células, e o botão
// Detalhes focado pelo Voltar do navegador seria trocado por outro nó. O botão sai direto do corpo da tabela.
const columns: ColumnDef<ViewRow>[] = [
  { id: "numero", header: "Nº", cell: ({ row }) => String(row.index + 1).padStart(2, "0") },
  { accessorKey: "chave", header: "Chave do documento", cell: ({ row }) => <KeyChip chave={row.original.chave} /> },
  { accessorKey: "status", header: "Situação", cell: ({ row }) => <StatusDot status={row.original.status} /> },
  { accessorKey: "receita", header: "Receita", cell: ({ row }) => formatMoney(row.original.receita) },
  { accessorKey: "sap", header: "SAP", cell: ({ row }) => formatMoney(row.original.sap) },
  { accessorKey: "delta", header: "SAP − Receita", cell: ({ row }) => formatSignedMoney(row.original.delta) },
  { id: "acao", header: () => <span className="sr-only">Ações</span>, cell: () => null },
];

export function Results({ rows, pagina, selected, onPage, onOpen }: {
  rows: ViewRow[]; pagina: number; selected: string | undefined; onPage(pagina: number): void; onOpen(chave: string): void;
}) {
  const table = useReactTable({
    data: rows, columns, getCoreRowModel: getCoreRowModel(), getPaginationRowModel: getPaginationRowModel(),
    state: { pagination: { pageIndex: pagina - 1, pageSize: PAGE_SIZE } },
    onPaginationChange: (updater) => {
      const next = typeof updater === "function" ? updater({ pageIndex: pagina - 1, pageSize: PAGE_SIZE }) : updater;
      onPage(next.pageIndex + 1);
    },
    autoResetPageIndex: false,
  });
  const pageRows = table.getRowModel().rows;
  const pages = Math.max(1, table.getPageCount());
  // Nº oculto abaixo de 1024 px; a numeração é a da lista filtrada.
  const hideBelowLg = (id: string) => id === "numero" && "hidden lg:table-cell";
  return <>
    <div className="-mx-2 mt-3 hidden overflow-x-auto sm:block" tabIndex={0} role="region" aria-label="Tabela de conciliação por documento">
      <Table className="min-w-[620px] min-[1360px]:text-base">
        <caption className="sr-only">Conciliação por documento, página {pagina} de {pages}</caption>
        <TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id} className="hover:bg-transparent">
          {group.headers.map((header) => <TableHead key={header.id} scope="col"
            className={cn("h-10 bg-transparent px-2 text-sm font-normal", numeric.has(header.column.id) && "text-right whitespace-normal lg:whitespace-nowrap",
              header.column.id === "acao" && "w-px", hideBelowLg(header.column.id))}>
            {flexRender(header.column.columnDef.header, header.getContext())}
          </TableHead>)}
        </TableRow>)}</TableHeader>
        <TableBody>{pageRows.map((row) => <TableRow key={row.id} data-state={selected === row.original.chave ? "selected" : undefined}
          aria-current={selected === row.original.chave ? "true" : undefined}>
          {row.getVisibleCells().map((cell) => <TableCell key={cell.id}
            className={cn("h-14 px-2 py-2", numeric.has(cell.column.id) && "text-right tabular", cell.column.id === "numero" && "tabular text-muted-foreground",
              cell.column.id === "acao" && "text-right", hideBelowLg(cell.column.id))}>
            {cell.column.id === "acao"
              ? <DetailButton row={row.original} selected={selected === row.original.chave} onOpen={onOpen} />
              : flexRender(cell.column.columnDef.cell, cell.getContext())}
          </TableCell>)}
        </TableRow>)}</TableBody>
      </Table>
    </div>
    {/* Celular: linhas separadas por divisor, bolinha + palavra (sem filete), mesmos valores exatos. */}
    <ul className="m-0 mt-3 -mx-4 list-none divide-y divide-regua p-0 sm:hidden" aria-label="Documentos">
      {pageRows.map(({ original: row }) => <li key={row.chave} aria-current={selected === row.chave ? "true" : undefined}
        className={cn("px-4 py-3", selected === row.chave && SELECTED_ITEM)}>
        <div className="flex items-center justify-between gap-2">
          <StatusDot status={row.status} className="text-sm" />
          <DetailButton row={row} selected={selected === row.chave} onOpen={onOpen} />
        </div>
        <p data-ident className="m-0 mt-2 font-mono text-xs tabular [overflow-wrap:anywhere]">
          {splitKey(row.chave).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>)}
        </p>
        <dl className="m-0 mt-2 grid grid-cols-3 gap-2 text-[13px]">
          <div><dt className="text-muted-foreground">Receita</dt><dd className="m-0 tabular">{formatMoney(row.receita)}</dd></div>
          <div><dt className="text-muted-foreground">SAP</dt><dd className="m-0 tabular">{formatMoney(row.sap)}</dd></div>
          <div><dt className="text-muted-foreground">SAP − Receita</dt><dd className="m-0 tabular">{formatSignedMoney(row.delta)}</dd></div>
        </dl>
      </li>)}
    </ul>
    {pages > 1 || pagina > 1 ? <Pager label="Paginação" className="px-0">
      <PageStep dir="prev" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()} />
      <PageList>{pageItems(pagina, pages).map((item, index) => item === "gap"
        ? <PageGap key={`gap-${index}`} />
        : <PageNumber key={item} page={item} current={item === pagina}
            onClick={item === pagina ? undefined : () => table.setPageIndex(item - 1)} />)}</PageList>
      <PageStep dir="next" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()} />
      <span className="tabular px-1">Página {pagina} de {pages}</span>
    </Pager> : null}
  </>;
}
