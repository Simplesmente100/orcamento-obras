"""Serviço de consulta às bases oficiais com pool PostgreSQL compartilhado, cache TTL (Redis/memória) e paginação por cursor (Sprint B2)."""
from __future__ import annotations

import base64
import contextlib
import fcntl
import gzip
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import threading
import time
import unicodedata
import urllib.request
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
            with contextlib.suppress(Exception):
                eng.dispose()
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
    raw = json.dumps({"code": code}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def encode_offset_cursor(offset: int) -> str:
    raw = json.dumps({"mode": "offset", "offset": max(0, int(offset))}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(cursor: str) -> str:
    mode, value = decode_cursor_state(cursor)
    if mode != "code":
        raise HTTPException(status_code=400, detail="Parâmetro 'cursor' inválido.")
    return str(value)


def decode_cursor_state(cursor: str) -> tuple[str, str | int]:
    """B12: Suporta cursor por código (ordenação por código) e cursor por offset (ordenação por relevância)."""
    try:
        padding = "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(cursor + padding).decode("utf-8")
        obj = json.loads(raw)
        if isinstance(obj, dict) and obj.get("mode") == "offset":
            off = int(obj.get("offset"))
            if off < 0:
                raise ValueError("offset negativo")
            return ("offset", off)
        code = obj.get("code") if isinstance(obj, dict) else None
        if not isinstance(code, str) or not code:
            raise ValueError("cursor sem code")
        return ("code", code)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Parâmetro 'cursor' inválido.") from exc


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

    for entry in data.get("bases", []):
        if not isinstance(entry, dict):
            continue
        is_demo = bool(entry.get("is_demo", False))
        origin = str(entry.get("origin_type") or ("DEMO" if is_demo else "OFFICIAL")).upper()
        if origin not in ("OFFICIAL", "DEMO"):
            origin = "DEMO" if is_demo else "OFFICIAL"
        entry["origin_type"] = origin
        entry["is_demo"] = origin == "DEMO"
        db_name = str(entry.get("database") or entry.get("file") or "")
        sqlite_path = bases_dir / db_name if db_name else None
        actual_size = sqlite_path.stat().st_size if sqlite_path and sqlite_path.exists() else 0
        expected_size = entry.get("database_size_bytes")
        if isinstance(expected_size, int) and expected_size > 0:
            hydrated = actual_size == expected_size
        else:
            hydrated = actual_size > 0
        entry["hydrated"] = hydrated
        entry["actual_size_bytes"] = actual_size
        entry["hydration_status"] = (
            "hydrated"
            if hydrated
            else ("pending_remote_hydration" if entry.get("download_url") else "stub_or_missing")
        )
        if not hydrated and origin == "OFFICIAL":
            entry["hydration_warning"] = (
                "Base oficial ainda não hidratada completamente em disco; download sob demanda ou stub local."
            )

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




_HYDRATE_LOCKS_GUARD = threading.Lock()
_HYDRATE_LOCKS: dict[str, threading.Lock] = {}
_VERIFIED_SQLITE_STAT: dict[str, tuple[int, int]] = {}


def _get_hydrate_lock(key: str) -> threading.Lock:
    with _HYDRATE_LOCKS_GUARD:
        lock = _HYDRATE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _HYDRATE_LOCKS[key] = lock
        return lock


def stage_writable_bases_dir(bundled_dir: Path, target_dir: Path) -> Path:
    """Prepara diretório gravável de bases (ex.: /tmp/orcaobras_bases na Vercel) copiando catalog.json e SQLites locais válidos."""
    target_dir.mkdir(parents=True, exist_ok=True)
    catalog_src = bundled_dir / "catalog.json"
    catalog_dst = target_dir / "catalog.json"
    catalog_data: dict[str, Any] = {}
    if catalog_src.exists():
        catalog_bytes = catalog_src.read_bytes()
        if not catalog_dst.exists() or catalog_dst.read_bytes() != catalog_bytes:
            tmp_cat = target_dir / f".catalog.json.tmp.{os.getpid()}"
            tmp_cat.write_bytes(catalog_bytes)
            os.replace(tmp_cat, catalog_dst)
        try:
            catalog_data = json.loads(catalog_bytes.decode("utf-8"))
        except Exception:
            catalog_data = {}

    remote_entries: dict[str, dict[str, Any]] = {}
    for entry in catalog_data.get("bases", []):
        db_name = str(entry.get("database") or entry.get("file") or "")
        if db_name:
            remote_entries[db_name] = entry

    for sqlite_file in bundled_dir.glob("*.sqlite"):
        entry = remote_entries.get(sqlite_file.name, {})
        expected_size = entry.get("database_size_bytes")
        has_remote = bool(entry.get("download_url"))
        if has_remote and isinstance(expected_size, int) and sqlite_file.stat().st_size != expected_size:
            # Não copiar seed reduzido quando a base real será hidratada via download_url
            continue
        dst = target_dir / sqlite_file.name
        if not dst.exists() or dst.stat().st_size != sqlite_file.stat().st_size:
            tmp_dst = target_dir / f".{sqlite_file.name}.tmp.{os.getpid()}"
            shutil.copy2(sqlite_file, tmp_dst)
            os.replace(tmp_dst, dst)

    return target_dir


def _remote_hydration_enabled(source_key: str) -> bool:
    if source_key == "sinapi" and os.environ.get("ORCAOBRAS_SINAPI_GZ_URL"):
        return True
    env_flag = os.environ.get("ORCAOBRAS_ENABLE_REMOTE_BASES_HYDRATION")
    if env_flag is not None:
        return env_flag.strip().lower() in ("1", "true", "yes")
    return bool(os.environ.get("VERCEL"))


def _resolve_download_url(entry: dict[str, Any], source_key: str) -> str | None:
    if source_key == "sinapi":
        override = (os.environ.get("ORCAOBRAS_SINAPI_GZ_URL") or "").strip()
        if override:
            return override
    url = str(entry.get("download_url") or "").strip()
    return url or None


def _sqlite_matches_entry(db_path: Path, entry: dict[str, Any]) -> bool:
    if not db_path.exists():
        return False
    st = db_path.stat()
    key = str(db_path.resolve())
    cached_stat = _VERIFIED_SQLITE_STAT.get(key)
    if cached_stat == (st.st_size, st.st_mtime_ns):
        return True
    expected_size = entry.get("database_size_bytes")
    if isinstance(expected_size, int) and st.st_size != expected_size:
        return False
    expected_sha = str(entry.get("database_sha256") or "").strip().lower()
    if expected_sha:
        h = hashlib.sha256()
        with db_path.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        if h.hexdigest().lower() != expected_sha:
            return False
    _VERIFIED_SQLITE_STAT[key] = (st.st_size, st.st_mtime_ns)
    return True


def ensure_sqlite_hydrated(bases_dir: Path, entry: dict[str, Any], source_key: str, db_path: Path) -> Path:
    """Baixa e descompacta a base SQLite (.sqlite.gz) sob demanda com lock, validação SHA-256 e rename atômico."""
    if not _remote_hydration_enabled(source_key):
        return db_path
    download_url = _resolve_download_url(entry, source_key)
    if not download_url:
        return db_path
    if _sqlite_matches_entry(db_path, entry):
        return db_path

    db_path.parent.mkdir(parents=True, exist_ok=True)
    lock_key = str(db_path.resolve())
    tlock = _get_hydrate_lock(lock_key)
    lock_file_path = db_path.parent / f".{source_key}.hydrate.lock"

    with tlock, lock_file_path.open("w") as lock_fp:
            fcntl.flock(lock_fp.fileno(), fcntl.LOCK_EX)
            try:
                if _sqlite_matches_entry(db_path, entry):
                    return db_path

                pid_tid = f"{os.getpid()}.{threading.get_ident()}"
                tmp_gz = db_path.parent / f".{db_path.name}.gz.tmp.{pid_tid}"
                tmp_sqlite = db_path.parent / f".{db_path.name}.tmp.{pid_tid}"
                expected_gz_sha = str(entry.get("gzip_sha256") or "").strip().lower()
                expected_db_sha = str(entry.get("database_sha256") or "").strip().lower()

                logger.info("Hidratando base '%s' a partir de %s ...", source_key, download_url)
                try:
                    req = urllib.request.Request(
                        download_url,
                        headers={"User-Agent": "OrcaObrasPro-Backend/1.0"},
                    )
                    gz_hash = hashlib.sha256()
                    with urllib.request.urlopen(req, timeout=120) as resp, tmp_gz.open("wb") as out_gz:
                        while True:
                            chunk = resp.read(256 * 1024)
                            if not chunk:
                                break
                            gz_hash.update(chunk)
                            out_gz.write(chunk)

                    actual_gz_sha = gz_hash.hexdigest().lower()
                    if expected_gz_sha and actual_gz_sha != expected_gz_sha:
                        raise RuntimeError(
                            f"SHA-256 inválido para {source_key}.sqlite.gz: esperado {expected_gz_sha}, obtido {actual_gz_sha}"
                        )

                    db_hash = hashlib.sha256()
                    with gzip.open(tmp_gz, "rb") as gz_in, tmp_sqlite.open("wb") as out_db:
                        while True:
                            chunk = gz_in.read(256 * 1024)
                            if not chunk:
                                break
                            db_hash.update(chunk)
                            out_db.write(chunk)

                    actual_db_sha = db_hash.hexdigest().lower()
                    if expected_db_sha and actual_db_sha != expected_db_sha:
                        raise RuntimeError(
                            f"SHA-256 inválido para {source_key}.sqlite: esperado {expected_db_sha}, obtido {actual_db_sha}"
                        )

                    os.replace(tmp_sqlite, db_path)
                    st = db_path.stat()
                    _VERIFIED_SQLITE_STAT[str(db_path.resolve())] = (st.st_size, st.st_mtime_ns)
                    logger.info("Base '%s' hidratada com sucesso (%d bytes).", source_key, st.st_size)
                finally:
                    for p in (tmp_gz, tmp_sqlite):
                        try:
                            if p.exists():
                                p.unlink()
                        except Exception:
                            pass
            finally:
                fcntl.flock(lock_fp.fileno(), fcntl.LOCK_UN)

    return db_path


def resolve_sqlite_path(bases_dir: Path, entry: dict[str, Any], source_key: str) -> Path:
    db_value = str(entry.get("database") or "")
    if not db_value:
        raise HTTPException(status_code=404, detail=f"Arquivo SQLite da base '{source_key}' não configurado.")
    db_path = Path(db_value)
    if not db_path.is_absolute():
        db_path = (bases_dir / db_path).resolve()
    else:
        db_path = db_path.resolve()
    try:
        db_path = ensure_sqlite_hydrated(bases_dir, entry, source_key, db_path)
    except Exception as exc:
        logger.exception("Falha ao hidratar base '%s': %s", source_key, exc)
        raise HTTPException(status_code=503, detail=f"Falha ao hidratar base '{source_key}': {exc}") from exc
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
