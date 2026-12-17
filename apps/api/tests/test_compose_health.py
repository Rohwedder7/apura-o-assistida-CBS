"""SPEC 06F-5 · healthchecks de api e persistence no Compose (teste estático; a subida real fica nos smokes).

A persistência só fica saudável quando a prontidão (que exige Bearer) responde 200; o token vem do ambiente do próprio
container e nunca aparece no comando nem é impresso. Nenhuma porta da persistência é publicada. Quem depende dela espera
`service_healthy`, inclusive o rfb-worker das sobreposições real e stub; a web espera a API pronta.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def services(name: str) -> dict[str, str]:
    text = (ROOT / name).read_text(encoding="utf-8")
    block = text.split("\nservices:\n", 1)[1]
    block = re.split(r"^(?:networks|volumes):\n", block, flags=re.MULTILINE)[0]
    parts = re.split(r"^  ([a-z][a-z0-9-]*):\n", block, flags=re.MULTILINE)
    return {parts[index]: parts[index + 1] for index in range(1, len(parts), 2)}


def healthcheck(body: str) -> str:
    match = re.search(r"^    healthcheck:\n((?:      .*\n|\s*\n)+)", body + "\n", re.MULTILINE)
    assert match, "serviço sem healthcheck"
    return match.group(1)


def depends(body: str, service: str) -> str | None:
    match = re.search(rf"^      {re.escape(service)}:\n        condition: ([a-z_]+)$", body, re.MULTILINE)
    return match.group(1) if match else None


def test_persistence_healthcheck_uses_bearer_from_container_env_without_exposing_it():
    body = services("compose.yaml")["persistence"]
    check = healthcheck(body)
    assert "http://127.0.0.1:3001/internal/v1/readiness" in check
    assert "process.env.CBS_PERSISTENCE_TOKEN" in check
    assert "Bearer" in check
    assert "${CBS_PERSISTENCE_TOKEN" not in check and "$$" not in check, "token não pode ser interpolado no comando"
    assert not re.search(r"console\.|print|echo", check), "o healthcheck não imprime nada"
    assert "AbortSignal.timeout(" in check
    assert not re.search(r"^    ports:", body, re.MULTILINE), "a persistência não publica porta"


def test_api_healthcheck_uses_readiness():
    check = healthcheck(services("compose.yaml")["api"])
    assert "http://127.0.0.1:8000/api/ready" in check
    assert "ProxyHandler({})" in check, "sem proxy do ambiente"
    assert "timeout=" in check


def test_dependents_wait_for_healthy_services():
    base = services("compose.yaml")
    for name in ("api", "worker", "sap-worker"):
        assert depends(base[name], "persistence") == "service_healthy", name
    assert depends(base["web"], "api") == "service_healthy"
    assert depends(base["persistence"], "migrate") == "service_completed_successfully"
    for overlay in ("compose.rfb-real.yaml", "compose.rfb-stub.yaml"):
        worker = services(overlay)["rfb-worker"]
        assert depends(worker, "persistence") == "service_healthy", overlay
        assert depends(worker, "cofre-init") == "service_completed_successfully", overlay
