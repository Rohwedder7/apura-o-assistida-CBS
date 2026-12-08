import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abbreviateKey, bridgeBars, buildView, contextCoverageLabel, dashboardSchema, describeFilters, emptyKind, explain, filterRows, formatPa, metricToV1,
  sideCounts, splitKey, STATUS_LABEL, sumRows, unpairedValue,
} from "../src/lib/demo.ts";

// Espelho sintético da resposta de GET /api/demo/dashboard (fixtures/receita-debitos.demo.json + sap-saidas.demo.csv).
const K = (n: string) => `352701001234560001005500100000${n}1000001234`;
const fixture = {
  ambiente: "demo", cnpjBase: "00123456", competencia: "2027-01", metrica: "debito_apurado", coberturaCompleta: true,
  totalReceita: "2123.45", totalSap: "2193.35",
  contagem: { conciliado: 2, divergente: 1, so_receita: 1, so_sap: 1, cobertura_pendente: 0 },
  linhas: [
    { chave: K("0123"), receita: "1210.45", sap: "1210.45", delta: "0.00", status: "conciliado" },
    { chave: K("0124"), receita: "377.80", sap: "377.90", delta: "0.10", status: "divergente" },
    { chave: K("0125"), receita: "85.20", sap: null, delta: null, status: "so_receita" },
    { chave: K("0126"), receita: null, sap: "155.00", delta: null, status: "so_sap" },
    { chave: K("0127"), receita: "450.00", sap: "450.00", delta: "0.00", status: "conciliado" },
  ],
};

test("o schema rejeita dinheiro fora do contrato decimal", () => {
  assert.equal(dashboardSchema.safeParse(fixture).success, true);
  assert.equal(dashboardSchema.safeParse({ ...fixture, totalSap: 2193.35 }).success, false);
  assert.equal(dashboardSchema.safeParse({ ...fixture, totalSap: "2193,35" }).success, false);
});

test("contexto e contagens derivados das linhas", () => {
  const view = buildView(dashboardSchema.parse(fixture));
  assert.deepEqual(view.context, {
    raiz: "00123456", pa: "2027-01", paLabel: "01/2027", metrica: "debito_apurado", metricaLabel: "Débito apurado",
    metricaV1: "DEBITO_APURADO", coberturaSimuladaCompleta: true,
  });
  assert.deepEqual(view.counts, { conciliado: 2, divergente: 1, so_receita: 1, so_sap: 1, cobertura_pendente: 0 });
  assert.equal(view.totals.diff, 6990n);
});

test("ponte Receita → SAP fecha em centavos", () => {
  const { bridge } = buildView(dashboardSchema.parse(fixture));
  assert.equal(bridge.receita, 212345n);
  assert.equal(bridge.ajusteValor, 10n);
  assert.equal(bridge.soReceita, -8520n);
  assert.equal(bridge.soSap, 15500n);
  assert.equal(bridge.pendente, 0n);
  assert.equal(bridge.sap, 219335n);
  assert.equal(bridge.fecha, true);
});

test("ponte acusa total que não fecha com as linhas", () => {
  assert.equal(buildView(dashboardSchema.parse({ ...fixture, totalSap: "2193.36" })).bridge.fecha, false);
});

test("filtra por situação e por trecho da chave (P3, P4)", () => {
  const { rows } = buildView(dashboardSchema.parse(fixture));
  assert.equal(filterRows(rows, { situacao: "divergente", q: "" }).length, 1);
  assert.deepEqual(filterRows(rows, { q: "0124" }).map((row) => row.chave), [K("0124")]);
  assert.equal(filterRows(rows, { situacao: "conciliado", q: "0124" }).length, 0);
  const sums = sumRows(filterRows(rows, { situacao: "conciliado" }));
  assert.deepEqual(sums, { receita: 166045n, sap: 166045n });
});

test("ausência nunca vira divergência com cobertura pendente (N11)", () => {
  const view = buildView(dashboardSchema.parse({ ...fixture, coberturaCompleta: false }));
  const orphan = view.rows.find((row) => row.chave === K("0125"));
  assert.equal(orphan?.status, "cobertura_pendente");
  assert.equal(view.counts.so_receita + view.counts.so_sap, 0);
  assert.equal(view.counts.cobertura_pendente, 2);
  assert.notEqual(STATUS_LABEL[orphan!.status], "Divergente");
  assert.equal(view.bridge.pendente, 15500n - 8520n);
});

test("explicação usa valores exatos (P5)", () => {
  const view = buildView(dashboardSchema.parse(fixture));
  const row = view.rows.find((item) => item.status === "divergente")!;
  assert.equal(explain(row), "O SAP registra R$ 377,90 e a Receita R$ 377,80. A diferença é de +R$ 0,10 (SAP − Receita).");
});

test("PA e métrica", () => {
  assert.equal(formatPa("2027-01"), "01/2027");
  assert.equal(metricToV1("debito_apurado"), "DEBITO_APURADO");
  assert.equal(metricToV1("outra"), undefined);
});

test("barra de contexto nunca afirma cobertura que a fonte não forneceu (S1)", () => {
  const view = buildView(dashboardSchema.parse(fixture));
  assert.equal(view.context.coberturaSimuladaCompleta, true);
  assert.equal(contextCoverageLabel(), "Não verificada");
  assert.doesNotMatch(contextCoverageLabel(), /complet/i);
  assert.equal(contextCoverageLabel(undefined), "Não verificada");
  assert.equal(contextCoverageLabel("INDETERMINADA"), "Indeterminada");
  assert.equal(contextCoverageLabel("PARCIAL"), "Parcial");
  assert.equal(contextCoverageLabel("COMPLETA"), "Completa");
});

