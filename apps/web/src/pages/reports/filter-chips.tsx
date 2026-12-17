import { X } from "lucide-react";
import { type FilterKey, filterChips, type RelState } from "@/lib/relatorios";

/**
 * Chips dos filtros aplicados (SPEC 05J, DESIGN §4): texto do filtro + botão de remover com nome acessível. Remover
 * aplica na hora (é um comando explícito) e volta à página 1. Nunca só cor.
 */
export function FilterChips({ state, onRemove }: { state: RelState; onRemove(key: FilterKey, label: string): void }) {
  const chips = filterChips(state);
  if (!chips.length) return null;
  return <ul aria-label="Filtros aplicados" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
    {chips.map((chip) => <li key={chip.key}>
      <span className="inline-flex min-h-8 items-center gap-1 rounded-chip border border-input bg-folha py-0.5 pr-0.5 pl-2 text-[13px] text-tinta pointer-coarse:min-h-11">
        <span className="tabular">{chip.label}</span>
        <button type="button" onClick={() => onRemove(chip.key, chip.label)}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-chip text-muted-foreground hover:bg-tinta/[.06] hover:text-foreground pointer-coarse:size-10">
          <X size={14} aria-hidden /><span className="sr-only">Remover filtro {chip.label}</span>
        </button>
      </span>
    </li>)}
  </ul>;
}
