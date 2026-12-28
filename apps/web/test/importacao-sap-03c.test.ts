// SPEC 03C · F1, F3 e F4: rota, arquivo modelo, envio, prévia, erros e confirmação da importação SAP. Dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { ApiError, type Company } from "../src/lib/api.ts";
import {
  acaoDoErro, baixarModeloSap, CAMPOS_MODELO, COLUNAS_MODELO, confirmarImportacao, criarChaves, empresasDoEnvio, enviarArquivoSap, importacaoUrl, lerErros,
  lerImportacaoUrl, lerLotes, lerPrevia, localDoErro, MODELO_SAP_PATH, motivoSemEnvio, pedidoDeConfirmacao, problemaDoArquivo, situacaoDosPeriodos, totaisDaPrevia,
} from "../src/lib/importacao-sap.ts";
import { PENDING } from "../src/lib/capabilities.ts";
import { navItems, resolveRoute } from "../src/lib/routes.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("/importacoes é página para os dois perfis, com item na navegação e sem a barra da demonstração", () => {
  for (const role of ["ADMIN", "OPERADOR"] as const) {
    assert.deepEqual(resolveRoute("/importacoes", role), { kind: "page", id: "importacoes", title: "Importação SAP", fiscal: false });
    assert.deepEqual(navItems(role).find((item) => item.to === "/importacoes"), { to: "/importacoes", label: "Importação SAP", icon: "importacoes" });
  }
});

test("o modelo é baixado por GET na mesma origem, como binário, com o nome do servidor", async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 255, 128]);
  let chamada: [string, RequestInit] | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    chamada = [url, init];
    return new Response(bytes, { headers: { "Content-Disposition": 'attachment; filename="modelo-importacao-sap-nfe.xlsx"' } });
  }) as typeof fetch;
  const { blob, filename } = await baixarModeloSap();
  assert.equal(chamada![0], "/api/v1/importacoes/modelo");
  assert.equal(chamada![0], `/api${MODELO_SAP_PATH}`);
  assert.equal(chamada![1].method, "GET");
  assert.equal(chamada![1].credentials, "same-origin");
  assert.equal(filename, "modelo-importacao-sap-nfe.xlsx");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("a tela explica as mesmas colunas do arquivo, na mesma ordem", () => {
  const modulo = read("../../api/cbs/sap_modelo.py");
  const nomes = [...modulo.matchAll(/^ {4}Coluna\("([^"]+)"/gm)].map((match) => match[1]);
  assert.equal(nomes.length, 8);
  assert.deepEqual(COLUNAS_MODELO.map((coluna) => coluna.nome), nomes);
});

// ---- F3: envio, prévia e erros ----

const RAIZ = "11222333";
const ID = "00000000-0000-4000-8000-000000000001";
const empresa = (cnpj: string, legalName: string, sapCode: string | null = "0001"): Company =>
  ({ id: cnpj, cnpj, legalName, createdAt: "2026-12-24T10:00:00Z", activeKeys: 0, sapCode });
const previa = (extra: Record<string, unknown> = {}) => ({
  importId: ID, situacao: "VALIDADO", terminal: true, podeConfirmar: false, versaoPrevia: null, loteId: null,
  layout: { versao: "sap-nfe-1", sintetico: true, aprovacaoFiscal: "PENDENTE" },
  contagens: { linhas: 2, aptas: 2, revisao: 0, rejeitadas: 0, inconsistencias: 0, bloqueantes: 0, ignoradas: {} },
  totais: [], amostra: [], erro: null, recebidoEm: "2026-12-24T10:00:00Z", ...extra,
});

test("o envio é multipart na mesma origem, com contexto mínimo e sem Content-Type manual", async () => {
  let chamada: [string, RequestInit] | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    chamada = [url, init];
    return Response.json({ importId: ID, situacao: "PROCESSANDO", reused: false }, { status: 202 });
  }) as typeof fetch;
  const criada = await enviarArquivoSap(RAIZ, new File(["PK"], "notas.xlsx"));
  assert.deepEqual(criada, { importId: ID, situacao: "PROCESSANDO", reused: false });
  const [url, init] = chamada!;
  assert.equal(url, "/api/v1/importacoes");
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.headers, undefined);
  const form = init.body as FormData;
  assert.deepEqual([...form.keys()].sort(), ["arquivo", "contexto"]);
  assert.deepEqual(JSON.parse(form.get("contexto") as string), { environment: "demo", baseCnpj: RAIZ, layoutVersion: "sap-nfe-1" });
  assert.equal((form.get("arquivo") as File).name, "notas.xlsx");
});

