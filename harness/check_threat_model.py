"""Confere THREAT-MODEL.md e executa os testes que provam os controles obrigatórios.

Sem opção: valida estrutura, IDs, estados e referências, sem executar testes.
--run-tests: executa os testes de API fixados em REQUIRED_CONTROLS (nunca lidos do Markdown).

Códigos: 0 aprovado; 1 falha de política; 2 bloqueio técnico (a verificação não pôde ser feita).
Mensagens trazem ID, linha e texto fixo, nunca o conteúdo da célula.
"""
from __future__ import annotations

import argparse
import ast
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
from xml.etree import ElementTree

import gate
from scan_secrets import reserved

ROOT = gate.ROOT
API_PROJECT = ROOT / "apps/api"
MODEL = "THREAT-MODEL.md"
FORMAT_MARKER = "<!-- threat-model-format: 1 -->"
MAX_LINES = 250
SECTIONS = ("System", "Principals", "Assets", "Wanted", "Not wanted", "Validation", "Surfaces", "Global invariants")
COLUMNS = ("ID", "Comportamento", "SPEC/ADR", "Responsável", "Evidência", "Gate", "Estado")
STATES = {"vigente", "proposto", "lacuna", "retirado"}
GATES = ("seguranca", "qualidade", "manual")
NONE = "—"
DISCLAIMER = "Este resultado não representa aprovação humana ou fiscal."

_API = "apps/api/tests/"
_ACCESS = _API + "test_acesso_empresa.py::"
_AUTH = _API + "test_auth_companies.py::"
_IMPORTS = _API + "test_importacoes_api.py::"
_DOWNLOAD = _API + "test_rfb_download.py::"
_UNIT = "harness/test_security.py::"
_DB = "apps/persistence/test/"
_SESSION = _DB + "security.validation.test.mjs::"

# Controles que precisam continuar vigentes, com exatamente estas evidências. Mudar aqui exige mudar o documento e,
# para retirar um ID, o piso em test_check_threat_model.py.
REQUIRED_CONTROLS: dict[str, tuple[str, ...]] = {
    "G1": (_AUTH + "test_first_admin_registers_once_and_gets_session",),
    "G2": (_ACCESS + "test_cookie_secure_por_variavel_e_host",),
    "G3": (_AUTH + "test_login_logout_and_uniform_failures", _AUTH + "test_login_is_rate_limited_per_email"),
    "G4": (_AUTH + "test_logout_invalidates_the_session_for_a_replayed_cookie",
           _SESSION + "logout remove só a sessão encerrada e a leitura seguinte responde 404"),
    "G5": (_SESSION + "sessão vencida responde 404 e a vigente responde 200",
           _SESSION + "sessão de usuário inativo responde 404"),
    "G6": (_AUTH + "test_cross_origin_writes_are_rejected",),
    "G7": (_AUTH + "test_only_admin_creates_users_and_duplicates_conflict",
           _ACCESS + "test_api_de_acessos_so_admin_valida_e_lista"),
    "G8": (_ACCESS + "test_toda_rota_esta_na_politica_e_nao_ha_sobra",
           _ACCESS + "test_rota_fora_da_tabela_e_403_mesmo_com_sessao"),
    "G9": (_ACCESS + "test_matriz_leitura_com_raiz_de_b_e_404_sem_dados",
           _ACCESS + "test_confirmacao_com_raiz_de_b_e_404_sem_dados", _ACCESS + "test_ordem_401_403_422_404"),
    "G10": (_ACCESS + "test_leitura_le_detalha_e_exporta_mas_nao_escreve",
            _API + "test_importacao_nfe_api.py::test_leitura_403_e_raiz_sem_vinculo_404_antes_do_bruto"),
    "G11": (_ACCESS + "test_revogar_e_reusar_o_mesmo_cookie_da_404",),
    "G12": (_ACCESS + "test_exportacao_real",),
    "G13": (_ACCESS + "test_detalhe_sem_auditoria_e_503_sem_dado",),
    "G14": (_API + "test_relatorios_exportacao.py::test_injecao_na_chave_e_neutralizada_em_csv_e_xlsx",),
    "G15": (_IMPORTS + "test_declared_length_above_limit_is_413_before_reading",
            _IMPORTS + "test_streamed_body_without_length_is_cut_at_the_limit"),
    "G16": (_DB + "validation.test.mjs::N8 rotas novas exigem token",
            _DB + "sap.validation.test.mjs::todas as rotas exigem token, sem tocar no banco",
            _SESSION + "token interno ausente ou errado responde 401 sem tocar no banco"),
    "G17": (_API + "test_rfb_config.py::test_real_worker_refuses_to_serve_demo",),
    "G18": (_API + "test_rfb_config.py::test_invalid_download_hosts",
            _DOWNLOAD + "test_n6_any_redirect_is_invalid_destination_and_not_followed",
            _DOWNLOAD + "test_p7_object_request_has_no_authorization_cookie_or_default_headers"),
    "G19": (_API + "test_rfb_eventos.py::test_log_event_keeps_only_allowed_keys_with_valid_values",),
    "G20": (_UNIT + "test_access_log_has_only_method_and_path",),
    "G21": (_API + "test_cofre.py::test_vault_policies_give_api_no_read_and_worker_only_read",
            _API + "test_cofre.py::test_api_writes_and_destroys_but_cannot_read_and_worker_only_reads",
            "harness/smoke_cofre.py"),
    "G22": (_UNIT + "test_reserved_path_is_blocked_without_reading_it",
            _UNIT + "test_detects_synthetic_marker_and_allows_template"),
    "G23": (_DB + "coverage.db.test.mjs::RfbFactVersion é append-only (UPDATE/DELETE recusados)",
            _DB + "sap-promocao.db.test.mjs::SapImport, SapFact e SapCoverage são append-only; "
                  "abrangência nunca é verificada"),
    "G24": (_DB + "jobs.db.test.mjs::lease expirado, versão antiga ou owner errado = 409 LEASE_LOST",
            _DB + "jobs.db.test.mjs::A2 worker antigo retorna atrasado: 409 LEASE_LOST sem gravar; sucessor publica"),
}

