"""SPEC 03A · isolamento do bruto SAP no Compose (teste estático; o smoke ao vivo fica no relatório da fatia).

O volume sap_raw_data só é montado na API (grava o envio) e no sap-worker (lê); nunca no worker da Receita, na web, na
persistência ou no banco. O volume do bruto da Receita (raw_data) não é montado na API nem no sap-worker.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def services() -> dict[str, str]:
    text = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    block = text.split("\nservices:\n", 1)[1].split("\nnetworks:\n", 1)[0]
    parts = re.split(r"^  ([a-z][a-z0-9-]*):\n", block, flags=re.MULTILINE)
    return {parts[index]: parts[index + 1] for index in range(1, len(parts), 2)}


def mounts(body: str) -> set[str]:
    return set(re.findall(r"^\s+- ([a-z_]+):/", body, re.MULTILINE))


def test_sap_raw_volume_is_mounted_only_in_api_and_sap_worker():
    found = services()
    assert {"api", "sap-worker", "worker", "web", "persistence", "db", "migrate"} <= set(found)
    with_sap = {name for name, body in found.items() if "sap_raw_data" in mounts(body)}
    assert with_sap == {"api", "sap-worker"}
    with_rfb = {name for name, body in found.items() if "raw_data" in mounts(body)}
    assert with_rfb == {"worker"}
    for name in ("api", "sap-worker"):
        assert re.search(r"^\s+- sap_raw_data:/var/lib/cbs/sap$", found[name], re.MULTILINE)
        assert re.search(r"^\s+CBS_SAP_RAW_DIR: /var/lib/cbs/sap$", found[name], re.MULTILINE)
        assert "CBS_RAW_DIR" not in found[name]
    assert "CBS_SAP_RAW_DIR" not in found["worker"]


def test_sap_worker_runs_the_sap_module_only_on_the_internal_network():
    body = services()["sap-worker"]
    assert '"-m", "cbs.sap_worker"' in body
    assert re.search(r"^\s+networks: \[interno\]$", body, re.MULTILINE)
    assert "ports:" not in body and "CBS_RFB" not in body


def test_image_prepares_private_sap_directory():
    dockerfile = (ROOT / "apps/api/Dockerfile").read_text(encoding="utf-8")
    assert re.search(r"mkdir -p [^\n]*/var/lib/cbs/sap", dockerfile)
    assert re.search(r"chmod 0700 [^\n]*/var/lib/cbs/sap", dockerfile)
