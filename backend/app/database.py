"""Configuração SQLAlchemy 2 (PostgreSQL 16 com pool explícito em produção, SQLite em dev/testes)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool


class Base(DeclarativeBase):
    pass


def build_engine(
    database_url: str,
    *,
    pool_size: int = 10,
    max_overflow: int = 20,
    pool_recycle: int = 1800,
    pool_timeout: int = 30,
) -> Engine:
    if database_url.startswith("sqlite"):
        kwargs: dict[str, Any] = {"connect_args": {"check_same_thread": False}}
        if ":memory:" in database_url:
            kwargs["poolclass"] = StaticPool
        return create_engine(database_url, **kwargs)
    return create_engine(
        database_url,
        pool_pre_ping=True,
        pool_size=pool_size,
        max_overflow=max_overflow,
        pool_recycle=pool_recycle,
        pool_timeout=pool_timeout,
        future=True,
    )


def build_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def check_db_health(engine: Engine) -> tuple[bool, str]:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True, engine.dialect.name
    except Exception as exc:  # pragma: no cover
        return False, str(exc)


def check_alembic_status(engine: Engine) -> dict[str, Any]:
    """Retorna revisão atual do Alembic no banco e compara com a head local, quando disponível."""
    current_rev: str | None = None
    head_rev: str | None = None
    has_table = False

    try:
        insp = inspect(engine)
        has_table = insp.has_table("alembic_version")
        if has_table:
            with engine.connect() as conn:
                row = conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).fetchone()
                current_rev = row[0] if row else None
    except Exception:  # pragma: no cover
        return {"tracked": False, "current": None, "head": None, "up_to_date": True}

    try:
        from alembic.config import Config
        from alembic.script import ScriptDirectory

        backend_dir = Path(__file__).resolve().parent.parent
        alembic_ini = backend_dir / "alembic.ini"
        if alembic_ini.exists():
            cfg = Config(str(alembic_ini))
            cfg.set_main_option("script_location", str(backend_dir / "alembic"))
            script = ScriptDirectory.from_config(cfg)
            head_rev = script.get_current_head()
    except Exception:  # pragma: no cover
        head_rev = None

    if not has_table:
        return {"tracked": False, "current": None, "head": head_rev, "up_to_date": True}

    up_to_date = head_rev is None or current_rev == head_rev
    return {"tracked": True, "current": current_rev, "head": head_rev, "up_to_date": up_to_date}
