# SPEC 06D (ADR 016) · OpenBao 2.7.3 local, nó único, sem modo dev.
# Seal static: a chave de 32 bytes vem de ${CBS_COFRE_DIR}/unseal.bin, montada só neste contêiner (somente leitura).
# TLS com CA local gerada por scripts/preparar_cofre.sh (SAN "openbao"); clientes validam a CA.
# Auditoria em stdout: campos sensíveis com HMAC (padrão; log_raw desligado). Sem UI.
ui = false
api_addr     = "https://openbao:8200"
cluster_addr = "https://openbao:8201"

storage "raft" {
  path    = "/openbao/file"
  node_id = "cbs-cofre-1"
}

listener "tcp" {
  address         = "0.0.0.0:8200"
  tls_cert_file   = "/openbao/tls/servidor.crt"
  tls_key_file    = "/openbao/tls/servidor.chave"
  tls_min_version = "tls13"
}

seal "static" {
  current_key_id = "cbs-local-1"
  current_key    = "file:///openbao/unseal/unseal.bin"
}

audit "file" "stdout" {
  options {
    file_path = "stdout"
  }
}
