// SPEC 04A-2a · contrato das rotas internas do run de conciliação, sem banco (Prisma intocável), e a coerência
// mecânica do run (coherentRun). O corpo-base é o vetor A–E gerado pela FastAPI (fixtures/reconciliation-run-ae.json;
// test_conciliacao_rotas.py confere que ele é o comando atual). Somente dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, test } from "node:test";
import { coherentRun, runBody } from "../dist/reconciliation.js";
import { AUTH, FIXTURES_DIR, queuedPrisma, server, untouchablePrisma } from "./helpers.mjs";

const VECTOR = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "reconciliation-run-ae.json"), "utf8"));
const RUN = "00000000-0000-4000-8000-0000000000f1";
const base = "/internal/v1/reconciliation-runs";
const scope = "environment=demo&baseCnpj=00123456";

let current;

afterEach(() => {
  const touched = current?.state.touched ?? [];
  current = undefined;
  assert.deepEqual(touched, [], "Prisma foi acessado em teste de validação");
});

async function inject(options) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  try {
    return await app.inject({ headers: AUTH, ...options });
  } finally {
    await app.close();
  }
}

const body = () => structuredClone(VECTOR);
const post = (payload) => inject({ method: "POST", url: base, payload });

function assertInvalid(response) {
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().code, "INVALID");
  assert.match(response.json().correlationId, /^[A-Za-z0-9._:-]{1,64}$/);
}

describe("vetor A–E", () => {
  test("é coerente e tem 5 resultados ordinais 1..5", () => {
    assert.equal(coherentRun(body()), true);
    assert.deepEqual(VECTOR.findings.map((item) => item.ordinal), [1, 2, 3, 4, 5]);
    assert.equal(VECTOR.contagens.grupos, 5);
    assert.equal(VECTOR.ponte.ponteCalculada, "-14.90");
  });
});

