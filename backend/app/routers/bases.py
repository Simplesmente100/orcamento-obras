"""Rotas de consulta às bases oficiais (/api/bases/*) e status do pipeline mensal."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..bases_service import load_catalog, load_file_sync_runs, norm_text, query_base
from ..config import Settings
from ..deps import get_db, get_settings
from ..models import BaseSyncRun

router = APIRouter(tags=["bases"])


@router.get("/api/bases")
def list_bases(settings: Settings = Depends(get_settings)):
    catalog = load_catalog(settings.bases_dir)
    return {
        "schema_version": catalog.get("schema_version", "1.0"),
        "updated_at": catalog.get("updated_at"),
        "storage_mode": "postgres_multi_schema" if settings.bases_pg_url else "sqlite_per_source",
        "bases": catalog.get("bases", []),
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
def get_composition_items(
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
