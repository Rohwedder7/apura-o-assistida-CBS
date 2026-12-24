import { z } from "zod";
import { api, type ApiError, type Company, download, type Papel } from "./api.ts";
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
  podeConfirmar: z.boolean(), versaoPrevia: z.string().nullable(), loteId: z.string().nullable(),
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
    ? "Seu acesso a esta empresa é somente leitura. Para enviar ou confirmar arquivos, peça acesso de Operação a um administrador." : undefined;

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

// ---- F4: confirmação. O servidor confere tudo de novo; os totais enviados são os da prévia, sem cálculo aqui. ----

export type Modo = "SUBSTITUI" | "COMPLEMENTA";
export type Filiais = "TODAS" | "PARCIAIS";
export const MODO_LABEL: Record<Modo, string> = { SUBSTITUI: "Substituir", COMPLEMENTA: "Complementar" };
export const FILIAIS_LABEL: Record<Filiais, string> = { TODAS: "Todas as filiais", PARCIAIS: "Só algumas filiais" };
/** O mesmo teto da API (Abrangencia.competencias em cbs/importacoes.py). */
export const MAX_PERIODOS = 24;

const loteSchema = z.object({
  loteId: z.string(), versao: z.number().int(), modo: z.enum(["SUBSTITUI", "COMPLEMENTA"]), confirmadoEm: z.string(), fatos: z.number().int(),
  abrangencia: z.object({ competencias: z.array(z.string()), filiais: z.enum(["TODAS", "PARCIAIS"]) }),
});
export type LoteSap = z.infer<typeof loteSchema>;
const paginaLotesSchema = z.object({ itens: z.array(loteSchema), versaoAtual: z.number().int().nullable(), proximo: z.number().int().nullable() });

export const periodosDaPrevia = (previa: Previa): string[] => [...new Set(previa.totais.map((total) => total.competencia))].sort();

export type Lotes = { versaoAtual: number | null; periodos: ReadonlySet<string> };
/** Lotes deste modelo. A versão é a da primeira página: se outro lote entrar durante a leitura, o servidor recusa a base. */
export async function lerLotes(raiz: string, signal?: AbortSignal): Promise<Lotes> {
  const periodos = new Set<string>();
  let versaoAtual: number | null | undefined;
  for (let apos: number | null = 0; apos !== null;) {
    const query = new URLSearchParams({ environment: "demo", baseCnpj: raiz, layoutVersion: LAYOUT_NFE, apos: String(apos), limite: "100" });
    const pagina: z.infer<typeof paginaLotesSchema> = await api("GET", `/v1/lotes-sap?${query}`, paginaLotesSchema, undefined, signal);
    if (versaoAtual === undefined) versaoAtual = pagina.versaoAtual;
    for (const lote of pagina.itens) for (const periodo of lote.abrangencia.competencias) periodos.add(periodo);
    apos = pagina.proximo;
  }
  return { versaoAtual: versaoAtual ?? null, periodos };
}

export const lerLote = (raiz: string, loteId: string, signal?: AbortSignal): Promise<LoteSap> =>
  api("GET", `/v1/lotes-sap/${encodeURIComponent(loteId)}?${new URLSearchParams({ environment: "demo", baseCnpj: raiz })}`, loteSchema, undefined, signal);

export function situacaoDosPeriodos(periodos: readonly string[], comLote: ReadonlySet<string>) {
  const gravados = periodos.filter((periodo) => comLote.has(periodo));
  const novos = periodos.filter((periodo) => !comLote.has(periodo));
  return { gravados, novos, podeComplementar: novos.length === 0 };
}

export type Pedido = {
  versaoPrevia: string; baseVersao: number | null; modo: Modo; controles: { linhas: number; totais: Previa["totais"] };
  abrangencia: { competencias: string[]; filiais: Filiais };
};
export function pedidoDeConfirmacao(previa: Previa, escolha: { modo: Modo; filiais: Filiais }, baseVersao: number | null): Pedido {
  return {
    versaoPrevia: previa.versaoPrevia ?? "", baseVersao, modo: escolha.modo,
    controles: { linhas: previa.contagens?.aptas ?? 0, totais: previa.totais },
    abrangencia: { competencias: periodosDaPrevia(previa), filiais: escolha.filiais },
  };
}

/** O mesmo pedido repete a Idempotency-Key (nova tentativa depois de falha de rede); pedido diferente ganha outra. */
export function criarChaves(nova: () => string = () => crypto.randomUUID()): (pedido: Pedido) => string {
  let ultima: { corpo: string; chave: string } | undefined;
  return (pedido) => {
    const corpo = JSON.stringify(pedido);
    if (ultima?.corpo !== corpo) ultima = { corpo, chave: nova() };
    return ultima.chave;
  };
}

export const confirmarImportacao = (raiz: string, importId: string, pedido: Pedido, chave: string, signal?: AbortSignal): Promise<LoteSap> =>
  api("POST", recurso(raiz, importId, "confirmacoes", {}), loteSchema, pedido, signal, { "Idempotency-Key": chave });

export type AcaoDoErro = { faz: "previa" | "lotes" | "escolha" | "empresas" | "repetir"; rotulo: string };
const ACAO_DO_CODIGO: Record<string, AcaoDoErro> = {
  PREVIA_DESATUALIZADA: { faz: "previa", rotulo: "Carregar a prévia de novo" },
  IMPORTACAO_JA_CONFIRMADA: { faz: "previa", rotulo: "Ver o lote gravado" },
  BASE_DESATUALIZADA: { faz: "lotes", rotulo: "Consultar os lotes e escolher de novo" },
  COMPLEMENTO_SEM_BASE: { faz: "lotes", rotulo: "Consultar os lotes e escolher de novo" },
  SOBREPOSICAO_COMPLEMENTO: { faz: "escolha", rotulo: "Escolher de novo" },
  CODIGO_SAP_ALTERADO: { faz: "empresas", rotulo: "Ir para Empresas" },
};
/** Sem ação conhecida, só repete o que o servidor não marcou como definitivo. */
export function acaoDoErro(error: ApiError): AcaoDoErro | undefined {
  return ACAO_DO_CODIGO[error.code ?? ""] ?? (error.retryable === false ? undefined : { faz: "repetir", rotulo: "Tentar novamente" });
}
