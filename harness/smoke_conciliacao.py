"""Smoke da conciliação de débitos pela borda nginx (SPEC 04A-2a/04A-2b/04A-2b.4). Só biblioteca padrão e dados sintéticos.

Uso: python3 harness/smoke_conciliacao.py [http://127.0.0.1:8080] [--dados-gravados | --aceite]

Cobre: POST pequeno 201, replay 200, lista com ids, detalhe 200 sem chaves proibidas, outra raiz 404, POST de ~3 MiB
201 em menos de 45 s (acima do limite padrão de 1 MiB de /api/), lista de execuções da raiz e do PA por cursor e POST
acima de 10 MiB recusado com 413 pelo nginx.
Imprime só status, tamanhos e tempos; nunca o corpo. Só aceita origem de loopback.

--dados-gravados roda, no lugar desses passos, o cenário da SPEC 04A-2b.1: débitos do simulador da Receita e um CSV SAP
sintético, gravados pelas rotas reais, conciliados por POST /api/v1/conciliacoes/dados-gravados, com o detalhe até a
linha de origem. Depois, na raiz 99900001 do simulador, a chave da Receita fora de 44 dígitos (SPEC 04A-2b.5). É opcional
porque gasta as 2 aberturas diárias de DEBITOS do simulador, que o smoke_rfb.py usa. Só em projeto Compose descartável e
novo: o cenário supõe a raiz sem lote SAP.

--aceite roda, no lugar desses passos, o roteiro dos critérios 1 e 2 da SPEC 04A: o caso A–E, o item de A repetido e C e D
sem prova de cobertura. É o único modo que imprime valores (todos sintéticos), em tabela, para o Fiscal conferir. Grava
três execuções na raiz de demonstração: use em projeto Compose descartável.
"""
import argparse
import http.client
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime

BASE_CNPJ = "00123456"
OTHER_BASE = "00999999"
PA = "2027-01"
SCOPE = {"environment": "demo", "baseCnpj": BASE_CNPJ}
USER = {"name": "Admin Sintético", "email": "admin@exemplo.test", "password": "senha-sintetica-123"}
FORBIDDEN_KEYS = {"rawRef", "arquivo", "opcoes", "nomeArquivo", "manifestSha256", "inputSha256", "runKeySha256"}
LIST_KEYS = {"runId", "evidenciaTipo", "corte", "criadoEm", "totalGrupos", "contagens"}
LIMIT_BYTES = 10 * 1024 * 1024
PA_GRAVADO = "2026-08"  # competência dos débitos que o simulador serve
# Raiz do simulador cujo débito vem com chave fora de 44 dígitos, nas origens 0 e 20.
SCOPE_FORA = {"environment": "demo", "baseCnpj": "99900001"}
PA_FORA, CHAVE_FORA = "2026-11", "SIMULADA-NFE-DEBITO-0001"
PRAZO_JOB = 600
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class SmokeFailure(Exception):
    pass


def check(condition: bool, message: str) -> None:
    if not condition:
        raise SmokeFailure(message)


def chave(numero: int) -> str:
    """Chave sintética de 44 dígitos gerada (nenhuma chave real)."""
    return f"{numero:044d}"


def item(lado: str, numero: int, valor: str, sufixo: str = "") -> dict:
    return {"itemId": f"{lado}-{numero}{sufixo}"[:128], "pa": PA, "natureza": "DEBITO", "modelo": "55", "origem": "0",
            "chave": chave(numero), "metrica": "DEBITO_APURADO", "valor": valor}


def entrada(rfb: list[dict], sap: list[dict], corte: str = "2027-02-10T12:00:00Z") -> dict:
    return {
        "evidenciaTipo": "SINTETICA_SOFTWARE",
        "manifesto": {"escopo": {"ambiente": "demo", "baseCnpj": BASE_CNPJ, "pa": PA}, "corte": corte,
                      "layout": "sap-sint-1", "regraVersao": "debito-normal-v1", "tolerancia": "0.00",
                      "agregacao": {"DEBITO_APURADO": "N1_ITENS_DISTINTOS"}},
        "rfb": rfb, "sap": sap,
        "cobertura": {"rfb": {"comprovada": True, "grupos": []}, "sap": {"comprovada": True, "grupos": []}},
    }


