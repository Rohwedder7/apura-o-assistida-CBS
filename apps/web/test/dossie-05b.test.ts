import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { PENDING } from "../src/lib/capabilities.ts";
import * as d from "../src/lib/dossie.ts";

/** Exportação da execução aberta em XLSX (SPEC 05B-1). Tudo sintético; `fetch` e o DOM do download são sempre falsos. */
const RUN = "00000000-0000-4000-8000-0000000000e1";
const ALVO: d.Alvo = { runId: RUN, raiz: "00123456", pa: "2027-01" };
const CAMINHO = `/api/v1/conciliacoes/${RUN}/exportacao?environment=demo&baseCnpj=00123456`;
const NOME = "execucao-2027-01-00000000.xlsx";
const original = globalThis.fetch;
const createObjectURL = URL.createObjectURL;
const global = globalThis as Record<string, unknown>;
afterEach(() => {
  globalThis.fetch = original;
  URL.createObjectURL = createObjectURL;
  delete global.document;
  delete global.window;
});

type Resposta = { status: number; corpo: string; nome?: string } | "sem rede";
/** Servidor falso; `salvos` são os arquivos entregues ao navegador. */
function servidor(...respostas: Resposta[]): { pedidos: string[]; salvos: string[] } {
  const [pedidos, salvos] = [[] as string[], [] as string[]];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const resposta = respostas[pedidos.length];
    pedidos.push(`${init.method} ${url}`);
    if (resposta === undefined) throw new Error(`chamada inesperada: ${url}`);
    if (resposta === "sem rede") throw new TypeError("Failed to fetch");
    const headers = resposta.nome ? { "Content-Disposition": `attachment; filename="${resposta.nome}"` } : undefined;
    return new Response(resposta.corpo, { status: resposta.status, headers });
  }) as typeof fetch;
  URL.createObjectURL = () => "blob:sintetico";
  global.window = { setTimeout: () => 0 };
  global.document = {
    body: { append: () => {} },
    createElement: () => { const link = { download: "", click: () => salvos.push(link.download), remove: () => {} }; return link; },
  };
  return { pedidos, salvos };
}
const arquivo: Resposta = { status: 200, corpo: "xlsx", nome: "execucao-do-servidor.xlsx" };
const erro = (status: number, code: string, message: string): Resposta =>
  ({ status, corpo: JSON.stringify({ code, message, correlationId: "protocolo-1", retryable: false }) });
const LIMITE = "A execução tem mais de 200 diferenças, o limite para exportar com as justificativas. Nenhum arquivo foi gerado.";

// ---- Lógica ----

test("baixa no escopo da tela e entrega o arquivo com o nome do servidor ou o equivalente", async () => {
  const { pedidos, salvos } = servidor(arquivo, { status: 200, corpo: "xlsx" });
  assert.deepEqual(await d.exportar(ALVO, new AbortController().signal), { kind: "pronto", arquivo: "execucao-do-servidor.xlsx" });
  assert.deepEqual(await d.exportar(ALVO, new AbortController().signal), { kind: "pronto", arquivo: NOME });
  assert.deepEqual(pedidos, [`GET ${CAMINHO}`, `GET ${CAMINHO}`]);
  assert.deepEqual(salvos, ["execucao-do-servidor.xlsx", NOME]);
});

test("recusa e falha não entregam arquivo e mantêm a mensagem e o protocolo", async () => {
  const { salvos } = servidor(erro(422, "EXPORTACAO_JUSTIFICATIVAS_ACIMA_DO_LIMITE", LIMITE), "sem rede");
  const recusa = await d.exportar(ALVO, new AbortController().signal);
  assert.ok(recusa?.kind === "erro");
  assert.deepEqual([recusa.error.message, recusa.error.correlationId], [LIMITE, "protocolo-1"]);
  const rede = await d.exportar(ALVO, new AbortController().signal);
  assert.ok(rede?.kind === "erro" && /falar com o servidor/.test(rede.error.message));
  assert.deepEqual(salvos, []);
});

