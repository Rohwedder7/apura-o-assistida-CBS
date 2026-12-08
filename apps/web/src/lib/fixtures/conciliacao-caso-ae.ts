/**
 * Evidência sintética do caso A–E (PRD §4.1). Cópia fiel de apps/api/tests/fixtures_motor.py (`entrada()` mais
 * `evidenciaTipo`), conferida por teste de deriva em test/conciliacoes.test.ts. Evidência de software, não aprovação
 * fiscal. NÃO vem do lote SAP enviado: o vínculo lote -> execução depende de decisão do Fiscal.
 * Escopo, chaves e IDs são inventados. Natureza, modelo e origem são opacos (ADR 012, P-1). Dinheiro e chaves em texto.
 */

const PA = "2027-01";
/** Chave sintética de 44 dígitos: mesma regra de `chave()` do servidor (modelo 55, série 001). */
const KEYS = {
  A: "35270100123456000100550010000000011000000010",
  B: "35270100123456000100550010000000021000000020",
  C: "35270100123456000100550010000000031000000030",
  D: "35270100123456000100550010000000041000000040",
  E: "35270100123456000100550010000000051000000050",
} as const;

export type ItemEvidencia = {
  itemId: string; pa: string; natureza: string; modelo: string; origem: string; chave: string; metrica: string; valor: string;
};

const item = (letra: keyof typeof KEYS, itemId: string, valor: string): ItemEvidencia => ({
  itemId, pa: PA, natureza: "DEBITO", modelo: "55", origem: "0", chave: KEYS[letra], metrica: "DEBITO_APURADO", valor,
});

export const CASO_AE = {
  evidenciaTipo: "SINTETICA_SOFTWARE",
  manifesto: {
    escopo: { ambiente: "demo", baseCnpj: "00123456", pa: PA },
    corte: "2027-02-10T12:00:00Z",
    layout: "sap-sint-1",
    regraVersao: "debito-normal-v1",
    tolerancia: "0.00",
    agregacao: { DEBITO_APURADO: "N1_ITENS_DISTINTOS" },
  },
  // A = 60,00 + 40,00 x 100,00; B = 80,10 x 80,00; C só SAP; D só Receita; E = 20,00 x 20,00.
  rfb: [
    item("A", "rfb-A-1", "100.00"),
    item("B", "rfb-B-1", "80.00"),
    item("D", "rfb-D-1", "50.00"),
    item("E", "rfb-E-1", "20.00"),
  ],
  sap: [
    item("A", "sap-A-1", "60.00"),
    item("A", "sap-A-2", "40.00"),
    item("B", "sap-B-1", "80.10"),
    item("C", "sap-C-1", "35.00"),
    item("E", "sap-E-1", "20.00"),
  ],
  cobertura: { rfb: { comprovada: true, grupos: [] as never[] }, sap: { comprovada: true, grupos: [] as never[] } },
} as const;
