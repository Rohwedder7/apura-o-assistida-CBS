import { download } from "./api.ts";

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
