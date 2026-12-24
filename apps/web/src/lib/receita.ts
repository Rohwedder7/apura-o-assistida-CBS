import { z } from "zod";
import { api, ApiError } from "./api.ts";

/**
 * SPEC 06D/06E/06F · credencial da Receita no cofre (uma por ambiente), teste de conexão e consulta real no ambiente
 * ativo da configuração (QAS/PRD, escolhido pelo administrador em Conexão com a Receita). Só /api na mesma origem.
 * Teste e consulta enviam a versão da configuração que a tela mostrou (o servidor recusa com 409 se ela mudou); nunca
 * enviam a referência da credencial. O client_secret só vai no PUT e é descartado da tela logo depois. Raiz e CNPJ são
 * sempre texto.
 */

export const POLL_MS = 15_000;
/** SPEC 06I: os quatro feeds do contrato, na ordem da visão APIs. DARF não é consulta e fica fora. */
export const REAL_FEEDS = ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"] as const;
export type RealFeed = (typeof REAL_FEEDS)[number];
export const REAL_FEED_LABEL: Record<RealFeed, string> = {
  DEBITOS: "Débitos", CREDITOS: "Créditos", PAGAMENTOS: "Pagamentos", RECOLHIMENTOS: "Recolhimentos",
};
const FEED_LABEL: Record<string, string> = REAL_FEED_LABEL;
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

export type Sigla = "QAS" | "PRD";
export const SIGLA: Record<AmbienteReal, Sigla> = { homologacao: "QAS", producao: "PRD" };
const ambienteSchema = z.enum(AMBIENTES_REAIS);
const siglaSchema = z.enum(["QAS", "PRD"]);
const versaoSchema = z.number().int().min(1).max(2_147_483_647);

export const statusSchema = z.object({
  modoReal: z.boolean(), ambiente: ambienteSchema.nullable(), cofre: z.enum(["OK", "NAO_CONFIGURADO", "SELADO", "INDISPONIVEL"]),
  downloadHostConfigurado: z.boolean(), aberturasPorDia: z.number().int(), tokensPorHora: z.number().int(),
  // SPEC 06F-2: versão vigente da configuração; nula = configuração ilegível (modo real desligado).
  versaoConfiguracao: versaoSchema.nullable(),
});
export type RfbStatus = z.infer<typeof statusSchema>;

export const credentialSchema = z.object({
  ambiente: ambienteSchema, sigla: siglaSchema,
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
  // registros: quantidade do arquivo gravado; nula ou ausente = desconhecida (nunca 0).
  ingestao: z.object({ estado: z.string(), loteId: z.string().nullable(), proximaTentativaEm: z.string().nullable(),
    registros: z.number().int().nonnegative().nullable().optional() }),
  aguardandoHost: z.boolean(), downloadHost: z.string().nullable(), prazoDownloadAte: z.string().nullable(),
  erro: erroSchema, simulated: z.boolean(),
});
export type Consulta = z.infer<typeof consultaSchema>;
export const pageSchema = z.object({ itens: z.array(consultaSchema), proximo: z.string().nullable(), correlationId: z.string() });
export const queryCreatedSchema = z.object({
  jobId: z.string().min(1), situacao: z.string(), reused: z.boolean(), correlationId: z.string(),
});

// ---- Configuração da Receita (SPEC 06F-2; versões imutáveis no banco) ----

