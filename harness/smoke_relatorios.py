"""Smoke dos relatórios lidos do banco (SPEC 05I). Só biblioteca padrão; rodar em projeto Docker descartável.

Uso: python3 harness/smoke_relatorios.py [http://127.0.0.1:18090] --compose-project cbs-rel [--leitura tipado]

Pela borda nginx e com dados sintéticos: carga pelo fluxo real (scripts/carregar_demo_relatorios.py: simulador ->
worker -> /source-batches); /api/v1/relatorios/* lê do banco (SPEC 06E: procedência exibida "Simulador (demonstração)" no ambiente
demo, lote por feed, cobertura persistida); totais do cenário iguais aos da 05H; escopo sem dados = 404; /relatorios serve a SPA; no banco, todo
SourceBatch tem procedencia RECEITA_FEDERAL. SPEC 05J: ordenação no servidor estável entre páginas, rodapé = indicador,
exportação CSV/XLSX com o mesmo conjunto (BOM, `;`, no-store, nosniff, nome sem CNPJ) e ambiente real recusado.
SPEC 06A: ambiente real sem vínculo = 404; depois de cadastrar a empresa (quem cadastra recebe OPERACAO), exportação real
desligada = 403 EXPORTACAO_REAL_DESLIGADA; detalhe e exportações gravados em AccessAudit (contagem pelo banco).
SPEC 04E: saldo líquido do período na visão saldo (573,00 − 130,00 = 443,00, com memória de cálculo e NAO_APROVADA),
posição por competência no mesmo corte (sem total) e, na leitura tipada, exportação contínua pela chave igual à lista.
SPEC 05K: recolhimentos carregados pelo fluxo real identificam o fornecedor (precedência recolhimento -> SAP -> chave,
divergências marcadas); Σ grupos por fornecedor = resumo; faixas de idade fecham com o total; evolução no mesmo corte com
13 PAs = 422; lista e exportação filtradas por grupo.
SPEC 05L: pagamentos carregados pelo fluxo real (RAD e PCONT) na Caixa com valores informados, linha que não fecha,
vencimento RAD no dia de Brasília e Σ páginas = totais; recolhimentos na outra perspectiva, nunca somados; APIs com os
quatro feeds; composição dos débitos = resumo; histórico do documento; e os totais das visões anteriores inalterados.
SPEC 05M: dashboards (série por PA com KPIs iguais ao drill de /documentos e saldo líquido 443,00; fornecedores com
Σ ranking + outros = total e células iguais ao drill; conciliação com contagens = /resumo; filtro estagioApropriacao;
ambiente real sem vínculo = 404; latência medida das três rotas).
Imprime só status, códigos e contagens; nunca corpo, CNPJ ou chave.
"""
import argparse
import csv
import io
import urllib.error
import urllib.parse
import urllib.request
import time
import zipfile
import importlib.util
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("carregar_demo_relatorios", ROOT / "scripts" / "carregar_demo_relatorios.py")
carga = importlib.util.module_from_spec(spec)
spec.loader.exec_module(carga)

ESPERADO = {"creditos": {"credito_apurado": "505.00", "credito_apropriado": "150.00", "credito_saldo": "130.00"},
            "debitos": {"debito_apurado": "633.00", "debito_saldo": "573.00"},
            "conciliacao": {"entrada_sap_cbs": "429.90", "saida_sap_cbs": "702.90", "apropriacao_delta": "-2.00"}}
PROIBIDAS = {"rawRef", "contentHash", "attributes", "niConsumidor"}


class SmokeFalhou(Exception):
    pass


def check(cond: bool, msg: str) -> None:
    if not cond:
        raise SmokeFalhou(msg)


def chaves(valor: object) -> set[str]:
    if isinstance(valor, dict):
        return set(valor) | {k for v in valor.values() for k in chaves(v)}
    if isinstance(valor, list):
        return {k for v in valor for k in chaves(v)}
    return set()


def psql(project: str, sql: str) -> str:
    comando = ["docker", "compose", "-p", project, "exec", "-T", "db", "psql", "-U", "cbs", "-d", "cbs", "-At", "-c", sql]
    resultado = subprocess.run(comando, capture_output=True, text=True, timeout=60, check=False)
    check(resultado.returncode == 0, f"psql: {resultado.returncode}")
    return resultado.stdout.strip()


