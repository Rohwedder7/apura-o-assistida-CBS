import { z } from "zod";
import { api, type Company, download, type Papel } from "./api.ts";
import { isRaiz } from "./url-state.ts";

/** SPEC 03C: planilha modelo da importação SAP por nota. O servidor é o dono do arquivo e dos nomes das colunas. */
export const MODELO_SAP_PATH = "/v1/importacoes/modelo";
export const baixarModeloSap = (signal?: AbortSignal) => download(MODELO_SAP_PATH, "modelo-importacao-sap-nfe.xlsx", signal);

/** Resumo na ordem do arquivo; o detalhe e os exemplos ficam na aba "Instruções". */
export const COLUNAS_MODELO: readonly { nome: string; texto: string }[] = [
  { nome: "Empresa", texto: "Código de 4 caracteres da empresa (matriz) no SAP. Vale para todas as filiais." },
  { nome: "Período", texto: "Mês e ano informados pelo SAP, em MM/AAAA." },
  { nome: "Número NFe", texto: "De 1 a 9 dígitos, igual ao número que está dentro da chave." },
  { nome: "Chave de Acesso", texto: "44 dígitos, só NF-e modelo 55. É o campo usado para conciliar com a Receita." },
  { nome: "Operação", texto: "Saída ou Entrada." },
  { nome: "CFOP", texto: "4 dígitos: 1, 2 ou 3 no início para Entrada; 5, 6 ou 7 para Saída." },
  { nome: "Valor Total da Nota", texto: "Em reais, com vírgula e 2 casas decimais, sem sinal negativo." },
  { nome: "Valor CBS", texto: "CBS da nota inteira, com vírgula e 2 casas decimais, sem sinal negativo." },
];

export const REGRAS_MODELO: readonly string[] = [
  "Uma linha por nota, e não por item.",
  "Devolução entra com valor positivo e com a operação e o CFOP da própria nota.",
  "Notas canceladas ficam fora do arquivo.",
  "Não mude o nome, a ordem nem a quantidade de colunas.",
];

// ---- F3: envio, prévia e erros. O servidor valida tudo; aqui só o que evita um envio inútil. ----

export const LAYOUT_NFE = "sap-nfe-1";
/** O mesmo teto da API (cbs/sap_import.py, MAX_INPUT_BYTES). */
export const TAMANHO_MAXIMO = 25 * 1024 * 1024;
export const AMOSTRA = 20;
export const ERROS_POR_PAGINA = 50;
/** Consulta da prévia enquanto o worker lê: 2 s, até 3 min; depois a pessoa retoma. */
export const LEITURA_POLL = { intervalMs: 2_000, maxAttempts: 90 } as const;

const situacaoSchema = z.enum(["PROCESSANDO", "VALIDADO", "BLOQUEADO", "FALHOU"]);
const criadaSchema = z.object({ importId: z.string().uuid(), situacao: situacaoSchema, reused: z.boolean() });
export type ImportacaoCriada = z.infer<typeof criadaSchema>;

const decimal = z.string().regex(/^-?\d+\.\d{2}$/);
const texto = z.string().nullable().default(null);
const totalSchema = z.object({ competencia: z.string(), metrica: z.string(), valor: decimal, linhas: z.number().int() });
const linhaSchema = z.object({
  ordinal: z.number().int(), linha: z.number().int(), situacao: z.enum(["APTA", "REVISAO", "REJEITADA"]),
  normalizado: z.object({
    competencia: texto, chaveDocumento: texto, valor: decimal.nullable(), operacao: z.enum(["SAIDA", "ENTRADA"]).nullable().default(null),
    cfop: texto, numeroNf: texto, valorTotal: decimal.nullable().default(null),
  }),
});
export type LinhaAmostra = z.infer<typeof linhaSchema>;
const previaSchema = z.object({
  importId: z.string(), situacao: situacaoSchema, layout: z.object({ versao: z.string() }),
  contagens: z.object({
    linhas: z.number().int(), aptas: z.number().int(), rejeitadas: z.number().int(), inconsistencias: z.number().int(),
    ignoradas: z.record(z.string(), z.number().int()),
  }).nullable(),
  totais: z.array(totalSchema), amostra: z.array(linhaSchema),
  erro: z.object({ code: z.string(), message: z.string() }).nullable(), recebidoEm: z.string(),
});
export type Previa = z.infer<typeof previaSchema>;
const erroSchema = z.object({
  ordinal: z.number().int(), codigo: z.string(), mensagem: z.string(), aba: z.string().nullable(), linha: z.number().int().nullable(),
  coluna: z.string().nullable(), campo: z.string().nullable(),
});
const paginaErrosSchema = z.object({ itens: z.array(erroSchema), proximo: z.number().int().nullable() });
export type PaginaErros = z.infer<typeof paginaErrosSchema>;

export function enviarArquivoSap(raiz: string, arquivo: File, signal?: AbortSignal): Promise<ImportacaoCriada> {
  const form = new FormData();
  form.set("contexto", JSON.stringify({ environment: "demo", baseCnpj: raiz, layoutVersion: LAYOUT_NFE }));
  form.set("arquivo", arquivo, arquivo.name);
  return api("POST", "/v1/importacoes", criadaSchema, form, signal);
}

