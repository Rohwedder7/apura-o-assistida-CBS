"""Fixture sintética do caso A–E do PRD §4.1 para o motor de débitos (SPEC 04A-1).

Evidência de software, não aprovação fiscal. Nenhum dado real: escopo, chaves e IDs são inventados.
A regra N:1 de itens distintos é injetada aqui (padrão de produção desligado; ADR 011).
"""
import copy

BASE = "00123456"
PA = "2027-01"


def chave(numero: int) -> str:
    """Chave sintética de 44 dígitos (texto, com zero à esquerda), modelo 55, série 001."""
    value = f"35270100123456000100550010{numero:08d}1{numero:08d}0"
    assert len(value) == 44 and value.isdigit()
    return value


KEYS = {letra: chave(numero) for numero, letra in enumerate("ABCDE", start=1)}


def _item(letra: str, item_id: str, valor: str, metrica: str = "DEBITO_APURADO") -> dict:
    return {
        "itemId": item_id,
        "pa": PA,
        "natureza": "DEBITO",
        "modelo": "55",
        "origem": "0",
        "chave": KEYS[letra],
        "metrica": metrica,
        "valor": valor,
    }


MANIFESTO = {
    "escopo": {"ambiente": "demo", "baseCnpj": BASE, "pa": PA},
    "corte": "2027-02-10T12:00:00Z",
    "layout": "sap-sint-1",
    "regraVersao": "debito-normal-v1",
    "tolerancia": "0.00",
    "agregacao": {"DEBITO_APURADO": "N1_ITENS_DISTINTOS"},
}

# PRD §4.1: A = 60,00 + 40,00 (itens distintos) x 100,00; B = 80,10 x 80,00; C só SAP; D só Receita; E = 20,00 x 20,00.
SAP = [
    _item("A", "sap-A-1", "60.00"),
    _item("A", "sap-A-2", "40.00"),
    _item("B", "sap-B-1", "80.10"),
    _item("C", "sap-C-1", "35.00"),
    _item("E", "sap-E-1", "20.00"),
]
RFB = [
    _item("A", "rfb-A-1", "100.00"),
    _item("B", "rfb-B-1", "80.00"),
    _item("D", "rfb-D-1", "50.00"),
    _item("E", "rfb-E-1", "20.00"),
]
COBERTURA = {"rfb": {"comprovada": True, "grupos": []}, "sap": {"comprovada": True, "grupos": []}}


def entrada() -> dict:
    """Cópia profunda: cada teste altera a própria entrada."""
    return copy.deepcopy({"manifesto": MANIFESTO, "rfb": RFB, "sap": SAP, "cobertura": COBERTURA})


def identidade(letra: str, metrica: str = "DEBITO_APURADO") -> dict:
    return {key: value for key, value in _item(letra, "x", "0.00", metrica).items() if key not in {"itemId", "valor"}}


def item(letra: str, item_id: str, valor: str, metrica: str = "DEBITO_APURADO") -> dict:
    return _item(letra, item_id, valor, metrica)


# ---- Pior caso de tamanho (SPEC 04A-2b): limites de corpo do nginx e da persistência ----

MAX_ITENS_POR_LADO = 5_000


def identidade_maxima(numero: int) -> dict:
    """Identidade com todos os campos no tamanho máximo aceito (chave sintética distinta por número)."""
    return {"pa": PA, "natureza": "RECOLHIMENTO", "modelo": "M" * 32, "origem": "O" * 32, "chave": f"{numero:044d}",
            "metrica": "Z" * 64}


def item_maximo(lado: str, numero: int) -> dict:
    return {"itemId": f"{lado}{numero:07d}".ljust(128, "x"), **identidade_maxima(numero),
            "valor": "-9999999999999999.99"}


def pior_caso(grupos_cobertura: bool = True) -> dict:
    """5000 itens por lado, campos no máximo, um grupo por item e (opcional) 5000 grupos de cobertura por lado."""
    data = entrada()
    data["rfb"] = [item_maximo("r", n) for n in range(MAX_ITENS_POR_LADO)]
    data["sap"] = [item_maximo("s", n + MAX_ITENS_POR_LADO) for n in range(MAX_ITENS_POR_LADO)]
    if grupos_cobertura:
        data["cobertura"] = {
            lado: {"comprovada": True, "grupos": [
                {"identidade": identidade_maxima(n + offset), "comprovada": False} for n in range(MAX_ITENS_POR_LADO)]}
            for lado, offset in (("rfb", 0), ("sap", MAX_ITENS_POR_LADO))
        }
    return data
