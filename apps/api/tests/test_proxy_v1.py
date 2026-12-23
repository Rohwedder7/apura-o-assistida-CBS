"""SPEC 02A · /api/v1 chega ao FastAPI pelo mesmo proxy de /api/, sem reescrita nem interceptação de erros.

Teste estático do nginx (produção local) e do Vite (desenvolvimento). O smoke ao vivo compara a resposta via :8080 com a
resposta direta no container (registrado no relatório da fatia).
"""
import re
from pathlib import Path

WEB = Path(__file__).resolve().parents[2] / "web"


def _location_api(conf: str) -> str:
    match = re.search(r"location /api/ \{(?P<body>[^}]*)\}", conf)
    assert match, "nginx sem location /api/"
    return match.group("body")


def test_nginx_proxies_api_prefix_without_uri_rewrite_or_error_interception():
    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    body = _location_api(conf)
    # proxy_pass sem URI preserva o caminho original (/api/v1/... chega intacto ao FastAPI).
    assert re.search(r"^\s*proxy_pass http://api:8000;\s*$", body, re.MULTILINE)
    for forbidden in ("rewrite", "proxy_intercept_errors", "sub_filter", "error_page"):
        assert forbidden not in conf, forbidden
    # SPEC 03A/04A-2b: só as locations exatas do envio SAP e da criação de conciliação sobrepõem /api/; o resto da API
    # mantém o limite padrão de corpo (1m).
    locations = re.findall(r"location\s+([^{]*?)\s*\{", conf)
    assert [item for item in locations if "/api" in item] == [
        "/api/", "= /api/v1/importacoes", "= /api/v1/conciliacoes", "= /api/v1/relatorios/exportacao"]
    assert "client_max_body_size" not in body


def test_nginx_import_location_only_raises_body_limit_and_streams_to_fastapi():
    """SPEC 03A: 25 MiB de arquivo + contexto e delimitadores do multipart (26m = limite do FastAPI); sem cópia do
    corpo em disco temporário do nginx (o bruto só existe no volume privado SAP)."""
    from cbs import importacoes

    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    match = re.search(r"location = /api/v1/importacoes \{(?P<body>[^}]*)\}", conf)
    assert match, "nginx sem location do envio SAP"
    body = match.group("body")
    assert re.search(r"^\s*proxy_pass http://api:8000;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*client_max_body_size 26m;\s*$", body, re.MULTILINE)
    assert 26 * 1024 * 1024 == importacoes.MAX_REQUEST_BYTES
    assert re.search(r"^\s*proxy_request_buffering off;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_read_timeout 60s;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_set_header Host \$http_host;\s*$", body, re.MULTILINE)


def _location(conf: str, spec: str) -> str:
    match = re.search(r"location " + re.escape(spec) + r" \{(?P<body>[^}]*)\}", conf)
    assert match, f"nginx sem location {spec}"
    return match.group("body")


def _security_headers(block: str) -> list[str]:
    names = ("X-Content-Type-Options", "Referrer-Policy", "Content-Security-Policy")
    return sorted(line.strip() for line in block.splitlines() if line.strip().startswith(tuple(f"add_header {n} " for n in names)))


def test_nginx_assets_are_immutable_and_gzipped_without_spa_fallback():
    """F1: /assets/ tem nome com hash do Vite; cache longo e gzip. Asset inexistente responde 404, sem index.html."""
    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    body = _location(conf, "/assets/")
    assert re.search(r'^\s*add_header Cache-Control "public, max-age=31536000, immutable";\s*$', body, re.MULTILINE)
    assert re.search(r"^\s*gzip on;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*gzip_types [^;]*application/javascript[^;]*;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*try_files \$uri =404;\s*$", body, re.MULTILINE)
    assert "index.html" not in body


def test_nginx_spa_shell_is_revalidated():
    """F1: index.html (e rotas SPA) sempre revalida, para o navegador pegar os novos nomes de chunk após um deploy."""
    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    body = _location(conf, "/")
    assert re.search(r'^\s*add_header Cache-Control "no-cache" always;\s*$', body, re.MULTILINE)
    assert re.search(r"^\s*try_files \$uri \$uri/ /index\.html;\s*$", body, re.MULTILINE)
    assert "immutable" not in body


