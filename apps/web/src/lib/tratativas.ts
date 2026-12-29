import { z } from "zod";
import { api, ApiError, type Papel } from "./api.ts";

/**
 * Tratativa de um resultado (SPEC 04D-1, ADR 022). Lógica pura e testável; o .tsx só dispõe.
 *
 * - A situação e o histórico são do documento e vêm prontos do servidor; a tela nunca os calcula nem os guarda.
 * - Cada envio leva a revisão que a pessoa viu. Conflito mantém o texto digitado e pede para recarregar.
 * - Pedido cancelado (outro resultado aberto) devolve undefined: a resposta atrasada não muda a tela.
 */
const money = z.string().regex(/^-?\d+\.\d{2}$/).nullable();
const situacaoSchema = z.enum(["EM_ANALISE", "AGUARDANDO"]);
const casoSchema = z.object({
  casoId: z.uuid(), situacao: z.enum(["ABERTA", ...situacaoSchema.options]), revisao: z.number().int().nonnegative(),
  eventos: z.array(z.object({
    revisao: z.number().int().positive(), situacao: situacaoSchema, motivo: z.string(), evidencia: z.string().nullable(),
    autorNome: z.string(), ocorridoEm: z.string(), resultadoId: z.uuid(), runId: z.uuid(), rfb: money, sap: money, delta: money,
  })),
}).refine((caso) => caso.revisao === caso.eventos.length);

export type Situacao = z.infer<typeof situacaoSchema>;
export type Caso = z.infer<typeof casoSchema>;
export type Alvo = { resultadoId: string; raiz: string };
export type Registro = { situacao: Situacao; motivo: string; evidencia: string | null };
export type Corpo = Registro & { resultadoId: string; revisaoEsperada: number };

export const SITUACAO_LABEL: Record<Caso["situacao"], string> = {
  ABERTA: "Aberta", EM_ANALISE: "Em análise", AGUARDANDO: "Aguardando informação",
};
export const SITUACOES = situacaoSchema.options;
export const TEXTO_CONFLITO = "Outra pessoa registrou antes. Recarregue o histórico e confira antes de enviar.";

// ---- Campos ----

export type Campos = { situacao: Situacao; motivo: string; evidencia: string };
export type Erros = { motivo?: string; evidencia?: string };
export const LIMITE = 500;
const CONTROLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff]/;

/** Conta caracteres como o servidor (um emoji é um), não unidades UTF-16 como o maxLength do navegador. */
function erroDoTexto(texto: string): string | undefined {
  const total = [...texto].length;
  if (total > LIMITE) return `Use até ${LIMITE} caracteres. Há ${total}.`;
  return CONTROLE.test(texto) ? "O texto colado tem um caractere invisível que não é aceito. Digite o trecho de novo." : undefined;
}

export function validar(campos: Campos): { registro: Registro } | { erros: Erros } {
  const motivo = campos.motivo.trim();
  const evidencia = campos.evidencia.trim();
  const erros: Erros = {};
  const erroMotivo = motivo === "" ? "Informe o motivo." : erroDoTexto(motivo);
  const erroEvidencia = erroDoTexto(evidencia);
  if (erroMotivo) erros.motivo = erroMotivo;
  if (erroEvidencia) erros.evidencia = erroEvidencia;
  if (erroMotivo || erroEvidencia) return { erros };
  return { registro: { situacao: campos.situacao, motivo, evidencia: evidencia || null } };
}

/**
 * O 409 pode ser do próprio envio: a resposta se perdeu e a pessoa tentou de novo. Vale quando há registro novo desde o
 * que ela via e o último é igual aos campos e da mesma pessoa. O contrato traz só o nome do autor, não o identificador.
 */
export function jaGravado(antes: Caso | undefined, depois: Caso, campos: Campos, autor: string | undefined): boolean {
  const ultimo = depois.eventos.at(-1);
  if (!antes || !ultimo || depois.revisao <= antes.revisao) return false;
  return ultimo.autorNome === autor && ultimo.situacao === campos.situacao && ultimo.motivo.trim() === campos.motivo.trim()
    && (ultimo.evidencia ?? "").trim() === campos.evidencia.trim();
}

