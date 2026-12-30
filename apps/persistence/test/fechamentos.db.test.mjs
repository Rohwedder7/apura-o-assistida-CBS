// SPEC 04D-3 (ADR 023) · fechamento de uma execução em PostgreSQL real (CBS_TEST_DATABASE_URL): cobertura registrada uma vez,
// travas, revisões reconferidas, um fechamento por execução, lista congelada e guardas do banco. Somente dados sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../dist/generated/client.js";
import { ADMIN_URL, AUTH, FIXTURES_DIR, createDatabase, prismaCli, server, sha, withClient } from "./helpers.mjs";

const VECTOR = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "reconciliation-run-ae.json"), "utf8"));
const RUNS = "/internal/v1/reconciliation-runs";
const ANA = { autorId: randomUUID(), autorNome: "Ana Sintética" };
const BRUNO = { autorId: randomUUID(), autorNome: "Bruno Sintético" };
let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_fechamento");
  const deployed = prismaCli(["migrate", "deploy"], url);
  assert.equal(deployed.status, 0, deployed.output);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  app = server(prisma);
});

after(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

const db = (sql, params = []) => withClient(pg, url, async (client) => (await client.query(sql, params)).rows);
/** Raiz sintética nova por teste: cada caso tem o próprio escopo. */
const novaRaiz = () => `96${String(++seq).padStart(6, "0")}`;

/** Grava uma execução A–E e devolve o corpo, o id e os resultados na ordem A, B, C, D, E. */
async function executar(raiz, overrides = {}) {
  const corpo = {
    ...structuredClone(VECTOR), baseCnpj: raiz, runKeySha256: sha(`fechamento-${++seq}`), coberturaComprovada: true, ...overrides,
  };
  const criado = await app.inject({ method: "POST", url: RUNS, headers: AUTH, payload: corpo });
  assert.equal(criado.statusCode, 201, criado.body);
  const { id } = criado.json();
  const itens = await db(`SELECT * FROM "ReconciliationFinding" WHERE "runId" = $1 ORDER BY "ordinal"`, [id]);
  return { corpo, id, itens };
}

/** Execução com n resultados do mesmo status e chaves distintas. */
function sintetica(n, status) {
  const modelo = VECTOR.findings.find((item) => item.status === status);
  const porStatus = { ...Object.fromEntries(Object.keys(VECTOR.contagens.porStatus).map((nome) => [nome, 0])), [status]: n };
  return {
    itemCounts: { rfb: n, sap: n }, contagens: { ...VECTOR.contagens, grupos: n, porStatus }, findingCount: n,
    findings: Array.from({ length: n }, (_, i) => ({ ...modelo, ordinal: i + 1, chave: String(i + 1).padStart(44, "0") })),
  };
}

const ler = (id, raiz) => app.inject({
  method: "GET", headers: AUTH, url: `${RUNS}/${id}/fechamento?environment=demo&baseCnpj=${raiz}`,
});
const estado = async (id, raiz) => {
  const resposta = await ler(id, raiz);
  assert.equal(resposta.statusCode, 200, resposta.body);
  return resposta.json();
};
const congelar = (lido) => lido.excecoes.map(({ findingId, casoId, revisao }) => ({ findingId, casoId, revisao }));
const fechar = (id, raiz, lido, overrides = {}, headers = {}) => app.inject({
  method: "POST", url: `${RUNS}/${id}/fechamento`, headers: { ...AUTH, ...headers },
  payload: {
    environment: "demo", baseCnpj: raiz, resultHash: lido.resultHash, motivo: "Conferido", ...ANA,
    situacao: lido.excecoes.length ? "FECHADA_COM_RESSALVAS" : "FECHADA", ressalvas: congelar(lido), ...overrides,
  },
});

/** Registra na tratativa do resultado, sempre na revisão seguinte. */
async function registrar(raiz, resultadoId, dados) {
  const { casoId, eventos } = (await app.inject({
    method: "GET", headers: AUTH, url: `/internal/v1/reconciliation-findings/${resultadoId}/tratativa?environment=demo&baseCnpj=${raiz}`,
  })).json();
  return app.inject({
    method: "POST", url: "/internal/v1/tratativa-eventos", headers: AUTH,
    payload: { environment: "demo", baseCnpj: raiz, casoId: casoId ?? randomUUID(), resultadoId, revisaoEsperada: eventos.length,
      motivo: "Conferido", evidencia: null, ...ANA, ...dados },
  });
}
const PROPOSTA = { tipo: "PROPOSTA", situacao: "PROPOSTA", motivo: "Arredondamento", evidencia: "Chamado 1" };
const ACEITE = { tipo: "ACEITE", situacao: "ACEITA", ...BRUNO };
const REABERTURA = { tipo: "REABERTURA", situacao: "EM_ANALISE", motivo: "Chegou outra nota", ...BRUNO };
async function gravar(raiz, resultadoId, ...passos) {
  for (const dados of passos) {
    const resposta = await registrar(raiz, resultadoId, dados);
    assert.equal(resposta.statusCode, 201, resposta.body);
  }
}

/** Execução A–E com as três diferenças justificadas e aceitas. */
async function pronta(overrides = {}) {
  const raiz = novaRaiz();
  const run = await executar(raiz, overrides);
  for (const item of run.itens.slice(1, 4)) await gravar(raiz, item.id, PROPOSTA, ACEITE);
  return { raiz, ...run };
}
const fechamentos = (id) => db(`SELECT * FROM "FechamentoExecucao" WHERE "runId" = $1`, [id]);
const cobertura = async (id) => (await db(`SELECT "comprovada" FROM "ExecucaoCobertura" WHERE "runId" = $1`, [id]))
  .map((linha) => linha.comprovada);

describe("cobertura da execução", () => {
  test("gravada com o run, fora da chave e do hash; ausente quando quem envia ainda não a declara", async () => {
    const raiz = novaRaiz();
    for (const comprovada of [true, false]) {
      const { id, corpo } = await executar(raiz, { coberturaComprovada: comprovada });
      assert.deepEqual(await cobertura(id), [comprovada]);
      const lido = await estado(id, raiz);
      assert.deepEqual([lido.coberturaComprovada, lido.resultHash], [comprovada, corpo.resultHash]);
    }
    const { id } = await executar(raiz, { coberturaComprovada: undefined });
    assert.deepEqual([await cobertura(id), (await estado(id, raiz)).coberturaComprovada], [[], null]);
  });

  test("reenvio registra a cobertura de run anterior e nunca troca a que já existe", async () => {
    const raiz = novaRaiz();
    const { id, corpo } = await executar(raiz, { coberturaComprovada: undefined });
    const antes = await db(`SELECT * FROM "ReconciliationRun" WHERE "id" = $1`, [id]);
    for (const [enviada, gravada] of [[undefined, []], [false, [false]], [true, [false]]]) {
      const reenvio = await app.inject({ method: "POST", url: RUNS, headers: AUTH, payload: { ...corpo, coberturaComprovada: enviada } });
      assert.deepEqual([reenvio.statusCode, reenvio.json().id, reenvio.json().created], [200, id, false], reenvio.body);
      assert.deepEqual(await cobertura(id), gravada);
    }
    assert.deepEqual(await db(`SELECT * FROM "ReconciliationRun" WHERE "id" = $1`, [id]), antes);
    const conflito = await app.inject({ method: "POST", url: RUNS, headers: AUTH, payload: { ...corpo, resultHash: sha("outro") } });
    assert.deepEqual([conflito.statusCode, conflito.json().code], [409, "RUN_CONFLICT"]);
  });
});

describe("leitura", () => {
  test("contagens e exceções em ordem, com a última revisão e o aceite que vale", async () => {
    const raiz = novaRaiz();
    const { id, itens } = await executar(raiz);
    await gravar(raiz, itens[1].id, PROPOSTA, ACEITE);
    await gravar(raiz, itens[2].id, PROPOSTA);
    // Tratativa em documento conciliado não é pendência nem ressalva.
    await gravar(raiz, itens[0].id, { tipo: "ANALISE", situacao: "EM_ANALISE" });
    const lido = await estado(id, raiz);
    assert.deepEqual([lido.runId, lido.coberturaPendente, lido.semComparacao, lido.totalExcecoes, lido.fechamento], [id, 0, 0, 3, null]);
    assert.deepEqual(lido.excecoes.map((e) => [e.findingId, e.ordinal, e.status, e.rfb, e.sap, e.delta, e.revisao, e.aceite !== null]), [
      [itens[1].id, 2, "DIVERGENTE", "80.00", "80.10", "0.10", 2, true],
      [itens[2].id, 3, "SO_SAP", null, "35.00", null, 1, false],
      [itens[3].id, 4, "SO_RECEITA", "50.00", null, null, 0, false]]);
    const { aceitaEm, ...aceite } = lido.excecoes[0].aceite;
    assert.match(aceitaEm, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    assert.deepEqual(aceite, { propostaPor: ANA.autorNome, justificativa: "Arredondamento", evidencia: "Chamado 1",
      aceitaPor: BRUNO.autorNome, parecer: "Conferido", rfb: "80.00", sap: "80.10", delta: "0.10" });
    assert.equal(lido.excecoes[2].casoId, null);
    assert.ok(!JSON.stringify(lido).includes(BRUNO.autorId), "sem identificador de autor");
  });

  test("os valores do aceite são os do resultado citado, não os desta execução", async () => {
    const raiz = novaRaiz();
    const um = await executar(raiz);
    await gravar(raiz, um.itens[1].id, PROPOSTA, ACEITE);
    const findings = structuredClone(VECTOR.findings);
    Object.assign(findings[1], { sap: "80.20", delta: "0.20" });
    const dois = await executar(raiz, { findings, resultHash: sha("outro-resultado") });
    const [b] = (await estado(dois.id, raiz)).excecoes;
    assert.deepEqual([b.sap, b.delta, b.aceite.sap, b.aceite.delta], ["80.20", "0.20", "80.10", "0.10"]);
  });

  test("resultados sem comparação e execução sem resultado nenhum", async () => {
    const raiz = novaRaiz();
    const findings = structuredClone(VECTOR.findings).map((item, i) =>
      ({ ...item, status: ["COBERTURA_PENDENTE", "AMBIGUO", "NAO_COMPARAVEL", "DENTRO_DA_TOLERANCIA", "CONCILIADO"][i] }));
    const { id } = await executar(raiz, { findings });
    const lido = await estado(id, raiz);
    assert.deepEqual([lido.coberturaPendente, lido.semComparacao, lido.totalExcecoes, lido.excecoes.length], [1, 3, 1, 1]);
    const vazia = await executar(raiz, { ...sintetica(0, "CONCILIADO"), resultHash: sha("vazia") });
    const semResultados = await estado(vazia.id, raiz);
    assert.deepEqual([semResultados.semComparacao, semResultados.totalExcecoes, semResultados.excecoes], [0, 0, []]);
  });

  test("acima de 200 exceções devolve o total e só as 201 primeiras", async () => {
    const raiz = novaRaiz();
    const { id } = await executar(raiz, sintetica(230, "SO_SAP"));
    const lido = await estado(id, raiz);
    assert.deepEqual([lido.totalExcecoes, lido.excecoes.length, lido.excecoes[200].ordinal], [230, 201, 201]);
  });

  test("inexistente e outra raiz recebem o mesmo 404, na leitura e no envio", async () => {
    const { raiz, id } = await pronta();
    const lido = await estado(id, raiz);
    const outra = novaRaiz();
    for (const alvo of [id, randomUUID()]) {
      for (const resposta of [await ler(alvo, outra), await fechar(alvo, outra, lido)]) {
        assert.deepEqual([resposta.statusCode, resposta.json().code], [404, "NOT_FOUND"], resposta.body);
      }
    }
    assert.deepEqual(await fechamentos(id), []);
  });
});

describe("fechamento", () => {
  test("com ressalvas: 201, lista congelada, autor e correlação; execução e resultados intactos", async () => {
    const { raiz, id, itens } = await pronta();
    const foto = async () => [await db(`SELECT * FROM "ReconciliationRun" WHERE "id" = $1`, [id]),
      await db(`SELECT * FROM "ReconciliationFinding" WHERE "runId" = $1 ORDER BY "ordinal"`, [id])];
    const [calculo, antes] = [await foto(), await estado(id, raiz)];
    const resposta = await fechar(id, raiz, antes, { motivo: "Conferido\n\u{1f9fe}" }, { "x-correlation-id": "corr-fechamento" });
    assert.equal(resposta.statusCode, 201, resposta.body);
    const { fechamento, ...resto } = resposta.json();
    const { fechamento: _antes, ...restoAntes } = antes;
    assert.deepEqual(resto, restoAntes);
    assert.match(fechamento.fechadoEm, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    assert.deepEqual({ ...fechamento, fechadoEm: null },
      { situacao: "FECHADA_COM_RESSALVAS", motivo: "Conferido\n\u{1f9fe}", autorNome: ANA.autorNome, fechadoEm: null });
    const [linha] = await fechamentos(id);
    assert.deepEqual([linha.resultHash, linha.comprovada, linha.autorId, linha.correlationId, linha.ressalvas.map((r) => r.findingId)],
      [VECTOR.resultHash, true, ANA.autorId, "corr-fechamento", itens.slice(1, 4).map((item) => item.id)]);
    assert.deepEqual(linha.ressalvas, congelar(antes));
    assert.deepEqual(await foto(), calculo);
    assert.deepEqual([calculo[1][1].status, calculo[1][1].delta], ["DIVERGENTE", "0.10"]);
  });

  test("reabrir a tratativa ou executar de novo não muda a execução fechada", async () => {
    const { raiz, id, itens } = await pronta();
    const fechado = (await fechar(id, raiz, await estado(id, raiz))).json();
    await gravar(raiz, itens[1].id, REABERTURA, { ...PROPOSTA, motivo: "Outra justificativa" });
    assert.deepEqual(await estado(id, raiz), fechado);
    const outra = await executar(raiz, { corte: "2027-03-10T12:00:00Z" });
    assert.deepEqual(await estado(id, raiz), fechado);
    const nova = await estado(outra.id, raiz);
    assert.deepEqual([nova.fechamento, nova.excecoes[0].revisao, nova.excecoes[0].aceite], [null, 4, null]);
  });

  test("sem exceção fecha como FECHADA; 200 ressalvas cabem no corpo", async () => {
    const raiz = novaRaiz();
    const limpa = await executar(raiz, sintetica(3, "CONCILIADO"));
    const resposta = await fechar(limpa.id, raiz, await estado(limpa.id, raiz));
    assert.deepEqual([resposta.statusCode, resposta.json().fechamento?.situacao], [201, "FECHADA"], resposta.body);

    const cheia = await executar(raiz, sintetica(200, "SO_SAP"));
    await withClient(pg, url, async (client) => {
      await client.query(`INSERT INTO "TratativaCaso" ("id", "environment", "baseCnpj", "evidenceKind", "pa", "natureza", "modelo",
          "origem", "chave", "metrica")
        SELECT gen_random_uuid(), 'demo', $2, 'SINTETICA_SOFTWARE', "pa", "natureza", "modelo", "origem", "chave", "metrica"
        FROM "ReconciliationFinding" WHERE "runId" = $1`, [cheia.id, raiz]);
      for (const [revisao, tipo, situacao, pessoa] of [[1, "PROPOSTA", "PROPOSTA", ANA], [2, "ACEITE", "ACEITA", BRUNO]]) {
        await client.query(`INSERT INTO "TratativaEvento" ("id", "casoId", "revisao", "findingId", "tipo", "situacao", "motivo",
            "evidencia", "autorId", "autorNome", "correlationId")
          SELECT gen_random_uuid(), c."id", $2, f."id", $3, $4, 'carga', 'Chamado 1', $5, $6, 'carga'
          FROM "ReconciliationFinding" f JOIN "TratativaCaso" c ON c."chave" = f."chave" AND c."baseCnpj" = $7
          WHERE f."runId" = $1`, [cheia.id, revisao, tipo, situacao, pessoa.autorId, pessoa.autorNome, raiz]);
      }
    });
    const grande = await fechar(cheia.id, raiz, await estado(cheia.id, raiz), { motivo: "\u{1f9fe}".repeat(500) });
    assert.equal(grande.statusCode, 201, grande.body);
    assert.equal((await fechamentos(cheia.id))[0].ressalvas.length, 200);
  });

  for (const [nome, mudar] of Object.entries({
    "tratativa reaberta depois da leitura": (raiz, itens) => gravar(raiz, itens[1].id, REABERTURA),
    "reaberta, reproposta e aceita de novo": (raiz, itens) => gravar(raiz, itens[1].id, REABERTURA, PROPOSTA, ACEITE),
  })) {
    test(`${nome} = 409 FECHAMENTO_CONFLITANTE, sem gravar`, async () => {
      const { raiz, id, itens } = await pronta();
      const visto = await estado(id, raiz);
      await mudar(raiz, itens);
      const recusa = await fechar(id, raiz, visto);
      assert.deepEqual([recusa.statusCode, recusa.json().code], [409, "FECHAMENTO_CONFLITANTE"], recusa.body);
      assert.deepEqual(await fechamentos(id), []);
    });
  }

  test("lista incompleta, sem aceite, de outro caso ou hash de outra execução = 409, sem gravar", async () => {
    const { raiz, id, itens } = await pronta();
    const visto = await estado(id, raiz);
    const ressalvas = congelar(visto);
    for (const troca of [
      { ressalvas: ressalvas.slice(1) }, { ressalvas: [], situacao: "FECHADA" }, { resultHash: sha("outro") },
      { ressalvas: [{ ...ressalvas[0], casoId: randomUUID() }, ...ressalvas.slice(1)] },
      { ressalvas: [{ ...ressalvas[0], revisao: 1 }, ...ressalvas.slice(1)] },
    ]) {
      const recusa = await fechar(id, raiz, visto, troca);
      assert.deepEqual([recusa.statusCode, recusa.json().code], [409, "FECHAMENTO_CONFLITANTE"], JSON.stringify(troca));
    }
    await gravar(raiz, itens[1].id, REABERTURA, PROPOSTA);
    const semAceite = await fechar(id, raiz, await estado(id, raiz));
    assert.deepEqual([semAceite.statusCode, semAceite.json().code], [409, "FECHAMENTO_CONFLITANTE"], "a revisão bate, mas não é aceite");
    assert.deepEqual(await fechamentos(id), []);
  });

  test("envios simultâneos: um 201, os demais 409 EXECUCAO_JA_FECHADA, um registro", async () => {
    const { raiz, id } = await pronta();
    const visto = await estado(id, raiz);
    const respostas = await Promise.all(Array.from({ length: 6 }, (_, n) => fechar(id, raiz, visto, { motivo: `envio-${n}` })));
    assert.deepEqual(respostas.map((r) => r.statusCode).sort(), [201, 409, 409, 409, 409, 409], respostas.map((r) => r.body).join("\n"));
    for (const recusa of respostas.filter((r) => r.statusCode === 409)) {
      assert.equal(recusa.json().code, "EXECUCAO_JA_FECHADA");
      assert.ok(!recusa.body.includes("envio-"), "a recusa não ecoa o motivo");
    }
    assert.equal((await fechamentos(id)).length, 1);
  });

  test("fechamento e tratativa disputam a mesma trava do documento", async () => {
    const { raiz, id, itens } = await pronta();
    const visto = await estado(id, raiz);
    const { chave, modelo, origem, metrica, pa, natureza } = itens[1];
    const chaveDaTrava = JSON.stringify({ environment: "demo", baseCnpj: raiz, evidenceKind: "SINTETICA_SOFTWARE", pa, natureza,
      modelo, origem, chave, metrica });
    await withClient(pg, url, async (client) => {
      const esperando = async () => Number((await client.query(`SELECT count(*) AS n FROM pg_locks
        WHERE "locktype" = 'advisory' AND "classid" = 727013 AND NOT "granted"`)).rows[0].n);
      const aguardar = async (n) => {
        for (let i = 0; i < 100 && await esperando() < n; i += 1) await new Promise((pronto) => setTimeout(pronto, 20));
        assert.equal(await esperando(), n);
      };
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(727013, hashtext($1))", [chaveDaTrava]);
      // A reabertura entra primeiro na fila: quando ela gravar, a revisão que o fechamento viu já não vale.
      const reabertura = registrar(raiz, itens[1].id, REABERTURA);
      await aguardar(1);
      const envio = fechar(id, raiz, visto);
      await aguardar(2);
      await client.query("COMMIT");
      assert.equal((await reabertura).statusCode, 201);
      const recusa = await envio;
      assert.deepEqual([recusa.statusCode, recusa.json().code], [409, "FECHAMENTO_CONFLITANTE"], recusa.body);
    });
    assert.deepEqual(await fechamentos(id), []);
  });
});

describe("guardas do banco", () => {
  const inserir = (runId, valores = {}) => {
    const linha = { comprovada: true, situacao: "FECHADA", ressalvas: [], motivo: "direto", correlationId: "direto", resultHash: sha("x"), ...valores };
    return db(`INSERT INTO "FechamentoExecucao" ("id", "runId", "comprovada", "resultHash", "situacao", "ressalvas", "motivo", "autorId",
        "autorNome", "correlationId") VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6, $7, 'Ana Sintética', $8)`,
    [runId, linha.comprovada, linha.resultHash, linha.situacao, JSON.stringify(linha.ressalvas), linha.motivo, ANA.autorId, linha.correlationId]);
  };

  test("sem cobertura comprovada não há fechamento, por SQL ou pela rota interna", async () => {
    const raiz = novaRaiz();
    for (const coberturaComprovada of [false, undefined]) {
      const { id } = await executar(raiz, { ...sintetica(2, "CONCILIADO"), coberturaComprovada });
      await assert.rejects(inserir(id), /FechamentoExecucao_cobertura_fkey/);
      await assert.rejects(inserir(id, { comprovada: false }), /FechamentoExecucao_comprovada_check/);
      const pelaRota = await fechar(id, raiz, await estado(id, raiz));
      assert.deepEqual([pelaRota.statusCode, pelaRota.json().code], [500, "INTERNAL"], "a API decide antes; aqui é a última barreira");
      assert.deepEqual(await fechamentos(id), []);
    }
  });

  test("um fechamento por execução; situação, ressalvas, hash e motivo coerentes", async () => {
    const raiz = novaRaiz();
    const { id } = await executar(raiz, sintetica(2, "CONCILIADO"));
    const ressalva = [{ findingId: randomUUID(), casoId: randomUUID(), revisao: 2 }];
    for (const [valores, erro] of [
      [{ situacao: "APROVADA", ressalvas: ressalva }, /situacao_check/], [{ ressalvas: ressalva }, /ressalvas_check/],
      [{ situacao: "FECHADA_COM_RESSALVAS" }, /ressalvas_check/], [{ ressalvas: {} }, /ressalvas_check/],
      [{ situacao: "FECHADA_COM_RESSALVAS", ressalvas: Array(201).fill(ressalva[0]) }, /ressalvas_check/],
      [{ motivo: " \n\t" }, /motivo_check/], [{ resultHash: "x" }, /hash_check/], [{ correlationId: "com espaço" }, /correlation_check/],
    ]) await assert.rejects(inserir(id, valores), erro, JSON.stringify(valores).slice(0, 80));
    await inserir(id);
    await assert.rejects(inserir(id), /FechamentoExecucao_runId_key/);
  });

  test("UPDATE, DELETE e TRUNCATE recusados na cobertura e no fechamento", async () => {
    const { raiz, id } = await pronta();
    assert.equal((await fechar(id, raiz, await estado(id, raiz))).statusCode, 201);
    const antes = await estado(id, raiz);
    for (const sql of [
      `UPDATE "FechamentoExecucao" SET "motivo" = 'outro'`, `DELETE FROM "FechamentoExecucao"`, `TRUNCATE "FechamentoExecucao"`,
      `UPDATE "ExecucaoCobertura" SET "comprovada" = false`, `DELETE FROM "ExecucaoCobertura"`, `TRUNCATE "ExecucaoCobertura" CASCADE`,
    ]) await assert.rejects(db(sql), (error) => error.code === "55000" && /append-only/.test(error.message), sql);
    assert.deepEqual(await estado(id, raiz), antes);
  });
});
