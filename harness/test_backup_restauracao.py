"""Regressões do backup e do teste de restauração (SPEC 06H · F6). Sem Docker: o cliente `docker` é substituído."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import backup_restauracao as br

BRUTO = b'{"sintetico": true}'
SHA = hashlib.sha256(BRUTO).hexdigest()
REF = f"rfb/demo/00999999/debitos/{SHA}.json"


def tar_com(caminho: Path, itens: dict[str, bytes]) -> None:
    with tarfile.open(caminho, "w") as pacote:
        for nome, dados in itens.items():
            info = tarfile.TarInfo(f"./{nome}")
            info.size = len(dados)
            pacote.addfile(info, io.BytesIO(dados))


def montar(pasta: Path) -> Path:
    """Backup completo sintético: dump qualquer, um bruto e o manifesto coerente."""
    pasta.mkdir()
    (pasta / br.DUMP).write_bytes(b"PGDMP-sintetico")
    tar_com(pasta / "raw_data.tar", {REF: BRUTO})
    conteudo = br.inventario_tar(pasta / "raw_data.tar")
    manifesto = {
        "formato": br.FORMATO, "arquivos": {n: br.sha256(pasta / n) for n in (br.DUMP, "raw_data.tar")},
        "banco": {"tabelas": {"SourceBatch": [1, "a"]}, "objetos": {"tabelas": 1}, "migrations": 22, "brutosAusentes": 0},
        "volumes": {"raw_data": br.resumo_brutos(conteudo)},
    }
    (pasta / br.MANIFESTO).write_text(json.dumps(manifesto))
    return pasta


class ProtecaoTests(unittest.TestCase):
    def test_projeto_do_usuario_nunca_e_destino(self):
        for nome in ("cbs-local", "CBS-LOCAL", "cbs-test", "outro", "", "cbs-restauracao-", "cbs-restauracao-A;x"):
            with self.subTest(nome), self.assertRaises(br.Falhou):
                br.Descartavel(nome)
        self.assertEqual(br.Descartavel("cbs-restauracao-06h").nome, "cbs-restauracao-06h")

    def test_projeto_que_ja_existe_e_recusado_e_nao_e_removido(self):
        with mock.patch.object(br, "docker", return_value=b"abc\n") as docker:
            with self.assertRaisesRegex(br.Falhou, "já existe"), br.Descartavel("cbs-restauracao-x"):
                self.fail("não pode entrar")
        self.assertFalse(any({"down", "rm"} & set(c.args) for c in docker.call_args_list))

    def test_falha_no_meio_remove_o_projeto_criado(self):
        with mock.patch.object(br, "docker", return_value=b"") as docker:
            with self.assertRaises(ValueError), br.Descartavel("cbs-restauracao-x"):
                raise ValueError
        down = next(c.args for c in docker.call_args_list if "down" in c.args)
        self.assertIn("-v", down)
        self.assertEqual(down[down.index("-p") + 1], "cbs-restauracao-x")

    def test_compose_descartavel_nao_le_o_ambiente_do_usuario(self):
        with mock.patch.dict(os.environ, {"CBS_SECRET_KEY": "nao-pode-passar", "PATH": "x"}, clear=True):
            self.assertEqual(br.ambiente_limpo(), {"PATH": "x"})
        with mock.patch.object(br, "docker", return_value=b"") as docker:
            br.Descartavel("cbs-restauracao-x").compose("ps")
        comando = docker.call_args.args
        self.assertEqual(comando[comando.index("--env-file") + 1], os.devnull)


class IntegridadeTests(unittest.TestCase):
    def setUp(self):
        self.temporario = TemporaryDirectory()
        self.addCleanup(self.temporario.cleanup)
        self.raiz = Path(self.temporario.name)

    def test_backup_integro_passa(self):
        self.assertEqual(br.abrir_backup(montar(self.raiz / "b"))["banco"]["migrations"], 22)

    def test_dump_vazio_e_recusado(self):
        vazio = self.raiz / "vazio.dump"
        vazio.touch()
        with self.assertRaisesRegex(br.Falhou, "vazio"):
            br.conferir_dump(vazio)

    def test_arquivo_adulterado_truncado_ou_ausente_e_recusado(self):
        casos = {"adulterado": lambda p: p.write_bytes(b"PGDMP-sintetic0"), "truncado": lambda p: p.write_bytes(b"PG"),
                 "ausente": lambda p: p.unlink()}
        for nome, estragar in casos.items():
            for arquivo in (br.DUMP, "raw_data.tar"):
                with self.subTest(nome, arquivo=arquivo):
                    pasta = montar(self.raiz / f"{nome}-{arquivo}")
                    estragar(pasta / arquivo)
                    with self.assertRaises(br.Falhou):
                        br.abrir_backup(pasta)

    def test_manifesto_nao_aponta_para_fora_da_pasta(self):
        pasta = montar(self.raiz / "b")
        manifesto = json.loads((pasta / br.MANIFESTO).read_text())
        manifesto["arquivos"]["../fora"] = "0" * 64
        (pasta / br.MANIFESTO).write_text(json.dumps(manifesto))
        with self.assertRaisesRegex(br.Falhou, "inesperado"):
            br.abrir_backup(pasta)

    def test_divergencias_do_banco_citam_so_a_tabela(self):
        antes = {"tabelas": {"A": [2, "h1"], "B": [1, "h2"], "C": [0, ""]}, "objetos": {"indices": 3}, "migrations": 22}
        self.assertEqual(br.divergencias(antes, json.loads(json.dumps(antes))), [])
        depois = {"tabelas": {"A": [1, "h9"], "B": [1, "h8"]}, "objetos": {"indices": 2}, "migrations": 22}
        self.assertEqual(br.divergencias(antes, depois),
                         ["A: contagem", "B: conteúdo", "C: ausente", "objetos: indices"])

    def test_bruto_ausente_ou_com_hash_divergente_e_contado(self):
        self.assertEqual(br.conferir_brutos([REF], {REF: SHA}), (0, 0))
        self.assertEqual(br.conferir_brutos([REF], {}), (1, 0))
        self.assertEqual(br.conferir_brutos([REF], {REF: "0" * 64}), (0, 1))

    def test_inventario_do_tar_recalcula_o_hash(self):
        tar_com(self.raiz / "x.tar", {REF: b"outro conteudo"})
        self.assertEqual(br.conferir_brutos([REF], br.inventario_tar(self.raiz / "x.tar")), (0, 1))


class BackupTests(unittest.TestCase):
    def test_falha_no_meio_nao_deixa_backup_com_nome_final(self):
        with TemporaryDirectory() as nome:
            destino = Path(nome) / "backups"
            with mock.patch.object(br, "servico", return_value="db1"), \
                    mock.patch.object(br, "copiar_banco", side_effect=br.Falhou("pg_dump")), \
                    contextlib.redirect_stdout(io.StringIO()), self.assertRaises(br.Falhou):
                br.fazer_backup("cbs-qualquer", destino)
            self.assertEqual(list(destino.iterdir()), [])
            self.assertEqual(destino.stat().st_mode & 0o777, 0o700)

    def test_destino_dentro_do_repositorio_e_recusado(self):
        with self.assertRaisesRegex(br.Falhou, "repositório"):
            br.fazer_backup("cbs-qualquer", br.ROOT / "backups")


if __name__ == "__main__":
    unittest.main()
