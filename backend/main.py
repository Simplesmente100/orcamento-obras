"""
Backend FastAPI para o OrçaObras Pro integrado ao esquema canônico do extrator_multi_bases_v1_1.

Contrato REST:
  GET /api/bases
  GET /api/bases/{source_key}/references
  GET /api/bases/{source_key}/items?reference_key=...&region=CE&regime=SEM_DESONERACAO&q=cimento
  GET /api/bases/{source_key}/compositions?reference_key=...&region=CE&regime=DESONERADA&q=alvenaria
  GET /api/bases/{source_key}/compositions/{code}/items?reference_key=...
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import unicodedata
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

BASES_DIR = Path(os.environ.get("ORCAOBRAS_BASES_DIR", "./output/bases")).resolve()
CATALOG_PATH = BASES_DIR / "catalog.json"

app = FastAPI(
    title="OrçaObras Pro API",
    version="1.0.0",
    description="API REST para consulta segura das bases canônicas do extrator_multi_bases_v1_1.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("ORCAOBRAS_CORS_ORIGINS", "*").split(","),
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)


def norm_text(value: str) -> str:
    text = unicodedata.normalize("NFKD", value or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", text).strip().upper()


def load_catalog() -> dict[str, Any]:
    if not CATALOG_PATH.exists():
        return {"schema_version": "1.0", "bases": []}
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))


def resolve_sqlite_path(source_key: str) -> Path:
    """Valida estritamente source_key contra catalog.json antes de abrir qualquer banco."""
    catalog = load_catalog()
    entry = next(
        (b for b in catalog.get("bases", []) if b.get("source_key") == source_key),
        None,
    )
    if entry is None:
        raise HTTPException(status_code=404, detail=f"Base '{source_key}' não encontrada em catalog.json.")

    db_value = str(entry.get("database") or "")
    db_path = Path(db_value)
    if not db_path.is_absolute():
        db_path = (BASES_DIR / db_path).resolve()
    else:
        db_path = db_path.resolve()

    if not db_path.exists():
        raise HTTPException(status_code=404, detail=f"Arquivo SQLite da base '{source_key}' não encontrado.")
    return db_path


def query_sqlite(db_path: Path, sql: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        cur = conn.execute(sql, params)
        return [dict(row) for row in cur.fetchall()]
    finally:
        conn.close()


@app.get("/api/bases")
def list_bases():
    catalog = load_catalog()
    return {
        "schema_version": catalog.get("schema_version", "1.0"),
        "updated_at": catalog.get("updated_at"),
        "bases": catalog.get("bases", []),
    }


@app.get("/api/bases/{source_key}/references")
def list_references(source_key: str):
    db_path = resolve_sqlite_path(source_key)
    sql = """
        SELECT reference_key, reference_code, region, regime, published_at, imported_at, status
        FROM base_references
        ORDER BY reference_code DESC, region, regime
    """
    return query_sqlite(db_path, sql, {})


@app.get("/api/bases/{source_key}/items")
def search_items(
    source_key: str,
    reference_key: str = Query(..., min_length=1),
    region: str = Query(..., min_length=2, max_length=10),
    regime: str = Query("SEM_DESONERACAO"),
    q: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
):
    db_path = resolve_sqlite_path(source_key)
    pattern = f"%{norm_text(q)}%"
    sql = """
        SELECT i.code, i.description, i.unit, i.category,
               p.region, p.regime, p.locality, p.unit_price, p.price_status
        FROM items i
        LEFT JOIN item_prices p
          ON p.reference_key = i.reference_key
         AND p.code = i.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE i.reference_key = :reference_key
          AND (i.description_norm LIKE :pattern OR i.code LIKE :code_pattern)
        ORDER BY i.description
        LIMIT :limit
    """
    return query_sqlite(
        db_path,
        sql,
        {
            "reference_key": reference_key,
            "region": region.upper(),
            "regime": regime.upper(),
            "pattern": pattern,
            "code_pattern": f"%{q.strip()}%",
            "limit": limit,
        },
    )


@app.get("/api/bases/{source_key}/compositions")
def search_compositions(
    source_key: str,
    reference_key: str = Query(..., min_length=1),
    region: str = Query(..., min_length=2, max_length=10),
    regime: str = Query("SEM_DESONERACAO"),
    q: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
):
    db_path = resolve_sqlite_path(source_key)
    pattern = f"%{norm_text(q)}%"
    sql = """
        SELECT c.code, c.description, c.unit, c.category,
               p.region, p.regime, p.base_unit_cost, p.price_status, p.as_percent
        FROM compositions c
        LEFT JOIN composition_prices p
          ON p.reference_key = c.reference_key
         AND p.code = c.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE c.reference_key = :reference_key
          AND (c.description_norm LIKE :pattern OR c.code LIKE :code_pattern)
        ORDER BY c.description
        LIMIT :limit
    """
    return query_sqlite(
        db_path,
        sql,
        {
            "reference_key": reference_key,
            "region": region.upper(),
            "regime": regime.upper(),
            "pattern": pattern,
            "code_pattern": f"%{q.strip()}%",
            "limit": limit,
        },
    )


@app.get("/api/bases/{source_key}/compositions/{code}/items")
def get_composition_items(
    source_key: str,
    code: str,
    reference_key: str = Query(..., min_length=1),
):
    db_path = resolve_sqlite_path(source_key)
    sql = """
        SELECT sequence_no, item_type, item_code, description, unit, coefficient, situation
        FROM composition_items
        WHERE reference_key = :reference_key
          AND composition_code = :code
        ORDER BY sequence_no
    """
    return query_sqlite(
        db_path,
        sql,
        {
            "reference_key": reference_key,
            "code": str(code),
        },
    )
