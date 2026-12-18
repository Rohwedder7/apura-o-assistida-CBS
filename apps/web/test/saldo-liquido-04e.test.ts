import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../src/lib/api.ts";
import {
  DEFAULT_REL, erroRelatorio, HISTORICO_PENDENTE_TEXTO, historicoPendente, liquidoSinalTexto, liquidoTexto, posicaoIntervalo, posicaoPath,
  posicaoSchema, resumoSchema,
} from "../src/lib/relatorios.ts";

// SPEC 04E · S4/S5: dados sintéticos (raiz 00123456), sem CNPJ ou chave reais.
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
const memoria = {
  indicadorId: "saldo_liquido", formula: "Σ saldoDevedor (débitos) − Σ naoUtilizado.saldoCredor (créditos)",
  camposOficiais: ["cbs.saldoDevedor", "cbs.apropriacao.utilizacao.naoUtilizado.saldoCredor"],
  escopo: { ambiente: "demo", pa: "2026-08", abrangencia: "PERIODO_COMPLETO" }, corte: "2026-09-05T12:00:00Z", versaoDoMotor: "04e-s6.1",
  cobertura: { situacao: "INCOMPLETA", entrada: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"] }, saida: { situacao: "INCOMPLETA", motivos: ["SEM_BASELINE"] } },
  documentosIncluidos: { debitos: 6, creditos: 6 }, documentosFora: { conflito: 0, semValor: 1, ambiguo: 0 },
  parcelas: [{ medida: "debito_saldo", valor: "573.00" }, { medida: "credito_saldo", valor: "130.00" }],
  rotulo: "Saldo líquido do período", aprovacaoFiscal: "NAO_APROVADA", limitacao: "pedidoRessarcimento fica fora",
};
const saldoLiquido = {
  id: "saldo_liquido", rotulo: "Saldo líquido do período", valor: "443.00", situacao: "disponivel", motivo: null, sinal: "A_PAGAR",
  avisos: ["COBERTURA_INCOMPLETA"], ressalvas: [], origemCalculo: "CALCULADO_PELA_APLICACAO", valorARecolher: false, memoriaCalculo: memoria,
};
const resumo = (visao: string, extra: object) => ({
  contexto, visao, recorte: "PERIODO_COMPLETO", indicadores: [], contagens: { apuracao: {}, apropriacao: {} },
  semAtributo: { parceiro: 0, nota: 0, origem: 0, modelo: 0, serie: 0, emissao: 0, atualizacao: 0, valor: 0 },
  opcoes: { origens: [], modelos: [], series: [] }, ...extra,
});

test("04E-S4 · resumo da visão saldo exige o saldo líquido com memória; as outras visões não o trazem", () => {
  assert.ok(resumoSchema.safeParse(resumo("saldo", { saldoLiquido })).success);
  assert.equal(resumoSchema.safeParse(resumo("saldo", {})).success, false);
  assert.equal(resumoSchema.safeParse(resumo("debitos", { saldoLiquido })).success, false);
  assert.ok(resumoSchema.safeParse(resumo("debitos", {})).success);
  // Aprovação diferente de NAO_APROVADA, valor a recolher ou campo a mais são recusados.
  assert.equal(resumoSchema.safeParse(resumo("saldo", { saldoLiquido: { ...saldoLiquido, valorARecolher: true } })).success, false);
  assert.equal(resumoSchema.safeParse(resumo("saldo", { saldoLiquido: { ...saldoLiquido, memoriaCalculo: { ...memoria, aprovacaoFiscal: "APROVADA" } } })).success, false);
  assert.equal(resumoSchema.safeParse(resumo("saldo", { saldoLiquido: { ...saldoLiquido, darf: "1.00" } })).success, false);
  // Indisponível nunca traz valor; disponível sempre traz.
  assert.equal(resumoSchema.safeParse(resumo("saldo", { saldoLiquido: { ...saldoLiquido, situacao: "indisponivel" } })).success, false);
  assert.equal(resumoSchema.safeParse(resumo("saldo", { saldoLiquido: { ...saldoLiquido, valor: null } })).success, false);
});

test("04E-S4 · textos do saldo líquido: sinal por palavra, indisponível com motivo, nunca zero por ausência", () => {
  assert.equal(liquidoTexto(saldoLiquido as never), "R$ 443,00");
  assert.equal(liquidoSinalTexto("A_PAGAR"), "A pagar (não é valor a recolher)");
  assert.equal(liquidoSinalTexto("SALDO_CREDOR_LIQUIDO"), "Saldo credor líquido");
  const indisponivel = { ...saldoLiquido, valor: null, situacao: "indisponivel", motivo: "SEM_DADO_CREDITOS", sinal: null };
  assert.equal(liquidoTexto(indisponivel as never), "Indisponível: sem documento de crédito com valor");
});

test("04E-S5 · posição: 12 PAs terminando no PA escolhido, na mesma origem", () => {
  assert.deepEqual(posicaoIntervalo("2026-08"), { paDe: "2025-09", paAte: "2026-08" });
  assert.deepEqual(posicaoIntervalo("2026-12"), { paDe: "2026-01", paAte: "2026-12" });
  assert.equal(posicaoPath({ ...DEFAULT_REL, pa: "2026-08" }),
    "/v1/relatorios/posicao?environment=demo&baseCnpj=00123456&paDe=2025-09&paAte=2026-08");
  const linha = (pa: string) => ({
    pa, situacao: "com_dados",
    estoque: { debitoSaldo: "573.00", creditoSaldo: "130.00", saldoLiquido: { valor: "443.00", situacao: "disponivel", motivo: null, sinal: "A_PAGAR" } },
    movimento: { debitoApurado: "633.00", creditoApurado: "505.00" }, cobertura: memoria.cobertura, memoriaCalculo: memoria,
  });
  const corpo = {
    contexto: { environment: "demo", baseCnpj: "00123456", paDe: "2025-09", paAte: "2026-08", corte: "2026-09-05T12:00:00Z",
      aprovacaoFiscal: "NAO_APROVADA", evidencia: "SINTETICA_SOFTWARE", procedencia: { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo" } },
    corte: "2026-09-05T12:00:00Z", pas: [linha("2026-08")], limitacoes: ["COBERTURA_POR_FEED_SEM_PA", "SEM_TOTAL_ENTRE_PAS"],
    regras: { estoqueEMovimento: "NUNCA_SOMADOS", entrePAs: "SEM_ACUMULO", paiEFilho: "SEM_DUPLA_CONTAGEM" },
    origemCalculo: "CALCULADO_PELA_APLICACAO", aprovacaoFiscal: "NAO_APROVADA", formula: "f", limitacao: "l",
  };
  assert.ok(posicaoSchema.safeParse(corpo).success);
  assert.equal(posicaoSchema.safeParse({ ...corpo, total: "1.00" }).success, false, "sem total entre PAs");
  assert.equal(posicaoSchema.safeParse({ ...corpo, regras: { ...corpo.regras, estoqueEMovimento: "SOMADOS" } }).success, false);
});

test("04E · histórico tipado pendente tem mensagem própria", () => {
  assert.equal(historicoPendente({ status: 503, code: "HISTORICO_PENDENTE" }), true);
  assert.equal(historicoPendente({ status: 503, code: "SERVICE_UNAVAILABLE" }), false);
  assert.match(HISTORICO_PENDENTE_TEXTO, /histórico/);
  assert.doesNotMatch(HISTORICO_PENDENTE_TEXTO, /CBS_RELATORIOS_LEITURA|backfill/);
});

test("04E · erro de histórico pendente troca título e texto e mantém o protocolo", () => {
  const pendente = new ApiError(503, "Serviço indisponível", {}, { code: "HISTORICO_PENDENTE", correlationId: "corr-sintetico-1" });
  const { title, error } = erroRelatorio(pendente, "Não foi possível carregar os indicadores");
  assert.equal(title, "Histórico da Receita pendente neste escopo");
  assert.equal(error.message, HISTORICO_PENDENTE_TEXTO);
  assert.equal(error.correlationId, "corr-sintetico-1");
  const outro = new ApiError(503, "Serviço indisponível", {}, { code: "SERVICE_UNAVAILABLE" });
  assert.deepEqual(erroRelatorio(outro, "T"), { title: "T", error: outro });
});
