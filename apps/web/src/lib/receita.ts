import { z } from "zod";
import { api, ApiError } from "./api.ts";

/**
 * SPEC 06D/06E · credencial da Receita no cofre, teste de conexão e consulta real no ambiente da implantação (Produção
 * Restrita/QAS por padrão; Produção só por escolha explícita no servidor). Só /api na mesma origem.
 * O navegador nunca envia ambiente nem referência da credencial; o client_secret só vai no PUT e é descartado da tela
 * logo depois. Raiz e CNPJ são sempre texto.
 */

export const POLL_MS = 15_000;
export const REAL_FEEDS = ["DEBITOS", "CREDITOS"] as const;
export type RealFeed = (typeof REAL_FEEDS)[number];
export const REAL_FEED_LABEL: Record<RealFeed, string> = { DEBITOS: "Débitos", CREDITOS: "Créditos" };
const FEED_LABEL: Record<string, string> = { ...REAL_FEED_LABEL, PAGAMENTOS: "Pagamentos", RECOLHIMENTOS: "Recolhimentos" };
export const feedLabel = (feed: string) => FEED_LABEL[feed] ?? feed;
const SITUACAO_LABEL: Record<string, string> = {
  SOLICITADA: "Solicitada", ABRINDO: "Abrindo", COTA_ESGOTADA: "Cota esgotada", ABERTURA_INCERTA: "Abertura incerta",
  PENDENTE: "Pendente", EM_PROCESSAMENTO: "Em processamento", CONCLUIDA: "Concluída", ERRO: "Erro", EXPIRADA: "Expirada",
};
/** Rótulo em pt-BR da situação; estado novo do servidor aparece como veio (nunca some). */
export const situacaoLabel = (situacao: string) => SITUACAO_LABEL[situacao] ?? situacao;

export const cofreLabel = {
  OK: "Disponível", NAO_CONFIGURADO: "Não configurado", SELADO: "Selado", INDISPONIVEL: "Indisponível",
} as const;
export const AMBIENTES_REAIS = ["homologacao", "producao"] as const;
export type AmbienteReal = (typeof AMBIENTES_REAIS)[number];
type AmbienteInfo = { nome: string; selo: string; tom: "info" | "warning" | "neutral"; descricao: string; curto: string };
const AMBIENTE_INFO: Record<AmbienteReal, AmbienteInfo> = {
  homologacao: { nome: "Produção Restrita (QAS)", curto: "Produção Restrita", tom: "info",
    selo: "Produção Restrita (QAS) · ambiente de testes da Receita",
    descricao: "Ambiente de testes da Receita Federal (Produção Restrita). Os dados retornados são de teste." },
  producao: { nome: "Produção", curto: "produção", tom: "warning", selo: "Produção · dados reais",
    descricao: "Ambiente de produção da Receita Federal. Os dados retornados são reais." },
};
const SEM_AMBIENTE: AmbienteInfo = { nome: "Ambiente não definido", curto: "ambiente não definido", tom: "neutral",
  selo: "Ambiente não definido", descricao: "O servidor não informou um ambiente da Receita válido; nada pode ser enviado." };
/** Rótulos do ambiente ativo informado pelo servidor (nunca escolhido no navegador). */
export const ambienteReal = (ambiente: AmbienteReal | null | undefined): AmbienteInfo =>
  ambiente ? AMBIENTE_INFO[ambiente] : SEM_AMBIENTE;

export const statusSchema = z.object({
  modoReal: z.boolean(), ambiente: z.enum(AMBIENTES_REAIS).nullable(), cofre: z.enum(["OK", "NAO_CONFIGURADO", "SELADO", "INDISPONIVEL"]),
  downloadHostConfigurado: z.boolean(), aberturasPorDia: z.number().int(), tokensPorHora: z.number().int(),
});
export type RfbStatus = z.infer<typeof statusSchema>;

export const credentialSchema = z.object({
  situacao: z.enum(["SEM", "ATIVA"]), clientIdFinal: z.string().max(4).nullable(), atualizadaEm: z.string().nullable(),
});
export type Credential = z.infer<typeof credentialSchema>;

