"""Medição da exportação de uma execução com 10.000 grupos (SPEC 05B-1). Só biblioteca padrão; projeto Docker DESCARTÁVEL.

Uso:
  CBS_WEB_PORT=18119 docker compose -p cbs-c19-perf -f compose.yaml up -d --build --wait
  python3 harness/perf_dossie.py http://127.0.0.1:18119 --compose-project cbs-c19-perf
  docker compose -p cbs-c19-perf -f compose.yaml down -v

Carga: uma execução sintética criada pela própria API. São 5.000 itens por lado (o limite) sem chave em comum, então 10.000
grupos de um lado só: 200 com cobertura comprovada (diferenças, o limite da exportação) e 9.800 com cobertura pendente. Não há
tratativa: o peso das justificativas não é medido.

Mede pelo nginx, que corta /api/ em 15 s: tempo, tamanho, memória da API e `/api/health` durante a geração. Só registra, sem
meta. Recusa o `cbs-local` e origem fora de loopback, e não imprime corpo, CNPJ, chave ou valor.
"""
import argparse
import io
import json
import platform
import subprocess
import sys
import zipfile

from perf_relatorios import Cliente, MedicaoFalhou, Projeto, Sonda, check, cod, fmt, pct

RAIZ, PA = "00123456", "2027-01"
POR_LADO, DIFERENCAS_POR_LADO = 5_000, 100


def identidade(numero: int) -> dict:
    return {"pa": PA, "natureza": "DEBITO", "modelo": "55", "origem": "0", "chave": f"{numero:044d}",
            "metrica": "DEBITO_APURADO"}


def execucao() -> dict:
    """Receita com as chaves 1 a 5.000 e SAP com as 5.001 a 10.000."""
    inicio = {"rfb": 1, "sap": POR_LADO + 1}
    comprovados = [{"identidade": identidade(numero), "comprovada": True}
                   for primeiro in inicio.values() for numero in range(primeiro, primeiro + DIFERENCAS_POR_LADO)]
    return {
        "evidenciaTipo": "SINTETICA_SOFTWARE",
        "manifesto": {"escopo": {"ambiente": "demo", "baseCnpj": RAIZ, "pa": PA}, "corte": "2027-02-10T12:00:00Z",
                      "layout": "sap-sint-1", "regraVersao": "debito-normal-v1", "tolerancia": "0.00", "agregacao": {}},
        **{lado: [{**identidade(numero), "itemId": f"{lado}-{numero}", "valor": f"{numero}.10"}
                  for numero in range(primeiro, primeiro + POR_LADO)] for lado, primeiro in inicio.items()},
        "cobertura": {lado: {"comprovada": False, "grupos": comprovados} for lado in inicio},
    }


def linhas(arquivo: bytes, aba: int) -> int:
    with zipfile.ZipFile(io.BytesIO(arquivo)) as livro:
        return livro.read(f"xl/worksheets/sheet{aba}.xml").count(b"<row ") - 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:18119")
    parser.add_argument("--compose-project", required=True)
    parser.add_argument("--repeticoes", type=int, default=10)
    args = parser.parse_args()
    try:
        projeto, cliente = Projeto(args.compose_project, ["compose.yaml"]), Cliente(args.base)
        cliente.entrar()
        criada = cliente.pedir("POST", "/api/v1/conciliacoes", corpo=execucao())
        check(criada.status in (200, 201), f"execução não criada ({cod(criada)})")
        dados = json.loads(criada.corpo)
        antes = projeto.rss()[0]
        with Sonda(cliente) as sonda:
            respostas = [cliente.pedir("GET", f"/api/v1/conciliacoes/{dados['runId']}/exportacao",
                                       {"environment": "demo", "baseCnpj": RAIZ}) for _ in range(args.repeticoes)]
        check({resposta.status for resposta in respostas} == {200},
              f"exportação recusada ({'/'.join(sorted({cod(resposta) for resposta in respostas}))})")
        arquivo = respostas[-1].corpo
        check((linhas(arquivo, 1), linhas(arquivo, 2)) == (dados["totalGrupos"], 2 * POR_LADO), "arquivo incompleto")
        tempos = [resposta.segundos for resposta in respostas]
        rss, pico = projeto.rss()
        docker = subprocess.run(["docker", "info", "--format", "{{.NCPU}} CPUs, {{.MemTotal}} bytes"], capture_output=True,
                                text=True, check=False).stdout.strip()
        print(f"grupos {dados['totalGrupos']}; criação {fmt(criada.segundos)}")
        print(f"exportação ({len(tempos)}x, pelo nginx): 1ª {fmt(tempos[0])}, P50 {fmt(pct(tempos, 50))}, "
              f"P95 {fmt(pct(tempos, 95))}, máx {fmt(max(tempos))}")
        print(f"arquivo {len(arquivo) / 1024:.0f} KiB; API: {antes} MiB antes, {rss} MiB depois, pico do processo {pico} MiB")
        print(f"/api/health durante: {sonda.texto()}")
        print(f"máquina: {platform.system()} {platform.machine()}; Docker: {docker}")
    except MedicaoFalhou as erro:
        print(f"Medição falhou: {erro}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
