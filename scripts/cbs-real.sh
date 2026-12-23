#!/bin/sh
# SPEC 06D/06E/06F · liga, desliga e mostra o modo real (cofre + rfb-worker) no projeto cbs-local.
# SPEC 06F (ADR 018): o ambiente da Receita (QAS/PRD) e os endereços ficam na configuração do sistema (banco), não em
# variável. CBS_RFB_AMBIENTE e CBS_RFB_DOWNLOAD_HOSTS foram removidas: definidas, o script recusa (o worker não subiria).
#   scripts/cbs-real.sh up      sobe com compose.yaml + compose.cofre.yaml + compose.rfb-real.yaml
#   scripts/cbs-real.sh down    para rfb-worker e openbao e recria a API só com o compose.yaml (sem cofre)
#   scripts/cbs-real.sh status  serviços e GET /api/ready
# Nunca usa `down -v`: volumes (banco, cofre, brutos) são preservados.
# Atenção: `docker compose up` só com o compose.yaml também recria a API sem cofre e sem modo real.
set -eu
cd "$(dirname "$0")/.."
export CBS_COFRE_DIR="${CBS_COFRE_DIR:-$HOME/.cbs-cofre}"
# SPEC 06H F2: os relatórios leem o histórico tipado neste projeto (paridade sem divergência em 2026-12-23).
# Para voltar ao formato antigo: CBS_RELATORIOS_LEITURA=eav scripts/cbs-real.sh up
export CBS_RELATORIOS_LEITURA="${CBS_RELATORIOS_LEITURA:-tipado}"
for removida in CBS_RFB_AMBIENTE CBS_RFB_DOWNLOAD_HOSTS; do
  if env | grep -q "^$removida="; then
    echo "$removida foi removida (SPEC 06F): ambiente e hosts ficam na configuração do sistema. Remova a variável." >&2
    exit 2
  fi
done
FILES="-f compose.yaml -f compose.cofre.yaml -f compose.rfb-real.yaml"
case "${1:-status}" in
  up)
    if [ ! -s "$CBS_COFRE_DIR/unseal.bin" ] || [ ! -s "$CBS_COFRE_DIR/tls/servidor.crt" ]; then
      echo "Pasta do cofre não preparada. Rode: sh scripts/preparar_cofre.sh" >&2
      exit 2
    fi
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
