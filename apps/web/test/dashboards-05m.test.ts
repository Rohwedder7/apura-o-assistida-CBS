import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildDashSearch, comparacaoTexto, conciliacaoDashSchema, DEFAULT_DASH, drillComposicao, drillEstagio, drillFaixa, drillGrupo, drillIndicador,
  drillPagamentos, drillParceiro, drillRestricao, drillSaldoLiquido, drillSituacao, escalaBarras, escalaLinha, fornecedoresDashPath,
  fornecedoresDashSchema, pagamentosPath, parseDashSearch, seriePath, serieSchema,
} from "../src/lib/dashboards.ts";
import { documentosPath, parseRelSearch, resumoPath } from "../src/lib/relatorios.ts";

// SPEC 05M: só dados sintéticos (raiz 00123456, CNPJ 99900xxx).
const F = "99900005000100";
const rel = (href: string) => parseRelSearch(href.replace(/^\/relatorios/, "")).state;

test("05M · URL: padrões fora da URL, inválidos normalizados, filtros locais só na aba Fornecedores", () => {
  assert.deepEqual(parseDashSearch("").state, DEFAULT_DASH);
  assert.equal(parseDashSearch("").canonical, "");
  const { state, canonical } = parseDashSearch(`?aba=fornecedores&janela=12&top=20&base=a_apropriar&grupo=${F}&pa=2026-09&raiz=00999999&ambiente=homologacao`);
  assert.deepEqual(state, { ambiente: "homologacao", raiz: "00999999", pa: "2026-09", janela: 12, aba: "fornecedores", top: 20, base: "a_apropriar", grupo: F });
  assert.equal(buildDashSearch(state), canonical);
  assert.equal(parseDashSearch("?janela=7&aba=xyz&top=15&base=x&grupo=abc").canonical, "");
  // Fora da aba Fornecedores, top/base/grupo saem da URL.
  assert.equal(parseDashSearch(`?aba=debitos&top=20&grupo=${F}`).canonical, "?aba=debitos");
});

test("05M · caminhos das rotas do dashboard levam escopo, janela e filtros locais", () => {
  const { state } = parseDashSearch(`?aba=fornecedores&janela=12&top=20&base=a_apropriar&grupo=${F}`);
  assert.equal(seriePath(state), "/v1/relatorios/dashboard/serie?environment=demo&baseCnpj=00123456&pa=2026-08&janela=12");
  assert.equal(fornecedoresDashPath(state),
    `/v1/relatorios/dashboard/fornecedores?environment=demo&baseCnpj=00123456&pa=2026-08&janela=12&base=a_apropriar&top=20&grupo=${F}`);
  assert.match(pagamentosPath(state), /^\/v1\/relatorios\/caixa\/pagamentos\?.*base=pa&pa=2026-08/);
});

test("05M · drill: destino montado pelas funções de estado de /relatorios, com o mesmo indicador do KPI", () => {
  const { state } = parseDashSearch("?pa=2026-09");
  const kpi = rel(drillIndicador(state, "credito_saldo"));
  assert.equal(kpi.visao, "creditos");
  assert.equal(kpi.indicador, "credito_saldo");
  assert.equal(kpi.pa, "2026-09");
  assert.match(documentosPath(kpi), /indicador=credito_saldo/);
  assert.equal(rel(drillIndicador(state, "debito_extinto", "2026-08")).pa, "2026-08");
  assert.equal(rel(drillIndicador(state, "debito_extinto")).visao, "debitos");
  assert.equal(rel(drillSaldoLiquido(state)).visao, "saldo");
  const estagio = rel(drillEstagio(state, "PARCIAL"));
  assert.equal(estagio.estagioApropriacao, "PARCIAL");
  assert.match(documentosPath(estagio), /estagioApropriacao=PARCIAL/);
  assert.match(resumoPath(estagio), /estagioApropriacao=PARCIAL/);
  const fornecedores = { ...state, aba: "fornecedores" as const, base: "a_apropriar" as const };
  const grupo = rel(drillGrupo(fornecedores, F, "2026-08"));
  assert.equal(grupo.grupoFornecedor, F);
  assert.equal(grupo.indicador, "credito_a_apropriar");
  assert.equal(grupo.pa, "2026-08");
  const faixa = rel(drillFaixa(fornecedores, F, "16_30"));
  assert.equal(faixa.secao, "pendentes");
  assert.equal(faixa.idadeFaixa, "16_30");
  assert.equal(faixa.grupoFornecedor, F);
  assert.match(documentosPath(faixa), /somentePositivo=true/);
  assert.equal(rel(drillRestricao(state, "credito_prescrito")).indicador, "credito_prescrito");
  const situacao = rel(drillSituacao(state, "divergente"));
  assert.equal(situacao.visao, "conciliacao");
  assert.equal(situacao.situacao, "divergente");
  const parceiro = rel(drillParceiro(state, F));
  assert.equal(parceiro.parceiro, F);
  assert.equal(parceiro.operacao, "entrada");
  assert.equal(rel(drillComposicao(state)).secao, "composicao");
  assert.equal(rel(drillPagamentos(state)).painel, "caixa");
  // estagioApropriacao só vale em Créditos.
  assert.equal(parseRelSearch("?visao=debitos&estagioApropriacao=SEM").state.estagioApropriacao, undefined);
  assert.equal(parseRelSearch("?estagioApropriacao=XPTO").state.estagioApropriacao, undefined);
});