test("falha do navegador ao entregar o arquivo é erro, não sucesso", async () => {
  servidor(arquivo);
  URL.createObjectURL = () => { throw new Error("sem memória"); };
  const estado = await d.exportar(ALVO, new AbortController().signal);
  assert.ok(estado?.kind === "erro" && estado.error.message === "Falha ao gerar o arquivo. Tente novamente.");
});

test("AT-20: a exportação leva a situação da tela e o nome equivalente a identifica", async () => {
  const { pedidos, salvos } = servidor({ status: 200, corpo: "xlsx" }, { status: 200, corpo: "xlsx" });
  await d.exportar({ ...ALVO, situacao: "DIVERGENTE" }, new AbortController().signal);
  await d.exportar({ ...ALVO, situacao: "SO_SAP" }, new AbortController().signal);
  assert.deepEqual(pedidos, [`GET ${CAMINHO}&situacao=DIVERGENTE`, `GET ${CAMINHO}&situacao=SO_SAP`]);
  assert.deepEqual(salvos, ["execucao-2027-01-00000000-divergente.xlsx", "execucao-2027-01-00000000-so-sap.xlsx"]);
});

test("pedido cancelado não entrega arquivo nem muda a tela, com sucesso ou erro", async () => {
  for (const resposta of [arquivo, erro(503, "SERVICE_UNAVAILABLE", "x"), "sem rede"] as const) {
    const { salvos } = servidor(resposta);
    const saiu = new AbortController();
    const pedido = d.exportar(ALVO, saiu.signal);
    saiu.abort();
    assert.equal(await pedido, undefined);
    assert.deepEqual(salvos, []);
  }
});

// ---- Tela ----
// Sem navegador: `exportar.tsx` roda com hooks mínimos sobre a lib real, como em fechamento.test.ts.

const WEB = new URL("../src/", import.meta.url).href;
const TELA = new URL("pages/runs/exportar.tsx", WEB).href;
/** Componentes de apoio não são o alvo: com este esquema, ficam fora da medição de cobertura. */
const APOIO = "cbs-apoio:";
const caminhoDe = (url: string) => fileURLToPath(url.replace(APOIO, "file:"));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL === TELA) return { url: "cbs-hooks:react", format: "module", shortCircuit: true };
    if (specifier.startsWith("@/lib/") && specifier !== "@/lib/router") return next(new URL(`${specifier.slice(2)}.ts`, WEB).href, context);
    if (specifier.startsWith("@/")) return { url: APOIO + new URL(`${specifier.slice(2)}.tsx`, WEB).pathname, format: "module", shortCircuit: true };
    if (context.parentURL?.startsWith(APOIO)) return next(specifier, { ...context, parentURL: pathToFileURL(caminhoDe(context.parentURL)).href });
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "cbs-hooks:react") {
      return { format: "module", shortCircuit: true, source: ["useEffect", "useRef", "useState"]
        .map((nome) => `export const ${nome} = (...args) => globalThis.cbsHooks.${nome}(...args);`).join("\n") };
    }
    if (!url.endsWith(".tsx")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(caminhoDe(url), "utf8"), { fileName: caminhoDe(url), compilerOptions: {
      target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, inlineSourceMap: true, inlineSources: true,
    } });
    return { format: "module", shortCircuit: true, source: outputText };
  },
});

type Props = Record<string, unknown> & { children?: ReactNode };
type No = ReactElement<Props>;
const nos = (arvore: unknown): No[] => Array.isArray(arvore) ? arvore.flatMap(nos)
  : arvore === null || typeof arvore !== "object" || !("props" in arvore) ? [] : [arvore as No, ...nos((arvore as No).props.children)];