const hostObservadoSchema = z.object({
  host: z.string().min(1).max(253), autorizado: z.boolean(), autorizavel: z.boolean(), aguardando: z.number().int().min(0),
});
export type HostObservado = z.infer<typeof hostObservadoSchema>;
const enderecosSchema = z.object({
  sigla: siglaSchema, caminhoApi: z.string(), caminhoToken: z.string(), urlApi: z.string(), urlToken: z.string(),
  hostsDownload: z.array(z.string()), padrao: z.object({ caminhoApi: z.string(), caminhoToken: z.string() }),
  hostsObservados: z.array(hostObservadoSchema).nullable(),
});
export type Enderecos = z.infer<typeof enderecosSchema>;
export const configuracaoSchema = z.object({
  versao: versaoSchema, ambiente: ambienteSchema, sigla: siglaSchema, alteradaEm: z.string().nullable(),
  ambientes: z.object({ homologacao: enderecosSchema, producao: enderecosSchema }),
  pendentes: z.object({ homologacao: z.number().int().min(0), producao: z.number().int().min(0) }).nullable(),
});
export type Configuracao = z.infer<typeof configuracaoSchema>;
export const trocaSchema = configuracaoSchema.extend({ alterada: z.boolean() });
export type Troca = z.infer<typeof trocaSchema>;
export const ALTERACOES = ["SEED", "AMBIENTE", "ENDERECOS", "HOST_AUTORIZADO", "HOST_REVOGADO"] as const;
export type Alteracao = (typeof ALTERACOES)[number];
const historicoItemSchema = z.object({
  versao: versaoSchema, alteradaEm: z.iso.datetime({ offset: true }), alteracao: z.enum(ALTERACOES), ambiente: ambienteSchema,
  sujeitoAmbiente: ambienteSchema.nullable(), sujeitoHost: z.string().max(253).nullable(), autor: z.string().max(200).nullable(),
});
export type HistoricoItem = z.infer<typeof historicoItemSchema>;
export const historicoSchema = z.object({ itens: z.array(historicoItemSchema), proximo: versaoSchema.nullable() });
export type Historico = z.infer<typeof historicoSchema>;

/** Mesmas regras do servidor (rfb_config.py), só para orientar antes de enviar; o servidor revalida (422). */
const API_PATH: Record<AmbienteReal, RegExp> = {
  homologacao: /^\/prr-apuracao-cbs\/v[1-9][0-9]?$/, producao: /^\/apuracao-cbs\/v[1-9][0-9]?$/,
};
const TOKEN_PATH = /^(\/[a-z0-9-]{1,32}){0,3}\/token$/;
export function validatePaths(ambiente: AmbienteReal, caminhoApi: string, caminhoToken: string): { caminhoApi?: string; caminhoToken?: string } {
  const errors: { caminhoApi?: string; caminhoToken?: string } = {};
  if (!API_PATH[ambiente].test(caminhoApi)) {
    errors.caminhoApi = ambiente === "homologacao"
      ? "Use /prr-apuracao-cbs/v seguido da versão (1 a 99), sem host nem barra final."
      : "Use /apuracao-cbs/v seguido da versão (1 a 99), sem host nem barra final.";
  }
  if (!TOKEN_PATH.test(caminhoToken)) {
    errors.caminhoToken = "Use até três trechos em minúsculas, números ou hífen, terminando em /token (ex.: /token).";
  }
  return errors;
}

/** Origem fixa lida da própria URL que o servidor montou (o navegador não guarda nem escolhe host). */
export function originOf(url: string): string {
  try { return new URL(url).origin; } catch { return ""; }
}

export function isVersionConflict(error: ApiError | undefined): boolean {
  return error?.status === 409 && (error.code === "AMBIENTE_ALTERADO" || error.code === "CONFIG_DESATUALIZADA");
}

export function pendingText(count: number | null | undefined, sigla: Sigla): string {
  if (count === null || count === undefined) return `Não foi possível contar os pedidos pendentes agora; eles continuam em ${sigla}.`;
  if (count === 0) return `Nenhum pedido pendente em ${sigla}.`;
  if (count === 1) return `1 pedido pendente (consulta ou teste) continua em ${sigla}.`;
  return `${count} pedidos pendentes (consultas ou testes) continuam em ${sigla}.`;
}

export function waitingText(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count === 1 ? "1 consulta aguardando" : `${count} consultas aguardando`;
}

const ALTERACAO_LABEL: Record<Alteracao, string> = {
  SEED: "Configuração inicial", AMBIENTE: "Troca de ambiente", ENDERECOS: "Endereços alterados",
  HOST_AUTORIZADO: "Host autorizado", HOST_REVOGADO: "Host revogado",
};
export const alteracaoLabel = (alteracao: Alteracao) => ALTERACAO_LABEL[alteracao];
export function historyDetail(item: HistoricoItem): string {
  const parts = [item.sujeitoAmbiente ? SIGLA[item.sujeitoAmbiente] : null, item.sujeitoHost].filter(Boolean);
  return parts.length ? parts.join(" · ") : "—";
}

