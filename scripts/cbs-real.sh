#!/bin/sh
# SPEC 06D/06E · liga, desliga e mostra o modo real (cofre + rfb-worker) no projeto cbs-local.
# Ambiente da Receita: Produção Restrita (QAS) por padrão. Produção exige escolha explícita:
#   CBS_RFB_AMBIENTE=producao sh scripts/cbs-real.sh up
# Qualquer outro valor é recusado aqui (e o worker também falha na partida).
#   scripts/cbs-real.sh up      sobe com compose.yaml + compose.cofre.yaml + compose.rfb-real.yaml
#   scripts/cbs-real.sh down    para rfb-worker e openbao e recria a API só com o compose.yaml (sem cofre)
#   scripts/cbs-real.sh status  serviços e GET /api/ready
# Nunca usa `down -v`: volumes (banco, cofre, brutos) são preservados.
# Atenção: `docker compose up` só com o compose.yaml também recria a API sem cofre e sem modo real.
set -eu
cd "$(dirname "$0")/.."
export CBS_COFRE_DIR="${CBS_COFRE_DIR:-$HOME/.cbs-cofre}"
export CBS_RFB_AMBIENTE="${CBS_RFB_AMBIENTE:-homologacao}"
case "$CBS_RFB_AMBIENTE" in
  homologacao|producao) ;;
  *) echo "CBS_RFB_AMBIENTE deve ser homologacao ou producao" >&2; exit 2 ;;
esac
FILES="-f compose.yaml -f compose.cofre.yaml -f compose.rfb-real.yaml"
case "${1:-status}" in
  up)
    if [ ! -s "$CBS_COFRE_DIR/unseal.bin" ] || [ ! -s "$CBS_COFRE_DIR/tls/servidor.crt" ]; then
      echo "Pasta do cofre não preparada. Rode: sh scripts/preparar_cofre.sh" >&2
      exit 2
    fi
    echo "Ambiente da Receita: $CBS_RFB_AMBIENTE"
    # shellcheck disable=SC2086
    docker compose $FILES up -d --build
    ;;
  down)
    # shellcheck disable=SC2086
    docker compose $FILES stop rfb-worker openbao
    docker compose -f compose.yaml up -d api persistence
    ;;
  status)
    # shellcheck disable=SC2086
    docker compose $FILES ps
    curl -fsS http://127.0.0.1:${CBS_WEB_PORT:-8080}/api/ready && echo
    ;;
  *)
    echo "uso: scripts/cbs-real.sh up|down|status" >&2
    exit 2
    ;;
esac