def baixar(cliente, params: dict) -> tuple[int, dict, bytes]:
    """GET da exportação com a sessão do cliente; devolve status, cabeçalhos e bytes (nunca impressos)."""
    url = f"{cliente.base}/api/v1/relatorios/exportacao?{urllib.parse.urlencode(params)}"
    pedido = urllib.request.Request(url, headers={"Cookie": cliente.cookie})
    try:
        with urllib.request.urlopen(pedido, timeout=60) as resposta:
            return resposta.status, {k.lower(): v for k, v in resposta.headers.items()}, resposta.read()
    except urllib.error.HTTPError as erro:
        return erro.code, {k.lower(): v for k, v in erro.headers.items()}, erro.read()


def verificar_05j(cliente, params: dict) -> None:
    base = {**params, "visao": "conciliacao", "ordenar": "delta", "direcao": "desc"}
    status, inteira = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={**base, "tamanho": 100})
    check(status == 200 and inteira["ordenacao"] == {"campo": "delta", "direcao": "desc"}, f"ordenação: {status}")
    paginas, pagina = [], 1
    while True:
        status, parte = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={**base, "tamanho": 2, "pagina": pagina})
        check(status == 200, f"página {pagina}: {status}")
        paginas += [item["docId"] for item in parte["itens"]]
        if pagina >= parte["totalPaginas"]:
            break
        pagina += 1
    check(paginas == [item["docId"] for item in inteira["itens"]], "ordenação diferente entre páginas")
    deltas = [item["apuracao"]["delta"] for item in inteira["itens"]]
    presentes = [d for d in deltas if d is not None]
    check(deltas[:len(presentes)] == presentes and sorted(presentes, key=lambda d: float(d), reverse=True) == presentes,
          "delta fora da ordem decrescente ou ausente antes de valor")
    status, creditos = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={**params, "visao": "creditos"})
    rodape = {c["id"]: c["valor"] for c in creditos["totais"][0]["colunas"]}
    check(status == 200 and rodape.get("apurado") == "505.00" and rodape.get("saldo_credor") == "130.00", "rodapé diverge do indicador")
    print(f"ordenação: {len(paginas)} documentos estáveis entre {pagina} página(s); rodapé de créditos igual ao indicador")
    status, cabecalhos, corpo = baixar(cliente, {**params, "visao": "conciliacao", "formato": "csv", "ordenar": "delta",
                                                 "direcao": "desc"})
    check(status == 200 and corpo.startswith(b"\xef\xbb\xbf"), f"exportação csv: {status}")
    check(cabecalhos.get("cache-control") == "no-store" and cabecalhos.get("x-content-type-options") == "nosniff",
          "exportação sem no-store/nosniff")
    check(params["baseCnpj"] not in cabecalhos.get("content-disposition", "x"), "nome do arquivo com CNPJ")
    linhas = list(csv.reader(io.StringIO(corpo.decode("utf-8-sig"), newline=""), delimiter=";"))
    check(len(linhas) - 1 == inteira["total"], "exportação com contagem diferente da lista")
    indice = linhas[0].index("Chave de acesso")
    check([linha[indice] for linha in linhas[1:]] == [item["chave"] for item in inteira["itens"]], "ordem ou chave alterada")
    status, _cab, xlsx = baixar(cliente, {**params, "visao": "creditos", "formato": "xlsx"})
    check(status == 200 and zipfile.is_zipfile(io.BytesIO(xlsx)), f"exportação xlsx: {status}")
    # SPEC 06A: 00999999 nunca é cadastrada pelo smoke (00123456 é, em verificar_06a; reexecução continua válida).
    status, _cab, bloqueado = baixar(cliente, {**params, "environment": "homologacao", "baseCnpj": "00999999",
                                               "visao": "creditos", "formato": "csv"})
    check(status == 404 and b"NOT_FOUND" in bloqueado, f"exportação real sem vínculo não recusada: {status}")
    print(f"exportação: csv {len(linhas) - 1} linha(s) na ordem da tela, xlsx válido, ambiente real sem vínculo 404")