// ---- Selo da topbar (só ADMIN; o servidor recusa OPERADOR) ----

export const RFB_CONFIG_CHANGED = "cbs:rfb-config-alterada";
/** Avisa o selo (e quem mais escutar) que a configuração mudou nesta aba; ele relê /status. */
export const notifyRfbConfigChanged = () => window.dispatchEvent(new Event(RFB_CONFIG_CHANGED));
/** 409 de configuração: relê o /status da tela e avisa o selo, que também relê. */
export const staleRefresh = (retry: () => void) => () => { retry(); notifyRfbConfigChanged(); };
const SEAL_PATHS = ["/receita", "/relatorios", "/configuracoes/receita", "/configuracoes/chaves"];
export const showsSeal = (path: string, role: "ADMIN" | "OPERADOR") => role === "ADMIN" && SEAL_PATHS.includes(path);
/** Em /relatorios o "ambiente" dos filtros é outro; o selo ganha nome acessível próprio. */
export const sealGroupLabel = (path: string) => path === "/relatorios" ? "Ambiente ativo da integração" : undefined;
export type Seal = { tom: "info" | "warning" | "neutral"; icone: "qas" | "prd" | "indisponivel"; texto: string; curto: string };
export function rfbSeal(status: RfbStatus | undefined, failed: boolean): Seal | undefined {
  if (failed || (status && status.ambiente === null)) {
    return { tom: "neutral", icone: "indisponivel", texto: "Receita: indisponível", curto: "Indisp." };
  }
  if (!status || status.ambiente === null) return undefined;
  const sigla = SIGLA[status.ambiente];
  const base = status.ambiente === "producao" ? { tom: "warning" as const, icone: "prd" as const } : { tom: "info" as const, icone: "qas" as const };
  return { ...base, texto: `Receita: ${sigla}${status.modoReal ? "" : " · modo real desligado"}`, curto: sigla };
}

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
const credentialPath = (companyId: string, ambiente: AmbienteReal) =>
  `/v1/rfb/empresas/${encodeURIComponent(companyId)}/credenciais/${ambiente}`;
export const fetchCredential = (companyId: string, ambiente: AmbienteReal, signal?: AbortSignal) =>
  api("GET", credentialPath(companyId, ambiente), credentialSchema, undefined, signal);
export const saveCredential = (companyId: string, ambiente: AmbienteReal, clientId: string, clientSecret: string) =>
  api("PUT", credentialPath(companyId, ambiente), credentialSchema, { clientId, clientSecret });
export const revokeCredential = (companyId: string, ambiente: AmbienteReal) =>
  api("DELETE", credentialPath(companyId, ambiente), z.undefined());
export const startTest = (companyId: string, confirmacaoRaiz: string, versaoConfiguracao: number, key: string) =>
  api("POST", `/v1/rfb/empresas/${companyId}/teste-conexao`, testCreatedSchema, { confirmacaoRaiz, versaoConfiguracao }, undefined,
    { "Idempotency-Key": key });
export const fetchTest = (companyId: string, testeId: string, signal?: AbortSignal) =>
  api("GET", `/v1/rfb/empresas/${companyId}/teste-conexao/${testeId}`, testSchema, undefined, signal);
export const createQuery = (companyId: string, feed: RealFeed, confirmacaoRaiz: string, versaoConfiguracao: number, key: string) =>
  api("POST", "/v1/rfb/consultas", queryCreatedSchema, { companyId, feed, confirmacaoRaiz, versaoConfiguracao }, undefined,
    { "Idempotency-Key": key });

const CONFIG = "/v1/rfb/configuracao";
export const fetchConfig = (signal?: AbortSignal) => api("GET", CONFIG, configuracaoSchema, undefined, signal);
export const setAmbiente = (versaoBase: number, ambiente: AmbienteReal) =>
  api("PUT", `${CONFIG}/ambiente`, trocaSchema, { versaoBase, ambiente, confirmacao: SIGLA[ambiente] });