def pequeno() -> dict:
    """Caso A–E do PRD §4.1 com chaves geradas: 5 grupos, ponte -14.90."""
    sap = [item("sap", 1, "60.00", "-1"), item("sap", 1, "40.00", "-2"), item("sap", 2, "80.10"),
           item("sap", 3, "35.00"), item("sap", 5, "20.00")]
    rfb = [item("rfb", 1, "100.00"), item("rfb", 2, "80.00"), item("rfb", 4, "50.00"), item("rfb", 5, "20.00")]
    return entrada(rfb, sap)


def grande(alvo_bytes: int = 3 * 1024 * 1024) -> dict:
    """Pares sintéticos até ~alvo_bytes (máximo de 5000 itens por lado); itemId longo para encorpar o corpo."""
    pad = "x" * 120
    n = 5000
    codigos = {"modelo": "M" * 24, "origem": "O" * 24}
    data = entrada([{**item("rfb", k, "1.00", pad), **codigos} for k in range(1, n + 1)],
                   [{**item("sap", k, "1.00", pad), **codigos} for k in range(1, n + 1)], corte="2027-02-11T12:00:00Z")
    while len(encode(data)) > alvo_bytes and n > 100:
        n -= 250
        data["rfb"], data["sap"] = data["rfb"][:n], data["sap"][:n]
    return data


def encode(data: object) -> bytes:
    return json.dumps(data, separators=(",", ":")).encode("utf-8")


class Client:
    def __init__(self, base: str):
        parsed = urllib.parse.urlsplit(base)
        check(parsed.scheme == "http" and parsed.hostname in LOOPBACK, "origem fora de loopback")
        self.base = base.rstrip("/")
        self.host, self.port = parsed.hostname, parsed.port or 80
        self.cookie = ""

    def call(self, method: str, path: str, body: object | None = None, params: dict | None = None,
             timeout: float = 60.0, headers: dict | None = None) -> tuple[int, dict | None, float]:
        url = f"{self.base}{path}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        data = body if body is None or isinstance(body, bytes) else encode(body)
        headers = {**({"Content-Type": "application/json"} if data is not None else {}), **(headers or {})}
        if self.cookie:
            headers["Cookie"] = self.cookie
        request = urllib.request.Request(url, data=data, method=method, headers=headers)  # noqa: S310 - loopback
        started = time.monotonic()
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - loopback checado
                status, raw, set_cookie = response.status, response.read(), response.headers.get("Set-Cookie")
        except urllib.error.HTTPError as error:
            status, raw, set_cookie = error.code, error.read(), None
        elapsed = time.monotonic() - started
        if set_cookie and set_cookie.startswith("cbs_session="):
            self.cookie = set_cookie.split(";", 1)[0]
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = None
        return status, parsed, elapsed

    def oversized(self, size: int) -> int:
        """POST com Content-Length acima do limite; o nginx responde 413 sem repassar ao FastAPI."""
        connection = http.client.HTTPConnection(self.host, self.port, timeout=30)
        try:
            connection.putrequest("POST", "/api/v1/conciliacoes")
            connection.putheader("Content-Type", "application/json")
            connection.putheader("Content-Length", str(size))
            if self.cookie:
                connection.putheader("Cookie", self.cookie)
            connection.endheaders()
            chunk = b" " * 65536
            sent = 0
            try:
                while sent < size:
                    piece = chunk[: min(len(chunk), size - sent)]
                    connection.send(piece)
                    sent += len(piece)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return connection.getresponse().status
        finally:
            connection.close()


def keys(value: object) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in keys(v)}
    return set()


def login(client: Client) -> None:
    status, _, _ = client.call("POST", "/api/auth/register", USER)
    if status != 201:
        status, _, _ = client.call("POST", "/api/auth/login", {"email": USER["email"], "password": USER["password"]})
    check(status == 200 or status == 201, f"sessão sintética: {status}")
    check(bool(client.cookie), "sessão sem cookie")


def entrar(base: str) -> Client:
    client = Client(base)
    status, ready, _ = client.call("GET", "/api/ready")
    check(status == 200 and ready == {"status": "ready"}, f"ready: {status}")
    login(client)
    return client


