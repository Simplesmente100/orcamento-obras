"""Configuração SQLAlchemy 2 (PostgreSQL 16 com pool explícito em produção, SQLite em dev/testes)."""
from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool

logger = logging.getLogger("orcaobras.database")


class Base(DeclarativeBase):
    pass


_POSTGRES_PREFIXES = ("postgres://", "postgresql://", "postgresql+psycopg://")
_DATABASE_URL_KEYS = (
    "DATABASE_URL",
    "POSTGRES_URL",
    "DATABASE_URL_UNPOOLED",
    "POSTGRES_URL_NON_POOLING",
)


def _is_postgres_url(url: str) -> bool:
    return url.startswith(_POSTGRES_PREFIXES)


def _iter_database_url_candidates() -> list[str]:
    """URLs candidatas, incluindo prefixo customizado do Marketplace (ex.: ARMAZENAMENTO_DATABASE_URL)."""
    found: list[str] = []
    seen: set[str] = set()

    def add(key: str) -> None:
        if key in seen or "PRISMA" in key:
            return
        val = (os.environ.get(key) or "").strip()
        if not val:
            return
        seen.add(key)
        found.append(val)

    for key in _DATABASE_URL_KEYS:
        add(key)
    for suffix in _DATABASE_URL_KEYS:
        for key in sorted(os.environ):
            if key.endswith("_" + suffix):
                add(key)
    return found


def resolve_database_url(default: str = "sqlite:///./orcaobras_saas.db") -> str:
    """Escolhe a URL do banco.

    Prefere uma URL PostgreSQL em DATABASE_URL ou, se ela ainda for o SQLite
    temporário da Vercel, nos nomes que o Neon/Marketplace injeta:
    POSTGRES_URL, DATABASE_URL_UNPOOLED e POSTGRES_URL_NON_POOLING,
    inclusive com prefixo customizado como ARMAZENAMENTO_.
    """
    found = _iter_database_url_candidates()
    for val in found:
        if _is_postgres_url(val):
            return val
    if found:
        return found[0]
    return default


def normalize_database_url(database_url: str) -> str:
    """Normaliza URLs postgres:// ou postgresql:// (Neon/Vercel/Render) para o driver psycopg v3."""
    url = (database_url or "").strip()
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def build_engine(
    database_url: str,
    *,
    pool_size: int = 10,
    max_overflow: int = 20,
    pool_recycle: int = 1800,
    pool_timeout: int = 30,
) -> Engine:
    normalized = normalize_database_url(database_url)
    if normalized.startswith("sqlite"):
        kwargs: dict[str, Any] = {"connect_args": {"check_same_thread": False}}
        if ":memory:" in normalized:
            kwargs["poolclass"] = StaticPool
        return create_engine(normalized, **kwargs)
    connect_args: dict[str, Any] = {}
    # Neon pooler (PgBouncer em modo transaction) não mantém prepared statements
    # entre transações. Desliga o prepare automático do psycopg nesse host.
    if "-pooler." in normalized or "pgbouncer=true" in normalized.lower():
        connect_args["prepare_threshold"] = None
    return create_engine(
        normalized,
        pool_pre_ping=True,
        pool_size=pool_size,
        max_overflow=max_overflow,
        pool_recycle=pool_recycle,
        pool_timeout=pool_timeout,
        connect_args=connect_args,
        future=True,
    )


def build_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def run_alembic_upgrade_head(database_url: str) -> None:
    """Executa migrações Alembic até head de forma idempotente (ideal para cold start serverless)."""
    from alembic.config import Config

    from alembic import command

    normalized = normalize_database_url(database_url)
    backend_dir = Path(__file__).resolve().parent.parent
    alembic_ini = backend_dir / "alembic.ini"
    if not alembic_ini.exists():
        logger.warning("alembic.ini não encontrado em %s; pulando auto-migrate.", alembic_ini)
        return

    cfg = Config(str(alembic_ini))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg.set_main_option("sqlalchemy.url", normalized)

    prev_db_url = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = normalized
    try:
        command.upgrade(cfg, "head")
    finally:
        if prev_db_url is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = prev_db_url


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
