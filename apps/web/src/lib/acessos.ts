import type { Papel } from "@/lib/api";

/** SPEC 06A: escolha por raiz no diálogo "Gerenciar acesso". */
export type Escolha = Papel | "SEM";

/** Raiz do CNPJ (8 caracteres) no formato da tela: 11.222.333 (alfanumérica também, sem validar dígito). */
export function formatRaiz(raiz: string): string {
  return /^[0-9A-Z]{8}$/.test(raiz) ? `${raiz.slice(0, 2)}.${raiz.slice(2, 5)}.${raiz.slice(5, 8)}` : raiz;
}

/** Só o que mudou, em ordem estável por raiz: PUT para Leitura/Operação, DELETE para "Sem acesso". */
export function planoDeAcesso(inicial: Record<string, Escolha>, escolhas: Record<string, Escolha>):
  { baseCnpj: string; papel: Escolha }[] {
  return Object.keys(escolhas).sort()
    .filter((raiz) => (inicial[raiz] ?? "SEM") !== escolhas[raiz])
    .map((raiz) => ({ baseCnpj: raiz, papel: escolhas[raiz] }));
}