def conferir_lista(client: Client, pa: str, esperados: dict[str, str]) -> None:
    """GET /api/v1/conciliacoes: percorre as páginas de 1 item até achar os runs esperados (id -> tipo da evidência)."""
    rota, escopo = "/api/v1/conciliacoes", {**SCOPE, "pa": pa}
    vistos: dict[str, str] = {}
    datas: list[datetime] = []
    cursor = None
    for _ in range(50):
        status, page, _ = client.call("GET", rota, params={**escopo, "limit": 1, **({"cursor": cursor} if cursor else {})})
        check(status == 200 and page["aprovacaoFiscal"] == "NAO_APROVADA", f"lista de execuções: {status}")
        for entry in page["itens"]:
            check(set(entry) == LIST_KEYS and entry["runId"] not in vistos, "item da lista")
            vistos[entry["runId"]] = entry["evidenciaTipo"]
            datas.append(datetime.fromisoformat(entry["criadoEm"]))
        if page["proximoCursor"] is None or esperados.keys() <= vistos.keys():
            break
        cursor = page["proximoCursor"]
    check(esperados.items() <= vistos.items(), "lista sem as execuções criadas")
    check(datas == sorted(datas, reverse=True), "lista fora de ordem")
    if cursor:
        status, body, _ = client.call("GET", rota, params={**escopo, "pa": "2020-01", "cursor": cursor})
        check(status == 400 and body["code"] == "CURSOR_INVALID", f"cursor em outro PA: {status}")
    status, page, _ = client.call("GET", rota, params={**escopo, "baseCnpj": OTHER_BASE})
    check(status == 200 and page["itens"] == [] and page["proximoCursor"] is None, f"lista de outra raiz: {status}")
    print(f"lista de execuções: 200, {len(vistos)} lidas; outra raiz vazia")


def esperar(client: Client, path: str, pronto, escopo: dict = SCOPE) -> dict:
    prazo = time.monotonic() + PRAZO_JOB
    while time.monotonic() < prazo:
        status, body, _ = client.call("GET", path, params=escopo)
        check(status == 200, f"espera: {status}")
        if pronto(body):
            return body
        time.sleep(3)
    raise SmokeFailure("prazo do smoke esgotado sem desfecho")


def chave_nfe(sufixo: str) -> str:
    """Chave sintética de 44 dígitos da raiz de demonstração, modelo 55, como no simulador."""
    return f"352701{BASE_CNPJ}00010055001000000{sufixo}"


def gravar_receita(client: Client, escopo: dict = SCOPE) -> None:
    status, body, _ = client.call("POST", "/api/v1/sincronizacoes", {**escopo, "feed": "DEBITOS"},
                                  headers={"Idempotency-Key": f"smoke-gravados-{uuid.uuid4()}"})
    check(status == 202, f"solicitação à Receita simulada: {status}")
    final = esperar(client, f"/api/v1/sincronizacoes/{body['jobId']}",
                    lambda b: b["job"]["state"] in ("SUCCEEDED", "FAILED"), escopo)
    check(final["job"]["state"] == "SUCCEEDED", "job da Receita simulada")


def gravar_sap(client: Client, linhas: list[tuple[str, str]]) -> None:
    csv = "cnpj_base;competencia;chave;cbs_valor\n" + "".join(
        f"{BASE_CNPJ};{PA_GRAVADO};{chave_};{valor}\n" for chave_, valor in linhas)
    contexto = {**SCOPE, "layoutVersion": "sap-sint-1", "localidade": "pt-BR", "linhaCabecalho": 1, "separador": ";",
                "mapeamento": {"cnpj_base": "cnpj_base", "competencia": "competencia", "chave_documento": "chave",
                               "valor": "cbs_valor"}}
    limite = f"smoke{uuid.uuid4().hex}"
    corpo = (f'--{limite}\r\nContent-Disposition: form-data; name="contexto"\r\n\r\n{json.dumps(contexto)}\r\n'
             f'--{limite}\r\nContent-Disposition: form-data; name="arquivo"; filename="saidas.csv"\r\n'
             f"Content-Type: text/csv\r\n\r\n{csv}\r\n--{limite}--\r\n").encode()
    status, body, _ = client.call("POST", "/api/v1/importacoes", corpo,
                                  headers={"Content-Type": f"multipart/form-data; boundary={limite}"})
    check(status == 202, f"envio SAP: {status}")
    importacao = f"/api/v1/importacoes/{body['importId']}"
    previa = esperar(client, f"{importacao}/previa", lambda b: b["situacao"] != "PROCESSANDO")
    check(previa["podeConfirmar"] is True, f"prévia SAP: {previa['situacao']}")
    status, _, _ = client.call("POST", f"{importacao}/confirmacoes", {
        "versaoPrevia": previa["versaoPrevia"], "baseVersao": None, "modo": "SUBSTITUI",
        "controles": {"linhas": previa["contagens"]["aptas"], "totais": previa["totais"]},
        "abrangencia": {"competencias": [PA_GRAVADO], "filiais": "TODAS"},
    }, params=SCOPE, headers={"Idempotency-Key": f"smoke-gravados-{uuid.uuid4()}"})
    check(status == 201, f"confirmação SAP: {status}")


