"""Rotas de consulta às bases oficiais (/api/bases/*) e status do pipeline mensal."""
from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..bases_service import load_catalog, load_file_sync_runs, norm_text, query_base
from ..config import Settings
from ..deps import get_db, get_settings
from ..models import BaseSyncRun

router = APIRouter(tags=["bases"])


def _inspect_sqlite_counts(db_path: Path) -> tuple[int, int, str | None]:
    if not db_path.exists():
        return 0, 0, None
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        items_count = conn.execute("SELECT COUNT(DISTINCT code) FROM items").fetchone()[0]
        comps_count = conn.execute("SELECT COUNT(DISTINCT code) FROM compositions").fetchone()[0]
        ref_row = conn.execute(
            "SELECT reference_key FROM base_references ORDER BY reference_code DESC, regime DESC LIMIT 1"
        ).fetchone()
        latest_ref = ref_row[0] if ref_row else None
        return int(items_count), int(comps_count), latest_ref
    except Exception:
        return 0, 0, None
    finally:
        conn.close()


@router.get("/api/bases")
def list_bases(settings: Settings = Depends(get_settings)):
    catalog = load_catalog(settings.bases_dir)
    return {
        "schema_version": catalog.get("schema_version", "1.0"),
        "updated_at": catalog.get("updated_at"),
        "storage_mode": "postgres_multi_schema" if settings.bases_pg_url else "sqlite_per_source",
        "bases": catalog.get("bases", []),
    }


@router.get("/api/bases/catalog/status")
def catalog_status(
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    catalog = load_catalog(settings.bases_dir)
    sources = []
    total_items = 0
    total_compositions = 0
    latest_reference_key: str | None = None

    for entry in catalog.get("bases", []):
        source_key = entry.get("source_key", "")
        db_file = entry.get("database") or entry.get("file") or f"{source_key}.sqlite"
        items_c, comps_c, ref_key = _inspect_sqlite_counts(settings.bases_dir / db_file)
        if items_c == 0 and isinstance(entry.get("items_count"), int):
            items_c = entry["items_count"]
        if comps_c == 0 and isinstance(entry.get("compositions_count"), int):
            comps_c = entry["compositions_count"]
        ref_key = ref_key or entry.get("latest_reference_key")
        if ref_key and latest_reference_key is None:
            latest_reference_key = ref_key
        total_items += items_c
        total_compositions += comps_c
        sources.append(
            {
                "source_key": source_key,
                "display_name": entry.get("display_name") or source_key.upper(),
                "region": entry.get("region"),
                "reference_code": entry.get("reference_code"),
                "latest_reference_key": ref_key,
                "items_count": items_c,
                "compositions_count": comps_c,
                "updated_at": entry.get("updated_at") or catalog.get("updated_at"),
            }
        )

    last_run = db.execute(
        select(BaseSyncRun).order_by(BaseSyncRun.started_at.desc()).limit(1)
    ).scalar_one_or_none()
    last_sync_at = (
        (last_run.finished_at or last_run.started_at).isoformat()
        if last_run is not None
        else catalog.get("updated_at")
    )

    return {
        "storage_mode": "postgres_multi_schema" if settings.bases_pg_url else "sqlite_per_source",
        "sources_count": len(sources),
        "total_items": total_items,
        "total_compositions": total_compositions,
        "latest_reference_key": latest_reference_key,
        "last_sync_at": last_sync_at,
        "sources": sources,
    }


@router.get("/api/bases/{source_key}/references")
def list_references(source_key: str, settings: Settings = Depends(get_settings)):
    sqlite_sql = """
        SELECT reference_key, reference_code, region, regime, published_at, imported_at, status
        FROM base_references
        ORDER BY reference_code DESC, region, regime
    """
    pg_sql = """
        SELECT reference_key, reference_code, region, regime, published_at, imported_at, status
        FROM {schema}.base_references
        ORDER BY reference_code DESC, region, regime
    """
    return query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params={},
    )