describe("coerência mecânica (sem recalcular status nem hash)", () => {
  const cases = {
    "findingCount maior que os resultados": (b) => { b.findingCount = 6; b.contagens.grupos = 6; },
    "findingCount menor que os resultados": (b) => { b.findingCount = 4; },
    "contagens.grupos divergente": (b) => { b.contagens.grupos = 4; },
    "porStatus não soma n": (b) => { b.contagens.porStatus.CONCILIADO += 1; },
    "ordinais com lacuna": (b) => { b.findings[2].ordinal = 4; b.findings[3].ordinal = 5; b.findings[4].ordinal = 6; },
    "ordinais fora de ordem": (b) => { b.findings[0].ordinal = 2; b.findings[1].ordinal = 1; },
    "ordinal repetido": (b) => { b.findings[1].ordinal = 1; },
    "resultado em outro PA": (b) => { b.findings[0].pa = "2027-02"; },
    "delta sem um dos lados": (b) => { b.findings[3].delta = "-50.00"; },
    "mais grupos que itens": (b) => { b.itemCounts = { rfb: 2, sap: 2 }; },
    "agregação desconhecida": (b) => { b.agregacao = { DEBITO_APURADO: "SOMA_TUDO" }; },
    "agregação com métrica inválida": (b) => { b.agregacao = { "debito apurado": "N1_ITENS_DISTINTOS" }; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    test(`${name} = false`, () => {
      const b = body();
      mutate(b);
      assert.equal(coherentRun(b), false);
    });
  }
  test("status e valores trocados continuam coerentes: o TS não reclassifica", () => {
    const b = body();
    b.findings[1].status = "CONCILIADO";
    b.resultHash = "f".repeat(64);
    assert.equal(coherentRun(b), true);
  });
});

describe("POST /internal/v1/reconciliation-runs recusa sem tocar o banco", () => {
  const cases = {
    "campo extra no topo": (b) => { b.extra = 1; },
    "campo extra no resultado": (b) => { b.findings[0].sinal = "+"; },
    "campo extra na composição": (b) => { b.findings[0].composicao.sap[0].linha = 1; },
    "campo extra na ponte": (b) => { b.ponte.extra = "0.00"; },
    "ambiente homologacao": (b) => { b.environment = "homologacao"; },
    "evidência não sintética": (b) => { b.evidenceKind = "REAL"; },
    "cobertura real": (b) => { b.coverageOrigin = "REAL"; },
    "hash maiúsculo": (b) => { b.resultHash = b.resultHash.toUpperCase(); },
    "hash com 63 caracteres": (b) => { b.runKeySha256 = b.runKeySha256.slice(1); },
    "hash ausente": (b) => { delete b.inputSha256; },
    "status fora do enum": (b) => { b.findings[0].status = "OK"; },
    "valor numérico": (b) => { b.findings[0].sap = 100; },
    "valor com três casas": (b) => { b.findings[0].sap = "100.000"; },
    "valor com vírgula": (b) => { b.findings[0].sap = "100,00"; },
    "chave numérica": (b) => { b.findings[0].chave = 35270100123456000100550010000000011000000010; },
    "chave curta": (b) => { b.findings[0].chave = "123"; },
    "chave vazia": (b) => { b.findings[0].chave = ""; },
    "CNPJ numérico": (b) => { b.baseCnpj = 123456; },
    "corte sem fuso": (b) => { b.corte = "2027-02-10T12:00:00"; },
    "tolerância negativa": (b) => { b.tolerancia = "-0.10"; },
    "findingCount incoerente": (b) => { b.findingCount = 4; },
    "contagens.grupos incoerente": (b) => { b.contagens.grupos = 6; },
    "ordinais com lacuna": (b) => { b.findings[4].ordinal = 7; },
    "porStatus sem um status": (b) => { delete b.contagens.porStatus.SO_SAP; },
    "lado observado inválido": (b) => { b.findings[0].ladoObservado = "AMBOS"; },
    "itemId inválido": (b) => { b.findings[0].composicao.sap[0].itemId = "a b"; },
    "fecha como texto": (b) => { b.ponte.fecha = "true"; },
    "mais de 10000 resultados": (b) => {
      b.findings = Array.from({ length: 10001 }, (_, index) => ({ ...b.findings[0], ordinal: index + 1 }));
      b.findingCount = 10001;
    },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    test(name, async () => {
      const b = body();
      mutate(b);
      assertInvalid(await post(b));
    });
  }

  test("corpo acima de 16 MiB = 413 TOO_LARGE", async () => {
    const b = body();
    b.padding = "x".repeat(16 * 1024 * 1024);
    const response = await post(b);
    assert.equal(response.statusCode, 413);
    assert.equal(response.json().code, "TOO_LARGE");
  });

  test("sem token = 401", async () => {
    const response = await inject({ method: "POST", url: base, payload: body(), headers: {} });
    assert.equal(response.statusCode, 401);
  });
});

describe("GET valida escopo e paginação sem tocar o banco", () => {
  const urls = {
    "id inválido": `${base}/nao-e-uuid?${scope}`,
    "sem escopo": `${base}/${RUN}`,
    "ambiente fora de demo": `${base}/${RUN}?environment=producao&baseCnpj=00123456`,
    "CNPJ minúsculo": `${base}/${RUN}?environment=demo&baseCnpj=abc12345`,
    "query extra": `${base}/${RUN}?${scope}&x=1`,
    "afterOrdinal negativo": `${base}/${RUN}/findings?${scope}&afterOrdinal=-1`,
    "afterOrdinal acima do máximo": `${base}/${RUN}/findings?${scope}&afterOrdinal=10001`,
    "limit zero": `${base}/${RUN}/findings?${scope}&limit=0`,
    "limit acima de 500": `${base}/${RUN}/findings?${scope}&limit=501`,
    "offset não existe": `${base}/${RUN}/findings?${scope}&offset=10`,
    "status fora do enum": `${base}/${RUN}/findings?${scope}&status=OUTRO`,
    "status vazio": `${base}/${RUN}/findings?${scope}&status=`,
    "status em lista": `${base}/${RUN}/findings?${scope}&status=SO_SAP&status=DIVERGENTE`,
  };
  for (const [name, url] of Object.entries(urls)) {
    test(name, async () => assertInvalid(await inject({ method: "GET", url })));
  }
});

// SPEC 05B-2 · filtro por situação, com quantidade e somas em um agregado.
describe("GET findings filtra por status", () => {
  const ask = async (query, ...responses) => {
    const { prisma, issued } = queuedPrisma([{ id: RUN }], ...responses);
    const app = server(prisma);
    try {
      return { response: await app.inject({ method: "GET", url: `${base}/${RUN}/findings?${scope}${query}`, headers: AUTH }), issued };
    } finally {
      await app.close();
    }
  };
  const item = { ...VECTOR.findings[2], id: RUN };

  test("com status: a página e o agregado usam o mesmo filtro, e a soma ausente é null", async () => {
    const somas = { grupos: 1, rfb: null, sap: "35.00", efeitoPonte: "35.00" };
    const { response, issued } = await ask("&status=SO_SAP&afterOrdinal=2&limit=1", [item], [somas]);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { items: [item], nextAfterOrdinal: null, resumo: { status: "SO_SAP", ...somas } });
    assert.deepEqual(issued.slice(1).map(({ values }) => values), [[RUN, 2, "SO_SAP", 2], [RUN, "SO_SAP"]]);
    assert.doesNotMatch(issued[1].sql, /OFFSET/);
  });

  test("sem status: uma consulta de página e nenhum campo novo", async () => {
    const { response, issued } = await ask("&limit=1", [item, VECTOR.findings[3]]);
    assert.deepEqual(response.json(), { items: [item], nextAfterOrdinal: item.ordinal });
    assert.equal(issued.length, 2);
  });
});

