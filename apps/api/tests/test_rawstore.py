"""SPEC 02B/AT-06 · guarda do bruto endereçada por hash (D1). Somente dados sintéticos."""
import hashlib
import os
import stat

import pytest

from cbs.rawstore import RawStore, RawStoreError, build_raw_store

DATA = b'{"sintetico": true}'
SHA = hashlib.sha256(DATA).hexdigest()


def mode(path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def test_put_writes_hash_addressed_file_with_private_modes(tmp_path):
    store = RawStore(tmp_path)
    stored = store.put("demo", "99900001", "DEBITOS", DATA)
    assert stored.ref == f"rfb/demo/99900001/debitos/{SHA}.json"
    assert stored.size == len(DATA) and stored.sha256 == SHA and stored.reused is False
    path = tmp_path / stored.ref
    assert path.read_bytes() == DATA
    assert mode(path) == 0o600
    for directory in ("rfb", "rfb/demo", "rfb/demo/99900001", "rfb/demo/99900001/debitos"):
        assert mode(tmp_path / directory) == 0o700, directory
    assert [p.name for p in path.parent.iterdir()] == [f"{SHA}.json"], "nenhum temporário sobra"


def test_ref_is_relative_and_fits_raw_ref_limit(tmp_path):
    ref = RawStore(tmp_path).ref("homologacao", "ABCDEFGH", "RECOLHIMENTOS", "f" * 64)
    assert not ref.startswith("/") and ".." not in ref.split("/")
    assert len(ref) <= 128


def test_same_content_is_reused_after_crash_between_store_and_promotion(tmp_path):
    store = RawStore(tmp_path)
    first = store.put("demo", "99900001", "DEBITOS", DATA)
    again = store.put("demo", "99900001", "DEBITOS", DATA)
    assert again.ref == first.ref and again.reused is True


def test_corrupted_existing_file_is_replaced_atomically(tmp_path):
    store = RawStore(tmp_path)
    stored = store.put("demo", "99900001", "DEBITOS", DATA)
    (tmp_path / stored.ref).write_bytes(b"corrompido")
    repaired = store.put("demo", "99900001", "DEBITOS", DATA)
    assert repaired.reused is False and (tmp_path / stored.ref).read_bytes() == DATA


@pytest.mark.parametrize("environment, base, feed", [
    ("../demo", "99900001", "DEBITOS"), ("demo", "../../et", "DEBITOS"), ("demo", "99900001", "../x"),
    ("demo", "simciclo", "DEBITOS"), ("outro", "99900001", "DEBITOS"), ("demo", "99900001", "OUTRO"),
])
def test_scope_components_are_validated(tmp_path, environment, base, feed):
    with pytest.raises(RawStoreError):
        RawStore(tmp_path).put(environment, base, feed, DATA)


def test_read_validates_ref_and_hash(tmp_path):
    store = RawStore(tmp_path)
    stored = store.put("demo", "99900001", "DEBITOS", DATA)
    assert store.read(stored.ref) == DATA
    for bad in ("/etc/passwd", "../x", "rfb/demo/../../x", f"rfb/demo/99900001/debitos/{SHA}.json?x=1"):
        with pytest.raises(RawStoreError):
            store.read(bad)


def test_root_must_exist(tmp_path):
    with pytest.raises(RawStoreError):
        RawStore(tmp_path / "inexistente")


def test_build_requires_configured_directory(tmp_path):
    assert build_raw_store({"CBS_RAW_DIR": str(tmp_path)}).root == tmp_path
    with pytest.raises(RawStoreError):
        build_raw_store({})