@router.get("/api/bases/{source_key}/items")
def search_items(
    source_key: str,
    reference_key: str = Query(..., min_length=1),
    region: str = Query(..., min_length=2, max_length=10),
    regime: str = Query("SEM_DESONERACAO"),
    q: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
    settings: Settings = Depends(get_settings),
):
    pattern = f"%{norm_text(q)}%"
    sqlite_sql = """
        SELECT i.code, i.description, i.unit, i.category,
               p.region, p.regime, p.locality, p.unit_price, p.price_status
        FROM items i
        LEFT JOIN item_prices p
          ON p.reference_key = i.reference_key
         AND p.code = i.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE i.reference_key = :reference_key
          AND (:q = '' OR i.description_norm LIKE :pattern OR i.code LIKE :pattern)
        ORDER BY i.code
        LIMIT :limit
    """
    pg_sql = sqlite_sql.replace("FROM items i", "FROM {schema}.items i").replace(
        "LEFT JOIN item_prices p", "LEFT JOIN {schema}.item_prices p"
    )
    return query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params={
            "reference_key": reference_key,
            "region": region.upper(),
            "regime": regime.upper(),
            "q": q.strip(),
            "pattern": pattern,
            "limit": limit,
        },
    )


@router.get("/api/bases/{source_key}/compositions")
def search_compositions(
    source_key: str,
    reference_key: str = Query(..., min_length=1),
    region: str = Query(..., min_length=2, max_length=10),
    regime: str = Query("SEM_DESONERACAO"),
    q: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
    settings: Settings = Depends(get_settings),
):
    pattern = f"%{norm_text(q)}%"
    sqlite_sql = """
        SELECT c.code, c.description, c.unit, c.category,
               p.region, p.regime, p.locality, p.base_unit_cost, p.price_status, p.as_percent
        FROM compositions c
        LEFT JOIN composition_prices p
          ON p.reference_key = c.reference_key
         AND p.code = c.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE c.reference_key = :reference_key
          AND (:q = '' OR c.description_norm LIKE :pattern OR c.code LIKE :pattern)
        ORDER BY c.code
        LIMIT :limit
    """
    pg_sql = sqlite_sql.replace("FROM compositions c", "FROM {schema}.compositions c").replace(
        "LEFT JOIN composition_prices p", "LEFT JOIN {schema}.composition_prices p"
    )
    return query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params={
            "reference_key": reference_key,
            "region": region.upper(),
            "regime": regime.upper(),
            "q": q.strip(),
            "pattern": pattern,
            "limit": limit,
        },
    )


@router.get("/api/bases/{source_key}/compositions/{code}/items")
def composition_items(
    source_key: str,
    code: str,
    reference_key: str = Query(..., min_length=1),
    settings: Settings = Depends(get_settings),
):
    sqlite_sql = """
        SELECT sequence_no, item_type, item_code, description, unit, coefficient, situation
        FROM composition_items
        WHERE reference_key = :reference_key
          AND composition_code = :code
        ORDER BY sequence_no
    """
    pg_sql = sqlite_sql.replace("FROM composition_items", "FROM {schema}.composition_items")
    return query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params={"reference_key": reference_key, "code": str(code)},
    )


@router.get("/api/v1/bases/sync-status")
def bases_sync_status(
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    catalog = load_catalog(settings.bases_dir)
    db_runs = db.execute(
        select(BaseSyncRun).order_by(BaseSyncRun.started_at.desc()).limit(30)
    ).scalars().all()
    file_runs = load_file_sync_runs(settings.bases_dir)

    runs = [
        {
            "id": r.id,
            "source_key": r.source_key,
            "reference_code": r.reference_code,
            "target_backend": r.target_backend,
            "status": r.status,
            "items_imported": r.items_imported,
            "compositions_imported": r.compositions_imported,
            "message": r.message,
            "started_at": r.started_at.isoformat(),
            "finished_at": r.finished_at.isoformat() if r.finished_at else None,
        }
        for r in db_runs
    ]
    if not runs and file_runs:
        runs = file_runs[:30]

    return {
        "catalog_bases_count": len(catalog.get("bases", [])),
        "catalog_updated_at": catalog.get("updated_at"),
        "storage_mode": "postgres_multi_schema" if settings.bases_pg_url else "sqlite_per_source",
        "runs": runs,
    }
