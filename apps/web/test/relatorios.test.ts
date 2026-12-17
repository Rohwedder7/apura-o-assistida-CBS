import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AMBIENTE_REL_LABEL, ambientesSchema, applyFiltersState, buildRelSearch, changeAmbienteState, escoposPath, changeVisaoState, classificacaoOficial, closeDocState, compositionCloses,
  coverageMetric, DEFAULT_REL, describeRelFilters, detalhePath, documentosPath, documentosSchema, isIndicatorOf,
  listKey, motivoLabel, openDocState, parseRelSearch, resumoPath, resumoSchema, selectIndicatorState, situacaoLabel, valueText,
  coberturaReceitaAviso, detalheSchema, filtersFormKey, firstInvalidField, parceiroOrigemTexto, parceiroMotivoLabel,
  procedenciaReceita, shortSha, toggleDocState, toggleIndicatorState, toggleSituacaoState,
} from "../src/lib/relatorios.ts";

const DOC = "0123456789abcdef0123456789abcdef";

test("padrões omitidos na URL canônica", () => {
  const { state, canonical } = parseRelSearch("");
  assert.deepEqual(state, DEFAULT_REL);
  assert.equal(canonical, "");
  assert.equal(buildRelSearch({ ...DEFAULT_REL, pagina: 1 }), "");
});

test("estado completo sobrevive ida e volta", () => {
  const search = `?visao=conciliacao&raiz=00999999&pa=2026-09&operacao=entrada&parceiro=99900002&chave=70000&nota=101&situacao=conciliado&indicador=credito_apurado&pagina=2&doc=${DOC}`;
  const { state, canonical } = parseRelSearch(search);
  assert.equal(state.visao, "conciliacao");
  assert.equal(state.raiz, "00999999");
  assert.equal(state.indicador, "credito_apurado");
  assert.equal(state.pagina, 2);
  assert.equal(state.doc, DOC);
  assert.deepEqual(parseRelSearch(canonical).state, state);
});

test("valores inválidos são normalizados sem lançar", () => {
  const { state } = parseRelSearch("?visao=liquido&raiz=1&pa=08/2026&parceiro=99.900&nota=1234567890&chave=%3Cx%3E&situacao=x&indicador=DROP&pagina=0&doc=xyz");
  assert.deepEqual(state, DEFAULT_REL);
});

test("operação e situação incompatíveis com a visão são descartadas", () => {
  assert.equal(parseRelSearch("?visao=creditos&operacao=saida").state.operacao, undefined);
  assert.equal(parseRelSearch("?visao=debitos&situacao=apropriacao_divergente").state.situacao, undefined);
  assert.equal(parseRelSearch("?visao=debitos&indicador=credito_apurado").state.indicador, undefined);
  assert.equal(parseRelSearch("?visao=saldo&indicador=debito_saldo").state.indicador, "debito_saldo");
  assert.equal(parseRelSearch("?visao=conciliacao&operacao=saida&indicador=credito_apurado").state.indicador, undefined);
  assert.ok(isIndicatorOf("conciliacao", "apropriacao_delta"));
});

test("transições de navegação: indicador, filtros, visão, detalhe", () => {
  const base = { ...DEFAULT_REL, parceiro: "99900002", pagina: 3, doc: DOC };
  const ind = selectIndicatorState(base, "credito_apropriado");
  assert.equal(ind.indicador, "credito_apropriado");
  assert.equal(ind.parceiro, "99900002");
  assert.equal(ind.pagina, 1);
  assert.equal(ind.doc, undefined);
  const filtered = applyFiltersState({ ...ind, pagina: 2, doc: DOC }, { nota: "101" });
  assert.equal(filtered.nota, "101");
  assert.equal(filtered.parceiro, undefined);
  assert.equal(filtered.indicador, "credito_apropriado");
  assert.equal(filtered.pagina, 1);
  assert.equal(filtered.doc, undefined);
  const visao = changeVisaoState({ ...filtered, situacao: "apropriacao_divergente" }, "debitos");
  assert.equal(visao.visao, "debitos");
  assert.equal(visao.indicador, undefined);
  assert.equal(visao.situacao, undefined);
  assert.equal(visao.nota, "101");
  const opened = openDocState({ ...ind, pagina: 2 }, DOC);
  assert.equal(opened.pagina, 2);
  assert.equal(opened.indicador, "credito_apropriado");
  assert.deepEqual(closeDocState(opened), { ...ind, pagina: 2, doc: undefined });
});

