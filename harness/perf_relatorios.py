"""Medição dos relatórios em volume (SPEC 06H · F0). Só biblioteca padrão; rodar em projeto Docker DESCARTÁVEL.

Uso (o projeto já de pé, com `compose.yaml` e a porta web em loopback):
  CBS_WEB_PORT=18106 docker compose -p cbs-perf-06h -f compose.yaml up -d --build --wait
  python3 harness/perf_relatorios.py http://127.0.0.1:18106 --compose-project cbs-perf-06h
  docker compose -p cbs-perf-06h -f compose.yaml down -v

Carga: volume SINTÉTICO direto no banco do projeto (`apps/persistence/test/fixtures/carga-volume.mjs`, dentro do
container da persistência): débitos e créditos com o mesmo número de documentos por PA, no histórico tipado e como
fatos EAV, nas raízes sintéticas 96xxxxxx (um PA por tamanho) e 97xxxxxx (dashboards, 6 PAs). Medição pelo nginx
(ponta a ponta), para cada leitura (`CBS_RELATORIOS_LEITURA`, a API é recriada a cada troca): `/resumo` frio (primeira
leitura do escopo no processo) e aquecido (P50/P95), `/documentos` (50 linhas), exportação CSV da visão Débitos com
`/api/health` sondado durante a geração, RSS e pico de RSS da API, `/dashboard/serie` (6 PAs) e a expulsão do
`/resumo` do cache pelos dashboards (hipótese 4).

Recusa o projeto `cbs-local` e origem fora de loopback. Imprime só tamanhos, status, códigos e tempos; nunca corpo,
CNPJ, chave ou valor.
"""
import argparse
import json
import re
import statistics
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Self

ROOT = Path(__file__).resolve().parents[1]
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
PROTEGIDOS = {"cbs-local"}
PA = "2026-06"
PAS_DASHBOARD = ("2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06")
USUARIO = {"name": "Admin Sintético", "email": "admin@exemplo.test", "password": "senha-sintetica-123"}


class MedicaoFalhou(Exception):
    pass


def check(cond: bool, msg: str) -> None:
    if not cond:
        raise MedicaoFalhou(msg)


@dataclass
class Resposta:
    status: int
    segundos: float
    corpo: bytes = b""
    codigo: str | None = None


class Cliente:
    def __init__(self, base: str):
        partes = urllib.parse.urlsplit(base)
        check(partes.scheme == "http" and partes.hostname in LOOPBACK, "origem fora de loopback recusada")
        self.base = base.rstrip("/")
        self.cookie = ""

    def pedir(self, metodo: str, caminho: str, params: dict | None = None, corpo: dict | None = None,
              timeout: float = 60) -> Resposta:
        url = f"{self.base}{caminho}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        dados = None if corpo is None else json.dumps(corpo).encode()
        headers = {"Content-Type": "application/json"} if dados is not None else {}
        if self.cookie:
            headers["Cookie"] = self.cookie
        inicio = time.monotonic()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=dados, method=metodo, headers=headers),
                                        timeout=timeout) as resposta:
                bruto, status = resposta.read(), resposta.status
                cookie = resposta.headers.get("Set-Cookie")
        except urllib.error.HTTPError as erro:
            bruto, status, cookie = erro.read(), erro.code, None
        except (TimeoutError, urllib.error.URLError, ConnectionError):
            return Resposta(0, time.monotonic() - inicio, codigo="SEM_RESPOSTA")
        segundos = time.monotonic() - inicio
        if cookie and cookie.startswith("cbs_session="):
            self.cookie = cookie.split(";", 1)[0]
        codigo = None
        if status >= 400:
            try:
                codigo = json.loads(bruto).get("code")
            except (ValueError, AttributeError):
                codigo = "NAO_JSON"  # ex.: 504 do nginx (HTML)
        return Resposta(status, segundos, bruto, codigo)

    def entrar(self) -> None:
        resposta = self.pedir("POST", "/api/auth/login", corpo={"email": USUARIO["email"], "password": USUARIO["password"]})
        if resposta.status != 200:
            resposta = self.pedir("POST", "/api/auth/register", corpo=USUARIO)
        check(resposta.status in (200, 201) and bool(self.cookie), f"sessão não aberta ({resposta.status})")


