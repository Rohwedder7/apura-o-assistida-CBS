import assert from "node:assert/strict";
import { test } from "node:test";
import {
  coverageOutcome, coverageQuery, coverageSchema, formatInstant, reasonLabel, SITUACAO_LABEL,
} from "../src/lib/coverage.ts";

const HASH = "a".repeat(64);
const response = (rfb: "COMPLETA" | "PARCIAL" | "INDETERMINADA", motivos: string[]) => ({
  escopo: { environment: "demo", baseCnpj: "00123456", feed: "DEBITOS", pa: "2027-01", metrica: "DEBITO_APURADO" },
  corte: "2026-12-04T10:00:00Z",
  rfb: {
    situacao: rfb, motivos,
    abrangencia: { lotes: 1, fatosVisiveis: 2, conflitos: 0, lacunas: 0 },
    evidencia: {
      hash: HASH, declaracaoSeq: 1, lotes: ["0f8fad5b-d9cb-469f-a165-70867728950e"],
      versoes: [{ chave: "000000000000000001", versao: 1, valor: "1.00", origemEm: "x", fonteOrigem: "GERADO_EM", conhecidoEm: "x", lote: "y" }],
      conflitos: [], lacunas: [], truncada: false,
    },
  },
  sap: { situacao: "INDETERMINADA", motivos: ["SAP_NAO_IMPORTADO", "03B_PENDENTE"] },
  combinado: { situacao: "INDETERMINADA", motivos: [...motivos, "SAP_NAO_IMPORTADO", "03B_PENDENTE"] },
  bloqueio: { fechamentoCompleto: true, motivo: "COBERTURA_COMBINADA_NAO_COMPLETA" },
  correlationId: "corr-sint-1",
});

test("aceita os três estados e descarta as versões fiscais (P12)", () => {
  for (const situacao of ["COMPLETA", "PARCIAL", "INDETERMINADA"] as const) {
    const parsed = coverageSchema.parse(response(situacao, ["SEM_BASELINE"]));
    assert.equal(parsed.rfb.situacao, situacao);
    assert.equal("versoes" in parsed.rfb.evidencia, false);
    assert.ok(SITUACAO_LABEL[situacao]);
  }
});

test("rejeita resposta fora do contrato (N10)", () => {
  assert.equal(coverageSchema.safeParse({ ...response("PARCIAL", []), rfb: { situacao: "OK" } }).success, false);
  assert.equal(coverageSchema.safeParse({ ...response("PARCIAL", []), corte: 1 }).success, false);
});

test("rótulos de motivo em pt-BR e código desconhecido como veio", () => {
  assert.match(reasonLabel("SEM_BASELINE"), /baseline/i);
  assert.equal(reasonLabel("CODIGO_NOVO_X"), "CODIGO_NOVO_X");
});

test("monta a consulta só com escopo válido", () => {
  assert.equal(coverageQuery({ baseCnpj: "00123456", pa: "2027-01", metrica: "DEBITO_APURADO" }),
    "/v1/cobertura?environment=demo&baseCnpj=00123456&pa=2027-01&metrica=DEBITO_APURADO");
  assert.equal(coverageQuery({ baseCnpj: "123", pa: "2027-01", metrica: "DEBITO_APURADO" }), undefined);
  assert.equal(coverageQuery({ baseCnpj: "00123456", pa: "2027-13", metrica: "DEBITO_APURADO" }), undefined);
  assert.equal(coverageQuery({ baseCnpj: "00123456", pa: "2027-01", metrica: undefined }), undefined);
});

test("404 sem sincronização é vazio informativo, não erro (N10)", () => {
  assert.equal(coverageOutcome({ status: 404, code: "ESCOPO_SEM_SINCRONIZACAO" }), "sem-sincronizacao");
  assert.equal(coverageOutcome({ status: 503, code: "SERVICE_UNAVAILABLE" }), "erro");
  assert.equal(coverageOutcome({ status: 404, code: "NOT_FOUND" }), "erro");
});

test("corte exibido em America/Sao_Paulo", () => {
  assert.equal(formatInstant("2026-12-04T10:00:00Z"), "04/12/2026, 07:00:00");
});