def agora(client: Client) -> datetime:
    """Relógio do servidor (cabeçalho Date, em segundos): o da VM do Docker pode estar atrás do relógio do host."""
    with urllib.request.urlopen(f"{client.base}/", timeout=30) as response:
        return parsedate_to_datetime(response.headers["Date"])


def iso(instante: datetime) -> str:
    return instante.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def run_gravados(base: str) -> None:
    client = entrar(base)
    rota = "/api/v1/conciliacoes/dados-gravados"
    pedido = {**SCOPE, "pa": PA_GRAVADO, "corte": iso(agora(client))}
    status, body, _ = client.call("POST", rota, pedido)
    check(status == 422 and body["code"] == "SEM_DADOS", f"escopo sem dados: {status}")
    print(f"escopo sem dados: {status} SEM_DADOS")

    gravar_receita(client)
    # 70,00 = igual; 380,00 x 377,80 = divergente; 85,20 só na Receita; 100,00 com duas linhas SAP; última só no SAP.
    igual, diferente, repetida, so_sap = (chave_nfe(s) for s in (
        "2011700002010", "2021700002020", "2051700002050", "2991700002990"))
    gravar_sap(client, [(igual, "70,00"), (diferente, "380,00"), (repetida, "40,00"), (repetida, "60,00"),
                        (so_sap, "12,34")])
    print("fatos gravados: Receita simulada e CSV SAP sintético")

    time.sleep(2)
    pedido["corte"] = iso(agora(client))
    status, criado, elapsed = client.call("POST", rota, pedido)
    check(status == 201, f"POST dados gravados: {status} {(criado or {}).get('code')}")
    check(criado["aprovacaoFiscal"] == "NAO_APROVADA" and criado["evidencia"]["tipo"] == "DADOS_GRAVADOS"
          and criado["evidencia"]["coberturaOrigem"] == "DERIVADA" and criado["ponte"]["fecha"] is True, "resumo")
    print(f"POST dados gravados: {status} ({elapsed * 1000:.0f} ms)")
    status, de_novo, _ = client.call("POST", rota, pedido)
    check(status == 200 and de_novo["runId"] == criado["runId"] and de_novo["created"] is False, f"repetição: {status}")
    print(f"repetição: {status}, mesmo run")
    conferir_lista(client, PA_GRAVADO, {criado["runId"]: "DADOS_GRAVADOS"})

    status, pagina, _ = client.call("GET", f"/api/v1/conciliacoes/{criado['runId']}/resultados",
                                    params={**SCOPE, "limit": 500})
    check(status == 200, f"lista: {status}")
    vistos = {item_["identidade"]["chave"]: item_ for item_ in pagina["itens"]}
    esperado = {igual: ("CONCILIADO", "0.00", None), diferente: ("DIVERGENTE", "2.20", None),
                chave_nfe("2031700002030"): ("COBERTURA_PENDENTE", None, "RFB"), repetida: ("AMBIGUO", None, None),
                so_sap: ("COBERTURA_PENDENTE", None, "SAP")}
    check({c: (i["status"], i["delta"], i["ladoObservado"]) for c, i in vistos.items()} == esperado,
          f"situações: {sorted((i['status'], i['delta'], i['ladoObservado']) for i in vistos.values())}")
    print(f"situações: {len(vistos)} grupos como esperado, delta em SAP menos Receita")

    status, detalhe, _ = client.call("GET", f"/api/v1/resultados/{vistos[diferente]['id']}", params=SCOPE)
    check(status == 200 and detalhe["rastreabilidade"] == "PONTEIRO_PERSISTIDO", f"detalhe: {status}")
    check(not keys(detalhe) & FORBIDDEN_KEYS, "detalhe com chaves proibidas")
    [linha], [registro] = detalhe["linhasSap"], detalhe["linhasRfb"]
    check(linha["importId"] and (linha["ordinal"], linha["line"]) == (2, 3), "linha do arquivo SAP")
    check(registro["batchId"] and (registro["sourcePointer"] or "").startswith("/"), "ponteiro do arquivo da Receita")
    print(f"detalhe: {status}, linha SAP e ponteiro da Receita resolvidos")

    status, outra, _ = client.call("GET", f"/api/v1/resultados/{vistos[diferente]['id']}",
                                   params={"environment": "demo", "baseCnpj": OTHER_BASE})
    check(status == 404 and outra["code"] == "RESULTADO_NAO_ENCONTRADO", f"outra raiz: {status}")
    print(f"outra raiz: {status}")
    futuro = {**pedido, "corte": iso(agora(client) + timedelta(days=1))}
    status, body, _ = client.call("POST", rota, futuro)
    check(status == 422 and body["code"] == "CORTE_NO_FUTURO", f"corte no futuro: {status}")
    print(f"corte no futuro: {status}")
    conferir_chave_fora(client, rota)


