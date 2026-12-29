"""Rotas autenticadas de consulta às bases oficiais (/api/bases/*), cotas por plano, cache TTL e paginação por cursor (Sprint B2)."""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..bases_service import (
    decode_cursor_state,
    encode_cursor,
    encode_offset_cursor,
    get_bases_cache,
    load_catalog,
    load_file_sync_runs,
    norm_text,
    query_base,
)
from ..config import Settings
from ..deps import AuthContext, bearer_scheme, get_current_context, get_db, get_settings
from ..models import BaseSyncRun
from ..plans import get_plan

router = APIRouter(tags=["bases"])


def _require_bases_access(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthContext | None:
    """Exige Bearer auth por padrão (ORCAOBRAS_PUBLIC_BASES=0) e aplica cota de consultas por plano."""
    if settings.public_bases and (credentials is None or not credentials.credentials):
        return None

    ctx = get_current_context(request=request, credentials=credentials, db=db, settings=settings)
    plan = get_plan(ctx.organization.plan_key)
    request.app.state.bases_rate_limiter.check(
        f"org:{ctx.organization.id}:bases",
        max_requests=plan.bases_rate_limit_per_min,
        detail=(
            f"Limite de consultas às bases do plano {plan.name} atingido "
            f"({plan.bases_rate_limit_per_min} req/min). Aguarde 1 minuto ou faça upgrade."
        ),
    )
    return ctx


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



def _normalize_base_metadata(entry: dict[str, Any], items_c: int | None = None, comps_c: int | None = None) -> dict[str, Any]:
    """Garante metadados canônicos de origem oficial vs demonstrativa em cada base."""
    ic = items_c if items_c is not None else int(entry.get("item_count") or entry.get("items_count") or 0)
    cc = comps_c if comps_c is not None else int(entry.get("composition_count") or entry.get("compositions_count") or 0)
    raw_origin = str(entry.get("origin_type") or "").upper()
    if raw_origin in ("OFFICIAL", "DEMO", "USER_IMPORT"):
        origin_type = raw_origin
        is_demo = bool(entry.get("is_demo")) if "is_demo" in entry else (origin_type == "DEMO")
    elif "is_demo" in entry:
        is_demo = bool(entry["is_demo"])
        origin_type = "DEMO" if is_demo else "OFFICIAL"
    else:
        # Heurística de segurança: base reduzida sem selo oficial é classificada como DEMO
        is_demo = ic < 50 and cc < 50
        origin_type = "DEMO" if is_demo else "OFFICIAL"

    integrity = entry.get("integrity_sha256") or entry.get("database_sha256")
    validation_status = entry.get("validation_status") or (
        "DEMO_ONLY" if is_demo else ("VERIFIED" if integrity else "UNVERIFIED")
    )
    regimes = entry.get("regimes") or ["SEM_DESONERACAO"]
    uf = entry.get("uf") or entry.get("region") or "BR"
    regime = entry.get("regime") or (regimes[0] if isinstance(regimes, list) and regimes else "SEM_DESONERACAO")
    ref_key = entry.get("reference_key") or entry.get("latest_reference_key")

    return {
        **entry,
        "is_demo": is_demo,
        "origin_type": origin_type,
        "reference_key": ref_key,
        "latest_reference_key": ref_key,
        "uf": uf,
        "region": entry.get("region") or uf,
        "regime": regime,
        "items_count": ic,
        "compositions_count": cc,
        "item_count": ic,
        "composition_count": cc,
        "integrity_sha256": integrity,
        "validation_status": validation_status,
    }


@router.get("/api/bases")
def list_bases(
    _ctx: AuthContext | None = Depends(_require_bases_access),
    settings: Settings = Depends(get_settings),
):
    catalog = load_catalog(settings.bases_dir, redis_url=settings.redis_url)
    return {
        "schema_version": catalog.get("schema_version", "1.0"),
        "updated_at": catalog.get("updated_at"),
        "storage_mode": "postgres_multi_schema" if settings.bases_pg_url else "sqlite_per_source",
        "bases": [_normalize_base_metadata(b) for b in catalog.get("bases", [])],
    }


@router.get("/api/bases/catalog/status")
def catalog_status(
    _ctx: AuthContext | None = Depends(_require_bases_access),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    catalog = load_catalog(settings.bases_dir, redis_url=settings.redis_url)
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
        meta = _normalize_base_metadata(entry, items_c=items_c, comps_c=comps_c)
        sources.append(
            {
                "source_key": source_key,
                "display_name": meta.get("display_name") or source_key.upper(),
                "region": meta.get("region"),
                "uf": meta.get("uf"),
                "regime": meta.get("regime"),
                "reference_code": meta.get("reference_code"),
                "reference_key": ref_key or meta.get("reference_key"),
                "latest_reference_key": ref_key or meta.get("latest_reference_key"),
                "items_count": items_c,
                "compositions_count": comps_c,
                "item_count": items_c,
                "composition_count": comps_c,
                "is_demo": meta["is_demo"],
                "origin_type": meta["origin_type"],
                "integrity_sha256": meta["integrity_sha256"],
                "validation_status": meta["validation_status"],
                "updated_at": meta.get("updated_at") or catalog.get("updated_at"),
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
def list_references(
    source_key: str,
    _ctx: AuthContext | None = Depends(_require_bases_access),
    settings: Settings = Depends(get_settings),
):
    cache = get_bases_cache(settings.redis_url)
    cache_key = f"refs:{settings.bases_dir.resolve()}:{source_key}"
    cached = cache.get(cache_key)
    if isinstance(cached, list):
        return cached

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
    rows = query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params={},
        redis_url=settings.redis_url,
    )
    cache.set(cache_key, rows)
    return rows


_PT_STOPWORDS = frozenset(
    {
        "de", "da", "do", "das", "dos", "e", "em", "no", "na", "nos", "nas",
        "para", "com", "por", "a", "o", "as", "os", "um", "uma", "ou",
    }
)


def tokenize_search_query(q: str) -> list[str]:
    """Tokeniza consulta multi-palavra sem acentos removendo preposições comuns em pt-BR (U-007)."""
    norm = norm_text(q)
    if not norm:
        return []
    raw_tokens = [t for t in norm.split() if t]
    filtered = [t for t in raw_tokens if t.lower() not in _PT_STOPWORDS]
    tokens = filtered if filtered else raw_tokens
    return tokens[:8]


def _build_search_clauses(
    alias: str,
    price_alias: str,
    price_col: str,
    tokens: list[str],
    q_norm: str,
    *,
    is_pg: bool,
) -> tuple[str, str, dict[str, Any]]:
    """Monta cláusula WHERE multi-palavra (U-007) e ORDER BY por relevância + itens com preço primeiro (U-008, U-018)."""
    like_op = "ILIKE" if is_pg else "LIKE"
    params: dict[str, Any] = {}
    if not tokens:
        order_sql = (
            f"CASE WHEN {price_alias}.price_status = 'AVAILABLE' AND {price_alias}.{price_col} IS NOT NULL "
            f"AND {price_alias}.{price_col} != '0' AND {price_alias}.{price_col} != '0.00' THEN 0 ELSE 1 END, "
            f"{alias}.code"
        )
        return "1=1", order_sql, params

    conds: list[str] = []
    for idx, tok in enumerate(tokens):
        key = f"tok_{idx}"
        params[key] = f"%{tok}%"
        conds.append(f"({alias}.description_norm {like_op} :{key} OR {alias}.code {like_op} :{key})")

    first_tok = tokens[0]
    params["q_exact"] = q_norm
    params["prefix_pat"] = f"{first_tok}%"
    params["word_pat"] = f"% {first_tok} %"
    params["word_end_pat"] = f"% {first_tok}"

    order_sql = (
        f"CASE WHEN {alias}.code = :q_exact THEN 0 ELSE 1 END, "
        f"CASE WHEN {price_alias}.price_status = 'AVAILABLE' AND {price_alias}.{price_col} IS NOT NULL "
        f"AND {price_alias}.{price_col} != '0' AND {price_alias}.{price_col} != '0.00' THEN 0 ELSE 1 END, "
        f"CASE "
        f"WHEN {alias}.description_norm {like_op} :prefix_pat THEN 0 "
        f"WHEN {alias}.description_norm {like_op} :word_pat OR {alias}.description_norm {like_op} :word_end_pat THEN 1 "
        f"ELSE 2 END, "
        f"{alias}.code"
    )
    return " AND ".join(conds), order_sql, params


def _paginate_rows(
    rows: list[dict[str, Any]],
    limit: int,
    offset: int,
    used_cursor: bool,
    total: int | None = None,
    use_offset_cursor: bool = False,
) -> dict[str, Any]:
    has_more = len(rows) > limit
    page = rows[:limit]
    if has_more and page:
        next_cursor = (
            encode_offset_cursor(offset + limit)
            if use_offset_cursor
            else encode_cursor(str(page[-1]["code"]))
        )
    else:
        next_cursor = None
    out: dict[str, Any] = {
        "items": page,
        "next_cursor": next_cursor,
        "limit": limit,
        "offset": 0 if used_cursor else offset,
        "count": len(page),
    }
    if total is not None:
        out["total"] = total
    return out


@router.get("/api/bases/{source_key}/items")
def search_items(
    source_key: str,
    reference_key: str = Query(..., min_length=1),
    region: str = Query(..., min_length=2, max_length=10),
    regime: str = Query("SEM_DESONERACAO"),
    q: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    cursor: str | None = Query(None),
    _ctx: AuthContext | None = Depends(_require_bases_access),
    settings: Settings = Depends(get_settings),
):
    q_clean = q.strip()
    q_norm = norm_text(q_clean)
    tokens = tokenize_search_query(q_clean)
    cursor_mode, cursor_val = decode_cursor_state(cursor) if cursor else ("none", "")
    cursor_code = str(cursor_val) if cursor_mode == "code" else ""
    fetch_limit = limit + 1
    eff_offset = int(cursor_val) if cursor_mode == "offset" else (0 if cursor_mode == "code" else offset)

    sq_where, sq_order, sq_params = _build_search_clauses("i", "p", "unit_price", tokens, q_norm, is_pg=False)
    pg_where, pg_order, _ = _build_search_clauses("i", "p", "unit_price", tokens, q_norm, is_pg=True)
    order_sqlite = "i.code" if cursor_code else sq_order
    order_pg = "i.code" if cursor_code else pg_order

    sqlite_sql = f"""
        SELECT i.code, i.description, i.unit, i.category,
               p.region, p.regime, p.locality, p.unit_price, p.price_status
        FROM items i
        LEFT JOIN item_prices p
          ON p.reference_key = i.reference_key
         AND p.code = i.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE i.reference_key = :reference_key
          AND (:cursor_code = '' OR i.code > :cursor_code)
          AND ({sq_where})
        ORDER BY {order_sqlite}
        LIMIT :fetch_limit OFFSET :eff_offset
    """
    pg_sql = f"""
        SELECT i.code, i.description, i.unit, i.category,
               p.region, p.regime, p.locality, p.unit_price, p.price_status
        FROM {{schema}}.items i
        LEFT JOIN {{schema}}.item_prices p
          ON p.reference_key = i.reference_key
         AND p.code = i.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE i.reference_key = :reference_key
          AND (:cursor_code = '' OR i.code > :cursor_code)
          AND ({pg_where})
        ORDER BY {order_pg}
        LIMIT :fetch_limit OFFSET :eff_offset
    """
    base_params = {
        "reference_key": reference_key,
        "region": region.upper(),
        "regime": regime.upper(),
        "cursor_code": cursor_code,
        "fetch_limit": fetch_limit,
        "eff_offset": eff_offset,
        **sq_params,
    }
    rows = query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params=base_params,
        redis_url=settings.redis_url,
    )
    total_count: int | None = None
    if not cursor_code and eff_offset == 0:
        cnt_rows = query_base(
            bases_dir=settings.bases_dir,
            bases_pg_url=settings.bases_pg_url,
            source_key=source_key,
            sqlite_sql=f"SELECT COUNT(*) AS cnt FROM items i WHERE i.reference_key = :reference_key AND ({sq_where})",
            pg_sql_template=f"SELECT COUNT(*) AS cnt FROM {{schema}}.items i WHERE i.reference_key = :reference_key AND ({pg_where})",
            params={"reference_key": reference_key, **sq_params},
            redis_url=settings.redis_url,
        )
        if cnt_rows:
            total_count = int(cnt_rows[0].get("cnt") or 0)
    return _paginate_rows(
        rows,
        limit=limit,
        offset=eff_offset,
        used_cursor=bool(cursor),
        total=total_count,
        use_offset_cursor=bool(tokens) and not bool(cursor_code),
    )


@router.get("/api/bases/{source_key}/compositions")
def search_compositions(
    source_key: str,
    reference_key: str = Query(..., min_length=1),
    region: str = Query(..., min_length=2, max_length=10),
    regime: str = Query("SEM_DESONERACAO"),
    q: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    cursor: str | None = Query(None),
    _ctx: AuthContext | None = Depends(_require_bases_access),
    settings: Settings = Depends(get_settings),
):
    q_clean = q.strip()
    q_norm = norm_text(q_clean)
    tokens = tokenize_search_query(q_clean)
    cursor_mode, cursor_val = decode_cursor_state(cursor) if cursor else ("none", "")
    cursor_code = str(cursor_val) if cursor_mode == "code" else ""
    fetch_limit = limit + 1
    eff_offset = int(cursor_val) if cursor_mode == "offset" else (0 if cursor_mode == "code" else offset)

    sq_where, sq_order, sq_params = _build_search_clauses("c", "p", "base_unit_cost", tokens, q_norm, is_pg=False)
    pg_where, pg_order, _ = _build_search_clauses("c", "p", "base_unit_cost", tokens, q_norm, is_pg=True)
    order_sqlite = "c.code" if cursor_code else sq_order
    order_pg = "c.code" if cursor_code else pg_order

    sqlite_sql = f"""
        SELECT c.code, c.description, c.unit, c.category,
               p.region, p.regime, p.locality, p.base_unit_cost, p.price_status, p.as_percent
        FROM compositions c
        LEFT JOIN composition_prices p
          ON p.reference_key = c.reference_key
         AND p.code = c.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE c.reference_key = :reference_key
          AND (:cursor_code = '' OR c.code > :cursor_code)
          AND ({sq_where})
        ORDER BY {order_sqlite}
        LIMIT :fetch_limit OFFSET :eff_offset
    """
    pg_sql = f"""
        SELECT c.code, c.description, c.unit, c.category,
               p.region, p.regime, p.locality, p.base_unit_cost, p.price_status, p.as_percent
        FROM {{schema}}.compositions c
        LEFT JOIN {{schema}}.composition_prices p
          ON p.reference_key = c.reference_key
         AND p.code = c.code
         AND p.region = :region
         AND p.regime = :regime
        WHERE c.reference_key = :reference_key
          AND (:cursor_code = '' OR c.code > :cursor_code)
          AND ({pg_where})
        ORDER BY {order_pg}
        LIMIT :fetch_limit OFFSET :eff_offset
    """
    base_params = {
        "reference_key": reference_key,
        "region": region.upper(),
        "regime": regime.upper(),
        "cursor_code": cursor_code,
        "fetch_limit": fetch_limit,
        "eff_offset": eff_offset,
        **sq_params,
    }
    rows = query_base(
        bases_dir=settings.bases_dir,
        bases_pg_url=settings.bases_pg_url,
        source_key=source_key,
        sqlite_sql=sqlite_sql,
        pg_sql_template=pg_sql,
        params=base_params,
        redis_url=settings.redis_url,
    )
    total_count: int | None = None
    if not cursor_code and eff_offset == 0:
        cnt_rows = query_base(
            bases_dir=settings.bases_dir,
            bases_pg_url=settings.bases_pg_url,
            source_key=source_key,
            sqlite_sql=f"SELECT COUNT(*) AS cnt FROM compositions c WHERE c.reference_key = :reference_key AND ({sq_where})",
            pg_sql_template=f"SELECT COUNT(*) AS cnt FROM {{schema}}.compositions c WHERE c.reference_key = :reference_key AND ({pg_where})",
            params={"reference_key": reference_key, **sq_params},
            redis_url=settings.redis_url,
        )
        if cnt_rows:
            total_count = int(cnt_rows[0].get("cnt") or 0)
    return _paginate_rows(
        rows,
        limit=limit,
        offset=eff_offset,
        used_cursor=bool(cursor),
        total=total_count,
        use_offset_cursor=bool(tokens) and not bool(cursor_code),
    )


@router.get("/api/bases/{source_key}/compositions/{code}/items")
def composition_items(
    source_key: str,
    code: str,
    reference_key: str = Query(..., min_length=1),
    _ctx: AuthContext | None = Depends(_require_bases_access),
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
        redis_url=settings.redis_url,
    )


@router.get("/api/v1/bases/sync-status")
def bases_sync_status(
    _ctx: AuthContext | None = Depends(_require_bases_access),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    catalog = load_catalog(settings.bases_dir, redis_url=settings.redis_url)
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