def verificar_04e(cliente, params: dict, leitura: str) -> None:
    """S4 saldo líquido, S5 posição por competência e S6 exportação pela chave (contínua na leitura tipada)."""
    status, corpo = cliente.chamar("GET", "/api/v1/relatorios/resumo", params={**params, "visao": "saldo"})
    item = (corpo or {}).get("saldoLiquido") or {}
    memoria = item.get("memoriaCalculo") or {}
    check(status == 200 and item.get("valor") == "443.00" and item.get("sinal") == "A_PAGAR", f"saldo líquido: {status}")
    check(memoria.get("aprovacaoFiscal") == "NAO_APROVADA" and item.get("valorARecolher") is False, "saldo líquido aprovado")
    check(memoria.get("corte") == corpo["contexto"]["corte"] and "saldoDevedor" in memoria.get("formula", ""),
          "memória de cálculo sem corte ou fórmula")
    status, posicao = cliente.chamar("GET", "/api/v1/relatorios/posicao", params={
        "environment": "demo", "baseCnpj": params["baseCnpj"], "paDe": "2026-01", "paAte": "2026-12"})
    check(status == 200 and "total" not in posicao, f"posição: {status}")
    linhas = posicao["pas"]
    check({linha["memoriaCalculo"]["corte"] for linha in linhas if linha["memoriaCalculo"]} == {posicao["corte"]},
          "PAs em cortes diferentes")
    agosto = next(linha for linha in linhas if linha["pa"] == "2026-08")
    check(agosto["estoque"]["saldoLiquido"]["valor"] == "443.00" and agosto["movimento"]["debitoApurado"] == "633.00",
          "posição de 2026-08 diverge")
    status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos",
                                   params={**params, "visao": "conciliacao", "ordenar": "chave", "tamanho": 100})
    check(status == 200, f"lista por chave: {status}")
    status, _cab, corpo_csv = baixar(cliente, {**params, "visao": "saldo", "formato": "csv", "ordenar": "chave"})
    check(status == 200, f"exportação por chave: {status}")
    csv_linhas = list(csv.reader(io.StringIO(corpo_csv.decode("utf-8-sig"), newline=""), delimiter=";"))
    check(csv_linhas[1][csv_linhas[0].index("Saldo líquido do período")] == "443,00", "saldo líquido fora do contexto")
    status, _cab, conc = baixar(cliente, {**params, "visao": "conciliacao", "formato": "csv", "ordenar": "chave"})
    conc_linhas = list(csv.reader(io.StringIO(conc.decode("utf-8-sig"), newline=""), delimiter=";"))
    indice = conc_linhas[0].index("Chave de acesso")
    check(status == 200 and [linha[indice] for linha in conc_linhas[1:]] == [i["chave"] for i in lista["itens"]],
          "exportação pela chave diferente da lista")
    status, _cab, xlsx = baixar(cliente, {**params, "visao": "saldo", "formato": "xlsx"})
    check(status == 200 and zipfile.is_zipfile(io.BytesIO(xlsx)), f"exportação xlsx (sem ordenação): {status}")
    status, _cab, bloqueado = baixar(cliente, {**params, "environment": "producao", "baseCnpj": "00999999",
                                                "visao": "saldo", "formato": "csv", "ordenar": "chave"})
    check(status == 404 and b"NOT_FOUND" in bloqueado, f"exportação real por chave sem vínculo: {status}")
    print(f"04E: saldo líquido 443,00 (a pagar, NAO_APROVADA); posição {len(linhas)} PA(s) no mesmo corte, sem total;"
          f" exportação por chave = lista ({len(conc_linhas) - 1} linhas, leitura {leitura}); real sem vínculo 404")


def _soma(valores) -> str:
    from decimal import Decimal
    return f"{sum((Decimal(v) for v in valores if v is not None), Decimal('0.00')):.2f}"


