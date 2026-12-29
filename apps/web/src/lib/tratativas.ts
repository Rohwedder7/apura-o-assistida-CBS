import { z } from "zod";
import { api, ApiError } from "./api.ts";

/**
 * Tratativa de um resultado (SPEC 04D, ADR 022). Lógica pura e testável; o .tsx só dispõe.
 *
 * - A situação e o histórico são do documento e vêm prontos do servidor; a tela nunca os calcula nem os guarda.
 * - O que a pessoa pode registrar também vem pronto (`acoes` e `bloqueio`): nada aqui compara nome, vínculo ou valores.
 * - Cada envio leva a revisão que a pessoa viu. Conflito mantém o texto digitado e pede para recarregar.
 * - Pedido cancelado (outro resultado aberto) devolve undefined: a resposta atrasada não muda a tela.
 */
const money = z.string().regex(/^-?\d+\.\d{2}$/).nullable();
const tipoSchema = z.enum(["ANALISE", "PROPOSTA", "ACEITE", "REABERTURA"]);
const situacaoSchema = z.enum(["EM_ANALISE", "AGUARDANDO", "PROPOSTA", "ACEITA"]);
const bloqueioSchema = z.enum(["PROPRIA_PROPOSTA", "SEM_VINCULO_OPERACAO", "SOMENTE_LEITURA", "VALORES_DIFERENTES", "LIMITE_EVENTOS"]);
const casoSchema = z.object({
  casoId: z.uuid(), situacao: z.enum(["ABERTA", ...situacaoSchema.options]), revisao: z.number().int().nonnegative(),
  eventos: z.array(z.object({
    revisao: z.number().int().positive(), tipo: tipoSchema, proprio: z.boolean(), situacao: situacaoSchema, motivo: z.string(), evidencia: z.string().nullable(),
    autorNome: z.string(), ocorridoEm: z.string(), resultadoId: z.uuid(), runId: z.uuid(), rfb: money, sap: money, delta: money,
  })),
  acoes: z.array(tipoSchema), bloqueio: bloqueioSchema.nullable(), valoresDiferentesDoAceite: z.boolean(),
}).refine((caso) => caso.revisao === caso.eventos.length);

export type Caso = z.infer<typeof casoSchema>;
export type Alvo = { resultadoId: string; raiz: string };
export type Registro = { tipo: z.infer<typeof tipoSchema>; situacao?: "EM_ANALISE" | "AGUARDANDO"; motivo: string; evidencia: string | null };
export type Corpo = Registro & { resultadoId: string; revisaoEsperada: number };

export const SITUACAO_LABEL: Record<Caso["situacao"], string> = {
  ABERTA: "Aberta", EM_ANALISE: "Em análise", AGUARDANDO: "Aguardando informação", PROPOSTA: "Aguardando aceite",
  ACEITA: "Justificativa aceita",
};
export const BLOQUEIO_TEXTO: Record<z.infer<typeof bloqueioSchema>, string> = {
  PROPRIA_PROPOSTA: "Você propôs esta justificativa. O aceite precisa ser de outra pessoa com acesso de Operação a esta empresa.",
  SEM_VINCULO_OPERACAO: "Para aceitar ou reabrir, é preciso ter acesso de Operação concedido nesta empresa. Peça a um administrador.",
  SOMENTE_LEITURA: "Seu acesso a esta empresa é somente leitura. Para registrar, peça acesso de Operação a um administrador.",
  VALORES_DIFERENTES: "Os valores desta execução são diferentes dos citados na proposta. Registre Em análise e proponha de novo.",
  LIMITE_EVENTOS: "Este documento atingiu o limite de 200 registros de tratativa.",
};
export const TEXTO_ACEITA = "Justificativa aceita. O valor calculado e a diferença continuam os mesmos.";
export const TEXTO_VALORES_DIFERENTES = "Os valores desta execução são diferentes dos aceitos. Confira se a justificativa ainda vale.";
export const TEXTO_CONFLITO = "Outra pessoa registrou antes. Recarregue o histórico e confira antes de enviar.";

// ---- O que registrar ----

