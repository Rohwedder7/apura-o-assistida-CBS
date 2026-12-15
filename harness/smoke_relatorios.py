"""Smoke dos relatórios lidos do banco (SPEC 05I). Só biblioteca padrão; rodar em projeto Docker descartável.

Uso: python3 harness/smoke_relatorios.py [http://127.0.0.1:18090] --compose-project cbs-rel

Pela borda nginx e com dados sintéticos: carga pelo fluxo real (scripts/carregar_demo_relatorios.py: simulador ->
worker -> /source-batches); /api/v1/relatorios/* lê do banco (SPEC 06E: procedência exibida "Simulador (demonstração)" no ambiente
demo, lote por feed, cobertura persistida); totais do cenário iguais aos da 05H; escopo sem dados = 404; /relatorios serve a SPA; no banco, todo
SourceBatch tem procedencia RECEITA_FEDERAL. Imprime só status, códigos e contagens; nunca corpo, CNPJ ou chave.
"""
import argparse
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


def run(base: str, project: str) -> None:
    carga.carregar(base, {})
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:18090")
    parser.add_argument("--compose-project", required=True)
    args = parser.parse_args()
    try:
        run(args.base, args.compose_project)
    except (SmokeFalhou, carga.CargaFalhou, KeyError, TypeError, IndexError) as erro:
        print(f"smoke relatórios reprovado: {erro}", file=sys.stderr)
        return 1
    print("smoke relatórios aprovado")
    return 0


if __name__ == "__main__":
    sys.exit(main())