def verificar_05k(cliente, params: dict) -> None:
    """S2 por fornecedor (recolhimentos), S3 idade e evolução; S1 somente positivos."""
    status, resumo = cliente.chamar("GET", "/api/v1/relatorios/resumo", params={**params, "visao": "creditos"})
    indicadores = {i["id"]: i["valor"] for i in resumo["indicadores"]}
    grupos, pagina = [], 1
    while True:
        status, corpo = cliente.chamar("GET", "/api/v1/relatorios/creditos/fornecedores",
                                       params={**params, "pagina": pagina, "tamanho": 2})
        check(status == 200, f"fornecedores: {status}")
        grupos += corpo["grupos"]
        if pagina >= corpo["totalPaginas"]:
            break
        pagina += 1
    check(corpo["identificacao"] == {"recolhimentos": "COMPLETA"}, "recolhimentos não carregados ou pendentes")
    for campo, ident in (("aApropriar", "credito_a_apropriar"), ("saldoCredor", "credito_saldo"),
                         ("apurado", "credito_apurado")):
        check(_soma(g[campo] for g in grupos) == indicadores[ident] == corpo["totais"][campo],
              f"Σ grupos {campo} diverge do resumo")
    por_recolhimento = [g for g in grupos if "RECOLHIMENTO" in g["origens"]]
    divergentes = sum(g["divergentes"] for g in grupos)
    nao = next((g for g in grupos if g["grupo"] == "NAO_IDENTIFICADO"), None)
    check(len(por_recolhimento) >= 1 and divergentes >= 1, "recolhimento não identificou fornecedor ou divergência")
    check(nao is not None and nao["motivos"].get("RECOLHIMENTO_FORNECEDORES_DIVERGENTES") == 1,
          "divergência dentro do nível não virou Não identificado")
    alvo = por_recolhimento[0]
    status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos",
                                   params={**params, "visao": "creditos", "grupoFornecedor": alvo["grupo"]})
    check(status == 200 and lista["total"] == alvo["documentos"], "lista do grupo diverge do grupo")
    status, _cab, arquivo = baixar(cliente, {**params, "visao": "creditos", "formato": "csv",
                                             "grupoFornecedor": alvo["grupo"]})
    check(status == 200 and arquivo.decode("utf-8-sig").count("\r\n") == alvo["documentos"] + 1,
          f"exportação do grupo: {status}")
    status, idade = cliente.chamar("GET", "/api/v1/relatorios/creditos/idade", params=params)
    check(status == 200 and idade["dataBase"] == "EMISSAO", f"idade: {status}")
    for nome, ident in (("saldo_credor", "credito_saldo"), ("a_apropriar", "credito_a_apropriar")):
        base = idade["bases"][nome]
        check(_soma([*(f["valor"] for f in base["faixas"]), base["semIdade"]["valor"]]) == base["total"]
              == indicadores[ident], f"faixas de {nome} não fecham com o total")
    faixa = next(f for f in idade["bases"]["a_apropriar"]["faixas"] if f["documentos"])
    status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={
        **params, "visao": "creditos", "indicador": "credito_a_apropriar", "somentePositivo": "true",
        "idadeFaixa": faixa["id"]})
    check(status == 200 and lista["total"] == faixa["documentos"], "lista da faixa diverge da faixa")
    status, evo = cliente.chamar("GET", "/api/v1/relatorios/creditos/evolucao", params={
        "environment": "demo", "baseCnpj": params["baseCnpj"], "paDe": "2026-01", "paAte": "2026-12"})
    agosto = next(p for p in evo["pas"] if p["pa"] == "2026-08")
    check(status == 200 and "total" not in evo and agosto["apurado"] == indicadores["credito_apurado"],
          f"evolução: {status}")
    status, _ = cliente.chamar("GET", "/api/v1/relatorios/creditos/evolucao", params={
        "environment": "demo", "baseCnpj": params["baseCnpj"], "paDe": "2025-12", "paAte": "2026-12"})
    check(status == 422, f"evolução com 13 PAs: {status}")
    print(f"05K: {len(grupos)} grupo(s) por fornecedor (Σ = resumo; {len(por_recolhimento)} por recolhimento, "
          f"{divergentes} divergente(s), 1 não identificado por divergência); faixas fecham com o total; "
          f"evolução {len(evo['pas'])} PA(s) sem total; 13 PAs 422")