test("a recusa do envio vira ApiError com código e protocolo", async () => {
  globalThis.fetch = (async () => Response.json(
    { code: "EMPRESA_SEM_CODIGO_SAP", message: "Cadastre o código.", correlationId: "c-1", retryable: false }, { status: 422 })) as typeof fetch;
  await assert.rejects(enviarArquivoSap(RAIZ, new File(["PK"], "a.xlsx")), (error: unknown) =>
    error instanceof ApiError && error.status === 422 && error.code === "EMPRESA_SEM_CODIGO_SAP" && error.correlationId === "c-1");
});

test("antes de enviar, só confere presença, extensão e os 25 MiB do servidor", () => {
  assert.match(problemaDoArquivo(undefined)!, /Escolha/);
  assert.match(problemaDoArquivo({ name: "notas.csv", size: 10 })!, /\.xlsx/);
  assert.match(problemaDoArquivo({ name: "a.xlsx", size: 0 })!, /vazio/);
  assert.match(problemaDoArquivo({ name: "a.xlsx", size: 25 * 1024 * 1024 + 1 })!, /25 MB/);
  assert.equal(problemaDoArquivo({ name: "NOTAS.XLSX", size: 25 * 1024 * 1024 }), undefined);
});

test("raiz e importação ficam na URL; valor inválido é descartado e importação sem raiz não vale", () => {
  assert.equal(importacaoUrl(RAIZ, ID), `/importacoes?raiz=${RAIZ}&importacao=${ID}`);
  assert.equal(importacaoUrl(RAIZ), `/importacoes?raiz=${RAIZ}`);
  assert.deepEqual(lerImportacaoUrl(`?raiz=${RAIZ}&importacao=${ID}`), { raiz: RAIZ, importId: ID });
  assert.deepEqual(lerImportacaoUrl(`?raiz=${RAIZ}&importacao=../x`), { raiz: RAIZ, importId: undefined });
  assert.deepEqual(lerImportacaoUrl(`?raiz=1&importacao=${ID}`), { raiz: undefined, importId: undefined });
});

test("uma opção por raiz, com a matriz no nome, e o código como texto", () => {
  const lista = empresasDoEnvio([
    empresa("11222333000262", "Exemplo Filial"), empresa("11222333000181", "Exemplo Matriz"), empresa("99888777000100", "Outra", null)]);
  assert.deepEqual(lista, [
    { raiz: "11222333", nome: "Exemplo Matriz", codigo: "0001" }, { raiz: "99888777", nome: "Outra", codigo: null }]);
});

test("só o vínculo de Leitura bloqueia na tela; Operador com Operação envia", () => {
  const acessos = [{ baseCnpj: RAIZ, papel: "LEITURA" as const }, { baseCnpj: "99888777", papel: "OPERACAO" as const }];
  assert.match(motivoSemEnvio(acessos, RAIZ)!, /somente leitura/);
  assert.equal(motivoSemEnvio(acessos, "99888777"), undefined);
  assert.equal(motivoSemEnvio([], RAIZ), undefined);
});

test("totais saem por período e operação, na mesma ordem, sem soma entre Saída e Entrada", () => {
  const total = (competencia: string, metrica: string, valor: string) => ({ competencia, metrica, valor, linhas: 1 });
  assert.deepEqual(totaisDaPrevia([
    total("2027-01", "CBS_ENTRADA_INFORMADA", "5.00"), total("2027-01", "DEBITO_APURADO", "10.00"), total("2026-12", "CBS_ENTRADA_INFORMADA", "1.10"),
  ]), [
    { periodo: "12/2026", operacao: "Entrada", valor: "1.10", notas: 1 },
    { periodo: "01/2027", operacao: "Saída", valor: "10.00", notas: 1 },
    { periodo: "01/2027", operacao: "Entrada", valor: "5.00", notas: 1 },
  ]);
  assert.doesNotMatch(read("../src/pages/imports/previa.tsx"), /sumDecimals|parseCents/);
});

