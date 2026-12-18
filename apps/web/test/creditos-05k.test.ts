import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRelSearch, changeVisaoState, documentosPath, evolucaoIntervalo, evolucaoSchema, exportacaoPath, filterChips, fornecedoresPath,
  fornecedoresSchema, grupoDocsState, faixaDocsState, idadePath, idadeSchema, parseRelSearch, percentualTexto, removeChipState,
  secaoState, toggleIndicatorState, documentosSchema,
} from "../src/lib/relatorios.ts";

// SPEC 05K: só dados sintéticos (raiz 00123456, CNPJ 99900xxx).
const F = "99900005000100";

test("05K-S1 · secao só em Créditos; inválida volta a Documentos; fora de Créditos some", () => {
  assert.equal(parseRelSearch("?secao=fornecedores").state.secao, "fornecedores");
  assert.equal(parseRelSearch("?secao=xyz").state.secao, undefined);
  assert.equal(parseRelSearch("?secao=xyz").canonical, "");
  assert.equal(parseRelSearch("?visao=debitos&secao=idade").state.secao, undefined);
  assert.equal(parseRelSearch("?visao=debitos&grupoFornecedor=" + F).state.grupoFornecedor, undefined);
  const { state } = parseRelSearch(`?secao=fornecedores&grupoFornecedor=${F}`);
  assert.equal(changeVisaoState(state, "saldo").secao, undefined);
  assert.equal(changeVisaoState(state, "saldo").grupoFornecedor, undefined);
});

test("05K-S1 · Disponíveis e Pendentes fixam o indicador; Restrições aceita uma por vez; lista pede somentePositivo", () => {
  const disp = parseRelSearch("?secao=disponiveis").state;
  assert.equal(disp.indicador, "credito_saldo");
  assert.match(documentosPath(disp), /somentePositivo=true/);
  assert.match(exportacaoPath(disp, "csv"), /somentePositivo=true/);
  assert.equal(parseRelSearch("?secao=pendentes&indicador=credito_saldo").state.indicador, "credito_a_apropriar");
  assert.equal(parseRelSearch("?secao=restricoes").state.indicador, "credito_suspenso");
  assert.equal(parseRelSearch("?secao=restricoes&indicador=credito_prescrito").state.indicador, "credito_prescrito");
  assert.equal(parseRelSearch("?secao=restricoes&indicador=credito_saldo").state.indicador, "credito_suspenso");
  assert.doesNotMatch(documentosPath(parseRelSearch("?indicador=credito_saldo").state), /somentePositivo/);
  // Escolher outro indicador fora da seção volta para Documentos (a seção não fica incoerente).
  const outro = toggleIndicatorState(disp, "credito_apurado");
  assert.equal(outro.secao, undefined);
  assert.equal(outro.indicador, "credito_apurado");
  // Trocar de seção zera página e ordenação.
  const sec = secaoState({ ...disp, pagina: 3, ordenar: "chave" }, "fornecedores");
  assert.equal(sec.pagina, 1);
  assert.equal(sec.ordenar, undefined);
  assert.equal(sec.indicador, undefined);
});

test("05K-S2 · ordenação dos grupos vale só na seção Por fornecedor; caminho com filtros atuais", () => {
  const { state } = parseRelSearch("?secao=fornecedores&ordenar=percentual&direcao=asc&parceiro=999");
  assert.equal(state.ordenar, "percentual");
  const path = fornecedoresPath(state);
  assert.match(path, /^\/v1\/relatorios\/creditos\/fornecedores\?/);
  assert.match(path, /ordenar=percentual/);
  assert.match(path, /parceiro=999/);
  assert.equal(parseRelSearch("?secao=fornecedores&ordenar=chave").state.ordenar, undefined);
  assert.equal(parseRelSearch("?ordenar=percentual").state.ordenar, undefined);
  assert.match(idadePath(state), /^\/v1\/relatorios\/creditos\/idade\?/);
  assert.doesNotMatch(idadePath(state), /ordenar/);
});