// SPEC 04A-2b · detalhe de um resultado pelo id público (UUID), sempre no escopo do run.
describe("GET /internal/v1/reconciliation-findings/:id valida sem tocar o banco", () => {
  const detail = "/internal/v1/reconciliation-findings";
  const urls = {
    "id inválido": `${detail}/nao-e-uuid?${scope}`,
    "sem escopo": `${detail}/${RUN}`,
    "sem baseCnpj": `${detail}/${RUN}?environment=demo`,
    "ambiente fora de demo": `${detail}/${RUN}?environment=producao&baseCnpj=00123456`,
    "CNPJ minúsculo": `${detail}/${RUN}?environment=demo&baseCnpj=abc12345`,
    "query extra": `${detail}/${RUN}?${scope}&x=1`,
    "paginação não se aplica": `${detail}/${RUN}?${scope}&limit=1`,
  };
  for (const [name, url] of Object.entries(urls)) {
    test(name, async () => assertInvalid(await inject({ method: "GET", url })));
  }

  test("sem token = 401", async () => {
    const response = await inject({ method: "GET", url: `${detail}/${RUN}?${scope}`, headers: {} });
    assert.equal(response.statusCode, 401);
  });

  test("só leitura: POST, PUT e DELETE não existem", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await inject({ method, url: `${detail}/${RUN}?${scope}`, payload: {} });
      assert.ok([404, 405].includes(response.statusCode), `${method} ${response.statusCode}`);
    }
  });
});

// SPEC 04A-2b.1 · run montado dos dados gravados: par de evidência coerente, itemId que é ponteiro e detalhe com a origem.
const LOT = "00000000-0000-4000-8000-0000000000a1";
const FACT = "00000000-0000-4000-8000-0000000000b1";
const BATCH = "00000000-0000-4000-8000-0000000000c1";

/** Vetor A–E com itemId de dados gravados em toda a composição. */
function gravado() {
  const b = { ...body(), evidenceKind: "DADOS_GRAVADOS", coverageOrigin: "DERIVADA" };
  let n = 0;
  for (const { composicao } of b.findings) {
    for (const parte of composicao.rfb) parte.itemId = `rfb:00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`;
    for (const parte of composicao.sap) parte.itemId = `sap:${LOT}:${(n += 1)}`;
  }
  return b;
}