test("consultas só em /v1/relatorios, com filtros e sem doc na chave da lista", () => {
  const state = { ...DEFAULT_REL, parceiro: "99900002", indicador: "credito_apropriado", pagina: 2, doc: DOC };
  assert.equal(resumoPath(state), "/v1/relatorios/resumo?environment=demo&baseCnpj=00123456&pa=2026-08&visao=creditos&parceiro=99900002");
  assert.equal(documentosPath(state, 10), "/v1/relatorios/documentos?environment=demo&baseCnpj=00123456&pa=2026-08&visao=creditos&parceiro=99900002&indicador=credito_apropriado&pagina=2&tamanho=10");
  assert.equal(detalhePath(state, DOC), `/v1/relatorios/documentos/${DOC}?environment=demo&baseCnpj=00123456&pa=2026-08`);
  assert.equal(listKey(state), listKey({ ...state, doc: undefined }));
  assert.notEqual(listKey(state), listKey({ ...state, pagina: 3 }));
});

test("ausência, zero informado, omitido e ambíguo têm textos distintos", () => {
  assert.equal(valueText(null), "Não informado");
  assert.equal(valueText("0.00"), "R$ 0,00");
  assert.equal(valueText("0.00", { omitido: true }), "R$ 0,00 (omitido na fonte)");
  assert.equal(valueText(null, { ambiguo: true }), "Não somado (ambíguo)");
  assert.equal(valueText("-2.00"), "−R$ 2,00");
});

test("conferência indicador x composição em centavos", () => {
  assert.equal(compositionCloses("150.00", "150.00"), true);
  assert.equal(compositionCloses("150.00", "149.99"), false);
  assert.equal(compositionCloses(null, null), true);
  assert.equal(compositionCloses("0.00", null), false);
});

test("classificação oficial do pendente", () => {
  assert.equal(classificacaoOficial({ CREDITO_A_APROPRIAR: { valor: "40.00", origemValor: "INFORMADO" } }), "A apropriar");
  assert.equal(classificacaoOficial({ CREDITO_SUSPENSO: { valor: "0.00", origemValor: "OMITIDO_ZERO" } }), "Não informada pela Receita");
  assert.equal(classificacaoOficial({}), "Não informada pela Receita");
});

test("rótulos de situação e filtros descritos", () => {
  assert.equal(situacaoLabel("apropriacao_nao_informada"), "Apropriação SAP não informada");
  assert.equal(situacaoLabel("cobertura_pendente"), "Cobertura pendente");
  assert.equal(situacaoLabel("desconhecida"), "Situação não reconhecida");
  assert.deepEqual(describeRelFilters({ ...DEFAULT_REL, nota: "101", parceiro: "999" }), ["parceiro contém 999", "nota 101"]);
  assert.equal(coverageMetric("creditos"), "CREDITO_APURADO");
  assert.equal(coverageMetric("saldo"), "DEBITO_APURADO");
});

