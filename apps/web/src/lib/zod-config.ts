import { z } from "zod";

// A CSP do nginx proíbe eval. Sem `jitless`, o zod sonda `new Function` ao construir cada `z.object` e o
// navegador registra violação de CSP. Este módulo precisa ser o primeiro import de main.tsx: a decisão é tomada
// na construção do schema, no topo dos módulos, antes do corpo de main.tsx.
z.config({ jitless: true });