def conferir_chave_fora(client: Client, rota: str) -> None:
    """SPEC 04A-2b.5: chave da Receita fora de 44 dígitos vira grupo NAO_COMPARAVEL, com valor e linha de origem."""
    gravar_receita(client, SCOPE_FORA)
    time.sleep(2)
    pedido = {**SCOPE_FORA, "pa": PA_FORA, "corte": iso(agora(client))}
    status, criado, _ = client.call("POST", rota, pedido)
    check(status == 201, f"POST com chave fora de 44: {status} {(criado or {}).get('code')}")
    ponte = criado["ponte"]
    check(criado["contagens"]["porStatus"]["NAO_COMPARAVEL"] == criado["totalGrupos"] == 2, "contagem não comparável")
    check((ponte["totalRfb"], ponte["fecha"]) == ("0.00", True), "totais da comparação")
    check([(b["status"], b["grupos"], b["somaItensRfb"]) for b in ponte["naoElegiveis"]]
          == [("NAO_COMPARAVEL", 2, "1234.56")], "valor fora da comparação")
    status, de_novo, _ = client.call("POST", rota, pedido)
    check(status == 200 and de_novo["runId"] == criado["runId"], f"repetição com chave fora de 44: {status}")
    status, pagina, _ = client.call("GET", f"/api/v1/conciliacoes/{criado['runId']}/resultados",
                                    params={**SCOPE_FORA, "limit": 500})
    check(status == 200, f"lista com chave fora de 44: {status}")
    vistos = {(i["identidade"]["chave"], i["identidade"]["origem"], i["motivo"], i["rfb"]) for i in pagina["itens"]}
    check(vistos == {(CHAVE_FORA, "0", "CHAVE_FORA_DO_FORMATO_44", "1234.56"),
                     (CHAVE_FORA, "20", "CHAVE_FORA_DO_FORMATO_44", "0.00")}, "grupos com chave fora de 44")
    alvo = f"/api/v1/resultados/{pagina['itens'][0]['id']}"
    status, detalhe, _ = client.call("GET", alvo, params=SCOPE_FORA)
    check(status == 200 and (detalhe["linhasRfb"][0]["sourcePointer"] or "").startswith("/"),
          f"ponteiro da chave fora de 44: {status}")
    status, _, _ = client.call("GET", alvo, params=SCOPE)
    check(status == 404, f"chave fora de 44 em outra raiz: {status}")
    print("chave fora de 44 dígitos: 201, 2 grupos não comparáveis, valor fora dos totais e ponteiro resolvido")


# ---- Roteiro de aceite (SPEC 04A, critérios 1 e 2) ----