export const testCreatedSchema = z.object({ testeId: z.string().min(1), correlationId: z.string() });
export const testSchema = z.object({
  testeId: z.string(), estado: z.enum(["AGUARDANDO", "OK", "FALHOU", "EXPIRADO"]), codigo: z.string().nullable(),
  mensagem: z.string().nullable(), httpStatus: z.number().int().nullable(), erroOauth: z.string().nullable(),
  criadoEm: z.string(), em: z.string().nullable(),
});
export type ConnectionTest = z.infer<typeof testSchema>;

const erroSchema = z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }).nullable();
export const consultaSchema = z.object({
  jobId: z.string(), feed: z.string(), situacao: z.string(), terminal: z.boolean(),
  tiquete: z.string().nullable().optional(), solicitadaEm: z.string().nullable().optional(), atualizadaEm: z.string(),
  concluidaEm: z.string().nullable(), tentativas: z.number().int().nullable(),
  ingestao: z.object({ estado: z.string(), loteId: z.string().nullable(), proximaTentativaEm: z.string().nullable() }),
  aguardandoHost: z.boolean(), downloadHost: z.string().nullable(), prazoDownloadAte: z.string().nullable(),
  erro: erroSchema, simulated: z.boolean(),
});
export type Consulta = z.infer<typeof consultaSchema>;
export const pageSchema = z.object({ itens: z.array(consultaSchema), proximo: z.string().nullable(), correlationId: z.string() });
export const queryCreatedSchema = z.object({
  jobId: z.string().min(1), situacao: z.string(), reused: z.boolean(), correlationId: z.string(),
});

// ---- Validação local (o servidor revalida; nada é ecoado) ----

const VISIBLE_ASCII = /^[!-~]+$/;
export function validateCredential(clientId: string, secret: string): Record<"clientId" | "clientSecret", string | undefined> {
  let id: string | undefined;
  if (!clientId) id = "Informe o client_id.";
  else if (clientId.length > 512) id = "O client_id tem no máximo 512 caracteres.";
  else if (!VISIBLE_ASCII.test(clientId)) id = "O client_id não pode ter espaços nem acentos.";
  let secretError: string | undefined;
  if (!secret) secretError = "Informe o client_secret.";
  else if (secret.length > 512) secretError = "O client_secret tem no máximo 512 caracteres.";
  else if (secret !== secret.trim()) secretError = "Remova espaços no início ou no fim.";
  return { clientId: id, clientSecret: secretError };
}

/** Raiz = 8 primeiros caracteres do CNPJ (texto; zero à esquerda é significativo). */
export function rootOf(cnpj: string): string { return cnpj.slice(0, 8); }
export function isNumericRoot(root: string): boolean { return /^[0-9]{8}$/.test(root); }
export function confirmationMatches(typed: string, root: string): boolean { return typed.trim() === root; }

// ---- Chamadas ----

export const fetchStatus = (signal?: AbortSignal) => api("GET", "/v1/rfb/status", statusSchema, undefined, signal);
export const fetchCredential = (companyId: string, signal?: AbortSignal) =>
  api("GET", `/v1/rfb/empresas/${companyId}/credencial`, credentialSchema, undefined, signal);
export const saveCredential = (companyId: string, clientId: string, clientSecret: string) =>
  api("PUT", `/v1/rfb/empresas/${companyId}/credencial`, credentialSchema, { clientId, clientSecret });
export const revokeCredential = (companyId: string) =>
  api("DELETE", `/v1/rfb/empresas/${companyId}/credencial`, z.undefined());
export const startTest = (companyId: string, confirmacaoRaiz: string, key: string) =>
  api("POST", `/v1/rfb/empresas/${companyId}/teste-conexao`, testCreatedSchema, { confirmacaoRaiz }, undefined,
    { "Idempotency-Key": key });
export const fetchTest = (companyId: string, testeId: string, signal?: AbortSignal) =>
  api("GET", `/v1/rfb/empresas/${companyId}/teste-conexao/${testeId}`, testSchema, undefined, signal);
export const createQuery = (companyId: string, feed: RealFeed, confirmacaoRaiz: string, key: string) =>
  api("POST", "/v1/rfb/consultas", queryCreatedSchema, { companyId, feed, confirmacaoRaiz }, undefined,
    { "Idempotency-Key": key });
export const listQueries = (companyId: string, signal?: AbortSignal) =>
  api("GET", `/v1/rfb/consultas?companyId=${encodeURIComponent(companyId)}`, pageSchema, undefined, signal);

