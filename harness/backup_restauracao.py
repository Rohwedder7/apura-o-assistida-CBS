"""Backup do banco e dos brutos e teste de restauração em projeto Docker DESCARTÁVEL (SPEC 06H · F6). Só biblioteca padrão.

Uso (ver docs/BACKUP-RESTAURACAO.md):
  python3 harness/backup_restauracao.py backup --compose-project cbs-local [--destino ~/.cbs-backups]
  python3 harness/backup_restauracao.py testar --backup ~/.cbs-backups/cbs-local-AAAAMMDD-HHMMSS
  python3 harness/backup_restauracao.py testar --dump ARQUIVO.dump [--comparar-com cbs-local]

`backup` só lê a origem: `pg_dump` e as impressões do banco no mesmo snapshot (REPEATABLE READ, READ ONLY) e, depois, um
tar por volume de brutos, montado somente leitura. Os brutos são gravados antes de o banco citá-los e nunca mudam (nome =
sha256), então copiá-los depois do dump não perde referência. Tudo vai para uma pasta 0700 que só recebe o nome final
quando o manifesto fecha.

`testar` cria um projeto `cbs-restauracao-*` (recusa qualquer outro nome e projeto já existente), restaura, confere e
remove o projeto no fim, também em caso de falha. Confere: sha256 dos arquivos, contagem e conteúdo por tabela, objetos do
banco, constraints e índices válidos, migrations, brutos (sha256 e referências do banco) e a prontidão da aplicação. Os
workers nunca sobem no projeto restaurado (haveria jobs na fila), nada é publicado no host sem `--porta` e as variáveis
CBS_* e o arquivo de ambiente do usuário não são lidos.

Com `--dump` (arquivo avulso, sem manifesto) só há contagens; `--comparar-com` lê apenas count(*) da origem.

NÃO copia: cofre OpenBao, pasta do cofre, AppRoles e variáveis de ambiente. Imprime só nomes de tabela, contagens,
tamanhos e tempos; nunca linha, valor, CNPJ, chave ou referência de bruto.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import time
from typing import Self

ROOT = Path(__file__).resolve().parents[1]
FORMATO = 1
DUMP = "banco.dump"
MANIFESTO = "manifesto.json"
IMAGEM = "postgres:17-bookworm"  # a mesma do compose.yaml; também empacota e confere os volumes
VOLUMES = ("raw_data", "rfb_raw_data", "sap_raw_data")  # simulador, Receita real (compose.rfb-real.yaml) e SAP
NOME_DESCARTAVEL = re.compile(r"cbs-restauracao-[a-z0-9][a-z0-9-]{0,30}")
NOME_PROJETO = re.compile(r"[a-z0-9][a-z0-9_-]{1,60}")
NOME_BRUTO = re.compile(r"[0-9a-f]{64}\.(json|csv|xlsx)")
PSQL = ("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "cbs", "-d", "cbs")
ROTULO = "label=com.docker.compose.project="


class Falhou(Exception):
    pass


def check(condicao: bool, mensagem: str) -> None:
    if not condicao:
        raise Falhou(mensagem)


def ambiente_limpo() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if not k.startswith(("CBS_", "COMPOSE_"))}


def docker(*args: str, entrada=None, saida=None, extra: dict | None = None, etapa: str = "",
           timeout: float = 3600) -> bytes:
    """Roda `docker`; a saída de erro nunca é repassada (o pg_restore cita linhas), só o comando e o código."""
    if isinstance(entrada, bytes):
        origem = {"input": entrada}
    else:
        origem = {"stdin": entrada if entrada is not None else subprocess.DEVNULL}
    fim = subprocess.run(["docker", *args], **origem, stdout=saida or subprocess.PIPE, stderr=subprocess.PIPE, cwd=ROOT,
                         env={**ambiente_limpo(), **(extra or {})}, timeout=timeout, check=False)
    check(fim.returncode == 0, f"{etapa or 'docker ' + args[0]}: saída {fim.returncode}")
    return fim.stdout or b""


def sha256(caminho: Path) -> str:
    with caminho.open("rb") as arquivo:
        return hashlib.file_digest(arquivo, "sha256").hexdigest()


def privado(caminho: Path):
    return os.fdopen(os.open(caminho, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb")


def servico(projeto: str, nome: str) -> str:
    achado = docker("ps", "-q", "--filter", ROTULO + projeto, "--filter", f"label=com.docker.compose.service={nome}")
    check(len(achado.split()) == 1, f"serviço {nome} do projeto {projeto} não está no ar")
    return achado.decode().strip()


# --- banco -----------------------------------------------------------------------------------------------------------

def _aspas(nome: str) -> str:
    return '"' + nome.replace('"', '""') + '"'


class Sessao:
    """Uma sessão psql somente leitura e com snapshot fixo; o snapshot exportado alinha o pg_dump às impressões."""

    def __init__(self, conteiner: str):
        self.processo = subprocess.Popen(["docker", "exec", "-i", conteiner, *PSQL], stdin=subprocess.PIPE,
                                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

    def __enter__(self) -> Self:
        self.linhas("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL TimeZone = 'UTC'")
        return self

    def __exit__(self, *_erro) -> None:
        self.processo.stdin.close()
        self.processo.wait(timeout=30)
        self.processo.stdout.close()

    def linhas(self, sql: str) -> list[str]:
        try:
            self.processo.stdin.write(f"{sql};\n\\echo __fim__\n")
            self.processo.stdin.flush()
        except OSError as erro:
            raise Falhou("consulta ao banco recusada") from erro
        linhas = []
        for linha in self.processo.stdout:
            if linha.rstrip("\n") == "__fim__":
                return linhas
            linhas.append(linha.rstrip("\n"))
        raise Falhou("consulta ao banco recusada")

    def tabelas(self) -> list[str]:
        return self.linhas("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE \"C\"")

    def contagens(self) -> dict[str, int]:
        return {t: int(self.linhas(f"SELECT count(*) FROM public.{_aspas(t)}")[0]) for t in self.tabelas()}

    def referencias(self) -> list[str]:
        com_bruto = self.linhas("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' "
                                "AND column_name = 'rawRef' ORDER BY 1")
        return sorted({ref for t in com_bruto for ref in self.linhas(
            f'SELECT DISTINCT "rawRef" FROM public.{_aspas(t)} WHERE "rawRef" IS NOT NULL')})

    def impressao(self) -> dict:
        """Contagem e md5 do conteúdo por tabela (ordem canônica) e o censo de objetos; nenhum valor sai do banco."""
        tabelas = {}
        for tabela in self.tabelas():
            total, resumo = self.linhas(
                f"SELECT count(*) || '|' || coalesce(md5(string_agg(h, '' ORDER BY h COLLATE \"C\")), '') "
                f"FROM (SELECT md5(t::text) AS h FROM public.{_aspas(tabela)} AS t) AS s")[0].split("|")
            tabelas[tabela] = [int(total), resumo]
        nomes = "coalesce(md5(string_agg(n, ',' ORDER BY n COLLATE \"C\")), '') || ':' || count(*)"
        publico = "'public'::regnamespace"
        censo = {
            "constraints": f"SELECT concat_ws('.', conrelid::regclass, conname, contype, convalidated) AS n FROM pg_constraint "
                           f"WHERE connamespace = {publico}",
            "indices": f"SELECT concat_ws('.', c.relname, i.indisunique, i.indisvalid) AS n FROM pg_index AS i JOIN pg_class AS c "
                       f"ON c.oid = i.indexrelid WHERE c.relnamespace = {publico}",
            "gatilhos": "SELECT concat_ws('.', tgrelid::regclass, tgname, tgenabled, tgtype) AS n FROM pg_trigger "
                        "WHERE NOT tgisinternal",
            "funcoes": f"SELECT concat_ws('.', proname, md5(prosrc)) AS n FROM pg_proc WHERE pronamespace = {publico}",
            "enums": "SELECT concat_ws('.', enumtypid::regtype, enumlabel) AS n FROM pg_enum",
            "sequencias": "SELECT concat_ws('.', sequencename, last_value) AS n FROM pg_sequences "
                          "WHERE schemaname = 'public'",
        }
        return {
            "tabelas": tabelas,
            "objetos": {nome: self.linhas(f"SELECT {nomes} FROM ({sql}) AS s")[0] for nome, sql in censo.items()},
            "migrations": self.migrations(),
        }

    def migrations(self) -> int:
        return int(self.linhas('SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL '
                               "AND rolled_back_at IS NULL")[0])

    def invalidos(self) -> int:
        """Constraints não validadas, índices inválidos, gatilhos desligados e migrations interrompidas."""
        return int(self.linhas(
            "SELECT (SELECT count(*) FROM pg_constraint WHERE NOT convalidated) + (SELECT count(*) FROM pg_index WHERE NOT "
            "indisvalid) + (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'D') + (SELECT count(*) FROM "
            '"_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL)')[0])


def divergencias(antes: dict, depois: dict) -> list[str]:
    achados = []
    for tabela in sorted(antes["tabelas"].keys() | depois["tabelas"].keys()):
        a, b = antes["tabelas"].get(tabela), depois["tabelas"].get(tabela)
        if a is None or b is None:
            achados.append(f"{tabela}: ausente")
        elif a[0] != b[0]:
            achados.append(f"{tabela}: contagem")
        elif a[1] != b[1]:
            achados.append(f"{tabela}: conteúdo")
    achados += [f"objetos: {n}" for n in sorted(antes["objetos"]) if antes["objetos"][n] != depois["objetos"].get(n)]
    if antes["migrations"] != depois["migrations"]:
        achados.append("migrations")
    return achados


# --- brutos ----------------------------------------------------------------------------------------------------------

def inventario_tar(caminho: Path) -> dict[str, str]:
    """{referência: sha256 recalculado} dos arquivos do pacote (nada é extraído no host)."""
    achado = {}
    with tarfile.open(caminho) as pacote:
        for item in pacote:
            if item.isfile():
                achado[item.name.removeprefix("./")] = hashlib.file_digest(pacote.extractfile(item), "sha256").hexdigest()
    return achado


def inventario_volume(volume: str) -> dict[str, str]:
    saida = docker("run", "--rm", "--pull", "never", "--network", "none", "-v", f"{volume}:/dados:ro", IMAGEM,
                   "sh", "-c", "cd /dados && find . -type f -exec sha256sum {} +").decode()
    return {linha[66:].removeprefix("./"): linha[:64] for linha in saida.splitlines()}


def resumo_brutos(inventario: dict[str, str]) -> dict:
    linhas = "\n".join(f"{nome} {digest}" for nome, digest in sorted(inventario.items()))
    return {"arquivos": len(inventario), "sha256": hashlib.sha256(linhas.encode()).hexdigest()}


def conferir_brutos(referencias: list[str], inventario: dict[str, str]) -> tuple[int, int]:
    """(referências do banco sem arquivo, arquivos cujo conteúdo não tem o sha256 do nome)."""
    ausentes = sum(ref not in inventario for ref in referencias)
    divergentes = sum(NOME_BRUTO.fullmatch(nome.rsplit("/", 1)[-1]) is None or nome.rsplit("/", 1)[-1][:64] != digest
                      for nome, digest in inventario.items())
    return ausentes, divergentes


# --- backup ----------------------------------------------------------------------------------------------------------

def conferir_dump(caminho: Path) -> None:
    check(caminho.is_file(), "dump inexistente")
    check(caminho.stat().st_size > 0, "dump vazio (o pg_dump falhou e o redirecionamento deixou 0 byte)")
    with caminho.open("rb") as arquivo:
        check(arquivo.read(5) == b"PGDMP", "o arquivo não é um dump no formato custom (-Fc)")


def copiar_banco(conteiner: str, destino: Path) -> tuple[dict, list[str]]:
    with Sessao(conteiner) as sessao:
        snapshot = sessao.linhas("SELECT pg_export_snapshot()")[0]
        with privado(destino) as arquivo:
            docker("exec", conteiner, "pg_dump", "-U", "cbs", "-d", "cbs", "-Fc", f"--snapshot={snapshot}", saida=arquivo,
                   etapa="pg_dump")
        impressao, referencias = sessao.impressao(), sessao.referencias()
    conferir_dump(destino)
    return impressao, referencias


def fazer_backup(projeto: str, raiz: Path) -> Path:
    check(NOME_PROJETO.fullmatch(projeto) is not None, "projeto inválido")
    raiz = raiz.expanduser().resolve()
    check(not raiz.is_relative_to(ROOT), "o destino não pode ficar dentro do repositório")
    banco = servico(projeto, "db")
    raiz.mkdir(mode=0o700, parents=True, exist_ok=True)
    nome = f"{projeto}-{time.strftime('%Y%m%d-%H%M%S')}"
    parcial, final = raiz / f".{nome}.parcial", raiz / nome
    check(not final.exists(), "já existe backup com este nome")
    parcial.mkdir(mode=0o700)
    try:
        impressao, referencias = copiar_banco(banco, parcial / DUMP)
        existentes = set(docker("volume", "ls", "-q").decode().split())
        inventario, volumes = {}, {}
        for volume in VOLUMES:
            if f"{projeto}_{volume}" not in existentes:
                continue
            pacote = parcial / f"{volume}.tar"
            with privado(pacote) as arquivo:
                docker("run", "--rm", "--pull", "never", "--network", "none", "-v", f"{projeto}_{volume}:/dados:ro", IMAGEM,
                       "tar", "-C", "/dados", "--numeric-owner", "--exclude=.*.tmp", "-cf", "-", ".", saida=arquivo)
            conteudo = inventario_tar(pacote)
            inventario |= conteudo
            volumes[volume] = resumo_brutos(conteudo)
        ausentes, divergentes = conferir_brutos(referencias, inventario)
        impressao["brutosAusentes"] = ausentes
        manifesto = {"formato": FORMATO, "projeto": projeto, "arquivos": {p.name: sha256(p) for p in sorted(parcial.iterdir())},
                     "banco": impressao, "volumes": volumes}
        with privado(parcial / MANIFESTO) as arquivo:
            arquivo.write(json.dumps(manifesto, indent=1, ensure_ascii=False).encode())
        parcial.rename(final)
    except BaseException:
        for sobra in parcial.iterdir():
            sobra.unlink()
        parcial.rmdir()
        raise
    print(f"backup: {len(impressao['tabelas'])} tabelas, {sum(t[0] for t in impressao['tabelas'].values())} linhas, "
          f"{impressao['migrations']} migrations; brutos: "
          + ", ".join(f"{v} {d['arquivos']}" for v, d in volumes.items()))
    if ausentes or divergentes:
        print(f"AVISO: na origem, {ausentes} referência(s) sem arquivo e {divergentes} bruto(s) com hash divergente")
    print(f"pasta: {final}")
    return final


def abrir_backup(pasta: Path) -> dict:
    """Lê o manifesto e recusa pasta incompleta, arquivo trocado ou nome inesperado."""
    try:
        manifesto = json.loads((pasta / MANIFESTO).read_text(encoding="utf8"))
    except (OSError, ValueError) as erro:
        raise Falhou("manifesto ausente ou ilegível: backup incompleto") from erro
    check(manifesto.get("formato") == FORMATO, "formato de manifesto desconhecido")
    esperados = {DUMP, *(f"{v}.tar" for v in manifesto["volumes"])}
    check(set(manifesto["arquivos"]) == esperados and set(manifesto["volumes"]) <= set(VOLUMES),
          "manifesto com arquivo inesperado ou faltando")
    for nome, digest in manifesto["arquivos"].items():
        check((pasta / nome).is_file(), f"{nome}: ausente")
        check(sha256(pasta / nome) == digest, f"{nome}: sha256 diferente do manifesto")
    conferir_dump(pasta / DUMP)
    return manifesto


# --- restauração -----------------------------------------------------------------------------------------------------

class Descartavel:
    """Projeto Docker que só existe durante o `with`; nunca adota nem remove um projeto que já existia."""

    def __init__(self, nome: str, porta: int | None = None, manter: bool = False):
        check(NOME_DESCARTAVEL.fullmatch(nome) is not None, "a restauração só usa projeto chamado cbs-restauracao-*")
        self.nome, self.porta, self.manter = nome, porta, manter

    def compose(self, *args: str) -> bytes:
        return docker("compose", "--env-file", os.devnull, "-p", self.nome, "-f", "compose.yaml", *args,
                      extra={"CBS_WEB_PORT": str(self.porta)} if self.porta else None)

    def volumes(self) -> list[str]:
        return docker("volume", "ls", "-q", "--filter", ROTULO + self.nome).decode().split()

    def __enter__(self) -> Self:
        existe = docker("ps", "-aq", "--filter", ROTULO + self.nome).split() or self.volumes()
        check(not existe, f"o projeto {self.nome} já existe; use outro nome")
        return self

    def __exit__(self, *_erro) -> None:
        if self.manter:
            print(f"projeto {self.nome} mantido; remova com: docker compose -p {self.nome} -f compose.yaml down -v --rmi local"
                  f" && docker volume rm -f {self.nome}_rfb_raw_data")
            return
        self.compose("down", "-v", "--remove-orphans", "--rmi", "local")
        if sobra := self.volumes():  # rfb_raw_data não é declarado no compose.yaml
            docker("volume", "rm", *sobra)

    def restaurar_banco(self, dump: Path) -> str:
        self.compose("up", "-d", "--wait", "db")
        conteiner = servico(self.nome, "db")
        with dump.open("rb") as arquivo:
            docker("exec", "-i", conteiner, "pg_restore", "-U", "cbs", "-d", "cbs", "--no-owner", "--exit-on-error",
                   "--single-transaction", entrada=arquivo, etapa="pg_restore (dump ilegível ou incompleto)")
        return conteiner

    def restaurar_volume(self, volume: str, pacote: Path) -> dict[str, str]:
        nome = f"{self.nome}_{volume}"
        docker("volume", "create", "--label", f"com.docker.compose.project={self.nome}",
               "--label", f"com.docker.compose.volume={volume}", nome)
        with pacote.open("rb") as arquivo:
            docker("run", "--rm", "-i", "--pull", "never", "--network", "none", "-v", f"{nome}:/dados", IMAGEM,
                   "tar", "-C", "/dados", "--numeric-owner", "-xpf", "-", entrada=arquivo)
        return inventario_volume(nome)


def contagens_da_origem(projeto: str) -> dict[str, int]:
    check(NOME_PROJETO.fullmatch(projeto) is not None, "projeto inválido")
    with Sessao(servico(projeto, "db")) as sessao:
        return sessao.contagens()


def testar(dump: Path, manifesto: dict | None, alvo: Descartavel, comparar: str | None = None) -> None:
    inicio = time.monotonic()
    with alvo:
        conteiner = alvo.restaurar_banco(dump)
        # Conferido antes de a aplicação subir: depois disso ela pode gravar.
        with Sessao(conteiner) as sessao:
            impressao, referencias, invalidos = sessao.impressao(), sessao.referencias(), sessao.invalidos()
        linhas = {t: v[0] for t, v in impressao["tabelas"].items()}
        print(f"banco: restaurado em {time.monotonic() - inicio:.1f} s; {len(linhas)} tabelas, {sum(linhas.values())} linhas, "
              f"{impressao['migrations']} migrations")
        check(invalidos == 0, f"{invalidos} constraint, índice, gatilho ou migration em estado inválido")
        if manifesto is None:
            print("contagens: " + ", ".join(f"{t} {n}" for t, n in linhas.items()))
            print(f"brutos: {len(referencias)} referência(s) no banco; o dump avulso não traz os arquivos (não conferidos)")
        else:
            achados = divergencias(manifesto["banco"], impressao)
            check(not achados, "diferente do backup: " + "; ".join(achados))
            inventario = {}
            for volume, resumo in manifesto["volumes"].items():
                conteudo = alvo.restaurar_volume(volume, dump.parent / f"{volume}.tar")
                check(resumo_brutos(conteudo) == resumo, f"{volume}: brutos diferentes do backup")
                inventario |= conteudo
            ausentes, divergentes = conferir_brutos(referencias, inventario)
            check(ausentes == manifesto["banco"]["brutosAusentes"], f"{ausentes} referência(s) do banco sem bruto")
            check(divergentes == 0, f"{divergentes} bruto(s) com conteúdo diferente do próprio nome")
            print(f"conteúdo: todas as tabelas e objetos iguais ao backup; brutos: {len(inventario)} arquivo(s) com sha256 "
                  f"conferido, {len(referencias) - ausentes} de {len(referencias)} referência(s) do banco com arquivo")
        # `api` traz migrate e persistence; a API só fica saudável com /api/ready 200. Sem workers.
        alvo.compose("up", "-d", "--build", "--wait", "web" if alvo.porta else "api")
        with Sessao(conteiner) as sessao:
            aplicadas = sessao.migrations()
            depois = sessao.contagens() if comparar else {}
        print(f"aplicação: /api/ready 200 sobre o banco restaurado; {aplicadas - impressao['migrations']} migration(s) "
              f"aplicada(s) na partida; total {time.monotonic() - inicio:.1f} s")
        if comparar:
            origem = contagens_da_origem(comparar)
            diferentes = {t: (linhas.get(t), n) for t, n in origem.items() if linhas.get(t) != n}
            so_no_dump = sorted(set(linhas) - set(origem))
            print(f"comparação com {comparar} (count(*); dump → agora): {len(origem) - len(diferentes)} tabela(s) iguais; "
                  + ("; ".join(f"{t} {a} → {b}" for t, (a, b) in diferentes.items()) or "nenhuma diferente"))
            check(not so_no_dump and set(origem) == set(depois), "conjunto de tabelas diferente da origem")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    comandos = parser.add_subparsers(dest="comando", required=True)
    copia = comandos.add_parser("backup", help="copia banco e brutos (só lê a origem)")
    copia.add_argument("--compose-project", required=True)
    copia.add_argument("--destino", type=Path, default=Path("~/.cbs-backups"))
    prova = comandos.add_parser("testar", help="restaura num projeto descartável, confere e remove")
    fonte = prova.add_mutually_exclusive_group(required=True)
    fonte.add_argument("--backup", type=Path, help="pasta criada por `backup`")
    fonte.add_argument("--dump", type=Path, help="dump avulso (-Fc), sem brutos")
    prova.add_argument("--compose-project", default="cbs-restauracao-teste")
    prova.add_argument("--comparar-com", help="projeto no ar; lê só count(*) por tabela")
    prova.add_argument("--porta", type=int, help="publica a web em 127.0.0.1 (só com dados sintéticos)")
    prova.add_argument("--manter", action="store_true", help="não remove o projeto no fim")
    args = parser.parse_args(argv)
    try:
        if args.comando == "backup":
            fazer_backup(args.compose_project, args.destino)
        else:
            alvo = Descartavel(args.compose_project, args.porta, args.manter)
            manifesto = abrir_backup(args.backup) if args.backup else None
            dump = args.backup / DUMP if args.backup else args.dump
            conferir_dump(dump)
            testar(dump, manifesto, alvo, args.comparar_com)
    except (Falhou, OSError, subprocess.TimeoutExpired, tarfile.TarError) as erro:
        print(f"{args.comando} reprovado: {erro if isinstance(erro, Falhou) else type(erro).__name__}", file=sys.stderr)
        return 1
    print(f"{args.comando} aprovado")
    return 0


if __name__ == "__main__":
    sys.exit(main())
