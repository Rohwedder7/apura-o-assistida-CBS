import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
// Importação por espaço de nomes: função ausente reprova só o próprio teste, não o arquivo inteiro.
import * as runs from "../src/lib/conciliacoes.ts";
import type { PaginaResultados } from "../src/lib/conciliacoes.ts";
import type { ApiError } from "../src/lib/api.ts";
import type { RunScope } from "../src/lib/url-state.ts";

/** Run de dados gravados (SPEC 04A-2b.2; contrato no adendo do ADR 012). Tudo sintético. */
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function respond(status: number, body: unknown): void {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
}
const unexpected = (error: ApiError) => error.message === "Resposta inesperada do servidor.";

const SCOPE: RunScope = { ambiente: "demo", raiz: "00123456", pa: "2026-08" };
const RUN = "00000000-0000-4000-8000-0000000000c1";
const RES = "00000000-0000-4000-8000-0000000000c2";
const LOTE_SAP = "00000000-0000-4000-8000-0000000000d1";
const LOTE_RFB = "00000000-0000-4000-8000-0000000000d2";
const FATO = "00000000-0000-4000-8000-0000000000d3";
const KEY = "35260800123456000100550010000000021000000020";
const REGRA = "debito-apurado-gravado-v1";

const GRAVADA = { tipo: "DADOS_GRAVADOS", coberturaOrigem: "DERIVADA", rfb: 4, sap: 5 };
const SINTETICA = { tipo: "SINTETICA_SOFTWARE", coberturaOrigem: "INJETADA", rfb: 4, sap: 5 };
const porStatusGravado = { CONCILIADO: 1, DIVERGENTE: 1, DENTRO_DA_TOLERANCIA: 0, SO_RECEITA: 0, SO_SAP: 0, COBERTURA_PENDENTE: 2, AMBIGUO: 1, NAO_COMPARAVEL: 0 };
const contagens = { grupos: 5, pares: 2, conciliados: 1, divergentes: 1, dentroDaTolerancia: 0, unilaterais: 0, porStatus: porStatusGravado };
const contagensAE = { grupos: 5, pares: 3, conciliados: 2, divergentes: 1, dentroDaTolerancia: 0, unilaterais: 2,
  porStatus: { CONCILIADO: 2, DIVERGENTE: 1, SO_SAP: 1, SO_RECEITA: 1 } };
const resumo = {
  runId: RUN, aprovacaoFiscal: "NAO_APROVADA", evidencia: GRAVADA,
  manifesto: { escopo: { ambiente: "demo", baseCnpj: "00123456", pa: "2026-08" }, corte: "2026-09-15T01:30:00.000Z", layout: "sap-sint-1",
    regraVersao: REGRA, tolerancia: "0.00", agregacao: {} },
  hashResultado: "a".repeat(64), chaveExecucao: "b".repeat(64), entradaSha256: "c".repeat(64), contagens,
  ponte: { totalSap: "182.20", totalRfb: "180.00", diferencaTotais: "2.20", somaDeltasPares: "2.20", somaSoSap: "0.00",
    somaSoReceita: "0.00", ponteCalculada: "2.20", fecha: true, naoElegiveis: [] },
  totalGrupos: 5, criadoEm: "2026-09-15T01:31:00.123456Z",
};
const identidade = { pa: "2026-08", natureza: "DEBITO", modelo: "55", origem: "0", chave: KEY, metrica: "DEBITO_APURADO" };
const valores = { rfb: "80.00", sap: "82.20", delta: "2.20", efeitoPonte: "2.20" };
const composicao = { rfb: [{ itemId: `rfb:${FATO}`, valor: "80.00" }], sap: [{ itemId: `sap:${LOTE_SAP}:2`, valor: "82.20" }] };
const item = { id: RES, ordinal: 2, identidade, status: "DIVERGENTE", motivo: null, ladoObservado: null, ...valores, composicao };
const pagina = { ...resumo, itens: [item], proximoCursor: null };

const linhaRfb = { ...composicao.rfb[0], batchId: LOTE_RFB, ordinal: 1, sourcePointer: "/debitos/0" };
const linhaSap = { ...composicao.sap[0], importId: LOTE_SAP, ordinal: 2, sheet: "Débitos", line: 3 };
const detalhe = {
  id: RES, runId: RUN, aprovacaoFiscal: "NAO_APROVADA", evidencia: GRAVADA, hashResultado: "a".repeat(64), criadoEm: resumo.criadoEm,
  ordinal: 2, identidade, status: "DIVERGENTE", motivo: null, ladoObservado: null, ...valores,
  linhasRfb: [linhaRfb] as unknown[], linhasSap: [linhaSap] as unknown[], rastreabilidade: "PONTEIRO_PERSISTIDO",
};
const detalheSintetico = { ...detalhe, evidencia: SINTETICA, rastreabilidade: "ITEM_ID_INJETADO", linhasRfb: composicao.rfb, linhasSap: composicao.sap };