ROTULOS = {chave(numero): letra for numero, letra in enumerate("ABCDE", start=1)}
CAMPOS_LINHA = ("sap", "rfb", "delta", "efeitoPonte", "status", "motivo")
CAMPOS_PONTE = ("totalSap", "totalRfb", "diferencaTotais", "somaDeltasPares", "somaSoSap", "somaSoReceita",
                "ponteCalculada")
CAMPOS_CONTAGEM = ("grupos", "pares", "conciliados", "divergentes", "unilaterais")
CAMPOS_FORA = ("status", "grupos", "itensSap", "itensRfb", "somaItensSap", "somaItensRfb")


def item_de_a_repetido() -> dict:
    data = pequeno()
    data["sap"].append(dict(data["sap"][0]))
    return data


def sem_cobertura_em_c_e_d() -> dict:
    data = pequeno()
    alvo = [next(i for i in data["sap"] if i["chave"] == chave(3)), next(i for i in data["rfb"] if i["chave"] == chave(4))]
    grupos = [{"identidade": {k: v for k, v in i.items() if k not in ("itemId", "valor")}, "comprovada": False}
              for i in alvo]
    data["cobertura"] = {lado: {"comprovada": True, "grupos": grupos} for lado in ("rfb", "sap")}
    return data


# Valores esperados escritos à mão, a partir da SPEC. Se a API divergir, o roteiro falha; não ajuste aqui sem decisão.
LINHA_A = ("100.00", "100.00", "0.00", "0.00", "CONCILIADO", None)
LINHA_B = ("80.10", "80.00", "0.10", "0.10", "DIVERGENTE", None)
LINHA_C = ("35.00", None, None, "35.00", "SO_SAP", None)
LINHA_D = (None, "50.00", None, "-50.00", "SO_RECEITA", None)
LINHA_E = ("20.00", "20.00", "0.00", "0.00", "CONCILIADO", None)
PENDENTE = ("COBERTURA_PENDENTE", "COBERTURA_NAO_COMPROVADA")
CENARIOS_ACEITE = (
    {"titulo": "Cenário 1 · caso A–E", "entrada": pequeno, "nota": None,
     "linhas": {"A": LINHA_A, "B": LINHA_B, "C": LINHA_C, "D": LINHA_D, "E": LINHA_E},
     "contagens": (5, 3, 2, 1, 2),
     "ponte": ("235.10", "250.00", "-14.90", "0.10", "35.00", "-50.00", "-14.90"), "fora": []},
    {"titulo": "Cenário 2 · o mesmo item de A enviado duas vezes (mesmo itemId)", "entrada": item_de_a_repetido,
     "nota": "A saiu da comparação e a ponte continua -14,90 porque a diferença de A no cenário 1 era zero.",
     "linhas": {"A": (None, "100.00", None, None, "AMBIGUO", "ITEM_REPETIDO"), "B": LINHA_B, "C": LINHA_C,
                "D": LINHA_D, "E": LINHA_E},
     "contagens": (5, 2, 1, 1, 2),
     "ponte": ("135.10", "150.00", "-14.90", "0.10", "35.00", "-50.00", "-14.90"),
     "fora": [("AMBIGUO", 1, 3, 1, "160.00", "100.00")]},
    {"titulo": "Cenário 3 · C e D sem prova de cobertura", "entrada": sem_cobertura_em_c_e_d, "nota": None,
     "linhas": {"A": LINHA_A, "B": LINHA_B, "C": ("35.00", None, None, None, *PENDENTE),
                "D": (None, "50.00", None, None, *PENDENTE), "E": LINHA_E},
     "contagens": (5, 3, 2, 1, 0),
     "ponte": ("200.10", "200.00", "0.10", "0.10", "0.00", "0.00", "0.10"),
     "fora": [("COBERTURA_PENDENTE", 2, 1, 1, "35.00", "50.00")]},
)


