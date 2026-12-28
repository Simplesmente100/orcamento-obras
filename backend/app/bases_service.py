"""Serviço de consulta às bases oficiais com pool PostgreSQL compartilhado, cache TTL (Redis/memória) e paginação por cursor (Sprint B2)."""
from __future__ import annotations

import base64
import json
import logging
import re
import sqlite3
import threading
import time
import unicodedata
from collections import OrderedDict
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import Engine, create_engine, text

logger = logging.getLogger("orcaobras.bases")

SAFE_SOURCE_KEY_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
SAFE_SCHEMA_RE = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")

_PG_ENGINES_LOCK = threading.Lock()
_PG_ENGINES: dict[str, Engine] = {}


def get_bases_pg_engine(
    database_url: str,
    *,
    pool_size: int = 10,
    max_overflow: int = 20,
    pool_recycle: int = 1800,
    pool_timeout: int = 30,
) -> Engine:
    """Retorna um Engine SQLAlchemy compartilhado (singleton por URL) para o pool PostgreSQL das bases."""
    with _PG_ENGINES_LOCK:
        engine = _PG_ENGINES.get(database_url)
        if engine is not None:
            return engine
        kwargs: dict[str, Any] = {"pool_pre_ping": True, "future": True}
        if not database_url.startswith("sqlite"):
            kwargs.update(
                {
                    "pool_size": pool_size,
                    "max_overflow": max_overflow,
                    "pool_recycle": pool_recycle,
                    "pool_timeout": pool_timeout,
                }
            )
        engine = create_engine(database_url, **kwargs)
        _PG_ENGINES[database_url] = engine
        return engine


def dispose_bases_pg_engines() -> None:
    """Fecha e limpa todos os pools PostgreSQL em cache (uso em shutdown/testes)."""
    with _PG_ENGINES_LOCK:
        for eng in _PG_ENGINES.values():
            try:
                eng.dispose()
            except Exception:
                pass
        _PG_ENGINES.clear()


class BasesCache:
    """Cache TTL para catalog.json e referências das bases (Redis com fallback em memória limitada)."""

    def __init__(
        self,
        *,
        redis_url: str | None = None,
        redis_client: Any = None,
        max_memory_entries: int = 512,
        default_ttl_seconds: int = 120,
    ) -> None:
        self._lock = threading.Lock()
        self._memory: OrderedDict[str, tuple[float, str]] = OrderedDict()
        self._max_entries = max_memory_entries
        self.default_ttl_seconds = default_ttl_seconds
        self._redis: Any = redis_client
        self.hits = 0
        self.misses = 0

        if self._redis is None and redis_url:
            try:
                import redis  # type: ignore

                self._redis = redis.Redis.from_url(
                    redis_url,
                    decode_responses=True,
                    socket_connect_timeout=1.5,
                    socket_timeout=1.5,
                )
            except Exception as exc:  # pragma: no cover
                logger.warning("Redis indisponível para cache das bases (%s); usando fallback em memória.", exc)
                self._redis = None

    @property
    def backend(self) -> str:
        return "redis" if self._redis is not None else "memory"

    def _rkey(self, key: str) -> str:
        return f"orcaobras:bases_cache:{key}"

    def get(self, key: str) -> Any | None:
        if self._redis is not None:
            try:
                raw = self._redis.get(self._rkey(key))
                if raw is not None:
                    self.hits += 1
                    return json.loads(raw)
                self.misses += 1
                return None
            except Exception as exc:  # pragma: no cover
                logger.warning("Falha ao ler Redis cache (%s); fallback em memória.", exc)

        now = time.monotonic()
        with self._lock:
            entry = self._memory.get(key)
            if entry is None:
                self.misses += 1
                return None
            expires_at, raw = entry
            if now >= expires_at:
                self._memory.pop(key, None)
                self.misses += 1
                return None
            self._memory.move_to_end(key)
            self.hits += 1
            return json.loads(raw)

    def set(self, key: str, value: Any, ttl_seconds: int | None = None) -> None:
        ttl = ttl_seconds if ttl_seconds is not None else self.default_ttl_seconds
        raw = json.dumps(value, ensure_ascii=False)
        if self._redis is not None:
            try:
                self._redis.setex(self._rkey(key), ttl, raw)
                return
            except Exception as exc:  # pragma: no cover
                logger.warning("Falha ao gravar Redis cache (%s); fallback em memória.", exc)

        expires_at = time.monotonic() + ttl
        with self._lock:
            self._memory[key] = (expires_at, raw)
            self._memory.move_to_end(key)
            while len(self._memory) > self._max_entries:
                self._memory.popitem(last=False)

    def invalidate_prefix(self, prefix: str = "") -> None:
        if self._redis is not None:
            try:
                pattern = self._rkey(f"{prefix}*")
                keys = list(self._redis.scan_iter(match=pattern))
                if keys:
                    self._redis.delete(*keys)
            except Exception as exc:  # pragma: no cover
                logger.warning("Falha ao invalidar Redis cache (%s).", exc)
        with self._lock:
            if not prefix:
                self._memory.clear()
            else:
                to_del = [k for k in self._memory if k.startswith(prefix)]
                for k in to_del:
                    self._memory.pop(k, None)

    def invalidate_all(self) -> None:
        self.invalidate_prefix("")


