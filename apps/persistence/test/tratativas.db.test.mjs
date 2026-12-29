// SPEC 04D-1 (ADR 022) · tratativa de um resultado em PostgreSQL real (CBS_TEST_DATABASE_URL): revisão esperada com
// envios concorrentes, histórico imutável, valores do run intactos, escopo e identidade do documento entre execuções.
// Somente dados sintéticos.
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
const EVENTOS = "/internal/v1/tratativa-eventos";
const AUTOR = { autorId: randomUUID(), autorNome: "Usuária Sintética" };
let url;
let prisma;
let app;
let seq = 0;

before(async () => {
  assert.ok(ADMIN_URL, "Defina CBS_TEST_DATABASE_URL");
  url = await createDatabase(pg, "cbs_tratativa");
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
const novaRaiz = () => `95${String(++seq).padStart(6, "0")}`;

/** Grava o caso A–E na raiz e devolve o corpo, o run e os resultados na ordem A, B, C, D, E. */
async function criarRun(baseCnpj, overrides = {}) {
  const corpo = { ...structuredClone(VECTOR), baseCnpj, runKeySha256: sha(`tratativa-${++seq}`), ...overrides };
  const criado = await app.inject({ method: "POST", url: RUNS, headers: AUTH, payload: corpo });
  assert.equal(criado.statusCode, 201, criado.body);
  const run = criado.json();
  const pagina = await app.inject({
    method: "GET", headers: AUTH, url: `${RUNS}/${run.id}/findings?environment=demo&baseCnpj=${baseCnpj}&limit=500`,
  });
  return { run, itens: pagina.json().items };
}

/** O mesmo caso A–E como run de dados gravados (o itemId passa a ser ponteiro). */
function gravado() {
  const findings = structuredClone(VECTOR.findings);
  let linha = 0;
  for (const { composicao } of findings) {
    composicao.rfb.forEach((parte) => { parte.itemId = `rfb:${randomUUID()}`; });
    composicao.sap.forEach((parte) => { parte.itemId = `sap:${randomUUID()}:${++linha}`; });
  }
  return { evidenceKind: "DADOS_GRAVADOS", coverageOrigin: "DERIVADA", findings };
}

const ler = (id, baseCnpj) => app.inject({
  method: "GET", headers: AUTH,
  url: `/internal/v1/reconciliation-findings/${id}/tratativa?environment=demo&baseCnpj=${baseCnpj}`,
});
const registrar = (resultadoId, baseCnpj, overrides = {}, headers = {}) => app.inject({
  method: "POST", url: EVENTOS, headers: { ...AUTH, ...headers },
  payload: {
    environment: "demo", baseCnpj, casoId: randomUUID(), resultadoId, revisaoEsperada: 0, situacao: "EM_ANALISE",
    motivo: "Conferir a nota sintética", evidencia: null, ...AUTOR, ...overrides,
  },
});
const eventosNoBanco = (baseCnpj) => db(`SELECT e.* FROM "TratativaEvento" e JOIN "TratativaCaso" c ON c."id" = e."casoId"
  WHERE c."baseCnpj" = $1 ORDER BY e."revisao"`, [baseCnpj]);

describe("registro e leitura", () => {
  test("A1 sem registro: identidade do documento, sem caso e sem evento; nada é gravado pela leitura", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    const vazio = await ler(itens[1].id, raiz);
    assert.equal(vazio.statusCode, 200, vazio.body);
    assert.deepEqual(vazio.json(), {
      identidade: {
        environment: "demo", baseCnpj: raiz, evidenceKind: "SINTETICA_SOFTWARE", pa: itens[1].pa, natureza: "DEBITO",
        modelo: itens[1].modelo, origem: itens[1].origem, chave: itens[1].chave, metrica: "DEBITO_APURADO",
      },
      casoId: null, eventos: [],
    });
    assert.equal((await db(`SELECT count(*)::int AS n FROM "TratativaCaso" WHERE "baseCnpj" = $1`, [raiz]))[0].n, 0);
  });

  test("A1 dois registros: histórico em ordem, com situação, motivo, evidência, autor, hora e valores do resultado", async () => {
    const raiz = novaRaiz();
    const { run, itens } = await criarRun(raiz);
    const casoId = randomUUID();
    const primeiro = await registrar(itens[1].id, raiz, { casoId }, { "x-correlation-id": "corr-tratativa-1" });
    assert.equal(primeiro.statusCode, 201, primeiro.body);
    const segundo = await registrar(itens[1].id, raiz, {
      casoId, revisaoEsperada: 1, situacao: "AGUARDANDO", motivo: "Pedido enviado\nao setor \u{1f9fe}", evidencia: "Chamado 123",
    });
    assert.equal(segundo.statusCode, 201, segundo.body);
    const lido = (await ler(itens[1].id, raiz)).json();
    assert.deepEqual(segundo.json(), lido, "o POST devolve o mesmo corpo da leitura");
    assert.equal(lido.casoId, casoId);
    const valores = { resultadoId: itens[1].id, runId: run.id, rfb: "80.00", sap: "80.10", delta: "0.10" };
    assert.deepEqual(lido.eventos.map(({ ocorridoEm: _hora, ...resto }) => resto), [
      { revisao: 1, situacao: "EM_ANALISE", motivo: "Conferir a nota sintética", evidencia: null, autorNome: AUTOR.autorNome, ...valores },
      { revisao: 2, situacao: "AGUARDANDO", motivo: "Pedido enviado\nao setor \u{1f9fe}", evidencia: "Chamado 123", autorNome: AUTOR.autorNome, ...valores },
    ]);
    const horas = lido.eventos.map((evento) => evento.ocorridoEm);
    for (const hora of horas) assert.match(hora, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    assert.ok(horas[0] < horas[1], "ordem cronológica");
    const [evento] = await eventosNoBanco(raiz);
    assert.deepEqual([evento.tipo, evento.autorId, evento.correlationId], ["ANALISE", AUTOR.autorId, "corr-tratativa-1"]);
  });

  test("A1 o limite conta caracteres: 500 emojis cabem no motivo e na evidência", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    const texto = "\u{1f9fe}".repeat(500);
    const response = await registrar(itens[0].id, raiz, { motivo: texto, evidencia: texto });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().eventos[0].motivo, texto);
  });
});