def conferir_aceite(cenario: dict, pagina: dict) -> None:
    """Compara a resposta de /resultados com os literais do cenário. Pura: sem rede nem impressão."""
    titulo, ponte = cenario["titulo"], pagina["ponte"]
    linhas = [(ROTULOS.get(i["identidade"]["chave"]), tuple(i[c] for c in CAMPOS_LINHA)) for i in pagina["itens"]]
    check(linhas == list(cenario["linhas"].items()), f"{titulo}: linhas {linhas}")
    contagens = tuple(pagina["contagens"][c] for c in CAMPOS_CONTAGEM)
    check(contagens == cenario["contagens"], f"{titulo}: contagens {contagens}")
    totais = tuple(ponte[c] for c in CAMPOS_PONTE)
    check(totais == cenario["ponte"] and ponte["fecha"] is True, f"{titulo}: ponte {totais}, fecha {ponte['fecha']}")
    fora = [tuple(bloco[c] for c in CAMPOS_FORA) for bloco in ponte["naoElegiveis"]]
    check(fora == cenario["fora"], f"{titulo}: fora da comparação {fora}")
    check(pagina["aprovacaoFiscal"] == "NAO_APROVADA", f"{titulo}: aprovação fiscal")


def reais(valor: str | None, sinal: bool = False) -> str:
    if valor is None:
        return "—"
    return ("+" if sinal and valor != "0.00" and not valor.startswith("-") else "") + valor.replace(".", ",")


def imprimir_aceite(titulo: str, nota: str | None, pagina: dict) -> None:
    """Tabela e rodapé só com o que a API respondeu."""
    ponte, contagens = pagina["ponte"], pagina["contagens"]
    tabela = [("Item", "SAP", "Receita", "Delta SAP−Receita", "Efeito na ponte", "Situação", "Motivo")]
    tabela += [(ROTULOS[i["identidade"]["chave"]], reais(i["sap"]), reais(i["rfb"]), reais(i["delta"], True),
                reais(i["efeitoPonte"], True), i["status"], i["motivo"] or "—") for i in pagina["itens"]]
    larguras = [max(len(linha[n]) for linha in tabela) for n in range(len(tabela[0]))]
    print(f"\n{titulo}\n")
    for posicao, linha in enumerate(tabela):
        print("  ".join(texto.rjust(largura) if 1 <= n <= 4 else texto.ljust(largura)
                        for n, (texto, largura) in enumerate(zip(linha, larguras, strict=True))).rstrip())
        if posicao == 0:
            print("  ".join("-" * largura for largura in larguras))
    print()
    for i in pagina["itens"]:
        partes = i["composicao"]["sap"]
        if len(partes) > 1:
            print(f"Itens SAP de {ROTULOS[i['identidade']['chave']]}: "
                  + "; ".join(f"{parte['itemId']} = {reais(parte['valor'])}" for parte in partes))
    print("Contagens: " + ", ".join(f"{contagens[c]} {c}" for c in CAMPOS_CONTAGEM))
    print(f"Totais comparados: SAP {reais(ponte['totalSap'])}; Receita {reais(ponte['totalRfb'])}; "
          f"diferença {reais(ponte['diferencaTotais'], True)}")
    print(f"Ponte: {reais(ponte['somaDeltasPares'], True)} (pares) {reais(ponte['somaSoSap'], True)} (só SAP) "
          f"{reais(ponte['somaSoReceita'], True)} (só Receita) = {reais(ponte['ponteCalculada'], True)}; "
          f"{'fecha' if ponte['fecha'] else 'NÃO fecha'} com a diferença dos totais")
    for bloco in ponte["naoElegiveis"]:
        print(f"Fora da comparação ({bloco['status']}, {bloco['grupos']} grupo(s)): "
              f"SAP {reais(bloco['somaItensSap'])} em {bloco['itensSap']} item(ns); "
              f"Receita {reais(bloco['somaItensRfb'])} em {bloco['itensRfb']} item(ns)")
    if not ponte["naoElegiveis"]:
        print("Fora da comparação: nenhum valor")
    if nota:
        print(f"Observação: {nota}")


def run_aceite(base: str) -> None:
    client = entrar(base)
    print("Roteiro de aceite da SPEC 04A, critérios 1 e 2. Dados sintéticos; sem aprovação fiscal.")
    for cenario in CENARIOS_ACEITE:
        titulo = cenario["titulo"]
        status, criado, _ = client.call("POST", "/api/v1/conciliacoes", cenario["entrada"]())
        check(status in (201, 200), f"{titulo}: POST {status}")
        status, pagina, _ = client.call("GET", f"/api/v1/conciliacoes/{criado['runId']}/resultados",
                                        params={**SCOPE, "limit": 500})
        check(status == 200, f"{titulo}: resultados {status}")
        conferir_aceite(cenario, pagina)
        imprimir_aceite(titulo, cenario["nota"], pagina)
    print("\nOs três cenários bateram com os valores esperados da SPEC.")


