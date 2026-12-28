import { z } from "zod";
import { api, ApiError, type Papel } from "./api.ts";
import { createRunGravado, type CorpoGravado, scopeOfRun } from "./conciliacoes.ts";
import { formatInstant } from "./coverage.ts";
import { formatPa } from "./demo.ts";
import { isPa, isRaiz, type RunScope } from "./url-state.ts";

export type { CorpoGravado };

/**
 * Criação do run de dados gravados pela tela (SPEC 04A-2b.3, ADR 012). Lógica pura e testável; o .tsx só dispõe.
 *
 * - O corte é congelado antes do envio: em branco, a tela lê o relógio do servidor (`cortando`) e só então envia
 *   (`enviando`, com o corpo completo). Repetir um envio que falhou reusa o mesmo corpo; como a idempotência é por
 *   conteúdo, o servidor devolve a execução que talvez já tenha gravado.
 * - Raiz, PA e corte são texto. O corte digitado é horário de Brasília e segue com -03:00 (sem horário de verão desde
 *   2020, primeiro ano aceito). Corte futuro é recusado só pelo servidor, que tem o relógio que vale.
 */

export type PedidoGravado = { raiz: string; pa: string; corte?: string };

export type EnvioGravado =
  | { kind: "idle" }
  | { kind: "cortando"; pedido: PedidoGravado }
  | { kind: "enviando"; body: CorpoGravado }
  /** Sem `body`, a falha foi na leitura do corte: nada foi enviado. */
  | { kind: "falha"; pedido: PedidoGravado; body?: CorpoGravado; error: ApiError }
  /** `corte` é o que o servidor registrou; `run` e `scope` levam a tela à execução. */
  | { kind: "pronto"; created: boolean; corte: string; run: string; scope: RunScope };
type Estado<K extends EnvioGravado["kind"]> = Extract<EnvioGravado, { kind: K }>;
export type EnvioEmCurso = Estado<"cortando" | "enviando">;
export type EnvioFalho = Estado<"falha">;

// ---- Campos ----

export type CamposGravado = { raiz: string; pa: string; corte: string; corteIncompleto: boolean };
export type ErrosGravado = { raiz?: string; pa?: string; corte?: string };

const normalizarRaiz = (value: string) => value.trim().toUpperCase();

/** `MM/AAAA` para `AAAA-MM`; o formato aceito é o mesmo da URL. */
function lerPa(value: string): string | undefined {
  const [, mes, ano] = /^(\d{2})\/(\d{4})$/.exec(value.trim()) ?? [];
  const pa = `${ano}-${mes}`;
  return isPa(pa) ? pa : undefined;
}

const DATA_HORA = /^20[2-9]\d-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/** A ida e volta por Date só confere se o instante existe: 31/02 viraria outro dia e é recusado. */
function lerCorteDigitado(value: string): string | undefined {
  if (!DATA_HORA.test(value)) return undefined;
  const completo = value.length === 16 ? `${value}:00` : value;
  const instante = new Date(`${completo}Z`);
  return !Number.isNaN(instante.getTime()) && instante.toISOString().startsWith(completo) ? `${completo}-03:00` : undefined;
}

/** `corteIncompleto` é o `validity.badInput` do campo: data pela metade chega como texto vazio e não pode virar "agora". */
export function validarCampos({ raiz, pa, corte, corteIncompleto }: CamposGravado): { pedido: PedidoGravado } | { erros: ErrosGravado } {
  const raizLida = normalizarRaiz(raiz);
  const paLido = lerPa(pa);
  const emBranco = corte === "" && !corteIncompleto;
  const corteLido = lerCorteDigitado(corte);
  const erros: ErrosGravado = {};
  if (!isRaiz(raizLida)) erros.raiz = "Informe os 8 caracteres da raiz.";
  if (!paLido) erros.pa = "Informe o período como MM/AAAA.";
  if (!emBranco && !corteLido) erros.corte = "Preencha a data e a hora completas ou deixe o campo em branco.";
  if (!paLido || erros.raiz || erros.corte) return { erros };
  return { pedido: { raiz: raizLida, pa: paLido, ...(corteLido && { corte: corteLido }) } };
}

/** Só explica antes do envio; o servidor é quem recusa. */
export const motivoSemExecucao = (acessos: readonly { baseCnpj: string; papel: Papel }[], raiz: string): string | undefined =>
  acessos.find((acesso) => acesso.baseCnpj === normalizarRaiz(raiz))?.papel === "LEITURA"
    ? "Seu acesso a esta empresa é somente leitura. Para criar uma execução, peça acesso de Operação a um administrador." : undefined;

