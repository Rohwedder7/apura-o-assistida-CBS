#!/bin/sh
# SPEC 06D · prepara a pasta do cofre FORA do repositório (padrão ~/.cbs-cofre). Idempotente: nunca sobrescreve.
#   unseal.bin            chave de 32 bytes do seal static (0600), montada só no contêiner openbao
#   tls/ca.crt            CA local (a chave da CA é apagada logo após assinar o certificado do servidor)
#   tls/servidor.crt      certificado do servidor com SAN "openbao"
#   tls/servidor.chave    chave privada do servidor (0600)
#   recuperacao/          recebe a recovery key gerada pelo cofre-init (0700)
# Uso: CBS_COFRE_DIR=~/.cbs-cofre sh scripts/preparar_cofre.sh
set -eu
DIR="${CBS_COFRE_DIR:-$HOME/.cbs-cofre}"
case "$DIR" in
  "$(pwd)"/*) echo "CBS_COFRE_DIR não pode ficar dentro do repositório" >&2; exit 2 ;;
esac
umask 077
mkdir -p "$DIR/tls" "$DIR/recuperacao"
chmod 700 "$DIR" "$DIR/recuperacao"
chmod 755 "$DIR/tls"

if [ ! -s "$DIR/unseal.bin" ]; then
  head -c 32 /dev/urandom > "$DIR/unseal.bin"
  echo "unseal.bin criado"
fi
chmod 600 "$DIR/unseal.bin"

if [ ! -s "$DIR/tls/servidor.crt" ]; then
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' EXIT
  openssl ecparam -name prime256v1 -genkey -noout -out "$WORK/ca.chave"
  openssl req -x509 -new -key "$WORK/ca.chave" -sha256 -days 825 -subj "/CN=CBS cofre local CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -out "$DIR/tls/ca.crt"
  openssl ecparam -name prime256v1 -genkey -noout -out "$DIR/tls/servidor.chave"
  openssl req -new -key "$DIR/tls/servidor.chave" -subj "/CN=openbao" -out "$WORK/servidor.csr"
  printf 'subjectAltName=DNS:openbao\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n' \
    > "$WORK/ext.cnf"
  openssl x509 -req -in "$WORK/servidor.csr" -CA "$DIR/tls/ca.crt" -CAkey "$WORK/ca.chave" -CAcreateserial \
    -CAserial "$WORK/ca.srl" -days 825 -sha256 -extfile "$WORK/ext.cnf" -out "$DIR/tls/servidor.crt" 2>/dev/null
  rm -f "$WORK/ca.chave"
  echo "TLS criado (chave da CA descartada)"
fi
chmod 644 "$DIR/tls/ca.crt" "$DIR/tls/servidor.crt"
chmod 600 "$DIR/tls/servidor.chave"
echo "Pasta do cofre pronta: $DIR"
