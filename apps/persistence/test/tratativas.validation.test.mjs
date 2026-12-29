// SPEC 04D (ADR 022) · contrato das rotas internas da tratativa, sem banco. Somente dados sintéticos.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const FINDING = "00000000-0000-4000-8000-0000000000a1";
const EVENTOS = "/internal/v1/tratativa-eventos";
const leitura = (id = FINDING, query = "environment=demo&baseCnpj=00123456") =>
  `/internal/v1/reconciliation-findings/${id}/tratativa?${query}`;

/** Pedido que tem de ser recusado antes do banco: qualquer acesso ao Prisma reprova. */
async function recusado(options) {
  const { prisma, state } = untouchablePrisma();
  const app = server(prisma);
  try {
    const response = await app.inject({ headers: AUTH, ...options });
    assert.deepEqual(state.touched, [], "Prisma foi acessado");
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json().code, "INVALID");
    return response;
  } finally {
    await app.close();
  }
}

const corpo = (overrides = {}) => ({
  environment: "demo", baseCnpj: "00123456", casoId: "00000000-0000-5000-8000-0000000000c1", resultadoId: FINDING,
  revisaoEsperada: 0, tipo: "ANALISE", situacao: "EM_ANALISE", motivo: "Conferir a nota sintética", evidencia: null,
  autorId: "00000000-0000-4000-8000-0000000000b1", autorNome: "Usuária Sintética", ...overrides,
});

describe("POST /internal/v1/tratativa-eventos recusa sem tocar o banco", () => {
  const casos = {
    "campo extra (valor calculado)": { delta: "0.00" },
    "campo extra (revisão gravada)": { revisao: 1 },
    "ambiente homologacao": { environment: "homologacao" },
    "raiz inválida": { baseCnpj: "0012345" },
    "situação resolvida": { situacao: "RESOLVIDA" },
    "situação aberta": { situacao: "ABERTA" },
    "tipo desconhecido": { tipo: "DECISAO" },
    "motivo vazio": { motivo: "" },
    "motivo acima de 500": { motivo: "a".repeat(501) },
    "motivo numérico": { motivo: 5 },
    "evidência vazia": { evidencia: "" },
    "evidência acima de 500": { evidencia: "a".repeat(501) },
    "revisão negativa": { revisaoEsperada: -1 },
    "revisão em texto": { revisaoEsperada: "0" },
    "resultado fora do formato": { resultadoId: "x" },
    "autor fora do formato": { autorId: "x" },
    "nome do autor vazio": { autorNome: "" },
  };
  for (const [nome, overrides] of Object.entries(casos)) {
    test(nome, async () => {
      const motivo = "segredo-sintetico";
      const response = await recusado({ method: "POST", url: EVENTOS, payload: corpo({ motivo, ...overrides }) });
      assert.ok(!response.body.includes(motivo), "a recusa não ecoa o motivo");
    });
  }
  for (const campo of ["resultadoId", "revisaoEsperada", "tipo", "situacao", "motivo", "evidencia", "autorId", "casoId"]) {
    test(`sem ${campo}`, async () => {
      const { [campo]: _fora, ...resto } = corpo();
      await recusado({ method: "POST", url: EVENTOS, payload: resto });
    });
  }
});

describe("GET da tratativa recusa sem tocar o banco", () => {
  test("id, escopo ausente, ambiente e parâmetro desconhecido", async () => {
    for (const url of [
      leitura("x"), leitura(FINDING, "environment=demo"), leitura(FINDING, "environment=producao&baseCnpj=00123456"),
      leitura(FINDING, "environment=demo&baseCnpj=00123456&offset=1"),
    ]) await recusado({ method: "GET", url });
  });
});