test("05M · geometria inteira 0..10000 em bigint; ausência = lacuna; sem float no valor", () => {
  assert.deepEqual(escalaBarras(["10.00", "5.00", null, "0.00"]), [10000, 5000, null, 0]);
  assert.deepEqual(escalaBarras([null, null]), [null, null]);
  assert.deepEqual(escalaBarras(["0.00"]), [0]);
  assert.deepEqual(escalaLinha(["-100.00", "0.00", "100.00", null]), [0, 5000, 10000, null]);
  assert.deepEqual(escalaLinha(["7.00", "7.00"]), [5000, 5000]);
  assert.deepEqual(escalaBarras(["99999999999.99", "33333333333.33"]), [10000, 3333]);
  const lib = readFileSync(new URL("../src/lib/dashboards.ts", import.meta.url), "utf8");
  for (const forbidden of ["parseFloat", "toFixed"]) assert.ok(!lib.includes(forbidden), forbidden);
});

test("05M · comparação em texto, sem cor de bom/ruim; anterior ausente e base zero", () => {
  assert.deepEqual(comparacaoTexto({ atual: "80.00", anterior: "50.00", delta: "30.00", percentual: "60.00" }, "2026-07"),
    { direcao: "alta", texto: "R$ 30,00 a mais que 07/2026 (60,00%)" });
  assert.deepEqual(comparacaoTexto({ atual: "10.00", anterior: "0.00", delta: "10.00", percentual: null }, "2026-07"),
    { direcao: "alta", texto: "R$ 10,00 a mais que 07/2026 (percentual não se aplica: base zero)" });
  assert.equal(comparacaoTexto({ atual: "5.00", anterior: "8.00", delta: "-3.00", percentual: "-37.50" }, "2026-07").texto,
    "R$ 3,00 a menos que 07/2026 (−37,50%)");
  assert.equal(comparacaoTexto({ atual: "5.00", anterior: "5.00", delta: "0.00", percentual: "0.00" }, "2026-07").direcao, "igual");
  assert.deepEqual(comparacaoTexto({ atual: "5.00", anterior: null, delta: null, percentual: null }, null, "2026-07"),
    { direcao: "sem", texto: "Sem comparação: 07/2026 sem dados" });
  assert.equal(comparacaoTexto({ atual: null, anterior: "5.00", delta: null, percentual: null }, "2026-07").direcao, "sem");
});

const contexto = {
  environment: "demo", baseCnpj: "00123456", aprovacaoFiscal: "NAO_APROVADA", evidencia: "SINTETICA_SOFTWARE",
  procedencia: { rotulo: "Simulador (demonstração)", codigo: "SIMULADOR", ambiente: "demo" }, pa: "2026-08", janela: 6,
  paDe: "2026-03", paAte: "2026-08", corteConhecimento: "2026-12-09T10:00:00Z", cortes: { "2026-08": "2026-09-05T12:00:00Z" },
  cobertura: { "2026-08": "INCOMPLETA" },
};