def verificar_05l(cliente, params: dict) -> None:
    """Caixa (pagamentos e recolhimentos), APIs, composição dos débitos e histórico do documento."""
    escopo = {"environment": "demo", "baseCnpj": params["baseCnpj"]}
    status, pag = cliente.chamar("GET", "/api/v1/relatorios/caixa/pagamentos", params={**escopo, "pa": params["pa"]})
    check(status == 200, f"caixa pagamentos: {status}")
    check(pag["totais"] == {"principal": "23.00", "multa": "0.30", "juros": "0.18", "total": "23.58"},
          "totais de pagamentos divergem da fixture")
    check(pag["total"] == 3 and pag["linhasQueNaoFecham"] == 1 and pag["conflitos"] == 0, "linhas de pagamentos")
    tipos = {(linha["tipo"], linha["sequencial"]): linha for linha in pag["linhas"]}
    check(tipos[(2, 2)]["fecha"] is False and tipos[(2, 2)]["total"] == "5.25" and tipos[(2, 2)]["contraparte"] is None,
          "PCONT que não fecha")
    check(tipos[(1, 1)]["vencimento"] == "2026-09-20" and tipos[(1, 1)]["contraparte"] is not None, "RAD: vencimento ou adquirente")
    check(tipos[(1, 2)]["chaveDfe"] is None, "RAD sem chave")
    soma, pagina = [], 1
    while True:
        status, corpo = cliente.chamar("GET", "/api/v1/relatorios/caixa/pagamentos",
                                       params={**escopo, "pa": params["pa"], "tamanho": 1, "pagina": pagina})
        soma += [linha["total"] for linha in corpo["linhas"]]
        if pagina >= corpo["totalPaginas"]:
            break
        pagina += 1
    check(_soma(soma) == pag["totais"]["total"], "Σ páginas da caixa diverge dos totais")
    status, venc = cliente.chamar("GET", "/api/v1/relatorios/caixa/pagamentos", params={
        **escopo, "base": "vencimento", "de": "2026-08-01", "ate": "2026-09-30"})
    check(status == 200 and venc["total"] == 4, f"base vencimento: {status}")
    status, _ = cliente.chamar("GET", "/api/v1/relatorios/caixa/pagamentos", params={
        **escopo, "base": "arrecadacao", "de": "2026-01-01", "ate": "2027-01-01"})
    check(status == 422, f"intervalo acima de 12 meses: {status}")
    status, rec = cliente.chamar("GET", "/api/v1/relatorios/caixa/recolhimentos", params={**escopo, "pa": params["pa"]})
    check(status == 200 and rec["total"] == 4 and rec["totais"]["total"] == "22.00", f"caixa recolhimentos: {status}")
    check(all(linha["contraparte"] for linha in rec["linhas"]), "recolhimento sem fornecedor")
    status, apis = cliente.chamar("GET", "/api/v1/relatorios/apis", params=escopo)
    check(status == 200 and [f["feed"] for f in apis["feeds"]] == ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"],
          f"apis: {status}")
    check(all(f["consulta"] and f["ingestao"] and f["semHistorico"] == 0 for f in apis["feeds"]), "feed sem consulta ou lote")
    check(not chaves(apis) & (PROIBIDAS | {"ticket", "tiqueteSolicitacao", "sha256"}), "apis com campo proibido")
    status, comp = cliente.chamar("GET", "/api/v1/relatorios/debitos/composicao", params=params)
    status_r, resumo = cliente.chamar("GET", "/api/v1/relatorios/resumo", params={**params, "visao": "debitos"})
    indicadores = {i["campo"].split(".")[-1]: i["valor"] for i in resumo["indicadores"]}
    check(status == 200 and status_r == 200 and comp["totais"] == {c["campo"]: indicadores[c["campo"]] for c in comp["campos"]},
          "composição diverge do resumo")
    status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={**params, "visao": "debitos"})
    doc = next(i["docId"] for i in lista["itens"] if i["apuracao"]["status"] != "so_sap")
    status, hist = cliente.chamar("GET", f"/api/v1/relatorios/documentos/{doc}/historico", params=params)
    check(status == 200 and hist["versoes"] and any(v["vigente"] for v in hist["versoes"]), f"histórico: {status}")
    print(f"05L: pagamentos {pag['total']} linha(s) (1 não fecha, Σ páginas = totais), vencimento 4, 13 meses 422; "
          f"recolhimentos {rec['total']} (perspectiva separada); APIs 4 feeds; composição = resumo; "
          f"histórico {len(hist['versoes'])} versão(ões)")