test("05K · clicar no grupo ou na faixa leva à lista filtrada com chip removível", () => {
  const base = parseRelSearch("?secao=fornecedores").state;
  const grupo = grupoDocsState(base, F);
  assert.equal(grupo.secao, undefined);
  assert.equal(grupo.grupoFornecedor, F);
  assert.equal(buildRelSearch(grupo), `?grupoFornecedor=${F}`);
  const chip = filterChips(grupo).find((item) => item.key === "grupoFornecedor");
  assert.equal(chip?.label, "Fornecedor 99.900.005/0001-00");
  assert.equal(removeChipState(grupo, "grupoFornecedor").grupoFornecedor, undefined);
  assert.equal(filterChips(grupoDocsState(base, "NAO_IDENTIFICADO"))[0].label, "Fornecedor não identificado");
  const faixa = faixaDocsState(parseRelSearch("?secao=idade").state, "a_apropriar", "16_30");
  assert.equal(faixa.secao, "pendentes");
  assert.equal(faixa.indicador, "credito_a_apropriar");
  assert.equal(faixa.idadeFaixa, "16_30");
  assert.equal(filterChips(faixa).find((item) => item.key === "idadeFaixa")?.label, "Idade 16 a 30 dias");
  assert.equal(filterChips(faixaDocsState(base, "saldo_credor", "SEM_IDADE")).find((i) => i.key === "idadeFaixa")?.label, "Sem idade");
  assert.equal(filterChips(faixaDocsState(base, "saldo_credor", "91_mais")).find((i) => i.key === "idadeFaixa")?.label, "Idade 91 dias ou mais");
});

test("05K · percentuais e evolução", () => {
  assert.equal(percentualTexto("44.44"), "44,44%");
  assert.equal(percentualTexto(null), "Não informado");
  assert.deepEqual(evolucaoIntervalo("2026-08"), { paDe: "2025-09", paAte: "2026-08" });
});