async function montar(alvo: d.Alvo = ALVO) {
  const celulas: unknown[] = [];
  let [celula, limpar] = [0, undefined as (() => void) | undefined];
  const guardar = (inicial: unknown) => {
    const posicao = celula++;
    if (!(posicao in celulas)) celulas[posicao] = inicial;
    return posicao;
  };
  global.cbsHooks = {
    useState: (inicial: unknown) => { const i = guardar(inicial); return [celulas[i], (valor: unknown) => { celulas[i] = valor; }]; },
    useRef: (inicial: unknown) => celulas[guardar({ current: inicial })],
    useEffect: (rodar: () => () => void) => { limpar ??= rodar(); },
  };
  const { ExportarExecucao } = await import("../src/pages/runs/exportar.tsx");
  const desenhar = () => { celula = 0; return ExportarExecucao(alvo) as No; };
  let arvore = desenhar();
  return {
    html: () => renderToStaticMarkup(arvore),
    clicar: () => {
      (nos(arvore).find((no) => "onClick" in no.props)!.props.onClick as () => void)();
      arvore = desenhar();
    },
    esperar: async () => { for (let i = 0; i < 3; i += 1) await new Promise((pronto) => setImmediate(pronto)); arvore = desenhar(); },
    desmontar: () => limpar?.(),
  };
}
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("tela: ocioso, gerando e pronto, com um pedido por vez", async () => {
  const { pedidos, salvos } = servidor(arquivo);
  const tela = await montar();
  assert.match(texto(tela.html()), /Exportar execução \(XLSX\)/);
  assert.doesNotMatch(tela.html(), /aria-disabled=|role="status"/);
  tela.clicar();
  assert.match(tela.html(), /aria-disabled="true"/);
  assert.match(tela.html(), /<p role="status"[^>]*>Gerando o arquivo no servidor…<\/p>/);
  tela.clicar();
  await tela.esperar();
  assert.equal(pedidos.length, 1);
  assert.deepEqual(salvos, ["execucao-do-servidor.xlsx"]);
  assert.match(texto(tela.html()), /Arquivo gerado: execucao-do-servidor\.xlsx \. Não é aprovação fiscal\./);
  assert.doesNotMatch(tela.html(), /aria-disabled=/);
});

test("tela: erro mostra a mensagem e o protocolo, e o mesmo botão tenta de novo", async () => {
  servidor(erro(422, "EXPORTACAO_JUSTIFICATIVAS_ACIMA_DO_LIMITE", LIMITE), arquivo);
  const tela = await montar();
  tela.clicar();
  await tela.esperar();
  const html = texto(tela.html());
  assert.ok(html.includes("Não foi possível exportar a execução") && html.includes(LIMITE) && html.includes("protocolo-1"));
  assert.match(tela.html(), /role="alert"/);
  tela.clicar();
  await tela.esperar();
  assert.match(texto(tela.html()), /Arquivo gerado/);
  assert.doesNotMatch(tela.html(), /role="alert"/);
});

test("tela: trocar de execução cancela o pedido e descarta o arquivo", async () => {
  const { salvos } = servidor(arquivo);
  const tela = await montar();
  tela.clicar();
  tela.desmontar();
  await tela.esperar();
  assert.deepEqual(salvos, []);
  assert.doesNotMatch(texto(tela.html()), /Arquivo gerado/);
});

test("montada só com a execução carregada no escopo da tela, uma por execução; o texto da pendência diz o que falta", () => {
  const pagina = readFileSync(new URL("pages/runs/index.tsx", WEB), "utf8");
  assert.match(pagina, /const carregada = run !== undefined && state\.page\?\.runId === run && !runScopeMismatch\(state\.page\.manifesto\.escopo, scope\)/);
  // SPEC 05B-2: a chave inclui a situação, para trocar de filtro também cancelar o pedido.
  assert.match(pagina, /<ExportarExecucao key=\{`\$\{scopeKey\}:\$\{run\}:\$\{situacao\}`\} runId=\{run\} raiz=\{scope\.raiz\} pa=\{scope\.pa\}\s+situacao=\{situacao\} \/>/);
  assert.equal(PENDING.exportacao.text, "Em Execuções já é possível exportar uma execução em XLSX, inteira ou só de uma situação, na demonstração. "
    + "Validade do arquivo: indisponível (SPEC 05B).");
});

