"""Teste de conexão com a Receita Integra: pede um token e nada mais (homologação do D4, SPEC 06B).

Sem `--executar` só confere a configuração, sem rede. Com `--executar` faz um único POST no endpoint de token, que
consome 1 dos 2 tokens por hora. Não abre solicitação, não consulta dado fiscal e descarta o token. A saída traz só
códigos estáveis, o status HTTP e o `error` padronizado do OAuth2; nunca credencial, token ou corpo da resposta.
"""
import argparse
import asyncio
import os
import sys
from collections.abc import Callable, Mapping

import httpx

from cbs.persistence import Persistence, PersistenceError
from cbs.rfb import RealTokenProvider, RfbConfigError, TokenError, TokenReservations, real_config

HINTS = {
    "RFB_TOKEN_RECUSADO": "A Receita recusou. Confira a credencial gerada; o formato da requisição ainda não foi homologado.",
    "RFB_TOKEN_INDISPONIVEL": "Sem resposta utilizável. Confira rede, host e indisponibilidade do serviço.",
    "RFB_TOKEN_COTA_ESGOTADA": "Limite de 2 tokens por hora atingido. Aguarde antes de tentar de novo.",
    "RFB_TOKEN_RENOVACAO_EM_CURSO": "Há outra obtenção de token em andamento.",
    "RFB_CREDENCIAL_INDISPONIVEL": "Os arquivos de credencial estão vazios ou ilegíveis.",
}


async def run(
    env: Mapping[str, str], *, execute: bool, transport: httpx.AsyncBaseTransport | None = None,
    reservations: TokenReservations | None = None, out: Callable[[str], None] = print,
) -> int:
    if env.get("CBS_RFB_MODE") != "real" or env.get("CBS_RFB_REAL_ENABLED") != "true":
        out("Modo real desligado: defina CBS_RFB_MODE=real e CBS_RFB_REAL_ENABLED=true.")
        return 2
    try:
        config = real_config(env)
    except RfbConfigError as error:
        out(str(error))
        return 2
    out(f"Configuração válida. Ambiente: {config.environment}. Endpoint de token: {config.token_url}")
    if not execute:
        out("Nenhuma chamada foi feita. Repita com --executar para pedir um token à Receita.")
        return 0
    tokens = RealTokenProvider(
        token_url=config.token_url, client_id_file=config.client_id_file,
        client_secret_file=config.client_secret_file, credential_ref=config.credential_ref,
        environment=config.environment, holder="rfb-check",
        transport=transport or httpx.AsyncHTTPTransport(retries=0),
        reservations=reservations if reservations is not None else Persistence(),
    )
    try:
        await tokens.token()
    except TokenError as error:
        status = f" · HTTP {error.http_status}" if error.http_status else ""
        oauth = f" · error={error.oauth_error}" if error.oauth_error else ""
        out(f"Falhou: {error.code}{status}{oauth}")
        out(HINTS.get(error.code, ""))
        return 1
    except PersistenceError:
        out("Falhou: serviço de persistência indisponível; o orçamento de tokens não pôde ser reservado.")
        return 1
    out("Token obtido com sucesso e descartado. Nenhuma consulta fiscal foi aberta.")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Testa a obtenção de token na Receita Integra.")
    parser.add_argument("--executar", action="store_true", help="faz a chamada real (consome 1 token do limite horário)")
    args = parser.parse_args()
    sys.exit(asyncio.run(run(os.environ, execute=args.executar)))


if __name__ == "__main__":
    main()