EVIDENCE = re.compile(r"([\w./-]+)(?:::(.+))?", re.ASCII)
IDENTIFIER = re.compile(r"G[1-9]\d*")
NO_SPEC = "sem SPEC localizada"
SPEC_REFERENCE = re.compile(r"SPEC (\d{2}[A-Z]?)(?: \(próximas fatias\))?", re.ASCII)
ADR_REFERENCE = re.compile(r"ADR (\d{3})( D\d+(?:, D\d+)*(?: e D\d+)?)?", re.ASCII)
PLACEHOLDER = re.compile(r"(?m)<!--.*?-->|^#+[^\n]*$|\b(?:TODO|TBD|PREENCHER)\b", re.S)
PY_DISABLED = re.compile(r"skip|skipif|skipunless|skiptest|importorskip|xfail", re.I)
JS_COMMENT = re.compile(r"(?m)^\s*(?://[^\n]*$|/\*(?s:.*?)\*/)")
JS_DISABLED = re.compile(r"\b(?:test|describe|it)\.(?:skip|todo|only)\b|\.(?:skip|todo)\(|[{,]\s*(?:skip|todo|only)\s*:")


class TechnicalBlock(Exception):
    """A verificação não pôde ser feita; diferente de uma reprovação."""


class Invalid(Exception):
    """Evidência recusada; a mensagem é sempre um texto fixo."""


def _read(path: Path, label: str) -> str:
    try:
        return path.read_text(encoding="utf8")
    except (OSError, UnicodeDecodeError) as error:
        raise TechnicalBlock(f"{label}: leitura impossível ({type(error).__name__})") from None


def _locate(root: Path, relative: str) -> Path:
    """Resolve dentro da raiz. O teste de reservado usa caminho relativo: a raiz pode estar sob uma pasta reservada."""
    path = PurePosixPath(relative)
    if path.is_absolute() or ".." in path.parts:
        raise Invalid("caminho fora do repositório")
    base = root.resolve()
    target = (base / path).resolve()
    if not target.is_relative_to(base):
        raise Invalid("caminho fora do repositório")
    if reserved(Path(path)) or reserved(target.relative_to(base)):
        raise Invalid("caminho reservado")
    if not target.is_file():
        raise Invalid("arquivo inexistente")
    return target


def pytest_nodes(required: dict[str, tuple[str, ...]]) -> dict[str, str]:
    """Node ID -> ID do controle, na ordem da constante."""
    return {item: key for key, evidence in required.items() for item in evidence if item.startswith(_API)}


def _stage_gate(path: str) -> str | None:
    """Gate que executa um arquivo da harness como etapa própria."""
    stage = [gate.PYTHON, path]
    return "seguranca" if stage in gate.SECURITY else "qualidade" if stage in gate.QUALITY else None


def _script_files(root: Path, package: str, script: str) -> list[str]:
    label = f"{package}/package.json"
    try:
        return json.loads(_read(root / label, label))["scripts"][script].split()
    except (ValueError, KeyError, TypeError, AttributeError):
        raise TechnicalBlock(f"{label}: script `{script}` ilegível") from None