def _cronometrar(cliente, rota: str, params: dict) -> tuple[int, dict, int]:
    inicio = time.monotonic()
    status, corpo = cliente.chamar("GET", f"/api/v1/relatorios/dashboard/{rota}", params=params)
    return status, corpo, int((time.monotonic() - inicio) * 1000)


def verificar_05m(cliente, params: dict) -> None:
    """Dashboards: cada número fecha com o drill em /documentos (mesmo indicador e filtro), na leitura configurada."""
    janela = {**params, "janela": 12}
    status, serie, ms_serie = _cronometrar(cliente, "serie", janela)
    check(status == 200 and len(serie["pas"]) == 12 and "total" not in serie, f"série: {status}")
    agosto = next(p for p in serie["pas"] if p["pa"] == "2026-08")
    check(agosto["saldoLiquido"]["valor"] == "443.00", "saldo líquido da série diverge de 443,00")
    check(serie["pas"][0]["situacao"] == "sem_dados" and serie["pas"][0]["debito"]["apurado"] is None, "lacuna virou zero")
    pares = {("creditos", "credito_apurado"): agosto["credito"]["apurado"], ("creditos", "credito_saldo"): agosto["credito"]["saldoCredor"],
             ("creditos", "credito_a_apropriar"): agosto["credito"]["aApropriar"], ("debitos", "debito_saldo"): agosto["debito"]["saldo"],
             ("debitos", "debito_apurado"): agosto["debito"]["apurado"], ("debitos", "debito_extinto"): agosto["debito"]["extinto"]}
    for (visao, indicador), valor in pares.items():
        status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={**params, "visao": visao, "indicador": indicador})
        check(status == 200 and lista["valorComposicao"] == valor, f"KPI {indicador} diverge do drill")
    for estagio, campo in (("SEM", "sem"), ("PARCIAL", "parcial"), ("TOTAL", "total"), ("NAO_INFORMADO", "naoInformado")):
        status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos",
                                       params={**params, "visao": "creditos", "estagioApropriacao": estagio, "tamanho": 100})
        check(status == 200 and lista["total"] == agosto["apropriacao"][campo], f"estágio {estagio} diverge do drill")
    status, forn, ms_forn = _cronometrar(cliente, "fornecedores", {**params, "janela": 12, "base": "saldo_credor", "top": 10})
    check(status == 200 and forn["total"] is not None, f"fornecedores: {status}")
    soma = _soma([r["valor"] for r in forn["ranking"]] + ([forn["outros"]["valor"]] if forn["outros"]["valor"] else []))
    check(soma == forn["total"], "Σ ranking + outros diverge do total")
    for linha in forn["matriz"]["linhas"]:
        valor = linha["valores"]["2026-08"]
        status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos", params={
            **params, "visao": "creditos", "indicador": "credito_saldo", "grupoFornecedor": linha["grupo"]})
        check(status == 200 and lista["valorComposicao"] == valor, "célula da matriz diverge do drill")
    status, conc, ms_conc = _cronometrar(cliente, "conciliacao", janela)
    status_r, resumo = cliente.chamar("GET", "/api/v1/relatorios/resumo", params={**params, "visao": "conciliacao"})
    check(status == 200 and status_r == 200 and conc["disponivel"] is True, f"conciliação: {status}")
    check({k: v for k, v in conc["contagens"].items() if v} == resumo["contagens"]["apuracao"], "contagens diferem do resumo")
    status, _ = cliente.chamar("GET", "/api/v1/relatorios/dashboard/serie",
                               params={**janela, "environment": "homologacao", "baseCnpj": "00999999"})
    check(status == 404, f"dashboard real sem vínculo: {status}")
    status, _ = cliente.chamar("GET", "/dashboards")
    check(status == 200, f"/dashboards: {status}")
    print(f"05M: série 12 PAs (443,00; KPIs = drill; estágios = drill), fornecedores {len(forn['ranking'])} no ranking "
          f"(Σ + outros = total; matriz = drill), conciliação = resumo; real sem vínculo 404; /dashboards 200; "
          f"latência série {ms_serie} ms, fornecedores {ms_forn} ms, conciliação {ms_conc} ms")


