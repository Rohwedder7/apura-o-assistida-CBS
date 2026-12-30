import { z } from "zod";
import { api, ApiError } from "./api.ts";
import { validar } from "./tratativas.ts";

/**
 * Fechamento de uma execução (SPEC 04D-3, ADR 023). Lógica pura e testável; o .tsx só dispõe.
 *
 * - Situação, bloqueios, ressalvas e permissão vêm prontos do servidor; a tela não os calcula.
 * - O envio leva a `versao` que a pessoa viu. Se uma tratativa mudou, o servidor recusa e a tela pede para recarregar.
 * - Pedido cancelado (outra execução aberta) devolve undefined: a resposta atrasada não muda a tela.
 */
const money = z.string().regex(/^-?\d+\.\d{2}$/).nullable();
const revisaoSchema = z.object({
  runId: z.uuid(), hashResultado: z.string(), aprovacaoFiscal: z.literal("NAO_APROVADA"),
  situacao: z.enum(["ABERTA", "FECHADA", "FECHADA_COM_RESSALVAS"]), relatorioParcial: z.boolean(), podeFechar: z.boolean(),
  versao: z.string().regex(/^[0-9a-f]{64}$/),
  bloqueios: z.array(z.object({
    codigo: z.enum(["COBERTURA_NAO_REGISTRADA", "COBERTURA_INSUFICIENTE", "RESULTADOS_SEM_COMPARACAO", "PENDENCIAS_SEM_ACEITE", "LIMITE_RESSALVAS"]),
    quantidade: z.number().int().positive().nullable(),
  })),
  ressalvas: z.array(z.object({
    resultadoId: z.uuid(), ordinal: z.number().int().positive(), chave: z.string(), status: z.string(), rfb: money, sap: money, delta: money,
    propostaPor: z.string(), justificativa: z.string(), evidencia: z.string().nullable(), aceitaPor: z.string(), parecer: z.string(),
    aceitaEm: z.string(),
  })),
  fechamento: z.object({ motivo: z.string(), autorNome: z.string(), fechadoEm: z.string() }).nullable(),
}).refine((revisao) => (revisao.situacao === "ABERTA") === (revisao.fechamento === null));

export type Revisao = z.infer<typeof revisaoSchema>;
export type Alvo = { runId: string; raiz: string };

export const SITUACAO_LABEL: Record<Revisao["situacao"], string> = {
  ABERTA: "Aberta", FECHADA: "Fechada", FECHADA_COM_RESSALVAS: "Fechada com ressalvas",
};
export const TEXTO_SEM_VINCULO = "Para fechar, é preciso ter acesso de Operação concedido nesta empresa.";

export function textoDoBloqueio({ codigo, quantidade }: Revisao["bloqueios"][number]): string {
  switch (codigo) {
    case "COBERTURA_NAO_REGISTRADA": return "A cobertura desta execução não foi registrada. Execute novamente com a mesma evidência.";
    case "COBERTURA_INSUFICIENTE": return "A cobertura do período não está comprovada. Esta execução não pode ser fechada.";
    case "RESULTADOS_SEM_COMPARACAO":
      return `Há ${quantidade} ${quantidade === 1 ? "resultado" : "resultados"} sem comparação. Esta execução não pode ser fechada.`;
    case "PENDENCIAS_SEM_ACEITE": return `Há ${quantidade} ${quantidade === 1 ? "diferença" : "diferenças"} sem justificativa aceita.`;
    case "LIMITE_RESSALVAS": return "Há mais de 200 diferenças. Esta execução não pode ser fechada.";
  }
}

/** Nada impede a execução de fechar, mas esta pessoa não pode: só falta o acesso. */
export const semVinculo = ({ situacao, bloqueios, podeFechar }: Revisao): boolean =>
  situacao === "ABERTA" && bloqueios.length === 0 && !podeFechar;

/** Mesmas regras do motivo da tratativa: obrigatório, até 500 caracteres, sem caractere invisível. */
export function erroDoMotivo(motivo: string): string | undefined {
  const lido = validar({ opcao: "EM_ANALISE", motivo, evidencia: "" });
  return "erros" in lido ? lido.erros.motivo : undefined;
}

// ---- Estado ----

export type Aviso =
  | { kind: "fechado" }
  | { kind: "recarregado" }
  | { kind: "recusado"; texto: string }
  | { kind: "campo"; texto: string }
  | { kind: "leitura" | "envio"; error: ApiError };
export type Estado = { revisao?: Revisao; fase?: "lendo" | "enviando"; aviso?: Aviso };
export type Acao =
  | { type: "ler" } | { type: "enviar" }
  | { type: "lido"; revisao: Revisao } | { type: "fechado"; revisao: Revisao } | { type: "falhou"; aviso: Aviso };

export const INICIAL: Estado = { fase: "lendo" };

export function reduzir(estado: Estado, acao: Acao): Estado {
  const { revisao, aviso } = estado;
  switch (acao.type) {
    // O aviso (ex.: conflito) fica na tela até a leitura voltar.
    case "ler": return { ...estado, fase: "lendo" };
    case "enviar": return { revisao, fase: "enviando" };
    case "lido": return { revisao: acao.revisao, aviso: revisao || aviso ? { kind: "recarregado" } : undefined };
    case "fechado": return { revisao: acao.revisao, aviso: { kind: "fechado" } };
    case "falhou": return { revisao, aviso: acao.aviso };
  }
}

// ---- Servidor ----

const caminho = ({ runId, raiz }: Alvo) =>
  `/v1/conciliacoes/${runId}/revisoes?${new URLSearchParams({ environment: "demo", baseCnpj: raiz })}`;
const comoErro = (falha: unknown) => falha instanceof ApiError ? falha : new ApiError(0, "Falha inesperada. Tente novamente.");

export async function ler(alvo: Alvo, signal: AbortSignal): Promise<Acao | undefined> {
  const acao: Acao = await api("GET", caminho(alvo), revisaoSchema, undefined, signal).then(
    (revisao) => ({ type: "lido" as const, revisao }),
    (falha: unknown) => ({ type: "falhou" as const, aviso: { kind: "leitura" as const, error: comoErro(falha) } }));
  return signal.aborted ? undefined : acao;
}

export async function fechar(alvo: Alvo, corpo: { motivo: string; versaoEsperada: string }, signal: AbortSignal): Promise<Acao | undefined> {
  const acao: Acao = await api("POST", caminho(alvo), revisaoSchema, corpo, signal).then(
    (revisao) => ({ type: "fechado" as const, revisao }),
    (falha: unknown) => ({ type: "falhou" as const, aviso: avisoDoEnvio(comoErro(falha)) }));
  return signal.aborted ? undefined : acao;
}

function avisoDoEnvio(error: ApiError): Aviso {
  const { status, code, correlationId, message } = error;
  if (status === 403) return { kind: "recusado", texto: TEXTO_SEM_VINCULO };
  if (status === 409) return { kind: "recusado", texto: message };
  if (status === 422 && code === "INVALID") return { kind: "campo", texto: "O servidor não aceitou o motivo. Confira o texto." };
  if (status >= 400 && status < 500) return { kind: "envio", error };
  // Rede ou servidor: o fechamento pode ter entrado, e só a leitura diz.
  return { kind: "envio", error: new ApiError(status,
    `${message} O fechamento pode ter sido gravado. Recarregue a situação e confira.`, {}, { code, correlationId }) };
}