/** Lê pelo mesmo caminho da tela (fetch + schema) e devolve a visão do detalhe. */
async function view(body: unknown) {
  respond(200, body);
  return runs.toDetailView(await runs.fetchDetail(RES, SCOPE));
}
async function origens(body: unknown) {
  const detail = await view(body);
  assert.equal(detail.fonte, "gravada");
  if (detail.fonte !== "gravada") throw new Error("fonte inesperada");
  const pares = (linhas: typeof detail.linhasRfb) => linhas.map((linha) => linha.origem?.map(({ rotulo, texto }) => [rotulo, texto]) ?? null);
  return { rfb: pares(detail.linhasRfb), sap: pares(detail.linhasSap) };
}
const stateWith = (body: object): runs.ResultsState => ({ runId: RUN, scope: "x", loading: false, page: body as PaginaResultados });

test("A1 a lista de um run gravado abre, com evidência, valores em string e situação", async () => {
  respond(200, pagina);
  const page = await runs.fetchResults(RUN, SCOPE, undefined);
  assert.deepEqual(page.evidencia, GRAVADA);
  assert.equal(page.itens[0].sap, "82.20");
  assert.equal(runs.runScopeMismatch(page.manifesto.escopo, SCOPE), undefined);
});

test("A1 o detalhe de um run gravado abre, com dinheiro em string", async () => {
  const detail = await view(detalhe);
  assert.equal(detail.fonte, "gravada");
  assert.equal(detail.delta, "2.20");
  assert.equal(detail.linhasSap[0].valor, "82.20");
  assert.equal(detail.linhasRfb[0].itemId, `rfb:${FATO}`);
});

test("A2 lista: tipo e cobertura só valem nos dois pares do contrato", async () => {
  for (const evidencia of [
    { ...GRAVADA, coberturaOrigem: "INJETADA" }, { ...SINTETICA, coberturaOrigem: "DERIVADA" },
    { ...GRAVADA, coberturaOrigem: "COMPLETA" }, { ...GRAVADA, tipo: "REAL" },
  ]) {
    respond(200, { ...pagina, evidencia });
    await assert.rejects(runs.fetchResults(RUN, SCOPE, undefined), unexpected, JSON.stringify(evidencia));
  }
  respond(200, { ...pagina, aprovacaoFiscal: "APROVADA" });
  await assert.rejects(runs.fetchResults(RUN, SCOPE, undefined), unexpected);
});

test("A2 detalhe: rastreabilidade, evidência e formato das linhas não se misturam; origem pela metade é recusada", async () => {
  const sap = (campos: object) => ({ ...detalhe, linhasSap: [{ ...linhaSap, ...campos }] });
  const rfb = (campos: object) => ({ ...detalhe, linhasRfb: [{ ...linhaRfb, ...campos }] });
  const casos: Record<string, unknown> = {
    "gravada com rastreabilidade sintética": { ...detalhe, rastreabilidade: "ITEM_ID_INJETADO" },
    "sintética com rastreabilidade gravada": { ...detalhe, evidencia: SINTETICA },
    "sintética com ponteiro e linhas simples": { ...detalheSintetico, rastreabilidade: "PONTEIRO_PERSISTIDO" },
    "cobertura trocada": { ...detalhe, evidencia: { ...GRAVADA, coberturaOrigem: "INJETADA" } },
    "SAP sem chaves de origem": { ...detalhe, linhasSap: composicao.sap },
    "Receita sem chaves de origem": { ...detalhe, linhasRfb: composicao.rfb },
    "SAP sem a chave sheet": sap({ sheet: undefined }),
    "Receita sem a chave sourcePointer": rfb({ sourcePointer: undefined }),
    "SAP sem linha": sap({ line: null }),
    "SAP sem ordinal": sap({ ordinal: null }),
    "SAP sem lote": sap({ importId: null }),
    "SAP só com aba": sap({ importId: null, ordinal: null, line: null }),
    "Receita sem ordinal": rfb({ ordinal: null }),
    "Receita sem lote": rfb({ batchId: null }),
    "Receita só com ponteiro": rfb({ batchId: null, ordinal: null }),
    "dinheiro numérico na linha": sap({ valor: 82.2 }),
    "dinheiro numérico no total": { ...detalhe, sap: 82.2 },
  };
  for (const [nome, body] of Object.entries(casos)) {
    respond(200, body);
    await assert.rejects(runs.fetchDetail(RES, SCOPE), unexpected, nome);
  }
});

