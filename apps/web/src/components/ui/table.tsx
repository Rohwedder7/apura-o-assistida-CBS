"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    // Sem rolagem própria: quem rola é a região rotulada e focável do chamador (role="region", tabIndex=0).
    <div
      data-slot="table-container"
      className="relative w-full"
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b-0", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t border-regua-forte bg-folha-2 font-medium [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

// Linha selecionada (S2): fundo --selected e filetes --primary no topo e na base, nas células (com border-collapse o
// filete da célula vence o border-b da linha de cima; no <tr> perderia). Identificador (data-ident) em 600. Sem raio,
// sem sombra e nunca azul sólido. Em cores forçadas o fundo some, então o filete engrossa para 2 px.
const SELECTED_ROW = [
  "data-[state=selected]:bg-selected data-[state=selected]:hover:bg-selected",
  "data-[state=selected]:[&>td]:border-y data-[state=selected]:[&>td]:border-primary",
  "data-[state=selected]:[&>th]:border-y data-[state=selected]:[&>th]:border-primary",
  "forced-colors:data-[state=selected]:[&>td]:border-y-2 forced-colors:data-[state=selected]:[&>th]:border-y-2",
  "data-[state=selected]:[&_[data-ident]]:font-semibold",
].join(" ")

/** Item selecionado da lista de celular (<li> em `divide-y`): mesmo fundo, filetes e peso da linha de tabela. Use com aria-current. */
export const SELECTED_ITEM = "relative bg-selected border-y border-primary not-first:-mt-px forced-colors:border-y-2 [&_[data-ident]]:font-semibold"

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b border-regua transition-colors hover:bg-mesa/70",
        SELECTED_ROW,
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, scope, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      scope={scope}
      className={cn(
        "h-9 px-3 text-left align-middle text-[13px] font-medium whitespace-nowrap text-muted-foreground",
        // Cabeçalho de linha herda o filete da própria linha; o filete extra fazia linha dupla com a borda do painel.
        scope === "row" ? "border-b-0" : "border-b border-regua bg-folha-2",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-3 py-2.5 align-middle whitespace-nowrap",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