test("o local do erro diz linha e coluna, e o erro do arquivo inteiro não inventa linha", () => {
  assert.equal(localDoErro({ aba: "NFe", linha: 5, coluna: "F", campo: "cfop" }), "Aba NFe, linha 5, coluna F (CFOP)");
  assert.equal(localDoErro({ aba: "NFe", linha: null, coluna: "Período", campo: "competencia" }), "Aba NFe, coluna Período");
  assert.equal(localDoErro({ aba: null, linha: null, coluna: null, campo: null }), "Arquivo");
  // Os campos internos são os de cbs/sap_nfe.py, na ordem das colunas.
  const campos = /^CAMPOS = \(([^)]+)\)/m.exec(read("../../api/cbs/sap_nfe.py"))![1].replace(/["\s]/g, "").split(",");
  assert.deepEqual([...CAMPOS_MODELO], campos);
});

test("prévia e erros são lidos com o escopo da raiz; os erros paginam pelo cursor do servidor", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    return Response.json(url.includes("/erros") ? { itens: [], proximo: null } : previa());
  }) as typeof fetch;
  assert.equal((await lerPrevia(RAIZ, ID)).situacao, "VALIDADO");
  await lerErros(RAIZ, ID, 50);
  assert.equal(urls[0], `/api/v1/importacoes/${ID}/previa?environment=demo&baseCnpj=${RAIZ}&limite=20`);
  assert.equal(urls[1], `/api/v1/importacoes/${ID}/erros?environment=demo&baseCnpj=${RAIZ}&apos=50&limite=50`);
});

// ---- F4: confirmação ----

const LOTE = "00000000-0000-4000-8000-0000000000aa";
const total = (competencia: string, metrica: string, valor: string, linhas = 1) => ({ competencia, metrica, valor, linhas });
const TOTAIS = [total("2026-12", "DEBITO_APURADO", "10.00", 2), total("2026-12", "CBS_ENTRADA_INFORMADA", "5.00"), total("2027-01", "DEBITO_APURADO", "1.00")];
const validada = (extra: Record<string, unknown> = {}) => previa({
  podeConfirmar: true, versaoPrevia: "a".repeat(64), loteId: null, totais: TOTAIS,
  contagens: { linhas: 4, aptas: 4, revisao: 0, rejeitadas: 0, inconsistencias: 0, bloqueantes: 0, ignoradas: {} }, ...extra,
});
const lote = (extra: Record<string, unknown> = {}) => ({
  loteId: LOTE, importId: ID, versao: 2, anteriorId: null, modo: "SUBSTITUI", layoutVersion: "sap-nfe-1", confirmadoEm: "2026-12-24T10:00:00Z", fatos: 4,
  chavesRepetidas: 0, controles: { linhas: 4, totais: TOTAIS }, abrangencia: { competencias: ["2026-12", "2027-01"], filiais: "TODAS", verificada: false }, ...extra,
});
const responder = (corpo: unknown, status = 200, chamadas: [string, RequestInit][] = []) => {
  globalThis.fetch = (async (url: string, init: RequestInit) => { chamadas.push([url, init]); return Response.json(corpo, { status }); }) as typeof fetch;
  return chamadas;
};

test("o pedido repete os totais do servidor sem recalcular e declara só os períodos do arquivo", async () => {
  responder(validada());
  const lida = await lerPrevia(RAIZ, ID);
  assert.deepEqual(pedidoDeConfirmacao(lida, { modo: "SUBSTITUI", filiais: "PARCIAIS" }, 3), {
    versaoPrevia: "a".repeat(64), baseVersao: 3, modo: "SUBSTITUI", controles: { linhas: 4, totais: TOTAIS },
    abrangencia: { competencias: ["2026-12", "2027-01"], filiais: "PARCIAIS" },
  });
});

test("a confirmação vai por POST com a raiz e a Idempotency-Key", async () => {
  responder(validada());
  const pedido = pedidoDeConfirmacao(await lerPrevia(RAIZ, ID), { modo: "SUBSTITUI", filiais: "TODAS" }, null);
  const chamadas = responder({ ...lote(), reused: false, correlationId: "c" }, 201);
  assert.equal((await confirmarImportacao(RAIZ, ID, pedido, "chave-1")).loteId, LOTE);
  const [url, init] = chamadas[0];
  assert.equal(url, `/api/v1/importacoes/${ID}/confirmacoes?environment=demo&baseCnpj=${RAIZ}`);
  assert.equal(init.method, "POST");
  assert.equal((init.headers as Record<string, string>)["Idempotency-Key"], "chave-1");
  assert.equal(JSON.parse(init.body as string).baseVersao, null);
});

