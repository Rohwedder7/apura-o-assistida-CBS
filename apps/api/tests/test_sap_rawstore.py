"""SPEC 03A · guarda privada do bruto SAP (PrivateStore compartilhado com o RawStore). Somente bytes sintéticos."""
import hashlib
import os
import stat

import pytest

from cbs.rawstore import PrivateStore, RawStore, RawStoreError, SapRawStore, build_sap_raw_store

CSV = b"cnpj_base;competencia;chave;cbs_valor\n00123456;2027-01;3527;1,00\n"
SHA = hashlib.sha256(CSV).hexdigest()


def mode(path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def test_both_stores_share_the_private_base(tmp_path):
    assert issubclass(RawStore, PrivateStore) and issubclass(SapRawStore, PrivateStore)


def test_put_is_content_addressed_by_scope_and_format(tmp_path):
    store = SapRawStore(tmp_path)
    stored = store.put("demo", "00123456", "CSV", CSV)
    assert stored.ref == f"sap/demo/00123456/{SHA}.csv"
    assert stored.sha256 == SHA and stored.size == len(CSV) and stored.reused is False
    assert mode(tmp_path / stored.ref) == 0o600
    for directory in ("sap", "sap/demo", "sap/demo/00123456"):
        assert mode(tmp_path / directory) == 0o700, directory
    assert store.put("demo", "00123456", "CSV", CSV).reused is True
    assert store.read(stored.ref) == CSV
    assert store.ref("demo", "00123456", "XLSX", SHA).endswith(f"{SHA}.xlsx")


def test_read_rejects_tampered_content_and_foreign_refs(tmp_path):
    store = SapRawStore(tmp_path)
    stored = store.put("demo", "00123456", "CSV", CSV)
    (tmp_path / stored.ref).write_bytes(b"adulterado")
    with pytest.raises(RawStoreError):
        store.read(stored.ref)
    rfb = RawStore(tmp_path).ref("demo", "99900001", "DEBITOS", SHA)
    for bad in (rfb, f"sap/demo/00123456/{SHA}.xlsm", "sap/demo/../../x", f"/sap/demo/00123456/{SHA}.csv"):
        with pytest.raises(RawStoreError):
            store.read(bad)


@pytest.mark.parametrize("environment, base, fmt", [
    ("outro", "00123456", "CSV"), ("demo", "../x", "CSV"), ("demo", "00123456", "XLSM"), ("demo", "00123456", "xls"),
])
def test_scope_and_format_are_validated(tmp_path, environment, base, fmt):
    with pytest.raises(RawStoreError):
        SapRawStore(tmp_path).put(environment, base, fmt, CSV)


def test_build_uses_its_own_variable(tmp_path):
    assert build_sap_raw_store({"CBS_SAP_RAW_DIR": str(tmp_path)}).root == tmp_path
    with pytest.raises(RawStoreError):
        build_sap_raw_store({"CBS_RAW_DIR": str(tmp_path)})


def test_leftover_temporary_file_from_same_pid_does_not_block_writes(tmp_path):
    """Em contêiner o PID do processo é estável: um temporário órfão (queda no meio da escrita ou envio simultâneo do
    mesmo arquivo) não pode impedir para sempre a gravação daquele bruto."""
    store = SapRawStore(tmp_path)
    target = tmp_path / store.ref("demo", "00123456", "CSV", SHA)
    target.parent.mkdir(parents=True)
    (target.parent / f".{target.name}.{os.getpid()}.tmp").write_bytes(b"parcial")
    stored = store.put("demo", "00123456", "CSV", CSV)
    assert stored.reused is False and target.read_bytes() == CSV