// ---- Estados do envio ----

const corpo = ({ raiz, pa }: PedidoGravado, corte: string): CorpoGravado => ({ environment: "demo", baseCnpj: raiz, pa, corte });

export function iniciar(pedido: PedidoGravado): EnvioEmCurso {
  return pedido.corte === undefined ? { kind: "cortando", pedido } : { kind: "enviando", body: corpo(pedido, pedido.corte) };
}

/** Falhou no envio: o mesmo corpo, com o mesmo corte. Falhou na leitura do corte: lê de novo. */
export const repetir = ({ pedido, body }: EnvioFalho): EnvioEmCurso => body ? { kind: "enviando", body } : { kind: "cortando", pedido };

export const emCurso = (envio: EnvioGravado): envio is EnvioEmCurso => envio.kind === "cortando" || envio.kind === "enviando";

const relogioSchema = z.object({ corte: z.iso.datetime({ offset: true }) });

/** O corte que a cobertura devolve quando não recebe um é o relógio do banco; a consulta não grava nada. */
async function lerCorteDoServidor({ raiz, pa }: PedidoGravado, signal: AbortSignal): Promise<string> {
  const query = new URLSearchParams({ environment: "demo", baseCnpj: raiz, pa, metrica: "DEBITO_APURADO" });
  return (await api("GET", `/v1/cobertura?${query}`, relogioSchema, undefined, signal)).corte;
}

/** Executa o estado em curso e devolve o próximo. Cancelado, não devolve nada: a resposta tardia é ignorada. */
export async function avancar(estado: EnvioEmCurso, signal: AbortSignal): Promise<EnvioGravado | undefined> {
  let proximo: EnvioGravado;
  try {
    if (estado.kind === "cortando") {
      proximo = { kind: "enviando", body: corpo(estado.pedido, await lerCorteDoServidor(estado.pedido, signal)) };
    } else {
      const { created, runId, manifesto } = await createRunGravado(estado.body, signal);
      proximo = { kind: "pronto", created, corte: manifesto.corte, run: runId, scope: scopeOfRun(manifesto.escopo) };
    }
  } catch (failure) {
    const error = failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");
    proximo = estado.kind === "cortando" ? { kind: "falha", pedido: estado.pedido, error }
      : { kind: "falha", pedido: { raiz: estado.body.baseCnpj, pa: estado.body.pa, corte: estado.body.corte }, body: estado.body, error };
  }
  return signal.aborted ? undefined : proximo;
}

// ---- Textos ----

export const textoPronto = ({ created, corte }: Estado<"pronto">): string => created
  ? `Execução registrada com o corte de ${formatInstant(corte)} (horário de Brasília). As premissas são provisórias, sem aprovação fiscal.`
  : "Já existia uma execução com este corte e estes dados. Ela foi aberta e nada novo foi gravado.";

/** O que foi tentado, mesmo que os campos já tenham mudado. */
export const tentativa = ({ pedido }: EnvioFalho): string =>
  `Tentativa: raiz ${pedido.raiz}, PA ${formatPa(pedido.pa)}, corte ${pedido.corte === undefined ? "em branco" : formatInstant(pedido.corte)}.`;

export type LinkRecusa = { to: string; rotulo: string };
/** `erro` leva o texto da tela com o protocolo do servidor. `restrita` = 403. `repetir` nunca vale para 4xx. */
export type Recusa = { titulo: string; erro: ApiError; links: LinkRecusa[]; restrita: boolean; repetir: boolean };
type Texto = { titulo: string; texto: string; links?: LinkRecusa[] };

const IMPORTACAO: LinkRecusa = { to: "/importacoes", rotulo: "Importação SAP" };
const SINCRONIZACAO: LinkRecusa = { to: "/sincronizacoes", rotulo: "Sincronização" };
const SEM_DADOS: Texto = {
  titulo: "Sem dados para conciliar",
  texto: "Não há débito apurado gravado para esta matriz, período e corte. Confira a raiz e o PA. Se os dados acabaram de entrar, crie de novo com o corte em branco.",
  links: [SINCRONIZACAO, IMPORTACAO],
};
const FALHOU = "Não foi possível criar a execução";
const NADA_GRAVADO = "Nada foi gravado.";
const NAO_REPITA = "Repetir não resolve. Fale com o administrador.";