def _evidence_gate(root: Path, item: str, path: str, required: dict[str, tuple[str, ...]]) -> str:
    """O gate vem do lugar onde o arquivo é executado, nunca do que o documento declara."""
    folder, _, name = path.rpartition("/")
    found: str | None = None
    if folder + "/" == _API and re.fullmatch(r"test_\w+\.py", name):
        runs_here = [gate.PYTHON, "harness/check_threat_model.py", "--run-tests"] in gate.SECURITY
        found = "seguranca" if runs_here and item in pytest_nodes(required) else "qualidade"
    elif folder == "harness" and re.fullmatch(r"smoke_\w+\.py", name):
        found = "manual"
    elif folder == "harness" and re.fullmatch(r"test_\w+\.py", name):
        found = _stage_gate(path)
    elif folder + "/" == _DB and name.endswith(".test.mjs"):
        for script, label in (("test", "qualidade"), ("test:db", "manual")):
            if f"test/{name}" in _script_files(root, "apps/persistence", script):
                found = label
                break
    elif folder == "apps/web/test" and name.endswith(".test.ts"):
        found = "qualidade"  # o script da web usa test/*.test.ts
    else:
        raise Invalid("tipo de evidência não aceito")
    if found is None:
        raise Invalid("arquivo fora das etapas dos gates")
    return found


def _names_disabled(node: ast.AST) -> bool:
    return any(PY_DISABLED.fullmatch(getattr(item, "attr", None) or getattr(item, "id", None) or "")
               for item in ast.walk(node))


def _check_python_test(text: str, name: str) -> None:
    try:
        module = ast.parse(text)
    except (SyntaxError, ValueError):
        raise Invalid("arquivo de teste ilegível") from None
    functions = (ast.FunctionDef, ast.AsyncFunctionDef)
    found: list[bool] = []
    module_disabled = any(_names_disabled(node) for node in module.body if isinstance(node, (ast.Assign, ast.AnnAssign)))
    for node in module.body:
        if isinstance(node, functions) and node.name == name:
            found.append(_names_disabled(node))
        elif isinstance(node, ast.ClassDef):
            class_disabled = any(_names_disabled(item) for item in node.decorator_list)
            found += [class_disabled or _names_disabled(item) for item in node.body
                      if isinstance(item, functions) and item.name == name]
    if len(found) != 1:
        raise Invalid("teste ausente ou repetido")
    if found[0] or module_disabled:
        raise Invalid("teste desativado")


def _check_node_test(text: str, name: str) -> None:
    code = JS_COMMENT.sub("", text)
    if JS_DISABLED.search(code):
        raise Invalid("teste desativado")
    if len(re.findall(rf"(?m)^\s*(?:test|describe|it)\(\s*([\"'`]){re.escape(name)}\1\s*,", code)) != 1:
        raise Invalid("teste ausente ou repetido")


def _check_evidence(root: Path, item: str, required: dict[str, tuple[str, ...]], label: str) -> str:
    match = EVIDENCE.fullmatch(item)
    if match is None:
        raise Invalid("evidência em formato inválido")
    path, name = match.groups()
    target = _locate(root, path)
    where = _evidence_gate(root, item, path, required)
    if name is None:
        if not path.startswith("harness/smoke_"):
            raise Invalid("evidência sem nome de teste")
    elif path.endswith(".py"):
        _check_python_test(_read(target, label), name)
    else:
        _check_node_test(_read(target, label), name)
    return where


def _check_reference(root: Path, item: str, label: str) -> None:
    """Um item da coluna SPEC/ADR: o arquivo existe uma única vez e cada decisão citada abre um item do ADR."""
    spec, adr = SPEC_REFERENCE.fullmatch(item), ADR_REFERENCE.fullmatch(item)
    if spec:
        folder, pattern = "docs/specs", f"SPEC-{spec.group(1)}-*.md"
    elif adr:
        folder, pattern = "docs/decisions", f"{adr.group(1)}-*.md"
    else:
        raise Invalid("referência SPEC/ADR em formato inválido")
    found = [path.name for path in (root / folder).glob(pattern)]
    if len(found) > 1:
        raise Invalid("SPEC ou ADR com mais de um arquivo")
    try:
        target = _locate(root, f"{folder}/{found[0]}")
    except (IndexError, Invalid):
        raise Invalid("SPEC ou ADR inexistente") from None
    if adr and adr.group(2):
        text = _read(target, label)
        if any(f"\n- **{decision} ·" not in f"\n{text}" for decision in re.findall(r"D\d+", adr.group(2))):
            raise Invalid("decisão inexistente no ADR")


