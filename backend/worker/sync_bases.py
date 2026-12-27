"""
Worker de atualização mensal das bases oficiais (SINAPI, SEINFRA, SICRO, ORSE e demais).

Integra-se ao CLI 'bases-extract' do repositório extrator_multi_bases_v1_1,
importa os bancos gerados para SQLite por fonte ou PostgreSQL multi-schema
(um schema por source_key, sem misturar fontes), atualiza catalog.json e grava
histórico em sync_runs.json e na tabela base_sync_runs.

Exemplos de uso:
  python -m worker.sync_bases --source sinapi --reference 2026-03 --input ./pacotes/sinapi.zip
  python -m worker.sync_bases --source sinapi --reference 2026-03 --dry-run
  python -m worker.sync_bases --sync-sqlite-to-pg --source sinapi
  python -m worker.sync_bases --schedule-monthly --day 10 --hour 3
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, text

ROOT_BACKEND = Path(__file__).resolve().parent.parent
if str(ROOT_BACKEND) not in sys.path:
    sys.path.insert(0, str(ROOT_BACKEND))

from app.bases_service import SAFE_SOURCE_KEY_RE, load_catalog, schema_name_for_source
from app.config import load_settings
from app.database import Base, build_engine, build_session_factory
from app.models import BaseSyncRun

CANONICAL_TABLES = [
    "base_references",
    "items",
    "item_prices",
    "compositions",
    "composition_prices",
    "composition_items",
]

PG_SCHEMA_DDL = """
CREATE SCHEMA IF NOT EXISTS {schema};

CREATE TABLE IF NOT EXISTS {schema}.base_references (
    reference_key TEXT PRIMARY KEY,
    reference_code TEXT NOT NULL,
    region TEXT NOT NULL,
    regime TEXT NOT NULL,
    published_at TEXT,
    imported_at TEXT NOT NULL,
    status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS {schema}.items (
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
);

CREATE TABLE IF NOT EXISTS {schema}.item_prices (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    region TEXT NOT NULL,
    regime TEXT NOT NULL,
    locality_key TEXT DEFAULT '',
    locality TEXT,
    unit_price TEXT,
    currency TEXT DEFAULT 'BRL',
    price_status TEXT NOT NULL,
    price_origin TEXT
);

CREATE TABLE IF NOT EXISTS {schema}.compositions (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    description TEXT NOT NULL,
    description_norm TEXT NOT NULL,
    unit TEXT NOT NULL,
    category TEXT,
    status TEXT,
    PRIMARY KEY (reference_key, code)
);

CREATE TABLE IF NOT EXISTS {schema}.composition_prices (
    reference_key TEXT NOT NULL,
    code TEXT NOT NULL,
    region TEXT NOT NULL,
    regime TEXT NOT NULL,
    locality_key TEXT DEFAULT '',
    locality TEXT,
    base_unit_cost TEXT,
    currency TEXT DEFAULT 'BRL',
    price_status TEXT NOT NULL,
    as_percent TEXT
);

CREATE TABLE IF NOT EXISTS {schema}.composition_items (
    reference_key TEXT NOT NULL,
    composition_code TEXT NOT NULL,
    sequence_no INTEGER NOT NULL,
    item_type TEXT NOT NULL,
    item_code TEXT NOT NULL,
    description TEXT NOT NULL,
    unit TEXT NOT NULL,
    coefficient TEXT NOT NULL,
    situation TEXT
);
"""


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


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
    path.write_text(json.dumps(runs[:100], ensure_ascii=False, indent=2), encoding="utf-8")


def refresh_catalog_entry(
    bases_dir: Path,
    source_key: str,
    *,
    display_name: str,
    database_file: str,
    storage: str = "sqlite",
    pg_schema: str | None = None,
) -> dict[str, Any]:
    bases_dir.mkdir(parents=True, exist_ok=True)
    catalog = load_catalog(bases_dir)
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
    (bases_dir / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return entry


def sync_sqlite_to_postgres_schema(sqlite_path: Path, pg_url: str, source_key: str) -> tuple[int, int]:
    """Replica todas as tabelas canônicas de um SQLite oficial para um schema PostgreSQL isolado."""
    schema = schema_name_for_source(source_key)
    pg_engine = create_engine(pg_url, pool_pre_ping=True, future=True)
    conn_sq = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    conn_sq.row_factory = sqlite3.Row
    items_count = 0
    comps_count = 0
    try:
        with pg_engine.begin() as pg_conn:
            for stmt in PG_SCHEMA_DDL.format(schema=schema).split(";"):
                if stmt.strip():
                    pg_conn.execute(text(stmt))

            for table in CANONICAL_TABLES:
                rows = [dict(r) for r in conn_sq.execute(f"SELECT * FROM {table}").fetchall()]
                pg_conn.execute(text(f"DELETE FROM {schema}.{table}"))
                if not rows:
                    continue
                cols = list(rows[0].keys())
                col_list = ", ".join(cols)
                val_list = ", ".join(f":{c}" for c in cols)
                pg_conn.execute(
                    text(f"INSERT INTO {schema}.{table} ({col_list}) VALUES ({val_list})"),
                    rows,
                )
                if table == "items":
                    items_count = len(rows)
                elif table == "compositions":
                    comps_count = len(rows)
        return items_count, comps_count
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

    started = datetime.now(timezone.utc)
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
                    sqlite_file, settings.bases_pg_url, source_key
                )
                pg_schema = schema_name_for_source(source_key)
                refresh_catalog_entry(
                    settings.bases_dir,
                    source_key,
                    display_name=source_key.upper(),
                    database_file=sqlite_file.name,
                    storage="postgres_schema",
                    pg_schema=pg_schema,
                )
                message += f" Replicado para PostgreSQL schema '{pg_schema}'."
            elif sqlite_file.exists():
                items_imported, comps_imported = count_sqlite_rows(sqlite_file)
                refresh_catalog_entry(
                    settings.bases_dir,
                    source_key,
                    display_name=source_key.upper(),
                    database_file=sqlite_file.name,
                    storage="sqlite",
                )
    except Exception as exc:
        status_str = "ERROR"
        message = str(exc)

    finished = datetime.now(timezone.utc)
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
    parser.add_argument("--dry-run", action="store_true", help="Executa em modo simulação")
    parser.add_argument("--sync-sqlite-to-pg", action="store_true", help="Replica SQLite para PostgreSQL multi-schema")
    parser.add_argument("--schedule-monthly", action="store_true", help="Mantém loop mensal em background (Docker worker)")
    parser.add_argument("--day", type=int, default=10, help="Dia do mês para disparo agendado (1-28)")
    parser.add_argument("--hour", type=int, default=3, help="Hora UTC para disparo agendado (0-23)")
    args = parser.parse_args()

    if args.schedule_monthly:
        sources = [s.strip() for s in os.environ.get("ORCAOBRAS_SYNC_SOURCES", "sinapi,seinfra_ce,sicro,orse").split(",") if s.strip()]
        print(f"[worker] Agendador mensal ativo: dia {args.day} às {args.hour:02d}:00 UTC | fontes={sources}", flush=True)
        last_run_month = ""
        while True:
            now = datetime.now(timezone.utc)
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
