import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { ApiError } from "../src/lib/api.ts";
import { PENDING } from "../src/lib/capabilities.ts";
import * as t from "../src/lib/tratativas.ts";

/** Tratativa no detalhe do resultado (SPEC 04D-1 e 04D-2, ADR 022, AT-13). Tudo sintético; `fetch` é sempre falso. */
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

type Call = { url: string; method?: string; body?: string };
function servidor(...replies: ({ status: number; body: unknown } | "sem rede")[]): Call[] {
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
const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const vivo = () => new AbortController().signal;

const RESULTADO = "00000000-0000-4000-8000-0000000000b1";
const RUN = "00000000-0000-4000-8000-0000000000e1";
const CASO = "00000000-0000-5000-8000-0000000000c1";
const ALVO: t.Alvo = { resultadoId: RESULTADO, raiz: "00123456" };
const evento = {
  revisao: 1, tipo: "ANALISE", proprio: true, situacao: "EM_ANALISE", motivo: "Conferir a nota", evidencia: null, autorNome: "Pessoa Sintética",
  ocorridoEm: "2027-02-10T12:00:00.123456Z", resultadoId: RESULTADO, runId: RUN, rfb: "80.00", sap: "80.10", delta: "0.10",
};
const emAberto = { acoes: ["ANALISE", "PROPOSTA"], bloqueio: null, valoresDiferentesDoAceite: false };
const aberta = { casoId: CASO, situacao: "ABERTA", revisao: 0, eventos: [], ...emAberto };
const emAnalise = { casoId: CASO, situacao: "EM_ANALISE", revisao: 1, eventos: [evento], ...emAberto };
const proposta = { ...emAnalise, situacao: "PROPOSTA", acoes: ["ANALISE", "ACEITE"],
  eventos: [{ ...evento, tipo: "PROPOSTA", situacao: "PROPOSTA", evidencia: "Chamado 1" }] };
const aceita = { ...proposta, situacao: "ACEITA", acoes: ["REABERTURA"], revisao: 2,
  eventos: [proposta.eventos[0], { ...evento, revisao: 2, tipo: "ACEITE", situacao: "ACEITA", motivo: "Conferido" }] };
const erro = (status: number, code: string, message = "Texto do servidor") =>
  ({ status, body: { code, message, correlationId: "protocolo-1", retryable: false } });

const pronto = async (body: unknown = aberta): Promise<t.Estado> => {
  servidor({ status: 200, body });
  return t.reduzir(t.INICIAL, (await t.ler(ALVO, vivo()))!);
};
const CORPO: t.Corpo = { resultadoId: RESULTADO, revisaoEsperada: 0, tipo: "ANALISE", situacao: "EM_ANALISE", motivo: "Conferir a nota", evidencia: null };

test("A1 lê o caso no escopo da tela e mostra aberta sem registro", async () => {
  const calls = servidor({ status: 200, body: aberta });
  const estado = t.reduzir(t.INICIAL, (await t.ler(ALVO, vivo()))!);
  assert.equal(calls[0].url, `/api/v1/resultados/${RESULTADO}/caso?environment=demo&baseCnpj=00123456`);
  assert.deepEqual(estado, { caso: aberta });
  assert.equal(t.SITUACAO_LABEL[estado.caso!.situacao], "Aberta");
  assert.deepEqual([t.SITUACAO_LABEL.EM_ANALISE, t.SITUACAO_LABEL.AGUARDANDO], ["Em análise", "Aguardando informação"]);
});

test("A1 registra com a revisão vista e troca o histórico pelo que o servidor devolveu", async () => {
  const antes = await pronto();
  const calls = servidor({ status: 201, body: emAnalise });
  const enviando = t.reduzir(antes, { type: "enviar" });
  assert.equal(enviando.fase, "enviando");
  const depois = t.reduzir(enviando, (await t.registrar(ALVO, CASO, CORPO, vivo()))!);
  assert.deepEqual([calls[0].method, calls[0].url], ["POST", `/api/v1/casos/${CASO}/eventos?environment=demo&baseCnpj=00123456`]);
  assert.deepEqual(JSON.parse(calls[0].body!), CORPO);
  assert.deepEqual(depois, { caso: emAnalise, aviso: { kind: "registrado" } });
});

test("resposta fora do contrato é erro: valor numérico, situação desconhecida e revisão que não bate", async () => {
  for (const body of [
    { ...emAnalise, eventos: [{ ...evento, delta: 0.1 }] },
    { ...emAnalise, situacao: "RESOLVIDA" },
    { ...emAnalise, revisao: 2 },
    { ...emAnalise, acoes: ["RESOLVER"] },
    { ...emAnalise, bloqueio: "OUTRO" },
    { ...emAnalise, eventos: [{ ...evento, proprio: undefined }] },
  ]) {
    servidor({ status: 200, body });
    const estado = t.reduzir(t.INICIAL, (await t.ler(ALVO, vivo()))!);
    assert.equal(estado.caso, undefined);
    assert.equal(estado.aviso?.kind, "leitura");
  }
});

test("campos: motivo obrigatório, 500 caracteres contados por caractere, evidência opcional", () => {
  const campos = { opcao: "AGUARDANDO", motivo: "  a\nb ", evidencia: "  " } as const;
  assert.deepEqual(t.validar(campos), { registro: { tipo: "ANALISE", situacao: "AGUARDANDO", motivo: "a\nb", evidencia: null } });
  const cheio = "\u{1F9FE}".repeat(500);
  assert.deepEqual(t.validar({ ...campos, motivo: cheio, evidencia: cheio }),
    { registro: { tipo: "ANALISE", situacao: "AGUARDANDO", motivo: cheio, evidencia: cheio } });
  assert.deepEqual(t.validar({ ...campos, motivo: " \n " }), { erros: { motivo: "Informe o motivo." } });
  const longo = "a".repeat(501);
  assert.deepEqual(t.validar({ ...campos, motivo: longo, evidencia: longo }), { erros: {
    motivo: "Use até 500 caracteres. Há 501.", evidencia: "Use até 500 caracteres. Há 501.",
  } });
  const invalido = t.validar({ ...campos, motivo: "a\u0007b" });
  assert.ok("erros" in invalido && invalido.erros.motivo && !invalido.erros.evidencia);
});

test("A2 conflito: texto aprovado, histórico anterior mantido e recarregar troca a revisão", async () => {
  const antes = await pronto();
  servidor(erro(409, "REVISAO_CONFLITANTE"));
  const conflito = t.reduzir(t.reduzir(antes, { type: "enviar" }), (await t.registrar(ALVO, CASO, CORPO, vivo()))!);
  assert.deepEqual(conflito, { caso: aberta, aviso: { kind: "conflito" } });
  assert.equal(t.TEXTO_CONFLITO, "Outra pessoa registrou antes. Recarregue o histórico e confira antes de enviar.");
  const lendo = t.reduzir(conflito, { type: "ler" });
  assert.deepEqual(lendo, { caso: aberta, aviso: { kind: "conflito" }, fase: "lendo" }, "o aviso fica até a leitura voltar");
  servidor({ status: 200, body: emAnalise });
  assert.deepEqual(t.reduzir(lendo, (await t.ler(ALVO, vivo()))!), { caso: emAnalise, aviso: { kind: "recarregado" } });
});

test("releitura depois do conflito: o próprio registro já gravado não convida a regravar", () => {
  const campos: t.Campos = { opcao: "EM_ANALISE", motivo: "  Conferir a nota ", evidencia: " " };
  const antes = aberta as t.Caso;
  const depois = emAnalise as t.Caso;
  assert.equal(t.jaGravado(antes, depois, campos), true);
  const comEvidencia = { ...depois, eventos: [{ ...depois.eventos[0], evidencia: "Chamado 1" }] };
  assert.equal(t.jaGravado(antes, comEvidencia, { ...campos, evidencia: " Chamado 1 " }), true);
  const reaberta = { ...depois, eventos: [{ ...depois.eventos[0], tipo: "REABERTURA" as const }] };
  assert.equal(t.jaGravado(antes, reaberta, { ...campos, opcao: "REABERTURA" }), true);
  // Mesmo nome, outra conta: quem decide é `proprio`.
  const deOutra = { ...depois, eventos: [{ ...depois.eventos[0], proprio: false }] };
  for (const outro of [
    t.jaGravado(antes, depois, { ...campos, motivo: "Outro motivo" }),
    t.jaGravado(antes, depois, { ...campos, opcao: "AGUARDANDO" }),
    t.jaGravado(antes, depois, { ...campos, evidencia: "Chamado 1" }),
    t.jaGravado(antes, deOutra, campos),
    // A situação é a mesma, mas reabrir não é analisar.
    t.jaGravado(antes, reaberta, campos),
    t.jaGravado(antes, depois, { ...campos, opcao: "REABERTURA" }),
    t.jaGravado(antes, depois, { ...campos, opcao: "" }),
    t.jaGravado(antes, antes, campos),
    // Sem registro novo desde o que a pessoa via: repetir o mesmo texto é uma escolha dela.
    t.jaGravado(depois, depois, campos),
    t.jaGravado(undefined, depois, campos),
  ]) assert.equal(outro, false);
  assert.deepEqual(t.reduzir({ caso: antes, fase: "lendo", aviso: { kind: "conflito" } }, { type: "lido", caso: depois, gravado: true }),
    { caso: depois, aviso: { kind: "jaGravado" } });
});

test("falhas do envio: 422 no campo, limite e escopo sem repetir, 403 restrita, rede com repetir", async () => {
  const falha = async (reply: Parameters<typeof servidor>[0]) => {
    servidor(reply);
    return t.reduzir({ caso: aberta as t.Caso, fase: "enviando" }, (await t.registrar(ALVO, CASO, CORPO, vivo()))!).aviso;
  };
  assert.equal((await falha(erro(422, "INVALID")))?.kind, "campo");
  for (const [reply, repetir, restrita] of [
    [erro(422, "LIMITE_EVENTOS"), false, false], [erro(404, "CASO_NAO_ENCONTRADO"), false, false],
    [erro(403, "FORBIDDEN"), false, true], [erro(403, "AUTOR_NAO_PODE_ACEITAR"), false, false],
    [erro(403, "REVISOR_SEM_VINCULO"), false, false], [erro(409, "TRANSICAO_INVALIDA"), false, false],
    [erro(409, "VALORES_ALTERADOS"), false, false], [erro(503, "SERVICE_UNAVAILABLE"), true, false], ["sem rede", true, false],
  ] as const) {
    const aviso = await falha(reply);
    assert.ok(aviso?.kind === "envio");
    assert.deepEqual([aviso.repetir, aviso.restrita], [repetir, restrita]);
    if (reply !== "sem rede") assert.equal(aviso.error.correlationId, "protocolo-1");
  }
  const rede = await falha("sem rede");
  assert.ok(rede?.kind === "envio" && /pode ter sido gravado/.test(rede.error.message));
});

test("falha ao ler guarda o protocolo; falha ao recarregar não apaga o histórico", async () => {
  servidor(erro(503, "SERVICE_UNAVAILABLE"));
  const acao = (await t.ler(ALVO, vivo()))!;
  const primeira = t.reduzir(t.INICIAL, acao);
  assert.ok(primeira.aviso?.kind === "leitura" && primeira.aviso.error instanceof ApiError);
  assert.equal(primeira.aviso.error.correlationId, "protocolo-1");
  assert.equal(t.reduzir({ caso: emAnalise as t.Caso, fase: "lendo" }, acao).caso, emAnalise);
  // Tentar de novo com sucesso: o aviso recebe o foco que estava no botão que sumiu.
  assert.deepEqual(t.reduzir(t.reduzir(primeira, { type: "ler" }), { type: "lido", caso: aberta as t.Caso }),
    { caso: aberta, aviso: { kind: "recarregado" } });
});

test("resposta atrasada de outro resultado é descartada, na leitura e no envio, com sucesso ou erro", async () => {
  for (const reply of [{ status: 200, body: aberta }, erro(503, "SERVICE_UNAVAILABLE"), "sem rede"] as const) {
    for (const pedir of [(s: AbortSignal) => t.ler(ALVO, s), (s: AbortSignal) => t.registrar(ALVO, CASO, CORPO, s)]) {
      const saiu = new AbortController();
      servidor(reply);
      const pedido = pedir(saiu.signal);
      saiu.abort();
      assert.equal(await pedido, undefined);
    }
  }
});

test("AT-13 opções vêm só de acoes; em Aguardando aceite nada vem escolhido", () => {
  const caso = (dados: object) => ({ ...emAnalise, ...dados }) as t.Caso;
  assert.deepEqual(t.opcoesDe(aberta as t.Caso), ["EM_ANALISE", "AGUARDANDO", "PROPOSTA"]);
  assert.deepEqual(t.opcoesDe(proposta as t.Caso), ["EM_ANALISE", "AGUARDANDO", "ACEITE"]);
  assert.deepEqual(t.opcoesDe(aceita as t.Caso), ["REABERTURA"]);
  assert.deepEqual(t.opcoesDe(caso({ acoes: [] })), []);
  assert.equal(t.opcaoAtual(aberta as t.Caso, undefined), "EM_ANALISE");
  assert.equal(t.opcaoAtual(caso({ acoes: [] }), undefined), "");
  assert.equal(t.opcaoAtual(caso({ situacao: "AGUARDANDO" }), undefined), "AGUARDANDO");
  assert.equal(t.opcaoAtual(proposta as t.Caso, undefined), "");
  assert.equal(t.opcaoAtual(proposta as t.Caso, "ACEITE"), "ACEITE");
  assert.equal(t.opcaoAtual(aceita as t.Caso, undefined), "REABERTURA");
  // A escolha deixou de valer depois de recarregar: a pessoa escolhe de novo, a tela não troca por ela.
  assert.equal(t.opcaoAtual(emAnalise as t.Caso, "ACEITE"), "");
  assert.deepEqual(Object.values(t.OPCOES).map((opcao) => [opcao.label, opcao.campo]), [
    ["Em análise", "Motivo"], ["Aguardando informação", "Motivo"], ["Propor justificativa", "Justificativa"],
    ["Aceitar justificativa", "Parecer do revisor"], ["Reabrir a tratativa", "Motivo da reabertura"]]);
  assert.deepEqual([t.SITUACAO_LABEL.PROPOSTA, t.SITUACAO_LABEL.ACEITA], ["Aguardando aceite", "Justificativa aceita"]);
});

test("AT-13 campos: opção obrigatória, evidência obrigatória só na proposta, situação só em análise", () => {
  const campos = { opcao: "", motivo: "a", evidencia: "" } as const;
  assert.deepEqual(t.validar(campos), { erros: { opcao: "Escolha o que registrar." } });
  assert.deepEqual(t.validar({ ...campos, motivo: "" }), { erros: { opcao: "Escolha o que registrar.", motivo: "Informe o motivo." } });
  assert.deepEqual(t.validar({ ...campos, opcao: "PROPOSTA" }), { erros: { evidencia: "Informe a referência da evidência." } });
  assert.deepEqual(t.validar({ ...campos, opcao: "PROPOSTA", motivo: "", evidencia: "b" }), { erros: { motivo: "Informe a justificativa." } });
  assert.deepEqual(t.validar({ ...campos, opcao: "PROPOSTA", evidencia: "b" }), { registro: { tipo: "PROPOSTA", motivo: "a", evidencia: "b" } });
  assert.deepEqual(t.validar({ ...campos, opcao: "ACEITE" }), { registro: { tipo: "ACEITE", motivo: "a", evidencia: null } });
  assert.deepEqual(t.validar({ ...campos, opcao: "REABERTURA" }), { registro: { tipo: "REABERTURA", motivo: "a", evidencia: null } });
});

test("AT-13 textos aprovados do bloqueio, do aceite e dos valores diferentes", () => {
  assert.equal(t.BLOQUEIO_TEXTO.PROPRIA_PROPOSTA, "Você propôs esta justificativa. O aceite precisa ser de outra pessoa com acesso de Operação a esta empresa.");
  assert.equal(t.BLOQUEIO_TEXTO.SEM_VINCULO_OPERACAO, "Para aceitar ou reabrir, é preciso ter acesso de Operação concedido nesta empresa. Peça a um administrador.");
  assert.equal(t.BLOQUEIO_TEXTO.VALORES_DIFERENTES, "Os valores desta execução são diferentes dos citados na proposta. Registre Em análise e proponha de novo.");
  assert.match(t.BLOQUEIO_TEXTO.SOMENTE_LEITURA, /somente leitura/);
  assert.match(t.BLOQUEIO_TEXTO.LIMITE_EVENTOS, /200 registros/);
  assert.equal(t.TEXTO_ACEITA, "Justificativa aceita. O valor calculado e a diferença continuam os mesmos.");
  assert.equal(t.TEXTO_VALORES_DIFERENTES, "Os valores desta execução são diferentes dos aceitos. Confira se a justificativa ainda vale.");
});

test("tela: lista ordenada, componentes da casa, resultado como chave e nada de link feito com o texto digitado", () => {
  const tela = read("pages/runs/tratativa.tsx");
  for (const parte of ["<ol", "<Textarea", "<Select", "<Badge", "<LoadingState", "<ErrorState", "aria-disabled", "Recarregar histórico",
    "Referência da evidência", "O que registrar", "Registrar"]) assert.ok(tela.includes(parte), `tratativa.tsx sem ${parte}`);
  assert.doesNotMatch(tela, /StatusBadge|href=|dangerouslySetInnerHTML|#[0-9a-fA-F]{3,8}\b|style=/);
  assert.match(read("pages/runs/detail.tsx"), /<Tratativa key=\{`\$\{raiz\}:\$\{view\.id\}`\}/);
  assert.match(read("components/ui/input.tsx"), /export function Textarea\b/);
  assert.doesNotMatch(tela, /useAuth|acessos|autorNome ===/, "quem decide é acoes e bloqueio, do servidor");
  assert.equal(PENDING.tratativas.text, "Atribuir responsável e fechar o período: indisponível (SPEC 04D).");
});

test("tela: envio anunciado, campos parados durante o pedido, foco visível e erro sem caixa própria", () => {
  const tela = read("pages/runs/tratativa.tsx");
  assert.match(tela, /<span role="status" className="sr-only">\{fase === "enviando" \? "Registrando" : ""\}<\/span>/);
  assert.match(tela, /<Select [^>]*aria-disabled=\{ocupado \|\| undefined\}/);
  assert.match(tela, /if \(!ocupado\) setOpcao/);
  assert.equal(tela.match(/readOnly=\{ocupado\}/g)?.length, 2);
  assert.doesNotMatch(tela, /outline-none/);
  assert.equal(tela.match(/<ErrorState embedded className="-mx-gutter"/g)?.length, 2);
  assert.ok(tela.includes("jaGravado("), "a releitura confere o registro da própria pessoa");
});

test("tela: no histórico cada valor monetário fica inteiro na linha", () => {
  const tela = read("pages/runs/tratativa.tsx");
  for (const valor of ["formatMoney(evento.rfb)", "formatMoney(evento.sap)", "formatSignedMoney(evento.delta)"]) {
    assert.ok(tela.includes(`<span className="whitespace-nowrap">{${valor}}</span>`), `${valor} pode quebrar entre R$ e o número`);
  }
});