def _cells(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def _controls(lines: list[str], start: int, issues: list[str]) -> dict[str, tuple[int, list[str]]]:
    """Linhas da tabela de controles: ID -> (número da linha, células)."""
    table = [(number, line) for number, line in enumerate(lines[start:], start + 1) if line.startswith("|")]
    if len(table) < 3 or _cells(table[0][1]) != list(COLUMNS) or not re.fullmatch(r"[|\s:-]+", table[1][1]):
        issues.append(f"{MODEL}:{start}: tabela de controles sem o cabeçalho esperado")
        return {}
    found: dict[str, tuple[int, list[str]]] = {}
    for number, line in table[2:]:
        cells = _cells(line)
        if len(cells) != len(COLUMNS) or not IDENTIFIER.fullmatch(cells[0]):
            issues.append(f"{MODEL}:{number}: linha da tabela inválida (ID ou número de colunas)")
        elif cells[0] in found:
            issues.append(f"{MODEL}:{number}: {cells[0]}: ID duplicado")
        else:
            found[cells[0]] = (number, cells)
    return found


def _check_control(root: Path, cells: list[str], required: dict[str, tuple[str, ...]]) -> list[str]:
    identifier, *described, evidence_cell, gate_cell, state = cells
    expected = required.get(identifier)
    issues = ["coluna vazia"] if not all(described) else []
    reference = described[1]
    for item in reference.split(";") if reference not in ("", NO_SPEC) else ():
        try:
            _check_reference(root, item.strip(), identifier)
        except Invalid as error:
            issues.append(str(error))
    if state not in STATES:
        return [*issues, "estado desconhecido"]
    if state != "vigente":
        if expected is not None:
            issues.append("controle obrigatório precisa estar vigente")
        if evidence_cell != NONE or gate_cell != NONE:
            issues.append("só controle vigente declara evidência e gate")
        return issues
    if evidence_cell in ("", NONE):
        return [*issues, "controle vigente sem evidência"]
    evidence = []
    for part in evidence_cell.split("<br>"):
        quoted = re.fullmatch(r"`([^`]+)`", part.strip())
        if quoted is None:
            return [*issues, "evidência em formato inválido"]
        evidence.append(quoted.group(1))
    if expected is not None and sorted(evidence) != sorted(expected):
        issues.append("evidência diferente da exigida")
    gates = set()
    for item in evidence:
        try:
            gates.add(_check_evidence(root, item, required, identifier))
        except Invalid as error:
            issues.append(str(error))
    if not issues and gate_cell != ", ".join(name for name in GATES if name in gates):
        issues.append("gate diferente do derivado das evidências")
    return issues


def check(root: Path, required: dict[str, tuple[str, ...]]) -> list[str]:
    """Problemas do documento; lista vazia = aprovado."""
    try:
        text = _read(_locate(root, MODEL), MODEL)
    except Invalid:
        return [f"{MODEL}: modelo ausente ou fora do repositório"]
    lines = text.splitlines()
    issues: list[str] = []
    if len(lines) > MAX_LINES:
        issues.append(f"{MODEL}: mais de {MAX_LINES} linhas")
    if lines.count(FORMAT_MARKER) != 1:
        issues.append(f"{MODEL}: marcador de formato ausente ou repetido")
    headings = [(number, line[3:].strip()) for number, line in enumerate(lines) if line.startswith("## ")]
    if [name for _, name in headings] != list(SECTIONS):
        # Sem as oito seções na ordem não há como localizar a tabela nem as superfícies.
        return [*issues, f"{MODEL}: as oito seções precisam existir uma vez cada, na ordem do formato"]
    ends = [number for number, _ in headings[1:]] + [len(lines)]
    body = {name: "\n".join(lines[start + 1:end]) for (start, name), end in zip(headings, ends, strict=True)}
    issues += [f"{MODEL}:{start + 1}: {name}: seção sem conteúdo" for start, name in headings
               if not re.search(r"\w", PLACEHOLDER.sub("", body[name]))]
    controls = _controls(lines, headings[-1][0] + 1, issues)
    if not IDENTIFIER.search(body["Surfaces"]):
        issues.append(f"{MODEL}: Surfaces não cita controle")
    for number, line in enumerate(lines, 1):
        issues += [f"{MODEL}:{number}: {cited}: ID citado não existe na tabela"
                   for cited in re.findall(rf"\b{IDENTIFIER.pattern}\b", line) if cited not in controls]
    issues += [f"{MODEL}: {key}: controle obrigatório ausente" for key in required if key not in controls]
    for identifier, (number, cells) in controls.items():
        issues += [f"{MODEL}:{number}: {identifier}: {problem}" for problem in _check_control(root, cells, required)]
    if not issues:
        gaps = [key for key, (_, cells) in controls.items() if cells[-1] != "vigente"]
        print(f"Modelo de ameaças: {len(controls)} controles, {len(required)} obrigatórios vigentes. "
              f"Sem proteção vigente: {', '.join(gaps) or 'nenhum'}.")
    return issues


def _case_problem(report: ElementTree.Element, node: str) -> str | None:
    path, name = node.split("::", 1)
    classname = ".".join(PurePosixPath(path).relative_to("apps/api").with_suffix("").parts)
    # Casos parametrizados (`nome[parâmetro]`) contam para a função.
    cases = [case for case in report.iter("testcase")
             if case.get("classname") == classname and case.get("name", "").split("[", 1)[0] == name]
    if not cases:
        return "nenhum caso executado"
    if any(case.find(tag) is not None for case in cases for tag in ("failure", "error")):
        return "caso reprovado"
    if any(case.find("skipped") is not None for case in cases):
        return "caso pulado"
    return None


def run_tests(root: Path, required: dict[str, tuple[str, ...]]) -> list[str]:
    """Executa os node IDs da constante e exige, no relatório, ao menos um caso aprovado e nenhum pulado por teste."""
    unit = {item: key for key, evidence in required.items() for item in evidence if item.startswith(_UNIT)}
    if unit and _stage_gate("harness/test_security.py") != "seguranca":
        return [f"{', '.join(dict.fromkeys(unit.values()))}: harness/test_security.py saiu do gate seguranca"]
    uv = shutil.which("uv")
    if uv is None:
        raise TechnicalBlock("Dependência ausente: uv")
    nodes = pytest_nodes(required)
    # Variáveis do ambiente poderiam trocar a seleção (por exemplo, só coletar) e simular aprovação.
    env = {key: value for key, value in os.environ.items() if key not in {"PYTEST_ADDOPTS", "PYTEST_PLUGINS"}}
    with tempfile.TemporaryDirectory() as directory:
        output = Path(directory) / "pytest.xml"
        code = subprocess.run([uv, "run", "--locked", "--project", str(API_PROJECT), "pytest", "-q", "-o", "addopts=",
                               "-o", "xfail_strict=true", f"--junitxml={output}", *nodes], cwd=root, env=env).returncode
        if code == 4:
            return ["pytest recusou a seleção (código 4): teste inexistente ou renomeado; nenhum controle foi provado"]
        if code not in (0, 1, 5):
            raise TechnicalBlock(f"pytest interrompido (código {code})")
        try:
            report = ElementTree.parse(output).getroot()
        except (OSError, ElementTree.ParseError):
            raise TechnicalBlock(f"relatório do pytest ausente ou ilegível (código {code})") from None
    problems = {node: _case_problem(report, node) for node in nodes}
    issues = [f"{nodes[node]}: {node}: {problem}" for node, problem in problems.items() if problem]
    if code and not issues:
        issues.append(f"pytest terminou com código {code}")
    if not issues:
        cases = sum(1 for _ in report.iter("testcase"))
        _report(required, len(nodes), cases)
    return issues


def _report(required: dict[str, tuple[str, ...]], tests: int, cases: int) -> None:
    def having(accept) -> str:
        return ", ".join(key for key, evidence in required.items() if any(accept(item) for item in evidence)) or NONE

    def manual(item: str) -> bool:
        return item.startswith("harness/smoke_") or ".db.test.mjs::" in item

    print(f"Aprovados nesta etapa ({tests} testes, {cases} casos de API): {having(lambda item: item.startswith(_API))}")
    print(f"Provados por harness/test_security.py, 1ª etapa do gate seguranca: {having(lambda item: item.startswith(_UNIT))}")
    print("Dependem do gate qualidade, não executado aqui: "
          + having(lambda item: item.startswith(("apps/persistence/", "apps/web/")) and not manual(item)))
    print(f"Manuais, não comprovados por gate: {having(manual)}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--run-tests", action="store_true", help="executa os testes de API obrigatórios")
    verify = run_tests if parser.parse_args(argv).run_tests else check
    try:
        issues = verify(ROOT, REQUIRED_CONTROLS)
    except TechnicalBlock as error:
        print(f"Bloqueio técnico: {error}", file=sys.stderr)
        return 2
    finally:
        print(DISCLAIMER, flush=True)
    for issue in issues:
        print(f"Falha de política: {issue}", file=sys.stderr)
    return int(bool(issues))


if __name__ == "__main__":
    sys.exit(main())
