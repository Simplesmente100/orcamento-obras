#!/usr/bin/env sh
set -eu

echo "[entrypoint] Executando migrações Alembic..."
alembic upgrade head

if [ "${ORCAOBRAS_SEED_CLOUD_BASES:-true}" = "true" ]; then
  BASES_DIR="${ORCAOBRAS_BASES_DIR:-/data/bases}"
  if [ ! -f "${BASES_DIR}/catalog.json" ]; then
    echo "[entrypoint] Semeando bases demonstrativas iniciais (DEMO) em ${BASES_DIR}..."
    python -m worker.seed_cloud_bases --output-dir "${BASES_DIR}" || echo "[entrypoint] Aviso: falha ao semear bases iniciais."
  fi
fi

echo "[entrypoint] Iniciando Uvicorn na porta ${PORT:-8000}..."
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}"