describe("A2 revisão esperada", () => {
  for (const paralelos of [2, 10]) {
    test(`${paralelos} envios simultâneos com a mesma revisão: um grava, os outros recebem 409`, async () => {
      const raiz = novaRaiz();
      const { itens } = await criarRun(raiz);
      const casoId = randomUUID();
      const abertura = await registrar(itens[1].id, raiz, { casoId, motivo: "abertura" });
      assert.equal(abertura.statusCode, 201, abertura.body);
      const respostas = await Promise.all(Array.from({ length: paralelos }, (_, n) =>
        registrar(itens[1].id, raiz, { casoId, revisaoEsperada: 1, motivo: `envio-${n}` })));
      assert.deepEqual(respostas.map((r) => r.statusCode).sort(), [201, ...Array(paralelos - 1).fill(409)],
        respostas.map((r) => r.body).join("\n"));
      for (const recusada of respostas.filter((r) => r.statusCode === 409)) {
        assert.equal(recusada.json().code, "REVISAO_CONFLITANTE");
        assert.ok(!recusada.body.includes("envio-"), "a recusa não ecoa o motivo");
      }
      const gravados = await eventosNoBanco(raiz);
      const vencedor = respostas.findIndex((r) => r.statusCode === 201);
      assert.deepEqual(gravados.map((e) => [e.revisao, e.motivo]), [[1, "abertura"], [2, `envio-${vencedor}`]]);
    });
  }

  test("primeiro registro simultâneo: um caso, um evento, um 409", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    const casoId = randomUUID();
    const respostas = await Promise.all([0, 1].map(() => registrar(itens[1].id, raiz, { casoId })));
    assert.deepEqual(respostas.map((r) => r.statusCode).sort(), [201, 409], respostas.map((r) => r.body).join("\n"));
    assert.equal((await eventosNoBanco(raiz)).length, 1);
    assert.equal((await db(`SELECT count(*)::int AS n FROM "TratativaCaso" WHERE "baseCnpj" = $1`, [raiz]))[0].n, 1);
  });

  test("revisão atrasada ou adiantada = 409 sem gravar nem criar caso", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    const adiantada = await registrar(itens[1].id, raiz, { revisaoEsperada: 1 });
    assert.equal(adiantada.statusCode, 409, adiantada.body);
    assert.equal((await db(`SELECT count(*)::int AS n FROM "TratativaCaso" WHERE "baseCnpj" = $1`, [raiz]))[0].n, 0);
    const casoId = randomUUID();
    assert.equal((await registrar(itens[1].id, raiz, { casoId })).statusCode, 201);
    const atrasada = await registrar(itens[1].id, raiz, { casoId, motivo: "atrasado" });
    assert.deepEqual([atrasada.statusCode, atrasada.json().code], [409, "REVISAO_CONFLITANTE"]);
    assert.equal((await eventosNoBanco(raiz)).length, 1);
  });

  test("o 201º registro é recusado com LIMITE_EVENTOS; os 200 anteriores ficam", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    const casoId = randomUUID();
    assert.equal((await registrar(itens[1].id, raiz, { casoId })).statusCode, 201);
    await withClient(pg, url, async (client) => {
      for (let revisao = 2; revisao <= 200; revisao += 1) {
        await client.query(`INSERT INTO "TratativaEvento" ("id", "casoId", "revisao", "findingId", "tipo", "situacao", "motivo",
            "autorId", "autorNome", "correlationId")
          VALUES (gen_random_uuid(), $1, $2, $3, 'ANALISE', 'EM_ANALISE', 'carga', $4, 'Usuária Sintética', 'carga')`,
        [casoId, revisao, itens[1].id, AUTOR.autorId]);
      }
    });
    const recusada = await registrar(itens[1].id, raiz, { casoId, revisaoEsperada: 200 });
    assert.deepEqual([recusada.statusCode, recusada.json().code], [422, "LIMITE_EVENTOS"], recusada.body);
    assert.equal((await ler(itens[1].id, raiz)).json().eventos.length, 200);
  });
});

