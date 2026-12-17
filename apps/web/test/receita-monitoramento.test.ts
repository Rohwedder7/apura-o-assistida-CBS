import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import {
  aberturasText, anterior, atualizar, configMudou, eventosDaPagina, focoAposNavegar, eventoSchema, fetchEventos, fetchMonitoramento,
  monitoramentoSchema, PRIMEIRA, proxima, RESULTADO_LABEL, SITUACOES, TIPO_EVENTO_LABEL, TIPOS_EVENTO, tipoEventoLabel,
  tokensText,
} from "../src/lib/receita-monitoramento.ts";

// SPEC 06F-4 · monitoramento e linha do tempo (dados sintéticos).
const SRC = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const PAGE = "pages/settings/receita-monitoramento.tsx";

const ocorrencia = { ocorridoEm: "2026-12-16T12:00:00Z", tipo: "CONSULTA_INGERIDA", codigo: "PROMOVIDA", correlationId: "corr-1" };
const ambiente = {
  jobs: { naFila: 1, emExecucao: 0, concluidos24h: 2, falhas24h: 0 },
  aberturas: { limiteDiario: 2, usadasHoje: 2, cotasBloqueadas: 1, proximaLiberacaoEm: "2026-12-17T03:00:00Z" },
  ultimoSucesso: ocorrencia, ultimaFalha: null,
};
const corpo = {
  geradoEm: "2026-12-16T12:30:00Z", versaoAtiva: { versao: 3, ambiente: "homologacao", sigla: "QAS" },
  ambientes: { homologacao: ambiente, producao: ambiente },
  tokens: { limitePorHora: 2, reservasUltimaHora: 2, credenciaisNoLimite: 1, proximaLiberacaoEm: null },
};

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
function stubFetch(body: unknown) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return urls;
}

test("rótulos pt-BR para todos os tipos de evento e resultados; tipo novo aparece como veio", () => {
  assert.equal(TIPOS_EVENTO.length, 10);
  for (const tipo of TIPOS_EVENTO) {
    assert.ok(TIPO_EVENTO_LABEL[tipo] && TIPO_EVENTO_LABEL[tipo] !== tipo, tipo);
    assert.equal(tipoEventoLabel(tipo), TIPO_EVENTO_LABEL[tipo]);
  }
  assert.equal(tipoEventoLabel("NOVO_TIPO"), "NOVO_TIPO");
  assert.deepEqual(Object.values(RESULTADO_LABEL), ["Sucesso", "Falha", "Pendente"]);
  assert.deepEqual(SITUACOES.map((item) => item.chave), ["naFila", "emExecucao", "concluidos24h", "falhas24h"]);
});

test("evento descarta jobId, empresaId e atorId; monitoramento recusa corpo fora do contrato", () => {
  const evento = eventoSchema.parse({
    id: 9, ocorridoEm: "2026-12-16T12:00:00Z", correlationId: "corr-1", origem: "worker", tipo: "JOB_FALHOU",
    ambiente: "producao", versaoConfig: 2, jobId: "00000000-0000-4000-8000-000000000001",
    empresaId: "00000000-0000-4000-8000-000000000002", atorId: "00000000-0000-4000-8000-000000000003",
    codigo: "RFB_429", resultado: "FALHA", duracaoMs: 10,
  });
  assert.ok(!("jobId" in evento) && !("empresaId" in evento) && !("atorId" in evento));
  assert.ok(monitoramentoSchema.safeParse(corpo).success);
  assert.ok(!monitoramentoSchema.safeParse({ ...corpo, geradoEm: "ontem" }).success);
  assert.ok(!monitoramentoSchema.safeParse({ ...corpo, tokens: { ...corpo.tokens, reservasUltimaHora: -1 } }).success);
});

test("leitura só por /api na mesma origem; eventos com limite 20 e cursor", async () => {
  const urls = stubFetch(corpo);
  await fetchMonitoramento();
  assert.deepEqual(urls, ["/api/v1/rfb/monitoramento"]);
  const page = { itens: [], proximo: null };
  const eventsUrls = stubFetch(page);
  assert.deepEqual(await fetchEventos(undefined), { antes: undefined, page });
  assert.deepEqual(await fetchEventos(41), { antes: 41, page });
  assert.deepEqual(eventsUrls, ["/api/v1/rfb/eventos?limite=20", "/api/v1/rfb/eventos?limite=20&antes=41"]);
});