describe("run de dados gravados: coerência", () => {
  test("par DADOS_GRAVADOS/DERIVADA com ponteiros é coerente", () => assert.equal(coherentRun(gravado()), true));

  const sap = (b, itemId) => { b.findings.find((item) => item.composicao.sap.length).composicao.sap[0].itemId = itemId; };
  const rfb = (b, itemId) => { b.findings.find((item) => item.composicao.rfb.length).composicao.rfb[0].itemId = itemId; };
  const cases = {
    "gravado com cobertura injetada": (b) => { b.coverageOrigin = "INJETADA"; },
    "sintético com cobertura derivada": (b) => { b.evidenceKind = "SINTETICA_SOFTWARE"; },
    "itemId SAP livre": (b) => sap(b, "sap-1"),
    "itemId SAP sem ordinal": (b) => sap(b, `sap:${LOT}`),
    "itemId SAP com ordinal zero": (b) => sap(b, `sap:${LOT}:0`),
    "itemId SAP com ordinal acima de int4": (b) => sap(b, `sap:${LOT}:2147483648`),
    "itemId SAP com uuid inválido": (b) => sap(b, "sap:abc:1"),
    "itemId SAP do lado da Receita": (b) => rfb(b, `sap:${LOT}:1`),
    "itemId RFB livre": (b) => rfb(b, "rfb-1"),
    "itemId RFB com sufixo": (b) => rfb(b, `rfb:${FACT}:1`),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    test(`${name} = 400 sem tocar o banco`, async () => {
      const b = gravado();
      mutate(b);
      assert.equal(coherentRun(b), false);
      assertInvalid(await post(b));
    });
  }
});

// SPEC 04A-2b.5 · chave da Receita fora de 44 dígitos: só em dados gravados e só NAO_COMPARAVEL.
describe("chave fora de 44 dígitos: coerência", () => {
  const FORA = { curta: "SINTETICA-NFE-0001", 43: "1".repeat(43), 45: "1".repeat(45), 100: "1".repeat(100),
    "44 e quebra de linha": `${"1".repeat(44)}\n`, "44 dígitos não ASCII": "\u0661".repeat(44) };
  const com = (chave, status, run = gravado()) => {
    Object.assign(run.findings[0], { chave, status });
    return run;
  };

  for (const [name, chave] of Object.entries(FORA)) {
    test(`${name}: NAO_COMPARAVEL em dados gravados é coerente; outra situação ou run sintético = 400`, async () => {
      assert.equal(coherentRun(com(chave, "NAO_COMPARAVEL")), true);
      for (const recusado of [com(chave, "CONCILIADO"), com(chave, "COBERTURA_PENDENTE"),
        com(chave, "NAO_COMPARAVEL", body())]) {
        assert.equal(coherentRun(recusado), false);
        assertInvalid(await post(recusado));
      }
    });
  }

  test("o tamanho é contado em caracteres, como no banco: 101 emojis = 400", async () => {
    // 100 emojis (200 unidades UTF-16) são aceitos: prova em reconciliation.db.test.mjs.
    assertInvalid(await post(com("\u{1f9fe}".repeat(101), "NAO_COMPARAVEL")));
    assertInvalid(await post(com("", "NAO_COMPARAVEL")));
  });
});

