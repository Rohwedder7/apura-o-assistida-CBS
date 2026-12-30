import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { ApiError } from "../src/lib/api.ts";
import * as f from "../src/lib/fechamento.ts";

/** Fechamento de uma execução (SPEC 04D-3, ADR 023, AT-14). Tudo sintético; `fetch` é sempre falso. */
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

type Resposta = { status: number; body: unknown } | "sem rede";
type Call = { url: string; method?: string; body?: string };
function servidor(...replies: Resposta[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const reply = replies[calls.length];
    calls.push({ url, method: init.method, body: init.body as string | undefined });
    if (reply === undefined) throw new Error(`chamada inesperada: ${url}`);
    if (reply === "sem rede") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return calls;
}
const vivo = () => new AbortController().signal;
const RUN = "00000000-0000-4000-8000-0000000000e1";
const ALVO: f.Alvo = { runId: RUN, raiz: "00123456" };
const CAMINHO = `/api/v1/conciliacoes/${RUN}/revisoes?environment=demo&baseCnpj=00123456`;
const CONFLITO = "A tratativa mudou depois que você abriu esta tela. Recarregue e confira.";
const ressalva = {
  resultadoId: "00000000-0000-4000-8000-0000000000b2", ordinal: 2, chave: "2".repeat(44), status: "DIVERGENTE", rfb: "80.00", sap: "80.10",
  delta: "0.10", propostaPor: "Pessoa Um", justificativa: "Arredondamento", evidencia: "Chamado 1", aceitaPor: "Pessoa Dois",
  parecer: "Conferido", aceitaEm: "2027-02-10T12:00:00.123456Z",
};
const pronta = {
  runId: RUN, hashResultado: "a".repeat(64), aprovacaoFiscal: "NAO_APROVADA", situacao: "ABERTA", relatorioParcial: false, podeFechar: true,
  versao: "b".repeat(64), bloqueios: [], ressalvas: [ressalva], fechamento: null,
};
const bloqueada = { ...pronta, podeFechar: false, ressalvas: [], bloqueios: [{ codigo: "PENDENCIAS_SEM_ACEITE", quantidade: 3 }] };
const fechada = { ...pronta, situacao: "FECHADA_COM_RESSALVAS", podeFechar: false,
  fechamento: { motivo: "Período conferido", autorNome: "Pessoa Dois", fechadoEm: "2027-02-11T12:00:00.123456Z" } };
const ok = (body: unknown = pronta, status = 200): Resposta => ({ status, body });
const erro = (status: number, code: string, message = "Texto do servidor"): Resposta =>
  ({ status, body: { code, message, correlationId: "protocolo-1", retryable: false } });
const como = (dados: object) => ({ ...pronta, ...dados }) as f.Revisao;

// ---- Lógica ----

test("lê e fecha no escopo da tela, com a versão vista", async () => {
  const calls = servidor(ok(), ok(fechada, 201));
  assert.deepEqual(await f.ler(ALVO, vivo()), { type: "lido", revisao: pronta });
  const corpo = { motivo: "Período conferido", versaoEsperada: pronta.versao };
  assert.deepEqual(await f.fechar(ALVO, corpo, vivo()), { type: "fechado", revisao: fechada });
  assert.deepEqual(calls.map(({ method, url }) => [method, url]), [["GET", CAMINHO], ["POST", CAMINHO]]);
  assert.deepEqual(JSON.parse(calls[1].body!), corpo);
});

test("resposta fora do contrato é erro: aprovação, valor numérico, bloqueio desconhecido e fechada sem registro", async () => {
  for (const body of [
    { ...pronta, aprovacaoFiscal: "APROVADA" }, { ...pronta, ressalvas: [{ ...ressalva, delta: 0.1 }] },
    { ...bloqueada, bloqueios: [{ codigo: "OUTRO", quantidade: 1 }] }, { ...fechada, fechamento: null }, { ...fechada, situacao: "ABERTA" },
  ]) {
    servidor(ok(body));
    const acao = await f.ler(ALVO, vivo());
    assert.ok(acao?.type === "falhou" && acao.aviso.kind === "leitura");
  }
});

test("textos aprovados: bloqueios, situação e falta de vínculo", () => {
  const texto = (codigo: string, quantidade: number | null) => f.textoDoBloqueio({ codigo, quantidade } as f.Revisao["bloqueios"][number]);
  assert.equal(texto("COBERTURA_NAO_REGISTRADA", null), "A cobertura desta execução não foi registrada. Execute novamente com a mesma evidência.");
  assert.equal(texto("COBERTURA_INSUFICIENTE", null), "A cobertura do período não está comprovada. Esta execução não pode ser fechada.");
  assert.equal(texto("RESULTADOS_SEM_COMPARACAO", 2), "Há 2 resultados sem comparação. Esta execução não pode ser fechada.");
  assert.equal(texto("RESULTADOS_SEM_COMPARACAO", 1), "Há 1 resultado sem comparação. Esta execução não pode ser fechada.");
  assert.equal(texto("PENDENCIAS_SEM_ACEITE", 3), "Há 3 diferenças sem justificativa aceita.");
  assert.equal(texto("PENDENCIAS_SEM_ACEITE", 1), "Há 1 diferença sem justificativa aceita.");
  assert.equal(texto("LIMITE_RESSALVAS", 201), "Há mais de 200 diferenças. Esta execução não pode ser fechada.");
  assert.deepEqual(Object.values(f.SITUACAO_LABEL), ["Aberta", "Fechada", "Fechada com ressalvas"]);
  assert.equal(f.TEXTO_SEM_VINCULO, "Para fechar, é preciso ter acesso de Operação concedido nesta empresa.");
  assert.deepEqual([pronta, bloqueada, fechada, { ...pronta, podeFechar: false }].map((item) => f.semVinculo(como(item))), [false, false, false, true]);
});

test("motivo: obrigatório, 500 caracteres contados por caractere, sem caractere invisível", () => {
  assert.equal(f.erroDoMotivo(" \n "), "Informe o motivo.");
  assert.equal(f.erroDoMotivo("\u{1F9FE}".repeat(500)), undefined);
  assert.equal(f.erroDoMotivo("a".repeat(501)), "Use até 500 caracteres. Há 501.");
  assert.match(f.erroDoMotivo("a\u0007b")!, /invisível/);
});

test("recusas do envio: conflito e já fechada com o texto do servidor, sem vínculo, campo e falha que pode ter gravado", async () => {
  const falha = async (reply: Resposta) => {
    servidor(reply);
    const acao = await f.fechar(ALVO, { motivo: "a", versaoEsperada: pronta.versao }, vivo());
    assert.ok(acao?.type === "falhou");
    return acao.aviso;
  };
  assert.deepEqual(await falha(erro(409, "FECHAMENTO_CONFLITANTE", CONFLITO)), { kind: "recusado", texto: CONFLITO });
  assert.deepEqual(await falha(erro(409, "EXECUCAO_JA_FECHADA", "Esta execução já foi fechada.")), { kind: "recusado", texto: "Esta execução já foi fechada." });
  for (const code of ["FECHAMENTO_SEM_VINCULO", "FORBIDDEN"]) {
    assert.deepEqual(await falha(erro(403, code)), { kind: "recusado", texto: f.TEXTO_SEM_VINCULO });
  }
  assert.equal((await falha(erro(422, "INVALID"))).kind, "campo");
  for (const [reply, gravou] of [[erro(404, "CONCILIACAO_NAO_ENCONTRADA"), false], [erro(422, "AMBIENTE_NAO_SUPORTADO"), false],
    [erro(503, "SERVICE_UNAVAILABLE"), true], ["sem rede", true]] as const) {
    const aviso = await falha(reply);
    assert.ok(aviso.kind === "envio");
    assert.equal(/pode ter sido gravado/.test(aviso.error.message), gravou);
    if (reply !== "sem rede") assert.equal(aviso.error.correlationId, "protocolo-1");
  }
});

test("resposta atrasada de outra execução é descartada, com sucesso ou erro", async () => {
  for (const reply of [ok(), erro(503, "SERVICE_UNAVAILABLE"), "sem rede"] as const) {
    for (const pedir of [(s: AbortSignal) => f.ler(ALVO, s), (s: AbortSignal) => f.fechar(ALVO, { motivo: "a", versaoEsperada: "" }, s)]) {
      const saiu = new AbortController();
      servidor(reply);
      const pedido = pedir(saiu.signal);
      saiu.abort();
      assert.equal(await pedido, undefined);
    }
  }
});

test("estado: aviso fica até a leitura voltar; falha não apaga o que já estava na tela", () => {
  const revisao = como({});
  const recusado: f.Aviso = { kind: "recusado", texto: CONFLITO };
  assert.deepEqual(f.reduzir(f.INICIAL, { type: "lido", revisao }), { revisao, aviso: undefined });
  const lendo = f.reduzir({ revisao, aviso: recusado }, { type: "ler" });
  assert.deepEqual(lendo, { revisao, aviso: recusado, fase: "lendo" });
  assert.deepEqual(f.reduzir(lendo, { type: "lido", revisao }), { revisao, aviso: { kind: "recarregado" } });
  assert.deepEqual(f.reduzir({ fase: "lendo", aviso: recusado }, { type: "lido", revisao }), { revisao, aviso: { kind: "recarregado" } });
  const aviso: f.Aviso = { kind: "leitura", error: new ApiError(503, "x") };
  assert.deepEqual(f.reduzir(lendo, { type: "falhou", aviso }), { revisao, aviso });
});

// ---- Tela ----
// Sem navegador nos testes: `fechamento.tsx` roda com hooks mínimos, os pedidos passam pela lib real e a árvore é renderizada
// pelos componentes da casa. Largura, foco visível e contraste são conferidos no navegador.

const WEB = new URL("../src/", import.meta.url).href;
const TELA = new URL("pages/runs/fechamento.tsx", WEB).href;
/** Componentes de apoio não são o alvo deste teste: com este esquema, ficam fora da medição de cobertura. */
const APOIO = "cbs-apoio:";
const caminhoDe = (url: string) => fileURLToPath(url.replace(APOIO, "file:"));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL === TELA) return { url: "cbs-hooks:react", format: "module", shortCircuit: true };
    if (specifier.startsWith("@/lib/")) {
      const lib = new URL(`${specifier.slice(2)}.ts`, WEB).href;
      return specifier === "@/lib/router" ? { url: APOIO + new URL("lib/router.tsx", WEB).pathname, format: "module", shortCircuit: true } : next(lib, context);
    }
    if (specifier.startsWith("@/")) {
      return { url: APOIO + new URL(`${specifier.slice(2)}.tsx`, WEB).pathname, format: "module", shortCircuit: true };
    }
    if (context.parentURL?.startsWith(APOIO)) return next(specifier, { ...context, parentURL: pathToFileURL(caminhoDe(context.parentURL)).href });
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "cbs-hooks:react") {
      return { format: "module", shortCircuit: true, source: ["useEffect", "useReducer", "useRef", "useState"]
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
  : arvore === null || typeof arvore !== "object" || !("props" in arvore) ? []
  : [arvore as No, ...nos((arvore as No).props.children), ...nos((arvore as No).props.actions)];

/** Uma tela montada: guarda os hooks, refaz a árvore a cada mudança e roda os efeitos cujas dependências mudaram. */
async function montar() {
  const celulas: unknown[] = [];
  const efeitos: { deps: unknown[]; limpar?: (() => void) | void }[] = [];
  const focos: string[] = [];
  let [celula, efeito, pendentes] = [0, 0, [] as (() => void)[]];
  const guardar = (inicial: () => unknown) => {
    const posicao = celula++;
    if (!(posicao in celulas)) celulas[posicao] = inicial();
    return posicao;
  };
  (globalThis as Record<string, unknown>).cbsHooks = {
    useState: (inicial: unknown) => { const i = guardar(() => inicial); return [celulas[i], (valor: unknown) => { celulas[i] = valor; }]; },
    useReducer: (reducer: (estado: unknown, acao: unknown) => unknown, inicial: unknown) => {
      const i = guardar(() => inicial);
      return [celulas[i], (acao: unknown) => { celulas[i] = reducer(celulas[i], acao); }];
    },
    useRef: (inicial: unknown) => celulas[guardar(() => ({ current: inicial }))],
    useEffect: (rodar: () => (() => void) | void, deps: unknown[]) => {
      const i = efeito++;
      if (efeitos[i]?.deps.every((dep, n) => Object.is(dep, deps[n]))) return;
      pendentes.push(() => { efeitos[i] = { deps, limpar: rodar() }; });
    },
  };
  const { Fechamento } = await import("../src/pages/runs/fechamento.tsx");
  let arvore: No;
  const desenhar = () => {
    for (let volta = 0; volta < 5; volta += 1) {
      [celula, efeito, pendentes] = [0, 0, []];
      arvore = Fechamento(ALVO) as No;
      for (const no of nos(arvore)) {
        const ref = no.props.ref as { current: unknown } | undefined;
        if (ref) ref.current = no.props.tabIndex === -1 ? { focus: () => focos.push("mensagem") }
          : { querySelector: () => ({ focus: () => focos.push("campo") }) };
      }
      if (pendentes.length === 0) return;
      pendentes.forEach((rodar) => rodar());
    }
  };
  const esperar = async () => { for (let i = 0; i < 3; i += 1) { await new Promise((pronto) => setImmediate(pronto)); desenhar(); } };
  const achar = (texto: string) => nos(arvore).find((no) => typeof no.type !== "string" && no.props.children === texto);
  desenhar();
  return {
    focos, esperar, desenhar,
    html: () => renderToStaticMarkup(arvore),
    clicar: (texto: string) => { (achar(texto)!.props.onClick as () => void)(); desenhar(); },
    enviar: () => {
      let impedido = false;
      const form = nos(arvore).find((no) => no.type === "form")!;
      (form.props.onSubmit as (evento: object) => void)({ preventDefault: () => { impedido = true; } });
      assert.ok(impedido, "o navegador não envia o formulário");
      desenhar();
    },
    digitar: (value: string) => {
      const campo = nos(arvore).find((no) => no.props.label === "Motivo do fechamento")!;
      const textarea = (campo.props.children as unknown as (props: object) => No)({});
      (textarea.props.onChange as (evento: object) => void)({ target: { value } });
      desenhar();
    },
    repetir: () => {
      (nos(arvore).find((no) => no.props.onRetry)!.props.onRetry as () => void)();
      desenhar();
    },
    desmontar: () => efeitos.forEach((item) => item.limpar?.()),
  };
}
/** Texto visível, sem marcação. */
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("tela: carrega, mostra ressalvas com valor original e fecha com a versão vista", async () => {
  const calls = servidor(ok(), ok(fechada, 201));
  const tela = await montar();
  assert.match(texto(tela.html()), /Carregando o fechamento/);
  await tela.esperar();
  const aberta = texto(tela.html());
  for (const parte of ["Fechamento da execução", "Registro interno. Não é aprovação fiscal.", "Aberta", "Motivo do fechamento", "Fechar execução",
    "Não é possível desfazer.", "Ressalvas: 1", "Divergente", "R$ 80,00", "R$ 80,10", "+R$ 0,10", "Justificativa de Pessoa Um", "Chamado 1",
    "Parecer de Pessoa Dois", "Recarregar situação"]) assert.ok(aberta.includes(parte), `tela sem ${parte}`);
  assert.doesNotMatch(aberta, /Relatório parcial/);
  assert.deepEqual(tela.focos, [], "a leitura inicial não rouba o foco");
  tela.digitar("  Período conferido ");
  tela.enviar();
  assert.match(tela.html(), /aria-busy="true"/);
  assert.match(texto(tela.html()), /Fechando/);
  tela.enviar();
  tela.clicar("Recarregar situação");
  await tela.esperar();
  assert.equal(calls.length, 2, "nem segundo envio nem releitura durante o pedido");
  assert.deepEqual(JSON.parse(calls[1].body!), { motivo: "Período conferido", versaoEsperada: pronta.versao });
  const depois = texto(tela.html());
  for (const parte of ["Execução fechada.", "Fechada com ressalvas", "Período conferido", "Fechada por", "Pessoa Dois"]) {
    assert.ok(depois.includes(parte), `fechada sem ${parte}`);
  }
  assert.doesNotMatch(depois, /Fechar execução|Recarregar situação/);
  assert.deepEqual(tela.focos, ["mensagem"]);
});

test("tela: motivo vazio e 422 marcam o campo com foco; digitar limpa o erro", async () => {
  servidor(ok(), erro(422, "INVALID"));
  const tela = await montar();
  await tela.esperar();
  tela.enviar();
  assert.match(texto(tela.html()), /Informe o motivo\./);
  assert.match(tela.html(), /aria-invalid="true"/);
  tela.digitar("a");
  assert.doesNotMatch(texto(tela.html()), /Informe o motivo\./);
  tela.enviar();
  await tela.esperar();
  assert.match(texto(tela.html()), /O servidor não aceitou o motivo/);
  assert.deepEqual(tela.focos, ["campo", "campo"]);
});

test("tela: conflito mantém o motivo; recarregar mostra o bloqueio novo e tira o formulário", async () => {
  servidor(ok(), erro(409, "FECHAMENTO_CONFLITANTE", CONFLITO), ok(bloqueada));
  const tela = await montar();
  await tela.esperar();
  tela.digitar("Período conferido");
  tela.enviar();
  await tela.esperar();
  assert.ok(texto(tela.html()).includes(CONFLITO));
  assert.match(tela.html(), /<textarea[^>]*>Período conferido<\/textarea>/);
  tela.clicar("Recarregar situação");
  assert.match(texto(tela.html()), /Recarregando/);
  await tela.esperar();
  const html = tela.html();
  assert.match(texto(html), /Situação recarregada\..*Há 3 diferenças sem justificativa aceita\./);
  assert.doesNotMatch(html, /<form/);
  assert.deepEqual(tela.focos, ["mensagem", "mensagem"]);
});

test("tela: sem cobertura mostra Relatório parcial; sem vínculo diz o que falta; ressalva sem evidência", async () => {
  servidor(ok({ ...bloqueada, relatorioParcial: true, bloqueios: [{ codigo: "COBERTURA_INSUFICIENTE", quantidade: null }] }));
  const parcial = await montar();
  await parcial.esperar();
  assert.match(texto(parcial.html()), /Relatório parcial.*A cobertura do período não está comprovada\./);
  servidor(ok({ ...pronta, podeFechar: false, ressalvas: [{ ...ressalva, chave: "CURTA", evidencia: null }] }));
  const leitura = await montar();
  await leitura.esperar();
  assert.ok(texto(leitura.html()).includes(f.TEXTO_SEM_VINCULO));
  assert.doesNotMatch(leitura.html(), /<form|Referência da evidência/);
});

test("tela: falha de leitura oferece repetir; falha de envio mostra o protocolo; sair cancela o pedido", async () => {
  const calls = servidor(erro(503, "SERVICE_UNAVAILABLE"), ok(), erro(503, "SERVICE_UNAVAILABLE"), ok(fechada));
  const tela = await montar();
  await tela.esperar();
  assert.match(texto(tela.html()), /Não foi possível carregar o fechamento.*protocolo-1/);
  tela.repetir();
  await tela.esperar();
  tela.digitar("a");
  tela.enviar();
  await tela.esperar();
  assert.match(texto(tela.html()), /Não foi possível fechar.*pode ter sido gravado.*protocolo-1/);
  tela.clicar("Recarregar situação");
  tela.desmontar();
  await tela.esperar();
  assert.equal(calls.length, 4);
  assert.doesNotMatch(texto(tela.html()), /Fechada/, "a resposta depois de sair não muda a tela");
});

test("tela: montada por escopo e execução, sem estilo solto nem link feito com o texto digitado", () => {
  const read = (path: string) => readFileSync(new URL(path, WEB), "utf8");
  assert.match(read("pages/runs/index.tsx"), /<Fechamento key=\{`\$\{scopeKey\}:\$\{run\}:\$\{versao\}`\}/);
  assert.match(read("pages/runs/index.tsx"), /state\.page\?\.runId === run && !runScopeMismatch\(/);
  const tela = read("pages/runs/fechamento.tsx");
  assert.doesNotMatch(tela, /StatusBadge|href=|dangerouslySetInnerHTML|#[0-9a-fA-F]{3,8}\b|style=|outline-none|useAuth|acessos/);
  for (const valor of ["formatMoney(item.rfb)", "formatMoney(item.sap)", "formatSignedMoney(item.delta)"]) {
    assert.ok(tela.includes(`<span className="whitespace-nowrap">{${valor}}</span>`), `${valor} pode quebrar entre R$ e o número`);
  }
});