// ---- Filtro por situação (SPEC 05B-2) ----

test("tela: o botão diz qual situação sai no arquivo", async () => {
  servidor();
  const filtrada = texto((await montar({ ...ALVO, situacao: "DIVERGENTE" })).html());
  assert.match(filtrada, /Exportar Divergente \(XLSX\)/);
  assert.match(filtrada, /Só os resultados desta situação/);
  assert.doesNotMatch(filtrada, /Exportar execução/);
});

type Indicador = Parameters<typeof import("../src/pages/runs/filtro-situacao.tsx").FiltroSituacao>[0];
const indicador = (props: Partial<Indicador> = {}): Indicador => ({
  total: 5, situacao: undefined, onChange: () => {}, resumo: { grupos: 5, somas: { receita: "250.00", sap: "235.10", efeito: "-14.90" }, fora: 0 },
  itens: [{ status: "CONCILIADO", quantidade: 2 }, { status: "DIVERGENTE", quantidade: 1 }, { status: "AMBIGUO", quantidade: 1 }], ...props });
async function desenhar(props?: Partial<Indicador>) {
  const { FiltroSituacao } = await import("../src/pages/runs/filtro-situacao.tsx");
  const arvore = FiltroSituacao(indicador(props)) as No;
  return { botoes: nos(arvore).filter((no) => "onClick" in no.props), html: renderToStaticMarkup(arvore) };
}

const marcado = (no: No) => /aria-pressed="(\w+)"/.exec(renderToStaticMarkup(no))?.[1];

test("AT-17: o indicador filtra ao clicar, marca o escolhido e um novo clique volta a Todas", async () => {
  const pedidos: unknown[] = [];
  const { botoes, html } = await desenhar({ situacao: "DIVERGENTE", onChange: (situacao) => pedidos.push(situacao) });
  assert.match(html, /role="group" aria-label="Filtrar os resultados por situação"/);
  assert.deepEqual(botoes.map((no) => [texto(renderToStaticMarkup(no)).trim(), marcado(no)]), [
    ["Todas 5", "false"], ["Conciliado 2", "false"], ["Divergente 1", "true"], ["Ambíguo 1", "false"]]);
  for (const no of botoes) (no.props.onClick as () => void)();
  assert.deepEqual(pedidos, [undefined, "CONCILIADO", undefined, "AMBIGUO"]);
  assert.equal(marcado((await desenhar()).botoes[0]), "true");
});

test("AT-20: as somas aparecem exatas; ausente não é zero e situação fora da ponte não é somada", async () => {
  assert.match(texto((await desenhar()).html), /Quantidade 5 grupos Receita R\$ 250,00 SAP R\$ 235,10 Efeito na ponte −R\$ 14,90/);
  const soSap = texto((await desenhar({ situacao: "SO_SAP", resumo: { grupos: 1, somas: { receita: null, sap: "35.00", efeito: "35.00" }, fora: 0 } })).html);
  assert.match(soSap, /Quantidade 1 grupo Receita Não informado SAP R\$ 35,00 Efeito na ponte \+R\$ 35,00/);
  const pendente = texto((await desenhar({ situacao: "COBERTURA_PENDENTE", resumo: { grupos: 2, somas: null, fora: 0 } })).html);
  assert.match(pendente, /Quantidade 2 grupos Somas Não somado/);
  assert.doesNotMatch(pendente, /R\$/);
  const comFora = texto((await desenhar({ resumo: { ...indicador().resumo!, fora: 1 } })).html);
  assert.match(comFora, /As somas não incluem 1 grupo fora da ponte/);
});

test("enquanto o filtro carrega ou não tem resultado, nenhuma soma aparece", async () => {
  for (const resumo of [undefined, { grupos: 0, somas: null, fora: 0 }]) {
    assert.doesNotMatch(texto((await desenhar({ situacao: "DIVERGENTE", resumo })).html), /R\$|Somas|Quantidade/);
  }
});