test("A2 o POST do run sintético recusa resposta gravada", async () => {
  respond(201, { ...resumo, created: true });
  await assert.rejects(runs.createRun(runs.buildRunBody()), unexpected);
});

test("A3 a origem aparece dos dois lados: lote, aba e linha do SAP; lote e ponteiro da Receita", async () => {
  assert.deepEqual(await origens(detalhe), {
    rfb: [[["Lote da Receita", LOTE_RFB], ["Ponteiro no arquivo", "/debitos/0"]]],
    sap: [[["Lote SAP", LOTE_SAP], ["Aba", "Débitos"], ["Linha do arquivo", "3"]]],
  });
  // Ambíguo: cada linha do SAP mantém a própria origem.
  const duas = await origens({ ...detalhe, status: "AMBIGUO", linhasSap: [linhaSap, { ...linhaSap, ordinal: 3, line: 4 }] });
  assert.deepEqual(duas.sap.map((origem) => origem?.at(-1)), [["Linha do arquivo", "3"], ["Linha do arquivo", "4"]]);
});

test("A4 ausência vira texto: CSV sem aba, ponteiro nulo e origem não encontrada", async () => {
  const semAba = await origens({ ...detalhe, linhasSap: [{ ...linhaSap, sheet: null }], linhasRfb: [{ ...linhaRfb, sourcePointer: null }] });
  assert.deepEqual(semAba.sap[0]?.[1], ["Aba", "Sem aba registrada"]);
  assert.deepEqual(semAba.rfb[0]?.[1], ["Ponteiro no arquivo", "Não informado"]);
  const perdida = {
    ...detalhe, linhasRfb: [{ ...linhaRfb, batchId: null, ordinal: null, sourcePointer: null }],
    linhasSap: [{ ...linhaSap, importId: null, ordinal: null, sheet: null, line: null }],
  };
  assert.deepEqual(await origens(perdida), { rfb: [null], sap: [null] });
  assert.equal((await view(perdida)).linhasSap[0].valor, "82.20");
  assert.equal(runs.ORIGEM_NAO_ENCONTRADA,
    "Origem não encontrada neste escopo. O valor gravado na execução continua exibido.");
});

test("A5 detalhe: rastreabilidade e pendências seguem o tipo do run", async () => {
  const gravado = await view(detalhe);
  assert.equal(gravado.rastreabilidade,
    "Cada linha mostra a origem gravada, quando encontrada: lote, aba e linha do arquivo SAP; lote e ponteiro do arquivo da Receita.");
  assert.deepEqual(gravado.pendencias, ["tratativas"]);
  const sintetico = await view(detalheSintetico);
  assert.equal(sintetico.fonte, "sintetica");
  assert.deepEqual(sintetico.pendencias, ["origem", "tratativas"]);
  assert.deepEqual(sintetico.linhasSap, composicao.sap);
  // Chave a mais em linha sintética continua descartada, como antes.
  const extra = await view({ ...detalheSintetico, linhasSap: [linhaSap] });
  assert.deepEqual(extra.linhasSap, composicao.sap);
});

test("04A-2b.5 chave fora de 44 dígitos: motivo em palavras, chave como veio, valor e origem no detalhe", async () => {
  const fora = {
    ...detalhe, status: "NAO_COMPARAVEL", motivo: "CHAVE_FORA_DO_FORMATO_44", sap: null, delta: null, efeitoPonte: null,
    identidade: { ...identidade, chave: "SINTETICA-NFE-0001" }, linhasSap: [],
  };
  const aberto = await view(fora);
  assert.equal(aberto.motivo, "Chave da Receita fora do formato de 44 dígitos");
  assert.deepEqual([aberto.chave, aberto.status, aberto.rfb, aberto.sap],
    ["SINTETICA-NFE-0001", { label: "Não comparável" }, detalhe.rfb, null]);
  assert.equal(aberto.linhasRfb.length, 1);
});

test("A5 cabeçalho do run gravado: textos aprovados e nenhum texto sintético", () => {
  const header = runs.runHeader(RUN, stateWith(pagina));
  assert.equal(header.titulo, "Execução sobre dados gravados");
  assert.equal(header.selo, "Premissas provisórias, sem aprovação fiscal");
  assert.equal(header.descricao, "Conciliação dos dados da Receita e do SAP já gravados no ambiente Demonstração, até o corte registrado. "
    + "Abrir esta tela não recalcula a execução nem consulta a Receita Federal.");
  assert.equal(header.aviso?.destaque, "Premissas provisórias, não aprovadas.");
  assert.equal(header.aviso?.texto, "Só o débito apurado é comparado. O modelo do SAP vem das posições 21 e 22 da chave, e a origem do SAP é "
    + "considerada 0. Duas ou mais linhas do SAP para o mesmo documento não são somadas: o grupo fica Ambíguo. Tolerância de R$ 0,00. "
    + "A cobertura do SAP nunca é considerada completa; por isso, documento presente em um só lado fica em Cobertura pendente. "
    + "Documento com chave fora do formato de 44 dígitos não é comparado: fica Não comparável, fora dos totais da comparação, "
    + "com o valor registrado no grupo.");
  const evidencia = runs.evidenciaView(pagina as unknown as PaginaResultados);
  assert.deepEqual(evidencia, { tipo: "Dados gravados", cobertura: "Derivada dos dados gravados", corte: "14/09/2026, 22:30:00 (horário de Brasília)" });
  assert.doesNotMatch(JSON.stringify([header, evidencia]), /sint[ée]tic|injetad/i);
});

