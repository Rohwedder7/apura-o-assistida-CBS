// SPEC 04D-3 (ADR 023) · rotas internas do fechamento e registro da cobertura, sem banco. O que depende do SQL (travas,
// conflito, imutabilidade) está em fechamentos.db.test.mjs. Somente dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { Prisma } from "../dist/generated/client.js";
import { AUTH, FIXTURES_DIR, server, sha, untouchablePrisma } from "./helpers.mjs";

const uuid = (final) => `00000000-0000-4000-8000-${final.padStart(12, "0")}`;
const [RUN, CASO, FINDING] = ["f1", "c1", "a1"].map(uuid);
const SCOPE = "environment=demo&baseCnpj=00123456";
const url = (id = RUN, query = "") => `/internal/v1/reconciliation-runs/${id}/fechamento${query}`;
const RESUMO = {
  runId: RUN, resultHash: sha("run"), coberturaComprovada: true, coberturaPendente: 0, semComparacao: 0, totalExcecoes: 1,
  congeladas: null, fechamento: null,
};
const EXCECAO = {
  findingId: FINDING, ordinal: 1, chave: "1".repeat(44), status: "DIVERGENTE", rfb: "80.00", sap: "80.10", delta: "0.10",
  casoId: CASO, revisao: 2, aceite: { aceitaPor: "Sintética" },
};
const IDENTIDADE = {
  metrica: "DEBITO_APURADO", chave: "1".repeat(44), origem: "0", modelo: "55", natureza: "DEBITO", pa: "2027-01",
  evidenceKind: "SINTETICA_SOFTWARE", baseCnpj: "00123456", environment: "demo",
};
const corpo = (overrides = {}) => ({
  environment: "demo", baseCnpj: "00123456", resultHash: RESUMO.resultHash, situacao: "FECHADA_COM_RESSALVAS",
  ressalvas: [{ findingId: FINDING, casoId: CASO, revisao: 2 }], motivo: "Período conferido", autorId: uuid("b1"),
  autorNome: "Usuária Sintética", ...overrides,
});

/** Prisma falso: devolve as leituras na ordem e guarda cada comando. A transação usa o mesmo objeto. */
function comLeituras(leituras, run = null) {
  const comandos = [];
  const fila = [...leituras];
  const registrar = (strings, values) => {
    const { sql, values: planos } = Prisma.sql(strings, ...values);
    comandos.push({ sql, values: planos });
  };
  const prisma = {
    $transaction: async (work) => work(prisma),
    $executeRaw: async (strings, ...values) => { registrar(strings, values); return 1; },
    $queryRaw: async (strings, ...values) => {
      registrar(strings, values);
      assert.ok(fila.length > 0, "leitura não prevista");
      return fila.shift();
    },
    reconciliationRun: { findFirst: async () => run },
  };
  return { prisma, comandos };
}
async function pedir(prisma, options) {
  const app = server(prisma);
  try {
    return await app.inject({ headers: AUTH, ...options });
  } finally {
    await app.close();
  }
}
const fechar = (prisma, payload = corpo()) => pedir(prisma, { method: "POST", url: url(), payload });
const gravou = (comandos) => comandos.some(({ sql }) => /INSERT INTO "FechamentoExecucao"/.test(sql));