test("paginação por cursor; Atualizar relê e volta à primeira página; página de outro cursor não aparece", () => {
  let pilha = proxima(PRIMEIRA, 41);
  pilha = proxima(pilha, 21);
  assert.deepEqual(pilha, [undefined, 41, 21]);
  assert.equal(proxima(pilha, null), pilha, "sem próxima, a pilha não muda");
  assert.deepEqual(anterior(pilha), [undefined, 41]);
  assert.equal(anterior(PRIMEIRA), PRIMEIRA);
  assert.deepEqual(atualizar({ tick: 4, pilha }), { tick: 5, pilha: PRIMEIRA });
  const loaded = { antes: 41, page: { itens: [], proximo: null } };
  assert.equal(eventosDaPagina(loaded, 41), loaded.page);
  assert.equal(eventosDaPagina(loaded, undefined), undefined);
});

test("textos: aberturas, tokens somando QAS e PRD, configuração mudou", () => {
  const aberturas = aberturasText(ambiente.aberturas);
  assert.match(aberturas, /^2 hoje · limite de 2 por credencial e fonte · 1 bloqueada · libera em /);
  assert.equal(aberturasText({ ...ambiente.aberturas, cotasBloqueadas: 0, proximaLiberacaoEm: null }),
    "2 hoje · limite de 2 por credencial e fonte · 0 bloqueadas");
  assert.equal(tokensText(corpo.tokens),
    "2 pedidos na última hora · limite de 2 por hora por credencial, somando QAS e PRD · 1 credencial no limite");
  assert.equal(configMudou(null, 3), false);
  assert.equal(configMudou(corpo.versaoAtiva as never, 3), false);
  assert.equal(configMudou(corpo.versaoAtiva as never, 2), true, "servidor à frente = true");
  assert.equal(configMudou(corpo.versaoAtiva as never, 4), false, "servidor atrás = false (leitura antiga, sem alerta falso)");
});

test("foco após navegar: espera a página pedida carregar; só vai ao título quando o botão usado acabou", () => {
  const base = { passo: "next" as const, loading: false, carregada: false, erro: false, proximo: null, noInicio: false };
  // Primeiro render depois de "Próxima": loading ainda false e a página nova ainda não chegou -> aguarda (era o defeito).
  assert.equal(focoAposNavegar(base), "aguardar");
  assert.equal(focoAposNavegar({ ...base, loading: true }), "aguardar");
  assert.equal(focoAposNavegar({ ...base, passo: null, carregada: true }), "aguardar");
  // Página carregada com próxima -> o botão segue disponível, foco fica onde está.
  assert.equal(focoAposNavegar({ ...base, carregada: true, proximo: 21 }), "manter");
  // Última página -> foco ao título.
  assert.equal(focoAposNavegar({ ...base, carregada: true, proximo: null }), "titulo");
  // Erro conta como desfecho.
  assert.equal(focoAposNavegar({ ...base, erro: true }), "titulo");
  // Primeira/Anterior: título só quando chegou ao início.
  assert.equal(focoAposNavegar({ ...base, passo: "prev", carregada: true, proximo: 41, noInicio: false }), "manter");
  assert.equal(focoAposNavegar({ ...base, passo: "first", carregada: true, proximo: 41, noInicio: true }), "titulo");
  const page = read(PAGE);
  assert.match(page, /focoAposNavegar\(/);
  assert.match(page, /\[eventos\.loading, page, eventos\.error, proximo, noInicio, headingId\]/);
});

test("sem polling; releitura por versão e tick; aria-disabled; montado sem key após o ambiente ativo", () => {
  const page = read(PAGE);
  const lib = read("lib/receita-monitoramento.ts");
  for (const source of [page, lib]) assert.doesNotMatch(source, /setInterval|setTimeout|POLL_MS/);
  assert.match(page, /fetchMonitoramento\(signal\), \[config\.versao, tick\]/);
  assert.match(page, /\[cursor, config\.versao, tick\]/);
  assert.match(page, /aria-disabled/);
  assert.doesNotMatch(page, /\sdisabled=\{/, "Atualizar e paginação usam aria-disabled, não disabled");
  assert.match(page, /RestrictedState/);
  assert.match(page, /Nenhum registro/);
  const host = read("pages/settings/receita.tsx");
  assert.match(host, /<AmbientePanel config=\{data\} write=\{write\} \/>\s*<MonitoramentoPanels config=\{data\} onReload=\{reload\} \/>/);
  assert.doesNotMatch(host, /<MonitoramentoPanels[^>]*key=/);
});