def test_nginx_every_location_with_add_header_repeats_the_server_security_headers():
    """add_header numa location descarta os herdados do server: cada uma precisa repetir os três, idênticos."""
    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    server_level = re.sub(r"^\s*location [^{\n]*\{[^}]*\}", "", conf, flags=re.MULTILINE)
    expected = _security_headers(server_level)
    assert len(expected) == 3, expected
    assert all(line.endswith(" always;") for line in expected)
    for spec, body in re.findall(r"^\s*location ([^{\n]*?) \{([^}]*)\}", conf, re.MULTILINE):
        if "add_header" in body:
            assert _security_headers(body) == expected, spec


def test_nginx_gzip_only_for_assets():
    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    server_level = re.sub(r"^\s*location [^{\n]*\{[^}]*\}", "", conf, flags=re.MULTILINE)
    assert "gzip" not in server_level
    for spec, body in re.findall(r"^\s*location ([^{\n]*?) \{([^}]*)\}", conf, re.MULTILINE):
        assert ("gzip" in body) == (spec == "/assets/"), spec


def test_vite_proxies_by_api_prefix():
    config = (WEB / "vite.config.ts").read_text(encoding="utf-8")
    assert re.search(r'proxy:\s*\{\s*"/api":\s*"http://127\.0\.0\.1:8000"\s*\}', config)
    assert "rewrite" not in config


def test_nginx_reconciliation_location_fits_the_measured_worst_case():
    """SPEC 04A-2b: POST /api/v1/conciliacoes aceita até 10 MiB (pior caso público medido < 10 MiB), com tempo de
    leitura acima dos 30 s da chamada à persistência. Só a location exata; GETs de resultados seguem em /api/."""
    import json

    import fixtures_motor as fx

    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    match = re.search(r"location = /api/v1/conciliacoes \{(?P<body>[^}]*)\}", conf)
    assert match, "nginx sem location da criação de conciliação"
    body = match.group("body")
    assert re.search(r"^\s*proxy_pass http://api:8000;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_set_header Host \$http_host;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*client_max_body_size 10m;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_read_timeout 45s;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_send_timeout 45s;\s*$", body, re.MULTILINE)
    # Evidência sintética de conciliação não é copiada para o disco temporário do nginx.
    assert re.search(r"^\s*proxy_request_buffering off;\s*$", body, re.MULTILINE)
    worst = {"evidenciaTipo": "SINTETICA_SOFTWARE", **fx.pior_caso()}
    compact = len(json.dumps(worst, separators=(",", ":")).encode())
    indented = len(json.dumps(worst, indent=2).encode())
    assert compact < 9 * 1024 * 1024, compact
    assert indented < 10 * 1024 * 1024, indented


def test_nginx_export_location_outlasts_the_continuous_export_without_widening_api():
    """SPEC 06H · F1: a exportação contínua monta o arquivo inteiro antes do primeiro byte; com 100 mil documentos isso
    passa dos 15 s de /api/ (504 medido na F0). Só a location exata (GET) ganha 330 s, acima da meta M3 (5 min); o resto
    da API mantém 15 s e nenhuma location aceita corpo maior por causa disso."""
    conf = (WEB / "nginx.conf").read_text(encoding="utf-8")
    body = _location(conf, "= /api/v1/relatorios/exportacao")
    assert re.search(r"^\s*proxy_pass http://api:8000;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_set_header Host \$http_host;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_connect_timeout 3s;\s*$", body, re.MULTILINE)
    assert re.search(r"^\s*proxy_read_timeout 330s;\s*$", body, re.MULTILINE)
    assert "client_max_body_size" not in body and "proxy_request_buffering" not in body
    assert re.search(r"^\s*proxy_read_timeout 15s;\s*$", _location_api(conf), re.MULTILINE)
