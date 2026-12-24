/** Adaptador somente leitura de GET /api/v1/cobertura (SPEC 02C, ADR 008). Nunca chama a Receita. */
import { z } from "zod";

const situacao = z.enum(["COMPLETA", "PARCIAL", "INDETERMINADA"]);
const reason = z.string().regex(/^[A-Z0-9_]{1,64}$/);
const lado = z.object({ situacao, motivos: z.array(reason) });
// `evidencia.versoes` é omitida de propósito: o zod a descarta e a tela não guarda linhas fiscais em memória.
export const coverageSchema = z.object({
  escopo: z.object({ environment: z.string(), baseCnpj: z.string(), feed: z.string(), pa: z.string(), metrica: z.string() }),
  corte: z.string(),
  rfb: lado.extend({
    abrangencia: z.object({
      lotes: z.number().int(), fatosVisiveis: z.number().int(), conflitos: z.number().int(), lacunas: z.number().int(),
    }),
    evidencia: z.object({
      hash: z.string().regex(/^[0-9a-f]{64}$/), declaracaoSeq: z.number().int().nullable(), lotes: z.array(z.string()),
      conflitos: z.array(z.string()), lacunas: z.array(z.object({ situacao: z.string(), codigo: z.string().nullable(), em: z.string() })),
      truncada: z.boolean(),
    }),
  }),
  sap: lado,
  combinado: lado,
  bloqueio: z.object({ fechamentoCompleto: z.boolean(), motivo: reason }),
  correlationId: z.string(),
});
export type Coverage = z.infer<typeof coverageSchema>;
export type CoverageSituacao = z.infer<typeof situacao>;

export const SITUACAO_LABEL: Record<CoverageSituacao, string> = {
  COMPLETA: "Completa", PARCIAL: "Parcial", INDETERMINADA: "Indeterminada",
};
export const SITUACAO_TONE: Record<CoverageSituacao, "success" | "warning" | "neutral"> = {
  COMPLETA: "success", PARCIAL: "warning", INDETERMINADA: "neutral",
};

// Tradução de trabalho; o vocabulário depende de revisão do Fiscal.
const REASONS: Record<string, string> = {
  SEM_LOTE_PROMOVIDO: "Nenhum lote da Receita foi promovido para este escopo",
  EVIDENCIA_TRUNCADA: "A evidência excedeu o limite de leitura e foi truncada",
  LOTE_SEM_PA_METRICA: "Lote em formato antigo, sem PA e métrica",
  LACUNA_CONHECIDA: "Há consulta à Receita com falha ou sem resultado",
  CONFLITO_VERSAO: "Versões divergentes com a mesma origem",
  SEM_BASELINE: "Sem baseline revisado da Receita",
  CADEIA_NAO_VERIFICADA: "Cadeia baseline → lotes ainda não verificada",
  SAP_NAO_IMPORTADO: "Lote SAP não confirmado para o escopo",
  PA_FORA_DA_ABRANGENCIA_SAP: "O período não está em nenhum lote SAP confirmado",
  LAYOUTS_SAP_MULTIPLOS: "Há lotes SAP de modelos de arquivo diferentes no mesmo período",
  SAP_SEM_SAIDAS_NO_PERIODO: "Os lotes SAP do período só têm notas de Entrada",
  FILIAIS_PARCIAIS: "O lote SAP foi declarado com só algumas filiais",
  ABRANGENCIA_NAO_VERIFICADA: "As filiais e os períodos do lote SAP foram declarados, sem verificação",
  "03B_PENDENTE": "Confirmação do lote SAP pendente (SPEC 03B)",
  COBERTURA_COMBINADA_NAO_COMPLETA: "Cobertura combinada não está completa",
};

export function reasonLabel(code: string): string {
  return Object.hasOwn(REASONS, code) ? REASONS[code] : code;
}

const RAIZ = /^[0-9A-Z]{8}$/;
const PA = /^20[2-9]\d-(0[1-9]|1[0-2])$/;

export function coverageQuery(scope: { baseCnpj: string; pa: string; metrica: string | undefined }): string | undefined {
  if (!RAIZ.test(scope.baseCnpj) || !PA.test(scope.pa) || !scope.metrica) return undefined;
  const params = new URLSearchParams({ environment: "demo", baseCnpj: scope.baseCnpj, pa: scope.pa, metrica: scope.metrica });
  return `/v1/cobertura?${params.toString()}`;
}

export function coverageOutcome(error: { status: number; code?: string }): "sem-sincronizacao" | "erro" {
  return error.status === 404 && error.code === "ESCOPO_SEM_SINCRONIZACAO" ? "sem-sincronizacao" : "erro";
}

const instant = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: "America/Sao_Paulo" });

export function formatInstant(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : instant.format(date);
}