def run(base: str) -> None:
    client = entrar(base)

    small = pequeno()
    status, created, elapsed = client.call("POST", "/api/v1/conciliacoes", small)
    check(status in (201, 200), f"POST pequeno: {status}")
    print(f"POST pequeno: {status} ({len(encode(small))} B, {elapsed * 1000:.0f} ms)")
    check(created["aprovacaoFiscal"] == "NAO_APROVADA" and created["ponte"]["ponteCalculada"] == "-14.90",
          "resumo A–E")
    status, again, _ = client.call("POST", "/api/v1/conciliacoes", small)
    check(status == 200 and again["runId"] == created["runId"] and again["created"] is False, f"replay: {status}")
    print(f"replay: {status}")

    run_id = created["runId"]
    status, page, _ = client.call("GET", f"/api/v1/conciliacoes/{run_id}/resultados", params={**SCOPE, "limit": 500})
    check(status == 200 and len(page["itens"]) == 5, f"lista: {status}")
    ids = [entry["id"] for entry in page["itens"]]
    check(len(set(ids)) == 5 and all(len(value) == 36 for value in ids), "ids públicos")
    print(f"lista: {status} ({len(ids)} ids)")

    so_sap = next(entry for entry in page["itens"] if entry["status"] == "SO_SAP")
    status, detail, _ = client.call("GET", f"/api/v1/resultados/{so_sap['id']}", params=SCOPE)
    check(status == 200, f"detalhe: {status}")
    leaked = keys(detail) & FORBIDDEN_KEYS
    check(not leaked, f"detalhe com chaves proibidas: {sorted(leaked)}")
    check(detail["rfb"] is None and detail["linhasRfb"] == [] and detail["rastreabilidade"] == "ITEM_ID_INJETADO",
          "detalhe SO_SAP")
    check(detail["runId"] == run_id and detail["aprovacaoFiscal"] == "NAO_APROVADA", "detalhe do run")
    print(f"detalhe: {status} (sem chaves proibidas)")

    status, other, _ = client.call("GET", f"/api/v1/resultados/{so_sap['id']}",
                                   params={"environment": "demo", "baseCnpj": OTHER_BASE})
    check(status == 404 and other["code"] == "RESULTADO_NAO_ENCONTRADO", f"outra raiz: {status}")
    print(f"outra raiz: {status}")

    big = grande()
    size = len(encode(big))
    status, created_big, elapsed = client.call("POST", "/api/v1/conciliacoes", big, timeout=60)
    check(status in (201, 200), f"POST ~3 MiB: {status}")
    check(elapsed < 45, f"POST ~3 MiB em {elapsed:.1f}s")
    check(created_big["totalGrupos"] == len(big["rfb"]), "grupos do POST grande")
    print(f"POST grande: {status} ({size / 1024 / 1024:.2f} MiB, {len(big['rfb'])} itens por lado, {elapsed:.2f}s)")

    conferir_lista(client, PA, {run_id: "SINTETICA_SOFTWARE", created_big["runId"]: "SINTETICA_SOFTWARE"})

    status = client.oversized(LIMIT_BYTES + 512 * 1024)
    check(status == 413, f"POST acima de 10 MiB: {status}")
    print(f"POST acima do limite: {status}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Smoke da conciliação de débitos (dados sintéticos, loopback)")
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:8080")
    modo = parser.add_mutually_exclusive_group()
    modo.add_argument("--dados-gravados", action="store_true", help="cenário da SPEC 04A-2b.1, em projeto descartável")
    modo.add_argument("--aceite", action="store_true", help="roteiro de aceite da SPEC 04A, em projeto descartável")
    args = parser.parse_args()
    try:
        (run_gravados if args.dados_gravados else run_aceite if args.aceite else run)(args.base)
    except SmokeFailure as error:
        print(f"FALHA: {error}", file=sys.stderr)
        return 1
    print("smoke conciliação: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