test("a mesma escolha repete a chave; escolha ou base diferente gera outra", async () => {
  responder(validada());
  const lida = await lerPrevia(RAIZ, ID);
  let numero = 0;
  const chaveDe = criarChaves(() => `chave-${++numero}`);
  const pedido = () => pedidoDeConfirmacao(lida, { modo: "SUBSTITUI", filiais: "TODAS" }, 1);
  assert.equal(chaveDe(pedido()), "chave-1");
  assert.equal(chaveDe(pedido()), "chave-1");
  assert.equal(chaveDe({ ...pedido(), baseVersao: 2 }), "chave-2");
});

test("os lotes deste modelo dão a versão atual e os períodos já gravados, em todas as páginas", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    return Response.json(url.includes("apos=0")
      ? { itens: [lote({ versao: 1, abrangencia: { competencias: ["2026-11"], filiais: "TODAS", verificada: false } })], versaoAtual: 2, proximo: 1 }
      : { itens: [lote()], versaoAtual: 2, proximo: null });
  }) as typeof fetch;
  const lotes = await lerLotes(RAIZ);
  assert.equal(urls[0], `/api/v1/lotes-sap?environment=demo&baseCnpj=${RAIZ}&layoutVersion=sap-nfe-1&apos=0&limite=100`);
  assert.equal(urls.length, 2);
  assert.deepEqual([lotes.versaoAtual, [...lotes.periodos].sort()], [2, ["2026-11", "2026-12", "2027-01"]]);
});

test("complementar só vale quando todos os períodos do arquivo já têm lote", () => {
  assert.deepEqual(situacaoDosPeriodos(["2026-12", "2027-01"], new Set(["2026-12"])), { gravados: ["2026-12"], novos: ["2027-01"], podeComplementar: false });
  assert.deepEqual(situacaoDosPeriodos(["2026-12"], new Set(["2026-12"])), { gravados: ["2026-12"], novos: [], podeComplementar: true });
});

test("cada recusa leva à ação que resolve; só falha passageira oferece repetir", () => {
  const erro = (code: string, retryable = false) => new ApiError(409, "x", {}, { code, retryable });
  assert.equal(acaoDoErro(erro("PREVIA_DESATUALIZADA"))?.faz, "previa");
  assert.equal(acaoDoErro(erro("IMPORTACAO_JA_CONFIRMADA"))?.faz, "previa");
  assert.equal(acaoDoErro(erro("BASE_DESATUALIZADA"))?.faz, "lotes");
  assert.equal(acaoDoErro(erro("COMPLEMENTO_SEM_BASE"))?.faz, "lotes");
  assert.equal(acaoDoErro(erro("SOBREPOSICAO_COMPLEMENTO"))?.faz, "escolha");
  assert.equal(acaoDoErro(erro("CODIGO_SAP_ALTERADO"))?.faz, "empresas");
  assert.equal(acaoDoErro(erro("SERVICE_UNAVAILABLE", true))?.faz, "repetir");
  assert.equal(acaoDoErro(new ApiError(0, "sem rede"))?.faz, "repetir");
  assert.equal(acaoDoErro(erro("CONTROLES_DIVERGENTES")), undefined);
});

test("modo e filiais começam sem escolha, e o texto diz o que cada um faz de verdade", () => {
  const tela = read("../src/pages/imports/confirmacao.tsx");
  assert.match(tela, /useState<Escolha>\(\{ modo: "", filiais: "" \}\)/);
  assert.match(tela, /todas as filiais, Saídas e Entradas/i);
  assert.match(tela, /ConfirmRootDialog/);
  assert.match(tela, /não concilia sozinho/i);
  assert.match(tela, /dados fictícios/i);
  assert.doesNotMatch(tela, /sumDecimals|parseCents|#[0-9a-fA-F]{6}\b|border-dashed/);
});

test("a tela avisa sobre dados fictícios e que gravar o lote não concilia sozinho", () => {
  const page = ["index", "envio", "previa"].map((nome) => read(`../src/pages/imports/${nome}.tsx`)).join("\n");
  assert.match(page, /só arquivos com dados fictícios/i);
  assert.doesNotMatch(page, /ainda não está disponível/i);
  assert.match(page, /type="file"/);
  assert.match(page, /\/configuracoes\/empresas/);
  assert.doesNotMatch(page, /#[0-9a-fA-F]{6}\b|border-dashed/);
  assert.match(PENDING.importacaoSap.text, /não concilia sozinho/i);
});