export type Opcao = "EM_ANALISE" | "AGUARDANDO" | "PROPOSTA" | "ACEITE" | "REABERTURA";
/** `campo` é o rótulo do texto, no formulário e no histórico; `vazio`, o erro de quem não o preencheu. */
export const OPCOES: Record<Opcao, { label: string; campo: string; vazio: string; envio: Pick<Registro, "tipo" | "situacao"> }> = {
  EM_ANALISE: { label: "Em análise", campo: "Motivo", vazio: "Informe o motivo.", envio: { tipo: "ANALISE", situacao: "EM_ANALISE" } },
  AGUARDANDO: { label: "Aguardando informação", campo: "Motivo", vazio: "Informe o motivo.", envio: { tipo: "ANALISE", situacao: "AGUARDANDO" } },
  PROPOSTA: { label: "Propor justificativa", campo: "Justificativa", vazio: "Informe a justificativa.", envio: { tipo: "PROPOSTA" } },
  ACEITE: { label: "Aceitar justificativa", campo: "Parecer do revisor", vazio: "Informe o parecer.", envio: { tipo: "ACEITE" } },
  REABERTURA: { label: "Reabrir a tratativa", campo: "Motivo da reabertura", vazio: "Informe o motivo da reabertura.", envio: { tipo: "REABERTURA" } },
};

export const opcoesDe = (caso: Caso): Opcao[] =>
  (Object.keys(OPCOES) as Opcao[]).filter((opcao) => caso.acoes.includes(OPCOES[opcao].envio.tipo));

/** Vazio = a pessoa precisa escolher: decisão pendente, ou a escolha dela deixou de valer depois de recarregar. */
export function opcaoAtual(caso: Caso, escolha: Opcao | undefined): Opcao | "" {
  const opcoes = opcoesDe(caso);
  if (escolha) return opcoes.includes(escolha) ? escolha : "";
  if (caso.situacao === "PROPOSTA") return "";
  return opcoes.find((opcao) => opcao === caso.situacao) ?? opcoes[0] ?? "";
}

// ---- Campos ----

export type Campos = { opcao: Opcao | ""; motivo: string; evidencia: string };
export type Erros = { opcao?: string; motivo?: string; evidencia?: string };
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
  const opcao = campos.opcao;
  const erroMotivo = motivo === "" ? OPCOES[opcao || "EM_ANALISE"].vazio : erroDoTexto(motivo);
  const erroEvidencia = opcao === "PROPOSTA" && evidencia === "" ? "Informe a referência da evidência." : erroDoTexto(evidencia);
  if (!opcao) erros.opcao = "Escolha o que registrar.";
  if (erroMotivo) erros.motivo = erroMotivo;
  if (erroEvidencia) erros.evidencia = erroEvidencia;
  if (!opcao || erroMotivo || erroEvidencia) return { erros };
  return { registro: { ...OPCOES[opcao].envio, motivo, evidencia: evidencia || null } };
}

/**
 * O 409 pode ser do próprio envio: a resposta se perdeu e a pessoa tentou de novo. Vale quando há registro novo desde o
 * que ela via e o último é dela e igual aos campos.
 */
export function jaGravado(antes: Caso | undefined, depois: Caso, campos: Campos): boolean {
  const ultimo = depois.eventos.at(-1);
  if (!antes || !ultimo || !campos.opcao || depois.revisao <= antes.revisao) return false;
  const { tipo, situacao } = OPCOES[campos.opcao].envio;
  return ultimo.proprio && ultimo.tipo === tipo && (!situacao || ultimo.situacao === situacao) && ultimo.motivo.trim() === campos.motivo.trim()
    && (ultimo.evidencia ?? "").trim() === campos.evidencia.trim();
}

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
  // Só FORBIDDEN se resolve com acesso de Operação; as recusas da decisão trazem a própria explicação.
  if (status >= 400 && status < 500) return { kind: "envio", error, repetir: false, restrita: code === "FORBIDDEN" };
  // Rede ou servidor: o registro pode ter entrado. Reenviar leva a mesma revisão, então nunca grava duas vezes.
  const texto = `${error.message} O registro pode ter sido gravado. Tentar novamente não grava duas vezes: se ele já entrou, o envio é recusado e basta recarregar o histórico.`;
  return { kind: "envio", error: new ApiError(status, texto, {}, { code, correlationId }), repetir: true, restrita: false };
}