describe("A3 o cálculo não muda", () => {
  test("run e resultados idênticos antes e depois; o grupo B segue DIVERGENTE com +0.10", async () => {
    const raiz = novaRaiz();
    const { run, itens } = await criarRun(raiz);
    const foto = async () => ({
      run: await db(`SELECT * FROM "ReconciliationRun" WHERE "id" = $1`, [run.id]),
      itens: await db(`SELECT * FROM "ReconciliationFinding" WHERE "runId" = $1 ORDER BY "ordinal"`, [run.id]),
    });
    const antes = await foto();
    assert.equal((await registrar(itens[1].id, raiz)).statusCode, 201);
    const depois = await foto();
    assert.deepEqual(depois, antes);
    assert.equal(depois.run[0].resultHash, VECTOR.resultHash);
    assert.deepEqual([depois.itens[1].status, depois.itens[1].delta], ["DIVERGENTE", "0.10"]);
  });
});

describe("A4 histórico imutável", () => {
  test("UPDATE, DELETE e TRUNCATE recusados nas duas tabelas; o resultado citado também não sai", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    assert.equal((await registrar(itens[1].id, raiz)).statusCode, 201);
    const antes = await eventosNoBanco(raiz);
    for (const sql of [
      `UPDATE "TratativaEvento" SET "motivo" = 'outro'`, `DELETE FROM "TratativaEvento"`, `TRUNCATE "TratativaEvento"`,
      `UPDATE "TratativaCaso" SET "chave" = 'outra'`, `DELETE FROM "TratativaCaso"`, `TRUNCATE "TratativaCaso" CASCADE`,
    ]) await assert.rejects(db(sql), (error) => error.code === "55000" && /append-only/.test(error.message), sql);
    await assert.rejects(db(`DELETE FROM "ReconciliationFinding" WHERE "id" = $1`, [itens[1].id]));
    // Com a FK, o PostgreSQL recusa o TRUNCATE simples do resultado (0A000) antes do gatilho; em cascata, o gatilho recusa.
    await assert.rejects(db(`TRUNCATE "ReconciliationFinding"`), (error) => error.code === "0A000");
    await assert.rejects(db(`TRUNCATE "ReconciliationFinding" CASCADE`), (error) => error.code === "55000");
    const [fk] = await db(`SELECT "confdeltype" FROM pg_constraint WHERE "conname" = 'TratativaEvento_findingId_fkey'`);
    assert.equal(fk.confdeltype, "r", "FK ao resultado é RESTRICT");
    assert.deepEqual(await eventosNoBanco(raiz), antes);
  });

  test("o banco recusa revisão fora de max + 1, situação e tipo desconhecidos e motivo em branco", async () => {
    const raiz = novaRaiz();
    const { itens } = await criarRun(raiz);
    const casoId = randomUUID();
    assert.equal((await registrar(itens[1].id, raiz, { casoId })).statusCode, 201);
    const inserir = (valores) => {
      const linha = { revisao: 2, tipo: "ANALISE", situacao: "EM_ANALISE", motivo: "ok", evidencia: null, ...valores };
      return db(`INSERT INTO "TratativaEvento" ("id", "casoId", "revisao", "findingId", "tipo", "situacao", "motivo", "evidencia",
          "autorId", "autorNome", "correlationId")
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'Usuária Sintética', 'direto')`,
      [casoId, linha.revisao, itens[1].id, linha.tipo, linha.situacao, linha.motivo, linha.evidencia, AUTOR.autorId]);
    };
    for (const revisao of [0, 1, 3]) {
      await assert.rejects(inserir({ revisao }), (error) => error.code === "55000" && /revisão/.test(error.message), String(revisao));
    }
    await assert.rejects(inserir({ situacao: "RESOLVIDA" }), /TratativaEvento_situacao_check/);
    await assert.rejects(inserir({ tipo: "DECISAO" }), /TratativaEvento_tipo_check/);
    await assert.rejects(inserir({ motivo: " \n\t " }), /TratativaEvento_textos_check/);
    await assert.rejects(inserir({ evidencia: " " }), /TratativaEvento_textos_check/);
    await inserir({});
    assert.equal((await eventosNoBanco(raiz)).length, 2);
  });
});

describe("A5 escopo", () => {
  test("resultado inexistente e de outra raiz recebem o mesmo 404, na leitura e no registro", async () => {
    const [raiz, outra] = [novaRaiz(), novaRaiz()];
    const { itens } = await criarRun(raiz);
    for (const id of [itens[1].id, randomUUID()]) {
      for (const response of [await ler(id, outra), await registrar(id, outra)]) {
        assert.deepEqual([response.statusCode, response.json().code], [404, "NOT_FOUND"], response.body);
      }
    }
    assert.deepEqual([(await eventosNoBanco(raiz)).length, (await eventosNoBanco(outra)).length], [0, 0]);
  });
});

describe("A6 a tratativa acompanha o documento", () => {
  test("outro run do mesmo documento mostra o histórico e continua a numeração; cada evento cita o próprio resultado", async () => {
    const raiz = novaRaiz();
    const um = await criarRun(raiz);
    const dois = await criarRun(raiz, { corte: "2027-03-10T12:00:00Z" });
    const casoId = randomUUID();
    assert.equal((await registrar(um.itens[1].id, raiz, { casoId })).statusCode, 201);
    assert.deepEqual((await ler(dois.itens[1].id, raiz)).json(), (await ler(um.itens[1].id, raiz)).json());
    const seguinte = await registrar(dois.itens[1].id, raiz, { casoId, revisaoEsperada: 1 });
    assert.equal(seguinte.statusCode, 201, seguinte.body);
    assert.deepEqual(seguinte.json().eventos.map((e) => [e.revisao, e.runId]), [[1, um.run.id], [2, dois.run.id]]);
    assert.deepEqual((await ler(um.itens[0].id, raiz)).json().eventos, [], "outro documento do run não herda");
  });

  test("sintético e gravado são casos diferentes, mesmo com a mesma chave", async () => {
    const raiz = novaRaiz();
    const sintetico = await criarRun(raiz);
    const real = await criarRun(raiz, gravado());
    assert.equal(sintetico.itens[1].chave, real.itens[1].chave);
    assert.equal((await registrar(sintetico.itens[1].id, raiz)).statusCode, 201);
    const lido = (await ler(real.itens[1].id, raiz)).json();
    assert.deepEqual([lido.casoId, lido.eventos, lido.identidade.evidenceKind], [null, [], "DADOS_GRAVADOS"]);
  });
});
