import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Ensina ao tailwind-merge os tokens de index.css (@theme): recuo `gutter`, raios nomeados (inclui `pill`)
// a elevação `shadow-elev` (alias de --elevation) e a sombra de card do painel de análise `shadow-card` (05G),
// que são tamanhos de sombra e não cores de sombra.
const twMerge = extendTailwindMerge({
  extend: { theme: { spacing: ["gutter"], radius: ["surface", "control", "pill", "chip", "hair"], shadow: ["elev", "card"] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
