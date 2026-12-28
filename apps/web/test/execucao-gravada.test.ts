import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
// Importação por espaço de nomes: função ausente reprova só o próprio teste, não o arquivo inteiro.
import { ApiError } from "../src/lib/api.ts";
import { PENDING } from "../src/lib/capabilities.ts";
import * as runs from "../src/lib/conciliacoes.ts";
import * as gravada from "../src/lib/execucao-gravada.ts";
import { parseRunScope } from "../src/lib/url-state.ts";
import type { CorpoGravado, EnvioGravado, PedidoGravado } from "../src/lib/execucao-gravada.ts";

/** Criação do run de dados gravados pela tela (SPEC 04A-2b.3; contrato no adendo do ADR 012). Tudo sintético. */
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

type Call = { url: string; method?: string; body?: string };
type Reply = { status: number; body: unknown } | "sem rede" | "html";
/** Uma resposta por chamada, na ordem; chamada a mais reprova. */
function servidor(...replies: Reply[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const reply = replies[calls.length];
    calls.push({ url, method: init.method, body: init.body as string | undefined });
    if (reply === undefined) throw new Error(`chamada inesperada: ${url}`);
    if (reply === "sem rede") throw new TypeError("Failed to fetch");
    if (reply === "html") return new Response("<html>504</html>", { status: 504, headers: { "Content-Type": "text/html" } });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return calls;
}
const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

const RUN = "00000000-0000-4000-8000-0000000000e1";
const CORTE = "2026-09-15T01:30:00.123Z";
const PEDIDO: PedidoGravado = { raiz: "00ABC456", pa: "2026-08" };
const COM_CORTE: PedidoGravado = { ...PEDIDO, corte: "2026-09-14T22:30:00-03:00" };
const GRAVADA = { tipo: "DADOS_GRAVADOS", coberturaOrigem: "DERIVADA", rfb: 4, sap: 5 };
const SINTETICA = { tipo: "SINTETICA_SOFTWARE", coberturaOrigem: "INJETADA", rfb: 4, sap: 5 };
const resumo = {
  runId: RUN, aprovacaoFiscal: "NAO_APROVADA", evidencia: GRAVADA,
  manifesto: { escopo: { ambiente: "demo", baseCnpj: "00ABC456", pa: "2026-08" }, corte: CORTE, layout: "sap-sint-1",
    regraVersao: "debito-apurado-gravado-v1", tolerancia: "0.00", agregacao: {} },
  hashResultado: "a".repeat(64), chaveExecucao: "b".repeat(64), entradaSha256: "c".repeat(64),
  contagens: { grupos: 1, pares: 1, conciliados: 1, divergentes: 0, dentroDaTolerancia: 0, unilaterais: 0, porStatus: { CONCILIADO: 1 } },
  ponte: { totalSap: "80.00", totalRfb: "80.00", diferencaTotais: "0.00", somaDeltasPares: "0.00", somaSoSap: "0.00",
    somaSoReceita: "0.00", ponteCalculada: "0.00", fecha: true, naoElegiveis: [] },
  totalGrupos: 1, criadoEm: "2026-09-15T01:31:00.123456Z",
};
const criado: Reply = { status: 201, body: { ...resumo, created: true } };
const existente: Reply = { status: 200, body: { ...resumo, created: false } };
const cobertura: Reply = { status: 200, body: { corte: CORTE, combinado: { situacao: "PARCIAL", motivos: [] } } };
const erro = (status: number, code: string, extra: object = {}): Reply =>
  ({ status, body: { code, message: `Texto do servidor para ${code}.`, correlationId: "corr-1", retryable: false, ...extra } });

const vivo = () => new AbortController().signal;
/** Conduz os estados como a tela faz: cada estado em curso leva ao próximo, até parar. */
async function conduzir(inicio: EnvioGravado): Promise<EnvioGravado> {
  let envio = inicio;
  while (envio.kind === "cortando" || envio.kind === "enviando") {
    const proximo = await gravada.avancar(envio, vivo());
    assert.ok(proximo, "resultado ignorado sem cancelamento");
    envio = proximo;
  }
  return envio;
}
type Falha = Extract<EnvioGravado, { kind: "falha" }>;
async function falhar(pedido: PedidoGravado, ...replies: Reply[]): Promise<{ falha: Falha; calls: Call[] }> {
  const calls = servidor(...replies);
  const falha = await conduzir(gravada.iniciar(pedido));
  assert.equal(falha.kind, "falha");
  return { falha: falha as Falha, calls };
}
const campos = (parte: object = {}) => ({ raiz: "00ABC456", pa: "08/2026", corte: "", corteIncompleto: false, ...parte });
const erros = (parte: object) => {
  const resultado = gravada.validarCampos(campos(parte));
  return "erros" in resultado ? resultado.erros : undefined;
};

// ---- A1 a A3: corte, envio e repetição ----

test("A1 corte em branco: lê o corte do servidor, envia esse corte e devolve a execução no escopo dela", async () => {
  const calls = servidor(cobertura, criado);
  const inicio = gravada.iniciar(PEDIDO);
  assert.deepEqual(inicio, { kind: "cortando", pedido: PEDIDO });
  const pronto = await conduzir(inicio);
  assert.deepEqual(calls.map(({ url, method }) => [method, url]), [
    ["GET", "/api/v1/cobertura?environment=demo&baseCnpj=00ABC456&pa=2026-08&metrica=DEBITO_APURADO"],
    ["POST", "/api/v1/conciliacoes/dados-gravados"],
  ]);
  assert.equal(calls[1].body, JSON.stringify({ environment: "demo", baseCnpj: "00ABC456", pa: "2026-08", corte: CORTE }));
  assert.deepEqual(pronto, { kind: "pronto", created: true, corte: CORTE, run: RUN, scope: { ambiente: "demo", raiz: "00ABC456", pa: "2026-08" } });
  // A raiz e o PA da execução vão para a URL; é dela que saem os valores já vistos, oferecidos no escopo da lista.
  if (pronto.kind !== "pronto") return;
  assert.deepEqual(parseRunScope(runs.buildRunSearch({ run: pronto.run, scope: pronto.scope })), pronto.scope);
});

test("A1 corte devolvido fora do formato não vira envio", async () => {
  for (const corte of [undefined, "", "agora", "2026-09-15", "2026-09-15T01:30:00"]) {
    const { falha, calls } = await falhar(PEDIDO, { status: 200, body: { corte } });
    assert.equal(calls.length, 1, String(corte));
    assert.equal(falha.body, undefined);
  }
});

test("A2 corte informado vai em horário de Brasília (-03:00), em texto e sem leitura do servidor", async () => {
  const pedido = (corte: string) => gravada.validarCampos(campos({ corte }));
  assert.deepEqual(pedido("2026-09-14T22:30:00"), { pedido: COM_CORTE });
  // step=1: o navegador omite os segundos quando são zero.
  assert.deepEqual(pedido("2026-09-14T22:30"), { pedido: COM_CORTE });
  assert.deepEqual(pedido("2026-09-14T22:30:07"), { pedido: { ...PEDIDO, corte: "2026-09-14T22:30:07-03:00" } });
  // Corte futuro não é recusado aqui: o relógio que vale é o do servidor.
  assert.deepEqual(pedido("2099-01-01T00:00"), { pedido: { ...PEDIDO, corte: "2099-01-01T00:00:00-03:00" } });
  const calls = servidor(criado);
  assert.equal((await conduzir(gravada.iniciar(COM_CORTE))).kind, "pronto");
  assert.deepEqual(calls.map(({ method }) => method), ["POST"]);
  assert.match(calls[0].body ?? "", /"corte":"2026-09-14T22:30:00-03:00"/);
});

test("A2 o tipo não deixa enviar sem corte", () => {
  // @ts-expect-error o corte é obrigatório no corpo (conferido pelo tsc em build:web)
  const semCorte: CorpoGravado = { environment: "demo", baseCnpj: "00ABC456", pa: "2026-08" };
  // @ts-expect-error o estado de envio exige o corpo já com corte
  const semCorpo: EnvioGravado = { kind: "enviando", pedido: PEDIDO };
  assert.ok(semCorte && semCorpo);
});

test("A3 falha no envio: repetir manda o mesmo corpo, byte a byte, sem ler o corte de novo", async () => {
  for (const reply of ["sem rede", "html", erro(503, "SERVICE_UNAVAILABLE", { retryable: true }), erro(500, "INTERNAL")] as Reply[]) {
    const calls = servidor(cobertura, reply, existente);
    const falha = await conduzir(gravada.iniciar(PEDIDO)) as Falha;
    assert.equal(falha.kind, "falha");
    assert.equal(gravada.recusa(falha).repetir, true);
    const pronto = await conduzir(gravada.repetir(falha));
    assert.equal(pronto.kind, "pronto");
    assert.deepEqual(calls.map(({ method }) => method), ["GET", "POST", "POST"]);
    assert.equal(calls[2].body, calls[1].body);
  }
});

test("A3 falha na leitura do corte: repetir lê de novo; nada foi enviado", async () => {
  const { falha } = await falhar(PEDIDO, "sem rede");
  assert.deepEqual([falha.pedido, falha.body], [PEDIDO, undefined]);
  const calls = servidor(cobertura, criado);
  assert.equal((await conduzir(gravada.repetir(falha))).kind, "pronto");
  assert.deepEqual(calls.map(({ method }) => method), ["GET", "POST"]);
});

test("A3 resultado que chega depois do cancelamento é ignorado, com sucesso ou erro", async () => {
  const estados: EnvioGravado[] = [gravada.iniciar(PEDIDO), gravada.iniciar(COM_CORTE)];
  for (const estado of estados) {
    for (const reply of [estado.kind === "cortando" ? cobertura : criado, erro(503, "SERVICE_UNAVAILABLE")]) {
      servidor(reply);
      const controller = new AbortController();
      const resposta = gravada.avancar(estado as Parameters<typeof gravada.avancar>[0], controller.signal);
      controller.abort();
      assert.equal(await resposta, undefined);
    }
  }
});

test("A3 falha que não veio da API vira erro sem expor o detalhe técnico", async () => {
  globalThis.fetch = (async () => undefined) as unknown as typeof fetch;
  const falha = await conduzir(gravada.iniciar(COM_CORTE)) as Falha;
  assert.equal(falha.error.message, "Falha inesperada. Tente novamente.");
});

test("A3 só os estados em curso bloqueiam um novo envio", async () => {
  const { falha } = await falhar(PEDIDO, "sem rede");
  servidor(criado);
  const pronto = await conduzir(gravada.iniciar(COM_CORTE));
  assert.deepEqual([gravada.iniciar(PEDIDO), gravada.iniciar(COM_CORTE), { kind: "idle" } as const, falha, pronto].map(gravada.emCurso),
    [true, true, false, false, false]);
});

// ---- A4: execução nova, já existente e resposta de outro tipo ----

test("A4 execução nova e execução já existente são ditas em texto", async () => {
  servidor(criado);
  assert.equal(gravada.textoPronto(await conduzir(gravada.iniciar(COM_CORTE)) as Extract<EnvioGravado, { kind: "pronto" }>),
    "Execução registrada com o corte de 14/09/2026, 22:30:00 (horário de Brasília). As premissas são provisórias, sem aprovação fiscal.");
  servidor(existente);
  assert.equal(gravada.textoPronto(await conduzir(gravada.iniciar(COM_CORTE)) as Extract<EnvioGravado, { kind: "pronto" }>),
    "Já existia uma execução com este corte e estes dados. Ela foi aberta e nada novo foi gravado.");
});

test("A4 o POST gravado recusa resposta sintética, cobertura trocada e aprovação; createRun recusa a gravada", async () => {
  const body: CorpoGravado = { environment: "demo", baseCnpj: "00ABC456", pa: "2026-08", corte: CORTE };
  const inesperada = (error: ApiError) => error.message === "Resposta inesperada do servidor.";
  for (const parte of [{ evidencia: SINTETICA }, { evidencia: { ...GRAVADA, coberturaOrigem: "INJETADA" } }, { aprovacaoFiscal: "APROVADA" },
    { created: undefined }]) {
    servidor({ status: 201, body: { ...resumo, created: true, ...parte } });
    await assert.rejects(runs.createRunGravado(body), inesperada, JSON.stringify(parte));
  }
  servidor(criado);
  await assert.rejects(runs.createRun(runs.buildRunBody()), inesperada);
});

// ---- A5: campos ----

test("A5 raiz, PA e corte inválidos viram erro no campo, com o texto aprovado", () => {
  const raiz = "Informe os 8 caracteres da raiz.";
  const pa = "Informe o período como MM/AAAA.";
  const corte = "Preencha a data e a hora completas ou deixe o campo em branco.";
  for (const valor of ["", "1234567", "123456789", "0012-456", "00 23456"]) assert.deepEqual(erros({ raiz: valor }), { raiz }, valor);
  for (const valor of ["", "2026-08", "13/2026", "00/2026", "8/2026", "08/2019", "08/26", "08/20261"]) assert.deepEqual(erros({ pa: valor }), { pa }, valor);
  for (const valor of ["2026-09-14", "2019-12-31T23:59:59", "20260-09-14T22:30", "2026-09-14T24:00", "2026-09-14T22:60", "2026-13-01T00:00",
    "2026-09-14T22:30:00Z", "2026-09-14T22:30:00.5"]) assert.deepEqual(erros({ corte: valor }), { corte }, valor);
  assert.deepEqual(erros({ raiz: "", pa: "", corteIncompleto: true }), { raiz, pa, corte });
});

test("A5 data que não existe é recusada, sem virar outro dia; 29/02 só em ano bissexto", () => {
  for (const valor of ["2026-02-31T10:00", "2026-04-31T10:00:00", "2026-02-29T10:00"]) assert.ok(erros({ corte: valor })?.corte, valor);
  assert.equal(erros({ corte: "2028-02-29T10:00" }), undefined);
});

test("A5 data ou hora pela metade nunca vira 'agora': o navegador entrega vazio com badInput", () => {
  assert.ok(erros({ corte: "", corteIncompleto: true })?.corte);
  assert.deepEqual(gravada.validarCampos(campos()), { pedido: PEDIDO });
});

test("A5 raiz e PA são normalizados como texto: espaços, maiúsculas e zeros à esquerda", () => {
  assert.deepEqual(gravada.validarCampos(campos({ raiz: " 00abc456 ", pa: " 08/2026 " })), { pedido: PEDIDO });
  assert.deepEqual(gravada.validarCampos(campos({ raiz: "00000001", pa: "01/2027" })), { pedido: { raiz: "00000001", pa: "2027-01" } });
});

// ---- A6: recusas ----

const SEM_DADOS = "Não há débito apurado gravado para esta matriz, período e corte. Confira a raiz e o PA. Se os dados acabaram de entrar, crie de novo com o corte em branco.";
const IMPORTACAO = { to: "/importacoes", rotulo: "Importação SAP" };
const SINCRONIZACAO = { to: "/sincronizacoes", rotulo: "Sincronização" };
const servidorDisse = (code: string) => `Texto do servidor para ${code}.`;

test("A6 cada recusa do envio tem título, texto, links e nunca oferece repetir", async () => {
  const casos: [number, string, string, string, object[]][] = [
    [422, "SEM_DADOS", "Sem dados para conciliar", SEM_DADOS, [SINCRONIZACAO, IMPORTACAO]],
    [422, "CORTE_NO_FUTURO", "Corte no futuro",
      "O corte informado está no futuro. Informe um horário já passado, em horário de Brasília, ou deixe o campo em branco.", []],
    [422, "CHAVE_NAO_COMPARAVEL", "Chaves que não podem ser comparadas", servidorDisse("CHAVE_NAO_COMPARAVEL"), []],
    [422, "CONFLITO_VERSAO", "Versões em conflito na Receita",
      `${servidorDisse("CONFLITO_VERSAO")} Um corte anterior ao conflito pode ser conciliado.`, []],
    [422, "LAYOUTS_SAP_MULTIPLOS", "Lotes SAP de modelos diferentes",
      `${servidorDisse("LAYOUTS_SAP_MULTIPLOS")} Substitua os lotes do período para que usem um só modelo.`, [IMPORTACAO]],
    [422, "EVIDENCIA_TRUNCADA", "Período grande demais para conciliar",
      `${servidorDisse("EVIDENCIA_TRUNCADA")} Repetir não resolve. Fale com o administrador.`, []],
    [422, "ACIMA_DO_LIMITE", "Período acima do limite", `${servidorDisse("ACIMA_DO_LIMITE")} Repetir não resolve. Fale com o administrador.`, []],
    [422, "AMBIENTE_NAO_SUPORTADO", "Ambiente indisponível", servidorDisse("AMBIENTE_NAO_SUPORTADO"), []],
    [422, "INVALID", "Dados recusados", "O servidor não aceitou a raiz, o PA ou o corte. Confira os campos.", []],
    [404, "NOT_FOUND", "Raiz não disponível para você",
      "Não há acesso a esta raiz de CNPJ, ou ela não existe. Confira a raiz ou peça acesso a um administrador. Nada foi gravado.", []],
    [403, "FORBIDDEN", "Execução não permitida para o seu perfil",
      "Seu acesso não permite criar execuções nesta raiz. Peça acesso de Operação a um administrador.", []],
    [409, "RUN_CONFLICT", "Resultado divergente para a mesma entrada", servidorDisse("RUN_CONFLICT"), []],
    // Código que a tela não conhece: o texto do servidor, sem inventar causa.
    [422, "CODIGO_NOVO", "Não foi possível criar a execução", servidorDisse("CODIGO_NOVO"), []],
  ];
  for (const [status, code, titulo, texto, links] of casos) {
    // retryable: true em 4xx não muda nada: repetir só vale para rede e 5xx.
    const { falha } = await falhar(COM_CORTE, erro(status, code, { retryable: true }));
    const recusa = gravada.recusa(falha);
    assert.deepEqual([recusa.titulo, recusa.erro.message, recusa.links, recusa.repetir], [titulo, texto, links, false], code);
    assert.equal(recusa.erro.correlationId, "corr-1", code);
    assert.equal(recusa.restrita, status === 403, code);
  }
});

test("A6 a quantidade de chaves fora do padrão aparece quando o servidor a informa", async () => {
  const texto = async (extra: object) => gravada.recusa((await falhar(COM_CORTE, erro(422, "CHAVE_NAO_COMPARAVEL", extra))).falha).erro.message;
  assert.equal(await texto({ quantidade: 3 }), `${servidorDisse("CHAVE_NAO_COMPARAVEL")} Documentos com chave fora do padrão: 3.`);
  // Quantidade fora do formato é descartada sem perder a mensagem do servidor.
  assert.equal(await texto({ quantidade: "3" }), servidorDisse("CHAVE_NAO_COMPARAVEL"));
});

test("A6 falha que pode ser repetida diz o que acontece com o corte; sem corte, diz que nada foi gravado", async () => {
  const rede = "Não foi possível falar com o servidor. Verifique a conexão e tente novamente.";
  const casos: [Reply, string, string, string][] = [
    [erro(503, "SERVICE_UNAVAILABLE"), "Não foi possível criar a execução",
      `${servidorDisse("SERVICE_UNAVAILABLE")} Tentar novamente usa o mesmo corte.`, `${servidorDisse("SERVICE_UNAVAILABLE")} Nada foi gravado.`],
    [erro(500, "INTERNAL"), "Não foi possível criar a execução",
      `${servidorDisse("INTERNAL")} Tentar novamente usa o mesmo corte.`, `${servidorDisse("INTERNAL")} Nada foi gravado.`],
    ["html", "O servidor demorou a responder",
      "A execução pode ter sido gravada. Tentar novamente usa o mesmo corte e não cria outra. Se voltar a falhar, avise o suporte.",
      "Se voltar a falhar, avise o suporte. Nada foi gravado."],
    [{ status: 502, body: {} }, "O servidor demorou a responder",
      "A execução pode ter sido gravada. Tentar novamente usa o mesmo corte e não cria outra. Se voltar a falhar, avise o suporte.",
      "Se voltar a falhar, avise o suporte. Nada foi gravado."],
    ["sem rede", "Sem resposta do servidor", `${rede} Tentar novamente usa o mesmo corte.`, `${rede} Nada foi gravado.`],
  ];
  for (const [reply, titulo, noEnvio, naLeitura] of casos) {
    for (const [pedido, texto] of [[COM_CORTE, noEnvio], [PEDIDO, naLeitura]] as const) {
      const recusa = gravada.recusa((await falhar(pedido, reply)).falha);
      assert.deepEqual([recusa.titulo, recusa.erro.message, recusa.repetir, recusa.links], [titulo, texto, true, []]);
    }
  }
});

test("A6 repetir: outro 5xx só quando o servidor diz que pode", async () => {
  const repete = async (retryable: boolean) => gravada.recusa((await falhar(COM_CORTE, erro(507, "OUTRO", { retryable }))).falha).repetir;
  assert.deepEqual([await repete(true), await repete(false)], [true, false]);
});

test("A6 recusa sem código (corpo que não é da API): texto do servidor ou o genérico, sem repetir", async () => {
  const recusa = gravada.recusa((await falhar(COM_CORTE, { status: 413, body: {} })).falha);
  assert.deepEqual([recusa.titulo, recusa.erro.message, recusa.repetir], ["Não foi possível criar a execução", "Algo deu errado. Tente novamente.", false]);
});

test("A6 escopo sem sincronização na leitura do corte equivale a não haver dados", async () => {
  const recusa = gravada.recusa((await falhar(PEDIDO, erro(404, "ESCOPO_SEM_SINCRONIZACAO"))).falha);
  assert.deepEqual([recusa.titulo, recusa.erro.message, recusa.links, recusa.repetir],
    ["Sem dados para conciliar", SEM_DADOS, [SINCRONIZACAO, IMPORTACAO], false]);
});

test("A6 resposta 2xx que a tela não entende: não repete e diz se algo pode ter sido gravado", async () => {
  const envio = gravada.recusa((await falhar(COM_CORTE, { status: 201, body: {} })).falha);
  assert.deepEqual([envio.titulo, envio.erro.message, envio.repetir],
    ["Não foi possível criar a execução", "Resposta inesperada do servidor. A execução pode ter sido gravada.", false]);
  const leitura = gravada.recusa((await falhar(PEDIDO, { status: 200, body: {} })).falha);
  assert.deepEqual([leitura.erro.message, leitura.repetir], ["Resposta inesperada do servidor. Nada foi gravado.", false]);
});

test("A6 a falha mostra a tentativa enviada, com ou sem corte", async () => {
  const comCorte = (await falhar(COM_CORTE, "sem rede")).falha;
  assert.equal(gravada.tentativa(comCorte), "Tentativa: raiz 00ABC456, PA 08/2026, corte 14/09/2026, 22:30:00.");
  const lido = (await falhar(PEDIDO, cobertura, "sem rede")).falha;
  assert.equal(gravada.tentativa(lido), "Tentativa: raiz 00ABC456, PA 08/2026, corte 14/09/2026, 22:30:00.");
  const semCorte = (await falhar(PEDIDO, "sem rede")).falha;
  assert.equal(gravada.tentativa(semCorte), "Tentativa: raiz 00ABC456, PA 08/2026, corte em branco.");
});

// ---- A7: vínculo ----

test("A7 vínculo de Leitura na raiz digitada impede o envio, com o motivo", () => {
  const acessos = [{ baseCnpj: "00ABC456", papel: "LEITURA" as const }, { baseCnpj: "00000001", papel: "OPERACAO" as const }];
  const motivo = "Seu acesso a esta empresa é somente leitura. Para criar uma execução, peça acesso de Operação a um administrador.";
  assert.equal(gravada.motivoSemExecucao(acessos, " 00abc456 "), motivo);
  // Sem vínculo conhecido ou com Operação, o servidor decide.
  for (const raiz of ["00000001", "99999999", ""]) assert.equal(gravada.motivoSemExecucao(acessos, raiz), undefined, raiz);
});

// ---- A8 e A9: textos e montagem da tela ----

test("A8 cabeçalho sem execução: título e descrição aprovados, sem selo nem aviso", () => {
  assert.deepEqual(runs.runHeader(undefined, runs.initialResults), {
    titulo: "Execuções de conciliação",
    descricao: "Crie uma execução sobre os dados gravados, execute o caso de demonstração A–E ou abra uma execução registrada. Abrir uma execução não recalcula nada nem consulta a Receita Federal.",
  });
});

test("A8 a tela monta os dois painéis, com os textos aprovados e a evidência A–E separada do lote", () => {
  const pagina = read("pages/runs/index.tsx");
  const painel = read("pages/runs/criar-gravado.tsx");
  for (const texto of ["Caso de demonstração A–E",
    "Evidência sintética fixa, que não vem do lote SAP enviado. A mesma evidência sempre produz a mesma execução.",
    "Abra uma execução registrada, crie uma sobre os dados gravados ou execute o caso A–E. Os resultados aparecem aqui e o endereço da página guarda a execução.",
    "8 caracteres da matriz. Sugestões das empresas cadastradas indisponíveis agora.",
    "Mês e ano, por exemplo 08/2026. Ambiente Demonstração.",
    "Voltar para Execuções", "<CriarGravado"]) assert.ok(pagina.includes(texto), `index.tsx sem ${texto}`);
  for (const texto of ["Conciliar dados gravados",
    "Ambiente Demonstração. Compara o débito apurado já gravado da Receita (simulador) com o SAP. Premissas provisórias, sem aprovação fiscal.",
    "Raiz do CNPJ", "8 caracteres da matriz.", "Período de apuração (PA)", "Mês e ano, por exemplo 08/2026.", "Corte (opcional)",
    "Horário de Brasília (UTC−3). Em branco, vale o horário atual do servidor e cada envio registra uma execução nova.",
    "Criar execução", "Criando", "Lendo o horário do servidor", "Conciliando os dados gravados",
    'type="datetime-local"', "noValidate", "badInput", "aria-disabled"]) assert.ok(painel.includes(texto), `criar-gravado.tsx sem ${texto}`);
  assert.doesNotMatch(`${pagina}${painel}`, /#[0-9a-fA-F]{6}\b|border-dashed|Execução sintética|Nova execução sintética/);
});

test("A9 nenhum texto diz que o lote gravado não concilia ou que só há execução sintética", () => {
  assert.equal(PENDING.importacaoSap.text, "Em Importação SAP já é possível baixar o modelo, mandar o arquivo, conferir a prévia e gravar o lote. "
    + "Gravar não concilia sozinho: a conciliação é criada em Execuções, só na demonstração e com débitos da Receita gravados para a raiz.");
  const confirmacao = read("pages/imports/confirmacao.tsx");
  assert.ok(confirmacao.includes("Gravar o lote não concilia sozinho. A conciliação é criada em Execuções e exige débitos da Receita gravados para a raiz; "
    + "a demonstração não simula a raiz de uma empresa real cadastrada. Use só dados fictícios."));
  assert.doesNotMatch(confirmacao, /ainda não concilia|próxima etapa/);
});

test("A8 contagens concordam no singular, inclusive a de um só lado", () => {
  const contagens = { ...resumo.contagens, grupos: 3, porStatus: { CONCILIADO: 1, DIVERGENTE: 1, SO_SAP: 1 } };
  assert.equal(runs.contagensTexto(contagens), "3 grupos: 1 conciliado, 1 divergente, 0 dentro da tolerância e 1 presente em um só lado.");
});