export const saveEnderecos = (versaoBase: number, ambiente: AmbienteReal, caminhoApi: string, caminhoToken: string) =>
  api("PUT", `${CONFIG}/enderecos/${ambiente}`, trocaSchema, { versaoBase, caminhoApi, caminhoToken });
export const authorizeHost = (versaoBase: number, ambiente: AmbienteReal, host: string) =>
  api("POST", `${CONFIG}/hosts/${ambiente}`, trocaSchema, { versaoBase, host });
export const revokeHost = (versaoBase: number, ambiente: AmbienteReal, host: string) =>
  api("DELETE", `${CONFIG}/hosts/${ambiente}/${encodeURIComponent(host)}`, trocaSchema, { versaoBase, host });
export const fetchHistory = (antes: number | undefined, signal?: AbortSignal) =>
  api("GET", `${CONFIG}/historico?limite=20${antes ? `&antes=${antes}` : ""}`, historicoSchema, undefined, signal);
export const listQueries = (companyId: string, signal?: AbortSignal) =>
  api("GET", `/v1/rfb/consultas?companyId=${encodeURIComponent(companyId)}`, pageSchema, undefined, signal);

/** O servidor lista as consultas do ambiente ativo; a página guarda o ambiente em que foi pedida. */
export type QueriesLoaded = { ambiente: AmbienteReal; page: z.infer<typeof pageSchema> };
export const listQueriesFor = async (companyId: string, ambiente: AmbienteReal, signal?: AbortSignal): Promise<QueriesLoaded> =>
  ({ ambiente, page: await listQueries(companyId, signal) });
/** Descarta a página pedida em outro ambiente: nunca mostrar consultas de QAS rotuladas como Produção. */
export const queriesFor = (loaded: QueriesLoaded | undefined, ambiente: AmbienteReal | null) =>
  loaded && ambiente !== null && loaded.ambiente === ambiente ? loaded.page : undefined;

/**
 * Rascunho de formulário ressincronizado com o servidor: campo não editado (igual à base que a tela mostrou) passa a ser
 * o valor novo; campo digitado fica. Sem mudança na base, devolve o mesmo objeto.
 */
export function syncDraft<T extends Record<string, string>>(draft: T, base: T, server: T): T {
  const keys = Object.keys(server) as (keyof T)[];
  if (keys.every((key) => base[key] === server[key])) return draft;
  const next = { ...draft };
  for (const key of keys) if (draft[key] === base[key]) next[key] = server[key];
  return next;
}

/**
 * Ordem dos painéis por ambiente (o ativo primeiro), fixada na primeira vez que o ambiente é conhecido para a empresa.
 * Trocar o ambiente depois não reordena: mover o nó tiraria a modalidade de um <dialog> aberto.
 */
export type PinnedOrder = { company: string; order: AmbienteReal[] };
export function pinAmbientes(pinned: PinnedOrder | undefined, company: string, active: AmbienteReal | null | undefined): PinnedOrder | undefined {
  if (pinned?.company === company) return pinned;
  if (!active) return undefined;
  return { company, order: [active, ...AMBIENTES_REAIS.filter((item) => item !== active)] };
}

// ---- Classificação para a tela (ícone + palavra; nunca só cor) ----

export type Phase = "andamento" | "sucesso" | "falha" | "incerta" | "aguardando";
export type Classified = { phase: Phase; label: string; description: string };

/** Hora e minuto no fuso de Brasília, independente do fuso da máquina. */
const HORA = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const NUMERO = new Intl.NumberFormat("pt-BR");
/**
 * Quantidade do arquivo com a unidade que o servidor conta: documentos em Débitos e Créditos; linhas de composição de
 * DARF em Pagamentos e Recolhimentos (um DARF pode ter várias).
 */
function quantidadeTexto(feed: string, n: number): string {
  const [um, varios] = feed === "PAGAMENTOS" || feed === "RECOLHIMENTOS"
    ? ["linha de composição de DARF", "linhas de composição de DARF"] : ["registro", "registros"];
  return `${NUMERO.format(n)} ${n === 1 ? um : varios}`;
}