describe("recusa sem tocar o banco", () => {
  const recusado = async (options) => {
    const { prisma, state } = untouchablePrisma();
    const response = await pedir(prisma, options);
    assert.deepEqual(state.touched, [], "Prisma foi acessado");
    assert.deepEqual([response.statusCode, response.json().code], [400, "INVALID"], response.body);
    return response;
  };
  const ressalva = corpo().ressalvas[0];
  for (const [nome, overrides] of Object.entries({
    "campo extra (cobertura)": { comprovada: true },
    "ambiente homologacao": { environment: "homologacao" },
    "raiz inválida": { baseCnpj: "0012345" },
    "situação desconhecida": { situacao: "ABERTA" },
    "motivo vazio": { motivo: "" },
    "motivo só com espaços": { motivo: " \n" },
    "motivo acima de 500": { motivo: "a".repeat(501) },
    "hash fora do formato": { resultHash: "x" },
    "autor fora do formato": { autorId: "x" },
    "nome do autor vazio": { autorNome: "" },
    "revisão zero": { ressalvas: [{ ...ressalva, revisao: 0 }] },
    "ressalva sem caso": { ressalvas: [{ ...ressalva, casoId: null }] },
    "ressalva com valor": { ressalvas: [{ ...ressalva, delta: "0.10" }] },
    "mais de 200 ressalvas": { ressalvas: Array(201).fill(ressalva) },
  })) {
    test(nome, async () => {
      const motivo = "segredo-sintetico";
      const response = await recusado({ method: "POST", url: url(), payload: corpo({ motivo, ...overrides }) });
      assert.ok(!response.body.includes(motivo), "a recusa não ecoa o motivo");
    });
  }
  for (const campo of Object.keys(corpo())) {
    test(`sem ${campo}`, async () => {
      const { [campo]: _fora, ...resto } = corpo();
      await recusado({ method: "POST", url: url(), payload: resto });
    });
  }
  test("leitura com id, escopo, ambiente ou parâmetro inválido", async () => {
    for (const alvo of [url("x", `?${SCOPE}`), url(RUN, "?environment=demo"), url(RUN, "?environment=producao&baseCnpj=00123456"),
      url(RUN, `?${SCOPE}&offset=1`)]) await recusado({ method: "GET", url: alvo });
  });
});

describe("leitura", () => {
  test("devolve o estado sem a lista congelada; a leitura das exceções a recebe", async () => {
    const congeladas = [{ findingId: FINDING, casoId: CASO, revisao: 2 }];
    const { prisma, comandos } = comLeituras([[{ ...RESUMO, congeladas, fechamento: { situacao: "FECHADA_COM_RESSALVAS" } }], [EXCECAO]]);
    const response = await pedir(prisma, { method: "GET", url: url(RUN, `?${SCOPE}`) });
    assert.equal(response.statusCode, 200, response.body);
    const { congeladas: _fora, ...resumo } = RESUMO;
    assert.deepEqual(response.json(), { ...resumo, fechamento: { situacao: "FECHADA_COM_RESSALVAS" }, excecoes: [EXCECAO] });
    assert.ok(comandos[1].values.includes(JSON.stringify(congeladas)));
  });
  test("execução inexistente ou de outra raiz = 404 NOT_FOUND", async () => {
    const response = await pedir(comLeituras([[]]).prisma, { method: "GET", url: url(RUN, `?${SCOPE}`) });
    assert.deepEqual([response.statusCode, response.json().code], [404, "NOT_FOUND"]);
  });
});

