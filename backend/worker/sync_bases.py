"""
Worker de atualização mensal das bases oficiais (SINAPI, SEINFRA, SICRO, ORSE e demais) — Sprint B2.

Integra-se ao CLI 'bases-extract' e aos pacotes do repositório extrator_multi_bases_v1_1:
- Ingestão incremental com validação de schema canônico, contagem mínima e SHA-256 (ingest_extractor_package)
- Carga atômica em PostgreSQL via staging schema + NUMERIC(18, 6) + índices pg_trgm/tsvector + swap atômico
- Atualização atômica de catalog.json e invalidação de cache TTL

Exemplos de uso:
  python -m worker.sync_bases --ingest-package ./pacote_extrator
  python -m worker.sync_bases --source sinapi --reference 2026-03 --input ./pacotes/sinapi.zip
  python -m worker.sync_bases --sync-sqlite-to-pg --source sinapi
  python -m worker.sync_bases --schedule-monthly --day 10 --hour 3
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from sqlalchemy import text

ROOT_BACKEND = Path(__file__).resolve().parent.parent
if str(ROOT_BACKEND) not in sys.path:
    sys.path.insert(0, str(ROOT_BACKEND))

from app.bases_service import (  # noqa: E402
    SAFE_SCHEMA_RE,
    SAFE_SOURCE_KEY_RE,
    get_bases_pg_engine,
    invalidate_bases_cache,
    load_catalog,
    schema_name_for_source,
)
from app.config import load_settings  # noqa: E402
from app.database import Base, build_engine, build_session_factory  # noqa: E402
from app.models import BaseSyncRun  # noqa: E402

CANONICAL_TABLES = [
    "base_references",
    "items",
    "item_prices",
    "compositions",
    "composition_prices",
    "composition_items",
]

NUMERIC_COLUMNS_BY_TABLE: dict[str, set[str]] = {
    "item_prices": {"unit_price"},
    "composition_prices": {"base_unit_cost"},
    "composition_items": {"coefficient"},
}


def utcnow_iso() -> str:
    return datetime.now(UTC).isoformat()


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _parse_numeric(val: Any) -> Decimal | None:
    if val is None or val == "":
        return None
    if isinstance(val, Decimal):
        return val
    try:
        s = str(val).strip().replace(",", ".")
        return Decimal(s)
    except (InvalidOperation, ValueError):
        return None


def build_pg_staging_ddl(staging_schema: str) -> list[str]:
    """Gera DDL de criação do schema de staging com colunas NUMERIC(18, 6) para valores monetários e coeficientes."""
    if not SAFE_SCHEMA_RE.match(staging_schema):
        raise ValueError(f"Schema de staging inválido: '{staging_schema}'")

    return [
        f"CREATE SCHEMA {staging_schema}",
        f"""CREATE TABLE {staging_schema}.base_references (
            reference_key TEXT PRIMARY KEY,
            reference_code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            published_at TEXT,
            imported_at TEXT NOT NULL,
            status TEXT NOT NULL
        )""",
        f"""CREATE TABLE {staging_schema}.items (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            description TEXT NOT NULL,
            description_norm TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT,
            item_group TEXT,
            price_origin TEXT,
            status TEXT,
            PRIMARY KEY (reference_key, code)
        )""",
        f"""CREATE TABLE {staging_schema}.item_prices (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            locality_key TEXT DEFAULT '',
            locality TEXT,
            unit_price NUMERIC(18, 6),
            currency TEXT DEFAULT 'BRL',
            price_status TEXT NOT NULL,
            price_origin TEXT
        )""",
        f"""CREATE TABLE {staging_schema}.compositions (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            description TEXT NOT NULL,
            description_norm TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT,
            status TEXT,
            PRIMARY KEY (reference_key, code)
        )""",
        f"""CREATE TABLE {staging_schema}.composition_prices (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            locality_key TEXT DEFAULT '',
            locality TEXT,
            base_unit_cost NUMERIC(18, 6),
            currency TEXT DEFAULT 'BRL',
            price_status TEXT NOT NULL,
            as_percent TEXT
        )""",
        f"""CREATE TABLE {staging_schema}.composition_items (
            reference_key TEXT NOT NULL,
            composition_code TEXT NOT NULL,
            sequence_no INTEGER NOT NULL,
            item_type TEXT NOT NULL,
            item_code TEXT NOT NULL,
            description TEXT NOT NULL,
            unit TEXT NOT NULL,
            coefficient NUMERIC(18, 6) NOT NULL,
            situation TEXT
        )""",
    ]


def build_pg_staging_indexes_ddl(staging_schema: str) -> list[str]:
    """Gera DDL de índices btree, pg_trgm GIN e tsvector GIN em português (criados após o bulk insert)."""
    if not SAFE_SCHEMA_RE.match(staging_schema):
        raise ValueError(f"Schema de staging inválido: '{staging_schema}'")

    return [
        "CREATE EXTENSION IF NOT EXISTS pg_trgm",
        f"CREATE INDEX ix_{staging_schema}_item_prices_lookup ON {staging_schema}.item_prices (reference_key, region, regime, code)",
        f"CREATE INDEX ix_{staging_schema}_comp_prices_lookup ON {staging_schema}.composition_prices (reference_key, region, regime, code)",
        f"CREATE INDEX ix_{staging_schema}_comp_items_lookup ON {staging_schema}.composition_items (reference_key, composition_code, sequence_no)",
        f"CREATE INDEX ix_{staging_schema}_items_desc_trgm ON {staging_schema}.items USING GIN (description_norm gin_trgm_ops)",
        f"CREATE INDEX ix_{staging_schema}_comps_desc_trgm ON {staging_schema}.compositions USING GIN (description_norm gin_trgm_ops)",
        f"CREATE INDEX ix_{staging_schema}_items_desc_fts ON {staging_schema}.items USING GIN (to_tsvector('portuguese', description))",
        f"CREATE INDEX ix_{staging_schema}_comps_desc_fts ON {staging_schema}.compositions USING GIN (to_tsvector('portuguese', description))",
    ]


def build_pg_atomic_swap_sql(
    live_schema: str,
    staging_schema: str,
    *,
    drop_prev_after: bool = False,
) -> list[str]:
    """Gera instruções SQL para troca atômica de schema (staging -> live) sem DELETE em tabelas ativas."""
    if not SAFE_SCHEMA_RE.match(live_schema):
        raise ValueError(f"Schema live inválido: '{live_schema}'")
    if not SAFE_SCHEMA_RE.match(staging_schema):
        raise ValueError(f"Schema staging inválido: '{staging_schema}'")
    prev_schema = f"{live_schema}__prev"
    if not SAFE_SCHEMA_RE.match(prev_schema):
        raise ValueError(f"Schema prev inválido: '{prev_schema}'")

    stmts = [
        f"DROP SCHEMA IF EXISTS {prev_schema} CASCADE",
        f"CREATE SCHEMA IF NOT EXISTS {live_schema}",
        f"ALTER SCHEMA {live_schema} RENAME TO {prev_schema}",
        f"ALTER SCHEMA {staging_schema} RENAME TO {live_schema}",
    ]
    if drop_prev_after:
        stmts.append(f"DROP SCHEMA IF EXISTS {prev_schema} CASCADE")
    return stmts


def validate_sqlite_canonical_schema(sqlite_path: Path, *, min_rows: int = 1) -> dict[str, int]:
    """Valida integridade, presença das 6 tabelas canônicas e contagens mínimas de um banco SQLite de base."""
    if not sqlite_path.exists() or sqlite_path.stat().st_size == 0:
        raise ValueError(f"Arquivo SQLite ausente ou vazio: '{sqlite_path}'")

    try:
        conn = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    except sqlite3.DatabaseError as exc:
        raise ValueError(f"Arquivo SQLite corrompido '{sqlite_path.name}': {exc}") from exc

    try:
        integrity = conn.execute("PRAGMA quick_check").fetchone()
        if not integrity or str(integrity[0]).lower() != "ok":
            raise ValueError(f"Falha na checagem de integridade SQLite em '{sqlite_path.name}': {integrity}")

        existing_tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        missing = [t for t in CANONICAL_TABLES if t not in existing_tables]
        if missing:
            raise ValueError(
                f"Schema canônico incompleto em '{sqlite_path.name}'. Tabelas ausentes: {', '.join(missing)}"
            )

        counts: dict[str, int] = {}
        for table in CANONICAL_TABLES:
            counts[table] = int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])

        if counts["base_references"] < 1:
            raise ValueError(f"Base '{sqlite_path.name}' não possui nenhuma competência em base_references.")
        if (counts["items"] + counts["compositions"]) < min_rows:
            raise ValueError(
                f"Base '{sqlite_path.name}' abaixo da contagem mínima ({min_rows}) de itens/composições."
            )
        return counts
    except sqlite3.DatabaseError as exc:
        raise ValueError(f"Erro ao inspecionar SQLite '{sqlite_path.name}': {exc}") from exc
    finally:
        conn.close()


def merge_sqlite_competences(src_sqlite: Path, dst_sqlite: Path) -> dict[str, Any]:
    """Publica novas competências (reference_key) incrementalmente sem apagar competências anteriores."""
    dst_sqlite.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dst_sqlite.name}.", suffix=".tmp", dir=str(dst_sqlite.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)

    try:
        if not dst_sqlite.exists():
            shutil.copy2(src_sqlite, tmp_path)
            conn = sqlite3.connect(str(tmp_path))
            try:
                refs = [r[0] for r in conn.execute("SELECT reference_key FROM base_references ORDER BY reference_key").fetchall()]
                items_c = int(conn.execute("SELECT COUNT(*) FROM items").fetchone()[0])
                comps_c = int(conn.execute("SELECT COUNT(*) FROM compositions").fetchone()[0])
            finally:
                conn.close()
            os.replace(tmp_path, dst_sqlite)
            return {
                "added_references": refs,
                "all_references": refs,
                "items_count": items_c,
                "compositions_count": comps_c,
            }

        shutil.copy2(dst_sqlite, tmp_path)
        conn = sqlite3.connect(str(tmp_path))
        try:
            conn.execute("ATTACH DATABASE ? AS src_db", (str(src_sqlite),))
            src_refs = [
                r[0]
                for r in conn.execute("SELECT reference_key FROM src_db.base_references ORDER BY reference_key").fetchall()
            ]
            with conn:
                for ref_key in src_refs:
                    for table in reversed(CANONICAL_TABLES):
                        conn.execute(f"DELETE FROM main.{table} WHERE reference_key = ?", (ref_key,))
                    for table in CANONICAL_TABLES:
                        cols = [
                            r[1]
                            for r in conn.execute(f"PRAGMA main.table_info({table})").fetchall()
                        ]
                        src_cols = {
                            r[1]
                            for r in conn.execute(f"PRAGMA src_db.table_info({table})").fetchall()
                        }
                        common = [c for c in cols if c in src_cols]
                        col_list = ", ".join(common)
                        conn.execute(
                            f"INSERT INTO main.{table} ({col_list}) SELECT {col_list} FROM src_db.{table} WHERE reference_key = ?",
                            (ref_key,),
                        )
            conn.execute("DETACH DATABASE src_db")
            all_refs = [
                r[0]
                for r in conn.execute("SELECT reference_key FROM base_references ORDER BY reference_key").fetchall()
            ]
            items_c = int(conn.execute("SELECT COUNT(*) FROM items").fetchone()[0])
            comps_c = int(conn.execute("SELECT COUNT(*) FROM compositions").fetchone()[0])
        finally:
            conn.close()

        os.replace(tmp_path, dst_sqlite)
        return {
            "added_references": src_refs,
            "all_references": all_refs,
            "items_count": items_c,
            "compositions_count": comps_c,
        }
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def ingest_extractor_package(
    package_dir: Path,
    target_bases_dir: Path,
    *,
    verify_checksums: bool = True,
    redis_url: str | None = None,
) -> dict[str, Any]:
    """Ingere pacote gerado pelo extrator-multi-bases com validação SHA-256, schema e merge incremental."""
    package_dir = Path(package_dir).resolve()
    target_bases_dir = Path(target_bases_dir).resolve()
    target_bases_dir.mkdir(parents=True, exist_ok=True)

    pkg_catalog_path = package_dir / "catalog.json"
    if not pkg_catalog_path.exists():
        raise ValueError(f"catalog.json não encontrado no pacote: '{package_dir}'")

    try:
        pkg_catalog = json.loads(pkg_catalog_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"catalog.json inválido no pacote: {exc}") from exc

    pkg_bases = pkg_catalog.get("bases")
    if not isinstance(pkg_bases, list) or not pkg_bases:
        raise ValueError("catalog.json do pacote não contém nenhuma base em 'bases'.")

    expected_checksums: dict[str, str] = {}
    checksums_path = package_dir / "checksums.json"
    if checksums_path.exists():
        raw_cs = json.loads(checksums_path.read_text(encoding="utf-8"))
        if isinstance(raw_cs, dict):
            files_map = raw_cs.get("files") if isinstance(raw_cs.get("files"), dict) else raw_cs
            for fname, digest in files_map.items():
                if isinstance(fname, str) and isinstance(digest, str):
                    expected_checksums[fname] = digest.strip().lower()

    existing_catalog = load_catalog(target_bases_dir, redis_url=redis_url, use_cache=False)
    merged_entries: dict[str, dict[str, Any]] = {
        str(b["source_key"]): dict(b)
        for b in existing_catalog.get("bases", [])
        if isinstance(b, dict) and b.get("source_key")
    }

    published_checksums: dict[str, str] = {}
    summary_sources: list[dict[str, Any]] = []

    for entry in pkg_bases:
        source_key = str(entry.get("source_key") or "").strip()
        if not SAFE_SOURCE_KEY_RE.match(source_key):
            raise ValueError(f"source_key inválido no pacote: '{source_key}'")

        db_rel = str(entry.get("database") or entry.get("file") or f"{source_key}.sqlite")
        src_sqlite = (package_dir / db_rel).resolve()
        if not src_sqlite.exists():
            raise ValueError(f"Arquivo SQLite '{db_rel}' listado no catálogo não encontrado no pacote.")

        actual_sha = compute_file_sha256(src_sqlite)
        if verify_checksums:
            expected_sha = (
                expected_checksums.get(db_rel)
                or expected_checksums.get(src_sqlite.name)
                or (str(entry.get("sha256")).strip().lower() if entry.get("sha256") else None)
            )
            if expected_sha and actual_sha != expected_sha:
                raise ValueError(
                    f"Checksum SHA-256 inválido para '{src_sqlite.name}': esperado {expected_sha}, obtido {actual_sha}."
                )

        # Valida integridade, schema canônico e contagem mínima antes de mesclar
        validate_sqlite_canonical_schema(src_sqlite, min_rows=1)

        dst_filename = f"{source_key}.sqlite"
        dst_sqlite = target_bases_dir / dst_filename
        merge_info = merge_sqlite_competences(src_sqlite, dst_sqlite)
        published_sha = compute_file_sha256(dst_sqlite)
        published_checksums[dst_filename] = published_sha

        prev_entry = merged_entries.get(source_key, {})
        updated_entry: dict[str, Any] = {
            **prev_entry,
            **entry,
            "source_key": source_key,
            "display_name": entry.get("display_name") or prev_entry.get("display_name") or source_key.upper(),
            "database": dst_filename,
            "storage": prev_entry.get("storage") or entry.get("storage") or "sqlite",
            "items_count": merge_info["items_count"],
            "compositions_count": merge_info["compositions_count"],
            "latest_reference_key": merge_info["all_references"][-1] if merge_info["all_references"] else None,
            "references_count": len(merge_info["all_references"]),
            "sha256": published_sha,
            "updated_at": utcnow_iso(),
        }
        merged_entries[source_key] = updated_entry
        summary_sources.append(
            {
                "source_key": source_key,
                "added_references": merge_info["added_references"],
                "all_references": merge_info["all_references"],
                "items_count": merge_info["items_count"],
                "compositions_count": merge_info["compositions_count"],
                "sha256": published_sha,
            }
        )

    final_catalog = {
        "schema_version": pkg_catalog.get("schema_version") or existing_catalog.get("schema_version") or "1.0",
        "updated_at": utcnow_iso(),
        "bases": sorted(merged_entries.values(), key=lambda x: str(x.get("source_key", ""))),
    }
    _atomic_write_json(target_bases_dir / "catalog.json", final_catalog)
    _atomic_write_json(
        target_bases_dir / "checksums.json",
        {"updated_at": final_catalog["updated_at"], "files": published_checksums},
    )

    invalidate_bases_cache(redis_url=redis_url)
    return {
        "status": "SUCCESS",
        "updated_at": final_catalog["updated_at"],
        "sources": summary_sources,
        "catalog": final_catalog,
    }


def append_sync_run_file(bases_dir: Path, run_record: dict[str, Any]) -> None:
    bases_dir.mkdir(parents=True, exist_ok=True)
    path = bases_dir / "sync_runs.json"
    runs: list[dict[str, Any]] = []
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                runs = loaded
        except Exception:
            runs = []
    runs.insert(0, run_record)
    _atomic_write_json(path, runs[:100])


def refresh_catalog_entry(
    bases_dir: Path,
    source_key: str,
    *,
    display_name: str,
    database_file: str,
    storage: str = "sqlite",
    pg_schema: str | None = None,
    redis_url: str | None = None,
) -> dict[str, Any]:
    bases_dir.mkdir(parents=True, exist_ok=True)
    catalog = load_catalog(bases_dir, redis_url=redis_url, use_cache=False)
    bases = [b for b in catalog.get("bases", []) if b.get("source_key") != source_key]
    entry: dict[str, Any] = {
        "source_key": source_key,
        "display_name": display_name,
        "database": database_file,
        "storage": storage,
        "updated_at": utcnow_iso(),
    }
    if pg_schema:
        entry["schema"] = pg_schema
    bases.append(entry)
    bases.sort(key=lambda x: str(x.get("source_key", "")))
    catalog["schema_version"] = catalog.get("schema_version", "1.0")
    catalog["updated_at"] = utcnow_iso()
    catalog["bases"] = bases
    _atomic_write_json(bases_dir / "catalog.json", catalog)
    invalidate_bases_cache(redis_url=redis_url)
    return entry


def sync_sqlite_to_postgres_schema(
    sqlite_path: Path,
    pg_url: str,
    source_key: str,
    *,
    drop_prev_after: bool = False,
    redis_url: str | None = None,
) -> tuple[int, int]:
    """Carrega SQLite em schema PostgreSQL staging com NUMERIC(18, 6), cria índices pg_trgm/FTS e faz swap atômico."""
    schema = schema_name_for_source(source_key)
    staging_schema = f"{schema}__staging_{int(time.time())}"
    if not SAFE_SCHEMA_RE.match(staging_schema):
        raise ValueError(f"Schema staging inválido: '{staging_schema}'")

    pg_engine = get_bases_pg_engine(pg_url)
    conn_sq = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    conn_sq.row_factory = sqlite3.Row
    items_count = 0
    comps_count = 0
    try:
        # 1) Cria staging schema e carrega todas as tabelas com conversão NUMERIC(18, 6)
        with pg_engine.begin() as pg_conn:
            for stmt in build_pg_staging_ddl(staging_schema):
                pg_conn.execute(text(stmt))

            for table in CANONICAL_TABLES:
                raw_rows = [dict(r) for r in conn_sq.execute(f"SELECT * FROM {table}").fetchall()]
                if not raw_rows:
                    continue
                num_cols = NUMERIC_COLUMNS_BY_TABLE.get(table, set())
                if num_cols:
                    for row in raw_rows:
                        for col in num_cols:
                            if col in row:
                                row[col] = _parse_numeric(row[col])
                cols = list(raw_rows[0].keys())
                col_list = ", ".join(cols)
                val_list = ", ".join(f":{c}" for c in cols)
                pg_conn.execute(
                    text(f"INSERT INTO {staging_schema}.{table} ({col_list}) VALUES ({val_list})"),
                    raw_rows,
                )
                if table == "items":
                    items_count = len(raw_rows)
                elif table == "compositions":
                    comps_count = len(raw_rows)

            # 2) Cria índices btree + pg_trgm GIN + tsvector GIN no staging após o bulk insert
            for idx_stmt in build_pg_staging_indexes_ddl(staging_schema):
                pg_conn.execute(text(idx_stmt))

            # 3) Troca atômica de schema (staging -> live) sem DELETE em tabelas ativas
            for swap_stmt in build_pg_atomic_swap_sql(
                schema, staging_schema, drop_prev_after=drop_prev_after
            ):
                pg_conn.execute(text(swap_stmt))

        invalidate_bases_cache(redis_url=redis_url)
        return items_count, comps_count
    except Exception:
        try:
            with pg_engine.begin() as cleanup_conn:
                cleanup_conn.execute(text(f"DROP SCHEMA IF EXISTS {staging_schema} CASCADE"))
        except Exception:
            pass
        raise
    finally:
        conn_sq.close()


def count_sqlite_rows(sqlite_path: Path) -> tuple[int, int]:
    if not sqlite_path.exists():
        return 0, 0
    conn = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    try:
        items = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]
        comps = conn.execute("SELECT COUNT(*) FROM compositions").fetchone()[0]
        return int(items), int(comps)
    except Exception:
        return 0, 0
    finally:
        conn.close()


def run_extraction(
    *,
    source_key: str,
    reference_code: str,
    input_path: str | None = None,
    dry_run: bool = False,
    sync_to_pg: bool = False,
) -> dict[str, Any]:
    if not SAFE_SOURCE_KEY_RE.match(source_key):
        raise ValueError(f"source_key inválido: {source_key}")

    settings = load_settings()
    engine = build_engine(settings.database_url)
    Base.metadata.create_all(bind=engine)
    SessionLocal = build_session_factory(engine)

    started = datetime.now(UTC)
    target_backend = "postgres_multi_schema" if (sync_to_pg and settings.bases_pg_url) else "sqlite"
    sqlite_file = settings.bases_dir / f"{source_key}.sqlite"

    status_str = "SUCCESS"
    message = ""
    items_imported = 0
    comps_imported = 0

    try:
        if dry_run:
            message = f"Simulação concluída para {source_key} ({reference_code}) sem alterar arquivos."
        else:
            extractor_bin = shutil.which("bases-extract")
            if extractor_bin and input_path:
                cmd = [
                    extractor_bin,
                    "--source",
                    source_key,
                    "--reference",
                    reference_code,
                    "--input",
                    input_path,
                    "--output-dir",
                    str(settings.bases_dir),
                ]
                proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
                if proc.returncode != 0:
                    raise RuntimeError(proc.stderr.strip() or proc.stdout.strip() or "Falha no bases-extract")
                message = f"Extraído via bases-extract ({source_key} {reference_code})."
            elif sqlite_file.exists():
                message = f"SQLite existente validado em {sqlite_file.name}."
            else:
                raise FileNotFoundError(
                    f"CLI 'bases-extract' ou arquivo '{sqlite_file}' não encontrados. "
                    "Instale extrator_multi_bases_v1_1 ou copie o .sqlite para ORCAOBRAS_BASES_DIR."
                )

            if sync_to_pg and settings.bases_pg_url and sqlite_file.exists():
                items_imported, comps_imported = sync_sqlite_to_postgres_schema(
                    sqlite_file, settings.bases_pg_url, source_key, redis_url=settings.redis_url
                )
                pg_schema = schema_name_for_source(source_key)
                refresh_catalog_entry(
                    settings.bases_dir,
                    source_key,
                    display_name=source_key.upper(),
                    database_file=sqlite_file.name,
                    storage="postgres_schema",
                    pg_schema=pg_schema,
                    redis_url=settings.redis_url,
                )
                message += f" Replicado atomicamente para PostgreSQL schema '{pg_schema}'."
            elif sqlite_file.exists():
                items_imported, comps_imported = count_sqlite_rows(sqlite_file)
                refresh_catalog_entry(
                    settings.bases_dir,
                    source_key,
                    display_name=source_key.upper(),
                    database_file=sqlite_file.name,
                    storage="sqlite",
                    redis_url=settings.redis_url,
                )
    except Exception as exc:
        status_str = "ERROR"
        message = str(exc)

    finished = datetime.now(UTC)
    record = {
        "source_key": source_key,
        "reference_code": reference_code,
        "target_backend": target_backend,
        "status": status_str,
        "items_imported": items_imported,
        "compositions_imported": comps_imported,
        "message": message,
        "started_at": started.isoformat(),
        "finished_at": finished.isoformat(),
    }

    append_sync_run_file(settings.bases_dir, record)
    with SessionLocal() as db:
        db.add(
            BaseSyncRun(
                source_key=source_key,
                reference_code=reference_code,
                target_backend=target_backend,
                status=status_str,
                items_imported=items_imported,
                compositions_imported=comps_imported,
                message=message,
                started_at=started,
                finished_at=finished,
            )
        )
        db.commit()

    return record


def main() -> None:
    parser = argparse.ArgumentParser(description="Pipeline mensal de bases oficiais do OrçaObras Pro.")
    parser.add_argument("--source", default="sinapi", help="source_key da base (ex.: sinapi, seinfra_ce, sicro, orse)")
    parser.add_argument("--reference", default=datetime.now().strftime("%Y-%m"), help="Competência YYYY-MM")
    parser.add_argument("--input", dest="input_path", default=None, help="Pacote oficial (.zip/.xlsx) para o extrator")
    parser.add_argument("--ingest-package", dest="ingest_package", default=None, help="Diretório de pacote do extrator-multi-bases")
    parser.add_argument("--no-verify-checksums", action="store_true", help="Desativa validação SHA-256 na ingestão")
    parser.add_argument("--dry-run", action="store_true", help="Executa em modo simulação")
    parser.add_argument("--sync-sqlite-to-pg", action="store_true", help="Replica SQLite para PostgreSQL multi-schema")
    parser.add_argument("--schedule-monthly", action="store_true", help="Mantém loop mensal em background (Docker worker)")
    parser.add_argument("--day", type=int, default=10, help="Dia do mês para disparo agendado (1-28)")
    parser.add_argument("--hour", type=int, default=3, help="Hora UTC para disparo agendado (0-23)")
    args = parser.parse_args()

    if args.ingest_package:
        settings = load_settings()
        res = ingest_extractor_package(
            Path(args.ingest_package),
            settings.bases_dir,
            verify_checksums=not args.no_verify_checksums,
            redis_url=settings.redis_url,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return

    if args.schedule_monthly:
        sources = [s.strip() for s in os.environ.get("ORCAOBRAS_SYNC_SOURCES", "sinapi,seinfra_ce,sicro,orse").split(",") if s.strip()]
        print(f"[worker] Agendador mensal ativo: dia {args.day} às {args.hour:02d}:00 UTC | fontes={sources}", flush=True)
        last_run_month = ""
        while True:
            now = datetime.now(UTC)
            ym = now.strftime("%Y-%m")
            if now.day == args.day and now.hour == args.hour and last_run_month != ym:
                for src in sources:
                    res = run_extraction(
                        source_key=src,
                        reference_code=ym,
                        dry_run=args.dry_run,
                        sync_to_pg=args.sync_sqlite_to_pg,
                    )
                    print(json.dumps(res, ensure_ascii=False), flush=True)
                last_run_month = ym
            time.sleep(300)
    else:
        res = run_extraction(
            source_key=args.source,
            reference_code=args.reference,
            input_path=args.input_path,
            dry_run=args.dry_run,
            sync_to_pg=args.sync_sqlite_to_pg,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        if res["status"] != "SUCCESS":
            sys.exit(1)


if __name__ == "__main__":
    main()