def verificar_leitura(project: str, leitura: str) -> None:
    """SPEC 04E · S3: a API do projeto roda com a leitura pedida e, fora do EAV, todo lote oficial tem histórico."""
    comando = ["docker", "compose", "-p", project, "exec", "-T", "api", "printenv", "CBS_RELATORIOS_LEITURA"]
    resultado = subprocess.run(comando, capture_output=True, text=True, timeout=60, check=False)
    check(resultado.returncode == 0 and resultado.stdout.strip() == leitura, "CBS_RELATORIOS_LEITURA diferente")
    if leitura != "eav":
        pendentes = psql(project, """SELECT count(*) FROM "SourceBatch" AS b WHERE b."schemaVersion" LIKE 'rfb-%'
            AND b."origin" IN ('RFB_DEBITOS', 'RFB_CREDITOS', 'RFB_PAGAMENTOS', 'RFB_RECOLHIMENTOS')
            AND NOT EXISTS (SELECT 1 FROM "RfbArquivo" AS a WHERE a."batchId" = b."id")""")
        check(pendentes == "0", "lote oficial sem histórico tipado")
    print(f"leitura dos relatórios: {leitura}")


def run(base: str, project: str, leitura: str = "eav") -> None:
    carga.carregar(base, {})
    verificar_leitura(project, leitura)
    cliente = carga.Cliente(base)
    carga.entrar(cliente, {})
    params = {"environment": "demo", "baseCnpj": "00123456", "pa": "2026-08"}
    for visao, valores in ESPERADO.items():
        status, corpo = cliente.chamar("GET", "/api/v1/relatorios/resumo", params={**params, "visao": visao})
        check(status == 200 and isinstance(corpo, dict), f"resumo {visao}: {status}")
        check(not chaves(corpo) & PROIBIDAS, f"resumo {visao} com campo proibido")
        obtidos = {item["id"]: item["valor"] for item in corpo["indicadores"]}
        for ident, valor in valores.items():
            check(obtidos.get(ident) == valor, f"{visao}.{ident} diverge do total da 05H")
        ctx = corpo["contexto"]
        check(ctx["procedencia"]["receita"]["rotulo"] == "Simulador (demonstração)"
              and ctx["procedencia"]["receita"]["codigo"] == "SIMULADOR", "demo rotulada como Receita Federal")
        check(all(ctx["procedencia"]["receita"]["feeds"][f] for f in ("DEBITOS", "CREDITOS")), "lote por feed ausente")
        check(ctx["cobertura"]["receita"]["entrada"]["origem"] == "PERSISTIDA_NO_BANCO", "cobertura não persistida")
    print(f"resumo: {sum(map(len, ESPERADO.values()))} totais iguais aos da 05H; procedência Simulador (demo); lotes nos 2 feeds")
    status, lista = cliente.chamar("GET", "/api/v1/relatorios/documentos",
                                   params={**params, "visao": "conciliacao", "tamanho": 100})
    check(status == 200 and isinstance(lista, dict), f"documentos: {status}")
    pendentes = sum(1 for i in lista["itens"] if i["apuracao"]["status"] == "cobertura_pendente")
    status, detalhe = cliente.chamar("GET", f"/api/v1/relatorios/documentos/{lista['itens'][0]['docId']}", params=params)
    check(status == 200 and detalhe["evidencia"]["receita"]["tipo"] == "LOTE_PERSISTIDO_NO_BANCO", f"detalhe: {status}")
    check(detalhe["registrosReceita"][0]["lote"] is not None, "registro sem lote")
    print(f"documentos: {lista['total']} ({pendentes} cobertura_pendente); detalhe com lote persistido")
    verificar_05j(cliente, params)
    verificar_04e(cliente, params, leitura)
    verificar_05k(cliente, params)
    verificar_05l(cliente, params)
    verificar_05m(cliente, params)
    status, corpo = cliente.chamar("GET", "/api/v1/relatorios/resumo", params={**params, "pa": "2026-01", "visao": "creditos"})
    check(status == 404 and (corpo or {}).get("code") == "RELATORIO_ESCOPO_SEM_DADOS", f"sem dados: {status}")
    status, _ = cliente.chamar("GET", "/relatorios")
    check(status == 200, f"/relatorios: {status}")
    print("escopo sem dados: 404 RELATORIO_ESCOPO_SEM_DADOS; /relatorios 200")
    contagem = psql(project, """SELECT count(*) || '|' || count(*) FILTER (WHERE "procedencia" = 'RECEITA_FEDERAL')
        FROM "SourceBatch" WHERE "baseCnpj" IN ('00123456', '00999999')""")
    total, receita = contagem.split("|")
    check(int(total) >= 4 and total == receita, "lotes sem procedência RECEITA_FEDERAL")
    print(f"banco: {total} lote(s) do cenário, todos RECEITA_FEDERAL")
    verificar_06a(cliente, params, project)


