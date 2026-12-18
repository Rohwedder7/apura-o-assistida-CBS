import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRelSearch, caixaFiltrosState, caixaSortState, changeAmbienteState, changePainelState, changeVisaoState, parseRelSearch, perspectivaState,
  secaoState,
} from "../src/lib/relatorios.ts";
import {
  apisPath, apisSchema, caixaPath, caixaSchema, composicaoPath, composicaoSchema, consultaTexto, contraparteTexto, historicoPath, historicoSchema,
  ingestaoTexto, omitidoTexto,
} from "../src/lib/relatorios-caixa.ts";

// SPEC 05L: só dados sintéticos (raiz 00123456, CNPJ 99900xxx, DARF 999…).
const DARF = "99900000000000601";
const procedencia = { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo" };
const ctxLeitura = { environment: "demo", baseCnpj: "00123456", aprovacaoFiscal: "NAO_APROVADA", evidencia: "SINTETICA_SOFTWARE", procedencia };

test("05L · visao=caixa|apis na URL; filtros de documentos saem; voltar a uma visão de documentos tira o painel", () => {
  const { state, canonical } = parseRelSearch("?visao=caixa&parceiro=999&indicador=credito_saldo&secao=fornecedores&doc=" + "a".repeat(32));
  assert.equal(state.painel, "caixa");
  assert.equal(canonical, "?visao=caixa");
  assert.equal(state.parceiro, undefined);
  assert.equal(state.doc, undefined);
  assert.equal(parseRelSearch("?visao=apis&pagina=4").canonical, "?visao=apis");
  const voltar = changeVisaoState(state, "debitos");
  assert.equal(voltar.painel, undefined);
  assert.equal(buildRelSearch(voltar), "?visao=debitos");
  assert.equal(buildRelSearch(changePainelState(parseRelSearch("?visao=debitos&chave=abc").state, "apis")), "?visao=apis");
  assert.equal(changeAmbienteState(state, "homologacao").painel, "caixa", "trocar de ambiente mantém a visão Caixa");
});

test("05L · perspectiva, base de data e tipo: normalização e troca de base", () => {
  assert.equal(parseRelSearch("?visao=caixa&perspectiva=xyz").state.perspectiva, undefined);
  const rec = parseRelSearch("?visao=caixa&perspectiva=recolhimentos&tipo=2").state;
  assert.equal(rec.perspectiva, "recolhimentos");
  assert.equal(rec.tipo, undefined, "recolhimento não tem tipo");
  assert.equal(parseRelSearch("?visao=caixa&base=arrecadacao").state.base, undefined, "base de data sem intervalo volta ao PA");
  assert.equal(parseRelSearch("?visao=caixa&base=vencimento&de=2026-09-30&ate=2026-09-01").state.base, undefined);
  const datas = parseRelSearch("?visao=caixa&base=vencimento&de=2026-09-01&ate=2026-09-30&tipo=1&darf=" + DARF).state;
  assert.deepEqual([datas.base, datas.de, datas.ate, datas.tipo, datas.darf], ["vencimento", "2026-09-01", "2026-09-30", "1", DARF]);
  assert.equal(parseRelSearch("?visao=caixa&darf=123").state.darf, undefined);
  assert.equal(parseRelSearch("?base=arrecadacao&de=2026-09-01&ate=2026-09-30").state.base, undefined, "fora da Caixa some");
  // Troca de base pelo formulário: volta à página 1 e substitui os filtros próprios.
  const trocada = caixaFiltrosState({ ...datas, pagina: 3 }, { raiz: "00123456", pa: "2026-08", base: "arrecadacao", de: "2026-08-01", ate: "2026-08-31" });
  assert.deepEqual([trocada.base, trocada.tipo, trocada.darf, trocada.pagina], ["arrecadacao", undefined, undefined, 1]);
  const pa = caixaFiltrosState(datas, { raiz: "00123456", pa: "2026-09" });
  assert.equal(pa.base, undefined);
  assert.match(caixaPath(pa), /base=pa&pa=2026-09/);
  assert.equal(perspectivaState({ ...datas, pagina: 2 }, "recolhimentos").tipo, undefined);
});

test("05L · caminho da Caixa: perspectiva na rota, base, intervalo, filtros, ordem e página", () => {
  const { state } = parseRelSearch(`?visao=caixa&perspectiva=recolhimentos&base=arrecadacao&de=2026-09-01&ate=2026-09-30&chaveDfe=SINT&pagina=2&tamanho=50`);
  const path = caixaPath(state);
  assert.match(path, /^\/v1\/relatorios\/caixa\/recolhimentos\?/);
  for (const parte of ["environment=demo", "baseCnpj=00123456", "base=arrecadacao", "de=2026-09-01", "ate=2026-09-30", "chave=SINT",
    "ordenar=arrecadacao", "direcao=desc", "pagina=2", "tamanho=50"]) assert.ok(path.includes(parte), parte);
  assert.doesNotMatch(path, /[?&]pa=/);
  assert.match(caixaPath(parseRelSearch("?visao=caixa&pa=2026-09").state), /\/caixa\/pagamentos\?.*base=pa&pa=2026-09/);
  assert.equal(apisPath(state), "/v1/relatorios/apis?environment=demo&baseCnpj=00123456");
});

test("05L · ordenar a Caixa: padrão arrecadação decrescente; mesmo campo alterna; campo novo começa decrescente", () => {
  const base = parseRelSearch("?visao=caixa&pagina=3").state;
  const total = caixaSortState(base, "total");
  assert.deepEqual([total.ordenar, total.direcao, total.pagina], ["total", undefined, 1]);
  const asc = caixaSortState(total, "total");
  assert.equal(asc.direcao, "asc");
  assert.equal(caixaSortState(asc, "total").direcao, undefined);
  assert.equal(caixaSortState(base, "arrecadacao").direcao, "asc");
  assert.equal(parseRelSearch("?visao=caixa&ordenar=chave").state.ordenar, undefined);
});

test("05L · Débitos: secao=composicao só em Débitos; Créditos não aceita", () => {
  assert.equal(parseRelSearch("?visao=debitos&secao=composicao").state.secao, "composicao");
  assert.equal(parseRelSearch("?secao=composicao").state.secao, undefined);
  assert.equal(parseRelSearch("?visao=debitos&secao=fornecedores").state.secao, undefined);
  const comp = secaoState(parseRelSearch("?visao=debitos&indicador=debito_saldo&ordenar=chave").state, "composicao");
  assert.deepEqual([comp.indicador, comp.ordenar], [undefined, undefined]);
  assert.equal(composicaoPath(comp), "/v1/relatorios/debitos/composicao?environment=demo&baseCnpj=00123456&pa=2026-08");
  assert.equal(historicoPath(comp, "a".repeat(32)), `/v1/relatorios/documentos/${"a".repeat(32)}/historico?environment=demo&baseCnpj=00123456&pa=2026-08`);
});

const linha = { numeroDarf: DARF, tipo: 1, sequencial: 1, dataArrecadacao: "2026-09-15", vencimento: "2026-09-20", pa: "2026-08",
  contraparte: "99900007000100", chaveDfe: null, principal: "10.00", multa: "0.20", juros: "0.13", total: "10.33", fecha: true };
const caixa = (extra: Record<string, unknown> = {}) => ({
  contexto: { ...ctxLeitura, perspectiva: "pagamentos", rotulo: "Pagamentos", base: "pa", de: "2026-08", ate: "2026-08", corte: "2026-12-09T10:00:00Z",
    cobertura: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"] }, historico: { lotesOficiais: 1, semHistorico: 0 },
    regras: { perspectivas: "PAGAMENTOS_E_RECOLHIMENTOS_NUNCA_SOMADOS" }, ordenacao: { campo: "arrecadacao", direcao: "desc" } },
  total: 1, pagina: 1, tamanho: 25, totalPaginas: 1, totais: { principal: "10.00", multa: "0.20", juros: "0.13", total: "10.33" },
  linhasQueNaoFecham: 0, conflitos: 0, linhas: [linha], ...extra,
});

test("05L · schemas estritos: campo a mais, totais sem linhas e recolhimento PCONT são recusados", () => {
  assert.ok(caixaSchema.safeParse(caixa()).success);
  assert.ok(caixaSchema.safeParse(caixa({ total: 0, totais: null, linhas: [] })).success);
  assert.ok(!caixaSchema.safeParse(caixa({ total: 0, linhas: [] })).success, "total 0 com totais");
  assert.ok(!caixaSchema.safeParse(caixa({ linhas: [{ ...linha, valorHash: "x" }] })).success);
  assert.ok(!caixaSchema.safeParse(caixa({ linhas: [{ ...linha, total: 10.33 }] })).success, "dinheiro só como texto");
  const rec = caixa();
  rec.contexto = { ...rec.contexto, perspectiva: "recolhimentos" };
  rec.linhas = [{ ...linha, tipo: 2 }];
  assert.ok(!caixaSchema.safeParse(rec).success);
  const feed = (f: string, extra = {}) => ({ feed: f, rotulo: f, cobertura: null, consulta: null, ingestao: null, lotes: 0, semHistorico: 0, desvios: 0, ...extra });
  const apis = { contexto: ctxLeitura, feeds: ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"].map((f) => feed(f)),
    regras: { etapas: "x", estado: "y" } };
  assert.ok(apisSchema.safeParse(apis).success);
  assert.ok(!apisSchema.safeParse({ ...apis, feeds: apis.feeds.slice(0, 3) }).success, "sempre quatro feeds");
  assert.ok(!apisSchema.safeParse({ ...apis, feeds: [{ ...apis.feeds[0], tiquete: "t" }, ...apis.feeds.slice(1)] }).success);
  const p = apisSchema.parse(apis).feeds[0];
  assert.equal(consultaTexto(p), "Sem consulta");
  assert.equal(ingestaoTexto(p), "Sem lote gravado");
  assert.equal(ingestaoTexto({ ...p, ingestao: { versao: 1, geradoEm: "x", capturadoEm: "y", registros: 0 } }), "0 registros (arquivo vazio)");
  assert.equal(contraparteTexto("pagamentos", { contraparte: null, tipo: 2 }), "Própria empresa (PCONT)");
  assert.equal(contraparteTexto("recolhimentos", { contraparte: "99900009000100", tipo: 1 }), "99.900.009/0001-00");
});

test("05L · composição e histórico: estritos e nulo preservado", () => {
  const valores = { apurado: "70.00", excedente: null, inexigivel: null, suspenso: null, pgtoAntecipado: null, extinto: "0.00", saldoDevedor: "70.00" };
  const campos = Object.keys(valores).map((campo) => ({ campo, rotulo: campo }));
  const contexto = {
    environment: "demo", baseCnpj: "00123456", pa: "2026-08", corte: "2026-09-05T12:00:00Z", evidencia: "SINTETICA_SOFTWARE", aprovacaoFiscal: "NAO_APROVADA",
    regras: { agregacao: "N1", aprovacaoAgregacao: "NAO_APROVADA", tolerancia: "0.00" },
    cobertura: { receita: { entrada: lado(), saida: lado() }, sap: { entrada: lado("DECLARADA_PELO_CENARIO_SINTETICO"), saida: lado("DECLARADA_PELO_CENARIO_SINTETICO") }, origem: "POR_FONTE" },
    procedencia: { receita: { ...procedencia, feeds: { DEBITOS: null, CREDITOS: null } }, sap: { rotulo: "SAP (cenário sintético)", codigo: "SINTETICA_SOFTWARE" } },
  };
  const omitidos = Object.fromEntries(Object.keys(valores).map((campo) => [campo, 0]));
  const comp = { contexto, campos, grupos: [{ origem: 0, modelo: 55, documentos: 1, registros: 1, valores, omitidosZero: omitidos }], totais: valores,
    omitidosZero: omitidos, documentos: 1, conflitos: 0,
    regras: {}, origemCalculo: "CALCULADO_PELA_APLICACAO", aprovacaoFiscal: "NAO_APROVADA" };
  const parsed = composicaoSchema.parse(comp);
  assert.equal(parsed.totais.excedente, null);
  assert.ok(!composicaoSchema.safeParse({ ...comp, totais: { ...valores, extra: "1.00" } }).success);
  assert.ok(!composicaoSchema.safeParse({ ...comp, omitidosZero: undefined }).success);
  assert.equal(omitidoTexto(1, 1), "omitido na fonte");
  assert.equal(omitidoTexto(2, 5), "2 zeros por omissão");
  assert.equal(omitidoTexto(0, 5), null);
  const versao = { atualizacao: "2026-08-20T10:00:00Z", conhecidoEm: "2026-10-07T08:00:00Z", vigente: true, conflito: false, origem: 0, modelo: 55,
    arquivos: [{ loteId: "00000000-0000-4000-8000-000000000003", versao: 3, conhecidoEm: "2026-10-07T08:00:00Z", escritaPor: "INGESTAO" }],
    valores: [{ campo: "extinto", rotulo: "Extinto", valor: "0.00" }], alteracoes: [{ campo: "extinto", de: null, para: "0.00" }] };
  const hist = { docId: "a".repeat(32), operacao: "saida", chave: "SINT", contexto: { ...ctxLeitura, pa: "2026-08", corteConhecimento: null },
    versoes: [versao], regras: {} };
  assert.equal(historicoSchema.parse(hist).versoes[0].alteracoes[0].de, null);
  assert.ok(!historicoSchema.safeParse({ ...hist, versoes: [{ ...versao, sha256: "x" }] }).success);
  assert.ok(!historicoSchema.safeParse({ ...hist, versoes: [{ ...versao, arquivos: [] }] }).success);
});

function lado(origem = "PERSISTIDA_NO_BANCO") {
  return { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"], origem };
}
