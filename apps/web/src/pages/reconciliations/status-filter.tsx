import { STATUS_STYLE } from "@/components/status-badge";
import { STATUS_HINT, STATUS_LABEL } from "@/lib/demo";
import { SITUACOES, type Situacao } from "@/lib/url-state";
import { cn } from "@/lib/utils";

// Pressionado: em forced-colors o fundo some, então a borda de 3 px marca o estado (além do aria-pressed).
const pressedChip = "border-tinta bg-tinta text-white forced-colors:border-[3px]";
const chip = "inline-flex min-h-8 items-center gap-1.5 rounded-chip border px-2.5 text-[13px] font-medium cursor-pointer transition-colors pointer-coarse:min-h-11";
export { chip, pressedChip };

export function StatusFilter({ counts, total, value, onChange }: {
  counts: Record<Situacao, number>; total: number; value: Situacao | undefined; onChange(value: Situacao | undefined): void;
}) {
  return <div role="group" aria-label="Filtrar por situação" className="flex flex-wrap gap-1.5">
    <button type="button" aria-pressed={!value} onClick={() => onChange(undefined)}
      className={cn(chip, !value ? pressedChip :"border-input bg-folha hover:bg-mesa")}>
      Todas <span className="tabular opacity-80">{total}</span>
    </button>
    {SITUACOES.map((status) => {
      const { icon: Icon } = STATUS_STYLE[status];
      const pressed = value === status;
      return <button key={status} type="button" aria-pressed={pressed} title={STATUS_HINT[status]}
        onClick={() => onChange(pressed ? undefined : status)}
        className={cn(chip, pressed ? pressedChip :"border-input bg-folha hover:bg-mesa")}>
        <Icon size={14} aria-hidden style={{ color: pressed ? "currentColor" : STATUS_STYLE[status].fill }} />
        {STATUS_LABEL[status]} <span className="tabular opacity-80">{counts[status]}</span>
      </button>;
    })}
  </div>;
}