/** Recusas por código. As que partem do texto do servidor só acrescentam o que fazer. */
const POR_CODIGO: Record<string, (error: ApiError) => Texto> = {
  SEM_DADOS: () => SEM_DADOS,
  ESCOPO_SEM_SINCRONIZACAO: () => SEM_DADOS,
  CORTE_NO_FUTURO: () => ({
    titulo: "Corte no futuro",
    texto: "O corte informado está no futuro. Informe um horário já passado, em horário de Brasília, ou deixe o campo em branco.",
  }),
  CHAVE_NAO_COMPARAVEL: ({ message, quantidade }) => ({
    titulo: "Chaves que não podem ser comparadas",
    texto: quantidade === undefined ? message : `${message} Documentos com chave fora do padrão: ${quantidade}.`,
  }),
  CONFLITO_VERSAO: ({ message }) => ({
    titulo: "Versões em conflito na Receita", texto: `${message} Um corte anterior ao conflito pode ser conciliado.`,
  }),
  LAYOUTS_SAP_MULTIPLOS: ({ message }) => ({
    titulo: "Lotes SAP de modelos diferentes", texto: `${message} Substitua os lotes do período para que usem um só modelo.`, links: [IMPORTACAO],
  }),
  EVIDENCIA_TRUNCADA: ({ message }) => ({ titulo: "Período grande demais para conciliar", texto: `${message} ${NAO_REPITA}` }),
  ACIMA_DO_LIMITE: ({ message }) => ({ titulo: "Período acima do limite", texto: `${message} ${NAO_REPITA}` }),
  AMBIENTE_NAO_SUPORTADO: ({ message }) => ({ titulo: "Ambiente indisponível", texto: message }),
  // O texto do servidor para raiz fora do vínculo fala em job; aqui ele confundiria.
  NOT_FOUND: () => ({
    titulo: "Raiz não disponível para você",
    texto: `Não há acesso a esta raiz de CNPJ, ou ela não existe. Confira a raiz ou peça acesso a um administrador. ${NADA_GRAVADO}`,
  }),
  RUN_CONFLICT: ({ message }) => ({ titulo: "Resultado divergente para a mesma entrada", texto: message }),
  INVALID: () => ({ titulo: "Dados recusados", texto: "O servidor não aceitou a raiz, o PA ou o corte. Confira os campos." }),
};

/** Rede e servidor: o que dizer depende de já haver um corpo enviado. */
function textoDaFalha({ status, message }: ApiError, enviado: boolean): Texto {
  if (status === 502 || status === 504) {
    return {
      titulo: "O servidor demorou a responder",
      texto: enviado ? "A execução pode ter sido gravada. Tentar novamente usa o mesmo corte e não cria outra. Se voltar a falhar, avise o suporte."
        : `Se voltar a falhar, avise o suporte. ${NADA_GRAVADO}`,
    };
  }
  const titulo = status === 0 ? "Sem resposta do servidor" : FALHOU;
  if (!enviado) return { titulo, texto: `${message} ${NADA_GRAVADO}` };
  // 2xx que a tela não entende: a gravação pode ter ocorrido e repetir daria a mesma resposta.
  return { titulo, texto: `${message} ${status >= 200 && status < 300 ? "A execução pode ter sido gravada." : "Tentar novamente usa o mesmo corte."}` };
}

function textoDaRecusa(error: ApiError, enviado: boolean): Texto {
  if (error.status < 400 || error.status >= 500) return textoDaFalha(error, enviado);
  if (error.status === 403) {
    return {
      titulo: "Execução não permitida para o seu perfil",
      texto: "Seu acesso não permite criar execuções nesta raiz. Peça acesso de Operação a um administrador.",
    };
  }
  return POR_CODIGO[error.code ?? ""]?.(error) ?? { titulo: FALHOU, texto: error.message };
}

const PODE_REPETIR = new Set([0, 500, 502, 503, 504]);

export function recusa({ error, body }: EnvioFalho): Recusa {
  const { status, code, correlationId, retryable } = error;
  const { titulo, texto, links = [] } = textoDaRecusa(error, body !== undefined);
  return {
    titulo, links, restrita: status === 403, repetir: PODE_REPETIR.has(status) || (status > 500 && retryable === true),
    erro: new ApiError(status, texto, {}, { code, correlationId }),
  };
}