test("A5 aviso: a tolerância vem do run e regra desconhecida não recebe premissas inventadas", () => {
  const com = (campos: object) => runs.runHeader(RUN, stateWith({ ...pagina, manifesto: { ...resumo.manifesto, ...campos } })).aviso;
  assert.match(com({ tolerancia: "1234.50" })?.texto ?? "", /Tolerância de R\$ 1\.234,50\./);
  const outra = com({ regraVersao: "debito-apurado-gravado-v2" });
  assert.equal(outra?.destaque, "Premissas provisórias, não aprovadas.");
  assert.match(outra?.texto ?? "", /debito-apurado-gravado-v2.*não descreve as premissas/);
  assert.doesNotMatch(outra?.texto ?? "", /Tolerância|posições 21 e 22/);
});

test("A5 cabeçalho: run A–E mantém os textos atuais e sem execução ele não vale; carregando, em erro ou de outro run fica neutro", () => {
  const sintetica = { ...pagina, evidencia: SINTETICA };
  const header = runs.runHeader(RUN, stateWith(sintetica));
  assert.equal(header.titulo, "Execução sintética");
  assert.equal(header.selo, "Evidência de software, não aprovação fiscal");
  assert.match(header.descricao ?? "", /^Executa o motor de conciliação sobre a evidência sintética fixa do caso de demonstração A–E/);
  assert.equal(header.aviso?.destaque, "Esta evidência não vem do lote SAP enviado.");
  assert.notDeepEqual(runs.runHeader(undefined, runs.initialResults), header);
  assert.deepEqual(runs.evidenciaView(sintetica as unknown as PaginaResultados),
    { tipo: "Sintética, de software", cobertura: "Injetada junto com a evidência sintética" });
  const neutro = { titulo: "Execução de conciliação" };
  assert.deepEqual(runs.runHeader(RUN, { runId: RUN, scope: "x", loading: true }), neutro);
  // Troca de run: a página do anterior ainda está no estado, mas não descreve o run da URL.
  assert.deepEqual(runs.runHeader("00000000-0000-4000-8000-0000000000ff", stateWith(pagina)), neutro);
});

test("A6 contagens: as parcelas do run gravado somam o total de grupos", () => {
  assert.equal(runs.contagensTexto(contagens),
    "5 grupos: 1 conciliado, 1 divergente, 0 dentro da tolerância, 0 presentes em um só lado, 2 com cobertura pendente e 1 ambíguo.");
});

test("A6 contagens: caso A–E idêntico ao atual, sem contar os unilaterais duas vezes", () => {
  assert.equal(runs.contagensTexto(contagensAE),
    "5 grupos: 2 conciliados, 1 divergente, 0 dentro da tolerância e 2 presentes em um só lado.");
});

test("A6 contagens: situação desconhecida vai para 'em outra situação' e a soma continua igual ao total", () => {
  const texto = runs.contagensTexto({ ...contagens, grupos: 12, porStatus: { ...porStatusGravado, AMBIGUO: 2, NAO_COMPARAVEL: 3, SITUACAO_NOVA: 3 } });
  assert.equal(texto, "12 grupos: 1 conciliado, 1 divergente, 0 dentro da tolerância, 0 presentes em um só lado, 2 com cobertura pendente, "
    + "2 ambíguos, 3 não comparáveis e 3 em outra situação.");
  const [total, ...parcelas] = (texto.match(/\d+/g) ?? []).map(Number);
  assert.equal(parcelas.reduce((soma, parcela) => soma + parcela, 0), total);
});

test("A7 a coluna dos resultados não alarga com a tabela: quem rola é a região, não a página", () => {
  const source = readFileSync(new URL("../src/pages/runs/index.tsx", import.meta.url), "utf8");
  // Coluna implícita `auto` cresce até o min-w-[720px] da tabela; minmax(0,1fr) deixa a região overflow-x-auto rolar.
  assert.match(source, /<div className="grid min-w-0 grid-cols-\[minmax\(0,1fr\)\] gap-5">\s*<Panel title="Execuções registradas"/);
});
