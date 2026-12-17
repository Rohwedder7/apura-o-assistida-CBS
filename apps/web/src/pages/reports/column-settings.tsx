import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { columnOrder, moveColumn, OPTIONAL_COLUMNS, toggleColumn } from "@/lib/relatorios-colunas";
import { VISAO_LABEL, type Visao } from "@/lib/relatorios";
import { Modal } from "./detail-drawer";
import { OPTIONAL_LABEL } from "./columns";

/**
 * Diálogo de colunas (SPEC 05J): mostrar/ocultar por caixa de seleção e ordem por botões Subir/Descer (sem arrastar).
 * Situação e Documento são fixas. Subir/Descer usam aria-disabled (o foco não se perde ao chegar na ponta). "Aplicar" salva; "Restaurar padrão" apaga a preferência da visão.
 */
export function ColumnSettings({ open, visao, visible, onApply, onRestore, onDismiss }: {
  open: boolean; visao: Visao; visible: string[]; onApply(visible: string[]): void; onRestore(): void; onDismiss(): void;
}) {
  return <Modal open={open} onDismiss={onDismiss} headingId="colunas-heading" title="Colunas da tabela"
    description={`Visão ${VISAO_LABEL[visao]}. Situação e Documento ficam sempre visíveis. A escolha fica só neste navegador.`}>
    {open && <Editor key={`${visao}|${visible.join(",")}`} visao={visao} visible={visible} onApply={onApply} onRestore={onRestore} />}
  </Modal>;
}

function Editor({ visao, visible: initial, onApply, onRestore }: { visao: Visao; visible: string[]; onApply(visible: string[]): void; onRestore(): void }) {
  const [order, setOrder] = useState(() => columnOrder(visao, initial));
  const [visible, setVisible] = useState(initial);
  const move = (id: string, delta: -1 | 1) => {
    const next = moveColumn(order, id, delta);
    setOrder(next);
    setVisible(next.filter((item) => visible.includes(item)));
  };
  return <div className="grid gap-3">
    <ul className="m-0 grid list-none gap-0 divide-y divide-regua border-y border-regua p-0">
      {order.filter((id) => OPTIONAL_COLUMNS[visao].includes(id)).map((id, index, list) => <li key={id} className="flex min-h-11 items-center gap-2 py-1">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-primary" checked={visible.includes(id)} onChange={() => setVisible(toggleColumn(visible, order, id))} />
          {OPTIONAL_LABEL[id] ?? id}
        </label>
        <Button variant="ghost" size="sm" aria-disabled={index === 0 || undefined} onClick={() => index > 0 && move(id, -1)}><ArrowUp size={14} aria-hidden /><span className="sr-only">Subir {OPTIONAL_LABEL[id]}</span></Button>
        <Button variant="ghost" size="sm" aria-disabled={index === list.length - 1 || undefined} onClick={() => index < list.length - 1 && move(id, 1)}><ArrowDown size={14} aria-hidden /><span className="sr-only">Descer {OPTIONAL_LABEL[id]}</span></Button>
      </li>)}
    </ul>
    <div className="flex flex-wrap justify-between gap-2">
      <Button variant="ghost" onClick={onRestore}>Restaurar padrão</Button>
      <Button onClick={() => onApply(visible)}>Aplicar colunas</Button>
    </div>
  </div>;
}