def cnpj_sintetico(raiz: str) -> str:
    digits = [int(char) for char in raiz + "0001"]
    for weights in ([5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]):
        rest = sum(d * w for d, w in zip(digits, weights, strict=True)) % 11
        digits.append(0 if rest < 2 else 11 - rest)
    return "".join(map(str, digits))


def verificar_06a(cliente, params: dict, project: str) -> None:
    """Quem cadastra a empresa recebe OPERACAO; com vínculo, a exportação real responde 403 desligada (padrão)."""
    status, _ = cliente.chamar("POST", "/api/companies", {"cnpj": cnpj_sintetico(params["baseCnpj"]),
                                                          "legalName": "Empresa sintética do smoke"})
    check(status in (201, 409), f"cadastro da empresa sintética: {status}")
    status, me = cliente.chamar("GET", "/api/auth/me")
    check(status == 200 and {"baseCnpj": params["baseCnpj"], "papel": "OPERACAO"} in me["acessos"], "sem vínculo após cadastrar")
    for ambiente in ("homologacao", "producao"):
        status, _cab, corpo = baixar(cliente, {**params, "environment": ambiente, "visao": "creditos", "formato": "csv"})
        check(status == 403 and b"EXPORTACAO_REAL_DESLIGADA" in corpo, f"exportação real com vínculo ({ambiente}): {status}")
    status, outra = cliente.chamar("GET", "/api/v1/relatorios/resumo",
                                   params={**params, "environment": "homologacao", "baseCnpj": "00999999", "visao": "creditos"})
    check(status == 404 and (outra or {}).get("code") == "NOT_FOUND", f"raiz sem vínculo em homologação: {status}")
    trilha = psql(project, """SELECT count(*) FILTER (WHERE "acao" = 'DETALHE') || '|' ||
        count(*) FILTER (WHERE "acao" = 'EXPORTACAO') || '|' || count(*) FILTER (WHERE "acao" = 'CONCESSAO') || '|' ||
        count(*) FILTER (WHERE "acao" = 'NEGACAO_ESCOPO') FROM "AccessAudit" """)
    detalhes, exportacoes, concessoes, negacoes = map(int, trilha.split("|"))
    check(detalhes >= 1 and exportacoes >= 1 and concessoes >= 1 and negacoes >= 1, f"trilha incompleta: {trilha}")
    print(f"06A: vínculo OPERACAO ao cadastrar; exportação real 403 EXPORTACAO_REAL_DESLIGADA; raiz alheia 404; trilha"
          f" {detalhes} detalhe(s), {exportacoes} exportação(ões), {concessoes} concessão(ões), {negacoes} negação(ões)")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:18090")
    parser.add_argument("--compose-project", required=True)
    parser.add_argument("--leitura", choices=("eav", "tipado", "paridade"), default="eav",
                        help="SPEC 04E: CBS_RELATORIOS_LEITURA esperada na API do projeto")
    args = parser.parse_args()
    try:
        run(args.base, args.compose_project, args.leitura)
    except (SmokeFalhou, carga.CargaFalhou, KeyError, TypeError, IndexError) as erro:
        print(f"smoke relatórios reprovado: {erro}", file=sys.stderr)
        return 1
    print("smoke relatórios aprovado")
    return 0


if __name__ == "__main__":
    sys.exit(main())
