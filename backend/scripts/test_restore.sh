#!/usr/bin/env bash
# Teste automatizado de restauração de backup PostgreSQL (Sprint B3 #24)
set -euo pipefail

DUMP_FILE="${1:-}"
if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
  echo "Uso: PGHOST=... PGUSER=... PGPASSWORD=... $0 /caminho/para/orcaobras_YYYYMMDDTHHMMSSZ.dump" >&2
  exit 1
fi

: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=5432}"
: "${PGUSER:=orcaobras}"

TMP_DB="orcaobras_restore_test_$(date -u +%Y%m%d%H%M%S)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

cleanup() {
  echo "[restore-test] Removendo banco temporário $TMP_DB..."
  dropdb --if-exists -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$TMP_DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [[ -f "${DUMP_FILE}.sha256" ]]; then
  echo "[restore-test] Validando checksum SHA-256..."
  sha256sum -c "${DUMP_FILE}.sha256"
fi

echo "[restore-test] Criando banco temporário $TMP_DB..."
createdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$TMP_DB"

echo "[restore-test] Restaurando $DUMP_FILE..."
pg_restore --no-owner --no-privileges -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TMP_DB" "$DUMP_FILE"

echo "[restore-test] Verificando revisão Alembic..."
if command -v alembic >/dev/null 2>&1; then
  (
    cd "$BACKEND_DIR"
    DATABASE_URL="postgresql+psycopg://${PGUSER}:${PGPASSWORD:-}@${PGHOST}:${PGPORT}/${TMP_DB}" alembic current
  )
else
  psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TMP_DB" -c "SELECT version_num FROM alembic_version;"
fi

echo "[restore-test] Verificando contagem de tabelas principais..."
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TMP_DB" -v ON_ERROR_STOP=1 -c "
SELECT 'organizations' AS table_name, COUNT(*) AS rows FROM organizations
UNION ALL
SELECT 'users', COUNT(*) FROM users
UNION ALL
SELECT 'cloud_budgets', COUNT(*) FROM cloud_budgets;
"

echo "[restore-test] Restauração verificada com sucesso!"