describe("detalhe com ponteiro resolvido na leitura", () => {
  const url = `/internal/v1/reconciliation-findings/${RUN}?${scope}`;
  const row = (overrides = {}) => ({
    ...body().findings[0], id: RUN, composicao: {
      rfb: [{ itemId: `rfb:${FACT}`, valor: "100.00" }],
      sap: [{ itemId: `sap:${LOT}:7`, valor: "60.00" }, { itemId: `sap:${LOT}:9`, valor: "40.00" }],
    },
    runId: RUN, resultHash: VECTOR.resultHash, evidenceKind: "DADOS_GRAVADOS", coverageOrigin: "DERIVADA", rfbItems: 1,
    sapItems: 2, runCreatedAt: "2026-12-27T12:00:00.000000Z", ...overrides,
  });
  const ask = async (...responses) => {
    const { prisma, issued } = queuedPrisma(...responses);
    const app = server(prisma);
    try {
      return { response: await app.inject({ method: "GET", url, headers: AUTH }), issued };
    } finally {
      await app.close();
    }
  };

  test("run gravado: lote, aba, linha e sourcePointer, buscados no ambiente e na raiz pedidos", async () => {
    const rfb = [{ itemId: `rfb:${FACT}`, batchId: BATCH, ordinal: 3, sourcePointer: "/apuracao/0/debitos/2/cbs/apurado" }];
    const sap = [{ itemId: `sap:${LOT}:7`, importId: LOT, ordinal: 7, sheet: "NFe", line: 8 }];
    const { response, issued } = await ask([row()], rfb, sap);
    assert.equal(response.statusCode, 200, response.body);
    // O item 9 não foi achado no escopo: não volta ponteiro nenhum para ele.
    assert.deepEqual(response.json().ponteiros, { rfb, sap });
    assert.deepEqual(response.json().composicao, row().composicao, "a composição gravada não muda");
    assert.equal(issued.length, 3);
    for (const { values } of issued.slice(1)) {
      assert.ok(values.includes("demo") && values.includes("00123456"), "consulta do ponteiro sem escopo");
    }
    assert.match(issued[1].sql, /"RfbFactVersion"/);
    assert.match(issued[2].sql, /"SapFact"[\s\S]*"SapImport"/);
  });

  test("lado vazio não consulta o banco", async () => {
    const { response, issued } = await ask([row({ composicao: { rfb: [], sap: [] } })]);
    assert.deepEqual(response.json().ponteiros, { rfb: [], sap: [] });
    assert.equal(issued.length, 1);
  });

  test("run sintético: uma consulta e nenhum campo novo, mesmo com itemId em forma de ponteiro", async () => {
    const { response, issued } = await ask([row({ evidenceKind: "SINTETICA_SOFTWARE", coverageOrigin: "INJETADA" })]);
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(!Object.hasOwn(response.json(), "ponteiros"));
    assert.equal(issued.length, 1);
  });

  test("fora do escopo = 404 sem procurar ponteiro", async () => {
    const { response, issued } = await ask([]);
    assert.equal(response.statusCode, 404);
    assert.equal(issued.length, 1);
  });
});

// SPEC 04A-2b.4 · lista dos runs de um escopo (ambiente, raiz e PA), do mais recente para o mais antigo.
describe("GET /internal/v1/reconciliation-runs lista valida sem tocar o banco", () => {
  const list = `${scope}&pa=2027-01`;
  const urls = {
    "sem escopo": base,
    "sem PA": `${base}?${scope}`,
    "sem raiz": `${base}?environment=demo&pa=2027-01`,
    "sem ambiente": `${base}?baseCnpj=00123456&pa=2027-01`,
    "ambiente fora de demo": `${base}?environment=homologacao&baseCnpj=00123456&pa=2027-01`,
    "CNPJ minúsculo": `${base}?environment=demo&baseCnpj=abc12345&pa=2027-01`,
    "PA no formato da tela": `${base}?${scope}&pa=01/2027`,
    "PA com mês 13": `${base}?${scope}&pa=2027-13`,
    "limit zero": `${base}?${list}&limit=0`,
    "limit acima de 50": `${base}?${list}&limit=51`,
    "after que não é uuid": `${base}?${list}&after=1`,
    "query extra": `${base}?${list}&x=1`,
    "offset não existe": `${base}?${list}&offset=10`,
  };
  for (const [name, url] of Object.entries(urls)) {
    test(name, async () => assertInvalid(await inject({ method: "GET", url })));
  }

  test("sem token = 401", async () => {
    assert.equal((await inject({ method: "GET", url: `${base}?${list}`, headers: {} })).statusCode, 401);
  });
});