test("estado vazio distingue demonstração sem documentos de filtro sem resultado (S6)", () => {
  assert.equal(emptyKind(0, 0, { q: "" }), "sem-documentos");
  assert.equal(emptyKind(0, 0, { situacao: "divergente", q: "zzz" }), "sem-documentos");
  assert.equal(emptyKind(5, 0, { q: "zzz" }), "filtro");
  assert.equal(emptyKind(5, 0, { situacao: "so_sap", q: "" }), "filtro");
  assert.equal(emptyKind(5, 2, { situacao: "conciliado", q: "" }), "nenhum");
  assert.equal(emptyKind(5, 5, { q: "" }), "nenhum");
  assert.notEqual(emptyKind(5, 0, { q: "" }), "filtro");
});

test("descreve os filtros ativos em texto (S6)", () => {
  assert.deepEqual(describeFilters({ situacao: "divergente", q: "0124" }), ["Situação: Divergente", "Chave contém “0124”"]);
  assert.deepEqual(describeFilters({ q: "" }), []);
  assert.deepEqual(describeFilters({ q: "zzz" }), ["Chave contém “zzz”"]);
  assert.deepEqual(describeFilters({ situacao: "cobertura_pendente", q: "" }), ["Situação: Cobertura pendente"]);
});

test("abrevia a chave no meio preservando o trecho distintivo (S3)", () => {
  const chave = K("0123");
  assert.equal(chave.length, 44);
  const short = abbreviateKey(chave);
  assert.equal(typeof short, "string");
  assert.equal(short.length, 23);
  assert.equal(short, `${chave.slice(0, 6)}…${chave.slice(-16)}`);
  const all = ["0123", "0124", "0125", "0126", "0127"].map((n) => abbreviateKey(K(n)));
  assert.equal(new Set(all).size, all.length);
  assert.equal(abbreviateKey("0012345"), "0012345");
  assert.equal(abbreviateKey(""), "");
  assert.equal(abbreviateKey("00" + "1".repeat(21)), "00" + "1".repeat(21));
  assert.equal(abbreviateKey("000000000000000000000001"), "000000…0000000000000001");
});

test("divide a chave em duas metades sem perder caractere (S3)", () => {
  const chave = K("0124");
  const parts = splitKey(chave);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map((part) => part.length), [22, 22]);
  assert.equal(parts.join(""), chave);
  const odd = splitKey(chave.slice(0, 43));
  assert.deepEqual(odd.map((part) => part.length), [22, 21]);
  assert.equal(odd.join(""), chave.slice(0, 43));
  assert.deepEqual(splitKey("00123"), ["00123"]);
  assert.deepEqual(splitKey(""), [""]);
});

test("contagem por fonte: documentos com valor em cada lado (05G)", () => {
  const { rows } = buildView(dashboardSchema.parse(fixture));
  assert.deepEqual(sideCounts(rows), { receita: 4, sap: 4 });
  assert.deepEqual(sideCounts([]), { receita: 0, sap: 0 });
});

test("ponte em cascata: geometria inteira 0..10000 em bigint, rótulos exatos (05G)", () => {
  const { bridge } = buildView(dashboardSchema.parse(fixture));
  const bars = bridgeBars(bridge, false);
  assert.deepEqual(bars.map((bar) => [bar.label, bar.offset, bar.size]), [
    ["Receita", 0, 9681], ["Ajuste de valor", 9681, 100], ["Só Receita", 9293, 388], ["Só SAP", 9293, 706], ["SAP", 0, 10000],
  ]);
  assert.deepEqual(bars.map((bar) => bar.value), ["R$ 2.123,45", "+R$ 0,10", "−R$ 85,20", "+R$ 155,00", "R$ 2.193,35"]);
  assert.deepEqual(bars.map((bar) => bar.total), [true, false, false, false, true]);
  for (const bar of bars) assert.ok(Number.isInteger(bar.offset) && Number.isInteger(bar.size));
  assert.equal(bridgeBars(bridge, true).length, 6, "pendente entra quando pedido");
});

test("ponte em cascata: total zero não divide por zero; acumulado negativo devolve [] (05G)", () => {
  const zero = { receita: 0n, ajusteValor: 0n, soReceita: 0n, soSap: 0n, pendente: 0n, sap: 0n, fecha: true };
  const bars = bridgeBars(zero, false);
  assert.equal(bars.length, 5);
  assert.ok(bars.every((bar) => bar.offset === 0 && bar.size === 0));
  assert.deepEqual(bridgeBars({ ...zero, receita: 100n, soReceita: -500n, sap: -400n, fecha: false }, false), []);
});

test("Sem par: com cobertura incompleta ou pendente, nunca 0; mostra Não verificado (05G correção)", () => {
  const view = buildView(dashboardSchema.parse(fixture));
  assert.equal(unpairedValue(view, view.counts.so_receita), 1);
  assert.equal(unpairedValue(view, 0), 0);
  const incompleta = buildView(dashboardSchema.parse({ ...fixture, coberturaCompleta: false }));
  assert.equal(unpairedValue(incompleta, incompleta.counts.so_receita), "Não verificado");
  assert.equal(unpairedValue(incompleta, 0), "Não verificado");
  const pendente = { ...view, counts: { ...view.counts, cobertura_pendente: 2 } };
  assert.equal(unpairedValue(pendente, 0), "Não verificado");
});

test("ponte: rótulo curto Pendente no eixo (05G correção)", () => {
  const { bridge } = buildView(dashboardSchema.parse(fixture));
  assert.equal(bridgeBars(bridge, true)[4].label, "Pendente");
});