test("05M · schemas estritos recusam campo novo e dinheiro fora do contrato", () => {
  const vazioPa = {
    pa: "2026-07", situacao: "sem_dados", cobertura: null,
    credito: { apurado: null, apropriado: null, aApropriar: null, saldoCredor: null, percentualApropriacao: null, suspenso: null, inapropriavel: null, prescrito: null, inutilizavel: null },
    debito: { apurado: null, extinto: null, suspenso: null, saldo: null, excedente: null, inexigivel: null, pgtoAntecipado: null },
    saldoLiquido: { valor: null, situacao: "indisponivel", motivo: "SEM_DADO_NOS_DOIS_FEEDS", sinal: null },
    apropriacao: { sem: null, parcial: null, total: null, naoInformado: null },
  };
  const item = { atual: null, anterior: null, delta: null, percentual: null };
  const serie = {
    contexto, pas: [vazioPa], limitacoes: ["SEM_TOTAL_ENTRE_PAS"], regras: { kpi: "x" }, origemCalculo: "CALCULADO_PELA_APLICACAO",
    aprovacaoFiscal: "NAO_APROVADA",
    comparacao: { paAtual: "2026-08", paAnterior: null, paAnteriorCalendario: "2026-07", itens: { debito_apurado: item } },
  };
  assert.ok(serieSchema.safeParse(serie).success);
  assert.ok(!serieSchema.safeParse({ ...serie, total: "1.00" }).success, "sem total entre PAs");
  assert.ok(!serieSchema.safeParse({ ...serie, pas: [{ ...vazioPa, debito: { ...vazioPa.debito, apurado: 1 } }] }).success);
  const fornecedores = {
    contexto, base: "saldo_credor", top: 10, total: "14.00", ranking: [{ grupo: F, valor: "14.00", participacao: "100.00", documentos: 2, divergentes: 0 }],
    outros: { valor: null, grupos: 0 }, concentracao: { top5: "100.00", top10: "100.00", top20: "100.00" },
    matriz: { pas: ["2026-08"], linhas: [{ grupo: F, valores: { "2026-08": "14.00" } }] },
    aging: { dataBase: "EMISSAO", referencia: null, faixas: [{ id: "0_15", de: 0, ate: 15 }, { id: "16_mais", de: 16, ate: null }], linhas: [] },
    evolucaoGrupo: null, identificacao: { recolhimentos: "SEM_LOTE" }, regras: { ranking: "x" },
  };
  assert.ok(fornecedoresDashSchema.safeParse(fornecedores).success);
  assert.ok(!fornecedoresDashSchema.safeParse({ ...fornecedores, top: 15 }).success);
  const conciliacao = {
    contexto, disponivel: false, motivo: "SEM_SAP", contagens: null, percentualConciliado: null, naoComparaveis: null, valores: null,
    porFornecedor: [], porFornecedorTotal: 0, porPa: [], regras: { a: "b" },
  };
  assert.ok(conciliacaoDashSchema.safeParse(conciliacao).success);
  assert.ok(!conciliacaoDashSchema.safeParse({ ...conciliacao, disponivel: true }).success, "disponível exige contagens");
});

test("05M · página: gráficos por React.lazy, sem animação, sem hex e sem URL de drill montada à mão", () => {
  const dir = new URL("../src/pages/dashboards/", import.meta.url).pathname;
  const arquivos = readdirSync(dir).filter((name) => name.endsWith(".tsx"));
  const textos = Object.fromEntries(arquivos.map((name) => [name, readFileSync(join(dir, name), "utf8")]));
  assert.match(textos["chart-lazy.tsx"], /lazy\(\(\) => import\(["']\.\/serie-chart["']\)\)/);
  assert.match(textos["serie-chart.tsx"], /isAnimationActive=\{false\}/);
  assert.doesNotMatch(textos["serie-chart.tsx"], /stackId/);
  for (const [name, text] of Object.entries(textos)) {
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, `${name}: hex`);
    assert.doesNotMatch(text, /["'`]\/relatorios\?/, `${name}: URL de drill à mão`);
    for (const forbidden of ["parseFloat", "toFixed", "Number("]) assert.ok(!text.includes(forbidden), `${name}: ${forbidden}`);
    if (name !== "chart-lazy.tsx" && name !== "serie-chart.tsx") assert.doesNotMatch(text, /from\s+["']recharts["']/, name);
  }
});