const recurso = (raiz: string, importId: string, sufixo: string, extra: Record<string, string>) =>
  `/v1/importacoes/${encodeURIComponent(importId)}/${sufixo}?${new URLSearchParams({ environment: "demo", baseCnpj: raiz, ...extra })}`;

export const lerPrevia = (raiz: string, importId: string, signal?: AbortSignal): Promise<Previa> =>
  api("GET", recurso(raiz, importId, "previa", { limite: String(AMOSTRA) }), previaSchema, undefined, signal);

export const lerErros = (raiz: string, importId: string, apos: number, signal?: AbortSignal): Promise<PaginaErros> =>
  api("GET", recurso(raiz, importId, "erros", { apos: String(apos), limite: String(ERROS_POR_PAGINA) }), paginaErrosSchema, undefined, signal);

export function problemaDoArquivo(arquivo: { name: string; size: number } | undefined): string | undefined {
  if (!arquivo) return "Escolha o arquivo modelo preenchido.";
  if (!/\.xlsx$/i.test(arquivo.name)) return "O arquivo precisa ser uma planilha .xlsx. Use o arquivo modelo.";
  if (arquivo.size === 0) return "O arquivo está vazio. Escolha a planilha preenchida.";
  if (arquivo.size > TAMANHO_MAXIMO) return "O arquivo tem mais de 25 MB. Divida as notas em mais de um arquivo.";
  return undefined;
}

/** Raiz e importação na URL para retomar depois de recarregar. O id sozinho não vale: a consulta exige a raiz. */
export function lerImportacaoUrl(search: string): { raiz?: string; importId?: string } {
  const params = new URLSearchParams(search);
  const raiz = params.get("raiz");
  if (!isRaiz(raiz)) return { raiz: undefined, importId: undefined };
  const id = z.string().uuid().safeParse(params.get("importacao"));
  return { raiz, importId: id.success ? id.data : undefined };
}

export const importacaoUrl = (raiz: string, importId?: string): string =>
  `/importacoes?${new URLSearchParams({ raiz, ...(importId ? { importacao: importId } : {}) })}`;

export type EmpresaDoEnvio = { raiz: string; nome: string; codigo: string | null };
/** A CBS é da matriz: uma opção por raiz, com o nome da matriz (ordem 0001) quando ela está cadastrada. */
export function empresasDoEnvio(empresas: readonly Company[]): EmpresaDoEnvio[] {
  const porRaiz = new Map<string, EmpresaDoEnvio>();
  for (const empresa of empresas) {
    const raiz = empresa.cnpj.slice(0, 8);
    if (!porRaiz.has(raiz) || empresa.cnpj.slice(8, 12) === "0001") porRaiz.set(raiz, { raiz, nome: empresa.legalName, codigo: empresa.sapCode });
  }
  return [...porRaiz.values()];
}

/** Só explica antes do envio; o servidor é quem recusa. Vínculo ausente na sessão pode ser empresa recém-criada. */
export const motivoSemEnvio = (acessos: readonly { baseCnpj: string; papel: Papel }[], raiz: string): string | undefined =>
  acessos.find((acesso) => acesso.baseCnpj === raiz)?.papel === "LEITURA"
    ? "Seu acesso a esta empresa é somente leitura. Para enviar arquivos, peça acesso de Operação a um administrador." : undefined;

export const formatPeriodo = (competencia: string): string => competencia.replace(/^(\d{4})-(\d{2})$/, "$2/$1");
export const OPERACAO_LABEL = { SAIDA: "Saída", ENTRADA: "Entrada" } as const;
const OPERACAO_DA_METRICA: Record<string, string> = { DEBITO_APURADO: "Saída", CBS_ENTRADA_INFORMADA: "Entrada" };

export type TotalDaPrevia = { periodo: string; operacao: string; valor: string; notas: number };
/** Um total por período e operação, como o servidor calculou. Saída e Entrada nunca são somadas aqui. */
export function totaisDaPrevia(totais: Previa["totais"]): TotalDaPrevia[] {
  const ordem = (metrica: string) => (metrica === "DEBITO_APURADO" ? 0 : 1);
  return [...totais]
    .sort((a, b) => a.competencia.localeCompare(b.competencia) || ordem(a.metrica) - ordem(b.metrica))
    .map((total) => ({
      periodo: formatPeriodo(total.competencia), operacao: OPERACAO_DA_METRICA[total.metrica] ?? total.metrica, valor: total.valor, notas: total.linhas,
    }));
}

/** Campo interno de cada coluna, na ordem de COLUNAS_MODELO. */
export const CAMPOS_MODELO = ["empresa", "competencia", "numero_nf", "chave_documento", "operacao", "cfop", "valor_total", "valor"] as const;

/** A coluna vem como letra do Excel; o nome ao lado poupa a pessoa de contar colunas. */
export function localDoErro({ aba, linha, coluna, campo }: {
  aba: string | null; linha: number | null; coluna: string | null; campo: string | null;
}): string {
  const nome = COLUNAS_MODELO[(CAMPOS_MODELO as readonly string[]).indexOf(campo ?? "")]?.nome;
  const rotulo = nome && nome !== coluna ? `${coluna} (${nome})` : coluna;
  return [aba && `Aba ${aba}`, linha !== null && `linha ${linha}`, coluna && `coluna ${rotulo}`].filter(Boolean).join(", ") || "Arquivo";
}