const contexto = {
  environment: "demo", baseCnpj: "00123456", pa: "2026-08", corte: "2026-09-05T12:00:00Z", evidencia: "SINTETICA_SOFTWARE",
  aprovacaoFiscal: "NAO_APROVADA", regras: { agregacao: "N1_ITENS_DISTINTOS", aprovacaoAgregacao: "NAO_APROVADA", tolerancia: "0.00" },
  cobertura: {
    receita: { entrada: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"], origem: "PERSISTIDA_NO_BANCO" },
      saida: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"], origem: "PERSISTIDA_NO_BANCO" } },
    sap: { entrada: { situacao: "COMPLETA", motivos: [], origem: "DECLARADA_PELO_CENARIO_SINTETICO" },
      saida: { situacao: "COMPLETA", motivos: [], origem: "DECLARADA_PELO_CENARIO_SINTETICO" } },
    origem: "POR_FONTE",
  },
  procedencia: {
    receita: { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo", feeds: { DEBITOS: null, CREDITOS: null } },
    sap: { rotulo: "SAP (cenário sintético)", codigo: "SINTETICA_SOFTWARE" },
  },
};
const medidas = { apurado: "100.00", apropriado: "60.00", saldoCredor: "40.00", aApropriar: "40.00", suspenso: "0.00",
  inapropriavel: "0.00", prescrito: "0.00", inutilizavel: "0.00", percentualApropriacao: "60.00", participacaoPendencias: "36.36" };

test("05K · schemas estritos de fornecedores, idade e evolução; parceiro por recolhimento com divergências", () => {
  const regras = { identificacao: "x", percentualApropriacao: "x", participacaoPendencias: "x", arredondamento: "x", elegibilidade: "x",
    aprovacaoFiscal: "NAO_APROVADA" };
  const fornecedores = {
    contexto, total: 1, pagina: 1, tamanho: 25, totalPaginas: 1, ordenacao: { campo: "a_apropriar", direcao: "desc" },
    identificacao: { recolhimentos: "COMPLETA" }, totais: { documentos: 1, ...medidas, participacaoPendencias: "100.00" },
    grupos: [{ grupo: F, origens: ["RECOLHIMENTO"], divergentes: 1, motivos: {}, documentos: 1, ...medidas }],
    naoIdentificado: "NAO_IDENTIFICADO", regras,
  };
  assert.ok(fornecedoresSchema.safeParse(fornecedores).success);
  assert.equal(fornecedoresSchema.safeParse({ ...fornecedores, identificacao: { recolhimentos: "TALVEZ" } }).success, false);
  assert.equal(fornecedoresSchema.safeParse({ ...fornecedores, grupos: [{ ...fornecedores.grupos[0], grupo: "Fornecedor X" }] }).success, false);
  assert.equal(fornecedoresSchema.safeParse({ ...fornecedores, totais: { ...fornecedores.totais, aApropriar: 40 } }).success, false);
  const faixa = (id: string, de: number, ate: number | null) => ({ id, de, ate });
  const faixas = [faixa("0_15", 0, 15), faixa("16_30", 16, 30), faixa("31_mais", 31, null)];
  const base = { indicador: "credito_saldo", total: "40.00", documentos: 1, semIdade: { valor: null, documentos: 0 },
    faixas: faixas.map((f) => ({ ...f, valor: f.id === "16_30" ? "40.00" : null, documentos: f.id === "16_30" ? 1 : 0 })) };
  const idade = { contexto, dataBase: "EMISSAO", referencia: "2026-09-05T12:00:00Z", fuso: "America/Sao_Paulo", faixas,
    bases: { saldo_credor: base, a_apropriar: { ...base, indicador: "credito_a_apropriar" } }, origemCalculo: "CALCULADO_PELA_APLICACAO",
    aprovacaoFiscal: "NAO_APROVADA" };
  assert.ok(idadeSchema.safeParse(idade).success);
  assert.equal(idadeSchema.safeParse({ ...idade, dataBase: "VENCIMENTO" }).success, false);
  const evolucao = {
    contexto: { environment: "demo", baseCnpj: "00123456", paDe: "2025-09", paAte: "2026-08", corte: "2026-12-09T10:00:00Z",
      aprovacaoFiscal: "NAO_APROVADA", evidencia: "SINTETICA_SOFTWARE",
      procedencia: { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo" } },
    corte: "2026-12-09T10:00:00Z", pas: [{ pa: "2026-08", situacao: "com_dados", apurado: "505.00", apropriado: "150.00",
      aApropriar: "110.00", saldoCredor: "130.00", percentualApropriacao: "29.70", documentos: 6,
      cobertura: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"] } }],
    limitacoes: ["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS"], origemCalculo: "CALCULADO_PELA_APLICACAO",
    aprovacaoFiscal: "NAO_APROVADA", regras: { percentualApropriacao: "x", arredondamento: "x" },
  };
  assert.ok(evolucaoSchema.safeParse(evolucao).success);
  assert.equal(evolucaoSchema.safeParse({ ...evolucao, total: "1.00" }).success, false);
  const item = {
    docId: "a".repeat(32), operacao: "entrada", chave: "3527", numero: null,
    parceiro: { papel: "FORNECEDOR", cnpj: F, origem: "RECOLHIMENTO", divergencias: [{ origem: "SAP", cnpj: "99900002000100" }] },
    parceiroMotivo: null, apuracao: { status: "conciliado", motivo: null, ladoObservado: null, receita: null, sap: null, delta: null },
    apropriacao: null, estagios: {}, quantidadeLinhasSap: 0, emissao: null, atualizacao: null, origens: [], modelos: [], serie: null,
    contribuicao: null,
  };
  const docs = { contexto, indicador: null, valorComposicao: null, total: 1, pagina: 1, tamanho: 25, totalPaginas: 1, itens: [item],
    semAtributo: { parceiro: 0, nota: 0, origem: 0, modelo: 0, serie: 0, emissao: 0, atualizacao: 0, valor: 0 },
    ordenacao: { campo: null, direcao: null }, totais: [] };
  assert.ok(documentosSchema.safeParse(docs).success);
  assert.equal(documentosSchema.safeParse({ ...docs, itens: [{ ...item, parceiro: { ...item.parceiro, origem: "PALPITE" } }] }).success, false);
});