class Projeto:
    def __init__(self, nome: str, arquivos: list[str]):
        check(nome not in PROTEGIDOS and re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,40}", nome) is not None,
              "projeto protegido ou inválido (use um projeto descartável)")
        self.nome = nome
        self.arquivos = arquivos

    def compose(self, *args: str, env: dict | None = None, timeout: float = 900) -> str:
        comando = ["docker", "compose", "-p", self.nome]
        for arquivo in self.arquivos:
            comando += ["-f", arquivo]
        resultado = subprocess.run([*comando, *args], capture_output=True, text=True, timeout=timeout, check=False,
                                   cwd=ROOT, env=None if env is None else {**__import__("os").environ, **env})
        check(resultado.returncode == 0, f"docker compose {args[0]}: saída {resultado.returncode}")
        return resultado.stdout

    def psql(self, sql: str) -> str:
        return self.compose("exec", "-T", "db", "psql", "-U", "cbs", "-d", "cbs", "-At", "-c", sql, timeout=120).strip()

    def raiz_do_tamanho(self, faixa: str, documentos: int, usadas: set[str]) -> str:
        """Raiz sintética (faixa 96 ou 97) que já tem exatamente `documentos` débitos por PA; senão a próxima livre.
        Assim um tamanho medido de novo reaproveita a carga, em qualquer ordem de `--tamanhos`."""
        achada = self.psql(f"""SELECT min("baseCnpj") FROM (SELECT "baseCnpj", "pa" FROM "RfbDebitoVersao"
            WHERE "baseCnpj" LIKE '{faixa}%' GROUP BY 1, 2 HAVING count(*) = {int(documentos)}) AS t""")
        if achada and achada not in usadas:
            return achada
        ocupadas = set(self.psql(f"""SELECT DISTINCT "baseCnpj" FROM "SourceBatch" WHERE "baseCnpj" LIKE '{faixa}%'"""
                                 ).split()) | usadas
        return next(raiz for n in range(1, 999999) if (raiz := f"{faixa}{n:06d}") not in ocupadas)

    def carregar(self, raiz: str, pa: str, documentos: int, marca: str = "") -> str:
        ja = self.psql(f"""SELECT count(*) FROM "RfbDebitoVersao" WHERE "baseCnpj" = '{raiz}' AND "pa" = '{pa}'""")
        if ja != "0":
            return "já carregado"
        saida = self.compose("exec", "-T", "persistence", "node", "apps/persistence/test/fixtures/carga-volume.mjs",
                             raiz, pa, str(documentos), "eav", *((marca,) if marca else ()), timeout=3600)
        return saida.strip().splitlines()[-1]

    def leitura(self, modo: str) -> None:
        """Recria a API com a leitura pedida e reinicia o nginx (que resolve o endereço da API na partida)."""
        self.compose("up", "-d", "--no-deps", "--force-recreate", "--wait", "api", env={"CBS_RELATORIOS_LEITURA": modo})
        atual = self.compose("exec", "-T", "api", "printenv", "CBS_RELATORIOS_LEITURA").strip()
        check(atual == modo, "CBS_RELATORIOS_LEITURA diferente")
        self.compose("restart", "web")

    def rss(self) -> tuple[int, int]:
        """(VmRSS, VmHWM) do processo da API em MiB."""
        status = self.compose("exec", "-T", "api", "cat", "/proc/1/status")
        valores = {k: int(v.split()[0]) // 1024 for k, v in re.findall(r"^(VmRSS|VmHWM):\s+(.+)$", status, re.MULTILINE)}
        return valores.get("VmRSS", -1), valores.get("VmHWM", -1)

    def linhas_exportacao(self) -> list[str]:
        """Linhas `relatorio_exportacao` do log da API (só resultado, formato, contagem e duração)."""
        return [linha for linha in self.compose("logs", "--no-color", "api").splitlines()
                if "relatorio_exportacao" in linha]

    def duracao_exportacao(self, antes: int, prazo: float) -> str:
        """Espera a linha de log DESTA exportação (o nginx pode ter desistido antes do fim) e devolve o resultado e a
        duração no servidor."""
        limite = time.monotonic() + prazo
        while len(linhas := self.linhas_exportacao()) <= antes:
            if time.monotonic() > limite:
                return "sem linha no prazo"
            time.sleep(2)
        achado = re.search(r"resultado=(\S+) formato=\S+ documentos=(\d+) duracao_ms=(\d+)", linhas[antes])
        return "-" if achado is None else f"{achado.group(1)} {achado.group(2)} docs {int(achado.group(3)) / 1000:.1f}s"


def pct(valores: list[float], p: float) -> float:
    if len(valores) == 1:
        return valores[0]
    return statistics.quantiles(valores, n=100, method="inclusive")[int(p) - 1]


def fmt(segundos: float) -> str:
    return f"{segundos * 1000:.0f} ms" if segundos < 1 else f"{segundos:.2f} s"


def cod(resposta: Resposta) -> str:
    return str(resposta.status) + (f" {resposta.codigo}" if resposta.codigo else "")


@dataclass
class Sonda:
    """`/api/health` pelo nginx a cada 250 ms enquanto a exportação ou o `/resumo` frio roda."""

    cliente: Cliente
    latencias: list[float] = field(default_factory=list)
    falhas: int = 0
    _parar: threading.Event = field(default_factory=threading.Event)

    def __enter__(self) -> Self:
        self._thread = threading.Thread(target=self._rodar, daemon=True)
        self._thread.start()
        return self

    def _rodar(self) -> None:
        sonda = Cliente(self.cliente.base)
        while not self._parar.is_set():
            resposta = sonda.pedir("GET", "/api/health", timeout=30)
            self.latencias.append(resposta.segundos)
            if resposta.status != 200:
                self.falhas += 1
            self._parar.wait(0.25)

    def __exit__(self, *_exc) -> None:
        self._parar.set()
        self._thread.join(timeout=35)

    def texto(self) -> str:
        return f"máx {fmt(max(self.latencias or [0.0]))} · {self.falhas} falha(s) em {len(self.latencias)}"


def medir_escopo(projeto: Projeto, cliente: Cliente, raiz: str, repeticoes: int, exportar: bool,
                 timeout_exportacao: float, so_exportacao: bool = False) -> dict:
    params = {"environment": "demo", "baseCnpj": raiz, "pa": PA}
    resumo = {**params, "visao": "debitos"}
    if so_exportacao:
        frio, linha = Resposta(0, 0.0, codigo="NAO_MEDIDO"), {"resumo_frio": "-", "health_frio": "-"}
    else:
        with Sonda(cliente) as sonda_frio:
            frio = cliente.pedir("GET", "/api/v1/relatorios/resumo", resumo)
        linha = {"resumo_frio": f"{cod(frio)} {fmt(frio.segundos)}", "health_frio": sonda_frio.texto()}
    if frio.status == 200:
        quentes = [cliente.pedir("GET", "/api/v1/relatorios/resumo", resumo) for _ in range(repeticoes)]
        tempos = [r.segundos for r in quentes]
        linha["resumo_quente"] = (f"{'/'.join(sorted({cod(r) for r in quentes}))} P50 {fmt(pct(tempos, 50))}"
                                  f" · P95 {fmt(pct(tempos, 95))}")
        creditos = [cliente.pedir("GET", "/api/v1/relatorios/resumo", {**params, "visao": "creditos"})
                    for _ in range(repeticoes)]
        tempos = [r.segundos for r in creditos]
        linha["resumo_quente"] += (f"; créditos {'/'.join(sorted({cod(r) for r in creditos}))} P50 {fmt(pct(tempos, 50))}"
                                   f" · P95 {fmt(pct(tempos, 95))}")
        docs = [cliente.pedir("GET", "/api/v1/relatorios/documentos", {**resumo, "tamanho": 50})
                for _ in range(repeticoes)]
        tempos = [r.segundos for r in docs]
        estados = "/".join(sorted({cod(r) for r in docs}))
        linha["documentos"] = f"{estados} P50 {fmt(pct(tempos, 50))} · P95 {fmt(pct(tempos, 95))}"
        linha["total"] = str(json.loads(docs[0].corpo).get("total")) if docs[0].status == 200 else "-"
    else:
        linha["resumo_quente"] = linha["documentos"] = linha["total"] = "-"
    if exportar:
        antes = len(projeto.linhas_exportacao())
        with Sonda(cliente) as sonda:
            arquivo = cliente.pedir("GET", "/api/v1/relatorios/exportacao", {**resumo, "formato": "csv"},
                                    timeout=timeout_exportacao)
        linhas = arquivo.corpo.count(b"\r\n") - 1 if arquivo.status == 200 else None
        linha["exportacao"] = (f"{cod(arquivo)} {fmt(arquivo.segundos)}"
                               + (f" · {linhas} docs" if linhas is not None else ""))
        linha["servidor"] = projeto.duracao_exportacao(antes, timeout_exportacao)
        linha["health"] = sonda.texto()
    rss, pico = projeto.rss()
    linha["rss"] = f"{rss} MiB (pico {pico})"
    return linha


def medir_dashboard(cliente: Cliente, raiz: str, repeticoes: int) -> dict:
    params = {"environment": "demo", "baseCnpj": raiz, "pa": PAS_DASHBOARD[-1]}
    resumo = {**params, "visao": "debitos"}
    frio = cliente.pedir("GET", "/api/v1/relatorios/resumo", resumo)
    quente = cliente.pedir("GET", "/api/v1/relatorios/resumo", resumo)
    series = [cliente.pedir("GET", "/api/v1/relatorios/dashboard/serie", {**params, "janela": 6})
              for _ in range(max(3, repeticoes // 2))]
    depois = cliente.pedir("GET", "/api/v1/relatorios/resumo", resumo)
    tempos = [r.segundos for r in series]
    return {
        "resumo": f"frio {cod(frio)} {fmt(frio.segundos)} · aquecido {fmt(quente.segundos)}"
                  f" · depois dos dashboards {cod(depois)} {fmt(depois.segundos)}",
        "serie": f"{'/'.join(sorted({cod(r) for r in series}))} 1ª {fmt(tempos[0])} · P50 {fmt(pct(tempos, 50))}"
                 f" · máx {fmt(max(tempos))} ({len(tempos)} chamadas)",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:18106")
    parser.add_argument("--compose-project", required=True)
    parser.add_argument("--compose-file", action="append", default=None)
    parser.add_argument("--tamanhos", default="4166,4167,5000,10000,50000,100000",
                        help="documentos por feed e PA (um escopo por tamanho)")
    parser.add_argument("--dashboard", default="4000,20000", help="documentos por feed em cada um dos 6 PAs")
    parser.add_argument("--leituras", default="eav,tipado")
    parser.add_argument("--repeticoes", type=int, default=10)
    parser.add_argument("--exportar-a-partir-de", type=int, default=5000,
                        help="exporta só nos tamanhos a partir deste (a exportação dos menores não acrescenta)")
    parser.add_argument("--timeout-exportacao", type=float, default=420)
    parser.add_argument("--so-exportacao", action="store_true",
                        help="mede só a exportação (sem /resumo antes), com a API recém-recriada e sem dashboards")
    args = parser.parse_args()
    try:
        projeto = Projeto(args.compose_project, args.compose_file or ["compose.yaml"])
        cliente = Cliente(args.base)
        tamanhos = [int(t) for t in args.tamanhos.split(",") if t]
        dashboards = [int(t) for t in args.dashboard.split(",") if t]
        raizes: dict[int, str] = {}
        for tamanho in tamanhos:
            raizes[tamanho] = projeto.raiz_do_tamanho("96", tamanho, set(raizes.values()))
        raizes_dash: dict[int, str] = {}
        for tamanho in dashboards:
            raizes_dash[tamanho] = projeto.raiz_do_tamanho("97", tamanho, set(raizes_dash.values()))
        print("# carga (volume sintético, tipado + eav)")
        for tamanho, raiz in raizes.items():
            print(f"{tamanho} docs/feed: {projeto.carregar(raiz, PA, tamanho)}")
        for tamanho, raiz in raizes_dash.items():
            for pa in PAS_DASHBOARD:
                print(f"dashboard {tamanho} docs/feed {pa}: {projeto.carregar(raiz, pa, tamanho, pa.replace('-', '')[2:])}")
        for modo in args.leituras.split(","):
            projeto.leitura(modo)
            prazo = time.monotonic() + 60  # o nginx reiniciado leva alguns segundos para aceitar conexões
            while cliente.pedir("GET", "/api/health", timeout=5).status != 200:
                check(time.monotonic() < prazo, "borda sem resposta depois de recriar a API")
                time.sleep(1)
            cliente.cookie = ""
            cliente.entrar()
            print(f"\n# leitura {modo} (API recriada; RSS inicial {projeto.rss()[0]} MiB)")
            print("| docs/feed | /resumo frio | /api/health no frio | /resumo aquecido (débitos; créditos) | /documentos (50) | total | exportação (nginx) "
                  "| exportação (servidor) | /api/health durante | RSS da API |")
            print("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
            for tamanho, raiz in raizes.items():
                exportar = tamanho >= args.exportar_a_partir_de
                m = medir_escopo(projeto, cliente, raiz, args.repeticoes, exportar, args.timeout_exportacao,
                                 args.so_exportacao)
                print(f"| {tamanho} | {m['resumo_frio']} | {m['health_frio']} | {m['resumo_quente']} | {m['documentos']} | {m['total']} "
                      f"| {m.get('exportacao', '-')} | {m.get('servidor', '-')} | {m.get('health', '-')} | {m['rss']} |",
                      flush=True)
            for tamanho, raiz in ({} if args.so_exportacao else raizes_dash).items():
                d = medir_dashboard(cliente, raiz, args.repeticoes)
                print(f"dashboard 6 PAs × {tamanho} docs/feed ({modo}): série {d['serie']}; /resumo {d['resumo']}",
                      flush=True)
    except MedicaoFalhou as erro:
        print(f"medição interrompida: {erro}", file=sys.stderr)
        return 1
    print("\nmedição concluída")
    return 0


if __name__ == "__main__":
    sys.exit(main())