describe("fechamento", () => {
  test("trava a execução, depois os documentos, confere e grava a lista congelada", async () => {
    const fechada = { ...RESUMO, fechamento: { situacao: "FECHADA_COM_RESSALVAS" } };
    const { prisma, comandos } = comLeituras([[RESUMO], [IDENTIDADE], [EXCECAO], [fechada], [EXCECAO]]);
    const response = await fechar(prisma);
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().fechamento.situacao, "FECHADA_COM_RESSALVAS");
    const travas = comandos.filter(({ sql }) => /pg_advisory_xact_lock/.test(sql));
    assert.deepEqual(travas.map(({ values }) => values[0]), [727014, 727013]);
    // A mesma chave que a tratativa usa, na ordem dela, qualquer que seja a ordem das colunas lidas.
    assert.deepEqual(travas[1].values[1], [JSON.stringify({
      environment: "demo", baseCnpj: "00123456", evidenceKind: "SINTETICA_SOFTWARE", pa: "2027-01", natureza: "DEBITO",
      modelo: "55", origem: "0", chave: "1".repeat(44), metrica: "DEBITO_APURADO",
    })]);
    const gravacao = comandos.findIndex(({ sql }) => /INSERT INTO "FechamentoExecucao"/.test(sql));
    assert.ok(gravacao > comandos.indexOf(travas[1]), "grava só depois das travas");
    assert.ok(comandos[gravacao].values.includes(JSON.stringify(corpo().ressalvas)));
  });
  for (const [nome, leituras, status, code] of [
    ["inexistente", [[]], 404, "NOT_FOUND"],
    ["já fechada", [[{ ...RESUMO, fechamento: { situacao: "FECHADA" } }]], 409, "EXECUCAO_JA_FECHADA"],
    ["hash de outra execução", [[{ ...RESUMO, resultHash: sha("outra") }], [IDENTIDADE], [EXCECAO]], 409, "FECHAMENTO_CONFLITANTE"],
    ["revisão mais nova", [[RESUMO], [IDENTIDADE], [{ ...EXCECAO, revisao: 3 }]], 409, "FECHAMENTO_CONFLITANTE"],
    ["sem aceite", [[RESUMO], [IDENTIDADE], [{ ...EXCECAO, aceite: null }]], 409, "FECHAMENTO_CONFLITANTE"],
  ]) {
    test(`${nome} = ${status} ${code}, sem gravar`, async () => {
      const { prisma, comandos } = comLeituras(leituras);
      const response = await fechar(prisma);
      assert.deepEqual([response.statusCode, response.json().code], [status, code]);
      assert.equal(gravou(comandos), false);
    });
  }
  test("falha do banco = 500 INTERNAL, sem o motivo na resposta", async () => {
    const response = await fechar({ $transaction: async () => { throw new Error("falha sintética"); } });
    assert.deepEqual([response.statusCode, response.json().code], [500, "INTERNAL"]);
    assert.ok(!response.body.includes(corpo().motivo));
  });
});

describe("cobertura registrada com o run", () => {
  const vetor = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "reconciliation-run-ae.json"), "utf8"));
  const enviar = async (cobertura, existente) => {
    const { prisma, comandos } = comLeituras([[{ id: RUN }]], existente);
    const response = await pedir(prisma, {
      method: "POST", url: "/internal/v1/reconciliation-runs",
      payload: { ...vetor, ...(cobertura === undefined ? {} : { coberturaComprovada: cobertura }) },
    });
    return { response, coberturas: comandos.filter(({ sql }) => /INSERT INTO "ExecucaoCobertura"/.test(sql)) };
  };
  const existente = { id: RUN, resultHash: vetor.resultHash };
  for (const [nome, anterior, status] of [["run novo", null, 201], ["reenvio do mesmo run", existente, 200]]) {
    for (const cobertura of [true, false]) {
      test(`${nome} com cobertura ${cobertura}: grava uma vez, sem trocar a que existe`, async () => {
        const { response, coberturas } = await enviar(cobertura, anterior);
        assert.equal(response.statusCode, status, response.body);
        assert.equal(coberturas.length, 1);
        assert.equal(coberturas[0].values[1], cobertura);
        assert.match(coberturas[0].sql, /ON CONFLICT DO NOTHING/);
      });
    }
  }
  test("sem a cobertura, nada é registrado; run com outro hash não registra", async () => {
    const semCobertura = await enviar(undefined, null);
    assert.deepEqual([semCobertura.response.statusCode, semCobertura.coberturas], [201, []]);
    const conflito = await enviar(true, { id: RUN, resultHash: sha("outro") });
    assert.deepEqual([conflito.response.statusCode, conflito.response.json().code, conflito.coberturas], [409, "RUN_CONFLICT", []]);
  });
  test("cobertura fora do tipo booleano = 400", async () => {
    const { prisma } = untouchablePrisma();
    const response = await pedir(prisma, {
      method: "POST", url: "/internal/v1/reconciliation-runs", payload: { ...vetor, coberturaComprovada: "true" },
    });
    assert.deepEqual([response.statusCode, response.json().code], [400, "INVALID"]);
  });
});
