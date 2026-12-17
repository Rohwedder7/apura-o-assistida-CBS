import type { MouseEvent } from "react";
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DocItem, Documentos, RelState, TotalOperacao } from "@/lib/relatorios";
import { valueText } from "@/lib/relatorios";
import { cn } from "@/lib/utils";
import type { ColumnSpec } from "./columns";
import { SituacaoRule } from "./situacao";

type Meta = { spec: ColumnSpec; sticky?: "first" | "second" };
const STICKY_FIRST = "sticky left-0 z-[1]";
const STICKY_SECOND = "sticky left-[10.5rem] z-[1] border-r border-regua";
const stickyClass = (sticky?: "first" | "second") => sticky === "first" ? STICKY_FIRST : sticky === "second" ? STICKY_SECOND : "";
// Célula fixa precisa de fundo opaco: Folha, Mesa no hover da linha e --selected na linha aberta (DESIGN §4, 05J).
const STICKY_BG = "bg-folha group-hover:bg-mesa group-data-[state=selected]:bg-selected";

export const ARIA_SORT = (state: RelState, sort?: string) =>
  !sort ? undefined : state.ordenar === sort ? (state.direcao === "desc" ? "descending" : "ascending") : "none";

function SortHeader({ spec, state, onSort }: { spec: ColumnSpec; state: RelState; onSort(campo: string): void }) {
  if (!spec.sort) return <span>{spec.header}</span>;
  const active = state.ordenar === spec.sort;
  const Icon = !active ? ArrowUpDown : state.direcao === "desc" ? ArrowDown : ArrowUp;
  return <button type="button" onClick={() => onSort(spec.sort!)}
    className={cn("inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-chip px-1 -mx-1 text-left text-[13px] leading-4 font-medium whitespace-normal hover:bg-tinta/[.06] pointer-coarse:min-h-11",
      spec.numeric && "flex-row-reverse", active ? "text-foreground" : "text-muted-foreground")}>
    {spec.header}<Icon size={14} aria-hidden className={cn("shrink-0", !active && "opacity-60")} />
  </button>;
}

function FooterCell({ spec, total }: { spec: ColumnSpec; total: TotalOperacao }) {
  const coluna = total.colunas.find((item) => item.id === spec.id);
  if (!coluna) return null;
  return <span className={cn("font-semibold whitespace-nowrap", coluna.valor === null && "font-medium text-muted-foreground")}>
    {valueText(coluna.valor)}{coluna.parcial && <span className="sr-only"> (cobertura pendente)</span>}
  </span>;
}

/**
 * Tabela densa (≥1280 px): só a região rola; cabeçalho e rodapé de totais fixos; Situação e Documento fixas à esquerda.
 * Ordenação manual (servidor) com `aria-sort` no `<th>`; o rodapé repete os totais do servidor por operação.
 */
export function DataTable({ lista, state, columns, labelledBy, onSort, onOpen }: {
  lista: Documentos; state: RelState; columns: ColumnSpec[]; labelledBy: string; onSort(campo: string): void;
  onOpen(id: string, event: MouseEvent<HTMLButtonElement>): void;
}) {
  const defs: ColumnDef<DocItem>[] = columns.map((spec, index) => ({
    id: spec.id, header: spec.header, cell: ({ row }) => spec.cell(row.original),
    meta: { spec, sticky: index === 0 ? "first" : index === 1 ? "second" : undefined } satisfies Meta,
  }));
  const table = useReactTable({ data: lista.itens, columns: defs, getCoreRowModel: getCoreRowModel(), manualSorting: true, manualPagination: true,
    getRowId: (row) => row.docId });
  const totais = lista.totais.filter((total) => total.colunas.length > 0);

  return <div role="region" aria-labelledby={labelledBy} tabIndex={0} data-table-region
    className="relative overflow-auto border-t border-regua"
    style={{ maxHeight: "max(20rem, calc(100dvh - 3.5rem - var(--contextbar-h, 0px) - 7rem))" }}>
    <Table className="border-separate border-spacing-0">
      <caption className="sr-only">Documentos do recorte, página {lista.pagina} de {lista.totalPaginas}, {lista.total} documentos</caption>
      <TableHeader className="sticky top-0 z-20">
        {table.getHeaderGroups().map((group) => <TableRow key={group.id} className="hover:bg-transparent">
          {group.headers.map((header) => {
            const meta = header.column.columnDef.meta as Meta;
            return <TableHead key={header.id} scope="col" aria-sort={ARIA_SORT(state, meta.spec.sort)}
              className={cn("h-10 px-2 whitespace-normal first:pl-gutter", meta.spec.width, meta.spec.numeric && "text-right", stickyClass(meta.sticky), meta.sticky && "bg-folha-2")}>
              <SortHeader spec={meta.spec} state={state} onSort={onSort} />
            </TableHead>;
          })}
          <TableHead scope="col" className="h-10 w-[6.25rem] min-w-[6.25rem] pr-gutter text-right"><span className="sr-only">Ações</span></TableHead>
        </TableRow>)}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => {
          const item = row.original;
          const selected = state.doc === item.docId;
          return <TableRow key={row.id} data-state={selected ? "selected" : undefined} aria-current={selected ? "true" : undefined} className="group hover:bg-mesa">
            {row.getVisibleCells().map((cell) => {
              const meta = cell.column.columnDef.meta as Meta;
              return <TableCell key={cell.id} className={cn("h-11 border-b border-regua px-2 py-1.5 first:pl-gutter", meta.spec.numeric ? "text-right tabular" : "whitespace-normal",
                stickyClass(meta.sticky), meta.sticky && STICKY_BG)}>
                {meta.sticky === "first" && <SituacaoRule status={item.apuracao.status} />}
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </TableCell>;
            })}
            <TableCell className="h-11 border-b border-regua py-1.5 pr-gutter text-right">
              <Button variant={selected ? "default" : "outline"} size="sm" data-detail-trigger={item.docId} aria-pressed={selected}
                onClick={(event) => onOpen(item.docId, event)}>
                Detalhes<span className="sr-only"> da nota {item.numero?.valor ?? "sem número"}</span>
              </Button>
            </TableCell>
          </TableRow>;
        })}
      </TableBody>
      {totais.length > 0 && <TableFooter className="sticky bottom-0 z-20 border-t-0">
        {totais.map((total) => <TableRow key={total.operacao} className="hover:bg-transparent">
          {columns.map((spec, index) => {
            const sticky = index === 0 ? "first" : index === 1 ? "second" : undefined;
            return <TableCell key={spec.id} className={cn("border-t border-regua-forte bg-folha-2 px-2 py-2 first:pl-gutter", spec.numeric && "text-right tabular", stickyClass(sticky))}>
              {index === 0 ? <span className="text-[13px] font-semibold whitespace-nowrap">Total {total.operacao === "entrada" ? "entradas" : "saídas"}</span>
                : index === 1 ? <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
                  {total.colunas.some((c) => c.parcial) ? <><Clock size={12} aria-hidden />cobertura pendente</> : "todas as páginas"}</span>
                : <FooterCell spec={spec} total={total} />}
            </TableCell>;
          })}
          <TableCell className="border-t border-regua-forte bg-folha-2 pr-gutter" />
        </TableRow>)}
      </TableFooter>}
    </Table>
  </div>;
}