/** Só explica antes do envio; o servidor é quem recusa. */
export const motivoSemRegistro = (acessos: readonly { baseCnpj: string; papel: Papel }[], raiz: string): string | undefined =>
  acessos.find((acesso) => acesso.baseCnpj === raiz)?.papel === "LEITURA"
    ? "Seu acesso a esta empresa é somente leitura. Para registrar, peça acesso de Operação a um administrador." : undefined;

// ---- Estado ----

export type Aviso =
  | { kind: "registrado" }
  | { kind: "recarregado" }
  | { kind: "jaGravado" }
  | { kind: "conflito" }
  | { kind: "leitura"; error: ApiError }
  /** 422 do conteúdo: o servidor não diz qual campo, então o erro fica no motivo, que é o obrigatório. */
  | { kind: "campo"; texto: string }
  | { kind: "envio"; error: ApiError; repetir: boolean; restrita: boolean };
export type Estado = { caso?: Caso; fase?: "lendo" | "enviando"; aviso?: Aviso };
export type Acao =
  | { type: "ler" } | { type: "enviar" }
  | { type: "lido"; caso: Caso; gravado?: boolean } | { type: "registrado"; caso: Caso } | { type: "falhou"; aviso: Aviso };

export const INICIAL: Estado = { fase: "lendo" };

export function reduzir(estado: Estado, acao: Acao): Estado {
  switch (acao.type) {
    // O aviso (ex.: conflito) fica na tela até a leitura voltar.
    case "ler": return { ...estado, fase: "lendo" };
    case "enviar": return { caso: estado.caso, fase: "enviando" };
    case "lido":
      if (acao.gravado) return { caso: acao.caso, aviso: { kind: "jaGravado" } };
      return { caso: acao.caso, ...((estado.caso || estado.aviso) && { aviso: { kind: "recarregado" } }) };
    case "registrado": return { caso: acao.caso, aviso: { kind: "registrado" } };
    case "falhou": return { ...(estado.caso && { caso: estado.caso }), aviso: acao.aviso };
  }
}

// ---- Servidor ----

const comoErro = (falha: unknown) => falha instanceof ApiError ? falha : new ApiError(0, "Falha inesperada. Tente novamente.");
const escopo = (raiz: string) => new URLSearchParams({ environment: "demo", baseCnpj: raiz }).toString();

export async function ler({ resultadoId, raiz }: Alvo, signal: AbortSignal): Promise<Acao | undefined> {
  const acao: Acao = await api("GET", `/v1/resultados/${resultadoId}/caso?${escopo(raiz)}`, casoSchema, undefined, signal)
    .then((caso) => ({ type: "lido" as const, caso }), (falha: unknown) =>
      ({ type: "falhou" as const, aviso: { kind: "leitura" as const, error: comoErro(falha) } }));
  return signal.aborted ? undefined : acao;
}

export async function registrar({ raiz }: Alvo, casoId: string, corpo: Corpo, signal: AbortSignal): Promise<Acao | undefined> {
  const acao: Acao = await api("POST", `/v1/casos/${casoId}/eventos?${escopo(raiz)}`, casoSchema, corpo, signal)
    .then((caso) => ({ type: "registrado" as const, caso }), (falha: unknown) =>
      ({ type: "falhou" as const, aviso: avisoDoEnvio(comoErro(falha)) }));
  return signal.aborted ? undefined : acao;
}

function avisoDoEnvio(error: ApiError): Aviso {
  const { status, code, correlationId } = error;
  if (code === "REVISAO_CONFLITANTE") return { kind: "conflito" };
  if (status === 422 && code === "INVALID") {
    return { kind: "campo", texto: "O servidor não aceitou o motivo ou a referência. Confira os dois textos." };
  }
  if (status >= 400 && status < 500) return { kind: "envio", error, repetir: false, restrita: status === 403 };
  // Rede ou servidor: o registro pode ter entrado. Reenviar leva a mesma revisão, então nunca grava duas vezes.
  const texto = `${error.message} O registro pode ter sido gravado. Tentar novamente não grava duas vezes: se ele já entrou, o envio é recusado e basta recarregar o histórico.`;
  return { kind: "envio", error: new ApiError(status, texto, {}, { code, correlationId }), repetir: true, restrita: false };
}