const SHA = "ab".repeat(32);
const LOTE = "00000000-0000-4000-8000-000000000002";
const loteFeed = { loteId: LOTE, sha256: SHA, versao: 1, schemaVersion: "of1.0.0.abc", capturedAt: "2026-10-06T08:00:00Z", generatedAt: "2026-09-05T11:00:00Z" };
const contexto = {
  environment: "demo", baseCnpj: "00123456", pa: "2026-08", corte: "2026-09-05T12:00:00Z", evidencia: "SINTETICA_SOFTWARE",
  aprovacaoFiscal: "NAO_APROVADA", regras: { agregacao: "N1_ITENS_DISTINTOS", aprovacaoAgregacao: "NAO_APROVADA", tolerancia: "0.00" },
  cobertura: {
    receita: { entrada: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"], origem: "PERSISTIDA_NO_BANCO" },
      saida: { situacao: "INCOMPLETA", motivos: ["SEM_DECLARACAO"], origem: "PERSISTIDA_NO_BANCO" } },
    sap: { entrada: { situacao: "COMPLETA", motivos: [], origem: "DECLARADA_PELO_CENARIO_SINTETICO" },
      saida: { situacao: "NAO_IMPORTADA", motivos: ["SAP_NAO_IMPORTADO"], origem: "DECLARADA_PELO_CENARIO_SINTETICO" } },
    origem: "POR_FONTE",
  },
  procedencia: {
    receita: { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo", feeds: { DEBITOS: null, CREDITOS: loteFeed } },
    sap: { rotulo: "SAP (cenário sintético)", codigo: "SINTETICA_SOFTWARE" },
  },
};

test("schema exige aprovação fiscal não aprovada e dinheiro decimal", () => {
  const resumo = { contexto, visao: "creditos", recorte: "PERIODO_COMPLETO", indicadores: [{
    id: "credito_apropriado", rotulo: "Apropriado pela Receita", grupo: "apropriacao", operacao: "entrada", fonte: "RECEITA",
    valor: "150.00", documentos: 6, semValor: 1, omitidosZero: 4, parcial: false, origemCalculo: "CALCULADO_PELA_APLICACAO",
    campo: "cbs.apropriacao.apropriado", formula: "Soma", ressalvas: [],
  }], contagens: { apuracao: { conciliado: 3 }, apropriacao: {} }, semAtributo: { parceiro: 0, nota: 0 } };
  assert.ok(resumoSchema.safeParse(resumo).success);
  assert.equal(resumoSchema.safeParse({ ...resumo, contexto: { ...contexto, aprovacaoFiscal: "APROVADA" } }).success, false);
  const bad = structuredClone(resumo);
  bad.indicadores[0].valor = 150 as unknown as string;
  assert.equal(resumoSchema.safeParse(bad).success, false);
  const lista = { contexto, indicador: null, valorComposicao: null, total: 0, pagina: 1, tamanho: 10, totalPaginas: 1, itens: [], semAtributo: { parceiro: 0, nota: 0 } };
  assert.ok(documentosSchema.safeParse(lista).success);
});

// ---- SPEC 05I · E9: procedência, parceiro e correções P2 ----

test("procedência do simulador na demonstração, com lote por feed e sha curto", () => {
  const parsed = resumoSchema.parse({ contexto, visao: "creditos", recorte: "PERIODO_COMPLETO", indicadores: [],
    contagens: { apuracao: {}, apropriacao: {} }, semAtributo: { parceiro: 0, nota: 0 } });
  const proc = procedenciaReceita(parsed.contexto);
  assert.equal(proc.rotulo, "Simulador (demonstração)");
  assert.deepEqual(proc.feeds.map((f) => [f.feed, f.lote?.loteId ?? null]), [["DEBITOS", null], ["CREDITOS", LOTE]]);
  assert.equal(shortSha(SHA), SHA.slice(0, 12));
  const semRotulo = structuredClone(contexto);
  (semRotulo.procedencia.receita as { rotulo: string }).rotulo = "Outra";
  assert.equal(resumoSchema.safeParse({ contexto: semRotulo, visao: "creditos", recorte: "PERIODO_COMPLETO", indicadores: [],
    contagens: { apuracao: {}, apropriacao: {} }, semAtributo: { parceiro: 0, nota: 0 } }).success, false);
});

test("aviso de cobertura da Receita não declarada completa, com motivos", () => {
  const aviso = coberturaReceitaAviso(contexto as never);
  assert.ok(aviso?.startsWith("Cobertura da Receita não declarada completa ("));
  assert.ok(aviso?.includes("sem baseline revisado") && aviso.includes("sem declaração de cobertura"));
  assert.ok(aviso?.endsWith("Notas presentes de um só lado ficam pendentes."));
  const completa = structuredClone(contexto);
  completa.cobertura.receita.entrada = { situacao: "COMPLETA", motivos: [], origem: "PERSISTIDA_NO_BANCO" };
  completa.cobertura.receita.saida = { situacao: "COMPLETA", motivos: [], origem: "PERSISTIDA_NO_BANCO" };
  assert.equal(coberturaReceitaAviso(completa as never), null);
});

test("parceiro: texto da origem e motivo da ausência", () => {
  assert.equal(parceiroOrigemTexto("SAP"), "informado pelo SAP");
  assert.equal(parceiroOrigemTexto("DERIVADO_DA_CHAVE"), "derivado da chave de acesso");
  assert.match(parceiroMotivoLabel("SAIDA_SEM_DESTINATARIO_NA_CHAVE"), /destinatário/);
  assert.match(parceiroMotivoLabel("MODELO_SEM_REGRA_CONFIRMADA"), /modelo/);
  assert.equal(parceiroMotivoLabel("X"), "Motivo não reconhecido");
});

test("detalhe aceita lote por registro e evidência persistida", () => {
  const detalhe = {
    docId: DOC, operacao: "entrada", chave: "SINT-REL-0001", numero: null, parceiro: null, parceiroMotivo: "CHAVE_FORA_DO_FORMATO_44",
    apuracao: { status: "cobertura_pendente", motivo: "COBERTURA_RECEITA_INCOMPLETA", ladoObservado: "RECEITA", receita: "10.00", sap: null, delta: null },
    apropriacao: null, estagios: {}, quantidadeLinhasSap: 0, contexto, estagiosReceita: [],
    registrosReceita: [{ origem: 0, modelo: 55, emissao: "2026-08-10T09:00:00Z", registro: null, atualizacao: "2026-09-04T10:00:00Z",
      lote: { loteId: LOTE, sha256: SHA, capturedAt: "2026-10-06T08:00:00Z" } }],
    linhasSap: [], somaLinhasSap: null,
    evidencia: { receita: { tipo: "LOTE_PERSISTIDO_NO_BANCO", sha256: SHA, versaoEsquema: "of1.0.0.abc", geradoEm: "2026-09-05T11:00:00Z",
      loteId: LOTE, versao: 1, capturadoEm: "2026-10-06T08:00:00Z", procedencia: { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo" } }, sap: null },
  };
  assert.ok(detalheSchema.safeParse(detalhe).success, JSON.stringify(detalheSchema.safeParse(detalhe).error?.issues));
  const comAttributes = { ...detalhe, attributes: {} };
  assert.equal(detalheSchema.safeParse(comAttributes).success, false);
});

test("P2: indicador, situação e detalhe alternam (aria-pressed reflete o estado)", () => {
  const com = toggleIndicatorState({ ...DEFAULT_REL, pagina: 3 }, "credito_apurado");
  assert.equal(com.indicador, "credito_apurado");
  const sem = toggleIndicatorState(com, "credito_apurado");
  assert.equal(sem.indicador, undefined);
  assert.equal(sem.pagina, 1);
  const filtrado = toggleSituacaoState(DEFAULT_REL, "conciliado");
  assert.equal(filtrado.situacao, "conciliado");
  assert.equal(toggleSituacaoState(filtrado, "conciliado").situacao, undefined);
  const aberto = toggleDocState(DEFAULT_REL, DOC);
  assert.equal(aberto.doc, DOC);
  assert.equal(toggleDocState(aberto, DOC).doc, undefined);
});

test("P2: foco no primeiro campo inválido e chave do formulário só com escopo e filtros", () => {
  assert.equal(firstInvalidField({ nota: "x", parceiro: "y" }), "parceiro");
  assert.equal(firstInvalidField({ nota: "x", chave: "y" }), "chave");
  assert.equal(firstInvalidField({}), undefined);
  const base = { ...DEFAULT_REL, parceiro: "999" };
  const key = filtersFormKey(base);
  assert.equal(filtersFormKey({ ...base, doc: DOC, pagina: 4, indicador: "credito_apurado" }), key);
  assert.notEqual(filtersFormKey({ ...base, nota: "101" }), key);
  assert.notEqual(filtersFormKey({ ...base, visao: "debitos" }), key);
});


// ---- SPEC 06E · ambiente real ativo e rótulo do simulador ----

const contextoQas = {
  ...structuredClone(contexto), environment: "homologacao", evidencia: "RECEITA_SEM_SAP",
  cobertura: { ...structuredClone(contexto.cobertura), sap: {
    entrada: { situacao: "NAO_IMPORTADA", motivos: ["SAP_NAO_DISPONIVEL"], origem: "SEM_FONTE_SAP" },
    saida: { situacao: "NAO_IMPORTADA", motivos: ["SAP_NAO_DISPONIVEL"], origem: "SEM_FONTE_SAP" } } },
  procedencia: {
    receita: { rotulo: "Receita Federal · Produção Restrita (QAS)", codigo: "RECEITA_FEDERAL", ambiente: "homologacao",
      feeds: { DEBITOS: null, CREDITOS: loteFeed } },
    sap: { rotulo: "SAP não disponível", codigo: "NAO_DISPONIVEL" },
  },
};
const resumoCom = (ctx: unknown) => ({ contexto: ctx, visao: "creditos", recorte: "PERIODO_COMPLETO", indicadores: [],
  contagens: { apuracao: {}, apropriacao: {} }, semAtributo: { parceiro: 0, nota: 0 } });

test("06E: contexto de QAS é aceito com procedência do ambiente e SAP não disponível", () => {
  const parsed = resumoSchema.parse(resumoCom(contextoQas));
  assert.equal(procedenciaReceita(parsed.contexto).rotulo, "Receita Federal · Produção Restrita (QAS)");
});

test("06E: dado de demonstração nunca é aceito com rótulo da Receita Federal", () => {
  const disfarcado = structuredClone(contexto);
  disfarcado.procedencia.receita = { ...disfarcado.procedencia.receita, rotulo: "Receita Federal", codigo: "RECEITA_FEDERAL" } as never;
  assert.equal(resumoSchema.safeParse(resumoCom(disfarcado)).success, false);
  const cruzado = structuredClone(contextoQas);
  cruzado.environment = "demo";
  assert.equal(resumoSchema.safeParse(resumoCom(cruzado)).success, false, "ambiente do contexto e da procedência divergem");
  const qasComoProducao = structuredClone(contextoQas);
  qasComoProducao.procedencia.receita.rotulo = "Receita Federal · Produção";
  assert.equal(resumoSchema.safeParse(resumoCom(qasComoProducao)).success, false);
});

test("06E: ambiente na URL, nos caminhos e na troca (filtros e detalhe zerados)", () => {
  const { state, canonical } = parseRelSearch("?ambiente=homologacao&visao=debitos&raiz=12345678");
  assert.equal(state.ambiente, "homologacao");
  assert.equal(canonical, "?visao=debitos&raiz=12345678&ambiente=homologacao");
  assert.equal(parseRelSearch("?ambiente=qualquer").state.ambiente, "demo");
  assert.match(resumoPath(state), /environment=homologacao/);
  assert.equal(escoposPath("homologacao"), "/v1/relatorios/escopos?environment=homologacao");
  const trocado = changeAmbienteState({ ...state, parceiro: "123", doc: DOC, pagina: 3 }, "demo");
  assert.deepEqual(trocado, { visao: "debitos", raiz: "12345678", pa: DEFAULT_REL.pa, pagina: 1, ambiente: "demo" });
  assert.equal(AMBIENTE_REL_LABEL.homologacao, "Produção Restrita (QAS)");
  assert.ok(ambientesSchema.safeParse({ ambientes: [{ environment: "demo", rotulo: "Demonstração", fonte: "Simulador" }] }).success);
});

test("02F · motivo de conflito de versão tem rótulo próprio e diz que fica fora dos totais", () => {
  assert.match(motivoLabel("CONFLITO_VERSAO"), /versões divergentes/i);
  assert.match(motivoLabel("CONFLITO_VERSAO"), /fora dos totais/);
  assert.equal(motivoLabel("OUTRO"), "Motivo não reconhecido");
});