describe("lista monta keyset com o cursor relido no escopo", () => {
  const SCOPE = ["demo", "00123456", "2027-01"];
  const row = (n) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, evidenceKind: "DADOS_GRAVADOS",
    corte: "2026-12-27T12:00:00.000000Z", createdAt: "2026-12-27T12:00:01.000000Z", findingCount: 5,
    contagens: VECTOR.contagens,
  });
  const ask = async (query, ...responses) => {
    const { prisma, issued } = queuedPrisma(...responses);
    const app = server(prisma);
    try {
      const response = await app.inject({ method: "GET", url: `${base}?${scope}&pa=2027-01${query}`, headers: AUTH });
      return { response, issued };
    } finally {
      await app.close();
    }
  };

  test("primeira página: uma consulta, limite padrão 10 e sem próxima página", async () => {
    const { response, issued } = await ask("", [row(2), row(1)]);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { items: [row(2), row(1)], nextAfterId: null });
    assert.equal(issued.length, 1);
    assert.deepEqual(issued[0].values, [...SCOPE, 11]);
    // Sem o prefixo, o PostgreSQL ordenaria pelo alias de saída (o texto do to_char).
    assert.match(issued[0].sql, /ORDER BY r\."createdAt" DESC, r\."id" DESC LIMIT/);
    assert.doesNotMatch(issued[0].sql, /Sha256|resultHash|"tolerancia"|"ponte"|"agregacao"|OFFSET/);
  });

  test("há mais: devolve só o limite e o id do último item", async () => {
    const { response, issued } = await ask("&limit=2", [row(3), row(2), row(1)]);
    assert.deepEqual(response.json(), { items: [row(3), row(2)], nextAfterId: row(2).id });
    assert.equal(issued[0].values.at(-1), 3);
  });

  test("página seguinte: relê o cursor no mesmo ambiente, raiz e PA antes da página", async () => {
    const { response, issued } = await ask(`&after=${row(2).id}`, [{ id: row(2).id }], [row(1)]);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { items: [row(1)], nextAfterId: null });
    assert.equal(issued.length, 2);
    assert.deepEqual(issued[0].values, [row(2).id, ...SCOPE]);
    assert.deepEqual(issued[1].values, [...SCOPE, row(2).id, 11]);
    assert.match(issued[1].sql, /\(r\."createdAt", r\."id"\) < \(\s*SELECT/);
  });

  test("cursor que não está no escopo = 404 CURSOR_NOT_FOUND, sem ler a página", async () => {
    const { response, issued } = await ask(`&after=${RUN}`, []);
    assert.equal(response.statusCode, 404, response.body);
    assert.equal(response.json().code, "CURSOR_NOT_FOUND");
    assert.equal(issued.length, 1);
  });
});

test("schema exige todos os campos do run e de cada resultado", () => {
  assert.equal(runBody.additionalProperties, false);
  assert.ok(runBody.required.includes("resultHash") && runBody.required.includes("findingCount"));
  assert.equal(runBody.properties.findings.items.additionalProperties, false);
});

// SPEC 04A-2b.1 · prontidão: sem o CHECK de par (migration 202612270001) o serviço fica indisponível. O banco real está
// em migration.db.test.mjs; aqui o Prisma falso só responde às contagens de CHECK, na ordem da rota.
describe("prontidão exige a migration dos dados gravados", () => {
  const ready = async (...counts) => {
    const queue = [...counts];
    const prisma = new Proxy({}, {
      get: (_target, property) => (property === "$queryRaw"
        ? async () => [{ n: queue.shift() }] : { findFirst: async () => null }),
    });
    const app = server(prisma);
    try {
      const response = await app.inject({ method: "GET", url: "/internal/v1/readiness", headers: AUTH });
      return [response.statusCode, response.json(), queue.length];
    } finally {
      await app.close();
    }
  };

  test("todos os CHECKs presentes = 200", async () => {
    assert.deepEqual(await ready(2, 1, 1, 1), [200, { status: "ready" }, 0]);
  });

  test("CHECK de par ausente = 503, sem dizer o motivo", async () => {
    assert.deepEqual(await ready(2, 1, 0), [503, { status: "unavailable" }, 0]);
  });

  test("CHECK do formato da chave ausente = 503 (migration 202612280001)", async () => {
    assert.deepEqual(await ready(2, 1, 1, 0), [503, { status: "unavailable" }, 0]);
  });
});