/** Arquivo gravado que não veio vazio. Quantidade desconhecida (nula ou ausente) não é 0: mantém o link para Relatórios. */
export const trouxeRegistros = (item: Consulta) => item.ingestao.estado === "PROMOVIDA" && item.ingestao.registros !== 0;

/** `agora` é injetável só para teste (padrão: relógio do navegador). */
export function classifyQuery(item: Consulta, ambiente?: AmbienteReal | null, agora: Date = new Date()): Classified {
  if (item.aguardandoHost) {
    return { phase: "aguardando", label: "Aguardando host",
      description: "A Receita concluiu, mas o host do arquivo não está confirmado na configuração. Nada foi baixado." };
  }
  if (item.ingestao.estado === "PROMOVIDA") {
    const { nome } = ambienteReal(ambiente);
    const { registros } = item.ingestao;
    if (registros === 0) {
      return { phase: "sucesso", label: "Arquivo sem registros",
        description: `Arquivo recebido sem registros (${nome}): a Receita não enviou eventos nesta consulta. Isso não significa ausência de débitos, créditos, pagamentos ou recolhimentos.` };
    }
    const quantidade = registros == null ? "" : `, com ${quantidadeTexto(item.feed, registros)}`;
    return { phase: "sucesso", label: "Arquivo gravado", description: `Arquivo baixado e gravado no banco (${nome})${quantidade}. Veja em Relatórios.` };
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
    // Espera do orçamento de tokens (ou nova tentativa agendada): nada foi enviado; mostra o horário (Brasília).
    const retry = item.ingestao.proximaTentativaEm;
    if (retry && Date.parse(retry) > agora.getTime()) {
      return { phase: "andamento", label: "Aguardando nova tentativa",
        description: `Ainda não enviada à Receita. Nova tentativa às ${HORA.format(new Date(retry))}.` };
    }
    return { phase: "andamento", label: "Aguardando worker", description: "Registrada; o worker ainda não enviou à Receita." };
  }
  if (item.situacao === "CONCLUIDA") {
    return { phase: "andamento", label: "Baixando", description: "A Receita concluiu; o arquivo está sendo obtido." };
  }
  return { phase: "andamento", label: "Em processamento", description: "Enviada à Receita; acompanhando a situação." };
}

export function classifyTest(test: ConnectionTest): Classified {
  if (test.estado === "OK") {
    // SPEC 06G: com pedido de token nesta execução, o servidor informa o HTTP (token reaproveitado = sem HTTP).
    const http = test.httpStatus ? ` (HTTP ${test.httpStatus})` : "";
    return { phase: "sucesso", label: "Conexão confirmada", description: `A Receita emitiu um token para esta credencial${http}.` };
  }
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
    case "AMBIENTE_ALTERADO": return { title: "O ambiente da Receita mudou",
      text: "Outro administrador trocou o ambiente depois que esta tela foi aberta. Nada foi enviado; feche e abra de novo para conferir." };
    case "CONFIG_DESATUALIZADA": return { title: "Configuração desatualizada",
      text: "A configuração da Receita mudou depois que esta tela foi carregada. Nada foi gravado nem enviado; recarregue e confira." };
    case "CAMINHO_INVALIDO": return { title: "Caminho recusado", text: "O servidor recusou o caminho. Confira o formato indicado em cada campo." };
    case "HOST_NAO_OBSERVADO": return { title: "Host não observado",
      text: "Só é possível autorizar um host que a Receita já informou neste ambiente." };
    case "LIMITE_HOSTS": return { title: "Limite de hosts", text: "Este ambiente já tem o máximo de hosts autorizados. Revogue um antes." };
    case "CONFIG_INDISPONIVEL": return { title: "Configuração indisponível",
      text: "Não foi possível ler ou gravar a configuração da Receita agora. Nada foi alterado; tente de novo." };
    default: return undefined;
  }
}

export const isActive = (items: Consulta[]) => items.some((item) => !item.terminal || item.aguardandoHost
  || (item.situacao === "CONCLUIDA" && !["PROMOVIDA", "REJEITADA"].includes(item.ingestao.estado)));

export const newKey = () => crypto.randomUUID();
