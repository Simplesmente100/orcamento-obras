#!/usr/bin/env bash
# Backup automatizado PostgreSQL com checksum SHA-256, upload opcional S3/R2 e retenção (Sprint B3 #24)
set -euo pipefail

: "${DATABASE_URL:?Defina DATABASE_URL (ex: postgresql://user:pass@host:5432/orcaobras)}"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/orcaobras}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
S3_BACKUP_BUCKET="${S3_BACKUP_BUCKET:-}"
S3_ENDPOINT_URL="${S3_ENDPOINT_URL:-}"

# Normaliza prefixo SQLAlchemy (postgresql+psycopg:// -> postgresql://)
PG_URI="${DATABASE_URL/postgresql+psycopg:/postgresql:}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="$BACKUP_DIR/orcaobras_${STAMP}.dump"
SHA_FILE="${DUMP_FILE}.sha256"

echo "[backup] Iniciando pg_dump custom em $DUMP_FILE..."
pg_dump --format=custom --no-owner --no-privileges --file="$DUMP_FILE" "$PG_URI"

sha256sum "$DUMP_FILE" > "$SHA_FILE"
echo "[backup] Checksum gerado: $(cat "$SHA_FILE")"

if [[ -n "$S3_BACKUP_BUCKET" ]]; then
  echo "[backup] Enviando para s3://$S3_BACKUP_BUCKET/postgres/..."
  AWS_ARGS=()
  if [[ -n "$S3_ENDPOINT_URL" ]]; then
    AWS_ARGS+=(--endpoint-url "$S3_ENDPOINT_URL")
  fi
  aws "${AWS_ARGS[@]}" s3 cp "$DUMP_FILE" "s3://$S3_BACKUP_BUCKET/postgres/$(basename "$DUMP_FILE")"
  aws "${AWS_ARGS[@]}" s3 cp "$SHA_FILE" "s3://$S3_BACKUP_BUCKET/postgres/$(basename "$SHA_FILE")"
fi

echo "[backup] Removendo backups locais com mais de $BACKUP_RETENTION_DAYS dias..."
find "$BACKUP_DIR" -type f \( -name "orcaobras_*.dump" -o -name "orcaobras_*.dump.sha256" \) -mtime "+$BACKUP_RETENTION_DAYS" -delete

echo "[backup] Concluído com sucesso: $DUMP_FILE"