_CACHE_LOCK = threading.Lock()
_CACHES: dict[str, BasesCache] = {}


def get_bases_cache(redis_url: str | None = None) -> BasesCache:
    cache_key = redis_url or "__memory__"
    with _CACHE_LOCK:
        cache = _CACHES.get(cache_key)
        if cache is None:
            cache = BasesCache(redis_url=redis_url)
            _CACHES[cache_key] = cache
        return cache


def invalidate_bases_cache(redis_url: str | None = None) -> None:
    """Invalida cache de catalog.json e referências após sincronização ou ingestão de bases."""
    with _CACHE_LOCK:
        if redis_url is not None:
            cache = _CACHES.get(redis_url)
            if cache is not None:
                cache.invalidate_all()
        for cache in _CACHES.values():
            cache.invalidate_all()


def encode_cursor(code: str) -> str:
    payload = json.dumps({"code": str(code)}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(payload).rstrip(b"=").decode("ascii")


def decode_cursor(cursor: str) -> str:
    try:
        padding = "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(cursor + padding).decode("utf-8")
        obj = json.loads(raw)
        code = obj.get("code")
        if not isinstance(code, str) or not code:
            raise ValueError("cursor sem code")
        return code
    except Exception:
        raise HTTPException(status_code=400, detail="Parâmetro 'cursor' inválido.")


def norm_text(value: str) -> str:
    text_val = unicodedata.normalize("NFKD", value or "")
    text_val = "".join(ch for ch in text_val if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", text_val).strip().upper()


def schema_name_for_source(source_key: str) -> str:
    schema = f"base_{source_key.lower().replace('-', '_')}"
    if not SAFE_SCHEMA_RE.match(schema):
        raise HTTPException(status_code=400, detail=f"source_key inválido: '{source_key}'.")
    return schema


def load_catalog(
    bases_dir: Path,
    *,
    redis_url: str | None = None,
    use_cache: bool = True,
) -> dict[str, Any]:
    cache_key = f"catalog:{bases_dir.resolve()}"
    cache = get_bases_cache(redis_url) if use_cache else None
    if cache is not None:
        cached = cache.get(cache_key)
        if isinstance(cached, dict):
            return cached

    catalog_path = bases_dir / "catalog.json"
    if not catalog_path.exists():
        data = {"schema_version": "1.0", "updated_at": None, "bases": []}
    else:
        data = json.loads(catalog_path.read_text(encoding="utf-8"))

    if cache is not None:
        cache.set(cache_key, data)
    return data


def validate_catalog_entry(
    bases_dir: Path,
    source_key: str,
    *,
    redis_url: str | None = None,
) -> dict[str, Any]:
    if not SAFE_SOURCE_KEY_RE.match(source_key):
        raise HTTPException(status_code=400, detail=f"source_key inválido: '{source_key}'.")
    catalog = load_catalog(bases_dir, redis_url=redis_url)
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
    redis_url: str | None = None,
) -> list[dict[str, Any]]:
    entry = validate_catalog_entry(bases_dir, source_key, redis_url=redis_url)

    # Modo PostgreSQL multi-schema com pool compartilhado
    if bases_pg_url and entry.get("storage") == "postgres_schema":
        schema = str(entry.get("schema") or schema_name_for_source(source_key))
        if not SAFE_SCHEMA_RE.match(schema):
            raise HTTPException(status_code=400, detail="Schema PostgreSQL inválido no catálogo.")
        engine = get_bases_pg_engine(bases_pg_url)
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