// ---- Classificação para a tela (ícone + palavra; nunca só cor) ----

export type Phase = "andamento" | "sucesso" | "falha" | "incerta" | "aguardando";
export type Classified = { phase: Phase; label: string; description: string };

export function classifyQuery(item: Consulta, ambiente?: AmbienteReal | null): Classified {
  if (item.aguardandoHost) {
    return { phase: "aguardando", label: "Aguardando host",
      description: "A Receita concluiu, mas o host do arquivo não está confirmado na configuração. Nada foi baixado." };
  }
  if (item.ingestao.estado === "PROMOVIDA") {
    return { phase: "sucesso", label: "Arquivo gravado", description: `Arquivo baixado e gravado no banco (${ambienteReal(ambiente).nome}). Veja em Relatórios.` };
  }
  if (item.situacao === "ABERTURA_INCERTA") {
    return { phase: "incerta", label: "Abertura incerta",
      description: "Não foi possível confirmar se a Receita aceitou. Não será repetida automaticamente; não solicite de novo sem conferir." };
  }
  if (item.erro || ["ERRO", "EXPIRADA"].includes(item.situacao) || item.ingestao.estado === "REJEITADA") {
    return { phase: "falha", label: item.situacao === "EXPIRADA" ? "Expirada" : "Não concluída",
      description: item.erro?.message ?? "A consulta não terminou com arquivo gravado." };
  }
  if (item.situacao === "COTA_ESGOTADA") {
    return { phase: "andamento", label: "Cota esgotada", description: "Aguardando a cota da Receita; o worker retoma sozinho." };
  }
  if (item.situacao === "SOLICITADA") {
    return { phase: "andamento", label: "Aguardando worker", description: "Registrada; o worker ainda não enviou à Receita." };
  }
  if (item.situacao === "CONCLUIDA") {
    return { phase: "andamento", label: "Baixando", description: "A Receita concluiu; o arquivo está sendo obtido." };
  }
  return { phase: "andamento", label: "Em processamento", description: "Enviada à Receita; acompanhando a situação." };
}

export function classifyTest(test: ConnectionTest): Classified {
  if (test.estado === "OK") return { phase: "sucesso", label: "Conexão confirmada", description: "A Receita emitiu um token para esta credencial." };
  if (test.estado === "EXPIRADO") {
    return { phase: "falha", label: "Confirmação expirada", description: "O worker não começou em 15 minutos; nada foi enviado à Receita." };
  }
  if (test.estado === "FALHOU") {
    const detail = [test.httpStatus ? `HTTP ${test.httpStatus}` : null, test.erroOauth ? `erro ${test.erroOauth}` : null]
      .filter(Boolean).join(" · ");
    return { phase: "falha", label: "Falhou", description: `${test.mensagem ?? "A Receita não emitiu o token."}${detail ? ` (${detail})` : ""}` };
  }
  return { phase: "andamento", label: "Aguardando worker", description: "O pedido de token está na fila do worker." };
}

/** Recusas com explicação própria na tela; o resto usa a mensagem do servidor com o protocolo. */
export function refusal(error: ApiError): { title: string; text: string } | undefined {
  switch (error.code) {
    case "MODO_REAL_DESLIGADO": return { title: "Modo real desligado", text: "Esta instalação não está com o modo real ligado. Veja docs/CONEXAO-RFB.md." };
    case "COFRE_INDISPONIVEL": return { title: "Cofre indisponível", text: "O cofre está parado ou selado. Nada foi gravado; tente de novo depois." };
    case "QUOTA_EXHAUSTED": return { title: "Cota esgotada", text: error.message };
    case "SEM_CREDENCIAL": return { title: "Sem credencial", text: "Cadastre a credencial desta empresa em Configurações › Credenciais da Receita." };
    case "CONFIRMACAO_DIVERGENTE": return { title: "Raiz não confere", text: error.message };
    case "RAIZ_NAO_SUPORTADA_RFB": return { title: "Raiz não suportada", text: error.message };
    default: return undefined;
  }
}

export const isActive = (items: Consulta[]) => items.some((item) => !item.terminal || item.aguardandoHost
  || (item.situacao === "CONCLUIDA" && !["PROMOVIDA", "REJEITADA"].includes(item.ingestao.estado)));

export const newKey = () => crypto.randomUUID();
