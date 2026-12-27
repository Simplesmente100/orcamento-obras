"""Serviço de consulta às bases oficiais (SQLite por fonte ou PostgreSQL multi-schema)."""
from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import create_engine, text

SAFE_SOURCE_KEY_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
SAFE_SCHEMA_RE = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def norm_text(value: str) -> str:
    text_val = unicodedata.normalize("NFKD", value or "")
    text_val = "".join(ch for ch in text_val if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", text_val).strip().upper()


def schema_name_for_source(source_key: str) -> str:
    schema = f"base_{source_key.lower().replace('-', '_')}"
    if not SAFE_SCHEMA_RE.match(schema):
        raise HTTPException(status_code=400, detail=f"source_key inválido: '{source_key}'.")
    return schema


def load_catalog(bases_dir: Path) -> dict[str, Any]:
    catalog_path = bases_dir / "catalog.json"
    if not catalog_path.exists():
        return {"schema_version": "1.0", "updated_at": None, "bases": []}
    return json.loads(catalog_path.read_text(encoding="utf-8"))


def validate_catalog_entry(bases_dir: Path, source_key: str) -> dict[str, Any]:
    if not SAFE_SOURCE_KEY_RE.match(source_key):
        raise HTTPException(status_code=400, detail=f"source_key inválido: '{source_key}'.")
    catalog = load_catalog(bases_dir)
    entry = next(
        (b for b in catalog.get("bases", []) if b.get("source_key") == source_key),
        None,
    )
    if entry is None:
        raise HTTPException(status_code=404, detail=f"Base '{source_key}' não encontrada em catalog.json.")
    return entry


def resolve_sqlite_path(bases_dir: Path, entry: dict[str, Any], source_key: str) -> Path:
    db_value = str(entry.get("database") or "")
    if not db_value:
        raise HTTPException(status_code=404, detail=f"Arquivo SQLite da base '{source_key}' não configurado.")
    db_path = Path(db_value)
    if not db_path.is_absolute():
        db_path = (bases_dir / db_path).resolve()
    else:
        db_path = db_path.resolve()
    if not db_path.exists():
        raise HTTPException(status_code=404, detail=f"Arquivo SQLite da base '{source_key}' não encontrado.")
    return db_path


def query_base(
    *,
    bases_dir: Path,
    bases_pg_url: str | None,
    source_key: str,
    sqlite_sql: str,
    pg_sql_template: str,
    params: dict[str, Any],
) -> list[dict[str, Any]]:
    entry = validate_catalog_entry(bases_dir, source_key)

    # Modo PostgreSQL multi-schema (um schema por source_key)
    if bases_pg_url and entry.get("storage") == "postgres_schema":
        schema = str(entry.get("schema") or schema_name_for_source(source_key))
        if not SAFE_SCHEMA_RE.match(schema):
            raise HTTPException(status_code=400, detail="Schema PostgreSQL inválido no catálogo.")
        engine = create_engine(bases_pg_url, pool_pre_ping=True, future=True)
        sql = pg_sql_template.replace("{schema}", schema)
        with engine.connect() as conn:
            rows = conn.execute(text(sql), params).mappings().all()
            return [dict(r) for r in rows]

    # Modo SQLite por fonte (padrão do extrator_multi_bases_v1_1)
    db_path = resolve_sqlite_path(bases_dir, entry, source_key)
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        cur = conn.execute(sqlite_sql, params)
        return [dict(row) for row in cur.fetchall()]
    finally:
        conn.close()


def load_file_sync_runs(bases_dir: Path) -> list[dict[str, Any]]:
    path = bases_dir / "sync_runs.json"
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []
